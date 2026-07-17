// Phase 55b → Phase 59 overhaul: Rent Gulag — the 3D arena renderer. The SOLE
// three/r3f importer in the duel module → the lazy chunk that only downloads when
// a duel actually starts (DuelLayer React.lazy-loads this behind <Suspense>, and
// Phase 59 wraps it in a DuelErrorBoundary so a throw here can't white-screen).
//
// ───────────────────────────────────────────────────────────────────────────
// WHAT THIS RENDERS (Phase 59 Soviet-industrial overhaul)
// ───────────────────────────────────────────────────────────────────────────
// A full-screen fixed <Canvas> OVERLAY above the board canvas (board zIndex 0;
// this zIndex 1; the 2D HUD/Controls paint above). It composes:
//   • the night backdrop + fog + drifting dust  → ./duelAtmosphere
//   • the prison-yard lighting rig (moonlight + amber floods) → ./duelLighting
//   • the textured arena shell + guard towers + fence + drum/crate cover +
//     bunker + ground scatter, all keyed to the sim's collision AABBs
//                                                  → ./duelSetPieces (GulagArena)
//   • two team-tinted fighter avatars (GLB humanoid w/ capsule fallback) +
//     fake contact shadow, muzzle flash, tracer, and impact flashes.
//
// Geometry that MATTERS for collision (floor plane, perimeter bound, cover/
// platform AABBs) is still derived 1:1 from the sim inside duelArena, so what you
// SEE is what you COLLIDE with; the rest is cosmetic dressing.
//
// CAMERA / KILL-CAM / SHAKE: unchanged from Phase 57 (first-person for the self
// combatant, auto-orbit spectator, hero-orbit kill-cam, per-frame shake).
//
// GFX_TIER: low → flat unlit shell, no fog/cones/scatter, dpr 1, no shadows.
//           medium → textured PBR + amber floods + chain-link + dust + plain
//           shadows. high → + razor wire + ground scatter + soft shadows + a
//           sweeping searchlight + denser cones. NO postFX composer at any tier
//           (the overlay keeps the whole frame budget — the board is paused).
// ───────────────────────────────────────────────────────────────────────────

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useAnimations } from "@react-three/drei";
import * as THREE from "three";
import type { DuelChildProps } from "./DuelLayer";
import type { DuelClientState, RenderFighter } from "./useDuel";
import { ROLE_ORDER, type DuelRole } from "./duel-sim";
import { gfxDprMax, type GfxTier } from "./perf";
import { duelShakeEnvelope } from "./duelShake";
import { duelRecoilEnvelope, triggerDuelRecoil } from "./duelRecoil";
import { isDuelAds } from "./duelAds";
import { useFighterModel, useRifleModel } from "./duelAssets";
import { ARENA_PALETTE, TEAM_ACCENT, TEAM_TINT } from "./duelArena";
import { GulagArena } from "./duelSetPieces";
import { DuelLights } from "./duelLighting";
import { DuelAtmosphere } from "./duelAtmosphere";
import { DuelPostFX } from "./DuelPostFX";
import { DuelEnvironment } from "./duelEnvMap";
import { DuelViewmodel } from "./duelViewmodel";
import { DuelParticles } from "./duelParticles";

// ─────────────────────────────────────────────────────────────────────────────
// VISUAL CONSTANTS (presentation only — never fed to the sim, so duplicating the
// avatar dimensions here can't cause desync).
// ─────────────────────────────────────────────────────────────────────────────
const EYE_HEIGHT = 1.6;
const CAPSULE_RADIUS = 0.4;
const CAPSULE_HEIGHT = 1.8;
const HEAD_RADIUS = 0.18;
const MUZZLE_MS = 80;
const HAND_LOCAL: [number, number, number] = [0.26, EYE_HEIGHT * 0.82, -0.32];
const BARREL_LOCAL: [number, number, number] = [0.26, EYE_HEIGHT * 0.82, -0.72];

export type DuelSceneProps = DuelChildProps;

// ─────────────────────────────────────────────────────────────────────────────
// CAPSULE FIGHTER — the Suspense FALLBACK body (shown while a GLB streams or if
// it never ships). Team-tinted capsule + head + stub weapon. Dead → slump + dim.
// ─────────────────────────────────────────────────────────────────────────────
function CapsuleFighter({ f, tier }: { f: RenderFighter; tier: GfxTier }) {
  const tint = TEAM_TINT[f.role];
  const accent = TEAM_ACCENT[f.role];
  const shadows = tier !== "low";
  const bodyH = EYE_HEIGHT;
  const headCenterY = CAPSULE_HEIGHT - HEAD_RADIUS;
  const dead = !f.alive;
  const mat = (color: string, emissive?: string, ei = 0): JSX.Element =>
    tier === "low" ? (
      <meshBasicMaterial color={color} />
    ) : (
      <meshStandardMaterial color={color} metalness={0.1} roughness={0.6} emissive={emissive ?? "#000"} emissiveIntensity={emissive ? ei : 0} />
    );
  return (
    <group rotation={dead ? [Math.PI / 2.2, 0, 0] : [0, 0, 0]} position={dead ? [0, 0.2, 0] : [0, 0, 0]}>
      <mesh position={[0, bodyH / 2, 0]} castShadow={shadows} receiveShadow={false}>
        <capsuleGeometry args={[CAPSULE_RADIUS, Math.max(0.1, bodyH - CAPSULE_RADIUS * 2), 6, 12]} />
        {mat(tint, tint, dead ? 0 : 0.12)}
      </mesh>
      <mesh position={[0, headCenterY, 0]} castShadow={shadows}>
        <sphereGeometry args={[HEAD_RADIUS * 1.4, 12, 10]} />
        {mat(accent)}
      </mesh>
      <mesh position={HAND_LOCAL} castShadow={shadows}>
        <boxGeometry args={[0.12, 0.12, 0.7]} />
        {mat("#1d2129")}
      </mesh>
    </group>
  );
}

function RifleProp() {
  const rifle = useRifleModel();
  return (
    <group position={HAND_LOCAL} rotation={[0, Math.PI, 0]}>
      <primitive object={rifle} />
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// GLB FIGHTER — the real humanoid: clone + team-tint (duelAssets), play idle/run
// (and a fire one-shot if the rig has one), parent the rifle, add a contact-
// shadow blob + team ground ring.
// ─────────────────────────────────────────────────────────────────────────────
function GltfFighter({ f, tier }: { f: RenderFighter; tier: GfxTier }) {
  const { object, animations } = useFighterModel(f.role);
  const groupRef = useRef<THREE.Group>(null);
  const { actions, names } = useAnimations(animations, groupRef);

  const clipNames = useMemo(() => {
    const find = (...needles: string[]) => names.find((n) => needles.some((q) => n.toLowerCase().includes(q))) ?? null;
    return { idle: find("idle", "stand"), run: find("run", "walk", "jog"), fire: find("shoot", "fire", "attack", "punch") };
  }, [names]);

  const [moving, setMoving] = useState(false);
  const lastXZ = useRef<{ x: number; z: number } | null>(null);
  useFrame((_, dt) => {
    const prev = lastXZ.current;
    lastXZ.current = { x: f.x, z: f.z };
    if (!prev || dt <= 0) return;
    const speed = Math.hypot(f.x - prev.x, f.z - prev.z) / dt;
    setMoving((m) => (m ? speed > 0.5 : speed > 1.2));
  });

  const dead = !f.alive;
  useEffect(() => {
    if (dead) {
      Object.values(actions).forEach((a) => a?.fadeOut(0.2));
      return;
    }
    const want = moving && clipNames.run ? clipNames.run : clipNames.idle;
    if (!want) return;
    const next = actions[want];
    if (!next) return;
    next.reset().fadeIn(0.18).play();
    return () => {
      next.fadeOut(0.18);
    };
  }, [actions, clipNames.idle, clipNames.run, moving, dead]);

  useEffect(() => {
    if (!f.firing || dead) return;
    const fire = clipNames.fire ? actions[clipNames.fire] : null;
    if (!fire) return;
    fire.reset();
    fire.setLoop(THREE.LoopOnce, 1);
    fire.clampWhenFinished = true;
    fire.fadeIn(0.04).play();
  }, [f.firing, dead, actions, clipNames.fire]);

  return (
    <group ref={groupRef} rotation={dead ? [Math.PI / 2.2, 0, 0] : [0, 0, 0]} position={dead ? [0, 0.2, 0] : [0, 0, 0]}>
      <primitive object={object} />
      <Suspense fallback={null}>
        <RifleProp />
      </Suspense>
      {tier !== "low" && !dead && (
        <mesh position={[0, 0.03, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[CAPSULE_RADIUS * 0.9, CAPSULE_RADIUS * 1.3, 32]} />
          <meshBasicMaterial color={TEAM_ACCENT[f.role]} transparent opacity={0.55} side={THREE.DoubleSide} toneMapped={false} depthWrite={false} />
        </mesh>
      )}
    </group>
  );
}

/** A soft dark blob under a fighter — a fake contact shadow that grounds them on
 *  every tier (real shadows are off on low, and even on high a blob reads under
 *  the harsh floods). Rendered at the Fighter level (not inside the slump group)
 *  so a dead fighter's shadow stays flat on the concrete during the kill-cam. */
function ContactShadow({ opacity = 0.38 }: { opacity?: number }) {
  return (
    <mesh position={[0, 0.02, 0]} rotation={[-Math.PI / 2, 0, 0]}>
      <circleGeometry args={[CAPSULE_RADIUS * 1.5, 20]} />
      <meshBasicMaterial color="#000000" transparent opacity={opacity} depthWrite={false} />
    </mesh>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// FIGHTER — position + orient the body, swap GLB behind Suspense, render muzzle.
// ─────────────────────────────────────────────────────────────────────────────
function Fighter({ f, tier }: { f: RenderFighter; tier: GfxTier }) {
  const rotY = f.yaw + Math.PI; // model forward is -Z; yaw 0 must look +Z
  return (
    <group position={[f.x, f.y, f.z]} rotation={[0, rotY, 0]}>
      {/* Contact shadow lives here (yaw-only group) so it stays flat on the floor
          even when the body slumps on death. Dimmer for a corpse. */}
      <ContactShadow opacity={f.alive ? 0.38 : 0.22} />
      <Suspense fallback={<CapsuleFighter f={f} tier={tier} />}>
        <GltfFighter f={f} tier={tier} />
      </Suspense>
      <MuzzleFlash f={f} tier={tier} />
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// MUZZLE FLASH — emissive billboard at the barrel tip + (high) a brief point-
// light, decayed over MUZZLE_MS off the snapshot's per-fighter `firing` edge.
// ─────────────────────────────────────────────────────────────────────────────
function MuzzleFlash({ f, tier }: { f: RenderFighter; tier: GfxTier }) {
  const ref = useRef<THREE.Group>(null);
  const matRef = useRef<THREE.MeshBasicMaterial>(null);
  const lightRef = useRef<THREE.PointLight>(null);
  const firedAt = useRef<number>(-1);
  const lastFiring = useRef<boolean>(false);
  const highTier = tier === "high";

  useEffect(() => {
    if (f.firing && f.alive && !lastFiring.current) {
      firedAt.current = typeof performance !== "undefined" ? performance.now() : Date.now();
    }
    lastFiring.current = f.firing && f.alive;
  }, [f.firing, f.alive]);

  useFrame(() => {
    const g = ref.current;
    if (!g) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const age = firedAt.current < 0 ? Infinity : now - firedAt.current;
    if (age >= MUZZLE_MS) {
      if (g.visible) g.visible = false;
      if (lightRef.current) lightRef.current.intensity = 0;
      return;
    }
    const k = 1 - age / MUZZLE_MS;
    g.visible = true;
    const s = 0.16 * (0.7 + 0.5 * k) * (0.85 + Math.random() * 0.3);
    g.scale.setScalar(s);
    if (matRef.current) matRef.current.opacity = k;
    // Physical-unit (candela) muzzle flash light — 60 was legacy-scale and barely
    // registered under physically-correct lighting; a few hundred cd pops a warm
    // flash on the hands/face/cover for its ~80ms life.
    if (lightRef.current) lightRef.current.intensity = highTier ? 320 * k : 0;
  });

  return (
    <group ref={ref} position={BARREL_LOCAL} visible={false}>
      <mesh>
        <sphereGeometry args={[1, 8, 6]} />
        <meshBasicMaterial ref={matRef} color="#fff1b0" transparent opacity={0} toneMapped={false} depthWrite={false} />
      </mesh>
      {highTier && <pointLight ref={lightRef} color="#ffd98a" intensity={0} distance={7} decay={2} />}
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// TRACER — a thin glowing line from a firing fighter's muzzle along its aim out
// to weapon range, faded over the muzzle window.
// ─────────────────────────────────────────────────────────────────────────────
const TRACER_LEN = 40;
function Tracer({ f }: { f: RenderFighter }) {
  const matRef = useRef<THREE.MeshBasicMaterial>(null);
  const firedAt = useRef<number>(typeof performance !== "undefined" ? performance.now() : Date.now());
  // A thin tapered additive cylinder along the aim — reads as a glowing bolt with
  // girth (a plain <line> is a hairline 1px and looks weak). Geometry is the unit
  // cylinder (height along +Y); we orient it with a quaternion and place it at the
  // shot midpoint, so nothing rebuilds per frame.
  const { pos, quat } = useMemo(() => {
    const ox = f.x;
    const oy = f.y + EYE_HEIGHT;
    const oz = f.z;
    const cp = Math.cos(f.pitch);
    const dir = new THREE.Vector3(Math.sin(f.yaw) * cp, Math.sin(f.pitch), Math.cos(f.yaw) * cp);
    if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
    dir.normalize();
    const mid = new THREE.Vector3(ox, oy, oz).addScaledVector(dir, TRACER_LEN / 2);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    return { pos: mid.toArray() as [number, number, number], quat: q };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.x, f.z, f.y, f.yaw, f.pitch]);
  useFrame(() => {
    if (!matRef.current) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const k = Math.max(0, 1 - (now - firedAt.current) / MUZZLE_MS);
    matRef.current.opacity = 0.85 * k;
  });
  return (
    <mesh position={pos} quaternion={quat}>
      <cylinderGeometry args={[0.05, 0.02, TRACER_LEN, 5, 1, true]} />
      <meshBasicMaterial
        ref={matRef}
        color={TEAM_ACCENT[f.role]}
        transparent
        opacity={0.85}
        toneMapped={false}
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </mesh>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// IMPACT FLASHES — a brief additive pop at a fighter who was just HIT (read off
// the hook's feed). Cheap juice; high/medium only.
// ─────────────────────────────────────────────────────────────────────────────
function ImpactFlashes({ duel }: { duel: DuelClientState }) {
  // Most-recent hit per target, with the arrival timestamp.
  const recent = useMemo(() => {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const byTarget: Partial<Record<DuelRole, number>> = {};
    for (const e of duel.feed) if (e.kind === "hit" && now - e.at < 180) byTarget[e.target] = e.at;
    return byTarget;
  }, [duel.feed]);
  return (
    <>
      {ROLE_ORDER.map((role) => {
        const at = recent[role];
        if (at == null) return null;
        const f = duel.fighters[role];
        return <Spark key={`${role}-${at}`} x={f.x} y={f.y + 1.0} z={f.z} bornAt={at} />;
      })}
    </>
  );
}
function Spark({ x, y, z, bornAt }: { x: number; y: number; z: number; bornAt: number }) {
  const ref = useRef<THREE.Mesh>(null);
  const matRef = useRef<THREE.MeshBasicMaterial>(null);
  const LIFE = 160;
  useFrame(() => {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const k = Math.max(0, 1 - (now - bornAt) / LIFE);
    if (ref.current) ref.current.scale.setScalar(0.15 + (1 - k) * 0.5);
    if (matRef.current) matRef.current.opacity = k * 0.9;
  });
  return (
    <mesh ref={ref} position={[x, y, z]}>
      <sphereGeometry args={[1, 8, 6]} />
      <meshBasicMaterial ref={matRef} color="#ffd27a" transparent opacity={0.9} depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
    </mesh>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// CAMERA RIG — first-person (combatant) / auto-orbit (spectator) / hero-orbit
// kill-cam + per-frame shake. (Unchanged from Phase 57.)
// ─────────────────────────────────────────────────────────────────────────────
const SHAKE_TIER_SCALE: Record<GfxTier, number> = { low: 0.4, medium: 0.75, high: 1 };
const SHAKE_MAX_OFFSET = 0.32;
/** Zoomed FOV while aiming down sights (combatant base is 75 → ~1.5x zoom). */
const ADS_FOV = 48;

function CameraRig({ duel, tier }: { duel: DuelClientState; tier: GfxTier }) {
  const { camera } = useThree();
  const orbitT = useRef(0);
  const killOrbitT = useRef(0);
  const killBlend = useRef(0);
  const tmpTarget = useRef(new THREE.Vector3());
  const tmpPos = useRef(new THREE.Vector3());
  const killPos = useRef(new THREE.Vector3());
  const killTarget = useRef(new THREE.Vector3());
  // Phase 60 FPS feel: self-fire edge → recoil; walk bob; FOV punch.
  const selfFiringPrev = useRef(false);
  const bobPhase = useRef(0);
  const baseFov = useRef(0);
  const adsBlend = useRef(0); // 0 = hip, 1 = fully aimed (smoothed)
  const lastX = useRef<number | null>(null);
  const lastZ = useRef<number | null>(null);

  useFrame((_, dt) => {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const role = duel.role;
    const half = duel.arena.half;
    const a = duel.fighters.lander;
    const b = duel.fighters.owner;
    const combatant = role === "lander" || role === "owner";
    const rec = duelRecoilEnvelope(now);

    let snapPos = false;
    if (combatant) {
      const self = duel.fighters[role];
      const cp = Math.cos(self.pitch);
      const dx = Math.sin(self.yaw) * cp;
      const dy = Math.sin(self.pitch);
      const dz = Math.cos(self.yaw) * cp;
      tmpPos.current.set(self.x, self.y + EYE_HEIGHT, self.z);
      tmpTarget.current.set(self.x + dx, self.y + EYE_HEIGHT + dy, self.z + dz);
      snapPos = true;

      // Self-fire rising edge → recoil kick.
      if (self.firing && self.alive && !selfFiringPrev.current) triggerDuelRecoil(1);
      selfFiringPrev.current = self.firing && self.alive;

      // Walk bob, scaled by horizontal speed (right vector on XZ = (cos yaw,-sin yaw)).
      const px = lastX.current;
      const pz = lastZ.current;
      lastX.current = self.x;
      lastZ.current = self.z;
      const spd = px === null ? 0 : Math.min(1, Math.hypot(self.x - px, self.z - (pz as number)) / Math.max(dt, 0.001) / 5);
      bobPhase.current += dt * (6 + spd * 6);
      const rx = Math.cos(self.yaw);
      const rz = -Math.sin(self.yaw);
      const vBob = Math.sin(bobPhase.current * 2) * 0.025 * spd;
      const hBob = Math.cos(bobPhase.current) * 0.02 * spd;
      tmpPos.current.y += vBob;
      tmpPos.current.x += rx * hBob;
      tmpPos.current.z += rz * hBob;

      // Recoil: kick the view up + push the eye back along aim.
      if (rec > 0) {
        tmpTarget.current.y += rec * 0.05;
        tmpPos.current.x -= dx * rec * 0.03;
        tmpPos.current.y -= dy * rec * 0.03;
        tmpPos.current.z -= dz * rec * 0.03;
      }
    } else {
      selfFiringPrev.current = false;
      lastX.current = null;
      lastZ.current = null;
      orbitT.current += dt * 0.12;
      const midX = (a.x + b.x) / 2;
      const midZ = (a.z + b.z) / 2;
      tmpPos.current.set(midX + Math.sin(orbitT.current) * (half * 1.55), half * 0.95, midZ + Math.cos(orbitT.current) * (half * 1.55));
      tmpTarget.current.set(midX, 1, midZ);
    }

    const ending = duel.phase === "ending" || duel.outcome != null;
    killBlend.current = ending ? Math.min(1, killBlend.current + dt / 0.9) : 0;

    let pos = tmpPos.current;
    let target = tmpTarget.current;
    if (killBlend.current > 0) {
      const winner = duel.outcome ?? "lander";
      const w = duel.fighters[winner];
      killOrbitT.current += dt * 0.35;
      const r = half * 0.9;
      killPos.current.set(w.x + Math.sin(killOrbitT.current) * r, CAPSULE_HEIGHT * 1.15, w.z + Math.cos(killOrbitT.current) * r);
      killTarget.current.set(w.x, CAPSULE_HEIGHT * 0.55, w.z);
      const eased = killBlend.current * killBlend.current * (3 - 2 * killBlend.current);
      tmpPos.current.lerp(killPos.current, eased);
      tmpTarget.current.lerp(killTarget.current, eased);
      pos = tmpPos.current;
      target = tmpTarget.current;
      snapPos = false;
    }

    if (snapPos) camera.position.copy(pos);
    else camera.position.lerp(pos, 1 - Math.pow(0.001, dt));
    camera.lookAt(target);

    // FOV: smooth ADS zoom blended with a recoil punch (combatant, live only).
    const cam = camera as THREE.PerspectiveCamera;
    if (cam.isPerspectiveCamera) {
      if (baseFov.current === 0) baseFov.current = cam.fov;
      const adsTarget = combatant && killBlend.current === 0 && isDuelAds() ? 1 : 0;
      adsBlend.current += (adsTarget - adsBlend.current) * Math.min(1, dt * 12);
      const zoomed =
        baseFov.current - adsBlend.current * (baseFov.current - ADS_FOV);
      const want = zoomed + (combatant && killBlend.current === 0 ? rec * 1.4 : 0);
      if (Math.abs(cam.fov - want) > 0.02) {
        cam.fov = want;
        cam.updateProjectionMatrix();
      }
    }

    const env = duelShakeEnvelope(now);
    if (env > 0) {
      const amp = env * SHAKE_MAX_OFFSET * SHAKE_TIER_SCALE[tier];
      camera.position.x += (Math.random() * 2 - 1) * amp;
      camera.position.y += (Math.random() * 2 - 1) * amp;
      camera.position.z += (Math.random() * 2 - 1) * amp;
    }
  });

  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// CANVAS AUTO-SIZE — the load-bearing freeze fix. R3F sizes its canvas from a
// ResizeObserver on the container, but the duel overlay mounts LATER than the
// board (on duel:start, behind lazy + Suspense, while the board's frameloop is
// flipping to paused) and its observer reliably MISSES the initial measure — the
// drawing buffer stays stuck at the 300×150 default, so the arena renders into a
// tiny invisible canvas and you see the board through it: "we went to the gulag
// and it froze, never got to play". The board never hits this because it mounts
// once and stays. We bypass the flaky observer entirely: force the renderer to
// the viewport size on mount, on the next two frames, and on every resize.
function CanvasAutoSize(): null {
  // Read the LIVE store each frame (get()) so we're never comparing a stale size,
  // and correct whenever the canvas drifts from the viewport. A one-shot setSize
  // loses to R3F's ResizeObserver, which fires LATE with a 0/default measure and
  // resets the canvas back to 300×150 — so we self-heal every frame instead. The
  // check is a cheap couple of comparisons; setSize only runs on an actual drift.
  const get = useThree((s) => s.get);
  useFrame(() => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const st = get();
    // >1px tolerance so sub-pixel rounding (zoom, fractional dpr) never retriggers
    // setSize every frame; setSize internally applies the dpr clamp, so we pass
    // CSS pixels and compare against st.size which is also CSS pixels.
    if (Math.abs(st.size.width - w) > 1 || Math.abs(st.size.height - h) > 1) {
      st.setSize(w, h);
    }
  });
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// WORLD — everything inside the Canvas.
// ─────────────────────────────────────────────────────────────────────────────
function DuelWorld({ duel, tier }: { duel: DuelClientState; tier: GfxTier }) {
  const selfRole = duel.role === "spectator" ? null : duel.role;
  const ending = duel.phase === "ending" || duel.outcome != null;
  const half = duel.arena.half;

  return (
    <>
      <CanvasAutoSize />
      <color attach="background" args={[ARENA_PALETTE.background]} />
      {tier !== "low" && <fog attach="fog" args={[ARENA_PALETTE.fog, half * 1.3, half * 4.2]} />}

      <DuelEnvironment tier={tier} />
      <DuelAtmosphere arena={duel.arena} tier={tier} />
      <DuelParticles arena={duel.arena} tier={tier} />
      <DuelLights arena={duel.arena} tier={tier} />
      <CameraRig duel={duel} tier={tier} />
      <GulagArena arena={duel.arena} tier={tier} />

      {ROLE_ORDER.map((role: DuelRole) => {
        const f = duel.fighters[role];
        const isSelf = role === selfRole;
        const showBody = !isSelf || ending;
        return (
          <group key={role}>
            {showBody && <Fighter f={f} tier={tier} />}
            {f.firing && f.alive && <Tracer f={f} />}
          </group>
        );
      })}

      {tier !== "low" && <ImpactFlashes duel={duel} />}

      {/* First-person weapon viewmodel (live combatant only). */}
      <DuelViewmodel duel={duel} tier={tier} />

      {/* Post-processing LAST: bloom on the emitters + ACES tone map + grade.
          The single biggest AAA jump (med/high only). */}
      <DuelPostFX tier={tier} />
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// THE SCENE — a fixed full-screen <Canvas> overlay above the (now paused) board.
// ─────────────────────────────────────────────────────────────────────────────
export function DuelScene(props: DuelSceneProps): JSX.Element {
  const { duel, tier } = props;
  const fov = duel.role === "spectator" ? 55 : 75;

  // CRITICAL (Phase 59 fix): the fixed/full-screen style goes DIRECTLY on the
  // <Canvas>, NOT on a wrapping <div>. R3F measures the element it renders the
  // canvas into; when that element is a plain wrapper the initial measure can
  // miss and the drawing buffer stays stuck at the 300×150 default → a tiny,
  // effectively-blank arena (this was the real "we went to the gulag and it
  // froze, never got to play" — the duel canvas was never sized). The board's
  // GameCanvas puts its fixed/inset style on the <Canvas> for exactly this
  // reason; we mirror it. pointerEvents:none lets clicks fall through to the 2D
  // controls layer above.
  return (
    <Canvas
      style={{ position: "fixed", inset: 0, zIndex: 1, pointerEvents: "none" }}
      camera={{ fov, near: 0.05, far: duel.arena.half * 6, position: [0, EYE_HEIGHT, 0] }}
      dpr={[1, gfxDprMax()]}
      shadows={tier === "low" ? false : tier === "high" ? "soft" : true}
      gl={{
        // The composer (med/high) owns MSAA via its multisampling prop, so only
        // low (no composer) pays canvas antialias. And the renderer does NO tone
        // mapping while the composer is mounted — DuelPostFX's ToneMapping effect
        // is the single ACES authority then; low keeps ACES on the renderer.
        antialias: tier === "low",
        toneMapping: tier === "low" ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping,
        toneMappingExposure: 1.0,
        powerPreference: "high-performance",
      }}
    >
      <DuelWorld duel={duel} tier={tier} />
    </Canvas>
  );
}
