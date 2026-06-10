// Phase 45: dice juice — three presentation-only layers on top of the
// Phase 38 replay (which is untouched: same constants, same materials,
// same sampling):
//   1. Mid-air motion trail (drei <Trail>) per die. Mounts with the Die,
//      so it only exists during the roll window; once the die settles the
//      trail's ring buffer fills with the static position and collapses.
//   2. First-impact dust burst — fires at the same instant as the existing
//      tShake timeout (rollMs * FIRST_IMPACT_FRAC), centered by sampling
//      the trajectory at that sim time (TokenLandingFX dust pattern:
//      pre-mounted invisible spheres, one useFrame, zero per-frame alloc).
//   3. Settle squash — a single 120ms y-compress (1 → 0.94 → 1) on the
//      first settled frame sells the die's mass. The die group is split
//      into position-carrier (outer) + quaternion-carrier (inner) so the
//      squash happens along WORLD up regardless of the landed orientation.
//
// Phase 38: trajectory REPLAY of server-recorded rigid-body physics.
//
// Pre-phase-36 dice were per-client randomized Rapier rigid-bodies +
// snap-to-target rotation. Two problems: every viewer saw a different
// trajectory, and the landed face was a snap, not physics.
//
// Phase 36 went the opposite direction: pure deterministic kinematic
// from a uint32 seed. Same trajectory everywhere, but the bounces were
// scripted parabolas, not emergent — felt fake.
//
// Phase 38: REAL rigid-body physics, but on the SERVER. The server
// simulates two dice (cannon-es) into the dice tray with randomized
// initial conditions, records 60Hz pos+quat keyframes, broadcasts the
// recording + the up-face integers to every client. Clients here
// interpolate between keyframes — no client-side simulation, so
// cross-browser fp determinism stops mattering.
//
// Position: linear interpolation between keyframes.
// Orientation: spherical-linear interpolation (THREE.Quaternion.slerp).
// Banner / camera / end-turn timing: derived from trajectory.durationMs
// (see anim.ts and getDiceTotalMs in this file).

import { useFrame } from "@react-three/fiber";
import { Sparkles, Trail } from "@react-three/drei";
import { useEffect, useMemo, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import * as THREE from "three";
import type { DiceTrajectory, GameState } from "./types";
import { clamp01 } from "./anim";
import { IS_WEAK_MOBILE } from "./perf";
import { triggerShake } from "./shake";

import {
  DICE_HOLD_MS as HOLD_MS,
  DICE_PHASE_MS,
  PAD_CENTER_X,
  PAD_CENTER_Z,
} from "./anim";
export { DICE_PHASE_MS };

const DICE_SIZE = 0.46;
// Camera-shake fires at the first impact. We approximate it as a fixed
// fraction of the recorded roll duration, since impact times vary per roll.
const FIRST_IMPACT_FRAC = 0.18;
const SPARKLE_MS = 850;
const FADE_MS = 280;
// Phase 44: raised so the settle flash crosses the bloom threshold — the
// winning face genuinely flares for a beat instead of just tinting.
const SETTLED_GLOW_INTENSITY = 0.85;
// Phase 45: dice-juice constants — settle squash + first-impact dust.
const SETTLE_SQUASH_MS = 120;
const IMPACT_DUST_N = 8;
const IMPACT_DUST_MS = 450;

const FACE_VALUES = [1, 6, 2, 5, 3, 4] as const;
// Local-die-axis → face value (must match server/src/dicephysics.ts FACE_AXES).
const FACE_AXES: Array<{ axis: THREE.Vector3; value: number }> = [
  { axis: new THREE.Vector3(+1, 0, 0), value: 1 },
  { axis: new THREE.Vector3(-1, 0, 0), value: 6 },
  { axis: new THREE.Vector3(0, +1, 0), value: 2 },
  { axis: new THREE.Vector3(0, -1, 0), value: 5 },
  { axis: new THREE.Vector3(0, 0, +1), value: 3 },
  { axis: new THREE.Vector3(0, 0, -1), value: 4 },
];
const MATERIAL_INDEX_FOR_VALUE: Record<number, number> = {
  1: 0, 6: 1, 2: 2, 5: 3, 3: 4, 4: 5,
};

/** Total visible roll-phase duration (rolling + post-landing hold), in ms. */
export function getDiceTotalMs(traj: DiceTrajectory | null | undefined): number {
  if (!traj) return DICE_PHASE_MS;
  return traj.durationMs + HOLD_MS;
}

/** Rolling duration only (no hold). */
export function getDiceRollMs(traj: DiceTrajectory | null | undefined): number {
  if (!traj) return DICE_PHASE_MS - HOLD_MS;
  return traj.durationMs;
}

/** Read whichever local axis points closest to world +Y at the given quat. */
function readUpFace(q: THREE.Quaternion): number {
  let bestVal = 1;
  let bestY = -Infinity;
  const v = new THREE.Vector3();
  for (const f of FACE_AXES) {
    v.copy(f.axis).applyQuaternion(q);
    if (v.y > bestY) {
      bestY = v.y;
      bestVal = f.value;
    }
  }
  return bestVal;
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

// Phase 45 review fix: Die remounts every roll — rasterizing + uploading 6
// fresh 256² canvases per die per roll was steady GPU-memory churn. Textures
// are immutable; build once and share. Materials stay per-Die (each die
// flashes its OWN up-face emissive — sharing materials would glow the same
// face on both dice).
let _pipTextures: THREE.CanvasTexture[] | null = null;
function getPipTextures(): THREE.CanvasTexture[] {
  if (!_pipTextures) _pipTextures = buildPipTextures();
  return _pipTextures;
}

interface DieProps {
  /** Server-broadcast face value. Only used for emissive glow + dev assertion. */
  value: number;
  /** Which die this is — 'A' or 'B'. Selects which fields of each frame to read. */
  which: "A" | "B";
  rollKey: number;
  trajectory: DiceTrajectory;
}

const GLOW_COLOR = new THREE.Color("#ffd23a");

const _pos = new THREE.Vector3();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _qOut = new THREE.Quaternion();

function Die({ value, which, rollKey, trajectory }: DieProps) {
  const groupRef = useRef<THREE.Group>(null);
  // Phase 45 review fix: inner quaternion-carrier (see useFrame comment).
  const quatRef = useRef<THREE.Group>(null);
  const sparkleRef = useRef<THREE.Group>(null);
  const shadowRef = useRef<THREE.Mesh>(null);

  const materials = useMemo(() => {
    const tex = getPipTextures();
    // Phase 44: physical material with clearcoat — casino-acrylic finish.
    // The Lightformer env map slides a long highlight across each face as
    // the die tumbles, which sells the rotation far better than diffuse
    // shading ever did.
    return tex.map(
      (t) =>
        new THREE.MeshPhysicalMaterial({
          map: t,
          roughness: 0.42,
          metalness: 0.04,
          clearcoat: 0.7,
          clearcoatRoughness: 0.22,
          envMapIntensity: 0.9,
          transparent: true,
          opacity: 1,
          emissive: new THREE.Color(0, 0, 0),
          emissiveIntensity: 0,
        }),
    );
  }, []);

  const phase = useRef<{ spawnedAt: number }>({ spawnedAt: 0 });

  const rollMs = trajectory.durationMs;

  // Sample a frame at simulated time `simT` (seconds) into out vars.
  function sampleAt(simT: number, outPos: THREE.Vector3, outQ: THREE.Quaternion) {
    const frames = trajectory.frames;
    const last = frames[frames.length - 1];
    if (simT >= last.t || frames.length < 2) {
      readFrame(last, outPos, outQ);
      return;
    }
    if (simT <= 0) {
      readFrame(frames[0], outPos, outQ);
      return;
    }
    // Binary search for the first frame whose t > simT.
    let lo = 0, hi = frames.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].t <= simT) lo = mid;
      else hi = mid;
    }
    const a = frames[lo];
    const b = frames[hi];
    const dt = b.t - a.t;
    const u = dt > 0 ? (simT - a.t) / dt : 0;
    // Position: linear interpolation.
    if (which === "A") {
      outPos.set(
        a.ax + (b.ax - a.ax) * u,
        a.ay + (b.ay - a.ay) * u,
        a.az + (b.az - a.az) * u,
      );
      _qa.set(a.aqx, a.aqy, a.aqz, a.aqw);
      _qb.set(b.aqx, b.aqy, b.aqz, b.aqw);
    } else {
      outPos.set(
        a.bx + (b.bx - a.bx) * u,
        a.by + (b.by - a.by) * u,
        a.bz + (b.bz - a.bz) * u,
      );
      _qa.set(a.bqx, a.bqy, a.bqz, a.bqw);
      _qb.set(b.bqx, b.bqy, b.bqz, b.bqw);
    }
    // Orientation: slerp.
    outQ.copy(_qa).slerp(_qb, u);
  }

  function readFrame(f: DiceTrajectory["frames"][0], outPos: THREE.Vector3, outQ: THREE.Quaternion) {
    if (which === "A") {
      outPos.set(f.ax, f.ay, f.az);
      outQ.set(f.aqx, f.aqy, f.aqz, f.aqw);
    } else {
      outPos.set(f.bx, f.by, f.bz);
      outQ.set(f.bqx, f.bqy, f.bqz, f.bqw);
    }
  }

  useEffect(() => {
    phase.current.spawnedAt = performance.now();
    for (const m of materials) {
      m.emissive.setRGB(0, 0, 0);
      m.emissiveIntensity = 0;
      m.opacity = 1;
      m.needsUpdate = true;
    }
    const g = groupRef.current;
    if (g) {
      sampleAt(0, _pos, _qOut);
      g.position.copy(_pos);
      g.scale.set(1, 1, 1); // Phase 45: clear any leftover settle squash
      if (quatRef.current) quatRef.current.quaternion.copy(_qOut);
    }
    // Dev sanity: the face our final quat puts up should equal `value`.
    if (import.meta.env.DEV) {
      const fLast = trajectory.frames[trajectory.frames.length - 1];
      _qOut.set(
        which === "A" ? fLast.aqx : fLast.bqx,
        which === "A" ? fLast.aqy : fLast.bqy,
        which === "A" ? fLast.aqz : fLast.bqz,
        which === "A" ? fLast.aqw : fLast.bqw,
      );
      const computed = readUpFace(_qOut);
      if (computed !== value) {
        // eslint-disable-next-line no-console
        console.warn(
          `[DiceArena] up-face mismatch: server says ${value}, client computes ${computed} (die ${which}, roll ${rollKey})`,
        );
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rollKey]);

  // Phase 45: first-impact dust — fires at the same trajectory fraction as
  // the camera shake (DiceArena-level FIRST_IMPACT_FRAC timeout) and samples
  // the die's live position at that instant, so the burst lands wherever
  // this particular recording actually first hits the felt.
  const impactDustRef = useRef<{ startedAt: number; x: number; z: number } | null>(null);
  const impactDustMeshes = useRef<THREE.Mesh[]>([]);
  useEffect(() => {
    impactDustRef.current = null;
    const t = window.setTimeout(() => {
      const g = groupRef.current;
      if (g) {
        impactDustRef.current = {
          startedAt: performance.now(),
          x: g.position.x,
          z: g.position.z,
        };
      }
    }, Math.round(rollMs * FIRST_IMPACT_FRAC));
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rollKey]);

  useFrame(() => {
    const g = groupRef.current;
    const ph = phase.current;
    if (!g || ph.spawnedAt === 0) return;

    const tMs = performance.now() - ph.spawnedAt;
    const tClampedMs = Math.min(tMs, rollMs);
    const simT = (tClampedMs / 1000); // seconds since start
    sampleAt(simT, _pos, _qOut);
    g.position.copy(_pos);
    // Phase 45 review fix: the replayed rotation lives on the INNER group so
    // the settle squash (outer group scale) acts along WORLD up. Object3D
    // composes T·R·S — scale on the same node as the quaternion would squash
    // the die's local axis instead (wrong axis on 4 of 6 landed faces).
    if (quatRef.current) quatRef.current.quaternion.copy(_qOut);

    // Contact shadow
    if (shadowRef.current) {
      shadowRef.current.position.x = _pos.x;
      shadowRef.current.position.z = _pos.z;
      const h = Math.max(0, _pos.y - DICE_SIZE / 2);
      const s = 1 + Math.min(h, 4) * 0.18;
      shadowRef.current.scale.set(s, s, 1);
      const mat = shadowRef.current.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.45 * Math.max(0, 1 - h * 0.18);
    }

    // Settled glow + fade
    if (tMs >= rollMs) {
      const sinceLanding = tMs - rollMs;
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
      // Phase 45: settle squash — one 120ms y-compress along WORLD up the
      // instant the recording ends. Sells the die's mass; the replayed
      // orientation is untouched (scale only).
      if (sinceLanding < SETTLE_SQUASH_MS) {
        const sq = Math.sin((sinceLanding / SETTLE_SQUASH_MS) * Math.PI);
        g.scale.set(1 + sq * 0.05, 1 - sq * 0.07, 1 + sq * 0.05);
      } else if (g.scale.y !== 1) {
        g.scale.set(1, 1, 1);
      }
      const fadeStart = HOLD_MS - FADE_MS;
      if (sinceLanding >= fadeStart) {
        const f = clamp01((sinceLanding - fadeStart) / FADE_MS);
        for (const m of materials) m.opacity = 1 - f;
      }
    }

    // Phase 45: impact dust burst — pre-mounted meshes, zero allocation.
    const dust = impactDustRef.current;
    const nowAbs = performance.now();
    for (let i = 0; i < impactDustMeshes.current.length; i++) {
      const m = impactDustMeshes.current[i];
      if (!m) continue;
      if (!dust) { m.visible = false; continue; }
      const age = nowAbs - dust.startedAt;
      if (age >= IMPACT_DUST_MS) { m.visible = false; continue; }
      m.visible = true;
      const t01 = age / IMPACT_DUST_MS;
      const angle = (i / IMPACT_DUST_N) * Math.PI * 2;
      const radius = 0.12 + t01 * 0.5;
      m.position.set(
        dust.x + Math.cos(angle) * radius,
        0.05 + t01 * 0.12,
        dust.z + Math.sin(angle) * radius,
      );
      const s = 0.05 * (1 - t01 * 0.6);
      m.scale.set(s, s, s);
      (m.material as THREE.MeshBasicMaterial).opacity = 0.6 * (1 - t01);
    }
  });

  const [showSparkles, setShowSparkles] = useState(false);
  // Phase 45 review fix: Trail unmounts at settle — meshline's setPoints
  // rebuilds arrays every frame it is mounted, so don't pay for it during
  // the post-landing hold where it contributes nothing.
  const [trailOn, setTrailOn] = useState(true);
  useEffect(() => {
    setShowSparkles(false);
    setTrailOn(true);
    const t1 = window.setTimeout(() => {
      setShowSparkles(true);
      setTrailOn(false);
    }, rollMs);
    const t2 = window.setTimeout(() => setShowSparkles(false), rollMs + SPARKLE_MS);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [rollKey, rollMs]);

  // Spawn anchor (used while the trajectory hasn't taken over yet).
  const spawnX = which === "A" ? PAD_CENTER_X - 0.6 : PAD_CENTER_X + 0.6;

  return (
    <>
      {/* Phase 45: mid-air motion trail. interval=2 halves meshline's
          per-frame array rebuild with no visible difference on a fast die;
          unmounted at settle (trailOn). Cast: MutableRefObject is invariant
          in T, but a Group IS an Object3D at runtime. */}
      {trailOn && !IS_WEAK_MOBILE && (
        <Trail
          width={0.4}
          length={3.5}
          color="#fff3d6"
          decay={1.8}
          interval={2}
          attenuation={(w) => w * w}
          target={groupRef as unknown as MutableRefObject<THREE.Object3D>}
        />
      )}

      {/* Phase 45 review fix: outer = position + squash scale (world frame),
          inner = replayed quaternion. */}
      <group ref={groupRef}>
        <group ref={quatRef}>
          <mesh castShadow receiveShadow>
            <boxGeometry args={[DICE_SIZE, DICE_SIZE, DICE_SIZE]} />
            {materials.map((m, i) => (
              <primitive key={i} object={m} attach={`material-${i}`} />
            ))}
          </mesh>
        </group>
      </group>

      <mesh
        ref={shadowRef}
        position={[spawnX, 0.012, PAD_CENTER_Z]}
        rotation={[-Math.PI / 2, 0, 0]}
        renderOrder={2}
      >
        <circleGeometry args={[DICE_SIZE * 0.55, 24]} />
        <meshBasicMaterial color="#000000" transparent opacity={0.0} depthWrite={false} />
      </mesh>

      {/* Phase 45: pre-mounted impact-dust pool (TokenLandingFX pattern). */}
      {Array.from({ length: IMPACT_DUST_N }).map((_, i) => (
        <mesh
          key={`impact-dust-${i}`}
          ref={(el) => { if (el) impactDustMeshes.current[i] = el; }}
          visible={false}
        >
          <sphereGeometry args={[1, 8, 8]} />
          <meshBasicMaterial color="#efe6cf" transparent opacity={0} depthWrite={false} />
        </mesh>
      ))}

      {showSparkles && (
        <group ref={sparkleRef} position={[spawnX, DICE_SIZE / 2 + 0.4, PAD_CENTER_Z]}>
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
 * Renders the active pair of dice when a roll is in flight (Phase 38).
 * The trajectory is server-recorded; we just interpolate keyframes here.
 */
export function DiceArena({ gameState }: DiceArenaProps) {
  const seq = gameState.lastMove?.seq ?? null;
  const lastRoll = gameState.lastRoll;
  const trajectory = gameState.lastMove?.trajectory ?? null;
  const [active, setActive] = useState<{
    d1: number;
    d2: number;
    trajectory: DiceTrajectory;
    key: number;
  } | null>(null);

  useEffect(() => {
    if (seq == null || !lastRoll || !trajectory) return;
    setActive({ d1: lastRoll[0], d2: lastRoll[1], trajectory, key: seq });

    const totalMs = trajectory.durationMs + HOLD_MS;
    // Phase 44: impact weight scales with the roll — a boxcars lands with
    // noticeably more table-thump than snake eyes. Range ≈ 0.89..1.34.
    const total = lastRoll[0] + lastRoll[1];
    const tShake = window.setTimeout(
      () => triggerShake(Math.min(1.35, 0.8 + total * 0.045)),
      Math.round(trajectory.durationMs * FIRST_IMPACT_FRAC),
    );
    const t = window.setTimeout(() => setActive(null), totalMs);
    return () => {
      window.clearTimeout(t);
      window.clearTimeout(tShake);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq]);

  if (!active) return null;
  return (
    <>
      <Die
        value={active.d1}
        which="A"
        rollKey={active.key * 2}
        trajectory={active.trajectory}
      />
      <Die
        value={active.d2}
        which="B"
        rollKey={active.key * 2 + 1}
        trajectory={active.trajectory}
      />
    </>
  );
}
