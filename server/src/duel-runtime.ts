// Phase 54: Rent Gulag — the SERVER RUNTIME that drives ONE authoritative duel.
//
// ───────────────────────────────────────────────────────────────────────────
// WHAT THIS MODULE IS (and is NOT)
// ───────────────────────────────────────────────────────────────────────────
// `duel-sim.ts` is the PURE, deterministic simulation core (no clock, no timer,
// no socket). This module is the imperative SHELL around exactly one such sim:
// it owns the real-world 30 Hz `setInterval`, buffers the two combatants'
// inputs, calls the pure `stepDuel` once per fixed tick, broadcasts the result,
// and detects when the duel is decided. It deliberately holds NO rent logic and
// NO knowledge of the turn engine — when a duel ends it simply invokes the
// `onResolve(outcome)` callback its creator supplied (Phase 57 wires that to
// `resolveDuel`). Keeping the runtime ignorant of rent keeps Phase 54 strictly
// additive and headless-testable.
//
// DETERMINISM BOUNDARY (the load-bearing contract, see duel-sim.ts header):
//   The runtime is where wall-clock time is ALLOWED to live (the setInterval
//   cadence, the round/hard-cap deadlines). But it MUST NOT let wall-clock
//   leak into the simulation: every `stepDuel` call is fed exactly DUEL_DT, and
//   the number of steps taken is driven by a FIXED-STEP ACCUMULATOR, not by the
//   measured frame delta. So a slow/fast real frame changes only HOW MANY whole
//   ticks we run, never the dt of any one tick — the sim stays byte-identical to
//   a client replaying the same input sequence at the same ticks.
//
//   Inputs are coalesced "latest-wins" per role and a missing input is treated
//   as `null` (idle) by the pure core — never as a re-used stale input — so the
//   authoritative tick sequence is well-defined regardless of network jitter.
//
// EMIT DISCIPLINE (stress-test Appendix A, "Reliable-channel discipline"):
//   - `duel:state` rides socket.io's VOLATILE channel (a laggy client drops
//     stale frames instead of building an unbounded backlog). Fire-flashes are
//     FOLDED INTO this snapshot as a per-fighter `firing` bitflag + `shotSeq`,
//     never sent as their own reliable event.
//   - `duel:event` is RELIABLE and reserved for {hit, kill, start, end} ONLY —
//     the discrete things SFX/feed/money depend on and must not lose.
//
// LEAK GUARD (stress-test "room teardown chokepoint"):
//   `teardownDuel(roomCode)` is the SINGLE place that stops a duel: it clears
//   the interval + every timer the runtime owns and deletes it from
//   `activeDuels`. Every room-teardown site funnels through it, so a dropped
//   room can never strand a 30 Hz timer (the unbounded-leak guard).

import type { Server as SocketIOServer } from "socket.io";
import {
  DUEL_TICK_HZ,
  DUEL_MAX_MS,
  DUEL_ROUND_MS,
  DUEL_COUNTDOWN_MS,
} from "./duel";
import {
  DUEL_DT,
  ROLE_ORDER,
  WEAPON_ORDER,
  createDuelState,
  stepDuel,
  serializeSnapshot,
  type ArenaSpec,
  type DuelInput,
  type DuelRole,
  type DuelSimState,
  type WeaponKind,
  type WireSnapshot,
} from "./duel-sim";

// Real-world milliseconds per authoritative tick (the setInterval cadence).
// Derived from the SAME DUEL_TICK_HZ the sim's DUEL_DT is derived from, so the
// nominal cadence and the integration timestep can never drift apart.
const TICK_MS = 1000 / DUEL_TICK_HZ;

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC SHAPES
// ─────────────────────────────────────────────────────────────────────────────

/** Why a duel ended — passed verbatim to `onResolve` and folded into the
 *  reliable `duel:end` event. `hp` = a fighter reached 0; `timeout` = the round
 *  deadline elapsed and HP-fraction decided it; `cap` = the DUEL_MAX_MS hard
 *  watchdog fired (owner-favored). Phase 57 maps the winner onto rent. */
export type DuelEndReason = "hp" | "timeout" | "cap";

/** The outcome handed to `onResolve`. `winner` is a role (never a socketId) so
 *  the runtime stays identity-agnostic; the caller maps role→player. */
export interface DuelOutcome {
  winner: DuelRole;
  reason: DuelEndReason;
  /** Final authoritative tick (for logging / determinism cross-checks). */
  tick: number;
  /** Final HP fractions at resolution (drive owner-favored timeout/cap ties). */
  hpFraction: { lander: number; owner: number };
}

/** Static identity of a combatant. The runtime keys everything by ROLE (so a
 *  Phase-58 rejoin only patches `socketId`); `playerId` is the stable identity.
 *  `socketId` is mutable specifically for that future remap. */
export interface Combatant {
  role: DuelRole;
  socketId: string;
  playerId: string;
}

/** Everything `beginDuel` (Phase 57) / `debug:start-duel` must supply to spin
 *  up a runtime. Kept minimal + transport-agnostic. */
export interface DuelRuntimeConfig {
  io: SocketIOServer;
  roomCode: string;
  lander: Combatant;
  owner: Combatant;
  landerMaxHp: number;
  ownerMaxHp: number;
  /** Arena geometry; defaults to ARENA_DEFAULT inside createDuelState. */
  arena?: ArenaSpec;
  /** Deterministic PRNG seed for the sim (NEVER a clock — see contract). */
  seed?: number;
  /** Invoked exactly once when the duel is decided (the runtime has already
   *  emitted `duel:event{kind:'end'}` and stopped itself before this fires). */
  onResolve: (outcome: DuelOutcome) => void;
}

/** A fighter as it appears in the runtime's wire snapshot — the frozen
 *  `WireFighter` shape PLUS the folded fire-flash flags (per the reliable-
 *  channel discipline: flashes ride the volatile snapshot, not `duel:event`). */
type RuntimeWireFighter = WireSnapshot["fighters"][number] & {
  /** True on the tick this fighter actually fired (cadence+ammo passed). */
  firing: boolean;
  /** Monotonic per-fighter shot counter; lets a client de-dupe muzzle flashes
   *  even across dropped volatile frames. */
  shotSeq: number;
};

/** The `duel:state` payload: the frozen snapshot widened with `firing`/`shotSeq`
 *  per fighter and the duel's lifecycle `phase` (so spectators know countdown
 *  vs live without a separate event). Additive-only on the wire. */
interface DuelStatePayload extends Omit<WireSnapshot, "fighters"> {
  phase: "countdown" | "live" | "ending";
  fighters: RuntimeWireFighter[];
}

// ─────────────────────────────────────────────────────────────────────────────
// THE RUNTIME — one instance per active duel.
// ─────────────────────────────────────────────────────────────────────────────
export class DuelRuntime {
  readonly roomCode: string;
  readonly lander: Combatant;
  readonly owner: Combatant;

  private readonly io: SocketIOServer;
  private readonly onResolve: (outcome: DuelOutcome) => void;

  /** The pure, authoritative simulation state — the ONLY mutable sim truth. */
  private sim: DuelSimState;

  /** Latest-wins input slot per role. `null` = no fresh input → idle this tick
   *  (the pure core treats null as "no intent", never re-uses a stale input). */
  private readonly pendingInput: { lander: DuelInput | null; owner: DuelInput | null } = {
    lander: null,
    owner: null,
  };
  /** Last input `seq` actually consumed by a step, per role — echoed back in the
   *  snapshot's `ackSeqByRole` for client reconciliation (Phase 55). */
  private readonly ackSeq: { lander: number; owner: number } = { lander: -1, owner: -1 };
  /** Highest seq accepted into the slot, per role — used to reject stale/out-of-
   *  order inputs (`seq <= seen` is dropped) before they ever reach the sim. */
  private readonly seenSeq: { lander: number; owner: number } = { lander: -1, owner: -1 };
  /** Monotonic per-fighter muzzle-flash counter (folded into the snapshot). */
  private readonly shotSeq: { lander: number; owner: number } = { lander: 0, owner: 0 };

  private phase: "countdown" | "live" | "ending" = "countdown";

  /** Wall-clock anchors (runtime-only — never fed into the sim). */
  private readonly startedAt: number;
  private readonly roundDeadlineAt: number;
  private readonly hardCapAt: number;

  /** Fixed-step accumulator (ms). Real elapsed time is added here; whole
   *  DUEL_DT ticks are drained off it. This is what keeps a jittery real frame
   *  from ever changing the dt of an individual sim step. */
  private accumulatorMs = 0;
  private lastNowMs: number;

  private readonly intervalHandle: ReturnType<typeof setInterval>;
  /** True once the duel is decided — guards against a double-resolve and stops
   *  any in-flight tick from doing more work. */
  private resolved = false;

  constructor(cfg: DuelRuntimeConfig) {
    this.io = cfg.io;
    this.roomCode = cfg.roomCode;
    this.lander = cfg.lander;
    this.owner = cfg.owner;
    this.onResolve = cfg.onResolve;

    this.sim = createDuelState(cfg.landerMaxHp, cfg.ownerMaxHp, cfg.arena, cfg.seed);

    const now = Date.now();
    this.startedAt = now;
    this.lastNowMs = now;
    // Countdown is purely cosmetic spawn-protection in Phase 54 (combat starts
    // after it); the round/hard-cap clocks both start ticking from creation so
    // a stalled countdown can't extend the duel past its hard cap.
    this.roundDeadlineAt = now + DUEL_COUNTDOWN_MS + DUEL_ROUND_MS;
    this.hardCapAt = now + DUEL_MAX_MS;

    // Reliable start event (the renderer/spawn signal for the whole room).
    this.emitEvent({
      kind: "start",
      tick: 0,
      roomCode: this.roomCode,
      arenaId: this.sim.arena.id,
      lander: { socketId: this.lander.socketId, maxHp: this.sim.fighters.lander.maxHp },
      owner: { socketId: this.owner.socketId, maxHp: this.sim.fighters.owner.maxHp },
      countdownMs: DUEL_COUNTDOWN_MS,
      roundDeadlineAt: this.roundDeadlineAt,
    });

    // Single authoritative driver. `.unref()` so a lingering duel can never keep
    // the Node process (or a test harness) alive on its own.
    this.intervalHandle = setInterval(() => this.onInterval(), TICK_MS);
    if (typeof this.intervalHandle.unref === "function") this.intervalHandle.unref();

    // Emit one snapshot immediately so late/just-joined spectators have a frame.
    this.broadcastSnapshot();
  }

  // ── INPUT (called from the index.ts `duel:input` handler) ──────────────────
  /**
   * Feed a validated input for `role`. The handler in index.ts is responsible
   * for AUTHN (only the two combatant sockets) and CLAMPING (move/look bounds);
   * here we only enforce LATEST-WINS coalescing + stale-seq rejection so the
   * authoritative tick sequence is well-defined under reordering. Returns true
   * if the input was accepted into the slot.
   */
  applyInput(role: DuelRole, input: DuelInput): boolean {
    if (this.resolved) return false;
    // Reject stale / out-of-order inputs (a duplicate or a late packet). A fresh
    // seq replaces whatever is in the 1-deep slot (latest-wins coalescing).
    if (input.seq <= this.seenSeq[role]) return false;
    this.seenSeq[role] = input.seq;
    this.pendingInput[role] = input;
    return true;
  }

  /** Which role, if any, this socketId is — for the handler's combatant check.
   *  Returns null for spectators (their inputs are silently dropped upstream). */
  roleForSocket(socketId: string): DuelRole | null {
    if (socketId === this.lander.socketId) return "lander";
    if (socketId === this.owner.socketId) return "owner";
    return null;
  }

  // ── TICK DRIVER ────────────────────────────────────────────────────────────
  /**
   * Real-timer callback. Converts elapsed wall-clock into a WHOLE NUMBER of
   * fixed DUEL_DT steps via the accumulator (determinism boundary), advancing
   * the pure sim by exactly DUEL_DT each step. After stepping, checks the
   * lifecycle clocks and broadcasts one snapshot for the batch.
   */
  private onInterval(): void {
    if (this.resolved) return;

    const now = Date.now();
    let elapsed = now - this.lastNowMs;
    this.lastNowMs = now;
    // Guard against a paused/backgrounded process dumping a huge delta that
    // would spiral the catch-up loop. Cap the catch-up to a few ticks' worth;
    // this only bounds HOW MANY whole steps run, never the dt of any step, so
    // the sim stays deterministic (a client replays the same tick count).
    const MAX_CATCHUP_MS = TICK_MS * 5;
    if (elapsed > MAX_CATCHUP_MS) elapsed = MAX_CATCHUP_MS;
    if (elapsed < 0) elapsed = 0; // clock went backwards — never run negative
    this.accumulatorMs += elapsed;

    // Phase 54: the countdown is non-simulated spawn protection. We do NOT step
    // the sim until it elapses (fighters are frozen at spawn); the clock checks
    // below still run so a stuck countdown can't dodge the hard cap.
    const inCountdown = now < this.startedAt + DUEL_COUNTDOWN_MS;
    if (inCountdown) {
      this.phase = "countdown";
      // Don't accumulate sim debt during the freeze — start clean when live.
      this.accumulatorMs = 0;
      this.broadcastSnapshot();
      return;
    }
    if (this.phase === "countdown") this.phase = "live";

    // Drain whole fixed steps. Each step gets a FRESH coalesced input snapshot
    // and is fed exactly DUEL_DT — never the measured frame time.
    let stepped = false;
    while (this.accumulatorMs >= TICK_MS) {
      this.accumulatorMs -= TICK_MS;
      this.stepOnce();
      stepped = true;
      if (this.resolved) break; // a KO this step ends the duel immediately
    }

    if (this.resolved) return; // stepOnce already broadcast + resolved

    // Lifecycle clocks (checked even if no step ran, e.g. extreme starvation).
    if (this.checkDeadlines(now)) return;

    if (stepped) this.broadcastSnapshot();
  }

  /** Advance the pure sim by exactly one DUEL_DT tick, diff for discrete events
   *  (hit/kill), and detect a KO win. */
  private stepOnce(): void {
    const prev = this.sim;
    // Snapshot the per-role input for THIS tick, then clear the slot so a tick
    // with no fresh packet sees `null` (idle) — never a re-used stale input.
    const inputs = { lander: this.pendingInput.lander, owner: this.pendingInput.owner };
    for (let i = 0; i < ROLE_ORDER.length; i++) {
      const role = ROLE_ORDER[i];
      const used = inputs[role];
      if (used) this.ackSeq[role] = used.seq;
    }
    this.pendingInput.lander = null;
    this.pendingInput.owner = null;

    const next = stepDuel(prev, inputs, DUEL_DT);
    this.sim = next;

    // Discrete-event diff (reliable channel). HP drop → hit; alive→dead → kill.
    for (let i = 0; i < ROLE_ORDER.length; i++) {
      const role = ROLE_ORDER[i];
      const before = prev.fighters[role];
      const after = next.fighters[role];
      // Fold fire-flash into the snapshot: a successful shot stamps lastFireTick
      // to this tick. Bump the per-shooter shotSeq (the snapshot reads it).
      if (after.lastFireTick === next.tick - 1 && after.lastFireTick !== before.lastFireTick) {
        this.shotSeq[role] += 1;
      }
      if (after.hp < before.hp) {
        // `role` is the one who LOST hp → the attacker is the other role.
        const attacker: DuelRole = role === "lander" ? "owner" : "lander";
        this.emitEvent({
          kind: "hit",
          tick: next.tick,
          attacker,
          target: role,
          damage: Math.round((before.hp - after.hp) * 10) / 10,
          targetHp: Math.max(0, Math.ceil(after.hp)),
        });
      }
      if (before.alive && !after.alive) {
        const attacker: DuelRole = role === "lander" ? "owner" : "lander";
        this.emitEvent({ kind: "kill", tick: next.tick, attacker, target: role });
      }
    }

    // KO resolution: the pure sim sets `winner` the moment a fighter dies.
    if (next.winner !== null) {
      this.resolve(next.winner, "hp");
    }
  }

  /** Round-deadline and hard-cap watchdogs. Returns true if the duel resolved.
   *  Deadline → higher HP-fraction wins (exact tie → owner, "the house wins").
   *  Hard cap → owner wins outright (defender held → rent paid). */
  private checkDeadlines(now: number): boolean {
    if (now >= this.hardCapAt) {
      this.resolve("owner", "cap");
      return true;
    }
    if (now >= this.roundDeadlineAt) {
      const lf = this.hpFraction("lander");
      const of = this.hpFraction("owner");
      // Owner-favored tie (>=) per §6: a hotel owner who out-fractions or ties
      // the lander at the bell wins; the lander must strictly exceed to waive.
      this.resolve(lf > of ? "lander" : "owner", "timeout");
      return true;
    }
    return false;
  }

  private hpFraction(role: DuelRole): number {
    const f = this.sim.fighters[role];
    return f.maxHp > 0 ? f.hp / f.maxHp : 0;
  }

  // ── RESOLUTION ───────────────────────────────────────────────────────────
  /**
   * Decide the duel exactly once. Emits the reliable `duel:end` event, marks the
   * runtime resolved (so no further ticks/inputs do work), STOPS its own timer
   * via the single teardown chokepoint, then invokes `onResolve`. The order
   * matters: teardown before the callback so the registry no longer holds this
   * runtime when Phase 57's `resolveDuel` (which may broadcast room state) runs.
   */
  private resolve(winner: DuelRole, reason: DuelEndReason): void {
    if (this.resolved) return;
    this.resolved = true;
    this.phase = "ending";

    const outcome: DuelOutcome = {
      winner,
      reason,
      tick: this.sim.tick,
      hpFraction: { lander: this.hpFraction("lander"), owner: this.hpFraction("owner") },
    };

    // Final snapshot so spectators see the terminal pose/HP, then the reliable
    // end event (money/feed depend on it — must not be dropped).
    this.broadcastSnapshot();
    this.emitEvent({
      kind: "end",
      tick: this.sim.tick,
      winner,
      reason,
      winnerSocketId: winner === "lander" ? this.lander.socketId : this.owner.socketId,
    });

    // Single chokepoint clears the interval + deletes from the registry.
    teardownDuel(this.roomCode);

    try {
      this.onResolve(outcome);
    } catch (err) {
      // The runtime must never let a caller's throw leave a dangling timer; the
      // teardown above already ran, so just log and move on.
      console.error(`[duel] onResolve threw for room ${this.roomCode}:`, err);
    }
  }

  // ── EMIT ───────────────────────────────────────────────────────────────────
  /** Build + broadcast the compact `duel:state` snapshot over the VOLATILE
   *  channel (laggy clients drop stale frames). Fire-flashes are folded in. */
  private broadcastSnapshot(): void {
    const base = serializeSnapshot(this.sim, this.ackSeq);
    const fighters: RuntimeWireFighter[] = base.fighters.map((wf) => ({
      ...wf,
      firing: this.sim.fighters[wf.role].lastFireTick === this.sim.tick - 1,
      shotSeq: this.shotSeq[wf.role],
    }));
    const payload: DuelStatePayload = {
      tick: base.tick,
      winner: base.winner,
      ackSeqByRole: base.ackSeqByRole,
      phase: this.phase,
      fighters,
    };
    // Volatile: a backed-up client drops this frame rather than queueing it.
    this.io.to(this.roomCode).volatile.emit("duel:state", payload);
  }

  /** Emit a RELIABLE `duel:event` (kind ∈ {hit,kill,start,end}) to the room. */
  private emitEvent(event: Record<string, unknown> & { kind: "hit" | "kill" | "start" | "end" }): void {
    this.io.to(this.roomCode).emit("duel:event", event);
  }

  // ── TEARDOWN (called ONLY by the module-level teardownDuel chokepoint) ──────
  /** Stop the authoritative timer. Idempotent. NOT public — `teardownDuel` is
   *  the one true entry so the registry delete and the timer clear stay paired. */
  _stop(): void {
    clearInterval(this.intervalHandle);
    this.resolved = true;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// REGISTRY + TEARDOWN CHOKEPOINT
// ─────────────────────────────────────────────────────────────────────────────
/** All live duels, keyed by room code. At most ONE per room (the board is
 *  frozen during a duel), so concurrency is across rooms only. In-memory only —
 *  never serialized; a server restart drops every duel with its room. */
export const activeDuels = new Map<string, DuelRuntime>();

/**
 * The SINGLE place a duel is torn down (stress-test leak guard). Clears the
 * runtime's interval + any timers it owns and removes it from `activeDuels`.
 * Idempotent and safe to call for an unknown room. EVERY room-teardown site and
 * the runtime's own `resolve` funnel through here, so a dropped room can never
 * strand a 30 Hz timer.
 */
export function teardownDuel(roomCode: string): void {
  const rt = activeDuels.get(roomCode);
  if (!rt) return;
  activeDuels.delete(roomCode);
  rt._stop();
}

/**
 * Validate + clamp a raw `duel:input` payload off the wire into a canonical
 * `DuelInput`, or null if it's unusable. This is the anti-cheat boundary the
 * stress-test names: move components clamped to [-1,1], look deltas clamped to a
 * sane per-tick magnitude, booleans coerced, weapon validated against the fixed
 * list, seq coerced to a finite integer. The pure sim re-sanitizes NaN/Infinity
 * internally too (defense in depth), but clamping here keeps obviously-bogus
 * intents out of the authoritative slot.
 */
export function sanitizeDuelInput(raw: unknown): DuelInput | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;

  const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

  // Per-tick look-delta cap: generous (a fast flick) but finite so a single
  // packet can't claim an absurd spin. ~6.28 rad would be a full turn in one
  // tick; cap well above any human flick yet bounded.
  const LOOK_DELTA_MAX = Math.PI; // ≤180° of yaw/pitch intent per tick

  const moveX = clamp(num(r.moveX), -1, 1);
  const moveZ = clamp(num(r.moveZ), -1, 1);
  const lookDX = clamp(num(r.lookDX), -LOOK_DELTA_MAX, LOOK_DELTA_MAX);
  const lookDY = clamp(num(r.lookDY), -LOOK_DELTA_MAX, LOOK_DELTA_MAX);

  let switchWeapon: WeaponKind | null = null;
  if (typeof r.switchWeapon === "string") {
    for (let i = 0; i < WEAPON_ORDER.length; i++) {
      if (WEAPON_ORDER[i] === r.switchWeapon) {
        switchWeapon = WEAPON_ORDER[i];
        break;
      }
    }
  }

  const seqRaw = num(r.seq);
  const seq = Number.isInteger(seqRaw) ? seqRaw : Math.floor(seqRaw);

  return {
    moveX,
    moveZ,
    lookDX,
    lookDY,
    jump: r.jump === true,
    fire: r.fire === true,
    switchWeapon,
    seq,
  };
}
