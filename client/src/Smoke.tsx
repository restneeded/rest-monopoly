// Phase 20: smoke / steam particle systems.
//
//   <HouseSmoke building={…} /> emits one rising puff per house every 1-2s.
//   <SkyscraperSteam /> emits a continuous, larger plume from the spire
//   tip of the centerpiece skyscraper.
//
// Both use a fixed-size pool of meshes so we never allocate during the
// render loop.

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { tileTransform, TILE_THICKNESS } from "./board";
import { isVisible } from "./perf";
import type { BuildingState } from "./types";

// ---------------------------------------------------------------------------
// Single shared puff mesh — used by every smoke emitter.
// ---------------------------------------------------------------------------

interface Puff {
  alive: boolean;
  age: number;     // 0..life
  life: number;    // total seconds before this puff dies
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  scale: number;
}

function newPuff(): Puff {
  return {
    alive: false, age: 0, life: 1,
    pos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    scale: 1,
  };
}

interface PoolProps {
  /** Source positions for this emitter (world coords of chimney tops). */
  sources: { x: number; y: number; z: number; emitInterval?: number }[];
  /** Visual params. */
  color?: string;
  baseScale?: number;
  riseSpeedMin?: number;
  riseSpeedMax?: number;
  /** Default 2.5s puff lifetime. */
  lifeSec?: number;
  /** Default 1-2s between puffs per source. */
  emitMin?: number;
  emitMax?: number;
  /** Lateral wind jitter on rise. */
  windJitter?: number;
  /** Pool size per source. */
  poolPerSource?: number;
}

function SmokePool({
  sources,
  color = "#dcdcdc",
  baseScale = 0.06,
  riseSpeedMin = 0.05,
  riseSpeedMax = 0.10,
  lifeSec = 2.5,
  emitMin = 1.0,
  emitMax = 2.0,
  windJitter = 0.01,
  poolPerSource = 4,
}: PoolProps) {
  const total = sources.length * poolPerSource;
  // Phase 25 fix: useRef(useMemo(...)) is a known-bad pattern — useRef only
  // captures its initial value at mount. When `sources` grew (e.g., a new
  // chimney was added by a hotel coming online), the memo recomputed but the
  // ref kept the OLD smaller array, so the emit loop indexed past the end of
  // puffs / nextEmitAt and threw "reading 'alive' of undefined". Replace with
  // useMemo + a sync resize step at the top of useFrame so the buffers always
  // match `total`/`sources.length`.
  const puffs = useMemo(() => Array.from({ length: total }, newPuff), [total]);
  const nextEmitAt = useMemo(
    () => sources.map((_, i) => 0.3 + (i * 0.4)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sources.length],
  );
  const meshRefs = useRef<(THREE.Mesh | null)[]>([]);
  const matRef = useRef<THREE.MeshStandardMaterial>(null!);

  useFrame((_, delta) => {
    // Phase 27: skip particle evolution when the tab is backgrounded.
    if (!isVisible()) return;
    // Tick existing puffs
    for (let i = 0; i < puffs.length; i++) {
      const p = puffs[i];
      const m = meshRefs.current[i];
      if (!p) continue;
      if (!p.alive) {
        if (m) m.visible = false;
        continue;
      }
      p.age += delta;
      if (p.age >= p.life) {
        p.alive = false;
        if (m) m.visible = false;
        continue;
      }
      // Rise + jitter
      p.pos.x += p.vel.x * delta;
      p.pos.y += p.vel.y * delta;
      p.pos.z += p.vel.z * delta;
      // Add small wind jitter horizontally
      p.vel.x += (Math.random() - 0.5) * windJitter * delta * 6;
      p.vel.z += (Math.random() - 0.5) * windJitter * delta * 6;
      // Grow scale slightly as it rises
      const k = p.age / p.life;
      const s = p.scale * (1 + k * 1.2);
      if (m) {
        m.visible = true;
        m.position.copy(p.pos);
        m.scale.setScalar(s);
        // Per-mesh opacity is on the shared material, so we can't fade
        // individual puffs with a single shared material — instead we rely
        // on baseScale fade by shrinking when age> life*0.7.
      }
    }
    // Emit new puffs
    for (let si = 0; si < sources.length; si++) {
      if (nextEmitAt[si] === undefined) continue;
      nextEmitAt[si] -= delta;
      if (nextEmitAt[si] > 0) continue;
      // Find a free puff slot in this source's pool
      const start = si * poolPerSource;
      let allocated = -1;
      for (let k = 0; k < poolPerSource; k++) {
        const p = puffs[start + k];
        if (!p) break;
        if (!p.alive) { allocated = start + k; break; }
      }
      if (allocated >= 0) {
        const p = puffs[allocated];
        const src = sources[si];
        p.alive = true;
        p.age = 0;
        p.life = lifeSec * (0.85 + Math.random() * 0.3);
        p.pos.set(src.x, src.y, src.z);
        const vy = riseSpeedMin + Math.random() * (riseSpeedMax - riseSpeedMin);
        p.vel.set(
          (Math.random() - 0.5) * 0.02,
          vy,
          (Math.random() - 0.5) * 0.02
        );
        p.scale = baseScale * (0.8 + Math.random() * 0.4);
      }
      // Schedule next emission
      const interval = sources[si].emitInterval ?? (emitMin + Math.random() * (emitMax - emitMin));
      nextEmitAt[si] = interval;
    }
  });

  // Initialize meshRefs array length
  if (meshRefs.current.length !== total) {
    meshRefs.current = new Array(total).fill(null);
  }

  return (
    <group>
      {Array.from({ length: total }).map((_, i) => (
        <mesh
          key={i}
          ref={(m) => { meshRefs.current[i] = m; }}
          visible={false}
        >
          <sphereGeometry args={[1, 8, 6]} />
          <meshStandardMaterial
            ref={i === 0 ? matRef : undefined}
            color={color}
            transparent
            opacity={0.42}
            depthWrite={false}
            roughness={0.9}
            metalness={0.0}
          />
        </mesh>
      ))}
    </group>
  );
}

// ---------------------------------------------------------------------------
// House chimney smoke.
//
// Inputs: the same `building` map Board uses. For each tile with houses>0,
// we emit puffs above it. The position calculation matches Board.tsx's
// Houses layout (single-house special-case, multi-house spread).
// ---------------------------------------------------------------------------

const HOUSE_H = 0.18;
const HOTEL_H = 0.30;

function innerOffset(side: string, width: number, depth: number): { x: number; z: number } {
  switch (side) {
    case "bottom": return { x: 0, z: -depth * 0.5 };
    case "top": return { x: 0, z: depth * 0.5 };
    case "left": return { x: width * 0.5, z: 0 };
    case "right": return { x: -width * 0.5, z: 0 };
    default: return { x: 0, z: 0 };
  }
}

// Phase 25: keep these in sync with Board.tsx HouseChimney / HotelChimney
// constants. These offsets place the smoke source on top of the brick stack
// instead of dead-center over the building.
const HOUSE_W = 0.15;
const HOUSE_D = 0.15;
const HOUSE_CHIMNEY_DX = HOUSE_W * 0.30;
const HOUSE_CHIMNEY_DZ = HOUSE_D * 0.22;
const HOUSE_CHIMNEY_TOP = 0.06; // cylinder height — smoke spawns just above
const HOTEL_W = 0.30;
const HOTEL_D = 0.25;
const HOTEL_CHIMNEY_DX = HOTEL_W * 0.22;
const HOTEL_CHIMNEY_DZ = HOTEL_D * 0.20;
const HOTEL_CHIMNEY_TOP = 0.09;

function chimneySources(building: Record<number, BuildingState>): { x: number; y: number; z: number }[] {
  const out: { x: number; y: number; z: number }[] = [];
  for (const key of Object.keys(building)) {
    const idx = Number(key);
    const b = building[idx];
    if (!b) continue;
    if (b.houses <= 0) continue;
    const tile = tileTransform(idx);
    const inner = innerOffset(tile.side, tile.width, tile.depth);
    const cx = tile.x + inner.x * 0.45;
    const cz = tile.z + inner.z * 0.45;
    const horizontal = tile.side === "bottom" || tile.side === "top";

    if (b.houses === 5) {
      // Hotel — two chimneys; emit from both for a richer plume.
      const hy = TILE_THICKNESS + HOTEL_H + HOTEL_CHIMNEY_TOP + 0.02;
      out.push({ x: cx + HOTEL_CHIMNEY_DX, y: hy, z: cz + HOTEL_CHIMNEY_DZ });
      out.push({ x: cx - HOTEL_CHIMNEY_DX, y: hy, z: cz + HOTEL_CHIMNEY_DZ });
    } else {
      const span = horizontal ? tile.width * 0.7 : tile.depth * 0.7;
      const step = b.houses > 1 ? span / (b.houses - 1) : 0;
      const half = span / 2;
      for (let i = 0; i < b.houses; i++) {
        const o = b.houses === 1 ? 0 : -half + i * step;
        const px = horizontal ? cx + o : cx;
        const pz = horizontal ? cz : cz + o;
        out.push({
          x: px + HOUSE_CHIMNEY_DX,
          y: TILE_THICKNESS + HOUSE_H + HOUSE_CHIMNEY_TOP + 0.01,
          z: pz + HOUSE_CHIMNEY_DZ,
        });
      }
    }
  }
  return out;
}

export function HouseSmoke({ building }: { building?: Record<number, BuildingState> }) {
  const sources = useMemo(() => chimneySources(building ?? {}), [building]);
  if (sources.length === 0) return null;
  return (
    <SmokePool
      sources={sources}
      poolPerSource={3}
      lifeSec={2.5}
      emitMin={1.0}
      emitMax={2.0}
      baseScale={0.05}
      color="#d8d8d8"
    />
  );
}

// ---------------------------------------------------------------------------
// Centerpiece skyscraper steam — larger, more persistent plume.
// Spire tip is at world position (1.85, 4.4, -1.85) per CityCenter geometry.
// ---------------------------------------------------------------------------

export function SkyscraperSteam() {
  return (
    <SmokePool
      sources={[{ x: 1.85, y: 4.50, z: -1.85, emitInterval: 0.5 }]}
      poolPerSource={8}
      lifeSec={3.4}
      emitMin={0.45}
      emitMax={0.65}
      baseScale={0.085}
      riseSpeedMin={0.07}
      riseSpeedMax={0.12}
      windJitter={0.025}
      color="#e8e8ec"
    />
  );
}
