// Single persistent <Canvas> that swaps content based on the current view.
// Keeping a single Canvas avoids GL-context teardown when toggling views.
//
// Phase 4: in-game scene now wraps its world in <Physics> and renders the
// physics dice arena alongside the board + tokens. Lighting/shadows bumped
// so the GLB tokens read with depth.

import { Canvas, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { Physics } from "@react-three/rapier";
import { useEffect, useRef } from "react";
import type { Mesh } from "three";
import { useFrame } from "@react-three/fiber";
import { Board } from "./Board";
import { DiceArena } from "./DiceArena";
import { Tokens } from "./Tokens";
import type { GameState } from "./types";
import { BOARD_SIZE } from "./board";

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

/**
 * Camera + controls are owned by InGameContent (not the parent <Canvas>) because
 * we need to switch the camera when the view changes. The lobby view used a
 * default-positioned camera at [0,3,8]; in-game we want a tilted top-down.
 */
function CameraSetup({ position, lookAt = [0, 0, 0] as [number, number, number] }: { position: [number, number, number]; lookAt?: [number, number, number] }) {
  const { camera } = useThree();
  useEffect(() => {
    camera.position.set(...position);
    camera.lookAt(...lookAt);
    camera.updateProjectionMatrix();
  }, [camera, position, lookAt]);
  return null;
}

interface InGameProps {
  gameState: GameState;
  onMoveComplete: (seq: number) => void;
}

function InGameContent({ gameState, onMoveComplete }: InGameProps) {
  return (
    <>
      <CameraSetup position={[0, 14, 11]} />
      {/* Bumped a touch so tinted GLBs don't go pitch-black on undersides. */}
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

      <Physics gravity={[0, -9.81, 0]}>
        <Board ownership={gameState.propertyOwnership} players={gameState.players} building={gameState.building} />
        <Tokens
          players={gameState.players}
          lastMove={gameState.lastMove}
          onMoveComplete={onMoveComplete}
        />
        <DiceArena gameState={gameState} />
      </Physics>

      <OrbitControls
        enablePan={false}
        minDistance={8}
        maxDistance={28}
        // Constrain pitch so the camera never flips upside-down or sits flat with the board.
        minPolarAngle={0.2}
        maxPolarAngle={Math.PI / 2 - 0.05}
        target={[0, 0, 0]}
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
