// Phase 41: Free Parking pot mechanics.
//   npx tsc && node dist/pot.test.js
//
// Covers:
//   - Income Tax + Luxury Tax landings route into Room.freeParkingPot.
//   - Other pay-bank effects (e.g. Chance "Speeding fine $15") still go to
//     the bank — taxes-only feed by design.
//   - Landing on Free Parking awards the full pot and resets it to $0.
//   - Landing on Free Parking with an empty pot is a no-op (no spurious
//     credit, no negative pot).
//   - Multiple players landing on Free Parking after each other: only the
//     first one collects; the second sees an empty pot.
//   - Bankrupt-while-owing-tax: the debtor's available cash still flows
//     into the pot rather than vanishing.

import {
  initGameState,
  resolveLanding,
  liquidateBankrupt,
  beginCardDraw,
  applyCurrentCardEffect,
  type GameState,
  type Room,
} from "./index";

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

function mkPlayers(n: number) {
  const colors = ["#e74c3c", "#3498db", "#2ecc71", "#f1c40f"];
  return Array.from({ length: n }, (_, i) => ({
    socketId: `s${i}`,
    name: `P${i}`,
    color: colors[i % colors.length],
    isHost: i === 0,
  }));
}

/** Build a minimal Room around an existing GameState. The fields here mirror
 *  the shape constructed by lobby:create — only what resolveLanding actually
 *  reads/writes matters for these tests. */
function mkRoom(gs: GameState): Room {
  return {
    code: "TEST",
    players: gs.players.map((p) => ({
      socketId: p.socketId,
      name: p.name,
      color: p.color,
      isHost: false,
    })),
    phase: "in-game",
    createdAt: Date.now(),
    gameState: gs,
    playerStats: {},
    chatMessages: [],
    achievementsByPlayer: {},
    freeParkingPot: 0,
  };
}

/** Force the next-drawn Chance card. Mirrors helper from cards.test.ts. */
function forceNextChance(gs: GameState, cardId: number) {
  const idx = gs.chanceDeckOrder.indexOf(cardId);
  if (idx >= 0) {
    gs.chanceDeckOrder.splice(idx, 1);
    gs.chanceDeckOrder.unshift(cardId);
  }
}

console.log("== Phase 41: Income Tax feeds the pot ==");
{
  const gs = initGameState(mkPlayers(2));
  const room = mkRoom(gs);
  gs.players[0].position = 4; // Income Tax
  resolveLanding(gs, room);
  assertEq("debtor charged $200", gs.players[0].money, 1500 - 200);
  assertEq("pot received $200", room.freeParkingPot, 200);
}

console.log("\n== Phase 41: Luxury Tax feeds the pot ==");
{
  const gs = initGameState(mkPlayers(2));
  const room = mkRoom(gs);
  gs.players[0].position = 38; // Luxury Tax
  resolveLanding(gs, room);
  assertEq("debtor charged $100", gs.players[0].money, 1500 - 100);
  assertEq("pot received $100", room.freeParkingPot, 100);
}

console.log("\n== Phase 41: pot accumulates across multiple tax landings ==");
{
  const gs = initGameState(mkPlayers(3));
  const room = mkRoom(gs);
  // P0 hits Income Tax, P1 hits Luxury Tax, P2 hits Income Tax.
  gs.players[0].position = 4;
  resolveLanding(gs, room);
  gs.currentTurnIdx = 1;
  gs.players[1].position = 38;
  resolveLanding(gs, room);
  gs.currentTurnIdx = 2;
  gs.players[2].position = 4;
  resolveLanding(gs, room);
  assertEq("pot total = 200 + 100 + 200", room.freeParkingPot, 500);
}

console.log("\n== Phase 41: card pay-bank still goes to bank, NOT pot ==");
{
  const gs = initGameState(mkPlayers(2));
  const room = mkRoom(gs);
  gs.players[0].position = 7; // Chance tile
  forceNextChance(gs, 13); // "Speeding fine $15" — pay-bank
  beginCardDraw(gs, "chance");
  applyCurrentCardEffect(gs, room);
  assertEq("debtor charged $15", gs.players[0].money, 1500 - 15);
  assertEq("pot UNCHANGED — taxes only by design", room.freeParkingPot, 0);
}

console.log("\n== Phase 41: Free Parking awards full pot + resets to 0 ==");
{
  const gs = initGameState(mkPlayers(2));
  const room = mkRoom(gs);
  room.freeParkingPot = 350;
  gs.players[0].position = 20; // Free Parking
  resolveLanding(gs, room);
  assertEq("collected jackpot", gs.players[0].money, 1500 + 350);
  assertEq("pot reset to 0", room.freeParkingPot, 0);
}

console.log("\n== Phase 41: Free Parking with empty pot is a no-op ==");
{
  const gs = initGameState(mkPlayers(2));
  const room = mkRoom(gs);
  // Pot stays at 0.
  gs.players[0].position = 20;
  resolveLanding(gs, room);
  assertEq("no money credit", gs.players[0].money, 1500);
  assertEq("pot still 0", room.freeParkingPot, 0);
}

console.log("\n== Phase 41: second lander on Free Parking gets nothing ==");
{
  const gs = initGameState(mkPlayers(2));
  const room = mkRoom(gs);
  room.freeParkingPot = 250;
  gs.players[0].position = 20;
  resolveLanding(gs, room);
  assertEq("first lander collects 250", gs.players[0].money, 1500 + 250);
  assertEq("pot reset", room.freeParkingPot, 0);
  // Second player lands later — pot is empty.
  gs.currentTurnIdx = 1;
  gs.players[1].position = 20;
  resolveLanding(gs, room);
  assertEq("second lander gets nothing", gs.players[1].money, 1500);
  assertEq("pot still 0", room.freeParkingPot, 0);
}

console.log("\n== Phase 41: pot survives non-Free-Parking landings ==");
{
  const gs = initGameState(mkPlayers(2));
  const room = mkRoom(gs);
  gs.players[0].position = 4; // Income Tax — feeds pot
  resolveLanding(gs, room);
  assertEq("pot has 200", room.freeParkingPot, 200);
  // Next player lands on a property — shouldn't touch the pot.
  gs.currentTurnIdx = 1;
  gs.players[1].position = 1; // Mediterranean Ave (unowned → buy prompt)
  resolveLanding(gs, room);
  assertEq("pot unchanged after property landing", room.freeParkingPot, 200);
}

console.log("\n== Phase 41: bankrupt while owing tax — leftover cash → pot ==");
{
  const gs = initGameState(mkPlayers(2));
  const room = mkRoom(gs);
  // Set up: debtor has $50 cash, lands on Income Tax ($200 owed → pends).
  gs.players[0].money = 50;
  gs.players[0].position = 4;
  resolveLanding(gs, room);
  // Should pend at "awaiting-payment" with creditor = "free-parking".
  assertEq("payment pended", gs.turnPhase, "awaiting-payment");
  assertEq("creditor is the pot", gs.pendingPayment?.creditor, "free-parking");
  assertEq("pot still 0 (debt not yet paid)", room.freeParkingPot, 0);
  // Debtor declares bankruptcy — their $50 should flow into the pot.
  const events: string[] = [];
  liquidateBankrupt(gs, gs.players[0], "free-parking", events, room);
  assertEq("debtor wiped", gs.players[0].money, 0);
  assertEq("debtor flagged bankrupt", gs.players[0].bankrupt, true);
  assertEq("pot received the $50 fire-sale", room.freeParkingPot, 50);
}

console.log(`\n== Summary ==`);
console.log(`  ${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
