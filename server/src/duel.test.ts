// Phase 52: Rent Gulag scaffold tests.
//   npx tsc && node dist/duel.test.js
//
// Only the pure, tunable-driven HP-scaling helper has logic worth asserting at
// this phase (the rest is types). Uses the project's default balance constants.

import {
  ownerSpawnHp,
  DUEL_BASE_HP,
  DUEL_HP_PER_HOUSE,
  DUEL_HOTEL_BONUS,
  DUEL_LANDER_HP,
} from "./duel";
import type { BuildingState } from "./index";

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

function b(map: Record<number, BuildingState>): Record<number, BuildingState> {
  return map;
}

console.log("duel.ts — ownerSpawnHp scaling");

// Bare lot (no building entry at all) → base HP, an even fight vs the lander.
assertEq("bare lot (no entry)", ownerSpawnHp({}, 39), DUEL_BASE_HP);
assertEq("lander HP is the bar", DUEL_LANDER_HP, DUEL_BASE_HP); // even by design

// Owned, zero houses (entry exists, e.g. after a mortgage toggle) → base.
assertEq("owned, 0 houses", ownerSpawnHp(b({ 39: { houses: 0, mortgaged: false } }), 39), DUEL_BASE_HP);

// 1–4 houses scale linearly.
assertEq("1 house", ownerSpawnHp(b({ 39: { houses: 1, mortgaged: false } }), 39), DUEL_BASE_HP + DUEL_HP_PER_HOUSE);
assertEq("4 houses", ownerSpawnHp(b({ 39: { houses: 4, mortgaged: false } }), 39), DUEL_BASE_HP + 4 * DUEL_HP_PER_HOUSE);

// Hotel (houses === 5) = full 4-house value + the hotel bonus.
assertEq("hotel", ownerSpawnHp(b({ 39: { houses: 5, mortgaged: false } }), 39), DUEL_BASE_HP + 4 * DUEL_HP_PER_HOUSE + DUEL_HOTEL_BONUS);

// A hotel defender must out-HP the lander by a wide margin (the stakes mechanic).
assertEq(
  "hotel out-HPs lander",
  ownerSpawnHp(b({ 39: { houses: 5, mortgaged: false } }), 39) > DUEL_LANDER_HP * 2,
  true,
);

// Monotonic: more development never lowers HP.
const ladder = [0, 1, 2, 3, 4, 5].map((h) => ownerSpawnHp(b({ 7: { houses: h, mortgaged: false } }), 7));
assertEq("monotonic non-decreasing", ladder.every((v, i) => i === 0 || v >= ladder[i - 1]), true);

// Defensive: a stray houses value above 5 is treated as a hotel, not multiplied unbounded.
assertEq("houses>5 clamps to hotel", ownerSpawnHp(b({ 7: { houses: 9, mortgaged: false } }), 7), ownerSpawnHp(b({ 7: { houses: 5, mortgaged: false } }), 7));

console.log(`\nduel.test: ${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
