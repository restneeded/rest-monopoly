// Phase 18 dice physics overhaul.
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
// Phase 27: timing constants moved to anim.ts (zero-deps module) so callers
// can import DICE_PHASE_MS without pulling rapier into the main bundle.
import { DICE_ROLL_MS as ROLL_MS, DICE_SNAP_MS as SNAP_MS, DICE_HOLD_MS as HOLD_MS, DICE_PHASE_MS } from "./anim";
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

    const jitterX = (Math.random() - 0.5) * 0.7;
    const jitterZ = (Math.random() - 0.5) * 0.7;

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

    // Phase 18: ~3x impulse, ~3x torque vs phase 12. Slight downward bias on
    // y so the first impact is decisive (not a feather drop). Walls at the
    // inner edges keep them in the play area.
    body.applyImpulse(
      {
        x: (Math.random() - 0.5) * 3.5,
        y: -0.30,
        z: (Math.random() - 0.5) * 3.5,
      },
      true,
    );
    body.applyTorqueImpulse(
      {
        x: (Math.random() - 0.5) * 1.0,
        y: (Math.random() - 0.5) * 1.0,
        z: (Math.random() - 0.5) * 1.0,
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

    if (elapsed < ROLL_MS) return;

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
          <Die value={active.d1} spawnX={-1.0} spawnZ={0} rollKey={active.key * 2} />
          <Die value={active.d2} spawnX={1.0} spawnZ={0} rollKey={active.key * 2 + 1} />
        </>
      )}
    </>
  );
}

// Phase 18: invisible static walls at the inner-board edges. The play area
// runs from x = -3.8 to +3.8 and z = -3.8 to +3.8 — just inside the tile
// inner face but well clear of the deck stacks at (±1.8, _, ±1.8).
const WALL_HALF = 3.8;
const WALL_H = 2.0;
const WALL_T = 0.1;

function PlayAreaWalls() {
  return (
    <RigidBody type="fixed" friction={0.4} restitution={0.45}>
      {/* +X wall */}
      <CuboidCollider args={[WALL_T, WALL_H / 2, WALL_HALF]} position={[WALL_HALF + WALL_T, WALL_H / 2, 0]} />
      {/* -X wall */}
      <CuboidCollider args={[WALL_T, WALL_H / 2, WALL_HALF]} position={[-(WALL_HALF + WALL_T), WALL_H / 2, 0]} />
      {/* +Z wall */}
      <CuboidCollider args={[WALL_HALF, WALL_H / 2, WALL_T]} position={[0, WALL_H / 2, WALL_HALF + WALL_T]} />
      {/* -Z wall */}
      <CuboidCollider args={[WALL_HALF, WALL_H / 2, WALL_T]} position={[0, WALL_H / 2, -(WALL_HALF + WALL_T)]} />
    </RigidBody>
  );
}
