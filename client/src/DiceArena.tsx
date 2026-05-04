// Phase 4: physics-based 3D dice. Replaces HUD numbers.
//
// Phase 11 fix: the floor RigidBody used to live here as an INVISIBLE mesh,
// which silently failed to register a cuboid collider in newer @react-three/
// rapier versions — dice fell through. The fixed felt base in <Board /> now
// IS the floor, so this module no longer needs its own floor.
//
// Roll lifecycle (per `lastMove.seq`):
//   1. Spawn two dynamic RigidBodies at SPAWN_Y above the board, apply random
//      impulse + torque. Physics runs for ROLL_MS.
//   2. SNAP: read each die's current orientation, compute the smallest
//      rotation that brings the SERVER-rolled face up, slerp over SNAP_MS.
//   3. HOLD: keep the dice frozen on the snapped value for HOLD_MS.
//   4. DESPAWN: unmount.
//
// Phase 12 dramatic-roll pass:
//   - Bigger initial impulse + spin so the dice tumble visibly across the
//     felt instead of plopping down.
//   - SNAP_MS doubled (150 → 300) so the server-correction is visible.
//   - Settled-dice glow holds at a higher emissive level for the entire
//     HOLD window (was a brief 400ms flash) so the user can see the value.
//   - On dice-spawn, schedule a camera-shake trigger ~330ms later (when
//     they'd impact the felt). CameraFocus consumes this via the shake module.

import { RigidBody, type RapierRigidBody } from "@react-three/rapier";
import { useFrame } from "@react-three/fiber";
import { Sparkles } from "@react-three/drei";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { GameState } from "./types";
import { clamp01 } from "./anim";
import { triggerShake } from "./shake";

const DICE_SIZE = 0.42;
const SPAWN_Y = 4.6;
const ROLL_MS = 1300;
const SNAP_MS = 300;
const HOLD_MS = 800;
const SPARKLE_MS = 750;
const FADE_MS = 240;
export const DICE_PHASE_MS = ROLL_MS + SNAP_MS + HOLD_MS;

// When (after spawn) the dice are expected to first impact the felt — used to
// schedule a camera shake. Empirically dice fall ~SPAWN_Y in ~330ms with
// gravity 9.81 (sqrt(2*4.6/9.81) ≈ 0.97s; but with our initial impulses they
// touch sooner). A bit of fudge is fine — the shake is a feel-good thing.
const FIRST_IMPACT_MS = 380;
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
  value: number;
  spawnX: number;
  spawnZ: number;
  rollKey: number;
}

const GLOW_COLOR = new THREE.Color("#ffd23a");

function Die({ value, spawnX, spawnZ, rollKey }: DieProps) {
  const bodyRef = useRef<RapierRigidBody>(null);
  const sparkleRef = useRef<THREE.Group>(null);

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

    // Phase 12: ~3× the impulse + ~5× the spin of phase 11 — visible tumble.
    body.applyImpulse(
      {
        x: (Math.random() - 0.5) * 1.1,
        y: -0.05,
        z: (Math.random() - 0.5) * 1.1,
      },
      true,
    );
    body.applyTorqueImpulse(
      {
        x: (Math.random() - 0.5) * 0.30,
        y: (Math.random() - 0.5) * 0.30,
        z: (Math.random() - 0.5) * 0.30,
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

      // Phase 12: hold a strong sustained glow on the up face for the entire
      // HOLD window, with a brief brighter flash at the start.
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

  return (
    <>
      <RigidBody
        ref={bodyRef}
        type="dynamic"
        colliders="cuboid"
        position={[spawnX, SPAWN_Y, spawnZ]}
        restitution={0.45}
        friction={0.85}
        linearDamping={0.18}
        angularDamping={0.40}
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
 * Must be a child of <Physics>.
 */
export function DiceArena({ gameState }: DiceArenaProps) {
  const seq = gameState.lastMove?.seq ?? null;
  const lastRoll = gameState.lastRoll;
  const [active, setActive] = useState<{ d1: number; d2: number; key: number } | null>(null);

  useEffect(() => {
    if (seq == null || !lastRoll) return;
    setActive({ d1: lastRoll[0], d2: lastRoll[1], key: seq });
    // Phase 12: schedule a camera shake at the expected first impact.
    const tShake = window.setTimeout(() => triggerShake(1.0), FIRST_IMPACT_MS);
    const t = window.setTimeout(() => setActive(null), DICE_PHASE_MS);
    return () => {
      window.clearTimeout(t);
      window.clearTimeout(tShake);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq]);

  if (!active) return null;
  return (
    <>
      <Die value={active.d1} spawnX={-1.0} spawnZ={0} rollKey={active.key * 2} />
      <Die value={active.d2} spawnX={1.0} spawnZ={0} rollKey={active.key * 2 + 1} />
    </>
  );
}
