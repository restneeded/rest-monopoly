// Single persistent <Canvas> that swaps content based on the current view.
//
// Phase 9 polish layered on top:
//   - Camera auto-focus on the active player's token: ease FOV 50→45 and pan
//     the camera target slightly toward the active token over ~1s.
//   - User-interaction suppression: dragging the OrbitControls suppresses
//     auto-focus for 3s.
//   - Win celebration flyover: when gameState.phase === "finished", camera
//     pulls back wide and slowly orbits over 4s.
//   - Subtle ambient board-base sparkles (drei <Sparkles>).

import { Canvas, useThree, useFrame } from "@react-three/fiber";
import { OrbitControls, Sparkles } from "@react-three/drei";
import { Physics } from "@react-three/rapier";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { Mesh, PerspectiveCamera } from "three";
import { Board } from "./Board";
import { DiceArena } from "./DiceArena";
import { Tokens } from "./Tokens";
import type { GameState } from "./types";
import { BOARD_SIZE, tileTransform } from "./board";
import { easeInOutCubic, clamp01, lerp } from "./anim";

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

const DEFAULT_CAMERA_POS: [number, number, number] = [0, 14, 11];
const DEFAULT_FOV = 50;
const FOCUSED_FOV = 45;
const FOCUS_LERP = 0.05;          // per-frame interpolation
const SUPPRESS_AFTER_DRAG_MS = 3000;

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

    // ---- Win celebration flyover: takes precedence over normal focus. ----
    if (finished) {
      if (flyoverStartRef.current == null) flyoverStartRef.current = performance.now();
      const elapsed = performance.now() - flyoverStartRef.current;
      const tRaw = clamp01(elapsed / 4000);
      // Pull camera back wide and orbit slowly.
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

    // ---- Suppression after user drag. ----
    const sinceDrag = performance.now() - controlsRef.current.lastDragAt;
    const suppressed = sinceDrag < SUPPRESS_AFTER_DRAG_MS;
    if (suppressed) return;

    // ---- Default: ease FOV + pan toward active token's XZ pos. ----
    const targetFov = activeTokenWorldPos ? FOCUSED_FOV : DEFAULT_FOV;
    cam.fov = lerp(cam.fov, targetFov, FOCUS_LERP);

    // Pan: blend the OrbitControls target between the board center (0,0,0)
    // and a point 30% of the way toward the active token (XZ only).
    if (activeTokenWorldPos) {
      const tx = activeTokenWorldPos[0] * 0.3;
      const tz = activeTokenWorldPos[2] * 0.3;
      // Adjust look-at by reading current target from controls (target is set
      // in OrbitControls — for simplicity we just keep camera roughly looking
      // at slightly-offset center via direct lookAt).
      // Note: we don't actually move OrbitControls.target since that fights
      // with user drag; instead we slightly tilt the camera position toward
      // the active player's side over time.
      const desiredX = DEFAULT_CAMERA_POS[0] + tx * 0.35;
      const desiredZ = DEFAULT_CAMERA_POS[2] + tz * 0.35;
      cam.position.x = lerp(cam.position.x, desiredX, FOCUS_LERP);
      cam.position.z = lerp(cam.position.z, desiredZ, FOCUS_LERP);
    }

    cam.updateProjectionMatrix();
  });

  // eased — referenced to keep import in scope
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
  // Track OrbitControls drag state — used to suppress auto-focus.
  const controlsRef = useRef<{ isDragging: boolean; lastDragAt: number }>({
    isDragging: false,
    lastDragAt: 0,
  });

  // Compute the world-XZ position of the active player's token (if any).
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

      <ambientLight intensity={0.55} />
      <directionalLight
        position={[10, 15, 5]}
        intensity={1.6}
        castShadow
        shadow-mapSize-width={2048}
        shadow-mapSize-height={2048}
        shadow-bias={-0.0005}
        shadow-camera-near={1}
        shadow-camera-far={40}
        shadow-camera-left={-(BOARD_SIZE / 2 + 2)}
        shadow-camera-right={BOARD_SIZE / 2 + 2}
        shadow-camera-top={BOARD_SIZE / 2 + 2}
        shadow-camera-bottom={-(BOARD_SIZE / 2 + 2)}
      />
      <directionalLight position={[-8, 6, -6]} intensity={0.5} color="#cfd8ff" />

      {/* Phase 9: ambient board-base sparkles (very low density, wide). */}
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
        <Board ownership={gameState.propertyOwnership} players={gameState.players} building={gameState.building} />
        <Tokens
          players={gameState.players}
          lastMove={gameState.lastMove}
          onMoveComplete={onMoveComplete}
          currentTurnIdx={gameState.currentTurnIdx}
          spotlightWinnerId={spotlightWinnerId}
        />
        <DiceArena gameState={gameState} />
      </Physics>

      <OrbitControls
        enablePan={false}
        minDistance={6}
        maxDistance={32}
        minPolarAngle={0.2}
        maxPolarAngle={Math.PI / 2 - 0.05}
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
      camera={{ position: [0, 3, 8], fov: 50 }}
      dpr={[1, 2]}
      shadows
    >
      <color attach="background" args={["#0a1628"]} />
      {view === "in-game" && gameState ? (
        <InGameContent gameState={gameState} onMoveComplete={onMoveComplete} />
      ) : (
        <LobbyContent />
      )}
    </Canvas>
  );
}

// keep referenced
void THREE;
