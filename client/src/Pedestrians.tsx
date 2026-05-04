// Phase 20: pedestrian dots on yellow group (26, 27, 29) and Park Place /
// Boardwalk (37, 39).
//
// Each tile gets 1-2 small dark spheres that wander within the tile's
// face. Random direction changes every 2-3s. Sine-wave Y bob ≈ 0.02
// amplitude for a "walking" feel.

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { tileTransform, TILE_THICKNESS } from "./board";
import { makeThrottle } from "./perf";

// Phase 27: shared geo+material for all peds. Was creating one of each per
// pedestrian (~10 of them) — now a single VBO upload services them all.
const _pedGeo = new THREE.SphereGeometry(0.04, 10, 8);
const _pedMat = new THREE.MeshStandardMaterial({ color: "#1a1a1a", roughness: 0.7, metalness: 0.05 });

const PED_TILES = [26, 27, 29, 37, 39] as const;
const RADIUS = 0.04;
const SPEED = 0.10; // units / sec
const BOB_AMPL = 0.02;
const TURN_INTERVAL_MIN = 2.0;
const TURN_INTERVAL_MAX = 3.0;

interface PedState {
  // Local offsets relative to tile center (not world coords).
  x: number;
  z: number;
  vx: number;
  vz: number;
  /** Time at which we should pick a new direction. */
  nextTurnAt: number;
  /** Independent phase for the sine bob. */
  bobPhase: number;
}

function randTurn(): number {
  return TURN_INTERVAL_MIN + Math.random() * (TURN_INTERVAL_MAX - TURN_INTERVAL_MIN);
}

function makeState(seed: number): PedState {
  const a = Math.random() * Math.PI * 2;
  return {
    x: (Math.random() - 0.5) * 0.4,
    z: (Math.random() - 0.5) * 0.4,
    vx: Math.cos(a) * SPEED,
    vz: Math.sin(a) * SPEED,
    nextTurnAt: randTurn(),
    bobPhase: seed * 1.7,
  };
}

interface SinglePedProps {
  tileIdx: number;
  seed: number;
}

function SinglePed({ tileIdx, seed }: SinglePedProps) {
  const meshRef = useRef<THREE.Mesh>(null!);
  const tile = useMemo(() => tileTransform(tileIdx), [tileIdx]);
  const state = useRef<PedState>(makeState(seed));

  // Tile half-extents in world space, with margin for the sphere radius.
  const halfX = (tile.width / 2) - RADIUS - 0.02;
  const halfZ = (tile.depth / 2) - RADIUS - 0.02;

  // Phase 27: 30Hz is more than enough for a ~10cm/s wander.
  const _throttle = makeThrottle(33);
  useFrame((_, delta) => {
    if (!_throttle()) return;
    const s = state.current;
    s.nextTurnAt -= delta;
    if (s.nextTurnAt <= 0) {
      const a = Math.random() * Math.PI * 2;
      s.vx = Math.cos(a) * SPEED;
      s.vz = Math.sin(a) * SPEED;
      s.nextTurnAt = randTurn();
    }
    s.x += s.vx * delta;
    s.z += s.vz * delta;
    // Bounce off tile edges
    if (s.x > halfX) { s.x = halfX; s.vx = -Math.abs(s.vx); }
    if (s.x < -halfX) { s.x = -halfX; s.vx = Math.abs(s.vx); }
    if (s.z > halfZ) { s.z = halfZ; s.vz = -Math.abs(s.vz); }
    if (s.z < -halfZ) { s.z = -halfZ; s.vz = Math.abs(s.vz); }
    // Bob
    const t = performance.now() * 0.001;
    const y = TILE_THICKNESS + RADIUS + 0.005 + BOB_AMPL * Math.sin(t * 6 + s.bobPhase);
    meshRef.current.position.set(tile.x + s.x, y, tile.z + s.z);
  });

  return <mesh ref={meshRef} castShadow geometry={_pedGeo} material={_pedMat} />;
}

export function Pedestrians() {
  // 1-2 per tile (deterministic per render).
  const peds: { tile: number; seed: number }[] = [];
  let seed = 0;
  for (const t of PED_TILES) {
    peds.push({ tile: t, seed: seed++ });
    // Add a second pedestrian on most tiles
    if (Math.random() < 0.7) peds.push({ tile: t, seed: seed++ });
  }
  return (
    <group>
      {peds.map((p, i) => (
        <SinglePed key={`${p.tile}-${i}`} tileIdx={p.tile} seed={p.seed} />
      ))}
    </group>
  );
}
