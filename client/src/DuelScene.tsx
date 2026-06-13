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
//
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

import { useMemo, useRef } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import type { DuelChildProps } from "./DuelLayer";
import type { DuelClientState, RenderFighter } from "./useDuel";
import { ROLE_ORDER, type DuelRole, type ArenaSpec } from "./duel-sim";
import { gfxDprMax, type GfxTier } from "./perf";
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
// FIGHTER AVATAR — a readable capsule body + head sphere + a stubby weapon,
// team-tinted, posed at (x, y, z) facing yaw. Yaw 0 faces +Z (sim convention),
// so the mesh's local -Z "forward" must be rotated by yaw to face +Z: a yaw of 0
// should look toward +Z, hence rotation.y = yaw + PI puts the model's front
// (default -Z) onto +Z. A dead fighter slumps (scaled flat) + dims.
// ─────────────────────────────────────────────────────────────────────────────
function Fighter({ f, tier }: { f: RenderFighter; tier: GfxTier }) {
  const tint = TEAM_TINT[f.role];
  const accent = TEAM_ACCENT[f.role];
  const shadows = tier !== "low";

  // Body capsule spans [0, EYE_HEIGHT] (the sim's hit capsule); drei's <capsule>
  // is centered, so place it at half its mid-height. We model the body as a
  // capsule from the base to the shoulders, with the head sphere atop.
  const bodyH = EYE_HEIGHT; // visible body height to the shoulders
  const bodyCenterY = bodyH / 2;
  const headCenterY = CAPSULE_HEIGHT - HEAD_RADIUS; // 1.62 (matches sim head sphere)

  const dead = !f.alive;
  // Face yaw: model's default forward is -Z; yaw 0 must look +Z → +PI offset.
  const rotY = f.yaw + Math.PI;

  return (
    <group position={[f.x, f.y, f.z]} rotation={[0, rotY, 0]}>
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

        {/* Stubby weapon held forward (model forward is -Z) at hip/chest height,
            offset to the right hand. */}
        <mesh position={[0.28, EYE_HEIGHT * 0.78, -0.42]} castShadow={shadows}>
          <boxGeometry args={[0.12, 0.12, 0.7]} />
          <Surface color="#1d2129" tier={tier} metalness={0.6} roughness={0.4} />
        </mesh>

        {/* Muzzle flash on a firing tick — bright billboard sprite at the
            barrel tip. Kept tiny + emissive so it pops without postFX. */}
        {f.firing && f.alive && (
          <mesh position={[0.28, EYE_HEIGHT * 0.78, -0.85]}>
            <sphereGeometry args={[0.14, 8, 6]} />
            <meshBasicMaterial color="#fff1b0" />
          </mesh>
        )}
      </group>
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
  // Origin = muzzle ≈ eye height; direction from yaw/pitch (sim aimDir:
  // forward=(sin yaw, cos yaw) on XZ, pitch tilts +Y).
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

  return (
    <line>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[points, 3]} />
      </bufferGeometry>
      <lineBasicMaterial color={TEAM_ACCENT[f.role]} transparent opacity={0.85} />
    </line>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// CAMERA RIG — runs inside the Canvas (needs useThree/useFrame). For a combatant
// it drives the camera to the self eye each frame (first-person); for a
// spectator it auto-orbits framing both fighters. Returns null (it only mutates
// the camera).
// ─────────────────────────────────────────────────────────────────────────────
function CameraRig({ duel }: { duel: DuelClientState }) {
  const { camera } = useThree();
  const orbitT = useRef(0);
  // Reusable temporaries (no per-frame allocation on the hot path).
  const tmpTarget = useRef(new THREE.Vector3());
  const tmpPos = useRef(new THREE.Vector3());

  useFrame((_, dt) => {
    const role = duel.role;

    if (role === "lander" || role === "owner") {
      // FIRST-PERSON: sit at the self fighter's eye, look along yaw/pitch.
      const self = duel.fighters[role];
      camera.position.set(self.x, self.y + EYE_HEIGHT, self.z);
      // Aim point one metre ahead along the sim's aim direction.
      const cp = Math.cos(self.pitch);
      const dx = Math.sin(self.yaw) * cp;
      const dy = Math.sin(self.pitch);
      const dz = Math.cos(self.yaw) * cp;
      tmpTarget.current.set(
        self.x + dx,
        self.y + EYE_HEIGHT + dy,
        self.z + dz,
      );
      camera.lookAt(tmpTarget.current);
      return;
    }

    // SPECTATOR: slow auto-orbit framing both fighters' midpoint.
    orbitT.current += dt * 0.12;
    const a = duel.fighters.lander;
    const b = duel.fighters.owner;
    const midX = (a.x + b.x) / 2;
    const midZ = (a.z + b.z) / 2;
    const half = duel.arena.half;
    const radius = half * 1.55;
    const height = half * 0.95;
    tmpPos.current.set(
      midX + Math.sin(orbitT.current) * radius,
      height,
      midZ + Math.cos(orbitT.current) * radius,
    );
    camera.position.lerp(tmpPos.current, 1 - Math.pow(0.001, dt)); // smooth follow
    tmpTarget.current.set(midX, 1, midZ);
    camera.lookAt(tmpTarget.current);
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

  return (
    <>
      <color attach="background" args={[ARENA_PALETTE.background]} />
      {tier !== "low" && <fog attach="fog" args={[ARENA_PALETTE.fog, duel.arena.half * 1.6, duel.arena.half * 4]} />}

      <Lights arena={duel.arena} tier={tier} />
      <CameraRig duel={duel} />
      <Arena arena={duel.arena} tier={tier} />

      {/* Fighters. In first-person the self body is hidden (you don't see your
          own capsule); the opponent (and both, for spectators) renders fully. */}
      {ROLE_ORDER.map((role: DuelRole) => {
        const f = duel.fighters[role];
        const isSelf = role === selfRole;
        return (
          <group key={role}>
            {!isSelf && <Fighter f={f} tier={tier} />}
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
