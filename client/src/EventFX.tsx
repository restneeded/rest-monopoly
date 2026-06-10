// Phase 45: gameplay-event particle systems, driven by diffing the GameState
// prop rather than explicit event plumbing:
//
//   1. MONEY RAIN — a new key in propertyOwnership on a tile priced >= $200
//      spawns ~36 fluttering green "bills" over that tile for ~1.5s. One
//      InstancedMesh, per-bill params pre-rolled at mount, matrices written
//      with hoisted temps (zero allocations in useFrame).
//   2. ACQUISITION SPARKLE — every purchase gets a 700ms gold <Sparkles>
//      burst at the tile (transient mount keyed by seq + timeout cleanup,
//      same pattern as the DiceArena settle sparkle / TokenLandingFX dust).
//   3. CONFETTI — while phase === "finished", ~140 colored quads (player
//      colors + gold) fall from y≈9 over the whole board, wrapping back to
//      the top below y=0 so the celebration runs for as long as the win
//      screen does. Colors via instanceColor, set once on mount.
//
// Ownership diffing seeds on first render WITHOUT firing — a late-joining or
// reconnecting client must not replay every historical purchase as FX.
//
// Performance: both instanced systems early-return (mesh invisible) when
// inactive; instanceMatrix uses DynamicDrawUsage and is flagged dirty only on
// frames that actually wrote it. Night dimming reads dayNightShared.nightFactor
// inside useFrame behind a makeThrottle(400) — unlit basic materials would
// otherwise glow implausibly at midnight.

import { Sparkles } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { BOARD_SIZE, TILE_THICKNESS, TILES, tileTransform } from "./board";
import { dayNightShared } from "./DayNightCycle";
import { IS_MOBILE, isVisible, makeThrottle } from "./perf";
import type { GamePlayer, GameState } from "./types";

// Hoisted per-frame temps — shared by both instanced systems (useFrame
// callbacks run synchronously, never concurrently).
const _m4 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

// ---------------------------------------------------------------------------
// Money rain — big-ticket purchases (price >= $200).
// ---------------------------------------------------------------------------

const MONEY_RAIN_MIN_PRICE = 200;
const BILL_COUNT = 36;
const RAIN_MS = 1500;
// Spawn band: bills start TILE_THICKNESS + RAIN_TOP (+ stagger) above the tile
// and fall fast enough that the early ones land before the fade kicks in.
const RAIN_TOP = 2.0;

const BILL_DAY = new THREE.Color("#7ddc8e");
const BILL_NIGHT = new THREE.Color("#4f9a63");

interface PurchaseFXTrigger {
  seq: number;
  x: number;
  z: number;
}

function MoneyRain({ trigger }: { trigger: PurchaseFXTrigger | null }) {
  const meshRef = useRef<THREE.InstancedMesh>(null!);
  const runRef = useRef<{ startedAt: number; x: number; z: number } | null>(null);
  const nightThrottle = useMemo(() => makeThrottle(400), []);

  // Per-bill params, rolled once at mount — never randomize in useFrame.
  const bills = useMemo(() => {
    const offX = new Float32Array(BILL_COUNT);
    const offZ = new Float32Array(BILL_COUNT);
    const offY = new Float32Array(BILL_COUNT);
    const speed = new Float32Array(BILL_COUNT);
    const phase = new Float32Array(BILL_COUNT);
    const flutter = new Float32Array(BILL_COUNT);
    for (let i = 0; i < BILL_COUNT; i++) {
      offX[i] = (Math.random() * 2 - 1) * 0.55;
      offZ[i] = (Math.random() * 2 - 1) * 0.55;
      offY[i] = Math.random() * 1.0; // stagger so they don't land as a sheet
      speed[i] = 1.7 + Math.random() * 0.8;
      phase[i] = Math.random() * Math.PI * 2;
      flutter[i] = 4.5 + Math.random() * 3.5;
    }
    return { offX, offZ, offY, speed, phase, flutter };
  }, []);

  useEffect(() => {
    meshRef.current.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }, []);

  useEffect(() => {
    if (!trigger) return;
    runRef.current = { startedAt: performance.now(), x: trigger.x, z: trigger.z };
    meshRef.current.visible = true;
  }, [trigger]);

  useFrame(() => {
    const run = runRef.current;
    const mesh = meshRef.current;
    if (!run || !mesh) return;
    if (!isVisible()) return;
    const now = performance.now();
    const t = (now - run.startedAt) / RAIN_MS;
    if (t >= 1) {
      runRef.current = null;
      mesh.visible = false;
      return;
    }
    if (nightThrottle()) {
      // Dim toward the night green so unlit bills don't pop at midnight.
      (mesh.material as THREE.MeshBasicMaterial).color
        .copy(BILL_DAY)
        .lerp(BILL_NIGHT, dayNightShared.nightFactor);
    }
    const age = (now - run.startedAt) / 1000;
    // Shrink-to-fade over the last ~28% of the lifetime (scale 0 = invisible,
    // avoids touching per-instance opacity which instancing can't do cheaply).
    const fade = t > 0.72 ? Math.max(0.0001, 1 - (t - 0.72) / 0.28) : 1;
    for (let i = 0; i < BILL_COUNT; i++) {
      const y = TILE_THICKNESS + RAIN_TOP + bills.offY[i] - bills.speed[i] * age;
      const sway = Math.sin(age * bills.flutter[i] + bills.phase[i]);
      _p.set(
        run.x + bills.offX[i] + sway * 0.1,
        Math.max(TILE_THICKNESS + 0.02, y), // settle on the board, then fade
        run.z + bills.offZ[i],
      );
      _e.set(
        sway * 0.9,
        bills.phase[i] + age * 1.5,
        Math.cos(age * bills.flutter[i] * 0.8 + bills.phase[i]) * 0.7,
      );
      _q.setFromEuler(_e);
      _s.setScalar(fade);
      _m4.compose(_p, _q, _s);
      mesh.setMatrixAt(i, _m4);
    }
    mesh.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh
      ref={meshRef}
      args={[undefined, undefined, BILL_COUNT]}
      visible={false}
      frustumCulled={false}
      renderOrder={2}
    >
      <planeGeometry args={[0.14, 0.07]} />
      {/* Default toneMapping (toneMapped) on purpose — must NOT cross the
          bloom threshold; the bills read as paper, not neon. */}
      <meshBasicMaterial
        color="#7ddc8e"
        transparent
        opacity={0.95}
        depthWrite={false}
        side={THREE.DoubleSide}
      />
    </instancedMesh>
  );
}

// ---------------------------------------------------------------------------
// Confetti — continuous while phase === "finished".
// ---------------------------------------------------------------------------

// Phase 46: halved on mobile — runs concurrently with Fireworks + win orbit.
const CONFETTI_COUNT = IS_MOBILE ? 70 : 140;
const CONFETTI_TOP = 9; // fall band height; wraps below y=0 back to the top
const CONFETTI_GOLD = ["#ffd700", "#f6c544", "#fff1a8"];

function ConfettiRain({ players }: { players: GamePlayer[] }) {
  const meshRef = useRef<THREE.InstancedMesh>(null!);
  const startRef = useRef(0);
  const nightThrottle = useMemo(() => makeThrottle(400), []);

  const data = useMemo(() => {
    const half = BOARD_SIZE / 2 + 1; // whole board + a little spill past the rim
    const x = new Float32Array(CONFETTI_COUNT);
    const z = new Float32Array(CONFETTI_COUNT);
    const y0 = new Float32Array(CONFETTI_COUNT);
    const speed = new Float32Array(CONFETTI_COUNT);
    const phase = new Float32Array(CONFETTI_COUNT);
    const flutter = new Float32Array(CONFETTI_COUNT);
    const spinX = new Float32Array(CONFETTI_COUNT);
    const spinY = new Float32Array(CONFETTI_COUNT);
    const scale = new Float32Array(CONFETTI_COUNT);
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      x[i] = (Math.random() * 2 - 1) * half;
      z[i] = (Math.random() * 2 - 1) * half;
      y0[i] = Math.random() * CONFETTI_TOP;
      speed[i] = 1.2 + Math.random() * 1.4;
      phase[i] = Math.random() * Math.PI * 2;
      flutter[i] = 1.5 + Math.random() * 2.5;
      spinX[i] = 2 + Math.random() * 4;
      spinY[i] = 1 + Math.random() * 3;
      scale[i] = 0.7 + Math.random() * 0.6;
    }
    return { x, z, y0, speed, phase, flutter, spinX, spinY, scale };
  }, []);

  // Palette key — players array identity churns every state broadcast, but
  // the color list itself is fixed for the whole celebration.
  const colorKey = players.map((p) => p.color).join("|");
  const palette = useMemo(
    () => [...colorKey.split("|").filter(Boolean), ...CONFETTI_GOLD],
    [colorKey],
  );

  useEffect(() => {
    startRef.current = performance.now();
    const mesh = meshRef.current;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Colors are static for the mesh's lifetime: setColorAt once here.
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      _c.set(palette[i % palette.length]);
      mesh.setColorAt(i, _c);
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [palette]);

  useFrame(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    if (!isVisible()) return;
    const age = (performance.now() - startRef.current) / 1000;
    if (nightThrottle()) {
      // material.color multiplies instanceColor — one scalar dims the lot.
      (mesh.material as THREE.MeshBasicMaterial).color.setScalar(
        1 - dayNightShared.nightFactor * 0.35,
      );
    }
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      const fall = data.y0[i] - data.speed[i] * age;
      // Wrap below y=0 back to the top — continuous rain, no respawn logic.
      const y = ((fall % CONFETTI_TOP) + CONFETTI_TOP) % CONFETTI_TOP;
      const sway = Math.sin(age * data.flutter[i] + data.phase[i]);
      _p.set(data.x[i] + sway * 0.35, y, data.z[i]);
      _e.set(age * data.spinX[i] + data.phase[i], age * data.spinY[i], sway * 0.8);
      _q.setFromEuler(_e);
      _s.setScalar(data.scale[i]);
      _m4.compose(_p, _q, _s);
      mesh.setMatrixAt(i, _m4);
    }
    mesh.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh
      ref={meshRef}
      args={[undefined, undefined, CONFETTI_COUNT]}
      frustumCulled={false}
    >
      <planeGeometry args={[0.11, 0.11]} />
      <meshBasicMaterial color="#ffffff" side={THREE.DoubleSide} />
    </instancedMesh>
  );
}

// ---------------------------------------------------------------------------
// EventFX — diffs gameState and routes triggers to the systems above.
// ---------------------------------------------------------------------------

const SPARKLE_MS = 700;

export function EventFX({ gameState }: { gameState: GameState }) {
  const prevOwnershipRef = useRef<Record<number, string> | null>(null);
  const seqRef = useRef(0);
  const [sparkle, setSparkle] = useState<PurchaseFXTrigger | null>(null);
  const [rain, setRain] = useState<PurchaseFXTrigger | null>(null);

  // Review fix: guard like CameraDirector does — propertyOwnership may be
  // absent on early/partial states, and `key in undefined` throws.
  const ownership = gameState.propertyOwnership ?? null;
  useEffect(() => {
    const prev = prevOwnershipRef.current;
    prevOwnershipRef.current = ownership;
    // First snapshot (mount / late join / reconnect): seed silently.
    if (prev == null || ownership == null || prev === ownership) return;
    for (const key in ownership) {
      if (key in prev) continue; // trades mutate values, purchases ADD keys
      const tileIdx = Number(key);
      const tt = tileTransform(tileIdx);
      const seq = ++seqRef.current;
      setSparkle({ seq, x: tt.x, z: tt.z });
      if ((TILES[tileIdx]?.price ?? 0) >= MONEY_RAIN_MIN_PRICE) {
        setRain({ seq, x: tt.x, z: tt.z });
      }
    }
  }, [ownership]);

  // Transient sparkle teardown — same timeout-cleanup pattern as the
  // TokenLandingFX dust trigger in Tokens.tsx.
  useEffect(() => {
    if (!sparkle) return;
    const t = window.setTimeout(() => setSparkle(null), SPARKLE_MS);
    return () => window.clearTimeout(t);
  }, [sparkle]);

  return (
    <group>
      <MoneyRain trigger={rain} />
      {sparkle && (
        <group
          key={sparkle.seq}
          position={[sparkle.x, TILE_THICKNESS + 0.4, sparkle.z]}
        >
          <Sparkles
            count={24}
            scale={[1.2, 0.8, 1.2]}
            size={4.5}
            speed={0.7}
            color="#ffd700"
            opacity={0.95}
          />
        </group>
      )}
      {gameState.phase === "finished" && (
        <ConfettiRain players={gameState.players} />
      )}
    </group>
  );
}
