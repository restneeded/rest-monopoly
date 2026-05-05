// Phase 18 dice physics overhaul.
// Phase 30 dice containment (see ROLL PAD section below).
//
// Goals: WEIGHTY roll. 4-6 visible bounces, 2-3s total settle. Dice never
// dies on first impact, and never wedges in a tile crack — invisible walls
// at the inner edge keep them in the 8x8 play area.
//
// Key tuning (vs phase 12):
//   density        1.0  -> 0.6   (game-dice feel, not rocks)
//   restitution    0.45 -> 0.55  (real bounce off felt)
//   friction       0.85 -> 0.40  (some slide after landing)
//   linearDamping  0.18 -> 0.05  (don't artificially die out)
//   angularDamping 0.40 -> 0.05  (let them spin in air)
//   spawn Y        4.6  -> 5.6   (more drop = more energy)
//   impulse XZ     ±1.1 -> ±3.5  (3.2x — visible cross-felt tumble)
//   torque XYZ     ±0.3 -> ±1.0  (3.3x — proper aerial spin)
//   ROLL_MS        1300 -> 2400  (room for 4-5 bounces to play out)
//   SNAP_MS        300  -> 500   (visible but not jarring correction)
//
// Visual changes:
//   - Pip dots ~13% larger (R 22 -> 25) and indented (dark ring shadow).
//   - Ivory face tint #f8f0e0 instead of pure white.
//   - Subtle inner bevel via two soft edge strokes on the canvas.
//   - Cuboid is 2% smaller than the visual mesh so the corners of the
//     mesh slightly overhang — looks bevelled in motion.
//   - Contact shadow ring under each die that scales/fades with height.
//
// ─── Phase 30 ROLL PAD ────────────────────────────────────────────────────
// Problem: phase 19 added an art-deco city to the inner board (centerpiece
// at +X,-Z; mirror tower at -X,+Z; side-midpoint clusters at ±X≈3 and ±Z≈3;
// front/back row clusters around z=±3.05). Original dice spawned at the
// origin with ±3.5 impulse and walls at ±3.8 — they regularly drifted into
// the city visuals (which are pure-visual, no colliders) and clipped the
// rolled face out of view.
//
// Fix: confine dice to a small RECTANGULAR PAD between dead-center and
// the GO corner. The pad is well clear of every city building footprint:
//
//   Pad bounds:   x ∈ [-0.9, +1.5]   (width 2.4u)
//                 z ∈ [-0.8, +1.4]   (depth 2.2u)
//   Pad center:   (+0.3, +0.3)
//
// Clearances (pad edge → nearest obstacle):
//   chance deck   (1.32, 1.49)→(2.38, 2.21)  ≥ 0.10u  (pad ends at +1.5/+1.4)
//   mirror tower  (-1.85, +1.85)              ≥ 1.05u
//   centerpiece   (+1.85, -1.85)              ≥ 0.55u
//   cc deck       (-1.85, -1.85)              ≥ 1.41u
//   front cluster (z≈+3.05)                   ≥ 1.65u
//   side clusters (|x|≈3.05)                  ≥ 1.55u
//
// Containment strategy (belt + suspenders):
//   1. Spawn the two dice INSIDE the pad with smaller jitter (±0.18).
//   2. Reduced impulse (±1.0 vs ±3.5) and torque (±0.7 vs ±1.0).
//   3. Tight invisible walls EXACTLY on the pad rim (replaces the old
//      ±3.8 play-area walls).
//   4. Per-frame "pull-back" force if a die ever leaks past the wall (e.g.
//      stacked tunneling) — restores it to pad center smoothly.
//
// The dice still tumble + bounce visibly — they just never escape the pad,
// so the camera (Phase 22 dice shot, retargeted at the pad) and the new
// post-settle banner can guarantee the rolled faces are readable.
//
// Roll lifecycle (per `lastMove.seq`):
//   1. Spawn two dynamic RigidBodies at SPAWN_Y above the board, apply random
//      impulse + torque. Physics runs for ROLL_MS (multiple bounces).
//   2. SNAP: read each die's current orientation, compute the smallest
//      rotation that brings the SERVER-rolled face up, slerp over SNAP_MS.
//   3. HOLD: keep the dice frozen on the snapped value for HOLD_MS.
//   4. DESPAWN: unmount.

import { RigidBody, CuboidCollider, type RapierRigidBody } from "@react-three/rapier";
import { useFrame } from "@react-three/fiber";
import { Sparkles } from "@react-three/drei";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { GameState } from "./types";
import { clamp01 } from "./anim";
import { triggerShake } from "./shake";

const DICE_SIZE = 0.46;
const SPAWN_Y = 5.6;

// Phase 30: roll-pad geometry lives in anim.ts (zero-dep) so CameraDirector
// + the readout banner can target the pad without dragging rapier into
// their bundles. We just import it above.
//
// Per-frame containment ramps in past these soft edges (pad rim minus a
// small inset so we start nudging before the die has fully tunneled).
const PAD_SOFT_HALF_X = PAD_HALF_X - 0.05;
const PAD_SOFT_HALF_Z = PAD_HALF_Z - 0.05;
// Hard escape threshold — past this we slam the die back via setTranslation.
const PAD_HARD_HALF_X = PAD_HALF_X + 0.25;
const PAD_HARD_HALF_Z = PAD_HALF_Z + 0.25;
// Phase 27: timing constants moved to anim.ts (zero-deps module) so callers
// can import DICE_PHASE_MS without pulling rapier into the main bundle.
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
const SPARKLE_MS = 850;
const FADE_MS = 280;

// First impact ~430ms after spawn (sqrt(2*5.6/9.81) ≈ 1.07s without impulse,
// but the downward 0.3 impulse + larger drop nets ~430ms in practice).
const FIRST_IMPACT_MS = 430;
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

function buildPipTextures(): THREE.CanvasTexture[] {
  const SIZE = 256;
  // Phase 18: ~13% larger pips with a darker shadow ring to read as indented.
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
    // Phase 18: ivory tint instead of pure white — looks like real bone dice.
    ctx.fillStyle = "#f8f0e0";
    ctx.fillRect(0, 0, SIZE, SIZE);
    // Subtle two-stroke bevel: dark inset just inside the rim, then a faint
    // light highlight a few pixels in. Reads as a chamfered edge from above.
    ctx.strokeStyle = "rgba(120, 100, 70, 0.35)";
    ctx.lineWidth = 6;
    ctx.strokeRect(7, 7, SIZE - 14, SIZE - 14);
    ctx.strokeStyle = "rgba(255, 245, 215, 0.6)";
    ctx.lineWidth = 3;
    ctx.strokeRect(13, 13, SIZE - 26, SIZE - 26);
    // Pips: outer dark halo for the indented look, then black pip on top.
    for (const [u, w] of positions[v]) {
      const cx = u * SIZE, cy = w * SIZE;
      // Halo (looks like the inside of an indentation)
      ctx.beginPath();
      ctx.arc(cx, cy, PIP_R + 3, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(60, 45, 25, 0.45)";
      ctx.fill();
      // Pip
      ctx.beginPath();
      ctx.arc(cx, cy, PIP_R, 0, Math.PI * 2);
      ctx.fillStyle = "#0d0d0d";
      ctx.fill();
      // Tiny specular highlight on the pip — sells the indent.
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
}

const GLOW_COLOR = new THREE.Color("#ffd23a");

function Die({ value, spawnX, spawnZ, rollKey }: DieProps) {
  const bodyRef = useRef<RapierRigidBody>(null);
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

  const phase = useRef<{
    spawnedAt: number;
    snapStarted: boolean;
    snapStartQuat: THREE.Quaternion | null;
    targetQuat: THREE.Quaternion | null;
    snapStartT: number;
    snapDoneT: number;
  }>({
    spawnedAt: 0,
    snapStarted: false,
    snapStartQuat: null,
    targetQuat: null,
    snapStartT: 0,
    snapDoneT: 0,
  });

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;

    // Phase 30: smaller spawn jitter + tighter spawn around pad — keeps
    // the throw arc short enough to settle inside PAD_HALF_*.
    const jitterX = (Math.random() - 0.5) * 0.36;
    const jitterZ = (Math.random() - 0.5) * 0.36;

    body.setTranslation({ x: spawnX + jitterX, y: SPAWN_Y, z: spawnZ + jitterZ }, true);
    const eul = new THREE.Euler(
      Math.random() * Math.PI * 2,
      Math.random() * Math.PI * 2,
      Math.random() * Math.PI * 2,
    );
    const q = new THREE.Quaternion().setFromEuler(eul);
    body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);

    // Phase 30: trimmed impulse (±1.0 was ±3.5) + torque (±0.7 was ±1.0).
    // The dice still tumble visibly across the pad in 4-5 bounces, but no
    // longer fly across the felt into the city. Slight inward bias on the
    // horizontal impulse pulls dice toward pad center if spawned at the
    // edge, reducing the rate of soft-wall ramp interventions.
    const inwardX = (PAD_CENTER_X - (spawnX + jitterX)) * 0.35;
    const inwardZ = (PAD_CENTER_Z - (spawnZ + jitterZ)) * 0.35;
    body.applyImpulse(
      {
        x: inwardX + (Math.random() - 0.5) * 1.0,
        y: -0.30,
        z: inwardZ + (Math.random() - 0.5) * 1.0,
      },
      true,
    );
    body.applyTorqueImpulse(
      {
        x: (Math.random() - 0.5) * 0.7,
        y: (Math.random() - 0.5) * 0.7,
        z: (Math.random() - 0.5) * 0.7,
      },
      true,
    );

    for (const m of materials) {
      m.emissive.setRGB(0, 0, 0);
      m.emissiveIntensity = 0;
      m.opacity = 1;
      m.needsUpdate = true;
    }

    phase.current = {
      spawnedAt: performance.now(),
      snapStarted: false,
      snapStartQuat: null,
      targetQuat: null,
      snapStartT: 0,
      snapDoneT: 0,
    };
  }, [rollKey, spawnX, spawnZ, materials]);

  useFrame(() => {
    const body = bodyRef.current;
    const ph = phase.current;
    if (!body || ph.spawnedAt === 0) return;

    // Update contact shadow each frame (regardless of phase).
    if (shadowRef.current) {
      const pos = body.translation();
      shadowRef.current.position.x = pos.x;
      shadowRef.current.position.z = pos.z;
      // Higher die = larger, fainter shadow.
      const h = Math.max(0, pos.y - DICE_SIZE / 2);
      const s = 1 + Math.min(h, 4) * 0.18;
      shadowRef.current.scale.set(s, s, 1);
      const mat = shadowRef.current.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.45 * Math.max(0, 1 - h * 0.18);
    }

    const now = performance.now();
    const elapsed = now - ph.spawnedAt;

    // Phase 30: per-frame pad containment. Runs every frame during the
    // ROLL window. Three bands:
    //   |xz - center| < PAD_SOFT_HALF_*  → no-op (free physics).
    //   PAD_SOFT_HALF_* < |..| < PAD_HARD_HALF_*  → linear pull-back impulse,
    //     so the die curves back gently. Magnitude scales with overshoot.
    //   |..| > PAD_HARD_HALF_*  → hard teleport: reset position to pad rim,
    //     zero outward velocity. Should be rare; defends against tunneling.
    if (elapsed < ROLL_MS) {
      const pos = body.translation();
      const dx = pos.x - PAD_CENTER_X;
      const dz = pos.z - PAD_CENTER_Z;
      const ovX = Math.abs(dx) - PAD_SOFT_HALF_X;
      const ovZ = Math.abs(dz) - PAD_SOFT_HALF_Z;
      let pullX = 0;
      let pullZ = 0;
      if (ovX > 0) pullX = -Math.sign(dx) * Math.min(ovX, 0.3) * 0.9;
      if (ovZ > 0) pullZ = -Math.sign(dz) * Math.min(ovZ, 0.3) * 0.9;
      if (pullX !== 0 || pullZ !== 0) {
        body.applyImpulse({ x: pullX, y: 0, z: pullZ }, true);
      }
      // Hard escape — yank back to the rim and damp outward motion.
      const hardX = Math.abs(dx) - PAD_HARD_HALF_X;
      const hardZ = Math.abs(dz) - PAD_HARD_HALF_Z;
      if (hardX > 0 || hardZ > 0) {
        const clampedX = Math.sign(dx) * Math.min(Math.abs(dx), PAD_HARD_HALF_X);
        const clampedZ = Math.sign(dz) * Math.min(Math.abs(dz), PAD_HARD_HALF_Z);
        body.setTranslation({
          x: PAD_CENTER_X + clampedX,
          y: Math.max(pos.y, DICE_SIZE),
          z: PAD_CENTER_Z + clampedZ,
        }, true);
        const v = body.linvel();
        // Zero only the outward components; keep tangential motion.
        const newVx = (hardX > 0 && Math.sign(v.x) === Math.sign(dx)) ? 0 : v.x * 0.6;
        const newVz = (hardZ > 0 && Math.sign(v.z) === Math.sign(dz)) ? 0 : v.z * 0.6;
        body.setLinvel({ x: newVx, y: v.y, z: newVz }, true);
      }
      return;
    }

    if (!ph.snapStarted) {
      ph.snapStarted = true;
      const r = body.rotation();
      const cur = new THREE.Quaternion(r.x, r.y, r.z, r.w);
      ph.snapStartQuat = cur.clone();
      const localFaceDir = FACE_DIR_FOR_VALUE[value].clone();
      const worldFaceDir = localFaceDir.clone().applyQuaternion(cur).normalize();
      const correction = new THREE.Quaternion().setFromUnitVectors(
        worldFaceDir,
        new THREE.Vector3(0, 1, 0),
      );
      ph.targetQuat = correction.clone().multiply(cur);
      ph.snapStartT = now;
      body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }

    if (ph.snapStartQuat && ph.targetQuat) {
      const sinceSnap = now - ph.snapStartT;
      const tRaw = clamp01(sinceSnap / SNAP_MS);
      // Ease-in-out so the snap feels like a deliberate correction, not a jump.
      const t = tRaw < 0.5 ? 2 * tRaw * tRaw : 1 - Math.pow(-2 * tRaw + 2, 2) / 2;
      const q = ph.snapStartQuat.clone().slerp(ph.targetQuat, t);
      body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
      const pos = body.translation();
      const minY = DICE_SIZE / 2 + 0.05;
      body.setTranslation({ x: pos.x, y: Math.max(pos.y, minY), z: pos.z }, true);
      body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      if (tRaw >= 1 && ph.snapDoneT === 0) ph.snapDoneT = now;
    }

    if (ph.snapDoneT > 0) {
      const sinceSnapDone = now - ph.snapDoneT;
      const upFaceMatIdx = MATERIAL_INDEX_FOR_VALUE[value];
      const mat = materials[upFaceMatIdx];

      // Hold a strong sustained glow on the up face for the entire HOLD
      // window, with a brief brighter flash at the start.
      if (sinceSnapDone < HOLD_MS) {
        const flashFrac = sinceSnapDone / 200;
        const flashEnv = flashFrac < 1 ? Math.sin(flashFrac * Math.PI) : 0;
        mat.emissive.copy(GLOW_COLOR);
        mat.emissiveIntensity = SETTLED_GLOW_INTENSITY + flashEnv * 1.0;
      } else {
        mat.emissiveIntensity = 0;
      }

      const sinceSnapStart = now - ph.snapStartT;
      const holdEnd = SNAP_MS + HOLD_MS;
      const fadeStart = holdEnd - FADE_MS;
      if (sinceSnapStart >= fadeStart) {
        const f = clamp01((sinceSnapStart - fadeStart) / FADE_MS);
        for (const m of materials) {
          m.opacity = 1 - f;
        }
      }
    }
  });

  const [showSparkles, setShowSparkles] = useState(false);
  useEffect(() => {
    setShowSparkles(false);
    const t1 = window.setTimeout(() => setShowSparkles(true), ROLL_MS + SNAP_MS);
    const t2 = window.setTimeout(() => setShowSparkles(false), ROLL_MS + SNAP_MS + SPARKLE_MS);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [rollKey]);

  // Phase 18: collider is auto-cuboid at full DICE_SIZE; the visual mesh is
  // 2% smaller so the rapier corners "overhang" minutely — reads as a chamfer
  // in motion without geometry tax.
  const visualSize = DICE_SIZE * 0.98;

  return (
    <>
      <RigidBody
        ref={bodyRef}
        type="dynamic"
        colliders="cuboid"
        position={[spawnX, SPAWN_Y, spawnZ]}
        density={0.6}
        restitution={0.55}
        friction={0.4}
        linearDamping={0.05}
        angularDamping={0.05}
      >
        <mesh castShadow receiveShadow>
          <boxGeometry args={[visualSize, visualSize, visualSize]} />
          {materials.map((m, i) => (
            <primitive key={i} object={m} attach={`material-${i}`} />
          ))}
        </mesh>
      </RigidBody>

      {/* Phase 18: contact shadow that follows the die in XZ and grows/fades
          with altitude. Helps ground the bounce visually. */}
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
 * Renders the active pair of dice (when a roll is in flight). The static
 * floor lives in <Board /> as a fixed RigidBody — no separate floor here.
 * Phase 18: also renders 4 invisible walls at the inner edges so dice
 * cannot escape onto tile faces or off the felt.
 *
 * Must be a child of <Physics>.
 */
export function DiceArena({ gameState }: DiceArenaProps) {
  const seq = gameState.lastMove?.seq ?? null;
  const lastRoll = gameState.lastRoll;
  const [active, setActive] = useState<{ d1: number; d2: number; key: number } | null>(null);

  useEffect(() => {
    if (seq == null || !lastRoll) return;
    setActive({ d1: lastRoll[0], d2: lastRoll[1], key: seq });
    const tShake = window.setTimeout(() => triggerShake(1.0), FIRST_IMPACT_MS);
    const t = window.setTimeout(() => setActive(null), DICE_PHASE_MS);
    return () => {
      window.clearTimeout(t);
      window.clearTimeout(tShake);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq]);

  return (
    <>
      <PlayAreaWalls />
      {active && (
        <>
          {/* Phase 30: spawn the pair near pad center, separated on x so they
              never spawn co-located. Pad is ~2.4×2.2u so 0.6u offset gives
              both dice room to bounce. */}
          <Die
            value={active.d1}
            spawnX={PAD_CENTER_X - 0.6}
            spawnZ={PAD_CENTER_Z}
            rollKey={active.key * 2}
          />
          <Die
            value={active.d2}
            spawnX={PAD_CENTER_X + 0.6}
            spawnZ={PAD_CENTER_Z}
            rollKey={active.key * 2 + 1}
          />
        </>
      )}
    </>
  );
}

// Phase 30: invisible static walls at the ROLL PAD rim (replaces the
// original ±3.8 play-area walls). They form a tight box around the pad so
// dice always settle inside it. Per-frame pull-back in useFrame is the
// secondary safety net for any rare tunneling case.
//
//   Pad rim (world):  x ∈ [PAD_CENTER_X ± PAD_HALF_X]
//                     z ∈ [PAD_CENTER_Z ± PAD_HALF_Z]
//
// Walls are 2.0u tall (more than enough to deflect a die at SPAWN_Y=5.6 by
// the time it crosses), 0.1u thick, with phase-18-tuned felt friction +
// restitution so bounces feel weighty.
const WALL_H = 2.0;
const WALL_T = 0.1;

function PlayAreaWalls() {
  const xPlus = PAD_CENTER_X + PAD_HALF_X + WALL_T;
  const xMinus = PAD_CENTER_X - PAD_HALF_X - WALL_T;
  const zPlus = PAD_CENTER_Z + PAD_HALF_Z + WALL_T;
  const zMinus = PAD_CENTER_Z - PAD_HALF_Z - WALL_T;
  return (
    <RigidBody type="fixed" friction={0.4} restitution={0.45}>
      {/* +X wall (right edge of pad) */}
      <CuboidCollider
        args={[WALL_T, WALL_H / 2, PAD_HALF_Z]}
        position={[xPlus, WALL_H / 2, PAD_CENTER_Z]}
      />
      {/* -X wall (left edge of pad) */}
      <CuboidCollider
        args={[WALL_T, WALL_H / 2, PAD_HALF_Z]}
        position={[xMinus, WALL_H / 2, PAD_CENTER_Z]}
      />
      {/* +Z wall (front edge of pad — toward camera) */}
      <CuboidCollider
        args={[PAD_HALF_X, WALL_H / 2, WALL_T]}
        position={[PAD_CENTER_X, WALL_H / 2, zPlus]}
      />
      {/* -Z wall (back edge of pad) */}
      <CuboidCollider
        args={[PAD_HALF_X, WALL_H / 2, WALL_T]}
        position={[PAD_CENTER_X, WALL_H / 2, zMinus]}
      />
    </RigidBody>
  );
}
