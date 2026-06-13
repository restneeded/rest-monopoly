// Phase 55: drift guard for the shared duel simulation.
//   npx tsc && node dist/duel-sim-sync.test.js
//
// client/src/duel-sim.ts is a byte-for-byte mirror of server/src/duel-sim.ts
// so the client can replay the EXACT stepDuel for prediction/reconciliation
// (the anti-rubber-banding contract — see duel-determinism.test.ts). If the
// two ever diverge, client prediction silently desyncs. This test fails the
// build the moment they differ, so the mirror can never rot.
//
// To re-sync after intentionally editing the server copy:
//   cp server/src/duel-sim.ts client/src/duel-sim.ts

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

let passes = 0;
let failures = 0;
function assertTrue(label: string, cond: boolean) {
  if (cond) { passes += 1; console.log(`  PASS ${label}`); }
  else { failures += 1; console.log(`  FAIL ${label}`); }
}

// __dirname is server/dist at runtime.
const serverPath = join(__dirname, "..", "src", "duel-sim.ts");
const clientPath = join(__dirname, "..", "..", "client", "src", "duel-sim.ts");

console.log("duel-sim mirror sync");

assertTrue("server duel-sim.ts exists", existsSync(serverPath));
assertTrue("client duel-sim.ts mirror exists", existsSync(clientPath));

if (existsSync(serverPath) && existsSync(clientPath)) {
  const a = readFileSync(serverPath, "utf8");
  const b = readFileSync(clientPath, "utf8");
  assertTrue(
    "client/src/duel-sim.ts is byte-identical to server/src/duel-sim.ts " +
    `(server ${a.length}B, client ${b.length}B)`,
    a === b,
  );
}

console.log(`\nduel-sim-sync: ${passes} pass, ${failures} fail`);
if (failures > 0) process.exit(1);
