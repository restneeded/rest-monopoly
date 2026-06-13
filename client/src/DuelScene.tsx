// Phase 55b: Rent Gulag — the 3D arena renderer (Agent B). The SOLE three/r3f
// importer in the duel module → the lazy chunk that only downloads when a duel
// actually starts (DuelLayer React.lazy-loads this behind <Suspense>).
//
// ───────────────────────────────────────────────────────────────────────────
// WHAT THIS RENDERS
// ───────────────────────────────────────────────────────────────────────────
// A full-screen fixed <Canvas> OVERLAY above the board canvas (board is
// zIndex:0; this sits at zIndex:1; the 2D HUD/Controls from Agent C paint above
// at higher z). It paints, from the `DuelClientState` passed in as a prop:
//   • the arena — floor, four perimeter walls (+ brass deco trim), and the
//     cover/platform AABBs — geometry derived 1:1 from the sim's ArenaSpec via
//     ./duelArena so what you SEE is what you COLLIDE with.
//   • two fighter avatars — readable capsule + head + weapon, team-tinted
//     (lander red-orange, owner cyan-blue), posed from state.fighters[role].
//   • a muzzle flash + tracer when a fighter.firing.
//
// ───────────────────────────────────────────────────────────────────────────
// CAMERA
// ───────────────────────────────────────────────────────────────────────────
//   • Combatant (role lander|owner): FIRST-PERSON from the self fighter's eye
//     (pos + EYE_HEIGHT), looking along yaw+pitch. The self body is hidden (you
//     don't see your own capsule), but a simple weapon/arm viewmodel + muzzle
//     flash anchors the shot. Zero-latency feel: self pose is the hook's
//     client prediction.
//   • Spectator: an orbit/follow cam framing BOTH fighters (looks at their
//     midpoint from a slow auto-orbit), both fighters fully visible & interp'd.
//   • KILL-CAM (phase==='ending' / outcome set): the camera eases off the eye/
//     midpoint onto a slow hero-orbit around the WINNER for everyone (including
//     the loser), so the duel ends on a readable beat instead of a frozen FPS.
//   • SHAKE (phase 57): every frame the camera adds a tiny random positional
//     kick scaled by duelShakeEnvelope() (useDuel fires it on hits/kills).
//
// ───────────────────────────────────────────────────────────────────────────
// PHASE 57 — FIGHTER MODELS + JUICE (this file's upgrade)
// ───────────────────────────────────────────────────────────────────────────
//   • Fighters are CC0 GLB humanoids (duelAssets.ts; lander=fighter-a,
//     owner=fighter-b), team-tinted + scaled to ~1.8u, with a rifle GLB stuck in
//     their hands. Each fighter is wrapped in <Suspense fallback={CapsuleFighter}>
//     so a slow/absent GLB still shows the old capsule — graceful degrade.
//   • Muzzle flash is now an emissive billboard sprite + (HIGH tier only) a
//     short-lived point-light, plus a fading tracer, all driven off the
//     snapshot's per-fighter `firing` edge and decayed over ~MUZZLE_MS.
// ───────────────────────────────────────────────────────────────────────────
// GFX_TIER (per docs §"GFX_TIER respect")
// ───────────────────────────────────────────────────────────────────────────
//   low    — meshBasicMaterial (flat, no lighting cost), NO shadows, NO fog,
//            NO tracer trail (a single static tracer quad instead), dpr 1.
//   medium — meshStandardMaterial + key/fill/ambient lights, plain shadows, fog.
//   high   — same as medium + soft shadows + a brighter muzzle emissive.
// NO postFX composer at ANY tier — the board's bloom is tuned for the felt
// table, not an arena (arch-doc decision), and the overlay keeps the whole
// frame budget for a clean 30fps on a mid phone.
// ───────────────────────────────────────────────────────────────────────────

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useAnimations } from "@react-three/drei";
import * as THREE from "three";
import type { DuelChildProps } from "./DuelLayer";
import type { DuelClientState, RenderFighter } from "./useDuel";
import { ROLE_ORDER, type DuelRole, type ArenaSpec } from "./duel-sim";
import { gfxDprMax, type GfxTier } from "./perf";
import { duelShakeEnvelope } from "./duelShake";
import { useFighterModel, useRifleModel } from "./duelAssets";
import {
  ARENA_PALETTE,
  TEAM_TINT,
  TEAM_ACCENT,
  floorBox,
  wallBoxes,
  wallTrimBoxes,
  coverBoxes,
  platformTrimBoxes,
  type BoxDesc,
} from "./duelArena";

// ─────────────────────────────────────────────────────────────────────────────
// VISUAL CONSTANTS — mirrors of the sim's avatar dimensions (duel-sim.ts keeps
// these private; the renderer needs matching numbers so the camera eye, head and
// hit silhouette line up with where the server actually traces). These are
// PRESENTATION values; they never feed the sim, so duplicating them here can't
// cause desync (unlike movement constants, which must stay in duel-sim).
// ─────────────────────────────────────────────────────────────────────────────
const EYE_HEIGHT = 1.6;        // camera/muzzle height above the capsule base
const CAPSULE_RADIUS = 0.4;    // body capsule radius (hit width)
const CAPSULE_HEIGHT = 1.8;    // total avatar height (head sits atop the body)
const HEAD_RADIUS = 0.18;      // head sphere radius

// Phase 57 juice constants.
/** Muzzle flash / tracer lifetime (ms) — short + punchy. The snapshot `firing`
 *  edge re-arms it; the FX decays over this window so a single shot reads as a
 *  pop, not a beam. */
const MUZZLE_MS = 80;
/** Local-space hand/muzzle anchor on a fighter (right hand, forward = -Z, at
 *  chest height). The rifle barrel tip sits a little further forward. */
const HAND_LOCAL: [number, number, number] = [0.26, EYE_HEIGHT * 0.82, -0.32];
const BARREL_LOCAL: [number, number, number] = [0.26, EYE_HEIGHT * 0.82, -0.72];

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC PROPS — exactly the shared DuelChildProps (contract from DuelLayer).
// Re-exported as DuelSceneProps for callers who want the named alias.
// ─────────────────────────────────────────────────────────────────────────────
export type DuelSceneProps = DuelChildProps;

// ─────────────────────────────────────────────────────────────────────────────
// SMALL MESH HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/** Tier-correct material element for an opaque surface. Low tier uses a flat,
 *  lighting-free basic material (cheapest); medium/high use a lit standard
 *  material so the deco trim/metal reads with the lights below. */
function Surface({
  color,
  tier,
  metalness = 0,
  roughness = 0.85,
  emissive,
  emissiveIntensity = 0,
}: {
  color: string;
  tier: GfxTier;
  metalness?: number;
  roughness?: number;
  emissive?: string;
  emissiveIntensity?: number;
}) {
  if (tier === "low") {
    return <meshBasicMaterial color={color} />;
  }
  return (
    <meshStandardMaterial
      color={color}
      metalness={metalness}
      roughness={roughness}
      emissive={emissive ?? "#000000"}
      emissiveIntensity={emissive ? emissiveIntensity : 0}
    />
  );
}

/** One static box mesh from a BoxDesc. castShadow/receiveShadow gated by tier
 *  (low draws no shadow pass at all — the Canvas has shadows off there). */
function Box({
  desc,
  color,
  tier,
  cast = true,
  receive = true,
  metalness,
  roughness,
}: {
  desc: BoxDesc;
  color: string;
  tier: GfxTier;
  cast?: boolean;
  receive?: boolean;
  metalness?: number;
  roughness?: number;
}) {
  const shadows = tier !== "low";
  return (
    <mesh position={desc.pos} castShadow={shadows && cast} receiveShadow={shadows && receive}>
      <boxGeometry args={desc.size} />
      <Surface color={color} tier={tier} metalness={metalness} roughness={roughness} />
    </mesh>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ARENA — floor + walls + trim + cover/platform, all from ./duelArena (geometry
// matches the sim's AABBs). Memoized per arena id so we don't rebuild descriptors
// every frame.
// ─────────────────────────────────────────────────────────────────────────────
function Arena({ arena, tier }: { arena: ArenaSpec; tier: GfxTier }) {
  const geom = useMemo(
    () => ({
      floor: floorBox(arena),
      walls: wallBoxes(arena),
      wallTrim: wallTrimBoxes(arena),
      cover: coverBoxes(arena),
      platformTrim: platformTrimBoxes(arena),
    }),
    [arena],
  );

  return (
    <group>
      {/* Floor. */}
      <Box desc={geom.floor} color={ARENA_PALETTE.floor} tier={tier} cast={false} roughness={0.95} />

      {/* Deco floor grid (a faint cross hatch at the play-area centre lines).
          Skipped on low to save draws. */}
      {tier !== "low" && (
        <group position={[0, 0.011, 0]}>
          <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow={false}>
            <ringGeometry args={[arena.half * 0.32, arena.half * 0.34, 48]} />
            <meshStandardMaterial color={ARENA_PALETTE.floorLine} roughness={0.6} metalness={0.4} />
          </mesh>
        </group>
      )}

      {/* Perimeter walls + brass trim caps. */}
      {geom.walls.map((w, i) => (
        <Box key={`wall-${i}`} desc={w} color={ARENA_PALETTE.wall} tier={tier} roughness={0.9} />
      ))}
      {geom.wallTrim.map((t, i) => (
        <Box
          key={`wtrim-${i}`}
          desc={t}
          color={ARENA_PALETTE.trim}
          tier={tier}
          metalness={0.7}
          roughness={0.35}
        />
      ))}

      {/* Cover crates + central platform (color picked per box; the platform is
          the lower box, side cover the taller sentinel boxes — but coverBox()
          already resolves heights, so we just tint by whether it's the centre). */}
      {geom.cover.map((c, i) => {
        const isCentre = i === 0; // ARENA_DEFAULT: index 0 is the platform.
        return (
          <Box
            key={`cover-${i}`}
            desc={c}
            color={isCentre ? ARENA_PALETTE.platform : ARENA_PALETTE.cover}
            tier={tier}
            metalness={isCentre ? 0.2 : 0.35}
            roughness={isCentre ? 0.7 : 0.6}
          />
        );
      })}
      {geom.platformTrim.map((t, i) => (
        <Box
          key={`ptrim-${i}`}
          desc={t}
          color={ARENA_PALETTE.trim}
          tier={tier}
          metalness={0.7}
          roughness={0.35}
        />
      ))}
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// CAPSULE FIGHTER — the Suspense FALLBACK body: a readable capsule + head + a
// stubby weapon, team-tinted. Shown while a GLB streams in, or forever if the
// asset is missing on a build that didn't ship the duel GLBs. Yaw 0 faces +Z
// (sim convention); the mesh's local -Z "forward" rotates by yaw → +PI offset.
// A dead fighter slumps (tilted) + dims. NOTE: muzzle FX lives in <Fighter>
// (outside this) so the flash shows on the GLB path too.
// ─────────────────────────────────────────────────────────────────────────────
function CapsuleFighter({ f, tier }: { f: RenderFighter; tier: GfxTier }) {
  const tint = TEAM_TINT[f.role];
  const accent = TEAM_ACCENT[f.role];
  const shadows = tier !== "low";

  const bodyH = EYE_HEIGHT; // visible body height to the shoulders
  const bodyCenterY = bodyH / 2;
  const headCenterY = CAPSULE_HEIGHT - HEAD_RADIUS; // 1.62 (matches sim head sphere)
  const dead = !f.alive;

  return (
    <group rotation={dead ? [Math.PI / 2.2, 0, 0] : [0, 0, 0]} position={dead ? [0, 0.2, 0] : [0, 0, 0]}>
      {/* Body capsule. */}
      <mesh position={[0, bodyCenterY, 0]} castShadow={shadows} receiveShadow={false}>
        <capsuleGeometry args={[CAPSULE_RADIUS, Math.max(0.1, bodyH - CAPSULE_RADIUS * 2), 6, 12]} />
        <Surface
          color={tint}
          tier={tier}
          metalness={0.1}
          roughness={0.6}
          emissive={tint}
          emissiveIntensity={dead ? 0 : 0.12}
        />
      </mesh>

      {/* Head sphere — sized to the sim's head hitbox (a touch larger so a
          headshot silhouette is fair-feeling). */}
      <mesh position={[0, headCenterY, 0]} castShadow={shadows}>
        <sphereGeometry args={[HEAD_RADIUS * 1.4, 12, 10]} />
        <Surface color={accent} tier={tier} metalness={0.2} roughness={0.4} />
      </mesh>

      {/* Stubby weapon held forward (model forward is -Z) at chest height. */}
      <mesh position={HAND_LOCAL} castShadow={shadows}>
        <boxGeometry args={[0.12, 0.12, 0.7]} />
        <Surface color="#1d2129" tier={tier} metalness={0.6} roughness={0.4} />
      </mesh>
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// RIFLE PROP — the CC0 rifle GLB stuck in the fighter's right hand, forward
// along -Z. Suspends on its own; the fighter still shows if the rifle 404s
// (separate Suspense in <GltfFighter>). Approximate placement — it just needs to
// read as "holding a gun".
// ─────────────────────────────────────────────────────────────────────────────
function RifleProp() {
  const rifle = useRifleModel();
  return (
    // The GLB's longest axis is centred; orient barrel down -Z and seat it in
    // the hand. The exact mesh forward varies per asset, so this is eyeballed to
    // read plausibly rather than be anatomically exact.
    <group position={HAND_LOCAL} rotation={[0, Math.PI, 0]}>
      <primitive object={rifle} />
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// GLB FIGHTER — the real humanoid. Clones + tints via duelAssets, plays an idle
// clip (and a run clip when moving, if present), and parents the rifle in its
// hand. If the model is rigged with named clips we drive them; if it has none we
// just show the static posed model (fine for v1, per the brief).
// ─────────────────────────────────────────────────────────────────────────────
function GltfFighter({ f, tier }: { f: RenderFighter; tier: GfxTier }) {
  const { object, animations } = useFighterModel(f.role);
  const groupRef = useRef<THREE.Group>(null);
  const { actions, names } = useAnimations(animations, groupRef);

  // Pick clips by fuzzy name match (Quaternius rigs name them e.g. "Idle",
  // "Run", "Shoot"/"Punch"). Resolve once per clip-set.
  const clipNames = useMemo(() => {
    const find = (...needles: string[]) =>
      names.find((n) => needles.some((q) => n.toLowerCase().includes(q))) ?? null;
    return {
      idle: find("idle", "stand"),
      run: find("run", "walk", "jog"),
      fire: find("shoot", "fire", "attack", "punch"),
    };
  }, [names]);

  // MOVING detection: track the world XZ delta between frames with hysteresis so
  // the idle↔run crossfade doesn't chatter at the walk/stop boundary. Lives here
  // (not the parent) so it only costs anything when a GLB is actually mounted.
  const [moving, setMoving] = useState(false);
  const lastXZ = useRef<{ x: number; z: number } | null>(null);
  useFrame((_, dt) => {
    const prev = lastXZ.current;
    lastXZ.current = { x: f.x, z: f.z };
    if (!prev || dt <= 0) return;
    const speed = Math.hypot(f.x - prev.x, f.z - prev.z) / dt; // m/s
    // Hysteresis band: start running >1.2 m/s, settle to idle <0.5 m/s.
    setMoving((m) => (m ? speed > 0.5 : speed > 1.2));
  });

  // Drive the locomotion state: run while moving (and a clip exists), else idle.
  const dead = !f.alive;
  useEffect(() => {
    if (dead) {
      // Death: freeze on whatever is playing (the slump rotation reads it as
      // down); fade everything out so it doesn't keep running in place.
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

  // One-shot fire pose layered on a firing edge (if the rig has a fire clip).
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
      {/* Rifle in hand — own Suspense so the fighter still shows if it fails. */}
      <Suspense fallback={null}>
        <RifleProp />
      </Suspense>
      {/* Team-color ground ring under each fighter — keeps lander/owner readable
          at a glance against the cold floor even before the GLB tint resolves.
          Cheap flat ring; skipped on low to save the draw. */}
      {tier !== "low" && !dead && (
        <mesh position={[0, 0.02, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[CAPSULE_RADIUS * 0.9, CAPSULE_RADIUS * 1.3, 32]} />
          <meshBasicMaterial
            color={TEAM_ACCENT[f.role]}
            transparent
            opacity={0.5}
            side={THREE.DoubleSide}
            toneMapped={false}
            depthWrite={false}
          />
        </mesh>
      )}
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// FIGHTER — places the body at (x, y, z) facing yaw, swaps the GLB humanoid in
// behind <Suspense fallback={CapsuleFighter}>, and renders the muzzle FX (which
// needs no GLB). The GLB child derives its own run/idle state from frame-to-
// frame motion, so this wrapper just positions + orients.
// ─────────────────────────────────────────────────────────────────────────────
function Fighter({ f, tier }: { f: RenderFighter; tier: GfxTier }) {
  // Face yaw: model's default forward is -Z; yaw 0 must look +Z → +PI offset.
  const rotY = f.yaw + Math.PI;
  return (
    <group position={[f.x, f.y, f.z]} rotation={[0, rotY, 0]}>
      <Suspense fallback={<CapsuleFighter f={f} tier={tier} />}>
        <GltfFighter f={f} tier={tier} />
      </Suspense>
      <MuzzleFlash f={f} tier={tier} />
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// MUZZLE FLASH — an emissive billboard sprite at the barrel tip + (HIGH tier
// only) a short-lived point-light, decayed over MUZZLE_MS. Rendered in the
// fighter's LOCAL frame (so it tracks the gun); the firing edge from the
// snapshot re-arms it, and useFrame fades it. Punchy + brief, no postFX.
// ─────────────────────────────────────────────────────────────────────────────
function MuzzleFlash({ f, tier }: { f: RenderFighter; tier: GfxTier }) {
  const ref = useRef<THREE.Group>(null);
  const matRef = useRef<THREE.MeshBasicMaterial>(null);
  const lightRef = useRef<THREE.PointLight>(null);
  // Performance.now() the last firing edge fired; -1 = idle.
  const firedAt = useRef<number>(-1);
  const lastFiring = useRef<boolean>(false);
  const highTier = tier === "high";

  // Latch the rising edge of `firing` into a timestamp the frame loop fades.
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
    const k = 1 - age / MUZZLE_MS; // 1→0 over the window
    g.visible = true;
    // Flicker the scale a touch so two consecutive shots don't look identical.
    const s = 0.16 * (0.7 + 0.5 * k) * (0.85 + Math.random() * 0.3);
    g.scale.setScalar(s);
    if (matRef.current) matRef.current.opacity = k;
    if (lightRef.current) lightRef.current.intensity = highTier ? 6 * k : 0;
  });

  return (
    <group ref={ref} position={BARREL_LOCAL} visible={false}>
      {/* Emissive flash quad — toneMapped off so it stays hot without bloom. */}
      <mesh>
        <sphereGeometry args={[1, 8, 6]} />
        <meshBasicMaterial
          ref={matRef}
          color="#fff1b0"
          transparent
          opacity={0}
          toneMapped={false}
          depthWrite={false}
        />
      </mesh>
      {/* HIGH-tier only: a brief point-light kick so the flash lights the gun +
          nearby walls. Off entirely on low/medium to respect the light budget. */}
      {highTier && (
        <pointLight ref={lightRef} color="#ffd98a" intensity={0} distance={6} decay={2} />
      )}
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// TRACER — a thin glowing line from a firing fighter's muzzle along its aim
// (yaw+pitch) out to weapon range. A flat basic line/quad so it reads with no
// postFX; shown only on the frame `firing` is true (the hook surfaces firing as
// the snapshot edge, so it naturally flickers per shot).
// ─────────────────────────────────────────────────────────────────────────────
const TRACER_LEN = 40; // ~rifle range (duel-sim WEAPONS.rifle.range)

function Tracer({ f }: { f: RenderFighter }) {
  const matRef = useRef<THREE.LineBasicMaterial>(null);
  const firedAt = useRef<number>(
    typeof performance !== "undefined" ? performance.now() : Date.now(),
  );
  // Origin = muzzle ≈ eye height; direction from yaw/pitch (sim aimDir:
  // forward=(sin yaw, cos yaw) on XZ, pitch tilts +Y). Frozen at mount: the
  // tracer is a one-shot streak from where the shot left, not a tracking beam.
  const points = useMemo(() => {
    const ox = f.x;
    const oy = f.y + EYE_HEIGHT;
    const oz = f.z;
    const cp = Math.cos(f.pitch);
    const dx = Math.sin(f.yaw) * cp;
    const dy = Math.sin(f.pitch);
    const dz = Math.cos(f.yaw) * cp;
    return new Float32Array([
      ox, oy, oz,
      ox + dx * TRACER_LEN, oy + dy * TRACER_LEN, oz + dz * TRACER_LEN,
    ]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.x, f.z, f.y, f.yaw, f.pitch]);

  // Fade the streak out over the muzzle window for a snappy pop (instead of a
  // hard one-frame flicker). The parent unmounts on the next non-firing frame.
  useFrame(() => {
    if (!matRef.current) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const k = Math.max(0, 1 - (now - firedAt.current) / MUZZLE_MS);
    matRef.current.opacity = 0.9 * k;
  });

  return (
    <line>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[points, 3]} />
      </bufferGeometry>
      <lineBasicMaterial ref={matRef} color={TEAM_ACCENT[f.role]} transparent opacity={0.9} toneMapped={false} />
    </line>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// CAMERA RIG — runs inside the Canvas (needs useThree/useFrame). Three modes:
//   • FIRST-PERSON (combatant, live): camera at the self eye, looking yaw/pitch.
//   • SPECTATOR: slow auto-orbit framing both fighters' midpoint.
//   • KILL-CAM (phase 'ending' / outcome set, ANY role): a slow hero-orbit
//     around the WINNER. The blend from the live cam ramps in over ~0.9s so the
//     hand-off reads as a deliberate cut-to-victory, not a snap.
// Camera SHAKE (duelShakeEnvelope) is added as a tiny positional kick AFTER the
// lookAt each frame, scaled by tier — applied in every mode. Returns null
// (it only mutates the camera).
// ─────────────────────────────────────────────────────────────────────────────
/** Tier multiplier for shake magnitude — full kick on high, muted on low so a
 *  weak device isn't overwhelmed (and low has no postFX to sell the impact). */
const SHAKE_TIER_SCALE: Record<GfxTier, number> = { low: 0.4, medium: 0.75, high: 1 };
/** Metres of camera offset at envelope = 1 (before the tier scale). */
const SHAKE_MAX_OFFSET = 0.32;

function CameraRig({ duel, tier }: { duel: DuelClientState; tier: GfxTier }) {
  const { camera } = useThree();
  const orbitT = useRef(0);
  const killOrbitT = useRef(0);
  /** 0..1 ramp into the kill-cam (eased toward 1 while ending, snapped to 0 on
   *  a fresh live frame). */
  const killBlend = useRef(0);
  // Reusable temporaries (no per-frame allocation on the hot path).
  const tmpTarget = useRef(new THREE.Vector3());
  const tmpPos = useRef(new THREE.Vector3());
  const killPos = useRef(new THREE.Vector3());
  const killTarget = useRef(new THREE.Vector3());

  useFrame((_, dt) => {
    const role = duel.role;
    const half = duel.arena.half;
    const a = duel.fighters.lander;
    const b = duel.fighters.owner;

    // ── BASE cam (live behaviour) into tmpPos/tmpTarget ──────────────────────
    let snapPos = false; // first-person sets position hard (zero latency)
    if (role === "lander" || role === "owner") {
      const self = duel.fighters[role];
      const cp = Math.cos(self.pitch);
      const dx = Math.sin(self.yaw) * cp;
      const dy = Math.sin(self.pitch);
      const dz = Math.cos(self.yaw) * cp;
      tmpPos.current.set(self.x, self.y + EYE_HEIGHT, self.z);
      tmpTarget.current.set(self.x + dx, self.y + EYE_HEIGHT + dy, self.z + dz);
      snapPos = true;
    } else {
      // SPECTATOR: slow auto-orbit framing both fighters' midpoint.
      orbitT.current += dt * 0.12;
      const midX = (a.x + b.x) / 2;
      const midZ = (a.z + b.z) / 2;
      tmpPos.current.set(
        midX + Math.sin(orbitT.current) * (half * 1.55),
        half * 0.95,
        midZ + Math.cos(orbitT.current) * (half * 1.55),
      );
      tmpTarget.current.set(midX, 1, midZ);
    }

    // ── KILL-CAM blend (ending / outcome) ────────────────────────────────────
    const ending = duel.phase === "ending" || duel.outcome != null;
    // Slow-mo feel: the orbit clock advances slower than wall time during the
    // kill-cam ramp (and we keep it slow throughout for a hero-shot drift).
    killBlend.current = ending
      ? Math.min(1, killBlend.current + dt / 0.9) // ~0.9s ease-in
      : 0;

    let pos = tmpPos.current;
    let target = tmpTarget.current;
    if (killBlend.current > 0) {
      const winner = duel.outcome ?? "lander";
      const w = duel.fighters[winner];
      killOrbitT.current += dt * 0.35; // slow hero-orbit
      const r = half * 0.9;
      killPos.current.set(
        w.x + Math.sin(killOrbitT.current) * r,
        CAPSULE_HEIGHT * 1.15,
        w.z + Math.cos(killOrbitT.current) * r,
      );
      killTarget.current.set(w.x, CAPSULE_HEIGHT * 0.55, w.z);
      const eased = killBlend.current * killBlend.current * (3 - 2 * killBlend.current); // smoothstep
      tmpPos.current.lerp(killPos.current, eased);
      tmpTarget.current.lerp(killTarget.current, eased);
      pos = tmpPos.current;
      target = tmpTarget.current;
      snapPos = false; // always smooth during the cut-to-victory
    }

    // Apply position: hard-set for live first-person (zero latency), smooth
    // otherwise (spectator follow + kill-cam easing).
    if (snapPos) camera.position.copy(pos);
    else camera.position.lerp(pos, 1 - Math.pow(0.001, dt));
    camera.lookAt(target);

    // ── SHAKE: a tiny random positional kick AFTER lookAt (keeps the framing,
    //    just jitters the lens). Scaled by tier + the ease-out envelope. ──────
    const env = duelShakeEnvelope(
      typeof performance !== "undefined" ? performance.now() : Date.now(),
    );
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
// LIGHTS — tier-gated. Low: none (basic materials are unlit). Medium/high: a
// warm key (casts the single shadow pass), a cool fill, and ambient. Mirrors the
// board's 3-point warm/cool vocabulary so the arena feels of-a-piece.
// ─────────────────────────────────────────────────────────────────────────────
function Lights({ arena, tier }: { arena: ArenaSpec; tier: GfxTier }) {
  if (tier === "low") return null;
  const half = arena.half;
  return (
    <>
      <ambientLight intensity={0.45} color="#9fb4d6" />
      <directionalLight
        position={[half * 0.8, half * 1.4, half * 0.6]}
        intensity={1.5}
        color="#ffe9c4"
        castShadow
        shadow-mapSize-width={tier === "high" ? 2048 : 1024}
        shadow-mapSize-height={tier === "high" ? 2048 : 1024}
        shadow-camera-left={-half - 2}
        shadow-camera-right={half + 2}
        shadow-camera-top={half + 2}
        shadow-camera-bottom={-half - 2}
        shadow-camera-near={1}
        shadow-camera-far={half * 4}
      />
      <directionalLight position={[-half, half * 0.6, -half]} intensity={0.4} color="#86a8ff" />
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// WORLD — everything inside the Canvas. Separated from the Canvas wrapper so the
// hooks (useThree/useFrame) live under the R3F renderer.
// ─────────────────────────────────────────────────────────────────────────────
function DuelWorld({ duel, tier }: { duel: DuelClientState; tier: GfxTier }) {
  const selfRole = duel.role === "spectator" ? null : duel.role;
  // During the kill-cam the camera pulls OFF the self eye onto a 3rd-person
  // hero-orbit, so the self body must become visible (otherwise the winning
  // combatant orbits an empty spot). Reveal everyone once the duel is ending.
  const ending = duel.phase === "ending" || duel.outcome != null;

  return (
    <>
      <color attach="background" args={[ARENA_PALETTE.background]} />
      {tier !== "low" && <fog attach="fog" args={[ARENA_PALETTE.fog, duel.arena.half * 1.6, duel.arena.half * 4]} />}

      <Lights arena={duel.arena} tier={tier} />
      <CameraRig duel={duel} tier={tier} />
      <Arena arena={duel.arena} tier={tier} />

      {/* Fighters. In LIVE first-person the self body is hidden (you don't see
          your own capsule); the opponent (and both, for spectators) renders
          fully. On the kill-cam (ending) we reveal the self too so the hero-
          orbit has a body to frame. */}
      {ROLE_ORDER.map((role: DuelRole) => {
        const f = duel.fighters[role];
        const isSelf = role === selfRole;
        const showBody = !isSelf || ending;
        return (
          <group key={role}>
            {showBody && <Fighter f={f} tier={tier} />}
            {/* Tracer on a firing tick — drawn even for the self (it reads as the
                shot leaving your own muzzle in first-person). Skipped on low to
                respect the no-trail budget there; a basic line is cheap, so we
                keep a single static line at all tiers but only while firing. */}
            {f.firing && f.alive && <Tracer f={f} />}
          </group>
        );
      })}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// THE SCENE — a fixed full-screen <Canvas> overlay above the board (zIndex 1;
// board canvas is 0; Agent C's 2D HUD/Controls paint above this). Its own GL
// context is intentional here: DuelLayer composes this as a sibling overlay (the
// shared-hook contract hands state via props, not a board-canvas subtree swap),
// so a dedicated overlay canvas is the simplest correct mount. dpr + shadows
// follow GFX_TIER exactly like the board canvas; NO postFX composer at any tier.
// ─────────────────────────────────────────────────────────────────────────────
export function DuelScene(props: DuelSceneProps): JSX.Element {
  const { duel, tier } = props;

  // First-person needs a tighter near plane + a combat-y FOV; spectator can use
  // a slightly wider FOV. Both are perspective. Position is owned by CameraRig.
  const fov = duel.role === "spectator" ? 55 : 75;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1, // above the board canvas (0), below the 2D HUD/controls.
        // Let pointer events fall through to Agent C's controls layer above; the
        // arena itself never needs DOM pointer handling (look/move come via the
        // hook's sendInput, wired by DuelControls).
        pointerEvents: "none",
      }}
    >
      <Canvas
        camera={{ fov, near: 0.05, far: duel.arena.half * 6, position: [0, EYE_HEIGHT, 0] }}
        dpr={[1, gfxDprMax()]}
        shadows={tier === "low" ? false : tier === "high" ? "soft" : true}
        gl={{
          antialias: tier !== "low",
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.05,
          powerPreference: "high-performance",
        }}
        // No postFX composer mounted — see file header (board bloom is wrong here;
        // the overlay keeps the whole frame budget).
      >
        <DuelWorld duel={duel} tier={tier} />
      </Canvas>
    </div>
  );
}
