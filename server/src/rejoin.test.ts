// Phase 40: rejoin / disconnect-grace unit tests.
//   npx tsc && node dist/rejoin.test.js
//
// Scope: identity preservation. We test the pure helpers
// (remapSocketId, isValidPlayerIdShape, genPlayerId) plus end-to-end state
// remapping on a fabricated Room snapshot. The lobby:rejoin socket handler
// itself is exercised manually in browser QA — these tests cover the data
// transformation it relies on, since regressions there silently corrupt
// ownership / pendingPayment / pendingTrade.

import {
  initGameState,
  remapSocketId,
  isValidPlayerIdShape,
  genPlayerId,
  type Player,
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

function assertTrue(label: string, cond: boolean) {
  if (cond) {
    passes += 1;
    console.log(`  PASS ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${label}`);
  }
}

function mkRoom(): Room {
  const players: Player[] = [
    { socketId: "sock-A", name: "Alice", color: "#e74c3c", isHost: true,  playerId: "pid-A" },
    { socketId: "sock-B", name: "Bob",   color: "#3498db", isHost: false, playerId: "pid-B" },
  ];
  const gs = initGameState(players);
  // Stage state that touches every remapped field.
  gs.propertyOwnership[1]  = "sock-A";   // Mediterranean
  gs.propertyOwnership[3]  = "sock-A";   // Baltic
  gs.propertyOwnership[5]  = "sock-B";   // Reading RR
  gs.lastMove = {
    seq: 7, playerSocketId: "sock-A", d1: 3, d2: 4, isDoubles: false,
    path: [1, 2, 3], teleportLast: false, passedGo: false,
    events: ["Alice rolled 3+4=7"], trajectory: null,
  };
  gs.lastCardDrawn = {
    deck: "chance", cardId: 0, text: "Advance to GO", seq: 1,
    playerName: "Alice", playerSocketId: "sock-A",
  };
  gs.pendingPayment = { amount: 50, creditor: "sock-B", debtorId: "sock-A", reason: "rent" };
  gs.pendingTrade   = {
    id: "t1", proposerId: "sock-A", targetId: "sock-B",
    give: { money: 100, properties: [], jailFree: { chance: 0, cc: 0 } },
    want: { money: 0,   properties: [5], jailFree: { chance: 0, cc: 0 } },
    createdAt: Date.now(),
  };
  gs.winnerId = "sock-A";
  return {
    code: "TESTRM",
    players,
    phase: "in-game",
    createdAt: Date.now(),
    gameState: gs,
    playerStats: {
      "sock-A": { rolls: 4, doublesRolled: 1, moneyEarned: 200, moneySpent: 50,
                  propertiesOwned: 2, buildingsBuilt: 0, timesInJail: 0, timesPassedGo: 1 },
      "sock-B": { rolls: 3, doublesRolled: 0, moneyEarned: 0, moneySpent: 0,
                  propertiesOwned: 1, buildingsBuilt: 0, timesInJail: 0, timesPassedGo: 0 },
    },
    chatMessages: [
      { id: "c1", authorId: "sock-A", name: "Alice", color: "#e74c3c", text: "gg", ts: 1 },
      { id: "c2", authorId: "sock-B", name: "Bob",   color: "#3498db", text: "wp", ts: 2 },
    ],
    achievementsByPlayer: { "sock-A": ["first-property"] },
    freeParkingPot: 0,
  };
}

console.log("\n=== Phase 40 rejoin / identity tests ===");

// 1. genPlayerId returns a uuid-shaped token.
{
  const id = genPlayerId();
  assertTrue("genPlayerId is uuid-shaped",
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id));
  // Two consecutive calls must differ.
  const id2 = genPlayerId();
  assertTrue("genPlayerId is unique across calls", id !== id2);
}

// 2. isValidPlayerIdShape accepts uuids + tokens, rejects junk.
{
  assertTrue("accepts a real uuid",
    isValidPlayerIdShape("550e8400-e29b-41d4-a716-446655440000"));
  assertTrue("accepts an alphanumeric token",
    isValidPlayerIdShape("AbCd1234-XyZ"));
  assertTrue("rejects empty string", !isValidPlayerIdShape(""));
  assertTrue("rejects too-short", !isValidPlayerIdShape("abc"));
  assertTrue("rejects non-string", !isValidPlayerIdShape(12345 as unknown));
  assertTrue("rejects script-injection chars", !isValidPlayerIdShape("<script>x</script>"));
  assertTrue("rejects 200-char overflow", !isValidPlayerIdShape("a".repeat(200)));
}

// 3. remapSocketId rewrites every reference in one room.
{
  const room = mkRoom();
  const gs = room.gameState!;

  remapSocketId(room, "sock-A", "sock-A2");

  // 3a. lobby slot rebound.
  assertEq("Alice lobby socketId rebound",
    room.players.find((p) => p.playerId === "pid-A")?.socketId, "sock-A2");
  // Bob untouched.
  assertEq("Bob lobby socketId unchanged",
    room.players.find((p) => p.playerId === "pid-B")?.socketId, "sock-B");

  // 3b. game state slot rebound.
  assertEq("Alice gs socketId rebound",
    gs.players.find((p) => p.playerId === "pid-A")?.socketId, "sock-A2");

  // 3c. property ownership rebound for Alice's two properties; Bob's untouched.
  assertEq("Mediterranean owner rebound", gs.propertyOwnership[1], "sock-A2");
  assertEq("Baltic owner rebound",        gs.propertyOwnership[3], "sock-A2");
  assertEq("Reading RR owner unchanged",  gs.propertyOwnership[5], "sock-B");

  // 3d. lastMove + lastCardDrawn references swapped.
  assertEq("lastMove.playerSocketId rebound",       gs.lastMove?.playerSocketId,       "sock-A2");
  assertEq("lastCardDrawn.playerSocketId rebound",  gs.lastCardDrawn?.playerSocketId,  "sock-A2");

  // 3e. pendingPayment.debtorId rebound; creditor is Bob → unchanged.
  assertEq("pendingPayment.debtorId rebound", gs.pendingPayment?.debtorId, "sock-A2");
  assertEq("pendingPayment.creditor unchanged", gs.pendingPayment?.creditor, "sock-B");

  // 3f. pendingTrade.proposerId rebound (Alice was proposer). targetId Bob unchanged.
  assertEq("pendingTrade.proposerId rebound", gs.pendingTrade?.proposerId, "sock-A2");
  assertEq("pendingTrade.targetId unchanged", gs.pendingTrade?.targetId,   "sock-B");

  // 3g. winnerId rebound (set to Alice on the fixture).
  assertEq("winnerId rebound", gs.winnerId, "sock-A2");

  // 3h. playerStats key migrated; old key gone.
  assertTrue("playerStats[new] exists",  !!room.playerStats["sock-A2"]);
  assertTrue("playerStats[old] removed", !room.playerStats["sock-A"]);
  // The migrated stats must equal what they were under the old key.
  assertEq("playerStats[new].propertiesOwned preserved",
    room.playerStats["sock-A2"].propertiesOwned, 2);

  // 3i. achievementsByPlayer key migrated.
  assertEq("achievementsByPlayer[new]", room.achievementsByPlayer["sock-A2"], ["first-property"]);
  assertTrue("achievementsByPlayer[old] removed", !room.achievementsByPlayer["sock-A"]);

  // 3j. chat authorId migrated for Alice's lines only.
  const aliceChats = room.chatMessages.filter((m) => m.authorId === "sock-A2");
  const bobChats   = room.chatMessages.filter((m) => m.authorId === "sock-B");
  assertEq("Alice chat authorId rebound", aliceChats.length, 1);
  assertEq("Bob chat authorId unchanged", bobChats.length, 1);
}

// 4. Identity-preservation invariant: cash, position, jail-free hand, and
//    properties-owned count survive a remap unchanged.
{
  const room = mkRoom();
  const gs = room.gameState!;
  const beforeAlice = JSON.parse(JSON.stringify(
    gs.players.find((p) => p.playerId === "pid-A"),
  ));
  remapSocketId(room, "sock-A", "sock-A3");
  const afterAlice  = gs.players.find((p) => p.playerId === "pid-A")!;
  // Snapshot equality EXCEPT socketId (which by definition changes).
  const { socketId: _oldSid, ...beforeRest } = beforeAlice;
  const { socketId: newSid,  ...afterRest  } = afterAlice;
  void _oldSid;
  assertEq("Alice non-id fields unchanged across rebind", afterRest, beforeRest);
  assertEq("Alice new socketId reflected",                newSid,    "sock-A3");
}

// 5. No-op when oldId === newId.
{
  const room = mkRoom();
  remapSocketId(room, "sock-A", "sock-A");
  assertEq("Alice socketId untouched on no-op",
    room.players.find((p) => p.playerId === "pid-A")?.socketId, "sock-A");
}

// 6. Bystander untouched: remapping Alice doesn't disturb any of Bob's data.
{
  const room = mkRoom();
  const beforeBob = JSON.parse(JSON.stringify(
    room.players.find((p) => p.playerId === "pid-B"),
  ));
  const beforeBobStats = JSON.parse(JSON.stringify(room.playerStats["sock-B"]));
  remapSocketId(room, "sock-A", "sock-A4");
  assertEq("Bob slot intact",  room.players.find((p) => p.playerId === "pid-B"), beforeBob);
  assertEq("Bob stats intact", room.playerStats["sock-B"], beforeBobStats);
}

console.log("\n");
if (failures > 0) {
  console.log(`${passes} passed, ${failures} FAILED`);
  process.exit(1);
} else {
  console.log(`${passes} passed, 0 failed`);
}
