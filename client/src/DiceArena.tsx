// Phase 36: server-authoritative DETERMINISTIC dice.
//
// ─── Why no physics anymore ───────────────────────────────────────────────
// Pre-phase-36 dice were a Rapier RigidBody with per-client random initial
// conditions, then a 500ms snap+slerp at the end to put the server-rolled
// face up. Two problems:
//   - Every client saw a different trajectory (random spawn jitter/impulse).
//   - The face that "landed" was a snap, not the result of physics.
//
// Phase 36 reverses both: the server now broadcasts a uint32 `rollSeed`
// alongside the rolled (d1, d2). The client runs a purely deterministic
// kinematic animation seeded by that uint32 — every viewer in the room
// sees the exact same trajectory frame-for-frame, and the final
// orientation is *constructed* to place the rolled face up. No snap.
//
// We don't lean on Rapier for this because @dimforge/rapier3d-compat
// doesn't ship with the `enhanced-determinism` Cargo feature; cross-client
// wasm-fp determinism is not guaranteed. Pure JS arithmetic seeded by a
// uint32 is. Doc'd trade-off (vs real seeded physics): bounces are
// scripted parabolas, not emergent — visually we still get 4-5 bounces
// over 2.9s, with seeded impact points + decaying amplitude, so it still
// feels weighty. If Rapier ever ships an opt-in deterministic build that
// proves stable across browsers, we can revisit.
//
// ─── Determinism contract ────────────────────────────────────────────────
//   posAt(plan, t)  — one die's centre at time t.
//   quatAt(plan, t) — one die's orientation at time t.
//   quatAt(plan, LANDING_MS) places FACE_DIR_FOR_VALUE[value] on world up.
//   By construction. No correction step.
//
// Two dice per roll: one uses (seed*2) as PRNG seed, the other (seed*2+1).
// Server emits one uint32; we split client-side.
//
// Phase 30 ROLL PAD bounds (from anim.ts) still apply: rest position is
// clamped inside the pad, and the deterministic XZ drift from spawn is
// designed to stay inside it without runtime walls.

import { useFrame } from "@react-three/fiber";
import { Sparkles } from "@react-three/drei";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { GameState } from "./types";
import { clamp01 } from "./anim";
import { triggerShake } from "./shake";

import {
  DICE_ROLL_MS as ROLL_MS,
  DICE_SNAP_MS as SNAP_MS,
  DICE_HOLD_MS as HOLD_MS,
  DICE_PHASE_MS,
  PAD_CENTER_X,
  PAD_CENTER_Z,
  PAD_HALF_X,
  PAD_HALF_Z,
} from "./anim";
export { DICE_PHASE_MS };

const DICE_SIZE = 0.46;
const SPAWN_Y = 5.6;
const REST_Y = DICE_SIZE / 2 + 0.02; // tiny lift above the felt
// Animation runs t=0 → LANDING_MS, ending at the target orientation. We
// reuse ROLL_MS + SNAP_MS so all timing-dependent callers (App.tsx delays,
// Tokens.tsx, CameraDirector, DiceRollBanner) keep working unchanged.
const LANDING_MS = ROLL_MS + SNAP_MS;
const SPARKLE_MS = 850;
const FADE_MS = 280;
// First visible impact with the bounce schedule below ≈ 0.21 * LANDING_MS.
const FIRST_IMPACT_MS = Math.round(0.21 * LANDING_MS);
const SETTLED_GLOW_INTENSITY = 0.55;

const FACE_VALUES = [1, 6, 2, 5, 3, 4] as const;
const FACE_DIR_FOR_VALUE: Record<number, THREE.Vector3> = {
  1: new THREE.Vector3(1, 0, 0),
  6: new THREE.Vector3(-1, 0, 0),
  2: new THREE.Vector3(0, 1, 0),
  5: new THREE.Vector3(0, -1, 0),
  3: new THREE.Vector3(0, 0, 1),
  4: new THREE.Vector3(0, 0, -1),
};
const MATERIAL_INDEX_FOR_VALUE: Record<number, number> = {
  1: 0, 6: 1, 2: 2, 5: 3, 3: 4, 4: 5,
};

// ─── Seeded PRNG (mulberry32) ─────────────────────────────────────────────
// Identical math everywhere → identical numbers everywhere. The server-
// emitted uint32 `rollSeed` enters here; nothing else uses Math.random().
function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ─── Vertical bounce schedule ────────────────────────────────────────────
// Six segments expressed as fractions of LANDING_MS so the schedule scales
// if anim.ts constants change. Segment 0 is the initial drop (descent only);
// segments 1..5 are full parabolic bounces with decaying peak heights.
type Segment = { aFrac: number; bFrac: number; peakY: number; descentOnly: boolean };
const BOUNCE_SEGMENTS: Segment[] = [
  { aFrac: 0.00, bFrac: 0.21, peakY: SPAWN_Y, descentOnly: true },
  { aFrac: 0.21, bFrac: 0.42, peakY: 1.55, descentOnly: false },
  { aFrac: 0.42, bFrac: 0.62, peakY: 0.85, descentOnly: false },
  { aFrac: 0.62, bFrac: 0.79, peakY: 0.50, descentOnly: false },
  { aFrac: 0.79, bFrac: 0.92, peakY: 0.30, descentOnly: false },
  { aFrac: 0.92, bFrac: 1.00, peakY: 0.18, descentOnly: false },
];

/** Vertical centre of the die at time `t` (ms since spawn). */
function diceY(t: number): number {
  if (t <= 0) return SPAWN_Y;
  if (t >= LANDING_MS) return REST_Y;
  const f = t / LANDING_MS;
  for (const seg of BOUNCE_SEGMENTS) {
    if (f <= seg.bFrac) {
      const u = (f - seg.aFrac) / (seg.bFrac - seg.aFrac); // 0..1 in segment
      if (seg.descentOnly) {
        // Half parabola: SPAWN_Y → REST_Y as u goes 0 → 1.
        return SPAWN_Y - (SPAWN_Y - REST_Y) * (u * u);
      }
      // Symmetric bounce: REST_Y at u=0 and u=1, peakY at u=0.5.
      const arc = 4 * u * (1 - u); // 0..1..0
      return REST_Y + (seg.peakY - REST_Y) * arc;
    }
  }
  return REST_Y;
}

// ─── Per-die deterministic motion plan ───────────────────────────────────
// Built once per roll from the (seed, value, spawnXZ). Pure derivation; no
// state. Same inputs → same output on every client.
interface MotionPlan {
  spawnX: number;
  spawnZ: number;
  restX: number;
  restZ: number;
  // XZ drift "kick" so the path looks like a thrown die rather than a glide.
  kickX: number;
  kickZ: number;
  qInit: THREE.Quaternion;
  qTarget: THREE.Quaternion;
  tumbleAxis: THREE.Vector3;
  tumbleSpins: number; // total revolutions during the flight
}

function clampPad(v: number, centre: number, halfRange: number): number {
  const lo = centre - halfRange;
  const hi = centre + halfRange;
  return v < lo ? lo : v > hi ? hi : v;
}

function buildPlan(seed: number, value: number, spawnX: number, spawnZ: number): MotionPlan {
  const rng = mulberry32(seed);

  // Rest position: small seeded offset around spawn, clamped inside pad.
  const offX = (rng() - 0.5) * 0.55;
  const offZ = (rng() - 0.5) * 0.55;
  const restX = clampPad(spawnX + offX, PAD_CENTER_X, PAD_HALF_X - 0.15);
  const restZ = clampPad(spawnZ + offZ, PAD_CENTER_Z, PAD_HALF_Z - 0.15);

  // Lateral kick — visible drift across the pad while in flight.
  const kickX = (rng() - 0.5) * 0.55;
  const kickZ = (rng() - 0.5) * 0.55;

  // Random initial orientation.
  const qInit = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(rng() * Math.PI * 2, rng() * Math.PI * 2, rng() * Math.PI * 2),
  );

  // Target orientation: the rotation that maps the face-local up direction
  // for `value` to world (0,1,0), composed with a seeded yaw quarter-turn
  // around the world up axis — that way two dice with the same face value
  // don't always land in identical visual orientation.
  const yawSteps = Math.floor(rng() * 4); // 0..3
  const qYaw = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 1, 0),
    (yawSteps * Math.PI) / 2,
  );
  const qFaceUp = new THREE.Quaternion().setFromUnitVectors(
    FACE_DIR_FOR_VALUE[value].clone(),
    new THREE.Vector3(0, 1, 0),
  );
  const qTarget = qYaw.clone().multiply(qFaceUp);

  // Tumble axis: random unit vector. Number of revolutions the die does
  // around this axis during the flight (winds down to zero at landing).
  const ax = rng() * 2 - 1;
  const ay = rng() * 2 - 1;
  const az = rng() * 2 - 1;
  let len = Math.hypot(ax, ay, az);
  if (len < 1e-4) len = 1; // degenerate guard
  const tumbleAxis = new THREE.Vector3(ax / len, ay / len, az / len);
  const tumbleSpins = 2.0 + rng() * 1.6; // 2.0 .. 3.6 full revolutions

  return { spawnX, spawnZ, restX, restZ, kickX, kickZ, qInit, qTarget, tumbleAxis, tumbleSpins };
}

/** Deterministic XYZ at time `t`. */
function posAt(plan: MotionPlan, t: number): { x: number; y: number; z: number } {
  const u = clamp01(t / LANDING_MS);
  // smoothstep spawn → rest
  const e = u * u * (3 - 2 * u);
  // Lateral kick — sinusoidal hump that returns to zero at u=1, so the
  // landing position is exactly (restX, restZ).
  const hump = Math.sin(u * Math.PI);
  const x = plan.spawnX + (plan.restX - plan.spawnX) * e + plan.kickX * hump;
  const z = plan.spawnZ + (plan.restZ - plan.spawnZ) * e + plan.kickZ * hump;
  return { x, y: diceY(t), z };
}

const _tumbleQ = new THREE.Quaternion();

/** Deterministic orientation at time `t`. quatAt(plan, LANDING_MS) === qTarget. */
function quatAt(plan: MotionPlan, t: number, out: THREE.Quaternion): THREE.Quaternion {
  const u = clamp01(t / LANDING_MS);
  // Slerp init → target with smoothstep ease so the slow-down is gentle.
  const e = u * u * (3 - 2 * u);
  out.copy(plan.qInit).slerp(plan.qTarget, e);
  // Tumble decoration: full revolutions around tumbleAxis, decaying to 0.
  const wind = 1 - u;
  const tumbleAngle = wind * plan.tumbleSpins * Math.PI * 2;
  if (tumbleAngle !== 0) {
    _tumbleQ.setFromAxisAngle(plan.tumbleAxis, tumbleAngle);
    out.multiply(_tumbleQ);
  }
  return out;
}

// ─── Pip face textures (unchanged from phase 18) ──────────────────────────
function buildPipTextures(): THREE.CanvasTexture[] {
  const SIZE = 256;
  const PIP_R = 25;
  const positions: Record<number, [number, number][]> = {
    1: [[0.5, 0.5]],
    2: [[0.28, 0.28], [0.72, 0.72]],
    3: [[0.28, 0.28], [0.5, 0.5], [0.72, 0.72]],
    4: [[0.28, 0.28], [0.72, 0.28], [0.28, 0.72], [0.72, 0.72]],
    5: [[0.28, 0.28], [0.72, 0.28], [0.5, 0.5], [0.28, 0.72], [0.72, 0.72]],
    6: [[0.28, 0.30], [0.72, 0.30], [0.28, 0.5], [0.72, 0.5], [0.28, 0.70], [0.72, 0.70]],
  };
  return FACE_VALUES.map((v) => {
    const c = document.createElement("canvas");
    c.width = c.height = SIZE;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#f8f0e0";
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.strokeStyle = "rgba(120, 100, 70, 0.35)";
    ctx.lineWidth = 6;
    ctx.strokeRect(7, 7, SIZE - 14, SIZE - 14);
    ctx.strokeStyle = "rgba(255, 245, 215, 0.6)";
    ctx.lineWidth = 3;
    ctx.strokeRect(13, 13, SIZE - 26, SIZE - 26);
    for (const [u, w] of positions[v]) {
      const cx = u * SIZE, cy = w * SIZE;
      ctx.beginPath();
      ctx.arc(cx, cy, PIP_R + 3, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(60, 45, 25, 0.45)";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx, cy, PIP_R, 0, Math.PI * 2);
      ctx.fillStyle = "#0d0d0d";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx - PIP_R * 0.32, cy - PIP_R * 0.32, PIP_R * 0.20, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
      ctx.fill();
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    t.needsUpdate = true;
    return t;
  });
}

interface DieProps {
  value: number;
  spawnX: number;
  spawnZ: number;
  rollKey: number;
  seed: number;
}

const GLOW_COLOR = new THREE.Color("#ffd23a");

function Die({ value, spawnX, spawnZ, rollKey, seed }: DieProps) {
  const groupRef = useRef<THREE.Group>(null);
  const sparkleRef = useRef<THREE.Group>(null);
  const shadowRef = useRef<THREE.Mesh>(null);

  const materials = useMemo(() => {
    const tex = buildPipTextures();
    return tex.map(
      (t) =>
        new THREE.MeshStandardMaterial({
          map: t,
          roughness: 0.55,
          metalness: 0.04,
          transparent: true,
          opacity: 1,
          emissive: new THREE.Color(0, 0, 0),
          emissiveIntensity: 0,
        }),
    );
  }, []);

  // Plan is rebuilt each time the seed/face/spawn changes. Pure function of
  // (seed, value, spawnX, spawnZ); identical on every client.
  const plan = useMemo(
    () => buildPlan(seed, value, spawnX, spawnZ),
    [seed, value, spawnX, spawnZ],
  );

  const phase = useRef<{ spawnedAt: number }>({ spawnedAt: 0 });
  const tmpQuat = useMemo(() => new THREE.Quaternion(), []);

  useEffect(() => {
    phase.current.spawnedAt = performance.now();
    // Reset materials for the new roll.
    for (const m of materials) {
      m.emissive.setRGB(0, 0, 0);
      m.emissiveIntensity = 0;
      m.opacity = 1;
      m.needsUpdate = true;
    }
    // Snap the visual to the t=0 pose immediately so we don't render a
    // stale frame from the previous roll.
    const g = groupRef.current;
    if (g) {
      const p = posAt(plan, 0);
      g.position.set(p.x, p.y, p.z);
      quatAt(plan, 0, tmpQuat);
      g.quaternion.copy(tmpQuat);
    }
  }, [rollKey, plan, materials, tmpQuat]);

  useFrame(() => {
    const g = groupRef.current;
    const ph = phase.current;
    if (!g || ph.spawnedAt === 0) return;

    const now = performance.now();
    const t = now - ph.spawnedAt;

    // Drive position + orientation from the deterministic plan.
    const tClamped = Math.min(t, LANDING_MS);
    const p = posAt(plan, tClamped);
    g.position.set(p.x, p.y, p.z);
    quatAt(plan, tClamped, tmpQuat);
    g.quaternion.copy(tmpQuat);

    // Contact shadow tracks XZ + scales with altitude.
    if (shadowRef.current) {
      shadowRef.current.position.x = p.x;
      shadowRef.current.position.z = p.z;
      const h = Math.max(0, p.y - DICE_SIZE / 2);
      const s = 1 + Math.min(h, 4) * 0.18;
      shadowRef.current.scale.set(s, s, 1);
      const mat = shadowRef.current.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.45 * Math.max(0, 1 - h * 0.18);
    }

    // Settled glow on the up face, plus fade-out near the end of HOLD.
    if (t >= LANDING_MS) {
      const sinceLanding = t - LANDING_MS;
      const upFaceMatIdx = MATERIAL_INDEX_FOR_VALUE[value];
      const mat = materials[upFaceMatIdx];
      if (sinceLanding < HOLD_MS) {
        const flashFrac = sinceLanding / 200;
        const flashEnv = flashFrac < 1 ? Math.sin(flashFrac * Math.PI) : 0;
        mat.emissive.copy(GLOW_COLOR);
        mat.emissiveIntensity = SETTLED_GLOW_INTENSITY + flashEnv * 1.0;
      } else {
        mat.emissiveIntensity = 0;
      }

      const fadeStart = HOLD_MS - FADE_MS;
      if (sinceLanding >= fadeStart) {
        const f = clamp01((sinceLanding - fadeStart) / FADE_MS);
        for (const m of materials) m.opacity = 1 - f;
      }
    }
  });

  const [showSparkles, setShowSparkles] = useState(false);
  useEffect(() => {
    setShowSparkles(false);
    const t1 = window.setTimeout(() => setShowSparkles(true), LANDING_MS);
    const t2 = window.setTimeout(() => setShowSparkles(false), LANDING_MS + SPARKLE_MS);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [rollKey]);

  return (
    <>
      <group ref={groupRef} position={[spawnX, SPAWN_Y, spawnZ]}>
        <mesh castShadow receiveShadow>
          <boxGeometry args={[DICE_SIZE, DICE_SIZE, DICE_SIZE]} />
          {materials.map((m, i) => (
            <primitive key={i} object={m} attach={`material-${i}`} />
          ))}
        </mesh>
      </group>

      {/* Contact shadow that follows the die in XZ and grows/fades with altitude. */}
      <mesh
        ref={shadowRef}
        position={[spawnX, 0.012, spawnZ]}
        rotation={[-Math.PI / 2, 0, 0]}
        renderOrder={2}
      >
        <circleGeometry args={[DICE_SIZE * 0.55, 24]} />
        <meshBasicMaterial color="#000000" transparent opacity={0.0} depthWrite={false} />
      </mesh>

      {showSparkles && (
        <group ref={sparkleRef} position={[spawnX, DICE_SIZE / 2 + 0.4, spawnZ]}>
          <Sparkles
            count={20}
            scale={[1.1, 0.6, 1.1]}
            size={4.0}
            speed={0.6}
            color="#ffe27a"
            opacity={0.95}
          />
        </group>
      )}
    </>
  );
}

interface DiceArenaProps {
  gameState: GameState;
}

/**
 * Renders the active pair of dice when a roll is in flight. Phase 36: no
 * RigidBody, no walls, no snap — animation is a pure function of the
 * server-broadcast `rollSeed`.
 *
 * Still mounts inside <Physics> in Scene.tsx so it remains a sibling of
 * Tokens + Board; we just don't use any rapier features here.
 */
export function DiceArena({ gameState }: DiceArenaProps) {
  const seq = gameState.lastMove?.seq ?? null;
  const lastRoll = gameState.lastRoll;
  const rollSeed = gameState.lastMove?.rollSeed ?? null;
  const [active, setActive] = useState<{
    d1: number;
    d2: number;
    seed: number;
    key: number;
  } | null>(null);

  useEffect(() => {
    if (seq == null || !lastRoll || rollSeed == null) return;
    setActive({ d1: lastRoll[0], d2: lastRoll[1], seed: rollSeed, key: seq });
    const tShake = window.setTimeout(() => triggerShake(1.0), FIRST_IMPACT_MS);
    const t = window.setTimeout(() => setActive(null), DICE_PHASE_MS);
    return () => {
      window.clearTimeout(t);
      window.clearTimeout(tShake);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq]);

  if (!active) return null;
  // Two dice → two PRNG streams from the same server seed. Splitting with
  // odd/even rather than independent seeds keeps the wire payload to one
  // uint32.
  const seedA = (active.seed * 2) >>> 0;
  const seedB = (active.seed * 2 + 1) >>> 0;
  return (
    <>
      <Die
        value={active.d1}
        spawnX={PAD_CENTER_X - 0.6}
        spawnZ={PAD_CENTER_Z}
        rollKey={active.key * 2}
        seed={seedA}
      />
      <Die
        value={active.d2}
        spawnX={PAD_CENTER_X + 0.6}
        spawnZ={PAD_CENTER_Z}
        rollKey={active.key * 2 + 1}
        seed={seedB}
      />
    </>
  );
}
