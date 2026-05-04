// Phase 20: animated cars/trains on railroad tiles.
//
// Each of the 4 railroads (5, 15, 25, 35) gets a small 1930s-style vehicle
// that drives along the LENGTH of its tile, in the natural CCW direction
// of board travel. When it slides off one end, it re-emerges from the other.
//
// Geometry per vehicle:
//   - body Box (~0.4 × 0.12 × 0.18) dark red / black
//   - cab Box on top (smaller)
//   - emissive yellow window strip
//   - 2 small wheel cylinders (rotated for rolling)
//   - 2 of the 4 are "trains" (smokestack + tiny pulsing white emissive puff)
//
// We compute, per railroad tile, the local axis along which the vehicle
// travels, and place the vehicle on the tile face at y ≈ TILE_THICKNESS + 0.06.
//
// Performance: 4 vehicles × ~5-6 meshes ≈ 20-24 meshes. One useFrame per
// vehicle is fine (n=4); we keep allocations out of the loop.

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { tileTransform, TILE_THICKNESS, RAILROAD_TILES } from "./board";
import { makeThrottle } from "./perf";

// Phase 27: shared geometries. Before, every wheel/body/cab/window cycled
// THREE.BoxGeometry/CylinderGeometry through GC at construction; we now hoist
// them to module scope so all 4 vehicles share the same VBO/IBO uploads. The
// puff sphere material was also re-created per vehicle — the only per-vehicle
// state on it is opacity, which is mutated in useFrame anyway.
const _wheelGeo = new THREE.CylinderGeometry(0.04, 0.04, 0.025, 12);
const _wheelMat = new THREE.MeshStandardMaterial({ color: "#0d0d0d", roughness: 0.7, metalness: 0.5 });
const _bodyGeo = new THREE.BoxGeometry(0.40, 0.12, 0.18);
const _cabGeoTrain = new THREE.BoxGeometry(0.20, 0.09, 0.16);
const _cabGeoCar = new THREE.BoxGeometry(0.22, 0.09, 0.16);
const _windowGeoTrain = new THREE.BoxGeometry(0.15, 0.05, 0.005);
const _windowGeoCar = new THREE.BoxGeometry(0.17, 0.05, 0.005);
const _windowMat = new THREE.MeshStandardMaterial({ color: "#fff5b0", emissive: "#ffd060", emissiveIntensity: 1.1 });
const _smokestackGeo = new THREE.CylinderGeometry(0.022, 0.030, 0.10, 10);
const _smokestackMat = new THREE.MeshStandardMaterial({ color: "#1a1a1a", roughness: 0.7, metalness: 0.4 });
const _puffGeo = new THREE.SphereGeometry(0.06, 10, 8);

const VEHICLE_Y = TILE_THICKNESS + 0.06;
// Distance covered = roughly one tile-length (= SIDE_TILE_WIDTH ≈ 0.889) per
// 6-8 seconds. We model the vehicle traversing slightly more than one
// tile-length so it disappears off the end before re-emerging.
const TRAVEL_DISTANCE = 0.889 + 0.4; // body length buffer
const TRAVEL_SECONDS = 7.0;

// Per-railroad config: along which world axis does the tile run, and which
// direction is "CCW forward" (tile index increases counter-clockwise).
//   tile 5  is on the BOTTOM row (z = +half side). CCW forward = -X.
//   tile 15 is on the LEFT side (x = -half side).  CCW forward = -Z.
//   tile 25 is on the TOP row (z = -half side).    CCW forward = +X.
//   tile 35 is on the RIGHT side (x = +half side). CCW forward = +Z.
function railroadConfig(tileIdx: number): {
  axis: "x" | "z";
  dir: 1 | -1;
  bodyRotY: number; // rotate body so its long axis aligns with motion axis
} {
  switch (tileIdx) {
    case 5:  return { axis: "x", dir: -1, bodyRotY: 0 };           // bottom: body long axis already X
    case 15: return { axis: "z", dir: -1, bodyRotY: Math.PI / 2 }; // left: rotate body to face Z
    case 25: return { axis: "x", dir: +1, bodyRotY: 0 };
    case 35: return { axis: "z", dir: +1, bodyRotY: Math.PI / 2 };
    default: return { axis: "x", dir: 1, bodyRotY: 0 };
  }
}

interface VehicleProps {
  tileIdx: number;
  isTrain: boolean;
  bodyColor: string;
  phase: number; // 0..1, staggered offset so they don't all sync
}

function Vehicle({ tileIdx, isTrain, bodyColor, phase }: VehicleProps) {
  const groupRef = useRef<THREE.Group>(null!);
  const wheel1Ref = useRef<THREE.Mesh>(null!);
  const wheel2Ref = useRef<THREE.Mesh>(null!);
  const puffRef = useRef<THREE.Mesh>(null!);
  const cfg = useMemo(() => railroadConfig(tileIdx), [tileIdx]);
  const tile = useMemo(() => tileTransform(tileIdx), [tileIdx]);

  // Phase 27: pause work when tab is hidden. Vehicles also tolerate a 30Hz
  // animation budget without visible stutter.
  const _throttle = makeThrottle(33);
  useFrame(({ clock }) => {
    if (!_throttle()) return;
    const t = clock.getElapsedTime();
    // u: 0..1 looping
    const u = ((t / TRAVEL_SECONDS) + phase) % 1;
    // Centered offset along axis: from -TRAVEL_DISTANCE/2 to +TRAVEL_DISTANCE/2
    const off = (u - 0.5) * TRAVEL_DISTANCE * cfg.dir;
    if (cfg.axis === "x") {
      groupRef.current.position.x = tile.x + off;
      groupRef.current.position.z = tile.z;
    } else {
      groupRef.current.position.x = tile.x;
      groupRef.current.position.z = tile.z + off;
    }
    groupRef.current.position.y = VEHICLE_Y;
    // Roll wheels: angular = linear / radius. Wheel radius 0.04.
    const linVel = TRAVEL_DISTANCE / TRAVEL_SECONDS; // units/sec
    const ang = (linVel / 0.04) * t;
    if (wheel1Ref.current) wheel1Ref.current.rotation.x = ang * cfg.dir;
    if (wheel2Ref.current) wheel2Ref.current.rotation.x = ang * cfg.dir;
    // Pulsing smoke puff for trains
    if (isTrain && puffRef.current) {
      const pulse = 0.85 + 0.4 * Math.sin(t * 5 + phase * 6);
      const m = puffRef.current.material as THREE.MeshStandardMaterial;
      m.opacity = 0.55 * pulse;
      const s = 0.7 + 0.4 * Math.sin(t * 5 + phase * 6 + 0.7);
      puffRef.current.scale.setScalar(s);
    }
  });

  // Body local geometry — long axis along X by default; bodyRotY rotates to Z.
  return (
    <group ref={groupRef} rotation={[0, cfg.bodyRotY, 0]}>
      {/* Body — shared geometry, per-instance material so colours stay distinct. */}
      <mesh castShadow position={[0, 0, 0]} geometry={_bodyGeo}>
        <meshStandardMaterial color={bodyColor} roughness={0.55} metalness={0.25} />
      </mesh>
      {/* Cab / roof */}
      <mesh
        castShadow
        position={[isTrain ? -0.06 : 0.04, 0.10, 0]}
        geometry={isTrain ? _cabGeoTrain : _cabGeoCar}
      >
        <meshStandardMaterial color={bodyColor} roughness={0.55} metalness={0.30} />
      </mesh>
      {/* Window strips — shared geometry + shared material. */}
      <mesh position={[isTrain ? -0.06 : 0.04, 0.105, 0.082]} geometry={isTrain ? _windowGeoTrain : _windowGeoCar} material={_windowMat} />
      <mesh position={[isTrain ? -0.06 : 0.04, 0.105, -0.082]} geometry={isTrain ? _windowGeoTrain : _windowGeoCar} material={_windowMat} />
      {/* Wheels — small cylinders rotated to roll on Z axis. Shared geo + mat. */}
      <mesh ref={wheel1Ref} castShadow position={[-0.13, -0.04, 0.10]} rotation={[0, 0, Math.PI / 2]} geometry={_wheelGeo} material={_wheelMat} />
      <mesh ref={wheel2Ref} castShadow position={[0.13, -0.04, 0.10]} rotation={[0, 0, Math.PI / 2]} geometry={_wheelGeo} material={_wheelMat} />
      <mesh castShadow position={[-0.13, -0.04, -0.10]} rotation={[0, 0, Math.PI / 2]} geometry={_wheelGeo} material={_wheelMat} />
      <mesh castShadow position={[0.13, -0.04, -0.10]} rotation={[0, 0, Math.PI / 2]} geometry={_wheelGeo} material={_wheelMat} />

      {isTrain && (
        <>
          {/* Smokestack — shared geo + material across all trains. */}
          <mesh castShadow position={[0.13, 0.20, 0]} geometry={_smokestackGeo} material={_smokestackMat} />
          {/* Steam puff — shared geo, per-vehicle material because we mutate opacity. */}
          <mesh ref={puffRef} position={[0.13, 0.30, 0]} geometry={_puffGeo}>
            <meshStandardMaterial
              color="#ffffff"
              emissive="#ffffff"
              emissiveIntensity={0.3}
              transparent
              opacity={0.55}
            />
          </mesh>
        </>
      )}
    </group>
  );
}

export function Vehicles() {
  // 4 vehicles, 2 are trains (5, 25), 2 are cars (15, 35).
  // Stagger phases so they don't appear at identical positions.
  const colors = ["#5e1a1a", "#1a1a1a", "#5e1a1a", "#1a1a1a"];
  const trainAt: Record<number, boolean> = { 5: true, 15: false, 25: true, 35: false };
  const phases = [0.0, 0.25, 0.5, 0.75];
  return (
    <group>
      {RAILROAD_TILES.map((idx, i) => (
        <Vehicle
          key={idx}
          tileIdx={idx}
          isTrain={trainAt[idx]}
          bodyColor={colors[i]}
          phase={phases[i]}
        />
      ))}
    </group>
  );
}
