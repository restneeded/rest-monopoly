// Phase 55b: Rent Gulag — CLIENT prediction hook. The determinism-critical piece.
//
// ───────────────────────────────────────────────────────────────────────────
// WHAT THIS HOOK DOES (and the netcode contract it implements)
// ───────────────────────────────────────────────────────────────────────────
// `useDuel` is the single client-side authority on "where is everyone, right
// now, for rendering". It owns three jobs:
//
//   1. ROLE DERIVATION. The server keys combatants by LIVE socket id, and both
//      'duel:start' and the 'start' duel:event carry those ids. We match the
//      local `socket.id` against them: it's lander, owner, or (neither) a
//      spectator. No room context needed — the wire is self-describing.
//
//   2. CLIENT PREDICTION + RECONCILIATION for the LOCAL combatant (the anti-
//      rubber-banding contract from docs Appendix A). We NEVER reimplement
//      physics: prediction is `stepDuel` (the SAME deterministic core the server
//      runs) replayed over the locally-buffered inputs. Each frame the player
//      acts we run `stepDuel` forward locally so the self fighter responds at
//      zero latency. When an authoritative `duel:state` arrives we:
//        a. rebuild the self FighterState from the snapshot's authoritative
//           pose/HP (the server's truth),
//        b. cloneState and REPLAY every buffered input with seq >
//           ackSeqByRole[selfRole] through `stepDuel` (opponent fed null/idle),
//        c. the result is the reconciled predicted self — identical to what the
//           server will eventually confirm, because the same inputs through the
//           same stepDuel yield the same state. No snap-back unless the server
//           genuinely diverged (e.g. it rejected a move into cover we mis-
//           predicted), and even then it converges within a frame.
//
//   3. OPPONENT INTERPOLATION. The opponent (and BOTH fighters for spectators)
//      is never predicted — we keep the latest TWO authoritative snapshots and
//      render ~1 tick behind by lerping between them on the render clock. This
//      trades a frame of latency for jitter-free remote motion (the standard
//      entity-interpolation tradeoff). Angles lerp shortest-arc.
//
// PURITY: NO three / r3f imports here. This is pure state + math + socket, so it
// rides the lazy duel chunk without ever touching the render bundle. The hook
// drives a render-time tick via requestAnimationFrame and surfaces plain
// numbers; DuelScene (Agent B) maps those onto meshes.
//
// See duel-sim.ts (the determinism contract) and duelSocket.ts (the wire types).
// ───────────────────────────────────────────────────────────────────────────

import { useEffect, useMemo, useRef, useState } from "react";
import {
  stepDuel,
  cloneState,
  createDuelState,
  ARENA_DEFAULT,
  WEAPONS,
  ROLE_ORDER,
  DUEL_DT,
  type DuelSimState,
  type FighterState,
  type DuelInput,
  type DuelRole,
  type ArenaSpec,
  type WeaponKind,
} from "./duel-sim";
import { DUEL_TICK_HZ } from "./duel";
import { triggerDuelShake, resetDuelShake } from "./duelShake";
import {
  duelSocket,
  emitDuelInput,
  type DuelStartMsg,
  type DuelStateMsg,
  type DuelStateFighter,
  type DuelEventMsg,
  type DuelWirePhase,
} from "./duelSocket";
import { loadSession } from "./socket";
import { consumePracticeRequest } from "./duelPractice";

/** Phase 58: the client's OWN stable playerId (persisted in localStorage by the
 *  Phase 40 rejoin session). Role derivation matches THIS against the playerIds
 *  in duel:start, so a reconnect — which mints a fresh socket.id — keeps the
 *  player a combatant at preserved HP instead of silently demoting them to a
 *  spectator. Falls back to "" (→ spectator) if no session is stored. */
function myPlayerId(): string {
  return loadSession()?.playerId ?? "";
}

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC CONTRACT (the shared hook shape — Agents B/C + integration match this)
// ─────────────────────────────────────────────────────────────────────────────

/** One fighter as the renderer wants it: world pose + the bits the HUD/scene
 *  show. Self is client-predicted; opponent is interpolated. */
export interface RenderFighter {
  role: DuelRole;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  hp: number;
  maxHp: number;
  weapon: WeaponKind;
  alive: boolean;
  /** True on a tick this fighter fired — drives muzzle flash / tracer. */
  firing: boolean;
}

/** Phase 57 (juice): a recent hit/kill feed entry — drives the HUD kill-feed,
 *  hitmarkers, and SFX. Newest last; capped + auto-pruned by the hook. */
export interface DuelFeedEvent {
  id: number;
  kind: "hit" | "kill";
  attacker: DuelRole;
  target: DuelRole;
  /** hit only. */
  damage: number;
  /** ms timestamp (perf.now) the event arrived — for fade-out. */
  at: number;
}

/** The complete client-side duel view. Stable identity per render; the hot
 *  numbers update via React state at the render cadence. */
export interface DuelClientState {
  active: boolean;
  role: "lander" | "owner" | "spectator";
  phase: "countdown" | "live" | "ending" | "idle";
  /** self = client-predicted, opponent = interpolated (spectator: both interp). */
  fighters: Record<DuelRole, RenderFighter>;
  arena: ArenaSpec;
  names: Record<DuelRole, string>;
  outcome: DuelRole | null;
  countdownMsLeft: number;
  roundMsLeft: number;
  /** Live magazine count for the SELF combatant's current weapon (client-
   *  predicted, so it counts down the instant you fire). 0 for spectators. */
  selfAmmo: number;
  /** Magazine capacity of the self combatant's current weapon (for "n / max"). */
  selfMagSize: number;
  /** True while the self combatant is mid-reload (HUD shows RELOADING). */
  selfReloading: boolean;
  /** Phase 57: recent hit/kill events (last few, auto-pruned) for HUD + SFX. */
  feed: DuelFeedEvent[];
  /** Stamp seq, throttle to tick rate, buffer for replay, emit 'duel:input'. */
  sendInput: (partial: Partial<Omit<DuelInput, "seq">>) => void;
}

// ─────────────────────────────────────────────────────────────────────────────
// CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

/** Send cadence: match the server tick (30 Hz). One input per ~33 ms; intra-
 *  frame look deltas are accumulated and flushed together so a 120 Hz client
 *  doesn't outrun the sim. */
const SEND_INTERVAL_MS = 1000 / DUEL_TICK_HZ;

/** Render the opponent this far behind the latest snapshot, so we (almost)
 *  always have two snapshots bracketing the render time → smooth interpolation.
 *  One tick of buffer absorbs ordinary network jitter. */
const INTERP_DELAY_MS = SEND_INTERVAL_MS;

/** Ring-buffer cap for unacked local inputs. At 30 Hz this is ~4 s of buffer —
 *  far more than any sane RTT — so we never drop an input the server still might
 *  ack. Bounded so a wedged connection can't grow it without limit. */
const INPUT_BUFFER_MAX = 128;

const NEUTRAL_INPUT: Omit<DuelInput, "seq"> = {
  moveX: 0,
  moveZ: 0,
  lookDX: 0,
  lookDY: 0,
  jump: false,
  fire: false,
  ads: false,
  sprint: false,
  reload: false,
  switchWeapon: null,
};

// ─────────────────────────────────────────────────────────────────────────────
// MATH HELPERS (pure; no three)
// ─────────────────────────────────────────────────────────────────────────────

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Shortest-arc angle interpolation (wraps the ±π seam). */
function lerpAngle(a: number, b: number, t: number): number {
  const TWO_PI = Math.PI * 2;
  let d = (b - a) % TWO_PI;
  if (d > Math.PI) d -= TWO_PI;
  else if (d < -Math.PI) d += TWO_PI;
  return a + d * t;
}

/** maxHp for a role from the latest 'duel:start' (falls back to WEAPONS-free
 *  default). Needed because the wire snapshot only carries display hp, not max. */
function maxHpForRole(start: DuelStartMsg | null, role: DuelRole): number {
  if (!start) return 100;
  return role === "lander" ? start.lander.maxHp : start.owner.maxHp;
}

// ─────────────────────────────────────────────────────────────────────────────
// FIGHTER (RE)CONSTRUCTION FROM THE WIRE
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Build a full FighterState from an authoritative snapshot fighter, preserving
 * locally-tracked fields the wire omits (velocities, ammo, lastFireTick). The
 * wire is lossy by design (rounded pose, display hp, no velocity) so we trust
 * the server for POSE + HP + ALIVE + WEAPON and carry forward the prediction's
 * kinematic detail — replaying the unacked inputs over this is what converges
 * the two. `prev` is the previous predicted self fighter (or null on the very
 * first snapshot, where we start kinematically at rest).
 */
function fighterFromWire(
  wf: DuelStateFighter,
  maxHp: number,
  prev: FighterState | null,
): FighterState {
  return {
    pos: { x: wf.x, z: wf.z },
    y: wf.y,
    // Velocities are NOT on the wire. Carry the prediction's last velocity so
    // the replayed inputs integrate from a believable kinematic base; on the
    // first snapshot start at rest. (A small velocity error self-corrects every
    // snapshot — it never accumulates because we re-anchor pos to the server.)
    vx: prev ? prev.vx : 0,
    vz: prev ? prev.vz : 0,
    vy: prev ? prev.vy : 0,
    yaw: wf.yaw,
    pitch: wf.pitch,
    hp: wf.hp,
    maxHp,
    weapon: wf.weapon,
    // Ammo / lastFireTick are local bookkeeping for the prediction integrator.
    // They don't affect movement; carry them so cadence-gated fire prediction
    // stays plausible between snapshots.
    ammo: prev
      ? { rifle: prev.ammo.rifle, launcher: prev.ammo.launcher, melee: prev.ammo.melee }
      : { rifle: WEAPONS.rifle.ammo, launcher: WEAPONS.launcher.ammo, melee: WEAPONS.melee.ammo },
    lastFireTick: prev ? prev.lastFireTick : -1,
    // Reload state is local prediction bookkeeping (not on the wire) — carry it
    // from the previous prediction, or "not reloading" (-1) on the first frame.
    reloadEndTick: prev ? prev.reloadEndTick : -1,
    alive: wf.alive,
  };
}

function renderFromFighter(
  role: DuelRole,
  f: FighterState,
  firing: boolean,
): RenderFighter {
  return {
    role,
    x: f.pos.x,
    y: f.y,
    z: f.pos.z,
    yaw: f.yaw,
    pitch: f.pitch,
    hp: f.hp,
    maxHp: f.maxHp,
    weapon: f.weapon,
    alive: f.alive,
    firing,
  };
}

function renderFromWire(wf: DuelStateFighter, maxHp: number): RenderFighter {
  return {
    role: wf.role,
    x: wf.x,
    y: wf.y,
    z: wf.z,
    yaw: wf.yaw,
    pitch: wf.pitch,
    hp: wf.hp,
    maxHp,
    weapon: wf.weapon,
    alive: wf.alive,
    firing: wf.firing,
  };
}

/** Lerp two authoritative snapshot fighters → a render fighter. `firing` is the
 *  newer frame's flag (a flash is an edge; show it on arrival). */
function interpFighters(
  a: DuelStateFighter,
  b: DuelStateFighter,
  t: number,
  maxHp: number,
): RenderFighter {
  return {
    role: b.role,
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t),
    yaw: lerpAngle(a.yaw, b.yaw, t),
    pitch: lerp(a.pitch, b.pitch, t),
    hp: b.hp,
    maxHp,
    weapon: b.weapon,
    alive: b.alive,
    firing: b.firing,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// THE HOOK
// ─────────────────────────────────────────────────────────────────────────────
export function useDuel(): DuelClientState {
  // ── Identity / lifecycle (drives re-render on start/end + phase flips) ──────
  const [start, setStart] = useState<DuelStartMsg | null>(null);
  const [phase, setPhase] = useState<DuelWirePhase | "idle">("idle");
  const [outcome, setOutcome] = useState<DuelRole | null>(null);
  // Phase 57 (juice): recent hit/kill feed for the HUD + SFX, fed from
  // duel:event (which the hook previously ignored). Capped + time-pruned.
  const [feed, setFeed] = useState<DuelFeedEvent[]>([]);
  const feedId = useRef(0);

  // ── Render-frame output (updated each rAF; React state so the scene re-reads) ─
  const [renderState, setRenderState] = useState<{
    fighters: Record<DuelRole, RenderFighter>;
    countdownMsLeft: number;
    roundMsLeft: number;
    selfAmmo: number;
    selfMagSize: number;
    selfReloading: boolean;
  } | null>(null);

  // ── Refs (mutated by socket + rAF without forcing renders) ──────────────────
  // The two most-recent authoritative snapshots (b is newest). Used for opponent
  // (and spectator) interpolation.
  const snapA = useRef<DuelStateMsg | null>(null);
  const snapB = useRef<DuelStateMsg | null>(null);
  /** Local clock (performance.now) when snapB arrived — interpolation anchor. */
  const snapBAt = useRef<number>(0);

  /** The reconciled, locally-predicted self FighterState (rendered for self). */
  const predicted = useRef<FighterState | null>(null);
  /** Ring buffer of locally-sent inputs awaiting ack (seq-ordered). */
  const inputBuffer = useRef<DuelInput[]>([]);
  /** Next seq to stamp. Monotonic for the lifetime of one duel. */
  const nextSeq = useRef<number>(0);
  /** Accumulated (un-flushed) input intent since the last send tick. Look deltas
   *  sum; jump/fire latch (true if pressed any sub-frame); move/weapon last-wins. */
  const pendingIntent = useRef<Omit<DuelInput, "seq">>({ ...NEUTRAL_INPUT });
  const lastSendAt = useRef<number>(0);

  /** Local role + the live socket id we matched it from. Refs so the rAF loop and
   *  socket handlers read the current value without a stale closure. */
  const roleRef = useRef<"lander" | "owner" | "spectator">("spectator");
  const startRef = useRef<DuelStartMsg | null>(null);
  /** The 'start' duel:event clocks (countdown ms + round deadline wall-clock). */
  const clocks = useRef<{ countdownMs: number; roundDeadlineAt: number } | null>(null);
  /** Ref mirror of `phase` so the volatile-snapshot handler can compare without
   *  re-subscribing (the subscription effect must not re-run per phase flip). */
  const phaseRef = useRef<DuelWirePhase | "idle">("idle");
  /** Local Date.now() at the first countdown frame — the proxy anchor we count
   *  the cosmetic countdown timer down from (the absolute server start instant
   *  isn't on the wire; see computeClocks). Reset per duel. */
  const countdownAnchor = useRef<number>(0);

  const socket = useMemo(() => duelSocket(), []);

  // ── ROLE DERIVATION ─────────────────────────────────────────────────────────
  // Phase 58: match the client's STABLE playerId (survives reconnect), NOT the
  // live socket.id (a reconnect mints a new one → would demote a rejoining
  // combatant to spectator). See myPlayerId / duelSocket.ts DuelStartMsg.
  function deriveRole(s: DuelStartMsg): "lander" | "owner" | "spectator" {
    return deriveRoleStable(s, myPlayerId(), socket.id ?? "");
  }

  // ── SOCKET SUBSCRIPTIONS ─────────────────────────────────────────────────────
  useEffect(() => {
    // Audit fix: the duel must TEAR DOWN on the client. Holds the timeout that
    // resets to idle a few seconds after the outcome card, so DuelLayer
    // unmounts DuelScene (frees the overlay WebGL context) and DuelControls
    // releases pointer lock. Without this `start` never returns to null.
    let endTimerId: ReturnType<typeof setTimeout> | undefined;
    const DUEL_OUTCOME_DISPLAY_MS = 4500;

    const onStart = (msg: DuelStartMsg) => {
      if (endTimerId) { clearTimeout(endTimerId); endTimerId = undefined; }
      setFeed([]);
      resetDuelShake();
      // Reset all per-duel netcode state for a fresh duel.
      snapA.current = null;
      snapB.current = null;
      snapBAt.current = 0;
      predicted.current = null;
      inputBuffer.current = [];
      nextSeq.current = 0;
      pendingIntent.current = { ...NEUTRAL_INPUT };
      lastSendAt.current = 0;
      // NOTE: do NOT null clocks here. The server emits duel:event{start} (which
      // carries the clocks) BEFORE the room-level duel:start, so onEvent has
      // already set clocks.current for THIS duel by the time onStart runs —
      // nulling it would wipe the fresh clocks and freeze the round timer at
      // 0:00. Clocks are owned by onEvent(start) and cleared on duel end below.
      startRef.current = msg;
      roleRef.current = deriveRole(msg);
      setStart(msg);
      setOutcome(null);
      setPhase("countdown");
    };

    const onState = (msg: DuelStateMsg) => {
      // Shift snapshots: previous-newest → older, incoming → newest.
      snapA.current = snapB.current;
      snapB.current = msg;
      snapBAt.current = (typeof performance !== "undefined" ? performance.now() : Date.now());
      // First-ever snapshot has no predecessor to lerp from; clone it so the
      // opponent has something to render against until the second arrives.
      if (!snapA.current) snapA.current = msg;

      if (msg.phase !== phaseRef.current) setPhase(msg.phase);
      reconcileSelf(msg);
    };

    const onEvent = (ev: DuelEventMsg) => {
      if (ev.kind === "start") {
        clocks.current = { countdownMs: ev.countdownMs, roundDeadlineAt: ev.roundDeadlineAt };
      } else if (ev.kind === "hit" || ev.kind === "kill") {
        // Phase 57: surface hits/kills to the HUD + SFX (previously dropped),
        // and shake the camera — harder when SELF is involved.
        const self = roleRef.current;
        const now = typeof performance !== "undefined" ? performance.now() : Date.now();
        const damage = ev.kind === "hit" ? ev.damage : 0;
        if (ev.kind === "kill") {
          triggerDuelShake(ev.target === self ? 1.4 : ev.attacker === self ? 0.85 : 0.6, 420);
        } else {
          triggerDuelShake(ev.target === self ? 0.45 + Math.min(0.5, damage / 80) : ev.attacker === self ? 0.22 : 0.14);
        }
        const entry: DuelFeedEvent = { id: ++feedId.current, kind: ev.kind, attacker: ev.attacker, target: ev.target, damage, at: now };
        setFeed((prev) => [...prev.filter((e) => now - e.at < 4500), entry].slice(-8));
      } else if (ev.kind === "end") {
        setOutcome(ev.winner);
        setPhase("ending");
        // Display the outcome card, then fully reset to idle → DuelLayer
        // unmounts the scene, pointer lock releases, the next duel starts clean.
        if (endTimerId) clearTimeout(endTimerId);
        endTimerId = setTimeout(() => {
          startRef.current = null;
          roleRef.current = "spectator";
          clocks.current = null; // clear the round clocks between duels
          setStart(null);
          setOutcome(null);
          setPhase("idle");
          setFeed([]);
          resetDuelShake();
        }, DUEL_OUTCOME_DISPLAY_MS);
      }
      // hit/kill are for Agent C's HUD/feed/SFX; the hook ignores them (they're
      // already reflected in the snapshot hp). Re-emitted untouched on the bus.
    };

    socket.on("duel:start", onStart);
    socket.on("duel:state", onState);
    socket.on("duel:event", onEvent);

    // Solo "Test 1v1": now that the listeners above are attached, fire the
    // practice request (if one is pending) so the server's reliable "duel:start"
    // reply can't arrive before we're listening. Consumed once (StrictMode-safe).
    const practiceCb = consumePracticeRequest();
    if (practiceCb) {
      socket.emit("duel:practice", {}, (ack: { ok?: boolean; error?: string } | undefined) => {
        if (ack?.ok) practiceCb(true);
        else practiceCb(false, ack?.error);
      });
    }

    return () => {
      if (endTimerId) clearTimeout(endTimerId);
      socket.off("duel:start", onStart);
      socket.off("duel:state", onState);
      socket.off("duel:event", onEvent);
    };
    // socket is a stable singleton; reconcileSelf reads refs, not closures.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [socket]);

  // Keep the phase ref mirror current so onState/flushInput read it cheaply.
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  // ── CLIENT-SIDE PREDICTION / RECONCILIATION ──────────────────────────────────
  /**
   * Rebuild the predicted self fighter from the authoritative snapshot and
   * replay every still-unacked local input through the SAME stepDuel. This is
   * the determinism contract: identical inputs over identical physics converge
   * to the server's eventual state, so there is no rubber-banding.
   */
  function reconcileSelf(msg: DuelStateMsg): void {
    const role = roleRef.current;
    if (role === "spectator") return; // spectators never predict

    const selfWire = msg.fighters.find((f) => f.role === role);
    if (!selfWire) return;

    // Drop inputs the server has already consumed (ackSeqByRole) from the buffer.
    const ackSeq = msg.ackSeqByRole[role];
    const buf = inputBuffer.current;
    const stillUnacked = buf.filter((i) => i.seq > ackSeq);
    inputBuffer.current = stillUnacked;

    // Anchor: a fresh sim whose self fighter is the server's authoritative state
    // (pose/hp/alive/weapon from the wire; kinematic detail carried from the
    // last prediction). The opponent slot is a placeholder — it's fed NULL input
    // and never rendered from this sim, so its exact contents don't matter for
    // the self result (stepDuel processes movement off pre-step positions, and
    // the only cross-fighter coupling is fire resolution, which we don't trust
    // client-side anyway — hp comes authoritatively from the next snapshot).
    const maxHp = maxHpForRole(startRef.current, role);
    const selfFighter = fighterFromWire(selfWire, maxHp, predicted.current);

    const arena = startRef.current ? arenaFor(startRef.current) : ARENA_DEFAULT;
    let sim = anchorSim(role, selfFighter, arena);

    // Replay unacked inputs (opponent idle) to re-derive the predicted present.
    // Same stepDuel + same inputs ⇒ converges to the server's eventual state.
    for (let i = 0; i < stillUnacked.length; i++) {
      sim = stepDuel(sim, stepInputsFor(role, stillUnacked[i]), DUEL_DT);
    }

    predicted.current = cloneState(sim).fighters[role];
  }

  /** A minimal one-tick sim anchored on the authoritative self fighter. The
   *  opponent is a harmless full-HP placeholder at its spawn (never rendered
   *  from here). Arena is shared by reference (immutable). */
  function anchorSim(role: DuelRole, self: FighterState, arena: ArenaSpec): DuelSimState {
    const base = createDuelState(self.maxHp, self.maxHp, arena);
    const sim = cloneState(base);
    sim.fighters[role] = self;
    return sim;
  }

  // ── INPUT SEND (throttled, buffered, seq-stamped) ─────────────────────────────
  function sendInput(partial: Partial<Omit<DuelInput, "seq">>): void {
    const p = pendingIntent.current;
    // Accumulate look deltas across sub-tick frames; latch jump/fire; move +
    // weapon are last-wins (the freshest intent at flush time).
    if (partial.lookDX !== undefined) p.lookDX += partial.lookDX;
    if (partial.lookDY !== undefined) p.lookDY += partial.lookDY;
    if (partial.moveX !== undefined) p.moveX = partial.moveX;
    if (partial.moveZ !== undefined) p.moveZ = partial.moveZ;
    if (partial.jump) p.jump = true;
    if (partial.fire !== undefined) p.fire = partial.fire || p.fire;
    if (partial.ads !== undefined) p.ads = partial.ads; // level state (held)
    if (partial.sprint !== undefined) p.sprint = partial.sprint; // level state
    if (partial.reload) p.reload = true; // edge-latched, consumed on flush
    if (partial.switchWeapon !== undefined) p.switchWeapon = partial.switchWeapon;
  }

  /** Flush the accumulated intent as one seq-stamped DuelInput at most once per
   *  tick: buffer it for replay, locally predict it forward immediately (zero-
   *  latency feel), and emit it. Called from the rAF loop. */
  function flushInput(nowMs: number): void {
    const role = roleRef.current;
    if (role === "spectator") return;
    if (phaseRef.current !== "live") {
      // Don't send during countdown/ending; just decay any latched intent so a
      // press held across the countdown boundary doesn't fire stale on go.
      pendingIntent.current = { ...NEUTRAL_INPUT };
      return;
    }
    if (nowMs - lastSendAt.current < SEND_INTERVAL_MS) return;
    lastSendAt.current = nowMs;

    const intent = pendingIntent.current;
    const input: DuelInput = {
      moveX: intent.moveX,
      moveZ: intent.moveZ,
      lookDX: intent.lookDX,
      lookDY: intent.lookDY,
      jump: intent.jump,
      fire: intent.fire,
      ads: intent.ads,
      sprint: intent.sprint,
      reload: intent.reload,
      switchWeapon: intent.switchWeapon,
      seq: nextSeq.current++,
    };
    // Reset the accumulator (look deltas consumed; jump edge consumed; keep the
    // held move/fire so a continuously-held key keeps driving each tick).
    pendingIntent.current = {
      moveX: intent.moveX,
      moveZ: intent.moveZ,
      lookDX: 0,
      lookDY: 0,
      jump: false,
      fire: intent.fire,
      ads: intent.ads, // held until released
      sprint: intent.sprint,
      reload: false, // edge consumed
      switchWeapon: null,
    };

    // Buffer for reconciliation replay (bounded ring).
    const buf = inputBuffer.current;
    buf.push(input);
    if (buf.length > INPUT_BUFFER_MAX) buf.shift();

    // Immediate local prediction: step the current predicted self one tick so it
    // responds this frame, not after the round-trip.
    if (predicted.current) {
      const arena = startRef.current ? arenaFor(startRef.current) : ARENA_DEFAULT;
      const sim = stepDuel(
        anchorSim(role, predicted.current, arena),
        stepInputsFor(role, input),
        DUEL_DT,
      );
      predicted.current = cloneState(sim).fighters[role];
    }

    emitDuelInput(socket, input);
  }

  // ── RENDER LOOP (rAF): compose the per-frame fighters + countdown clocks ──────
  useEffect(() => {
    if (!start) return;
    let raf = 0;
    let cancelled = false;

    const frame = () => {
      if (cancelled) return;
      const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      flushInput(nowMs);

      const role = roleRef.current;
      const s = startRef.current;
      const b = snapB.current;
      const a = snapA.current ?? b;

      if (s && b && a) {
        // Interpolation factor: how far render time (now − INTERP_DELAY) sits
        // between snapA and snapB. Clamped to [0,1] — never extrapolate past the
        // newest snapshot (extrapolation overshoots on a stall).
        const renderAt = nowMs - INTERP_DELAY_MS;
        const span = SEND_INTERVAL_MS; // nominal gap between authoritative frames
        let t = (renderAt - (snapBAt.current - span)) / span;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;

        const fighters = {} as Record<DuelRole, RenderFighter>;
        for (let i = 0; i < ROLE_ORDER.length; i++) {
          const r = ROLE_ORDER[i];
          const maxHp = maxHpForRole(s, r);
          const wfA = a.fighters.find((f) => f.role === r);
          const wfB = b.fighters.find((f) => f.role === r);
          if (!wfB) continue;

          if (role !== "spectator" && r === role) {
            // SELF: client-predicted (never interpolated). Fall back to the
            // latest authoritative pose until the first prediction exists.
            const pf = predicted.current;
            fighters[r] = pf
              ? renderFromFighter(r, pf, wfB.firing)
              : renderFromWire(wfB, maxHp);
          } else {
            // OPPONENT (or both, for spectators): interpolate the two snapshots.
            fighters[r] = wfA
              ? interpFighters(wfA, wfB, t, maxHp)
              : renderFromWire(wfB, maxHp);
          }
        }
        // Guarantee both roles exist (defensive: a malformed frame).
        for (let i = 0; i < ROLE_ORDER.length; i++) {
          const r = ROLE_ORDER[i];
          if (!fighters[r]) {
            const wfB = b.fighters.find((f) => f.role === r);
            fighters[r] = wfB
              ? renderFromWire(wfB, maxHpForRole(s, r))
              : zeroFighter(r, maxHpForRole(s, r));
          }
        }

        // Countdown / round clocks off the 'start' event wall-clock deadlines.
        const { countdownMsLeft, roundMsLeft } = computeClocks();
        // Live ammo for the HUD, read off the client-predicted self fighter so it
        // counts down the instant you fire and reflects an in-progress reload.
        const pf = predicted.current;
        const selfIsCombatant = role !== "spectator" && pf != null;
        const selfAmmo = selfIsCombatant ? pf!.ammo[pf!.weapon] : 0;
        const selfMagSize = selfIsCombatant ? WEAPONS[pf!.weapon].ammo : 0;
        const selfReloading = selfIsCombatant && pf!.reloadEndTick >= 0;
        setRenderState({ fighters, countdownMsLeft, roundMsLeft, selfAmmo, selfMagSize, selfReloading });
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start]);

  /** Derive the HUD countdown + round-time-left (ms) from the start event's
   *  wall-clock deadlines. Server stamps Date.now()-based deadlines; the client
   *  reads its own Date.now(). A few hundred ms of clock skew is cosmetic for a
   *  countdown so we don't bother with a sync handshake. */
  function computeClocks(): { countdownMsLeft: number; roundMsLeft: number } {
    const c = clocks.current;
    if (!c) return { countdownMsLeft: 0, roundMsLeft: 0 };
    const now = Date.now();
    // The start event fires at duel creation; countdown ends countdownMs later.
    // We don't get the absolute start instant, but roundDeadlineAt − roundMs is
    // the live-combat start; roundDeadlineAt itself is the bell. We expose:
    //   countdownMsLeft: time until combat (countdown end), clamped ≥ 0
    //   roundMsLeft:     time until the round bell, clamped ≥ 0
    const roundMsLeft = Math.max(0, c.roundDeadlineAt - now);
    // countdown end = roundDeadlineAt − DUEL_ROUND_MS, but DUEL_ROUND_MS isn't on
    // the client. Phase is the authoritative signal for "still counting down";
    // when the server says 'live', countdown is over. So: while phaseRef is
    // 'countdown' show the remaining countdown derived from countdownMs measured
    // from first paint; once 'live', it's 0.
    let countdownMsLeft = 0;
    if (phaseRef.current === "countdown") {
      // Best-effort: assume the countdown ends countdownMs after we received the
      // start event. We anchor on the first snapshot time as a proxy for "now ≈
      // duel start" (the runtime emits a snapshot immediately on creation).
      const anchor = countdownAnchor.current;
      if (anchor === 0) {
        countdownAnchor.current = now;
        countdownMsLeft = c.countdownMs;
      } else {
        countdownMsLeft = Math.max(0, c.countdownMs - (now - anchor));
      }
    }
    return { countdownMsLeft, roundMsLeft };
  }

  // Reset the countdown anchor whenever a new duel starts.
  useEffect(() => {
    countdownAnchor.current = 0;
  }, [start]);

  // ── ASSEMBLE THE PUBLIC STATE ─────────────────────────────────────────────────
  // Phase 58: derive role from the stable playerId (survives reconnect).
  const role: "lander" | "owner" | "spectator" = start ? deriveRoleStable(start, myPlayerId(), socket.id ?? "") : "spectator";
  const arena = start ? arenaFor(start) : ARENA_DEFAULT;
  const names: Record<DuelRole, string> = {
    lander: start?.lander.name ?? "Lander",
    owner: start?.owner.name ?? "Owner",
  };

  const fighters: Record<DuelRole, RenderFighter> =
    renderState?.fighters ?? defaultFighters(arena, names);

  return {
    active: !!start,
    role,
    phase: start ? (phase === "idle" ? "countdown" : phase) : "idle",
    fighters,
    arena,
    names,
    outcome,
    countdownMsLeft: renderState?.countdownMsLeft ?? 0,
    roundMsLeft: renderState?.roundMsLeft ?? 0,
    selfAmmo: renderState?.selfAmmo ?? WEAPONS.rifle.ammo,
    selfMagSize: renderState?.selfMagSize ?? WEAPONS.rifle.ammo,
    selfReloading: renderState?.selfReloading ?? false,
    feed,
    sendInput,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// MODULE-LEVEL PURE HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/** The stepDuel input pair for a self-only prediction step: the local
 *  combatant's input on its role slot, the opponent idle (null). Replaying these
 *  reuses the proven deterministic core for the self fighter only — opponent hp
 *  is never trusted client-side (it arrives authoritatively each snapshot). */
function stepInputsFor(
  role: "lander" | "owner",
  input: DuelInput,
): { lander: DuelInput | null; owner: DuelInput | null } {
  return role === "lander" ? { lander: input, owner: null } : { lander: null, owner: input };
}

/** Stable (closure-free) role derivation for the render-phase assembly. Phase 58:
 *  matches the client's STABLE playerId against the combatants' playerIds (NOT
 *  socket.id — which changes on reconnect and would demote a rejoiner). */
function deriveRoleStable(
  s: DuelStartMsg,
  playerId: string,
  socketId: string,
): "lander" | "owner" | "spectator" {
  if (playerId && playerId === s.lander.playerId) return "lander";
  if (playerId && playerId === s.owner.playerId) return "owner";
  // Fallback for the no-session case (e.g. the solo "Test 1v1" practice duel
  // started from the landing page, where there's no stored playerId yet): match
  // the LIVE socket id. Safe — a real player's stable playerId already matched
  // above, so this never demotes a reconnecting combatant (its playerId hits).
  if (socketId && socketId === s.lander.socketId) return "lander";
  if (socketId && socketId === s.owner.socketId) return "owner";
  return "spectator";
}

/** The arena for a duel. Phase 55b only ships ARENA_DEFAULT; the start message
 *  carries an arenaId so future arenas slot in here without touching callers. */
function arenaFor(_s: DuelStartMsg): ArenaSpec {
  // Only one arena exists (gulag-v1 === ARENA_DEFAULT). Match by id when more
  // arrive; for now always the default (kept a function so the lookup is local).
  return ARENA_DEFAULT;
}

function zeroFighter(role: DuelRole, maxHp: number): RenderFighter {
  return {
    role,
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    pitch: 0,
    hp: maxHp,
    maxHp,
    weapon: "rifle",
    alive: true,
    firing: false,
  };
}

/** Pre-snapshot placeholder fighters at their spawns (so the scene can mount a
 *  pose before the first 'duel:state' arrives). */
function defaultFighters(
  arena: ArenaSpec,
  _names: Record<DuelRole, string>,
): Record<DuelRole, RenderFighter> {
  const mk = (role: DuelRole): RenderFighter => ({
    role,
    x: arena.spawns[role].x,
    y: 0,
    z: arena.spawns[role].z,
    yaw: arena.spawnYaw[role],
    pitch: 0,
    hp: 100,
    maxHp: 100,
    weapon: "rifle",
    alive: true,
    firing: false,
  });
  return { lander: mk("lander"), owner: mk("owner") };
}
