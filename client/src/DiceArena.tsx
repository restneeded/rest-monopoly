// Phase 4: physics-based 3D dice. Replaces the HTML dice numbers in the HUD.
//
// Roll lifecycle (per `lastMove.seq`):
//   1. Spawn two dynamic RigidBodies at ~3.5u above the board, apply random
//      impulse + torque. Physics runs for ROLL_MS.
//   2. SNAP: read each die's current orientation, compute the smallest
//      rotation that brings the SERVER-rolled face up, slerp over SNAP_MS.
//   3. HOLD: keep the dice frozen on the snapped value for HOLD_MS.
//   4. DESPAWN: unmount.
//
// Phase 9 polish:
//   - On snap completion, the up-face material's emissive ramps to a warm
//     yellow then fades over GLOW_MS (400ms).
//   - drei <Sparkles> burst above each die for SPARKLE_MS (~600ms) starting at
//     snap.
//   - During the final fade-out window, materials fade to opacity 0 instead of
//     popping out.
//
// DICE_PHASE_MS is exported so Tokens.tsx and App.tsx can wait for it before
// kicking off the per-tile hop and the end-turn timer.

import { RigidBody, type RapierRigidBody } from "@react-three/rapier";
import { useFrame } from "@react-three/fiber";
import { Sparkles } from "@react-three/drei";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { GameState } from "./types";
import { clamp01 } from "./anim";

const DICE_SIZE = 0.42;
const SPAWN_Y = 3.5;
const ROLL_MS = 1200;
const SNAP_MS = 150;
const HOLD_MS = 700;
const GLOW_MS = 400;       // emissive yellow pulse on up-face after snap
const SPARKLE_MS = 600;    // sparkle burst on settle
const FADE_MS = 220;       // material fade-out at end of HOLD
export const DICE_PHASE_MS = ROLL_MS + SNAP_MS + HOLD_MS; // ~2050ms

// boxGeometry materials index: [+X, -X, +Y, -Y, +Z, -Z]
const FACE_VALUES = [1, 6, 2, 5, 3, 4] as const;
// up-face = +Y is index 2 in the material array (FACE_VALUES[2] = 2). But the
// up-face VALUE is whatever the server rolled, not always 2. After we slerp
// the world-space face direction to +Y, the material that ends up facing +Y
// is the one whose local axis is FACE_DIR_FOR_VALUE[value]. So we need to
// look up the material index for a given value.
const FACE_DIR_FOR_VALUE: Record<number, THREE.Vector3> = {
  1: new THREE.Vector3(1, 0, 0),
  6: new THREE.Vector3(-1, 0, 0),
  2: new THREE.Vector3(0, 1, 0),
  5: new THREE.Vector3(0, -1, 0),
  3: new THREE.Vector3(0, 0, 1),
  4: new THREE.Vector3(0, 0, -1),
};
const MATERIAL_INDEX_FOR_VALUE: Record<number, number> = {
  1: 0, // +X
  6: 1, // -X
  2: 2, // +Y
  5: 3, // -Y
  3: 4, // +Z
  4: 5, // -Z
};

function buildPipTextures(): THREE.CanvasTexture[] {
  const SIZE = 256;
  const PIP_R = 22;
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
    ctx.fillStyle = "#fafafa";
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.strokeStyle = "#cfcfcf";
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, SIZE - 16, SIZE - 16);
    ctx.fillStyle = "#1a1a1a";
    for (const [u, w] of positions[v]) {
      ctx.beginPath();
      ctx.arc(u * SIZE, w * SIZE, PIP_R, 0, Math.PI * 2);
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
  value: number;     // server-rolled target value (1-6)
  spawnX: number;
  spawnZ: number;
  rollKey: number;
}

const GLOW_COLOR = new THREE.Color("#ffd23a");

function Die({ value, spawnX, spawnZ, rollKey }: DieProps) {
  const bodyRef = useRef<RapierRigidBody>(null);
  const sparkleRef = useRef<THREE.Group>(null);

  // Per-die materials: cloned per-instance so the up-face emissive can be
  // animated without leaking to the other die.
  const materials = useMemo(() => {
    const tex = buildPipTextures();
    return tex.map(
      (t) =>
        new THREE.MeshStandardMaterial({
          map: t,
          roughness: 0.45,
          metalness: 0.05,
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

  // Re-arm on each new rollKey.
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

    body.applyImpulse(
      {
        x: (Math.random() - 0.5) * 0.35,
        y: -0.1,
        z: (Math.random() - 0.5) * 0.35,
      },
      true,
    );
    body.applyTorqueImpulse(
      {
        x: (Math.random() - 0.5) * 0.06,
        y: (Math.random() - 0.5) * 0.06,
        z: (Math.random() - 0.5) * 0.06,
      },
      true,
    );

    // Reset all materials to baseline (in case a previous roll left them faded
    // out or glowing).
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

    const now = performance.now();
    const elapsed = now - ph.spawnedAt;

    if (elapsed < ROLL_MS) {
      // Free physics roll.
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
      const t = clamp01(sinceSnap / SNAP_MS);
      const q = ph.snapStartQuat.clone().slerp(ph.targetQuat, t);
      body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
      const pos = body.translation();
      const minY = DICE_SIZE / 2 + 0.05;
      body.setTranslation({ x: pos.x, y: Math.max(pos.y, minY), z: pos.z }, true);
      body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      if (t >= 1 && ph.snapDoneT === 0) ph.snapDoneT = now;
    }

    // Phase 9: emissive glow + fade material logic — runs every frame after snap.
    if (ph.snapDoneT > 0) {
      const sinceSnapDone = now - ph.snapDoneT;
      const upFaceMatIdx = MATERIAL_INDEX_FOR_VALUE[value];

      // Glow envelope: fast attack, decay over GLOW_MS.
      if (sinceSnapDone <= GLOW_MS) {
        const g = sinceSnapDone / GLOW_MS;
        // Pulse: peak at ~0.18 of window, decay after.
        const env = g < 0.18 ? g / 0.18 : Math.max(0, 1 - (g - 0.18) / (1 - 0.18));
        const mat = materials[upFaceMatIdx];
        mat.emissive.copy(GLOW_COLOR);
        mat.emissiveIntensity = env * 1.4;
      } else if (sinceSnapDone <= GLOW_MS + 30) {
        const mat = materials[upFaceMatIdx];
        mat.emissiveIntensity = 0;
      }

      // Fade-out: last FADE_MS of HOLD.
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

  // Sparkles: floating above the die for SPARKLE_MS after spawn (we let drei
  // animate them; we just toggle visibility).
  const [showSparkles, setShowSparkles] = useState(false);
  useEffect(() => {
    setShowSparkles(false);
    // Sparkles begin at the moment of snap (ROLL_MS + SNAP_MS).
    const t1 = window.setTimeout(() => setShowSparkles(true), ROLL_MS + SNAP_MS);
    const t2 = window.setTimeout(() => setShowSparkles(false), ROLL_MS + SNAP_MS + SPARKLE_MS);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [rollKey]);

  return (
    <>
      <RigidBody
        ref={bodyRef}
        type="dynamic"
        colliders="cuboid"
        position={[spawnX, SPAWN_Y, spawnZ]}
        restitution={0.35}
        friction={0.85}
        linearDamping={0.25}
        angularDamping={0.55}
        mass={1}
      >
        <mesh castShadow receiveShadow>
          <boxGeometry args={[DICE_SIZE, DICE_SIZE, DICE_SIZE]} />
          {materials.map((m, i) => (
            <primitive key={i} object={m} attach={`material-${i}`} />
          ))}
        </mesh>
      </RigidBody>

      {showSparkles && (
        <group ref={sparkleRef} position={[spawnX, DICE_SIZE / 2 + 0.4, spawnZ]}>
          <Sparkles
            count={14}
            scale={[0.9, 0.5, 0.9]}
            size={3.5}
            speed={0.5}
            color="#ffe27a"
            opacity={0.9}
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
 * Renders the active pair of dice (when a roll is in flight) plus a hidden
 * floor RigidBody. Must be a child of <Physics>.
 */
export function DiceArena({ gameState }: DiceArenaProps) {
  const seq = gameState.lastMove?.seq ?? null;
  const lastRoll = gameState.lastRoll;
  const [active, setActive] = useState<{ d1: number; d2: number; key: number } | null>(null);

  useEffect(() => {
    if (seq == null || !lastRoll) return;
    setActive({ d1: lastRoll[0], d2: lastRoll[1], key: seq });
    const t = window.setTimeout(() => setActive(null), DICE_PHASE_MS);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq]);

  return (
    <>
      {/* Hidden floor — catches the dice. */}
      <RigidBody type="fixed" colliders="cuboid" friction={0.9} restitution={0.25}>
        <mesh position={[0, 0, 0]} visible={false}>
          <boxGeometry args={[20, 0.1, 20]} />
          <meshBasicMaterial />
        </mesh>
      </RigidBody>

      {active && (
        <>
          <Die value={active.d1} spawnX={-1.0} spawnZ={0} rollKey={active.key * 2} />
          <Die value={active.d2} spawnX={1.0} spawnZ={0} rollKey={active.key * 2 + 1} />
        </>
      )}
    </>
  );
}
