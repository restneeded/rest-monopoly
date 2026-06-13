// Phase 57: Rent Gulag — the RENT INCISION tests.
//   cd server && npx tsc && node dist/duel-rent.test.js
//
// This suite proves the load-bearing Phase 57 change: a duel is a GATE in front
// of the UNCHANGED rent charge inside resolveLanding's `if (ownerP && rent > 0)`
// block. It asserts (per docs/rent-gulag-architecture.md §2 + Appendix B/57):
//   - the shouldDuel eligibility matrix (every false branch → no duel),
//   - each "no-duel" edge case still charges rent NORMALLY (unchanged path),
//   - an eligible landing PARKS the turn at "dueling" + sets gs.activeDuel,
//   - resolveDuel: lander-won → $0 charged (rent WAIVED),
//   - resolveDuel: owner-won → the correct rent deducted to the owner,
//   - resolveDuel: owner-won UNAFFORDABLE → turnPhase awaiting-payment +
//     pendingPayment set (the bankruptcy cascade entry, identical to today),
//   - the doubles BLOCKER: a doubles lander who enters + wins a duel KEEPS the
//     turn (currentTurnIdx unchanged, back at awaiting-roll) — honoring the
//     beginDuel SNAPSHOT, never the live (stale) lastMove.
//
// Same harness shape as the other suites (assertEq/assertTrue, prints
// "N pass, M fail", exits non-zero on failure). It drives the REAL beginDuel
// (which spins a real .unref()'d runtime) and immediately teardownDuel()s the
// interval before calling resolveDuel directly, so the suite stays headless and
// deterministic without waiting on a 30 Hz clock.

import {
  initGameState,
  resolveLanding,
  shouldDuel,
  beginDuel,
  resolveDuel,
  type GameState,
  type Player,
  type Room,
} from "./index";
import { activeDuels, teardownDuel } from "./duel-runtime";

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

// ── A minimal fake socket.io server that satisfies the runtime's emit calls
//    (`io.to(code).emit(...)` and `io.to(code).volatile.emit(...)`) and the
//    notify* toast helpers. Records nothing — we only care about game state. ──
function fakeIo(): any {
  const sink = {
    emit: (_event: string, _payload?: unknown) => {},
    volatile: { emit: (_event: string, _payload?: unknown) => {} },
  };
  return { to: (_code: string) => sink };
}

const PLAYERS: Player[] = [
  { socketId: "alice", name: "Alice", color: "#e74c3c", isHost: true, playerId: "pid-A" },
  { socketId: "bob", name: "Bob", color: "#3498db", isHost: false, playerId: "pid-B" },
];

// Build a Room with a fresh game where it is Alice's turn (currentTurnIdx 0),
// she has just rolled (turnPhase animating-move, a live lastMove), and she has
// landed on `tileIdx` which Bob owns. Caller adjusts money/buildings/doubles.
function mkRoom(code: string, tileIdx: number): { room: Room; gs: GameState } {
  const gs = initGameState(PLAYERS);
  const alice = gs.players[0];
  const bob = gs.players[1];
  // Bob owns the landed tile.
  gs.propertyOwnership[tileIdx] = bob.socketId;
  // Alice landed there this turn.
  alice.position = tileIdx;
  gs.currentTurnIdx = 0;
  gs.turnPhase = "animating-move";
  gs.lastRoll = [3, 4];
  gs.lastMove = {
    seq: 1,
    playerSocketId: alice.socketId,
    d1: 3, d2: 4, isDoubles: false,
    path: [tileIdx], teleportLast: false, passedGo: false,
    events: [],
    trajectory: null,
  };
  const room: Room = {
    code,
    players: PLAYERS.map((p) => ({ ...p })),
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

// Boardwalk (39): base rent $50. We give Bob both Boardwalk + Park Place (37)
// later if we want the monopoly double; for these tests $50 base on Boardwalk
// alone is plenty, and Mediterranean (1) for the cheap-rent case.
const BOARDWALK = 39;
const MEDITERRANEAN = 1;

// ──────────────────────────────────────────────────────────────────────────
console.log("== Phase 57: shouldDuel eligibility matrix ==");
{
  const { room, gs } = mkRoom("AAA001", BOARDWALK);
  const io = fakeIo();
  const lander = gs.players[0];
  const owner = gs.players[1];

  assertTrue("eligible: present solvent distinct owner, >0 rent",
    shouldDuel(gs, room, lander, owner, BOARDWALK, io));

  // No room / no io → legacy rent path (tests, force-land bypass).
  assertTrue("no-room → false", !shouldDuel(gs, undefined, lander, owner, BOARDWALK, io));
  assertTrue("no-io → false", !shouldDuel(gs, room, lander, owner, BOARDWALK, undefined));

  // Owner is the lander (self-owned — can't reach via resolveLanding, re-guard).
  assertTrue("owner === lander → false",
    !shouldDuel(gs, room, lander, lander, BOARDWALK, io));

  // Owner missing.
  assertTrue("no owner → false", !shouldDuel(gs, room, lander, undefined, BOARDWALK, io));

  // Owner bankrupt → charge rent normally.
  owner.bankrupt = true;
  assertTrue("owner bankrupt → false", !shouldDuel(gs, room, lander, owner, BOARDWALK, io));
  owner.bankrupt = false;

  // Owner disconnected → charge rent normally.
  owner.disconnected = true;
  assertTrue("owner disconnected → false", !shouldDuel(gs, room, lander, owner, BOARDWALK, io));
  owner.disconnected = false;

  // Mortgaged tile (rent is 0 anyway; explicit-safe).
  gs.building[BOARDWALK] = { houses: 0, mortgaged: true };
  assertTrue("mortgaged tile → false", !shouldDuel(gs, room, lander, owner, BOARDWALK, io));
  delete gs.building[BOARDWALK];

  // Re-eligible once cleared.
  assertTrue("eligible again after clear",
    shouldDuel(gs, room, lander, owner, BOARDWALK, io));
}

// ──────────────────────────────────────────────────────────────────────────
console.log("== Phase 57: eligible landing PARKS at 'dueling' ==");
{
  const code = "AAA002";
  const { room, gs } = mkRoom(code, BOARDWALK);
  const io = fakeIo();
  gs.players[0].money = 1500;

  const turnDone = resolveLanding(gs, room, io);
  assertTrue("resolveLanding returns false (turn parked)", turnDone === false);
  assertEq("turnPhase is 'dueling'", gs.turnPhase, "dueling");
  assertTrue("gs.activeDuel set", !!gs.activeDuel);
  assertEq("activeDuel tileIdx", gs.activeDuel?.tileIdx, BOARDWALK);
  assertEq("activeDuel frozen rent === base $50", gs.activeDuel?.rent, 50);
  assertEq("activeDuel lander socket", gs.activeDuel?.landerSocketId, "alice");
  assertEq("activeDuel owner socket", gs.activeDuel?.ownerSocketId, "bob");
  assertEq("doubles snapshot false (non-doubles roll)", gs.activeDuel?.landerGetsBonusTurn, false);
  assertTrue("runtime registered for room", activeDuels.has(code));
  // Alice paid NOTHING yet (rent is gated behind the duel).
  assertEq("alice money untouched while dueling", gs.players[0].money, 1500);
  assertEq("no pendingPayment while dueling", gs.pendingPayment, null);

  // Clean up the .unref()'d 30 Hz interval before resolving.
  teardownDuel(code);
  assertTrue("runtime torn down", !activeDuels.has(code));
}

// ──────────────────────────────────────────────────────────────────────────
console.log("== Phase 57: lander-won → rent WAIVED ($0) ==");
{
  const code = "AAA003";
  const { room, gs } = mkRoom(code, BOARDWALK);
  const io = fakeIo();
  gs.players[0].money = 1500;
  gs.players[1].money = 1500;

  resolveLanding(gs, room, io);
  teardownDuel(code);

  resolveDuel(io, room, "lander-won", "hp");
  assertEq("lander charged $0 (rent waived)", gs.players[0].money, 1500);
  assertEq("owner received nothing", gs.players[1].money, 1500);
  assertEq("activeDuel cleared", gs.activeDuel, null);
  assertEq("no pendingPayment", gs.pendingPayment, null);
  // Non-doubles → turn advances to Bob.
  assertEq("turn advanced to bob", gs.currentTurnIdx, 1);
  assertEq("turnPhase awaiting-roll", gs.turnPhase, "awaiting-roll");
}

// ──────────────────────────────────────────────────────────────────────────
console.log("== Phase 57: owner-won (affordable) → correct rent deducted ==");
{
  const code = "AAA004";
  const { room, gs } = mkRoom(code, BOARDWALK);
  const io = fakeIo();
  gs.players[0].money = 1500;
  gs.players[1].money = 1500;

  resolveLanding(gs, room, io);
  const frozenRent = gs.activeDuel!.rent; // $50
  teardownDuel(code);

  resolveDuel(io, room, "owner-won", "hp");
  assertEq("lander paid the frozen rent", gs.players[0].money, 1500 - frozenRent);
  assertEq("owner received the rent", gs.players[1].money, 1500 + frozenRent);
  assertEq("activeDuel cleared", gs.activeDuel, null);
  assertEq("no pendingPayment (affordable)", gs.pendingPayment, null);
  assertEq("turn advanced to bob", gs.currentTurnIdx, 1);
  assertEq("turnPhase awaiting-roll", gs.turnPhase, "awaiting-roll");
}

// ──────────────────────────────────────────────────────────────────────────
console.log("== Phase 57: owner-won UNAFFORDABLE → awaiting-payment + pendingPayment ==");
{
  const code = "AAA005";
  const { room, gs } = mkRoom(code, BOARDWALK);
  const io = fakeIo();
  // Boardwalk with a hotel → rent $2000; Alice can't cover it.
  gs.propertyOwnership[37] = "bob"; // Park Place → monopoly
  gs.building[BOARDWALK] = { houses: 5, mortgaged: false };
  gs.players[0].money = 100; // way short of $2000
  gs.players[1].money = 1500;

  resolveLanding(gs, room, io);
  const frozenRent = gs.activeDuel!.rent;
  assertEq("frozen rent is hotel rent $2000", frozenRent, 2000);
  teardownDuel(code);

  resolveDuel(io, room, "owner-won", "hp");
  assertEq("lander money unchanged (pended)", gs.players[0].money, 100);
  assertEq("owner not paid yet (pended)", gs.players[1].money, 1500);
  assertEq("activeDuel cleared", gs.activeDuel, null);
  assertEq("turnPhase awaiting-payment", gs.turnPhase, "awaiting-payment");
  assertTrue("pendingPayment set", !!gs.pendingPayment);
  assertEq("pending amount = frozen rent", gs.pendingPayment?.amount, 2000);
  assertEq("pending creditor = owner", gs.pendingPayment?.creditor, "bob");
  assertEq("pending debtor = lander", gs.pendingPayment?.debtorId, "alice");
  // The turn must NOT have advanced — the debtor is parked to settle/bankrupt.
  assertEq("turn NOT advanced (still alice)", gs.currentTurnIdx, 0);
}

// ──────────────────────────────────────────────────────────────────────────
console.log("== Phase 57: doubles lander + duel + WIN keeps the turn (BLOCKER) ==");
{
  const code = "AAA006";
  const { room, gs } = mkRoom(code, BOARDWALK);
  const io = fakeIo();
  gs.players[0].money = 1500;
  gs.players[1].money = 1500;
  // Alice rolled doubles this turn → she's earned a bonus turn AFTER resolving.
  gs.players[0].doublesInARow = 1;
  gs.lastMove!.isDoubles = true;

  const turnDone = resolveLanding(gs, room, io);
  assertTrue("parked at dueling", turnDone === false && gs.turnPhase === "dueling");
  assertEq("doubles snapshot captured true", gs.activeDuel?.landerGetsBonusTurn, true);
  teardownDuel(code);

  // Owner-win (affordable): rent paid AND Alice keeps her doubles bonus turn.
  resolveDuel(io, room, "owner-won", "hp");
  assertEq("rent paid to bob", gs.players[1].money, 1550);
  assertEq("turn STAYS with alice (doubles bonus honored)", gs.currentTurnIdx, 0);
  assertEq("alice awaiting-roll again", gs.turnPhase, "awaiting-roll");
  assertEq("activeDuel cleared", gs.activeDuel, null);
}

// ──────────────────────────────────────────────────────────────────────────
console.log("== Phase 57: doubles lander + duel + WIN (rent waived) keeps the turn ==");
{
  const code = "AAA007";
  const { room, gs } = mkRoom(code, BOARDWALK);
  const io = fakeIo();
  gs.players[0].money = 1500;
  gs.players[0].doublesInARow = 1;
  gs.lastMove!.isDoubles = true;

  resolveLanding(gs, room, io);
  teardownDuel(code);

  resolveDuel(io, room, "lander-won", "hp");
  assertEq("rent waived (no charge)", gs.players[0].money, 1500);
  assertEq("turn STAYS with alice", gs.currentTurnIdx, 0);
  assertEq("alice awaiting-roll again", gs.turnPhase, "awaiting-roll");
}

// ──────────────────────────────────────────────────────────────────────────
console.log("== Phase 57: NO-DUEL edge cases charge rent NORMALLY (unchanged path) ==");

// (a) Room-less call (rent.test / afk.test path): legacy rent charge.
{
  const { gs } = mkRoom("AAA008", MEDITERRANEAN); // Mediterranean base rent $2
  gs.players[0].money = 1500;
  gs.players[1].money = 1500;
  const turnDone = resolveLanding(gs); // no room, no io
  assertTrue("room-less landing resolves immediately (true)", turnDone === true);
  assertEq("no duel started", gs.turnPhase, "animating-move"); // unchanged by rent charge
  assertEq("no activeDuel", gs.activeDuel, null);
  assertEq("rent charged normally ($2)", gs.players[0].money, 1498);
  assertEq("owner received rent", gs.players[1].money, 1502);
}

// (b) Owner disconnected → charge rent, no duel.
{
  const code = "AAA009";
  const { room, gs } = mkRoom(code, MEDITERRANEAN);
  const io = fakeIo();
  gs.players[1].disconnected = true;
  gs.players[0].money = 1500;
  gs.players[1].money = 1500;
  const turnDone = resolveLanding(gs, room, io);
  assertTrue("disconnected-owner landing resolves (true)", turnDone === true);
  assertEq("no duel", gs.activeDuel, null);
  assertTrue("no runtime", !activeDuels.has(code));
  assertEq("rent charged to lander", gs.players[0].money, 1498);
  assertEq("owner credited (still gets paid)", gs.players[1].money, 1502);
}

// (c) Owner bankrupt → charge rent (well, bankrupt owner shouldn't really own,
//     but the gate must not duel; the unchanged charge runs).
{
  const code = "AAA010";
  const { room, gs } = mkRoom(code, MEDITERRANEAN);
  const io = fakeIo();
  gs.players[1].bankrupt = true;
  gs.players[0].money = 1500;
  gs.players[1].money = 1500;
  const turnDone = resolveLanding(gs, room, io);
  assertTrue("bankrupt-owner landing resolves (true)", turnDone === true);
  assertEq("no duel", gs.activeDuel, null);
  assertTrue("no runtime", !activeDuels.has(code));
  assertEq("rent charged to lander", gs.players[0].money, 1498);
}

// (d) Mortgaged tile → rent 0 → no duel, no charge.
{
  const code = "AAA011";
  const { room, gs } = mkRoom(code, MEDITERRANEAN);
  const io = fakeIo();
  gs.building[MEDITERRANEAN] = { houses: 0, mortgaged: true };
  gs.players[0].money = 1500;
  gs.players[1].money = 1500;
  const turnDone = resolveLanding(gs, room, io);
  assertTrue("mortgaged landing resolves (true)", turnDone === true);
  assertEq("no duel (rent 0)", gs.activeDuel, null);
  assertTrue("no runtime", !activeDuels.has(code));
  assertEq("no charge (mortgaged → rent 0)", gs.players[0].money, 1500);
}

// (e) Self-owned → no duel, no charge.
{
  const code = "AAA012";
  const { room, gs } = mkRoom(code, MEDITERRANEAN);
  const io = fakeIo();
  gs.propertyOwnership[MEDITERRANEAN] = "alice"; // lander owns it
  gs.players[0].money = 1500;
  const turnDone = resolveLanding(gs, room, io);
  assertTrue("self-owned landing resolves (true)", turnDone === true);
  assertEq("no duel", gs.activeDuel, null);
  assertEq("no charge", gs.players[0].money, 1500);
}

// (f) Concurrency cap: at DUEL_MAX_CONCURRENT, the gate falls back to rent.
{
  const code = "AAA013";
  const { room, gs } = mkRoom(code, MEDITERRANEAN);
  const io = fakeIo();
  const lander = gs.players[0];
  const owner = gs.players[1];
  // Saturate the registry with sentinel entries so size >= cap.
  const sentinels: string[] = [];
  // DUEL_MAX_CONCURRENT default is 4; fill until shouldDuel flips false.
  let guard = 0;
  while (shouldDuel(gs, room, lander, owner, MEDITERRANEAN, io) && guard < 64) {
    const sc = `SENT${guard}`;
    sentinels.push(sc);
    // A non-null placeholder is enough — shouldDuel only reads activeDuels.size.
    activeDuels.set(sc, {} as any);
    guard += 1;
  }
  assertTrue("gate flips false once registry hits the cap",
    !shouldDuel(gs, room, lander, owner, MEDITERRANEAN, io));
  // And the landing falls back to a normal rent charge.
  gs.players[0].money = 1500;
  gs.players[1].money = 1500;
  const turnDone = resolveLanding(gs, room, io);
  assertTrue("capped landing resolves via rent (true)", turnDone === true);
  assertEq("no activeDuel at cap", gs.activeDuel, null);
  assertEq("rent charged normally at cap", gs.players[0].money, 1498);
  // Clean up sentinels.
  for (const sc of sentinels) activeDuels.delete(sc);
  assertEq("registry drained", activeDuels.size, 0);
}

console.log(`\nduel-rent.test: ${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
