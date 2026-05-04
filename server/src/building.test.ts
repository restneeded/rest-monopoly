// Phase 7: building/mortgage rule tests.
//   npx tsc && node dist/building.test.js

import {
  tryBuildHouse,
  trySellHouse,
  tryMortgage,
  tryUnmortgage,
  type BuildingMap,
} from "./building";
import { computeRent } from "./rent";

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

function lightBlueOwn(socketId: string): Record<number, string> {
  return { 6: socketId, 8: socketId, 9: socketId };
}

function mkCtx(money = 1000, ownership: Record<number, string> = {}, building: BuildingMap = {}) {
  return {
    ownership,
    building,
    player: { socketId: "alice", money },
  };
}

console.log("== Phase 7: tryBuildHouse ==");
{
  // No monopoly → fail.
  const ctx = mkCtx(1000, { 6: "alice" });
  const r = tryBuildHouse(ctx, 6);
  assertTrue("partial group rejected", !r.ok);
}
{
  // Full light-blue, build on Oriental: cost $50.
  const ctx = mkCtx(1000, lightBlueOwn("alice"));
  const r = tryBuildHouse(ctx, 6);
  assertTrue("ok 1st house Oriental", r.ok);
  if (r.ok) {
    assertEq("Oriental cost = 50", r.cost, 50);
    assertEq("Oriental newCount = 1", r.newCount, 1);
  }
  assertEq("money deducted", ctx.player.money, 950);
  assertEq("Oriental house count", ctx.building[6]?.houses, 1);
}
{
  // Even-build: Oriental at 1, Vermont at 0. Building 2nd Oriental rejected.
  const ctx = mkCtx(1000, lightBlueOwn("alice"), { 6: { houses: 1, mortgaged: false } });
  const r = tryBuildHouse(ctx, 6);
  assertTrue("even-build rejects 2nd Oriental", !r.ok);
}
{
  // Even-build: all 3 at 1. Building any one ok.
  const ctx = mkCtx(1000, lightBlueOwn("alice"), {
    6: { houses: 1, mortgaged: false },
    8: { houses: 1, mortgaged: false },
    9: { houses: 1, mortgaged: false },
  });
  const r = tryBuildHouse(ctx, 6);
  assertTrue("even-build allows from h1 floor", r.ok);
}
{
  // Even-build: all at 4 → build hotel (count 5) on any.
  const ctx = mkCtx(1000, lightBlueOwn("alice"), {
    6: { houses: 4, mortgaged: false },
    8: { houses: 4, mortgaged: false },
    9: { houses: 4, mortgaged: false },
  });
  const r = tryBuildHouse(ctx, 6);
  assertTrue("hotel from 4 houses", r.ok);
  if (r.ok) assertEq("Oriental hotel newCount = 5", r.newCount, 5);
}
{
  // Already a hotel.
  const ctx = mkCtx(1000, lightBlueOwn("alice"), { 6: { houses: 5, mortgaged: false } });
  const r = tryBuildHouse(ctx, 6);
  assertTrue("hotel can't level up", !r.ok);
}
{
  // Mortgaged property in group blocks build.
  const ctx = mkCtx(1000, lightBlueOwn("alice"), { 8: { houses: 0, mortgaged: true } });
  const r = tryBuildHouse(ctx, 6);
  assertTrue("mortgaged in group blocks build", !r.ok);
}
{
  // Insufficient money.
  const ctx = mkCtx(20, lightBlueOwn("alice"));
  const r = tryBuildHouse(ctx, 6);
  assertTrue("insufficient money", !r.ok);
}

console.log("\n== Phase 7: trySellHouse ==");
{
  // Sell from 1 house Oriental → refund $25.
  const ctx = mkCtx(1000, lightBlueOwn("alice"), { 6: { houses: 1, mortgaged: false } });
  const r = trySellHouse(ctx, 6);
  assertTrue("sell ok", r.ok);
  if (r.ok) {
    assertEq("Oriental refund 25", r.refund, 25);
    assertEq("Oriental newCount = 0", r.newCount, 0);
  }
  assertEq("money += 25", ctx.player.money, 1025);
}
{
  // Sell hotel on Oriental → newCount = 4 (returns to 4 houses' worth, in
  // the simplified single-currency model of "refund half house cost").
  const ctx = mkCtx(1000, lightBlueOwn("alice"), { 6: { houses: 5, mortgaged: false } });
  const r = trySellHouse(ctx, 6);
  assertTrue("sell hotel ok", r.ok);
  if (r.ok) {
    assertEq("hotel→4 newCount", r.newCount, 4);
    assertEq("hotel→4 refund 25", r.refund, 25);
  }
}
{
  // Even-sell: Oriental 1, Vermont 2 → Oriental sell rejected (must sell
  // larger first).
  const ctx = mkCtx(1000, lightBlueOwn("alice"), {
    6: { houses: 1, mortgaged: false },
    8: { houses: 2, mortgaged: false },
  });
  const r = trySellHouse(ctx, 6);
  assertTrue("even-sell rejects smaller first", !r.ok);
}
{
  // Even-sell: all at 2 → can sell from any.
  const ctx = mkCtx(1000, lightBlueOwn("alice"), {
    6: { houses: 2, mortgaged: false },
    8: { houses: 2, mortgaged: false },
    9: { houses: 2, mortgaged: false },
  });
  const r = trySellHouse(ctx, 6);
  assertTrue("even-sell from level allows any", r.ok);
}

console.log("\n== Phase 7: tryMortgage ==");
{
  // Mortgage Oriental ($100 price) → +$50.
  const ctx = mkCtx(0, lightBlueOwn("alice"));
  const r = tryMortgage(ctx, 6);
  assertTrue("mortgage ok", r.ok);
  if (r.ok) assertEq("mortgage value $50", r.value, 50);
  assertEq("money += 50", ctx.player.money, 50);
  assertEq("Oriental mortgaged", ctx.building[6]?.mortgaged, true);
}
{
  // Already mortgaged → fail.
  const ctx = mkCtx(0, lightBlueOwn("alice"), { 6: { houses: 0, mortgaged: true } });
  const r = tryMortgage(ctx, 6);
  assertTrue("already mortgaged rejected", !r.ok);
}
{
  // Houses anywhere in group → fail.
  const ctx = mkCtx(0, lightBlueOwn("alice"), { 8: { houses: 1, mortgaged: false } });
  const r = tryMortgage(ctx, 6);
  assertTrue("houses in group rejected", !r.ok);
}
{
  // Rent on a mortgaged property is 0.
  const ctx = mkCtx(0, lightBlueOwn("alice"));
  tryMortgage(ctx, 6);
  const rent = computeRent(6, "alice", ctx.ownership, 0, ctx.building);
  assertEq("rent on mortgaged tile = 0", rent, 0);
}

console.log("\n== Phase 7: tryUnmortgage ==");
{
  // Unmortgage Oriental: cost = ceil(50 * 1.1) = 55.
  const ctx = mkCtx(100, lightBlueOwn("alice"), { 6: { houses: 0, mortgaged: true } });
  const r = tryUnmortgage(ctx, 6);
  assertTrue("unmortgage ok", r.ok);
  if (r.ok) assertEq("unmortgage cost 55", r.cost, 55);
  assertEq("money -= 55", ctx.player.money, 45);
  assertEq("Oriental no longer mortgaged", ctx.building[6]?.mortgaged, false);
}
{
  // Insufficient money for unmortgage.
  const ctx = mkCtx(20, lightBlueOwn("alice"), { 6: { houses: 0, mortgaged: true } });
  const r = tryUnmortgage(ctx, 6);
  assertTrue("unmortgage insufficient money rejected", !r.ok);
  assertEq("money unchanged", ctx.player.money, 20);
}
{
  // Boardwalk (price 400) unmortgage cost = ceil(200 * 1.1) = 220.
  const ctx = mkCtx(500, { 39: "alice" }, { 39: { houses: 0, mortgaged: true } });
  const r = tryUnmortgage(ctx, 39);
  assertTrue("Boardwalk unmortgage ok", r.ok);
  if (r.ok) assertEq("Boardwalk unmortgage cost 220", r.cost, 220);
}

console.log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
