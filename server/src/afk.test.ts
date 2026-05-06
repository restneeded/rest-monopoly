// Phase 42: AFK auto-action unit tests.
//   npx tsc && node dist/afk.test.js
//
// Scope: directly exercises `fireAfkAutoAction` (the inner dispatcher) and
// the AFK_TIMER_MS env-config plumbing. The setTimeout wiring inside
// `evaluateAfkTimer` is trivial (`setTimeout(callback, AFK_TIMER_MS)`) and
// is covered by visual QA — these tests focus on the cancellation rules
// and the per-phase auto-action correctness.

import {
  initGameState,
  fireAfkAutoAction,
  AFK_TIMER_MS,
  type Player,
  type Room,
  type GameState,
} from "./index";

let passes = 0;
let failures = 0;

function assertTrue(label: string, cond: boolean) {
  if (cond) {
    passes += 1;
    console.log(`  PASS ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${label}`);
  }
}

function assertEq<T>(label: string, got: T, want: T) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) {
    passes += 1;
    console.log(`  PASS ${label} = ${JSON.stringify(got)}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
}

// Minimal in-memory io stub. Records `to(code).emit(event, payload)` calls
// so tests can assert that, e.g., `payment:received` fires when an
// auto-roll passes GO.
function makeFakeIo(): {
  emits: Array<{ target: string; event: string; payload: unknown }>;
  io: any; // eslint-disable-line @typescript-eslint/no-explicit-any
} {
  const emits: Array<{ target: string; event: string; payload: unknown }> = [];
  const io = {
    to(target: string) {
      return {
        emit(event: string, payload: unknown) {
          emits.push({ target, event, payload });
        },
      };
    },
  };
  return { emits, io };
}

function mkRoom(): { room: Room; gs: GameState } {
  const players: Player[] = [
    { socketId: "sock-A", name: "Alice", color: "#e74c3c", isHost: true,  playerId: "pid-A" },
    { socketId: "sock-B", name: "Bob",   color: "#3498db", isHost: false, playerId: "pid-B" },
  ];
  const gs = initGameState(players);
  const room: Room = {
    code: "TESTAFK",
    players,
    phase: "in-game",
    createdAt: 0,
    gameState: gs,
    playerStats: {},
    chatMessages: [],
    achievementsByPlayer: {},
    freeParkingPot: 0,
  };
  return { room, gs };
}

console.log("--- AFK_TIMER_MS env wiring ---");
{
  // Default: when MONOPOLY_AFK_TIMER_MS is unset (which is the case in this
  // test process unless the runner exports otherwise), the constant must
  // resolve to 10_000. If a tester pre-set the env to something else the
  // assertion just confirms the value was applied; we accept either path.
  const envRaw = process.env.MONOPOLY_AFK_TIMER_MS;
  if (envRaw == null) {
    assertEq("default AFK_TIMER_MS", AFK_TIMER_MS, 10_000);
  } else {
    const parsed = Math.max(1000, Number(envRaw));
    assertEq("env-driven AFK_TIMER_MS", AFK_TIMER_MS, parsed);
  }
}

console.log("\n--- awaiting-roll → auto-roll ---");
{
  const { room, gs } = mkRoom();
  assertEq("starts at awaiting-roll", gs.turnPhase, "awaiting-roll");
  const beforeIdx = gs.currentTurnIdx;
  const { io } = makeFakeIo();
  fireAfkAutoAction(io as any, room); // eslint-disable-line @typescript-eslint/no-explicit-any
  assertEq("turn idx unchanged (still active player's turn)", gs.currentTurnIdx, beforeIdx);
  assertEq("phase advances to animating-move", gs.turnPhase, "animating-move");
  assertTrue("lastMove recorded", gs.lastMove != null);
  assertTrue("dice rolled (1-6 each)",
    !!gs.lastMove && gs.lastMove.d1 >= 1 && gs.lastMove.d1 <= 6 &&
    gs.lastMove.d2 >= 1 && gs.lastMove.d2 <= 6);
  const events = gs.lastMove?.events ?? [];
  assertTrue("events note auto-roll",
    events.some((e) => /auto-rolled \(idle\)/.test(e)));
}

console.log("\n--- animating-move → auto-end-turn ---");
{
  const { room, gs } = mkRoom();
  // Stage: it's Alice's turn, dice landed her on GO (tile 0 — owned by
  // nobody, no-op landing). Server side flow: roll → animating-move →
  // end-turn → finalizeTurn → next idx.
  gs.turnPhase = "animating-move";
  gs.lastMove = {
    seq: 1, playerSocketId: "sock-A", d1: 2, d2: 3, isDoubles: false,
    path: [2, 3, 4, 5], teleportLast: false, passedGo: false,
    events: [], trajectory: null,
  };
  gs.players[0].position = 5; // Reading Railroad — buyable
  const { io } = makeFakeIo();
  fireAfkAutoAction(io as any, room); // eslint-disable-line @typescript-eslint/no-explicit-any
  // Reading Railroad is unowned → resolveLanding parks at awaiting-buy-decision.
  assertEq("phase parks at awaiting-buy-decision", gs.turnPhase, "awaiting-buy-decision");
  assertTrue("pendingPurchase set", gs.pendingPurchase != null);
  assertEq("currentTurnIdx unchanged (decision still pending)", gs.currentTurnIdx, 0);
}

console.log("\n--- awaiting-buy-decision → auto-skip-buy ---");
{
  const { room, gs } = mkRoom();
  gs.turnPhase = "awaiting-buy-decision";
  gs.players[0].position = 5;
  gs.pendingPurchase = { tileIdx: 5, price: 200 };
  gs.lastMove = {
    seq: 1, playerSocketId: "sock-A", d1: 2, d2: 3, isDoubles: false,
    path: [], teleportLast: false, passedGo: false,
    events: [], trajectory: null,
  };
  const moneyBefore = gs.players[0].money;
  const { io } = makeFakeIo();
  fireAfkAutoAction(io as any, room); // eslint-disable-line @typescript-eslint/no-explicit-any
  assertEq("turn passes to next player (Bob)", gs.currentTurnIdx, 1);
  assertEq("phase resets to awaiting-roll", gs.turnPhase, "awaiting-roll");
  assertEq("Alice's money untouched (skipped, didn't buy)", gs.players[0].money, moneyBefore);
  assertTrue("Reading Railroad is still unowned",
    gs.propertyOwnership[5] === undefined);
  assertEq("pendingPurchase cleared", gs.pendingPurchase, null);
  // The auto-skip note may be on lastMove.events at this point or the
  // events list may have been reset by finalizeTurn — accept either.
}

console.log("\n--- disconnected active player → no-op ---");
{
  const { room, gs } = mkRoom();
  gs.players[0].disconnected = true;
  const phaseBefore = gs.turnPhase;
  const { io } = makeFakeIo();
  fireAfkAutoAction(io as any, room); // eslint-disable-line @typescript-eslint/no-explicit-any
  assertEq("phase unchanged when active is disconnected", gs.turnPhase, phaseBefore);
  assertTrue("no lastMove generated", gs.lastMove == null);
}

console.log("\n--- pendingPayment open → no-op ---");
{
  const { room, gs } = mkRoom();
  gs.pendingPayment = {
    amount: 50,
    creditor: "bank",
    debtorId: "sock-A",
    reason: "tax",
  };
  const phaseBefore = gs.turnPhase;
  const { io } = makeFakeIo();
  fireAfkAutoAction(io as any, room); // eslint-disable-line @typescript-eslint/no-explicit-any
  assertEq("phase unchanged with pendingPayment", gs.turnPhase, phaseBefore);
  assertTrue("no auto-roll fired", gs.lastMove == null);
}

console.log("\n--- pendingTrade open → no-op ---");
{
  const { room, gs } = mkRoom();
  gs.pendingTrade = {
    id: "trade-1", proposerId: "sock-A", targetId: "sock-B",
    give: { money: 10, properties: [], jailFree: { chance: 0, cc: 0 } },
    want: { money: 0, properties: [1], jailFree: { chance: 0, cc: 0 } },
    createdAt: 0,
  };
  const phaseBefore = gs.turnPhase;
  const { io } = makeFakeIo();
  fireAfkAutoAction(io as any, room); // eslint-disable-line @typescript-eslint/no-explicit-any
  assertEq("phase unchanged with pendingTrade", gs.turnPhase, phaseBefore);
  assertTrue("no auto-roll fired", gs.lastMove == null);
}

console.log("\n--- finished game → no-op ---");
{
  const { room, gs } = mkRoom();
  gs.phase = "finished";
  gs.winnerId = "sock-A";
  const { io } = makeFakeIo();
  fireAfkAutoAction(io as any, room); // eslint-disable-line @typescript-eslint/no-explicit-any
  assertTrue("no lastMove on finished game", gs.lastMove == null);
}

console.log("\n--- awaiting-payment phase → no-op (debt is its own track) ---");
{
  const { room, gs } = mkRoom();
  gs.turnPhase = "awaiting-payment";
  gs.pendingPayment = {
    amount: 100, creditor: "bank", debtorId: "sock-A", reason: "rent",
  };
  const { io } = makeFakeIo();
  fireAfkAutoAction(io as any, room); // eslint-disable-line @typescript-eslint/no-explicit-any
  assertEq("phase unchanged on awaiting-payment", gs.turnPhase, "awaiting-payment");
}

console.log("\n--- bankrupt active player → no-op ---");
{
  const { room, gs } = mkRoom();
  gs.players[0].bankrupt = true;
  const { io } = makeFakeIo();
  fireAfkAutoAction(io as any, room); // eslint-disable-line @typescript-eslint/no-explicit-any
  assertTrue("no lastMove for bankrupt active", gs.lastMove == null);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
