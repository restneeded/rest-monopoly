// Tiny unit tests for computeRent. Run via:
//   npx tsc && node dist/rent.test.js
// or after the main `npm run build` step (rent.test.ts is included in src/
// so tsc compiles it alongside index.ts).

import { computeRent } from "./rent";

let passes = 0;
let failures = 0;

function assertEq(label: string, got: number, want: number) {
  if (got === want) {
    passes += 1;
    console.log(`  PASS ${label} = ${got}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${label}: got ${got}, want ${want}`);
  }
}

// ---- Property base & monopoly ----
{
  // Mediterranean alone: base $2.
  const own: Record<number, string> = { 1: "alice" };
  assertEq("Mediterranean base rent", computeRent(1, "alice", own, 0), 2);
}
{
  // Both browns: monopoly $4 on Mediterranean, $8 on Baltic.
  const own: Record<number, string> = { 1: "alice", 3: "alice" };
  assertEq("Mediterranean monopoly rent", computeRent(1, "alice", own, 0), 4);
  assertEq("Baltic monopoly rent", computeRent(3, "alice", own, 0), 8);
}
{
  // Boardwalk alone: $50; with Park Place: $100.
  const own1: Record<number, string> = { 39: "alice" };
  assertEq("Boardwalk base rent", computeRent(39, "alice", own1, 0), 50);
  const own2: Record<number, string> = { 37: "alice", 39: "alice" };
  assertEq("Boardwalk monopoly rent", computeRent(39, "alice", own2, 0), 100);
}
{
  // Light blues incomplete (only 2 of 3): base.
  const own: Record<number, string> = { 6: "alice", 8: "alice" };
  assertEq("Oriental partial-group base rent", computeRent(6, "alice", own, 0), 6);
}

// ---- Railroads ----
{
  const own: Record<number, string> = { 5: "alice" };
  assertEq("RR x1", computeRent(5, "alice", own, 0), 25);
}
{
  const own: Record<number, string> = { 5: "alice", 15: "alice" };
  assertEq("RR x2 (Reading)", computeRent(5, "alice", own, 0), 50);
  assertEq("RR x2 (Penn)", computeRent(15, "alice", own, 0), 50);
}
{
  const own: Record<number, string> = { 5: "alice", 15: "alice", 25: "alice" };
  assertEq("RR x3", computeRent(25, "alice", own, 0), 100);
}
{
  const own: Record<number, string> = { 5: "alice", 15: "alice", 25: "alice", 35: "alice" };
  assertEq("RR x4", computeRent(35, "alice", own, 0), 200);
}

// ---- Utilities ----
{
  // 1 utility, dice sum 7 -> 4*7 = 28.
  const own: Record<number, string> = { 12: "alice" };
  assertEq("Utility x1 (sum 7)", computeRent(12, "alice", own, 7), 28);
}
{
  // Both utilities, dice sum 9 -> 10*9 = 90.
  const own: Record<number, string> = { 12: "alice", 28: "alice" };
  assertEq("Utility x2 (sum 9)", computeRent(28, "alice", own, 9), 90);
}

// ---- Mixed: another player owning interferes ----
{
  // Bob has Boardwalk; Alice has Park Place. Park Place rent stays base.
  const own: Record<number, string> = { 37: "alice", 39: "bob" };
  assertEq("Park Place base when bob holds Boardwalk", computeRent(37, "alice", own, 0), 35);
}

// ---- Phase 7: houses & hotel ----
{
  // Light blue full set, 1 house on Oriental → 30.
  const own: Record<number, string> = { 6: "alice", 8: "alice", 9: "alice" };
  const b = { 6: { houses: 1, mortgaged: false } };
  assertEq("Oriental h1 rent", computeRent(6, "alice", own, 0, b), 30);
}
{
  // 4 houses on Oriental → 400.
  const own: Record<number, string> = { 6: "alice", 8: "alice", 9: "alice" };
  const b = { 6: { houses: 4, mortgaged: false } };
  assertEq("Oriental h4 rent", computeRent(6, "alice", own, 0, b), 400);
}
{
  // Hotel on Boardwalk → 2000.
  const own: Record<number, string> = { 37: "alice", 39: "alice" };
  const b = { 39: { houses: 5, mortgaged: false } };
  assertEq("Boardwalk hotel rent", computeRent(39, "alice", own, 0, b), 2000);
}

// ---- Phase 7: mortgage zeroes rent ----
{
  // Mortgaged property pays 0.
  const own: Record<number, string> = { 6: "alice", 8: "alice", 9: "alice" };
  const b = { 6: { houses: 0, mortgaged: true } };
  assertEq("mortgaged Oriental rent = 0", computeRent(6, "alice", own, 0, b), 0);
}
{
  // Mortgaged tile in group → others lose monopoly doubling.
  // Light blue: Vermont mortgaged, Oriental rent should be base $6, not $12.
  const own: Record<number, string> = { 6: "alice", 8: "alice", 9: "alice" };
  const b = { 8: { houses: 0, mortgaged: true } };
  assertEq("Oriental base rent when Vermont mortgaged", computeRent(6, "alice", own, 0, b), 6);
}
{
  // Mortgaged railroad doesn't count.
  // Alice has Reading + Penn but Reading mortgaged. Penn rent should be x1 = 25.
  const own: Record<number, string> = { 5: "alice", 15: "alice" };
  const b = { 5: { houses: 0, mortgaged: true } };
  assertEq("Penn rent when Reading mortgaged", computeRent(15, "alice", own, 0, b), 25);
}
{
  // Mortgaged utility pays 0.
  const own: Record<number, string> = { 12: "alice" };
  const b = { 12: { houses: 0, mortgaged: true } };
  assertEq("mortgaged utility rent = 0", computeRent(12, "alice", own, 7, b), 0);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
