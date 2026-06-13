// Phase 58: Rent Gulag — DISCONNECT / REJOIN / FORFEIT hardening tests.
//   cd server && npx tsc && node dist/duel-disconnect.test.js
//
// (The runner script sets short MONOPOLY_DUEL_* timing env so the real 30 Hz
//  runtime forfeits in tens of ms instead of tens of seconds — see the foot of
//  this file for the exact values it expects, and the npm/shell invocation.)
//
// What this suite proves (docs/rent-gulag-architecture.md §7 + Appendix A):
//
//   1. FORFEIT TRUTH-TABLE — MONEY MAPPING (the load-bearing invariant). For the
//      {lander,owner} × {die, idle, disconnect, timeout/cap} grid, the LOSER's
//      money result is mapped by resolveDuel:
//          lander loses  → owner wins  → rent PAID
//          owner  loses  → lander wins → rent WAIVED
//      and we assert NO quadrant lets a player do strictly BETTER on money by
//      misbehaving: a losing lander who idles/disconnects PAYS exactly the rent —
//      never less than dying; a losing owner can never turn a loss into a
//      rent-collect by stalling. (resolveDuel money mapping — clockless.)
//
//   2. RUNTIME FORFEIT DECISION (which ROLE the live runtime declares the winner
//      for each misbehavior): lander silent → owner wins; owner silent → lander
//      wins; both silent → owner wins; hard cap with both present → owner wins;
//      disconnect-grace expiry → the present combatant wins. (Real runtime, short
//      env timers, awaited onResolve.)
//
//   3. REJOIN REMAP — remapSocketId rewrites gs.activeDuel.{lander,owner}SocketId
//      AND reaches into the LIVE runtime: the reconnecting combatant keeps its
//      ROLE (by stable playerId), its live HP is PRESERVED, the new socket id is
//      now the combatant socket, and the runtime's disconnect-grace is cleared
//      (markReconnected). A spectator's id is migrated too.
//
//   4. markDisconnected is DUEL-AWARE: a combatant socket drop flags the runtime
//      (isDisconnected) without instantly stranding/resolving the duel.
//
//   5. TEARDOWN — teardownRoom (the single chokepoint) leaves no activeDuels
//      entry and deletes the room.
//
// Same harness shape as the other suites (assertEq/assertTrue, prints
// "N passed, M failed", exits non-zero on failure).

import {
  initGameState,
  beginDuel,
  resolveDuel,
  remapSocketId,
  markDisconnected,
  teardownRoom,
  type GameState,
  type Player,
  type Room,
} from "./index";
import { activeDuels, teardownDuel, DuelRuntime, type DuelOutcome } from "./duel-runtime";
import type { DuelRole } from "./duel-sim";

let passes = 0;
let failures = 0;

function assertEq(label: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) {
    passes += 1;
    console.log(`  PASS ${label} = ${JSON.stringify(got)}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
}

function assertTrue(label: string, cond: boolean, extra?: string) {
  if (cond) {
    passes += 1;
    console.log(`  PASS ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${label}${extra ? " :: " + extra : ""}`);
  }
}

// A minimal fake socket.io server: `io.to(code).emit` + `.volatile.emit`.
function fakeIo(): any {
  const sink = {
    emit: (_e: string, _p?: unknown) => {},
    volatile: { emit: (_e: string, _p?: unknown) => {} },
  };
  return { to: (_c: string) => sink };
}

const BOARDWALK = 39; // base rent $50 — a real, >0, override-free rent.

// Build a room mid-turn where Alice (lander) landed on Bob's (owner) Boardwalk.
function mkRoom(code: string): { room: Room; gs: GameState } {
  const players: Player[] = [
    { socketId: "alice", name: "Alice", color: "#e74c3c", isHost: true, playerId: "pid-A" },
    { socketId: "bob", name: "Bob", color: "#3498db", isHost: false, playerId: "pid-B" },
  ];
  const gs = initGameState(players);
  gs.propertyOwnership[BOARDWALK] = "bob";
  gs.players[0].position = BOARDWALK;
  gs.currentTurnIdx = 0;
  gs.turnPhase = "animating-move";
  gs.lastRoll = [3, 4];
  gs.lastMove = {
    seq: 1,
    playerSocketId: "alice",
    d1: 3, d2: 4, isDoubles: false,
    path: [BOARDWALK], teleportLast: false, passedGo: false,
    events: [],
    trajectory: null,
  };
  const room: Room = {
    code,
    players: players.map((p) => ({ ...p })),
    phase: "in-game",
    createdAt: Date.now(),
    gameState: gs,
    playerStats: {},
    chatMessages: [],
    achievementsByPlayer: {},
    freeParkingPot: 0,
  };
  return { room, gs };
}

// Start a real duel through beginDuel (the production path) and immediately tear
// down the .unref()'d interval so the resolveDuel money tests are clockless. This
// is the same shape duel-rent.test uses.
function startAndStop(code: string): { room: Room; gs: GameState } {
  const { room, gs } = mkRoom(code);
  const io = fakeIo();
  gs.players[0].money = 1500;
  gs.players[1].money = 1500;
  beginDuel(io, room, gs, {
    tileIdx: BOARDWALK,
    landerSocketId: "alice",
    ownerSocketId: "bob",
    rent: 50,
    reason: "rent on Boardwalk",
  });
  gs.turnPhase = "dueling";
  teardownDuel(code);
  return { room, gs };
}

// ════════════════════════════════════════════════════════════════════════════
// (1) FORFEIT TRUTH-TABLE — money mapping via resolveDuel (clockless).
//     Each "loser via reason X" must produce EXACTLY the honest-loss money.
// ════════════════════════════════════════════════════════════════════════════
console.log("== (1) forfeit truth-table: loser-by-reason → rent money mapping ==");

// The reasons a combatant can lose by. die/idle/disconnect/timeout all funnel
// through the SAME resolveDuel(outcome) — the money depends ONLY on who won, so
// a misbehaving loser can never beat the honest (die) loser on money.
const LOSE_REASONS = ["hp", "idle", "disconnect", "timeout", "cap"] as const;

// 1a. LANDER loses (owner wins) → rent PAID — identical $ for every reason.
for (const reason of LOSE_REASONS) {
  const code = `DCM-L-${reason}`;
  const { room, gs } = startAndStop(code);
  resolveDuel(fakeIo(), room, "owner-won", reason);
  assertEq(`lander-loses[${reason}]: lander paid $50`, gs.players[0].money, 1450);
  assertEq(`lander-loses[${reason}]: owner collected $50`, gs.players[1].money, 1550);
  assertEq(`lander-loses[${reason}]: duel cleared`, gs.activeDuel, null);
}

// 1b. OWNER loses (lander wins) → rent WAIVED — identical $ for every reason.
for (const reason of LOSE_REASONS) {
  const code = `DCM-O-${reason}`;
  const { room, gs } = startAndStop(code);
  resolveDuel(fakeIo(), room, "lander-won", reason);
  assertEq(`owner-loses[${reason}]: lander paid $0 (waived)`, gs.players[0].money, 1500);
  assertEq(`owner-loses[${reason}]: owner collected $0`, gs.players[1].money, 1500);
  assertEq(`owner-loses[${reason}]: duel cleared`, gs.activeDuel, null);
}

// 1c. NO-DODGE INVARIANT. Concretely cross-check that the worst honest lander
//     outcome (die → pay rent) is NOT improved by any misbehavior:
//       money(lander | lander idles)      == money(lander | lander dies)
//       money(lander | lander disconnects) == money(lander | lander dies)
//     i.e. a losing lander can never pay LESS by idling/quitting than by dying.
{
  const dieMoney = (() => {
    const { room, gs } = startAndStop("DCM-INV-die");
    resolveDuel(fakeIo(), room, "owner-won", "hp");
    return gs.players[0].money;
  })();
  const idleMoney = (() => {
    const { room, gs } = startAndStop("DCM-INV-idle");
    resolveDuel(fakeIo(), room, "owner-won", "idle");
    return gs.players[0].money;
  })();
  const dcMoney = (() => {
    const { room, gs } = startAndStop("DCM-INV-dc");
    resolveDuel(fakeIo(), room, "owner-won", "disconnect");
    return gs.players[0].money;
  })();
  assertEq("no-dodge: idling lander pays the SAME as dying", idleMoney, dieMoney);
  assertEq("no-dodge: disconnecting lander pays the SAME as dying", dcMoney, dieMoney);
  assertTrue("no-dodge: misbehaving never pays strictly less than dying",
    idleMoney <= dieMoney && dcMoney <= dieMoney && idleMoney === dieMoney);
}

// ════════════════════════════════════════════════════════════════════════════
// (2) RUNTIME FORFEIT DECISION — which ROLE the live runtime declares winner.
//     Real runtime, short env timers, awaited onResolve. A "heartbeat" keeps the
//     designated alive fighter(s) non-silent so only the intended fighter(s)
//     forfeit.
// ════════════════════════════════════════════════════════════════════════════

// Drive a real runtime: keep `aliveRoles` fed with input so they never go silent;
// resolve with the runtime's chosen winner. Times out defensively.
function runRuntime(
  code: string,
  opts: {
    aliveRoles: DuelRole[];
    disconnect?: DuelRole[]; // roles whose socket we report dropped at t0
    landerMaxHp?: number;
    ownerMaxHp?: number;
  },
): Promise<DuelOutcome> {
  return new Promise<DuelOutcome>((resolve, reject) => {
    let done = false;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      if (heartbeat) clearInterval(heartbeat);
      if (watchdog) clearTimeout(watchdog);
      teardownDuel(code);
      fn();
    };

    const rt = new DuelRuntime({
      io: fakeIo() as any,
      roomCode: code,
      lander: { role: "lander", socketId: "L-sock", playerId: "L-pid" },
      owner: { role: "owner", socketId: "O-sock", playerId: "O-pid" },
      landerMaxHp: opts.landerMaxHp ?? 100,
      ownerMaxHp: opts.ownerMaxHp ?? 100,
      onResolve: (outcome) => finish(() => resolve(outcome)),
    });
    activeDuels.set(code, rt);

    for (const r of opts.disconnect ?? []) {
      rt.onCombatantDisconnect(r === "lander" ? "L-pid" : "O-pid");
    }

    // Heartbeat: feed a fresh (monotonic-seq) input to each alive role so its
    // silence clock keeps resetting. ~10 ms ≪ DUEL_INPUT_SILENCE_MS. NOT unref'd
    // (it intentionally keeps the test process alive until onResolve fires).
    let seq = 1;
    heartbeat = setInterval(() => {
      seq += 1;
      for (const r of opts.aliveRoles) {
        rt.applyInput(r, {
          moveX: 0, moveZ: 0, lookDX: 0, lookDY: 0,
          jump: false, fire: false, switchWeapon: null, seq,
        });
      }
    }, 10);

    // Defensive watchdog so a logic bug fails loud instead of hanging the suite.
    watchdog = setTimeout(() => finish(() => reject(new Error(`runtime ${code} never resolved`))), 5000);
  });
}

async function runtimeForfeitTests(): Promise<void> {
  console.log("== (2) runtime forfeit decision (real runtime, short timers) ==");

  // lander silent (owner heartbeating) → owner wins.
  {
    const o = await runRuntime("DCR-1", { aliveRoles: ["owner"] });
    assertEq("lander silent → owner wins", o.winner, "owner");
  }
  // owner silent (lander heartbeating) → lander wins.
  {
    const o = await runRuntime("DCR-2", { aliveRoles: ["lander"] });
    assertEq("owner silent → lander wins", o.winner, "lander");
  }
  // both silent → owner wins (the house collects; matches owner-absent → charge).
  {
    const o = await runRuntime("DCR-3", { aliveRoles: [] });
    assertEq("both silent → owner wins", o.winner, "owner");
  }
  // lander socket dropped (owner heartbeating) → owner wins by disconnect-grace.
  {
    const o = await runRuntime("DCR-4", { aliveRoles: ["owner"], disconnect: ["lander"] });
    assertEq("lander disconnect → owner wins", o.winner, "owner");
    assertEq("lander disconnect → reason disconnect", o.reason, "disconnect");
  }
  // owner socket dropped (lander heartbeating) → lander wins by disconnect-grace.
  {
    const o = await runRuntime("DCR-5", { aliveRoles: ["lander"], disconnect: ["owner"] });
    assertEq("owner disconnect → lander wins", o.winner, "lander");
    assertEq("owner disconnect → reason disconnect", o.reason, "disconnect");
  }
  // both present + heartbeating → no forfeit; the hard cap fires → owner wins.
  {
    const o = await runRuntime("DCR-6", { aliveRoles: ["lander", "owner"] });
    assertEq("both present → hard cap → owner wins", o.winner, "owner");
    assertEq("both present → reason cap", o.reason, "cap");
  }
}

// ════════════════════════════════════════════════════════════════════════════
// (3) REJOIN REMAP — combatant rejoin keeps role + HP, patches live runtime.
// ════════════════════════════════════════════════════════════════════════════
function rejoinRemapTests(): void {
  console.log("== (3) rejoin remap: combatant keeps role + HP; spectators migrate ==");

  const code = "DCJ-1";
  const { room, gs } = mkRoom(code);
  const io = fakeIo();
  gs.players[0].money = 1500;
  gs.players[1].money = 1500;
  beginDuel(io, room, gs, {
    tileIdx: BOARDWALK,
    landerSocketId: "alice",
    ownerSocketId: "bob",
    rent: 50,
    reason: "rent on Boardwalk",
  });
  gs.turnPhase = "dueling";
  // The runtime's 30 Hz interval is .unref()'d and this test is fully synchronous
  // — the event loop never yields between these statements, so the interval can
  // never fire (no decay) before we tear it down. We therefore do NOT _stop() it
  // (that would mark it resolved, which would no-op the disconnect/reconnect
  // hooks we're testing); we just leave it registered so the remap reaches in.
  const rt = activeDuels.get(code)!;
  assertTrue("runtime present pre-remap", activeDuels.has(code));

  // Simulate Alice (lander) dropping mid-duel, then rejoining on a NEW socket.
  rt.onCombatantDisconnect("pid-A");
  assertTrue("lander flagged disconnected in runtime", rt.isDisconnected("lander"));

  const hpBefore = rt.hpFor("lander");
  // Move the gameState slot's socketId is what remapSocketId rebinds; emulate the
  // lobby:rejoin oldSocket→newSocket exactly as the handler does.
  remapSocketId(room, "alice", "alice-NEW");

  // 3a. coarse, serializable summary rebound.
  assertEq("activeDuel.landerSocketId rebound", gs.activeDuel?.landerSocketId, "alice-NEW");
  assertEq("activeDuel.ownerSocketId untouched", gs.activeDuel?.ownerSocketId, "bob");

  // 3b. live runtime combatant socketId rebound; ROLE preserved (by playerId).
  assertEq("runtime roleForSocket(new) === lander", rt.roleForSocket("alice-NEW"), "lander");
  assertEq("runtime roleForSocket(old) === null", rt.roleForSocket("alice"), null);
  assertEq("runtime roleForPlayer(pid-A) still lander", rt.roleForPlayer("pid-A"), "lander");

  // 3c. HP PRESERVED across the remap (the whole point — combatant resumes, not resets).
  assertEq("lander HP preserved across remap", rt.hpFor("lander"), hpBefore);

  // 3d. disconnect-grace CLEARED → the fight resumes instead of forfeiting.
  assertTrue("lander no longer flagged disconnected (markReconnected)",
    !rt.isDisconnected("lander"));

  // 3e. spectator socket migration (a watcher who reconnected on a new socket).
  rt.spectators.add("spec-OLD");
  remapSocketId(room, "spec-OLD", "spec-NEW");
  assertTrue("spectator new id present", rt.spectators.has("spec-NEW"));
  assertTrue("spectator old id gone", !rt.spectators.has("spec-OLD"));

  teardownDuel(code);
  assertTrue("runtime torn down after rejoin test", !activeDuels.has(code));
}

// ════════════════════════════════════════════════════════════════════════════
// (4) markDisconnected is DUEL-AWARE (flags runtime, doesn't strand/resolve).
// ════════════════════════════════════════════════════════════════════════════
function markDisconnectedTests(): void {
  console.log("== (4) markDisconnected is duel-aware ==");

  const code = "DCD-1";
  const { room, gs } = mkRoom(code);
  const io = fakeIo();
  gs.players[0].money = 1500;
  gs.players[1].money = 1500;
  beginDuel(io, room, gs, {
    tileIdx: BOARDWALK,
    landerSocketId: "alice",
    ownerSocketId: "bob",
    rent: 50,
    reason: "rent on Boardwalk",
  });
  gs.turnPhase = "dueling";
  const rt = activeDuels.get(code)!;
  // (Synchronous test; the .unref()'d interval never fires before teardownRoom.)

  // markDisconnected for the lander combatant must flag the runtime AND must NOT
  // resolve the duel (it stays live; the runtime's short grace decides it).
  markDisconnected(io, room, "pid-A");
  assertTrue("runtime saw lander disconnect", rt.isDisconnected("lander"));
  assertEq("duel NOT resolved by markDisconnected", gs.activeDuel == null, false);
  assertEq("turnPhase still dueling", gs.turnPhase, "dueling");
  assertTrue("runtime still registered (not stranded-resolved)", activeDuels.has(code));
  assertTrue("lander slot flagged disconnected", !!gs.players[0].disconnected);

  teardownRoom(code);
  assertTrue("room torn down", !activeDuels.has(code));
}

// ════════════════════════════════════════════════════════════════════════════
// (5) TEARDOWN chokepoint leaves no activeDuels entry + deletes the room.
// ════════════════════════════════════════════════════════════════════════════
function teardownTests(): void {
  console.log("== (5) teardownRoom chokepoint: no leaked runtime, room gone ==");

  const code = "DCT-1";
  const { room, gs } = mkRoom(code);
  const io = fakeIo();
  beginDuel(io, room, gs, {
    tileIdx: BOARDWALK,
    landerSocketId: "alice",
    ownerSocketId: "bob",
    rent: 50,
    reason: "rent on Boardwalk",
  });
  gs.turnPhase = "dueling";
  assertTrue("runtime registered before teardown", activeDuels.has(code));

  teardownRoom(code);
  assertTrue("activeDuels entry gone after teardownRoom", !activeDuels.has(code));

  // Idempotent / safe for an unknown room.
  teardownRoom("NO-SUCH-ROOM");
  teardownRoom(code);
  assertTrue("teardownRoom idempotent (no throw, still gone)", !activeDuels.has(code));
}

// ── SELF-CONTAINED TIMING ─────────────────────────────────────────────────────
// The real-runtime forfeit tests (section 2) drive the actual 30 Hz runtime,
// whose silence/forfeit/cap clocks default to TENS OF SECONDS (DUEL_IDLE_MS
// 10 s, DUEL_MAX_MS 90 s, countdown 3 s). Those defaults are frozen at module
// load (env consts), so we can't shrink them after import. To keep
// `node dist/duel-disconnect.test.js` self-contained — runnable with NO special
// env, like every other suite — we RE-EXEC ourselves once as a child with short
// MONOPOLY_DUEL_* timers set (a tiny, test-only shim; production untouched). The
// short values still exercise every code path; only the wall-clock magnitudes
// shrink. If the sentinel is already set (we ARE the child, or a caller supplied
// env), we run the tests directly.
const FAST_ENV: Record<string, string> = {
  MONOPOLY_DUEL_COUNTDOWN_MS: "0",      // go live immediately
  MONOPOLY_DUEL_INPUT_SILENCE_MS: "20", // freeze+decay threshold
  MONOPOLY_DUEL_DECAY_HP_PER_SEC: "1",  // slow — decay must never KO before forfeit
  MONOPOLY_DUEL_IDLE_MS: "120",         // idle-forfeit threshold
  MONOPOLY_DUEL_DISCONNECT_GRACE_MS: "120",
  MONOPOLY_DUEL_ROUND_MS: "100000",     // round bell never rings in test
  MONOPOLY_DUEL_MAX_MS: "300",          // hard cap fires for the both-present case
};

function reexecWithFastTimers(): boolean {
  if (process.env.MONOPOLY_DUEL_TEST_FAST === "1") return false; // already fast
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { spawnSync } = require("child_process") as typeof import("child_process");
  const res = spawnSync(process.execPath, [__filename], {
    stdio: "inherit",
    env: { ...process.env, ...FAST_ENV, MONOPOLY_DUEL_TEST_FAST: "1" },
  });
  process.exit(res.status ?? 1);
}

// ── DRIVER ──────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  if (reexecWithFastTimers()) return; // (unreachable — reexec exits)

  // Clockless tests first.
  rejoinRemapTests();
  markDisconnectedTests();
  teardownTests();
  // Then the real-runtime forfeit-decision tests (short env timers).
  await runtimeForfeitTests();

  console.log(`\nduel-disconnect.test: ${passes} passed, ${failures} failed`);
  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  console.error("duel-disconnect.test crashed:", err);
  process.exit(1);
});
