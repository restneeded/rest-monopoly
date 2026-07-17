// Phase 54: Rent Gulag — duel-sim DETERMINISM + anti-rubber-banding harness.
//   cd server && npx tsc && node dist/duel-determinism.test.js
//
// This suite is the load-bearing correctness proof for the netcode contract
// (docs/rent-gulag-architecture.md Appendix A, "Prediction determinism
// contract"): the SAME initial state + SAME input sequence through `stepDuel`
// must yield BYTE-IDENTICAL state every run, and a client "replay" of an input
// prefix must match the server's authoritative state at that tick EXACTLY — the
// guarantee Phase 55's prediction/reconciliation rides on (no rubber-banding).
//
// It imports ONLY from the pure modules `./duel-sim` and `./duel` — never
// duel-runtime, never index — so it exercises the same code the client will
// later replay. All randomness is a seeded inline mulberry32, so the whole suite
// is reproducible. Same harness shape as building.test.ts (assertEq/assertTrue,
// prints "N pass, M fail", exits non-zero on failure).

import {
  createDuelState,
  stepDuel,
  cloneState,
  DUEL_DT,
  mulberry32,
  ARENA_DEFAULT,
  WEAPONS,
  minTicksBetweenShots,
  type DuelInput,
  type DuelSimState,
  type DuelRole,
} from "./duel-sim";
import { ownerSpawnHp, DUEL_LANDER_HP, DUEL_BASE_HP } from "./duel";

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

function assertTrue(label: string, cond: boolean, extra?: string) {
  if (cond) {
    passes += 1;
    console.log(`  PASS ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${label}${extra ? " :: " + extra : ""}`);
  }
}

// Canonical serialization for the byte-identical comparison. For the object
// literals the sim builds, V8 JSON.stringify is insertion-ordered and stable —
// and crucially IDENTICAL for two runs of the same code, which is exactly the
// determinism property under test. JSON also encodes NaN -> null, so a NaN-poison
// would surface either here (state mismatch) or in the explicit finite scan.
function ser(s: DuelSimState): string {
  return JSON.stringify(s);
}

// ─────────────────────────────────────────────────────────────────────────────
// Deterministic, reproducible input generator. A seeded mulberry32 (NEVER
// Math.random) drives "interesting" intents — movement, look, jumps, fires,
// weapon switches — so determinism is tested under a realistic, varied stream.
// ─────────────────────────────────────────────────────────────────────────────
interface InputSeq {
  lander: (DuelInput | null)[];
  owner: (DuelInput | null)[];
}

function makeInputs(seed: number, ticks: number): InputSeq {
  const lander: (DuelInput | null)[] = [];
  const owner: (DuelInput | null)[] = [];
  let s = seed >>> 0;
  const draw = (): number => {
    const r = mulberry32(s);
    s = r.next >>> 0;
    return r.value;
  };
  const mk = (i: number): DuelInput => ({
    moveX: draw() * 2 - 1,
    moveZ: draw() * 2 - 1,
    lookDX: (draw() - 0.5) * 0.4,
    lookDY: (draw() - 0.5) * 0.4,
    jump: draw() > 0.85,
    fire: draw() > 0.45,
    switchWeapon: draw() > 0.95 ? (draw() > 0.5 ? "launcher" : "rifle") : null,
    seq: i,
  });
  for (let i = 0; i < ticks; i++) {
    // Occasionally drop an input (null) on either side to exercise the
    // "no input this tick" path — still fully deterministic given the seed.
    lander.push(draw() > 0.04 ? mk(i) : null);
    owner.push(draw() > 0.04 ? mk(i) : null);
  }
  return { lander, owner };
}

// Step `ticks` inputs from `init`, returning the per-tick trace (trace[i] is the
// state AFTER applying input i, i.e. the authoritative state at tick i+1).
function runTrace(init: DuelSimState, inputs: InputSeq, ticks: number): DuelSimState[] {
  const trace: DuelSimState[] = [];
  let s = init;
  for (let i = 0; i < ticks; i++) {
    s = stepDuel(s, { lander: inputs.lander[i], owner: inputs.owner[i] }, DUEL_DT);
    trace.push(s);
  }
  return trace;
}

// Recursively scan for NaN — the classic permanent-desync source (NaN !== NaN
// means a poisoned replay can never reconcile). NOTE: ±Infinity is NOT flagged:
// melee `ammo` is the intentional `Infinity` sentinel from WEAPONS.melee.ammo,
// which is a fixed, replay-stable value (and JSON-encodes identically), so it
// can never cause a desync — only NaN can.
function findNonFinite(v: unknown, path: string, hits: string[]): void {
  if (typeof v === "number") {
    if (Number.isNaN(v)) hits.push(`${path}=NaN`);
    return;
  }
  if (v && typeof v === "object") {
    for (const k of Object.keys(v as Record<string, unknown>)) {
      findNonFinite((v as Record<string, unknown>)[k], `${path}.${k}`, hits);
    }
  }
}

const SEED = 0xc0ffee11;
const TICKS = 300;

// ─────────────────────────────────────────────────────────────────────────────
console.log("== Phase 54: (1) DETERMINISM — byte-identical replay ==");
// ─────────────────────────────────────────────────────────────────────────────
{
  const inputs = makeInputs(SEED, TICKS);
  const traceA = runTrace(createDuelState(), inputs, TICKS);
  const traceB = runTrace(createDuelState(), inputs, TICKS);

  // Final states must be byte-identical.
  assertTrue(
    "two replays produce byte-identical FINAL state (300 ticks)",
    ser(traceA[TICKS - 1]) === ser(traceB[TICKS - 1]),
  );

  // A chosen mid-run tick must also match exactly (not just the endpoint).
  const MID = 137;
  assertTrue(
    `two replays match at a chosen mid-run tick (${MID})`,
    ser(traceA[MID]) === ser(traceB[MID]),
  );

  // Stronger: find the FIRST divergent tick across the whole trace (should be
  // none). Reported explicitly so a regression points at the exact tick.
  let firstDiverge = -1;
  for (let i = 0; i < TICKS; i++) {
    if (ser(traceA[i]) !== ser(traceB[i])) {
      firstDiverge = i;
      break;
    }
  }
  assertTrue(
    "no tick diverges across the entire 300-tick trace",
    firstDiverge === -1,
    `first diverged at tick ${firstDiverge}`,
  );

  // Running stepDuel twice on the SAME state object with the SAME input returns
  // identical successors (pure function — no hidden/ambient state carried over).
  const s0 = createDuelState();
  const i0 = { lander: inputs.lander[0], owner: inputs.owner[0] };
  assertTrue(
    "stepDuel is a pure function of (state, inputs) — repeated calls identical",
    ser(stepDuel(s0, i0, DUEL_DT)) === ser(stepDuel(s0, i0, DUEL_DT)),
  );

  // No NaN / non-finite anywhere in the trace (would be an un-reconcilable desync).
  const hits: string[] = [];
  for (let i = 0; i < traceA.length; i++) findNonFinite(traceA[i].fighters, `tick${i}`, hits);
  assertTrue("no NaN/non-finite in fighter state across the trace", hits.length === 0, hits.slice(0, 5).join(", "));
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n== Phase 54: (2) ANTI-RUBBER-BANDING — client replay === server authority ==");
// ─────────────────────────────────────────────────────────────────────────────
{
  const inputs = makeInputs(SEED ^ 0x55aa55aa, TICKS);

  // "Server authoritative" trace: step ALL inputs from the canonical init.
  const server = runTrace(createDuelState(), inputs, TICKS);

  // (2a) Whole-prefix replay: a client that replays the SAME T inputs from the
  // SAME initial state must match the server's state at EVERY checkpoint tick.
  // This is the exact operation prediction/reconciliation performs.
  const checkpoints = [0, 1, 13, 60, 149, 200, 299];
  let allMatch = true;
  let detail = "";
  for (const T of checkpoints) {
    // server[T] is the authoritative state at tick T+1 inputs applied; align by
    // replaying T+1 inputs from scratch and comparing to server[T].
    const replay = runTrace(createDuelState(), inputs, T + 1);
    if (ser(replay[T]) !== ser(server[T])) {
      allMatch = false;
      detail = `checkpoint tick ${T} diverged`;
      break;
    }
  }
  assertTrue("client full-prefix replay === server authority at every checkpoint", allMatch, detail);

  // (2b) Fork-and-replay (true reconciliation shape): fork the authoritative
  // state at tick T, then replay the next K *unacked* inputs forward; the
  // forked replay MUST land exactly on the server's state at each of those ticks.
  const forks = [0, 25, 88, 175, 260];
  const K = 20;
  let forkMatch = true;
  let forkDetail = "";
  for (const T of forks) {
    // base = authoritative state right before input index T is applied.
    const base = T === 0 ? createDuelState() : cloneState(server[T - 1]);
    let cs = base;
    for (let k = 0; k < K && T + k < TICKS; k++) {
      cs = stepDuel(cs, { lander: inputs.lander[T + k], owner: inputs.owner[T + k] }, DUEL_DT);
      if (ser(cs) !== ser(server[T + k])) {
        forkMatch = false;
        forkDetail = `fork T=${T} k=${k} (tick ${T + k}) diverged`;
        break;
      }
    }
    if (!forkMatch) break;
  }
  assertTrue("forked client replay reconciles to server authority over a 20-tick window", forkMatch, forkDetail);

  // (2c) The replay must NOT mutate the authoritative trace it forked from
  // (immutable-in contract — otherwise a real client would corrupt server state).
  const guardSeed = makeInputs(SEED ^ 0x0badf00d, 50);
  const auth = runTrace(createDuelState(), guardSeed, 50);
  const snapBefore = auth.map(ser);
  // Replay a forked window over the same inputs.
  let f = cloneState(auth[10 - 1]);
  for (let k = 0; k < 20; k++) f = stepDuel(f, { lander: guardSeed.lander[10 + k], owner: guardSeed.owner[10 + k] }, DUEL_DT);
  const snapAfter = auth.map(ser);
  assertTrue("forking + replaying does not mutate the authoritative trace", JSON.stringify(snapBefore) === JSON.stringify(snapAfter));
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n== Phase 54: (3) COMBAT SANITY — aimed fire kills; hotel HP outlasts bare lot ==");
// ─────────────────────────────────────────────────────────────────────────────

// A pure aimed-fire input: stand still, hold fire, no look change. The lander
// spawns at (0,-10.5) facing +Z (yaw 0) and the owner at (0,+10.5) facing -Z, so
// a level shot at eye height passes OVER the 1.1 m central platform and connects.
const HOLD_FIRE: DuelInput = {
  moveX: 0, moveZ: 0, lookDX: 0, lookDY: 0, jump: false, fire: true, ads: true, switchWeapon: null, seq: 0,
};
const IDLE: DuelInput = {
  moveX: 0, moveZ: 0, lookDX: 0, lookDY: 0, jump: false, fire: false, switchWeapon: null, seq: 0,
};

// Drive `landerMaxHp` vs `ownerMaxHp` with the lander firing straight ahead and
// the owner idle; return the tick at which the owner dies (winner === "lander"),
// or -1 if it never dies within `maxTicks`.
function ticksToKillOwner(landerMaxHp: number, ownerMaxHp: number, maxTicks: number): { tick: number; winner: DuelRole | null } {
  // Combat-mechanics assertions need a CLEAR line of fire — they test that
  // aimed fire kills, not the map layout. The live ARENA_DEFAULT now has cover
  // walls that block the spawn-to-spawn shot (intended gameplay), so use a
  // cover-free copy of it here.
  let s = createDuelState(landerMaxHp, ownerMaxHp, { ...ARENA_DEFAULT, cover: [] });
  for (let i = 0; i < maxTicks; i++) {
    s = stepDuel(s, { lander: HOLD_FIRE, owner: IDLE }, DUEL_DT);
    if (s.winner !== null) return { tick: i + 1, winner: s.winner };
  }
  return { tick: -1, winner: s.winner };
}

{
  // (3a) An aimed continuous-fire sequence drives the opponent HP to 0 and sets
  // the winner. Bare-lot owner (== DUEL_BASE_HP) dies to a full-HP lander.
  const bare = ticksToKillOwner(DUEL_LANDER_HP, DUEL_BASE_HP, 600);
  assertTrue("aimed continuous fire kills a bare-lot owner", bare.tick > 0 && bare.winner === "lander", `tick=${bare.tick} winner=${bare.winner}`);

  // Sanity on cadence: rifle is 8 rps at 30 Hz -> a shot every ceil(30/8)=4 ticks.
  // DUEL_BASE_HP=100, 18 dmg/body shot -> ceil(100/18)=6 connecting shots, and
  // the kill tick must respect the cadence (>= (6-1)*4 + 1 = 21 ticks roughly).
  const gap = minTicksBetweenShots(WEAPONS.rifle);
  assertEq("rifle min ticks between shots", gap, 4);
  assertTrue("bare-lot kill respects fire cadence (not instant)", bare.tick >= gap, `tick=${bare.tick}, gap=${gap}`);

  // (3b) The CORE balance proof: a hotel-HP owner survives STRICTLY more ticks
  // than a bare-lot owner under identical fire. ownerSpawnHp(houses=5) is the
  // hotel HP; pass undefined building / a house-5 building.
  const bareLotHp = ownerSpawnHp(undefined, 39); // no building -> DUEL_BASE_HP
  // The object literal already matches ownerSpawnHp's Record<number,{houses,mortgaged}>
  // parameter structurally, so no import of BuildingState from ./index is needed
  // (which would violate the pure-modules-only import rule).
  const hotelHp = ownerSpawnHp({ 39: { houses: 5, mortgaged: false } }, 39);
  assertEq("bare-lot owner HP == DUEL_BASE_HP", bareLotHp, DUEL_BASE_HP);
  assertTrue("hotel owner HP is strictly greater than bare-lot HP", hotelHp > bareLotHp, `hotel=${hotelHp} bare=${bareLotHp}`);

  const bareLot = ticksToKillOwner(DUEL_LANDER_HP, bareLotHp, 1200);
  const hotel = ticksToKillOwner(DUEL_LANDER_HP, hotelHp, 1200);
  assertTrue("bare-lot owner dies under identical fire", bareLot.tick > 0, `tick=${bareLot.tick}`);
  assertTrue("hotel owner also dies under identical fire (sanity)", hotel.tick > 0, `tick=${hotel.tick}`);
  assertTrue(
    "hotel-HP owner survives STRICTLY more ticks than bare-lot owner",
    hotel.tick > bareLot.tick,
    `hotel survived ${hotel.tick} ticks vs bare ${bareLot.tick} ticks`,
  );

  // (3c) Determinism of the combat outcome itself: re-running the kill is
  // byte-identical (the duel resolution is replay-stable, not order-flaky).
  const k1 = ticksToKillOwner(50, 50, 600);
  const k2 = ticksToKillOwner(50, 50, 600);
  assertEq("kill tick is deterministic across replays", k1.tick, k2.tick);
  assertEq("winner is deterministic across replays", k1.winner, k2.winner);
}

// ─────────────────────────────────────────────────────────────────────────────
console.log("\n== Phase 54: (4) BOUNDS — fighters never escape the arena; zero move stays finite ==");
// ─────────────────────────────────────────────────────────────────────────────
{
  // (4a) Drive BOTH fighters hard toward a wall for many ticks (full move into a
  // corner) and assert neither ever leaves the half-extent (minus capsule radius
  // is the integrator's clamp; we assert the looser half-extent envelope, which
  // it must never breach, and report the tightest observed margin).
  const half = ARENA_DEFAULT.half;
  const slam = (mx: number, mz: number): DuelInput => ({
    moveX: mx, moveZ: mz, lookDX: 0.07, lookDY: 0, jump: true, fire: false, switchWeapon: null, seq: 0,
  });
  let s = createDuelState();
  let maxAbsX = 0;
  let maxAbsZ = 0;
  let escaped = false;
  for (let i = 0; i < 400; i++) {
    // Push lander toward +X/+Z corner, owner toward -X/-Z corner, full tilt.
    s = stepDuel(s, { lander: slam(1, 1), owner: slam(-1, -1) }, DUEL_DT);
    for (const role of ["lander", "owner"] as const) {
      const f = s.fighters[role];
      maxAbsX = Math.max(maxAbsX, Math.abs(f.pos.x));
      maxAbsZ = Math.max(maxAbsZ, Math.abs(f.pos.z));
      if (Math.abs(f.pos.x) > half || Math.abs(f.pos.z) > half) escaped = true;
    }
  }
  assertTrue(
    "fighters never escape the arena half-extent under a 400-tick wall-slam",
    !escaped,
    `maxAbsX=${maxAbsX.toFixed(4)} maxAbsZ=${maxAbsZ.toFixed(4)} half=${half}`,
  );

  // (4b) Also slam with a randomized but seeded high-energy stream and re-check
  // the envelope (catches escapes that only happen with mixed move/jump/look).
  const wild = makeInputs(SEED ^ 0x13371337, 500);
  let s2 = createDuelState();
  let escaped2 = false;
  for (let i = 0; i < 500; i++) {
    s2 = stepDuel(s2, { lander: wild.lander[i], owner: wild.owner[i] }, DUEL_DT);
    for (const role of ["lander", "owner"] as const) {
      const f = s2.fighters[role];
      if (Math.abs(f.pos.x) > half || Math.abs(f.pos.z) > half) escaped2 = true;
    }
  }
  assertTrue("fighters stay in-bounds under a 500-tick randomized stream", !escaped2);

  // (4c) A zero move vector must never produce NaN (the normalize-by-zero guard).
  let z = createDuelState();
  for (let i = 0; i < 60; i++) z = stepDuel(z, { lander: IDLE, owner: IDLE }, DUEL_DT);
  const hits: string[] = [];
  findNonFinite(z.fighters, "zero", hits);
  assertTrue("zero move vector never produces NaN (60 idle ticks)", hits.length === 0, hits.join(", "));

  // (4d) Idle fighters settle to rest (friction brings velocity to ~0) and stay
  // finite — confirms the zero-input path is stable, not merely non-NaN.
  const lf = z.fighters.lander;
  const restOk = Number.isFinite(lf.vx) && Number.isFinite(lf.vz) && Math.abs(lf.vx) < 1e-6 && Math.abs(lf.vz) < 1e-6;
  assertTrue("idle fighter velocity decays to rest and stays finite", restOk, `vx=${lf.vx} vz=${lf.vz}`);
}

console.log(`\nduel determinism (Phase 54): ${passes} pass, ${failures} fail`);
if (failures > 0) process.exit(1);
