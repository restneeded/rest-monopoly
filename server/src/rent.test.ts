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

console.log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
