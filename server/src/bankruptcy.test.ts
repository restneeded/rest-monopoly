// Phase 8: bankruptcy + win condition unit tests.
//   npx tsc && node dist/bankruptcy.test.js

import {
  initGameState,
  tryDeductOrPend,
  liquidateBankrupt,
  checkWinCondition,
  nextActivePlayerIdx,
  activePlayerCount,
  type GameState,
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

function assertTrue(label: string, cond: boolean) {
  if (cond) {
    passes += 1;
    console.log(`  PASS ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${label}`);
  }
}

function mkGame(): GameState {
  return initGameState([
    { socketId: "alice", name: "Alice", color: "#e74c3c", isHost: true },
    { socketId: "bob", name: "Bob", color: "#3498db", isHost: false },
  ]);
}

function mkGame3(): GameState {
  return initGameState([
    { socketId: "alice", name: "Alice", color: "#e74c3c", isHost: true },
    { socketId: "bob", name: "Bob", color: "#3498db", isHost: false },
    { socketId: "carol", name: "Carol", color: "#2ecc71", isHost: false },
  ]);
}

console.log("== Phase 8: tryDeductOrPend ==");
{
  const gs = mkGame();
  const alice = gs.players[0];
  alice.money = 100;

  // Sufficient — straight deduction.
  const ok = tryDeductOrPend(gs, alice, 50, "bank", "test");
  assertTrue("deduction succeeded", ok);
  assertEq("alice money after", alice.money, 50);
  assertEq("no pending payment", gs.pendingPayment, null);

  // Insufficient — pend.
  const ok2 = tryDeductOrPend(gs, alice, 200, "bob", "rent");
  assertTrue("deduction pended", !ok2);
  assertEq("alice money unchanged", alice.money, 50);
  assertTrue("pendingPayment set", !!gs.pendingPayment);
  assertEq("pending amount", gs.pendingPayment?.amount, 200);
  assertEq("pending creditor", gs.pendingPayment?.creditor, "bob");
  assertEq("turnPhase frozen", gs.turnPhase, "awaiting-payment");
}

console.log("== Phase 8: liquidateBankrupt → player creditor ==");
{
  const gs = mkGame();
  const alice = gs.players[0];
  const bob = gs.players[1];
  alice.money = 75;
  bob.money = 500;
  // Alice owns Mediterranean (60) with 1 house (cost 50).
  gs.propertyOwnership[1] = "alice";
  gs.building[1] = { houses: 1, mortgaged: false };
  // Alice has a get-out-of-jail-free.
  alice.jailFreeCards.chance = 1;

  const events: string[] = [];
  liquidateBankrupt(gs, alice, "bob", events);

  assertEq("alice is bankrupt", alice.bankrupt, true);
  assertEq("alice money zeroed", alice.money, 0);
  // Bob got: alice's 75 cash + 25 (half of 50 house) = 100. Total 600.
  assertEq("bob received cash + house refund", bob.money, 600);
  // Property transfers; houses demolished.
  assertEq("bob now owns Mediterranean", gs.propertyOwnership[1], "bob");
  assertEq("Mediterranean has 0 houses", gs.building[1]?.houses, 0);
  // Jail-free transfers.
  assertEq("bob got chance jail-free", bob.jailFreeCards.chance, 1);
  assertEq("alice no longer has jail-free", alice.jailFreeCards.chance, 0);
  // Event logged.
  assertTrue("BANKRUPTCY event present", events.some((e) => e.includes("BANKRUPTCY")));
}

console.log("== Phase 8: liquidateBankrupt → bank creditor ==");
{
  const gs = mkGame();
  const alice = gs.players[0];
  alice.money = 30;
  gs.propertyOwnership[3] = "alice"; // Baltic
  gs.building[3] = { houses: 0, mortgaged: false };

  const events: string[] = [];
  liquidateBankrupt(gs, alice, "bank", events);

  assertEq("alice bankrupt", alice.bankrupt, true);
  assertEq("alice money zeroed", alice.money, 0);
  assertEq("Baltic returned to bank (unowned)", gs.propertyOwnership[3], undefined);
  assertEq("Baltic building cleared", gs.building[3], undefined);
}

console.log("== Phase 8: nextActivePlayerIdx skips bankrupt ==");
{
  const gs = mkGame3();
  // Bob bankrupt.
  gs.players[1].bankrupt = true;

  // From Alice (0), next active should be Carol (2).
  assertEq("skip bankrupt bob", nextActivePlayerIdx(gs, 0), 2);
  // From Carol (2), wrap around back to Alice.
  assertEq("wrap around skipping bob", nextActivePlayerIdx(gs, 2), 0);

  // Disconnected also skipped.
  gs.players[2].disconnected = true;
  assertEq("from alice → alice (sole active)", nextActivePlayerIdx(gs, 0), 0);
}

console.log("== Phase 8: activePlayerCount ==");
{
  const gs = mkGame3();
  assertEq("3 active to start", activePlayerCount(gs), 3);
  gs.players[1].bankrupt = true;
  assertEq("2 after bob bankrupt", activePlayerCount(gs), 2);
  gs.players[2].bankrupt = true;
  assertEq("1 after carol bankrupt", activePlayerCount(gs), 1);
}

console.log("== Phase 8: checkWinCondition ==");
{
  // 2 player game: bankrupt one → game ends.
  const gs = mkGame();
  assertTrue("not over with 2 active", !checkWinCondition(gs));
  gs.players[1].bankrupt = true;
  const ended = checkWinCondition(gs);
  assertTrue("ended after bob bankrupt", ended);
  assertEq("phase finished", gs.phase, "finished");
  assertEq("winner is alice", gs.winnerId, "alice");
}

console.log("== Phase 8: 3-player win cascade ==");
{
  const gs = mkGame3();
  // Bob bankrupts → carol still in.
  gs.players[1].bankrupt = true;
  assertTrue("not over with 2 left of 3", !checkWinCondition(gs));
  // Carol bankrupts → alice wins.
  gs.players[2].bankrupt = true;
  assertTrue("ended", checkWinCondition(gs));
  assertEq("winner is alice", gs.winnerId, "alice");
}

console.log("== Phase 8: full bankruptcy → win flow (player creditor) ==");
{
  // Alice can't pay $1000 rent to Bob. Has $50 + Baltic ($60 mortgage value
  // → $30) + 1 house on Baltic ($50 cost, $25 refund). Net wealth: 50 + 25
  // = $75 for Bob. Game ends, Bob wins.
  const gs = mkGame();
  const alice = gs.players[0];
  const bob = gs.players[1];
  alice.money = 50;
  bob.money = 200;
  gs.propertyOwnership[3] = "alice";
  gs.building[3] = { houses: 1, mortgaged: false };

  // Step 1: trigger debt.
  const ok = tryDeductOrPend(gs, alice, 1000, "bob", "rent");
  assertTrue("debt is pending, not paid", !ok);
  assertEq("alice still has $50", alice.money, 50);

  // Step 2: alice declares bankruptcy.
  const events: string[] = [];
  liquidateBankrupt(gs, alice, "bob", events);
  // Bob received: alice's 50 cash + 25 house refund = $75. Plus prior 200 = $275.
  assertEq("bob bankroll after liquidation", bob.money, 275);
  assertEq("bob owns Baltic", gs.propertyOwnership[3], "bob");

  // Step 3: win condition.
  const ended = checkWinCondition(gs);
  assertTrue("game ended", ended);
  assertEq("winner: bob", gs.winnerId, "bob");
}

console.log(`\n=== ${passes} pass, ${failures} fail ===`);
if (failures > 0) process.exit(1);
