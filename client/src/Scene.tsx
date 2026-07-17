// Single persistent <Canvas> that swaps content based on the current view.
//
// Phase 11:
//   - Default camera moved up + back ([0, 13, 14]) + FOV 45 so the board fills
//     more of the viewport and tile labels are readable from the default view.
//   - Warm ambient + key light + cool fill + rim — proper 3-point lighting.
//   - Background gradient deepened to a richer navy.
//   - OrbitControls polar limits tightened.
//
// Phase 12:
//   - Camera pulled CLOSER ([0, 11.5, 13]) — board fills more screen, tokens
//     and dice feel weighted instead of distant.
//   - Camera shake on dice impact via shake.ts (DiceArena triggers it).
//
// Phase 22:
//   - Inline CameraFocus REMOVED, replaced with the dedicated CameraDirector
//     module (./CameraDirector). Director runs a state machine that drives
//     intro flyover, dice focus, card focus, token spotlight, win celebration
//     orbit, and idle drift on top of OrbitControls.
//   - OrbitControls is disabled while the director holds a high-priority shot
//     (intro / win) — communicated via onLockedChange.
//
// Phase 31:
//   - Removed Phase 20 Vehicles (animated railroad cars/trains) and
//     Pedestrians (ground-level wandering specks). Both read as low-fidelity
//     against the rest of the city polish; HouseSmoke / SkyscraperSteam stay.
//
// Phase 44 (visual overhaul):
//   - PostFX composer (bloom + vignette) — see PostFX.tsx. Canvas MSAA is
//     traded for composer multisampling when FX are on.
//   - Procedural <Environment> built from three Lightformers (warm key, cool
//     rim, soft top strip) rendered once into a PMREM — gives every standard/
//     physical material real reflections with zero network fetches. Gold trim,
//     tokens and dice pick up most of the value.
//   - Scene fog: distance haze whose color tracks the day/night sky (driven
//     from DayNightCycle's heavy tick). Near plane sits past the board so
//     gameplay stays crisp; only the city skyline and far rim soften.

import { Canvas, useThree } from "@react-three/fiber";
import { Environment, Lightformer, OrbitControls, Sparkles } from "@react-three/drei";
import { useMemo, useRef, useState } from "react";
import { GFX_TIER, gfxDprMax } from "./perf";
import * as THREE from "three";
import type { PerspectiveCamera } from "three";
import { useFrame } from "@react-three/fiber";
// Explicit .tsx extension: board.ts (pure data) and Board.tsx (3D component)
// collide on case-insensitive filesystems, where "./Board" resolves to board.ts
// (tsc tries .ts before .tsx). allowImportingTsExtensions makes this unambiguous.
import { Board } from "./Board.tsx";
import { DiceArena } from "./DiceArena";
import { CardDecks } from "./CardDecks";
import { CityCenter } from "./CityCenter";
import { DayNightLights } from "./DayNightCycle";
import { HouseSmoke, SkyscraperSteam } from "./Smoke";
// Explicit .tsx extension for the same reason as ./Board.tsx above:
// tokens.ts (data) vs Tokens.tsx (3D component) collide case-insensitively.
import { Tokens, TokenLandingFX } from "./Tokens.tsx";
import { Fireworks } from "./Fireworks";
import { EventFX } from "./EventFX";
import { Skyline } from "./Skyline";
import { CameraDirector, DEFAULT_FOV, fovFor } from "./CameraDirector";
import { PostFX, POSTFX_ENABLED } from "./PostFX";
import type { GameState } from "./types";
import { BOARD_SIZE } from "./board";

// Phase 44: static studio-style environment. frames={1} renders the
// lightformers into the PMREM exactly once — zero per-frame cost.
function StudioEnvironment() {
  return (
    <Environment frames={1} resolution={64} background={false}>
      {/* Warm key — main specular interest, matches the sun side. */}
      <Lightformer intensity={1.2} color="#ffe9c4" position={[6, 7, 5]} scale={[8, 6, 1]} target={[0, 0, 0]} />
      {/* Cool rim — separates silhouettes from the navy background. */}
      <Lightformer intensity={0.55} color="#86a8ff" position={[-7, 4, -6]} scale={[7, 5, 1]} target={[0, 0, 0]} />
      {/* Soft top strip — long highlight across gold trim + dice clearcoat. */}
      <Lightformer intensity={0.4} color="#ffd9a0" position={[0, 9, -8]} scale={[14, 3, 1]} target={[0, 0, 0]} />
    </Environment>
  );
}

// Lobby centerpiece: a single ivory die tumbling slowly. Replaces the old
// placeholder torus-knot (read as programmer-art "slop") with an unmistakably
// on-theme board-game object — pips laid out correctly on all six faces
// (opposite faces sum to 7).
function LobbyDie() {
  const ref = useRef<THREE.Group>(null!);
  useFrame((_, delta) => {
    ref.current.rotation.x += delta * 0.18;
    ref.current.rotation.y += delta * 0.26;
  });
  const S = 1.5; // half-edge
  const PR = 0.16; // pip radius
  const P = 0.42; // pip offset within a face (unit fraction)
  const layouts: Record<number, [number, number][]> = {
    1: [[0, 0]],
    2: [[-P, P], [P, -P]],
    3: [[-P, P], [0, 0], [P, -P]],
    4: [[-P, -P], [-P, P], [P, -P], [P, P]],
    5: [[-P, -P], [-P, P], [0, 0], [P, -P], [P, P]],
    6: [[-P, -P], [-P, 0], [-P, P], [P, -P], [P, 0], [P, P]],
  };
  // Each face: value + its outward normal + the two in-plane axes (u,v).
  const faces: { val: number; n: [number, number, number]; u: [number, number, number]; v: [number, number, number] }[] = [
    { val: 1, n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
    { val: 6, n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
    { val: 3, n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
    { val: 4, n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
    { val: 2, n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
    { val: 5, n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  ];
  return (
    <group ref={ref} rotation={[0.35, 0.5, 0]}>
      <mesh castShadow>
        <boxGeometry args={[S * 2, S * 2, S * 2]} />
        <meshStandardMaterial color="#f3ead3" roughness={0.38} metalness={0.04} />
      </mesh>
      {faces.flatMap((f) =>
        layouts[f.val].map(([uu, vv], i) => {
          const x = f.n[0] * S + f.u[0] * uu * S + f.v[0] * vv * S;
          const y = f.n[1] * S + f.u[1] * uu * S + f.v[1] * vv * S;
          const z = f.n[2] * S + f.u[2] * uu * S + f.v[2] * vv * S;
          return (
            <mesh key={`${f.val}-${i}`} position={[x, y, z]}>
              <sphereGeometry args={[PR, 12, 10]} />
              <meshStandardMaterial color="#1a1f29" roughness={0.45} />
            </mesh>
          );
        }),
      )}
    </group>
  );
}

function LobbyContent() {
  return (
    <>
      <ambientLight intensity={0.6} />
      <directionalLight position={[5, 8, 4]} intensity={1.4} />
      <directionalLight position={[-4, 2, -3]} intensity={0.4} color="#a370ff" />
      <LobbyDie />
    </>
  );
}

interface InGameProps {
  gameState: GameState;
  onMoveComplete: (seq: number) => void;
}

/** Sets the FOV once on mount — initial position is owned by CameraDirector
 *  (it places the camera high above for the intro flyover). */
function CameraInit() {
  const { camera } = useThree();
  const didRef = useRef(false);
  if (!didRef.current) {
    didRef.current = true;
    const cam = camera as PerspectiveCamera;
    // Phase 49: portrait-aware — narrow viewports get a wider vertical FOV
    // so the near board corner stays in frame (see CameraDirector.fovFor).
    cam.fov = fovFor(DEFAULT_FOV, cam.aspect);
    camera.updateProjectionMatrix();
  }
  return null;
}

function InGameContent({ gameState, onMoveComplete }: InGameProps) {
  const controlsRef = useRef<{ isDragging: boolean; lastDragAt: number }>({
    isDragging: false,
    lastDragAt: 0,
  });

  const finished = gameState.phase === "finished";
  const spotlightWinnerId = finished ? gameState.winnerId : null;
  const winnerColor = finished
    ? (gameState.players.find((p) => p.socketId === gameState.winnerId)?.color ?? null)
    : null;

  // High-priority shots (intro, win) lock the controls — we let the director
  // own the camera entirely during these, so OrbitControls must not fight it.
  const [directorLocked, setDirectorLocked] = useState<boolean>(false);

  // Memoize callback so CameraDirector doesn't re-init on every render.
  const onLockedChange = useMemo(() => (b: boolean) => setDirectorLocked(b), []);

  const controlsEnabled = !finished && !directorLocked;

  return (
    <>
      <CameraInit />
      <CameraDirector
        gameState={gameState}
        controlsRef={controlsRef}
        onLockedChange={onLockedChange}
      />

      {/* Phase 21: replaced static lighting with DayNightLights — sun/moon
          arc across the sky, ambient/sky tint with t-of-day, shadow params
          preserved on the sun light. */}
      <DayNightLights />

      {/* Phase 44: PBR environment + sky-tracking distance haze. Fog color/
          near/far are mutated by DayNightCycle's driver each heavy tick. */}
      <StudioEnvironment />
      <fog attach="fog" args={["#0a1422", 32, 85]} />

      {/* Phase 47: warm "table lamp" spotlight — a center-bright falloff
          over the board that gives the flat midday lighting somewhere to go.
          Default target is the origin; physical units (decay 2 at y=16)
          put the effective contribution in the same ballpark as the sun.
          castShadow false — the sun already owns the shadow pass. */}
      <spotLight
        position={[0, 16, 2]}
        angle={0.62}
        penumbra={0.85}
        intensity={300}
        decay={2}
        color="#ffe2b0"
        castShadow={false}
      />

      <Sparkles
        count={20}
        scale={[BOARD_SIZE * 1.15, 0.6, BOARD_SIZE * 1.15]}
        size={2.5}
        speed={0.25}
        opacity={0.55}
        color="#ffe9b8"
        position={[0, 0.4, 0]}
      />

      {/* Phase 46: <Physics> REMOVED. Since the Phase 38 server-side dice
          replay, the only rigid body left was the FIXED felt base — rapier
          was 769KB gz of WASM stepping an empty world. Biggest single
          mobile load-time win in the pipeline. */}
      <Board ownership={gameState.propertyOwnership ?? {}} players={gameState.players} building={gameState.building ?? {}} lastMove={gameState.lastMove} />
      <Tokens
        players={gameState.players}
        lastMove={gameState.lastMove}
        onMoveComplete={onMoveComplete}
        currentTurnIdx={gameState.currentTurnIdx}
        spotlightWinnerId={spotlightWinnerId}
      />
      {/* Phase 13: rendered as a separate sibling group so the FX no longer
          destabilises the main token group (deferred phase-12 fix). */}
      <TokenLandingFX
        players={gameState.players}
        lastMove={gameState.lastMove}
      />
      <DiceArena gameState={gameState} />
      {/* Phase 26: 3D fireworks layer over the city during the win celebration. */}
      <Fireworks active={finished} winnerColor={winnerColor} />

      {/* Phase 19: stylized 3D city in the inner board area — purely visual, no physics. */}
      <CityCenter />

      {/* Phase 45: gameplay-event particles (money rain, purchase sparkle,
          win confetti) — driven by diffing gameState; visual only, no physics. */}
      <EventFX gameState={gameState} />

      {/* Phase 45: procedural skyline ring beyond the board edge. */}
      <Skyline />

      {/* Phase 20 vehicles + pedestrians removed in Phase 31 — read as
          low-fidelity against the rest of the city polish. Steam/smoke
          systems retained: they fit the art-deco vocabulary cleanly. */}
      <HouseSmoke building={gameState.building ?? {}} />
      <SkyscraperSteam />

      {/* Phase 18: 3D card decks live OUTSIDE physics — they're visual only. */}
      <CardDecks
        lastCardDrawn={gameState.lastCardDrawn}
        showingCard={gameState.turnPhase === "showing-card"}
      />

      <OrbitControls
        enablePan={false}
        minDistance={8}
        maxDistance={32}
        minPolarAngle={0.4}
        maxPolarAngle={Math.PI * 0.45}
        target={[0, 0, 0]}
        // Phase 46: damping makes one-finger orbit feel native on touch
        // (and is pleasant with a mouse too — drei updates it per frame).
        enableDamping
        dampingFactor={0.08}
        rotateSpeed={0.55}
        enabled={controlsEnabled}
        onStart={() => {
          controlsRef.current.isDragging = true;
          controlsRef.current.lastDragAt = performance.now();
        }}
        onEnd={() => {
          controlsRef.current.isDragging = false;
          controlsRef.current.lastDragAt = performance.now();
        }}
        onChange={() => {
          if (controlsRef.current.isDragging) {
            controlsRef.current.lastDragAt = performance.now();
          }
        }}
      />
    </>
  );
}

export function GameCanvas({
  view,
  gameState,
  onMoveComplete,
  paused = false,
}: {
  view: "lobby" | "in-game";
  gameState: GameState | null;
  onMoveComplete: (seq: number) => void;
  /** Phase 59 freeze fix: while a Rent Gulag duel is live the board is frozen
   *  AND a second full WebGL canvas (the duel arena overlay) is rendering on top.
   *  Two render loops at once collapsed the framerate to a slideshow ("we went
   *  to the gulag and it froze"). Setting frameloop="never" halts THIS canvas's
   *  rAF entirely (no GPU work) so the duel overlay gets the whole frame budget;
   *  the context is preserved so the board snaps straight back when the duel
   *  ends (turnPhase leaves 'dueling'). The board has nothing to animate during a
   *  duel anyway, so pausing it is invisible to the player. */
  paused?: boolean;
}) {
  return (
    <Canvas
      style={{ position: "fixed", inset: 0, zIndex: 0 }}
      camera={{ position: [0, 3, 8], fov: 45 }}
      frameloop={paused ? "never" : "always"}
      // Phase 50: dpr + shadow type follow the resolved quality tier —
      // low: dpr 1, no shadows; medium: 1.5, plain PCF; high: 2, soft PCF.
      dpr={[1, gfxDprMax()]}
      shadows={GFX_TIER === "low" ? false : GFX_TIER === "high" ? "soft" : true}
      gl={{
        // Phase 44: when the composer is on, AA comes from its multisampled
        // buffer — paying canvas MSAA on top would be wasted GPU time.
        antialias: !POSTFX_ENABLED,
        toneMapping: THREE.ACESFilmicToneMapping,
        toneMappingExposure: 1.08,
      }}
    >
      <color attach="background" args={["#0a1422"]} />
      {view === "in-game" && gameState ? (
        <InGameContent gameState={gameState} onMoveComplete={onMoveComplete} />
      ) : (
        <LobbyContent />
      )}
      <PostFX />
    </Canvas>
  );
}

void THREE;
// Phase 17: removed CameraBreathing — was introducing an unsettling drift even
// when the user wasn't interacting.
// Phase 22: CameraFocus inline component removed — replaced by CameraDirector
// in ./CameraDirector. The director owns intro flyover, dice/card/token/win
// shots, and idle drift; OrbitControls is disabled while it holds a
// high-priority shot.
// Phase 31: Vehicles + Pedestrians removed — Phase 20 tile-level life regressed
// to "specks and toy cars" against the rest of the polish.
