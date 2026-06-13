// Phase 6: card flow unit tests. Run via:
//   npx tsc && node dist/cards.test.js
//
// index.ts boots the listen call only when run as main, so importing it
// in tests is a no-op (no port bound). We import the helper functions
// (initGameState, beginCardDraw, applyCurrentCardEffect, resolveLanding,
// drawCard, discardCard) directly.

import { CHANCE_DECK, CC_DECK, findNearestTile, shuffleIndices } from "./cards";
import {
  initGameState,
  beginCardDraw,
  applyCurrentCardEffect,
  resolveLanding,
  drawCard,
  discardCard,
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

// Stub lobby Players. initGameState only reads socketId/name/color.
function mkPlayers(n: number) {
  const colors = ["#e74c3c", "#3498db", "#2ecc71", "#f1c40f"];
  return Array.from({ length: n }, (_, i) => ({
    socketId: `s${i}`,
    name: `P${i}`,
    color: colors[i % colors.length],
    isHost: i === 0,
  }));
}

// Force the next-drawn card to a specific id by manipulating deck order in place.
function forceNextChance(gs: ReturnType<typeof initGameState>, cardId: number) {
  const idx = gs.chanceDeckOrder.indexOf(cardId);
  if (idx >= 0) {
    gs.chanceDeckOrder.splice(idx, 1);
    gs.chanceDeckOrder.unshift(cardId);
  }
}
function forceNextCC(gs: ReturnType<typeof initGameState>, cardId: number) {
  const idx = gs.ccDeckOrder.indexOf(cardId);
  if (idx >= 0) {
    gs.ccDeckOrder.splice(idx, 1);
    gs.ccDeckOrder.unshift(cardId);
  }
}

console.log("== findNearestTile ==");
assertEq("from 7 nearest RR", findNearestTile(7, ["railroad"]), 15);
assertEq("from 36 nearest RR (wrap)", findNearestTile(36, ["railroad"]), 5);
assertEq("from 5 strict-next RR (skip self)", findNearestTile(5, ["railroad"]), 15);
assertEq("from 22 nearest RR", findNearestTile(22, ["railroad"]), 25);
assertEq("from 35 nearest RR (wrap)", findNearestTile(35, ["railroad"]), 5);
assertEq("from 7 nearest utility", findNearestTile(7, ["utility"]), 12);
assertEq("from 22 nearest utility", findNearestTile(22, ["utility"]), 28);
assertEq("from 35 nearest utility (wrap)", findNearestTile(35, ["utility"]), 12);

console.log("\n== shuffleIndices ==");
{
  const a = shuffleIndices(16);
  assertEq("shuffle length", a.length, 16);
  // All ids 0..15 present.
  const sorted = [...a].sort((x, y) => x - y);
  assertEq("shuffle covers all ids", sorted, Array.from({ length: 16 }, (_, i) => i));
}

console.log("\n== pay-bank deducts amount ==");
{
  const gs = initGameState(mkPlayers(2));
  gs.players[0].position = 7; // Chance tile
  forceNextChance(gs, 13); // "Speeding fine $15"
  beginCardDraw(gs, "chance");
  applyCurrentCardEffect(gs);
  assertEq("speeding fine", gs.players[0].money, 1500 - 15);
}

console.log("\n== receive-each: collects from all others ==");
{
  const gs = initGameState(mkPlayers(4));
  gs.players[0].position = 2; // CC tile
  forceNextCC(gs, 9); // "It is your birthday. Collect $10 from each player."
  beginCardDraw(gs, "cc");
  applyCurrentCardEffect(gs);
  assertEq("birthday collector", gs.players[0].money, 1500 + 30);
  assertEq("birthday giver 1", gs.players[1].money, 1500 - 10);
  assertEq("birthday giver 2", gs.players[2].money, 1500 - 10);
  assertEq("birthday giver 3", gs.players[3].money, 1500 - 10);
}

console.log("\n== pay-each: chairman of the board ==");
{
  const gs = initGameState(mkPlayers(3));
  gs.players[0].position = 7;
  forceNextChance(gs, 15); // "Pay each player $50"
  beginCardDraw(gs, "chance");
  applyCurrentCardEffect(gs);
  assertEq("chairman pays $100 total (3p)", gs.players[0].money, 1500 - 100);
  assertEq("recipient 1 +$50", gs.players[1].money, 1550);
  assertEq("recipient 2 +$50", gs.players[2].money, 1550);
}

console.log("\n== move-to-tile with passGo awards $200 ==");
{
  const gs = initGameState(mkPlayers(2));
  gs.players[0].position = 36; // last Chance tile
  forceNextChance(gs, 0); // "Advance to GO. Collect $200."
  beginCardDraw(gs, "chance");
  applyCurrentCardEffect(gs);
  assertEq("advanced to GO", gs.players[0].position, 0);
  assertEq("got $200", gs.players[0].money, 1500 + 200);
}

console.log("\n== move-to-tile Boardwalk no-passGo (only forward) ==");
{
  const gs = initGameState(mkPlayers(2));
  gs.players[0].position = 7;
  forceNextChance(gs, 7); // "Advance to Boardwalk."
  beginCardDraw(gs, "chance");
  applyCurrentCardEffect(gs);
  assertEq("advanced to Boardwalk", gs.players[0].position, 39);
  assertEq("no $200", gs.players[0].money, 1500);
}

console.log("\n== move-to-nearest railroad: 7 → 15 ==");
{
  const gs = initGameState(mkPlayers(2));
  gs.players[0].position = 7;
  forceNextChance(gs, 4); // "Advance to nearest Railroad."
  beginCardDraw(gs, "chance");
  applyCurrentCardEffect(gs);
  assertEq("moved to Penn RR", gs.players[0].position, 15);
  assertTrue("rentOverride set 2x", gs.cardRentOverride?.kind === "railroad" && gs.cardRentOverride?.multiplier === 2);
}

console.log("\n== move-to-nearest railroad: 36 → 5 (wrap, $200 pass GO) ==");
{
  const gs = initGameState(mkPlayers(2));
  gs.players[0].position = 36;
  forceNextChance(gs, 4);
  beginCardDraw(gs, "chance");
  applyCurrentCardEffect(gs);
  assertEq("wrapped to Reading RR", gs.players[0].position, 5);
  assertEq("got $200 pass-GO", gs.players[0].money, 1500 + 200);
}

console.log("\n== go-to-jail card ==");
{
  const gs = initGameState(mkPlayers(2));
  gs.players[0].position = 7;
  forceNextChance(gs, 11); // "Go to Jail."
  beginCardDraw(gs, "chance");
  applyCurrentCardEffect(gs);
  assertEq("position = jail tile", gs.players[0].position, 10);
  assertTrue("inJail set", gs.players[0].inJail === true);
  assertEq("jailTurns reset", gs.players[0].jailTurns, 0);
  // Should not have collected pass-GO money.
  assertEq("no $200 from passGo", gs.players[0].money, 1500);
}

console.log("\n== move-relative -3 ==");
{
  const gs = initGameState(mkPlayers(2));
  gs.players[0].position = 36; // last Chance
  forceNextChance(gs, 10); // "Go back 3 spaces" → tile 33 (CC tile)
  beginCardDraw(gs, "chance");
  applyCurrentCardEffect(gs);
  assertEq("moved back 3", gs.players[0].position, 33);
  assertEq("no money change yet", gs.players[0].money, 1500);
}

console.log("\n== get-out-of-jail-free held in player state ==");
{
  const gs = initGameState(mkPlayers(2));
  gs.players[0].position = 7;
  forceNextChance(gs, 8); // GOOJF
  beginCardDraw(gs, "chance");
  applyCurrentCardEffect(gs);
  assertEq("chance jail-free count", gs.players[0].jailFreeCards.chance, 1);
  // Card NOT in chance discard yet (held).
  assertTrue("card not discarded", !gs.chanceDiscardOrder.includes(8));
}

console.log("\n== card-driven move into Chance tile does NOT recursively draw ==");
{
  const gs = initGameState(mkPlayers(2));
  gs.players[0].position = 36; // Chance tile
  forceNextChance(gs, 10); // -3 → tile 33 (Community Chest)
  // Begin the draw (consumes a card), apply the effect (mutates position +
  // sets cardResolutionInProgress).
  beginCardDraw(gs, "chance");
  applyCurrentCardEffect(gs);
  assertTrue("recursion guard set", gs.cardResolutionInProgress === true);
  // Now resolve the landing on the new tile (33 = Community Chest).
  // With the guard, no card draw should happen.
  const beforeCC = gs.ccDeckOrder.length;
  const beforeChance = gs.chanceDeckOrder.length;
  resolveLanding(gs);
  assertEq("CC deck unchanged", gs.ccDeckOrder.length, beforeCC);
  assertEq("Chance deck unchanged", gs.chanceDeckOrder.length, beforeChance);
}

console.log("\n== deck reshuffle when exhausted ==");
{
  const gs = initGameState(mkPlayers(2));
  // Determinism: initGameState shuffles the chance deck with the unseeded
  // global Math.random, which made the post-reshuffle assertion below ~35%
  // flaky. Re-seed THIS test's deck order with a seeded mulberry32 closure
  // (same PRNG as duel-sim.ts) so the drawn card is stable run-to-run.
  // Production games keep their random shuffle — only this test is pinned.
  let prng = 0x9e3779b9;
  const seededRng = () => {
    prng = (prng + 0x6d2b79f5) >>> 0;
    let t = prng;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  gs.chanceDeckOrder = shuffleIndices(CHANCE_DECK.length, seededRng);
  // Drain the chance deck by drawing all 24 cards (and discarding them all).
  for (let i = 0; i < 24; i++) {
    const { cardId } = drawCard(gs, "chance");
    discardCard(gs, "chance", cardId);
  }
  assertEq("deck order empty after 24 draws", gs.chanceDeckOrder.length, 0);
  assertEq("discard has 24", gs.chanceDiscardOrder.length, 24);
  // Next drawCard should reshuffle (move discard back into deck).
  const { cardId } = drawCard(gs, "chance");
  assertTrue("got a valid card after reshuffle", typeof cardId === "number" && cardId >= 0 && cardId < CHANCE_DECK.length);
  assertEq("discard now empty", gs.chanceDiscardOrder.length, 0);
  assertEq("deck has 23 after one re-draw", gs.chanceDeckOrder.length, 23);
}

console.log("\n== bank-error-in-favor (CC #1) credits $200 ==");
{
  const gs = initGameState(mkPlayers(2));
  gs.players[0].position = 2;
  forceNextCC(gs, 1);
  beginCardDraw(gs, "cc");
  applyCurrentCardEffect(gs);
  assertEq("bank error", gs.players[0].money, 1500 + 200);
}

console.log("\n== repairs is $0 with no houses/hotels ==");
{
  const gs = initGameState(mkPlayers(2));
  gs.players[0].position = 7;
  forceNextChance(gs, 12); // "general repairs"
  beginCardDraw(gs, "chance");
  applyCurrentCardEffect(gs);
  assertEq("repairs no-op", gs.players[0].money, 1500);
}

console.log("\n== Phase 7: repairs cards deduct based on houses/hotels ==");
{
  // Player 0 has 3 houses + 1 hotel on owned properties.
  const gs = initGameState(mkPlayers(2));
  // Stake claim on light-blue tiles owned by player 0.
  gs.propertyOwnership[6] = gs.players[0].socketId;
  gs.propertyOwnership[8] = gs.players[0].socketId;
  gs.propertyOwnership[9] = gs.players[0].socketId;
  gs.building[6] = { houses: 5, mortgaged: false }; // hotel
  gs.building[8] = { houses: 2, mortgaged: false };
  gs.building[9] = { houses: 1, mortgaged: false };
  // 3 houses + 1 hotel.
  // Chance "general repairs": $25/house + $100/hotel = 75 + 100 = 175.
  gs.players[0].position = 7;
  forceNextChance(gs, 12);
  beginCardDraw(gs, "chance");
  applyCurrentCardEffect(gs);
  assertEq("Chance repairs: 75 + 100", gs.players[0].money, 1500 - 175);
}
{
  // Same setup, CC street repairs: $40/house + $115/hotel = 120 + 115 = 235.
  const gs = initGameState(mkPlayers(2));
  gs.propertyOwnership[6] = gs.players[0].socketId;
  gs.propertyOwnership[8] = gs.players[0].socketId;
  gs.propertyOwnership[9] = gs.players[0].socketId;
  gs.building[6] = { houses: 5, mortgaged: false };
  gs.building[8] = { houses: 2, mortgaged: false };
  gs.building[9] = { houses: 1, mortgaged: false };
  gs.players[0].position = 2;
  forceNextCC(gs, 14); // street repairs
  beginCardDraw(gs, "cc");
  applyCurrentCardEffect(gs);
  assertEq("CC repairs: 120 + 115", gs.players[0].money, 1500 - 235);
}
{
  // Player owns properties of someone else in addition — repairs only count own.
  const gs = initGameState(mkPlayers(2));
  // Player 0 has Mediterranean only (1 house). Player 1 owns Boardwalk hotel.
  gs.propertyOwnership[1] = gs.players[0].socketId;
  gs.building[1] = { houses: 1, mortgaged: false };
  gs.propertyOwnership[39] = gs.players[1].socketId;
  gs.building[39] = { houses: 5, mortgaged: false };
  // Active player = 0. Chance repairs: 25*1 + 100*0 = 25.
  gs.players[0].position = 7;
  forceNextChance(gs, 12);
  beginCardDraw(gs, "chance");
  applyCurrentCardEffect(gs);
  assertEq("repairs only own: -$25", gs.players[0].money, 1500 - 25);
}

console.log("\n== Phase 7: building gameState defaults ==");
{
  const gs = initGameState(mkPlayers(2));
  assertEq("building map starts empty", JSON.stringify(gs.building), "{}");
}

// Sanity check: deck definitions are length 16.
console.log("\n== deck sizes ==");
assertEq("CHANCE_DECK length", CHANCE_DECK.length, 24);
assertEq("CC_DECK length", CC_DECK.length, 24);

console.log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
