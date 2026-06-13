// Phase 53: Rent Gulag concurrency load harness (the go/no-go gate).
//
// The stress-test flagged the single-Node-event-loop tick budget as the
// LOAD-BEARING risk of the whole feature, not a footnote: a 30 Hz setInterval
// duel sim must coexist with socket.io traffic AND the turn engine for every
// OTHER room without making either janky. This harness measures that on the
// real VPS BEFORE Phase 54 commits to the model. It sets DUEL_MAX_CONCURRENT.
//
//   build:  npx tsc
//   run:    node dist/duel-loadtest.js           (default sweep)
//           node dist/duel-loadtest.js 16 8 6     (maxN, subsPerDuel, seconds)
//
// What it measures per concurrency level N:
//   - tick jitter: |actual interval − nominal 33.3ms| per duel tick, p50/p95/
//     p99/max. This is the direct "is the sim smooth" signal.
//   - event-loop delay: perf_hooks.monitorEventLoopDelay() histogram (the
//     true lag the whole process — including other rooms — would feel).
//   - board-heartbeat jitter: a separate 4 Hz probe standing in for the
//     turn:timer broadcasts of OTHER rooms — its lag answers "do other games
//     stay responsive while duels run?"
//
// What it deliberately does NOT measure (honest caveats, printed at the end):
//   real socket.io network write/RTT, real client counts, OS scheduler noise
//   under production load. It approximates serialization (JSON.stringify once
//   per tick like socket.io's encode) + a per-subscriber buffer touch.

import { performance, monitorEventLoopDelay } from "node:perf_hooks";
import { cpus } from "node:os";
import { DUEL_TICK_HZ } from "./duel";

const TICK_MS = 1000 / DUEL_TICK_HZ;

// ── Representative per-duel synthetic runtime ──────────────────────────────
// Mirrors the SHAPE of the future DuelRuntime tick: integrate two capsule
// fighters, run a hitscan ray test, build + serialize a state snapshot.

interface Fighter {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  rx: number; ry: number;
  hp: number;
}
interface SynthDuel {
  fighters: [Fighter, Fighter];
  subs: number;
  tick: number;
  lastAt: number;
  timer: NodeJS.Timeout | null;
  jitter: number[];
}

const ARENA = 12; // half-extent
let _sink = 0;    // defeat dead-code elimination

function newFighter(sign: number): Fighter {
  return {
    x: sign * 5, y: 0, z: 0,
    vx: -sign * (2 + Math.random() * 3), vy: 0, vz: (Math.random() * 2 - 1) * 3,
    rx: 0, ry: sign > 0 ? Math.PI : 0, hp: 100,
  };
}

function tickDuel(d: SynthDuel): void {
  const now = performance.now();
  if (d.lastAt > 0) d.jitter.push(Math.abs(now - d.lastAt - TICK_MS));
  d.lastAt = now;
  const dt = TICK_MS / 1000;

  // Integrate + wall-bounce the two fighters (kinematic capsule-ish).
  for (const f of d.fighters) {
    f.x += f.vx * dt; f.z += f.vz * dt;
    if (f.x > ARENA || f.x < -ARENA) { f.vx = -f.vx; f.x = Math.max(-ARENA, Math.min(ARENA, f.x)); }
    if (f.z > ARENA || f.z < -ARENA) { f.vz = -f.vz; f.z = Math.max(-ARENA, Math.min(ARENA, f.z)); }
    // wander the aim a touch
    f.ry += (Math.random() * 2 - 1) * 0.05;
  }
  // Hitscan: ray from A along its aim vs a sphere around B (and vice versa).
  const [a, b] = d.fighters;
  for (const [s, t] of [[a, b], [b, a]] as const) {
    const dx = t.x - s.x, dz = t.z - s.z;
    const ax = Math.sin(s.ry), az = Math.cos(s.ry);
    const proj = dx * ax + dz * az;            // distance along aim
    const cx = s.x + ax * proj, cz = s.z + az * proj;
    const miss = Math.hypot(t.x - cx, t.z - cz);
    if (proj > 0 && miss < 0.6) { t.hp -= 0.5; _sink += 1; } // "hit"
  }

  // Build the authoritative snapshot (what duel:state would carry).
  const snap = {
    t: d.tick,
    e: d.fighters.map((f) => ({
      x: Math.round(f.x * 100) / 100, z: Math.round(f.z * 100) / 100,
      ry: Math.round(f.ry * 1000) / 1000, hp: Math.round(f.hp),
    })),
  };
  // socket.io encodes the broadcast packet once...
  const json = JSON.stringify(snap);
  _sink += json.length;
  // ...then writes to each subscriber socket — approximate the per-sock cost.
  for (let s = 0; s < d.subs; s++) _sink += Buffer.byteLength(json);

  d.tick++;
}

function pct(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[i];
}
const f2 = (n: number) => n.toFixed(2);

async function runLevel(N: number, subs: number, seconds: number): Promise<void> {
  const duels: SynthDuel[] = [];
  for (let i = 0; i < N; i++) {
    duels.push({ fighters: [newFighter(+1), newFighter(-1)], subs, tick: 0, lastAt: 0, timer: null, jitter: [] });
  }

  const loopDelay = monitorEventLoopDelay({ resolution: 1 });

  // Board heartbeat probe: 4 Hz, stands in for OTHER rooms' turn:timer.
  const hbJitter: number[] = [];
  let hbLast = 0;
  const HB_MS = 250;
  const hb = setInterval(() => {
    const now = performance.now();
    if (hbLast > 0) hbJitter.push(Math.abs(now - hbLast - HB_MS));
    hbLast = now;
  }, HB_MS);

  loopDelay.enable();
  for (const d of duels) d.timer = setInterval(() => tickDuel(d), TICK_MS);

  await new Promise((r) => setTimeout(r, seconds * 1000));

  for (const d of duels) if (d.timer) clearInterval(d.timer);
  clearInterval(hb);
  loopDelay.disable();

  const allJit = duels.flatMap((d) => d.jitter).sort((a, b) => a - b);
  const hbSorted = [...hbJitter].sort((a, b) => a - b);
  const ticksPerDuel = duels.map((d) => d.tick);
  const expectedTicks = Math.round((seconds * 1000) / TICK_MS);
  const minTicks = Math.min(...ticksPerDuel);

  // ms conversions for the loop-delay histogram (nanoseconds → ms).
  const ed = (v: number) => v / 1e6;

  console.log(
    `N=${String(N).padStart(2)} duels (${subs} subs ea) | ` +
    `tickJitter p50=${f2(pct(allJit, 50))} p95=${f2(pct(allJit, 95))} p99=${f2(pct(allJit, 99))} max=${f2(allJit[allJit.length - 1] ?? 0)}ms | ` +
    `loopDelay p99=${f2(ed(loopDelay.percentile(99)))} max=${f2(ed(loopDelay.max))}ms | ` +
    `hbJitter p99=${f2(pct(hbSorted, 99))}ms | ` +
    `ticks ${minTicks}/${expectedTicks}` +
    (minTicks < expectedTicks * 0.97 ? "  ⚠ STARVED" : "")
  );
}

async function main(): Promise<void> {
  const maxN = Number(process.argv[2] ?? 16);
  const subs = Number(process.argv[3] ?? 6);
  const seconds = Number(process.argv[4] ?? 6);

  console.log(`Rent Gulag load harness — ${DUEL_TICK_HZ}Hz (${f2(TICK_MS)}ms/tick), ${subs} subs/duel, ${seconds}s/level`);
  console.log(`node ${process.version} on ${process.platform}/${process.arch}, ${cpus().length} cpus\n`);

  const levels = [1, 2, 4, 8, 12, 16].filter((n) => n <= maxN);
  for (const N of levels) {
    await runLevel(N, subs, seconds);
    await new Promise((r) => setTimeout(r, 500)); // settle between levels
  }

  console.log(`\nGuidance: pick DUEL_MAX_CONCURRENT as the highest N where tickJitter p99`);
  console.log(`stays well under the ${f2(TICK_MS)}ms budget (target < ${f2(TICK_MS * 0.25)}ms) AND hbJitter p99`);
  console.log(`stays low (other rooms responsive) AND no ⚠ STARVED. _sink=${_sink}`);
  console.log(`Caveats: approximates socket.io encode + per-sub write; does NOT model real`);
  console.log(`network RTT, real client counts, or production GC pressure. Treat as a ceiling.`);
}

main();
