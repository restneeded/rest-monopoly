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
//   - Camera-shake offset is applied AFTER the focus lerp so it doesn't fight
//     with focus tracking.

import { Canvas, useThree, useFrame } from "@react-three/fiber";
import { OrbitControls, Sparkles } from "@react-three/drei";
import { Physics } from "@react-three/rapier";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { Mesh, PerspectiveCamera } from "three";
import { Board } from "./Board";
import { DiceArena } from "./DiceArena";
import { CardDecks } from "./CardDecks";
import { CityCenter } from "./CityCenter";
import { Vehicles } from "./Vehicles";
import { Pedestrians } from "./Pedestrians";
import { HouseSmoke, SkyscraperSteam } from "./Smoke";
import { Tokens, TokenLandingFX } from "./Tokens";
import type { GameState } from "./types";
import { BOARD_SIZE, tileTransform } from "./board";
import { easeInOutCubic, clamp01, lerp } from "./anim";
import { shakeEnvelope } from "./shake";

function SpinningKnot() {
  const ref = useRef<Mesh>(null!);
  useFrame((_, delta) => {
    ref.current.rotation.x += delta * 0.15;
    ref.current.rotation.y += delta * 0.25;
  });
  return (
    <mesh ref={ref} position={[0, 0, 0]} castShadow>
      <torusKnotGeometry args={[1.4, 0.45, 128, 24, 2, 3]} />
      <meshStandardMaterial color="#3498db" roughness={0.3} metalness={0.4} />
    </mesh>
  );
}

function LobbyContent() {
  return (
    <>
      <ambientLight intensity={0.6} />
      <directionalLight position={[5, 8, 4]} intensity={1.4} />
      <directionalLight position={[-4, 2, -3]} intensity={0.4} color="#a370ff" />
      <SpinningKnot />
    </>
  );
}

// Phase 12: pulled camera ~1u down + ~1u closer for a more cinematic feel.
const DEFAULT_CAMERA_POS: [number, number, number] = [0, 11.5, 13];
const DEFAULT_FOV = 45;
const FOCUSED_FOV = 42;
const FOCUS_LERP = 0.05;
const SUPPRESS_AFTER_DRAG_MS = 3000;
const SHAKE_AMPLITUDE = 0.18;

interface CameraFocusProps {
  activeTokenWorldPos: [number, number, number] | null;
  finished: boolean;
  controlsRef: React.MutableRefObject<{ isDragging: boolean; lastDragAt: number }>;
}

function CameraFocus({ activeTokenWorldPos, finished, controlsRef }: CameraFocusProps) {
  const { camera } = useThree();
  const flyoverStartRef = useRef<number | null>(null);

  useFrame(() => {
    const cam = camera as PerspectiveCamera;

    if (finished) {
      if (flyoverStartRef.current == null) flyoverStartRef.current = performance.now();
      const elapsed = performance.now() - flyoverStartRef.current;
      const tRaw = clamp01(elapsed / 4000);
      const startR = 17;
      const endR = 24;
      const r = lerp(startR, endR, tRaw);
      const angle = Math.PI * 0.25 + tRaw * Math.PI * 0.6;
      const targetX = Math.cos(angle) * r;
      const targetZ = Math.sin(angle) * r;
      const targetY = 16 + 2 * Math.sin(elapsed / 900);

      cam.position.x = lerp(cam.position.x, targetX, 0.04);
      cam.position.y = lerp(cam.position.y, targetY, 0.04);
      cam.position.z = lerp(cam.position.z, targetZ, 0.04);
      cam.lookAt(0, 0.5, 0);
      cam.fov = lerp(cam.fov, 38, 0.04);
      cam.updateProjectionMatrix();
      return;
    } else {
      flyoverStartRef.current = null;
    }

    const sinceDrag = performance.now() - controlsRef.current.lastDragAt;
    const suppressed = sinceDrag < SUPPRESS_AFTER_DRAG_MS;
    if (!suppressed) {
      const targetFov = activeTokenWorldPos ? FOCUSED_FOV : DEFAULT_FOV;
      cam.fov = lerp(cam.fov, targetFov, FOCUS_LERP);

      if (activeTokenWorldPos) {
        const tx = activeTokenWorldPos[0] * 0.3;
        const tz = activeTokenWorldPos[2] * 0.3;
        const desiredX = DEFAULT_CAMERA_POS[0] + tx * 0.25;
        const desiredZ = DEFAULT_CAMERA_POS[2] + tz * 0.25;
        cam.position.x = lerp(cam.position.x, desiredX, FOCUS_LERP);
        cam.position.z = lerp(cam.position.z, desiredZ, FOCUS_LERP);
      }
    }

    // PHASE 12: camera-shake overlay. Applied AFTER focus lerp so shake reads
    // as a transient jitter instead of fighting with the slow focus motion.
    const env = shakeEnvelope(performance.now());
    if (env > 0) {
      const t = performance.now();
      // High-frequency 2-axis jitter; the envelope decays it to nothing.
      const dx = Math.sin(t * 0.085) * env * SHAKE_AMPLITUDE;
      const dy = Math.sin(t * 0.121 + 1.7) * env * SHAKE_AMPLITUDE * 0.6;
      cam.position.x += dx;
      cam.position.y += dy;
    }

    cam.updateProjectionMatrix();
  });

  void easeInOutCubic;
  return null;
}

function CameraSetup({ position, lookAt = [0, 0, 0] as [number, number, number] }: { position: [number, number, number]; lookAt?: [number, number, number] }) {
  const { camera } = useThree();
  useEffect(() => {
    camera.position.set(...position);
    camera.lookAt(...lookAt);
    (camera as PerspectiveCamera).fov = DEFAULT_FOV;
    camera.updateProjectionMatrix();
  }, [camera, position, lookAt]);
  return null;
}

interface InGameProps {
  gameState: GameState;
  onMoveComplete: (seq: number) => void;
}

function InGameContent({ gameState, onMoveComplete }: InGameProps) {
  const controlsRef = useRef<{ isDragging: boolean; lastDragAt: number }>({
    isDragging: false,
    lastDragAt: 0,
  });

  const activeTokenWorldPos = useMemo<[number, number, number] | null>(() => {
    const active = gameState.players[gameState.currentTurnIdx];
    if (!active || active.bankrupt || active.disconnected) return null;
    const t = tileTransform(active.position);
    return [t.x, 0, t.z];
  }, [gameState.players, gameState.currentTurnIdx]);

  const finished = gameState.phase === "finished";
  const spotlightWinnerId = finished ? gameState.winnerId : null;

  return (
    <>
      <CameraSetup position={DEFAULT_CAMERA_POS} />
      <CameraFocus
        activeTokenWorldPos={activeTokenWorldPos}
        finished={finished}
        controlsRef={controlsRef}
      />

      {/* Phase 16 lighting: warmer key, softer fill, deeper rim, larger softer shadows. */}
      <ambientLight intensity={0.42} color="#fbe8ce" />
      <hemisphereLight intensity={0.35} color="#ffe9b8" groundColor="#0a3520" />
      <directionalLight
        position={[8, 16, 7]}
        intensity={1.45}
        color="#fff2dc"
        castShadow
        shadow-mapSize-width={3072}
        shadow-mapSize-height={3072}
        shadow-radius={6}
        shadow-bias={-0.0004}
        shadow-camera-near={1}
        shadow-camera-far={42}
        shadow-camera-left={-(BOARD_SIZE / 2 + 3)}
        shadow-camera-right={BOARD_SIZE / 2 + 3}
        shadow-camera-top={BOARD_SIZE / 2 + 3}
        shadow-camera-bottom={-(BOARD_SIZE / 2 + 3)}
      />
      <directionalLight position={[-8, 7, -6]} intensity={0.42} color="#bdd2ff" />
      <directionalLight position={[0, 12, -11]} intensity={0.38} color="#ffd6a0" />

      <Sparkles
        count={20}
        scale={[BOARD_SIZE * 1.15, 0.6, BOARD_SIZE * 1.15]}
        size={2.5}
        speed={0.25}
        opacity={0.55}
        color="#ffe9b8"
        position={[0, 0.4, 0]}
      />

      <Physics gravity={[0, -9.81, 0]}>
        <Board ownership={gameState.propertyOwnership} players={gameState.players} building={gameState.building} lastMove={gameState.lastMove} />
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
      </Physics>

      {/* Phase 19: stylized 3D city in the inner board area — purely visual, no physics. */}
      <CityCenter />

      {/* Phase 20: tile-level life — animated cars on railroads, pedestrians on
          select tiles, chimney smoke for houses, and steam from the centerpiece. */}
      <Vehicles />
      <Pedestrians />
      <HouseSmoke building={gameState.building} />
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
        enabled={!finished}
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
}: {
  view: "lobby" | "in-game";
  gameState: GameState | null;
  onMoveComplete: (seq: number) => void;
}) {
  return (
    <Canvas
      style={{ position: "fixed", inset: 0, zIndex: 0 }}
      camera={{ position: [0, 3, 8], fov: 45 }}
      dpr={[1, 2]}
      shadows="soft"
      gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.05 }}
    >
      <color attach="background" args={["#0a1422"]} />
      {view === "in-game" && gameState ? (
        <InGameContent gameState={gameState} onMoveComplete={onMoveComplete} />
      ) : (
        <LobbyContent />
      )}
    </Canvas>
  );
}

void THREE;
// Phase 17: removed CameraBreathing — was introducing an unsettling drift even
// when the user wasn't interacting. Camera now stays static at the default
// position, with only OrbitControls and CameraFocus moving it.
