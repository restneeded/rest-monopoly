// Phase 4: physics-based 3D dice. Replaces the HTML dice numbers in the HUD.
//
// Roll lifecycle (per `lastMove.seq`):
//   1. Spawn two dynamic RigidBodies at ~3.5u above the board, apply random
//      impulse + torque. Physics runs for ROLL_MS.
//   2. SNAP: read each die's current orientation, compute the smallest
//      rotation that brings the SERVER-rolled face up, slerp over SNAP_MS.
//      Halt linear/angular velocity for the duration. Server is authoritative;
//      the visual just settles cleanly to the truth.
//   3. HOLD: keep the dice frozen on the snapped value for HOLD_MS.
//   4. DESPAWN: unmount.
//
// DICE_PHASE_MS is exported so Tokens.tsx and App.tsx can wait for it before
// kicking off the per-tile hop and the end-turn timer.

import { RigidBody, type RapierRigidBody } from "@react-three/rapier";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { GameState } from "./types";

const DICE_SIZE = 0.42;
const SPAWN_Y = 3.5;
const ROLL_MS = 1200;
const SNAP_MS = 150;
const HOLD_MS = 700;
export const DICE_PHASE_MS = ROLL_MS + SNAP_MS + HOLD_MS; // ~2050ms

// boxGeometry materials index: [+X, -X, +Y, -Y, +Z, -Z]
// Standard die: opposite faces sum to 7 → values [1, 6, 2, 5, 3, 4].
const FACE_VALUES = [1, 6, 2, 5, 3, 4] as const;
const FACE_DIR_FOR_VALUE: Record<number, THREE.Vector3> = {
  1: new THREE.Vector3(1, 0, 0),
  6: new THREE.Vector3(-1, 0, 0),
  2: new THREE.Vector3(0, 1, 0),
  5: new THREE.Vector3(0, -1, 0),
  3: new THREE.Vector3(0, 0, 1),
  4: new THREE.Vector3(0, 0, -1),
};

// Build six CanvasTexture pip patterns once per process.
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
    // Slightly off-white background w/ soft inner border.
    ctx.fillStyle = "#fafafa";
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.strokeStyle = "#cfcfcf";
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, SIZE - 16, SIZE - 16);
    // Pips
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
  spawnX: number;    // base X position on spawn (jittered)
  spawnZ: number;    // base Z
  rollKey: number;   // changes each roll → re-arm effect
}

function Die({ value, spawnX, spawnZ, rollKey }: DieProps) {
  const bodyRef = useRef<RapierRigidBody>(null);

  // Per-die materials are cheap to share across instances, but make a fresh
  // set per die so we can tweak emissive on the up-face later if we want.
  const materials = useMemo(() => {
    const tex = buildPipTextures();
    return tex.map(
      (t) =>
        new THREE.MeshStandardMaterial({
          map: t,
          roughness: 0.45,
          metalness: 0.05,
        }),
    );
  }, []);

  const phase = useRef<{
    spawnedAt: number;
    snapStarted: boolean;
    snapStartQuat: THREE.Quaternion | null;
    targetQuat: THREE.Quaternion | null;
    snapStartT: number;
  }>({
    spawnedAt: 0,
    snapStarted: false,
    snapStartQuat: null,
    targetQuat: null,
    snapStartT: 0,
  });

  // Re-arm on each new rollKey: random spawn jitter + impulses.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;

    const jitterX = (Math.random() - 0.5) * 0.7;
    const jitterZ = (Math.random() - 0.5) * 0.7;

    body.setTranslation({ x: spawnX + jitterX, y: SPAWN_Y, z: spawnZ + jitterZ }, true);
    // Random initial orientation.
    const eul = new THREE.Euler(
      Math.random() * Math.PI * 2,
      Math.random() * Math.PI * 2,
      Math.random() * Math.PI * 2,
    );
    const q = new THREE.Quaternion().setFromEuler(eul);
    body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);

    // Impulse: a soft toss with downward bias plus random horizontal nudge.
    body.applyImpulse(
      {
        x: (Math.random() - 0.5) * 0.35,
        y: -0.1,
        z: (Math.random() - 0.5) * 0.35,
      },
      true,
    );
    // Spin.
    body.applyTorqueImpulse(
      {
        x: (Math.random() - 0.5) * 0.06,
        y: (Math.random() - 0.5) * 0.06,
        z: (Math.random() - 0.5) * 0.06,
      },
      true,
    );

    phase.current = {
      spawnedAt: performance.now(),
      snapStarted: false,
      snapStartQuat: null,
      targetQuat: null,
      snapStartT: 0,
    };
  }, [rollKey, spawnX, spawnZ]);

  useFrame(() => {
    const body = bodyRef.current;
    const ph = phase.current;
    if (!body || ph.spawnedAt === 0) return;

    const elapsed = performance.now() - ph.spawnedAt;

    if (elapsed < ROLL_MS) {
      // Free physics roll. Don't touch the body.
      return;
    }

    // Snap kickoff.
    if (!ph.snapStarted) {
      ph.snapStarted = true;
      const r = body.rotation();
      const cur = new THREE.Quaternion(r.x, r.y, r.z, r.w);
      ph.snapStartQuat = cur.clone();
      // Find the local-axis direction of the target face, transform by the
      // current rotation, then compute the rotation that brings it to +Y.
      const localFaceDir = FACE_DIR_FOR_VALUE[value].clone();
      const worldFaceDir = localFaceDir.clone().applyQuaternion(cur).normalize();
      const correction = new THREE.Quaternion().setFromUnitVectors(
        worldFaceDir,
        new THREE.Vector3(0, 1, 0),
      );
      ph.targetQuat = correction.clone().multiply(cur);
      ph.snapStartT = performance.now();
      // Halt motion so the body holds still for the slerp + hold phases.
      body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }

    // Slerp + hold: every frame, drive rotation toward target and zero velocity.
    if (ph.snapStartQuat && ph.targetQuat) {
      const sinceSnap = performance.now() - ph.snapStartT;
      const t = Math.min(1, sinceSnap / SNAP_MS);
      const q = ph.snapStartQuat.clone().slerp(ph.targetQuat, t);
      body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
      // Pin altitude so gravity doesn't pull the die through the floor over the hold.
      const pos = body.translation();
      const minY = DICE_SIZE / 2 + 0.05;
      body.setTranslation({ x: pos.x, y: Math.max(pos.y, minY), z: pos.z }, true);
      body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
  });

  return (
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
      {/* Hidden floor — catches the dice. Top at y=0.05 to match tile surface. */}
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
