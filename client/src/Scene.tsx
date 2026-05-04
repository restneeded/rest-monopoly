// Lobby-idle 3D scene. Pre-game decorative view.
// Designed to be guaranteed-visible: fixed camera, big mesh at origin,
// strong directional + ambient light, slow auto-rotation.

import { Canvas, useFrame } from "@react-three/fiber";
import { useRef } from "react";
import type { Mesh } from "three";

function SpinningKnot() {
  const ref = useRef<Mesh>(null!);
  useFrame((_, delta) => {
    ref.current.rotation.x += delta * 0.15;
    ref.current.rotation.y += delta * 0.25;
  });
  return (
    <mesh ref={ref} position={[0, 0, 0]} castShadow>
      {/* radius=1.4, tube=0.45, tubularSegs=128, radialSegs=24, p=2, q=3 */}
      <torusKnotGeometry args={[1.4, 0.45, 128, 24, 2, 3]} />
      <meshStandardMaterial color="#3498db" roughness={0.3} metalness={0.4} />
    </mesh>
  );
}

// Canvas helper: explicitly aim the camera at origin on mount.
// R3F's default camera looks down -Z but doesn't lookAt(0,0,0) — when the
// camera is elevated, geometry near origin ends up below the frustum.
// (This is why the phase 1 green plane was invisible.)
const lookAtOrigin = ({ camera }: { camera: { lookAt: (x: number, y: number, z: number) => void } }) => {
  camera.lookAt(0, 0, 0);
};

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

function InGameContent() {
  return (
    <>
      <ambientLight intensity={0.6} />
      <directionalLight position={[6, 10, 6]} intensity={1.4} />
      {/* Big tilted plane to suggest a board, plus a marker cube on top. */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.5, 0]}>
        <planeGeometry args={[14, 14]} />
        <meshStandardMaterial color="#2d6a4f" />
      </mesh>
      <mesh position={[0, 0.5, 0]}>
        <boxGeometry args={[1.6, 1.6, 1.6]} />
        <meshStandardMaterial color="#f1c40f" />
      </mesh>
    </>
  );
}

// Single Canvas that swaps its content based on view. Avoids GL-context
// teardown when toggling between lobby and in-game (which was causing
// "WebGLRenderer: Context Lost" + a blank scene on transition).
export function GameCanvas({ view }: { view: "lobby" | "in-game" }) {
  return (
    <Canvas
      style={{ position: "fixed", inset: 0, zIndex: 0 }}
      camera={{ position: [0, 3, 8], fov: 50 }}
      dpr={[1, 2]}
      onCreated={lookAtOrigin}
    >
      <color attach="background" args={["#0a1628"]} />
      {view === "in-game" ? <InGameContent /> : <LobbyContent />}
    </Canvas>
  );
}
