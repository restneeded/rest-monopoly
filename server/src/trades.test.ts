// Phase 8: trades unit tests.
//   npx tsc && node dist/trades.test.js

import {
  initGameState,
  validateTradeBundle,
  executeTrade,
  bundleIsEmpty,
  isValidTradeBundle,
  type GameState,
  type TradeBundle,
  type PendingTrade,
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
  // Two-player game; Alice first.
  return initGameState([
    { socketId: "alice", name: "Alice", color: "#e74c3c", isHost: true },
    { socketId: "bob", name: "Bob", color: "#3498db", isHost: false },
  ]);
}

function emptyBundle(): TradeBundle {
  return { money: 0, properties: [], jailFree: { chance: 0, cc: 0 } };
}

console.log("== Phase 8: isValidTradeBundle / bundleIsEmpty ==");
{
  assertTrue("isValidTradeBundle: empty is valid", isValidTradeBundle(emptyBundle()));
  assertTrue("isValidTradeBundle: rejects negative money", !isValidTradeBundle({
    money: -1, properties: [], jailFree: { chance: 0, cc: 0 },
  }));
  assertTrue("isValidTradeBundle: rejects non-int property", !isValidTradeBundle({
    money: 0, properties: [1.5], jailFree: { chance: 0, cc: 0 },
  }));
  assertTrue("isValidTradeBundle: rejects out-of-range property", !isValidTradeBundle({
    money: 0, properties: [40], jailFree: { chance: 0, cc: 0 },
  }));
  assertTrue("isValidTradeBundle: rejects neg jail-free", !isValidTradeBundle({
    money: 0, properties: [], jailFree: { chance: -1, cc: 0 },
  }));
  assertTrue("bundleIsEmpty: nothing", bundleIsEmpty(emptyBundle()));
  assertTrue("bundleIsEmpty: $1", !bundleIsEmpty({ money: 1, properties: [], jailFree: { chance: 0, cc: 0 } }));
}

console.log("== Phase 8: validateTradeBundle ==");
{
  // Mediterranean (1) → Alice; Baltic (3) → Bob.
  const gs = mkGame();
  gs.propertyOwnership[1] = "alice";
  gs.propertyOwnership[3] = "bob";
  gs.players[0].money = 3000;
  gs.players[1].money = 500;

  const give: TradeBundle = { money: 200, properties: [1], jailFree: { chance: 0, cc: 0 } };
  const want: TradeBundle = { money: 0, properties: [3], jailFree: { chance: 0, cc: 0 } };
  assertEq("alice can give Mediterranean + $200", validateTradeBundle(gs, "alice", give), { ok: true });
  assertEq("bob can give Baltic", validateTradeBundle(gs, "bob", want), { ok: true });

  // Sender doesn't own property.
  const bad1: TradeBundle = { money: 0, properties: [3], jailFree: { chance: 0, cc: 0 } };
  const r1 = validateTradeBundle(gs, "alice", bad1);
  assertTrue("alice cannot give Baltic (not owner)", !r1.ok && !!r1.error?.includes("doesn't own"));

  // Insufficient money.
  const bad2: TradeBundle = { money: 99999, properties: [], jailFree: { chance: 0, cc: 0 } };
  const r2 = validateTradeBundle(gs, "bob", bad2);
  assertTrue("bob can't promise $99999", !r2.ok && !!r2.error?.includes("needs"));

  // Houses on tile in trade.
  const gsH = mkGame();
  gsH.propertyOwnership[1] = "alice";
  gsH.propertyOwnership[3] = "alice"; // both browns
  gsH.building[1] = { houses: 2, mortgaged: false };
  const r3 = validateTradeBundle(gsH, "alice", { money: 0, properties: [1], jailFree: { chance: 0, cc: 0 } });
  assertTrue("trade rejected when tile has houses", !r3.ok && !!r3.error?.includes("buildings"));

  // Houses on OTHER tile in same color group → also reject.
  const gsG = mkGame();
  gsG.propertyOwnership[1] = "alice";
  gsG.propertyOwnership[3] = "alice";
  gsG.building[3] = { houses: 1, mortgaged: false };
  const r4 = validateTradeBundle(gsG, "alice", { money: 0, properties: [1], jailFree: { chance: 0, cc: 0 } });
  assertTrue("trade rejected when same-group tile has houses", !r4.ok && !!r4.error?.includes("same group"));

  // Insufficient jail-free cards.
  const r5 = validateTradeBundle(gs, "alice", { money: 0, properties: [], jailFree: { chance: 1, cc: 0 } });
  assertTrue("alice can't give chance jail-free she doesn't have", !r5.ok && !!r5.error?.includes("Chance jail-free"));
}

console.log("== Phase 8: executeTrade — happy path ==");
{
  const gs = mkGame();
  gs.propertyOwnership[1] = "alice";
  gs.propertyOwnership[3] = "bob";
  gs.players[0].money = 3000;
  gs.players[1].money = 500;
  // Alice: 1 Chance jail-free.
  gs.players[0].jailFreeCards.chance = 1;

  const trade: PendingTrade = {
    id: "t1",
    proposerId: "alice",
    targetId: "bob",
    give: { money: 200, properties: [1], jailFree: { chance: 1, cc: 0 } },
    want: { money: 0, properties: [3], jailFree: { chance: 0, cc: 0 } },
    createdAt: 0,
  };
  const events: string[] = [];
  executeTrade(gs, trade, events);

  assertEq("alice money after", gs.players[0].money, 2800);
  assertEq("bob money after", gs.players[1].money, 700);
  assertEq("bob now owns Mediterranean", gs.propertyOwnership[1], "bob");
  assertEq("alice now owns Baltic", gs.propertyOwnership[3], "alice");
  assertEq("alice's chance jail-free transferred", gs.players[0].jailFreeCards.chance, 0);
  assertEq("bob received chance jail-free", gs.players[1].jailFreeCards.chance, 1);
  assertTrue("event log notes acceptance", events.some((e) => e.includes("Trade accepted")));
}

console.log("== Phase 8: rejection path leaves state unchanged ==");
{
  // Re-validate failure simulating concurrent mortgage by target.
  const gs = mkGame();
  gs.propertyOwnership[1] = "alice";
  gs.propertyOwnership[3] = "bob";
  gs.players[0].money = 1000;
  gs.players[1].money = 500;
  // Snapshot for comparison.
  const snap = JSON.stringify({
    money: gs.players.map((p) => p.money),
    own: gs.propertyOwnership,
  });

  // Bob mortgages baltic between proposing and responding.
  gs.building[3] = { houses: 0, mortgaged: true };
  // The trade still validates (mortgaged tiles are tradeable in v0.8 — they
  // transfer with mortgage status preserved).
  const v = validateTradeBundle(gs, "bob", { money: 0, properties: [3], jailFree: { chance: 0, cc: 0 } });
  assertTrue("mortgaged tile still tradable", v.ok);

  // But suppose Bob now owes too much money:
  const r = validateTradeBundle(gs, "bob", { money: 9999, properties: [], jailFree: { chance: 0, cc: 0 } });
  assertTrue("re-validate: can't deliver $9999", !r.ok);
  // Untouched.
  const snap2 = JSON.stringify({
    money: gs.players.map((p) => p.money),
    own: gs.propertyOwnership,
  });
  assertEq("state unchanged on failed validation", snap2, snap);
}

console.log("== Phase 8: concurrent state change — re-validate catches it ==");
{
  const gs = mkGame();
  gs.propertyOwnership[1] = "alice";
  gs.propertyOwnership[3] = "bob";
  gs.players[0].money = 1000;
  gs.players[1].money = 500;

  // Initial validation succeeds.
  const want: TradeBundle = { money: 0, properties: [3], jailFree: { chance: 0, cc: 0 } };
  assertTrue("initial validate ok", validateTradeBundle(gs, "bob", want).ok);

  // Between propose and respond, Bob built a house on Baltic somehow (this
  // wouldn't actually happen without a monopoly; we test the RE-VALIDATE
  // catches state change).
  gs.building[3] = { houses: 1, mortgaged: false };
  const re = validateTradeBundle(gs, "bob", want);
  assertTrue("re-validate fails after building", !re.ok);
}

console.log(`\n=== ${passes} pass, ${failures} fail ===`);
if (failures > 0) process.exit(1);
