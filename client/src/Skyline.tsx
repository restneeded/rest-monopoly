// Phase 45: background city skyline + fake volumetric light shafts.
//
// A ring of dark tower silhouettes outside the board gives the camera
// something to frame the game against — with the Phase 44 sky-tracking fog
// they dissolve into the horizon instead of reading as floating boxes.
// At night the towers light up (shared emissive window material driven by
// dayNightShared) and three red aviation beacons blink on the tallest
// rooftops. Three additive cones hang over the board as a soft "god ray"
// suggestion from the table lamp — opacity is night-gated and kept far too
// low to ever obstruct gameplay readability.
//
// Budget: 2 InstancedMeshes (towers, windows) + 3 beacon spheres + 3 cones
// = 8 draw calls, ONE throttled useFrame driver, zero per-frame allocation.

import { useFrame } from "@react-three/fiber";
import { memo, useMemo, useRef } from "react";
import * as THREE from "three";
import { dayNightShared } from "./DayNightCycle";
import { makeThrottle } from "./perf";

const TOWER_COUNT = 64;
const WINDOW_COUNT = 180;
const RING_INNER = 17;
const RING_OUTER = 23;
/** Towers must clear the playable square (board half-width + margin). */
const KEEP_OUT = 8.5;

// Deterministic PRNG so StrictMode double-mount yields an identical city.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface TowerSpec {
  x: number;
  z: number;
  w: number;
  h: number;
  d: number;
  rotY: number;
}

function buildCity(): { towers: TowerSpec[]; tallest: TowerSpec[] } {
  const rand = mulberry32(0x45454545);
  const towers: TowerSpec[] = [];
  let guard = 0;
  while (towers.length < TOWER_COUNT && guard < TOWER_COUNT * 30) {
    guard++;
    const ang = rand() * Math.PI * 2;
    const r = RING_INNER + rand() * (RING_OUTER - RING_INNER);
    const x = Math.cos(ang) * r;
    const z = Math.sin(ang) * r;
    if (Math.abs(x) < KEEP_OUT && Math.abs(z) < KEEP_OUT) continue;
    // Tall towers are sparse: cube the roll so most stay squat.
    const tallRoll = rand();
    const h = 1.5 + tallRoll * tallRoll * tallRoll * 5.0;
    // Review fix: every tower faces the board (yaw puts local +Z, the depth
    // face, on the to-origin direction). Window quads can then sit flush on
    // a known face; varied w/d/h keep the silhouette organic without a
    // random yaw that the window placement couldn't account for.
    const tc = Math.atan2(-z, -x);
    towers.push({
      x,
      z,
      w: 0.7 + rand() * 1.4,
      h,
      d: 0.7 + rand() * 1.4,
      rotY: Math.PI / 2 - tc,
    });
  }
  const tallest = [...towers].sort((a, b) => b.h - a.h).slice(0, 3);
  return { towers, tallest };
}

// Review fix: memoized — Skyline takes no props, so re-renders from the
// per-broadcast InGameContent render were pure waste.
export const Skyline = memo(function Skyline() {
  const towersRef = useRef<THREE.InstancedMesh>(null!);
  const windowsRef = useRef<THREE.InstancedMesh>(null!);
  const windowMatRef = useRef<THREE.MeshStandardMaterial>(null!);
  const beaconMatRefs = useRef<(THREE.MeshBasicMaterial | null)[]>([null, null, null]);
  const rayRefs = useRef<(THREE.Mesh | null)[]>([null, null, null]);
  const rayMatRefs = useRef<(THREE.MeshBasicMaterial | null)[]>([null, null, null]);

  const city = useMemo(buildCity, []);

  // Window placement — review fix: towers now face the board (local +Z =
  // to-origin), so the lit face is the DEPTH face at exactly d/2. Jitter
  // runs along the face TANGENT so quads stay in the wall plane, and the
  // quad yaw matches the tower yaw (π/2 − tc puts the plane's +Z normal on
  // the to-origin direction; the previous tc + π/2 was up to 90° off on
  // diagonal-sector towers).
  const windowSpecs = useMemo(() => {
    const rand = mulberry32(0xbeef45);
    const specs: { pos: THREE.Vector3; rotY: number; s: number }[] = [];
    for (let i = 0; i < WINDOW_COUNT; i++) {
      const t = city.towers[Math.floor(rand() * city.towers.length)];
      const tc = Math.atan2(-t.z, -t.x);
      const dirX = Math.cos(tc);
      const dirZ = Math.sin(tc);
      const tanX = -dirZ;
      const tanZ = dirX;
      const faceR = t.d / 2 + 0.015;
      const lateral = (rand() - 0.5) * t.w * 0.6;
      const fy = 0.3 + rand() * (t.h - 0.6);
      specs.push({
        pos: new THREE.Vector3(
          t.x + dirX * faceR + tanX * lateral,
          fy,
          t.z + dirZ * faceR + tanZ * lateral,
        ),
        rotY: Math.PI / 2 - tc,
        s: 0.06 + rand() * 0.05,
      });
    }
    return specs;
  }, [city]);

  // Write the static instance matrices once.
  const initialized = useRef(false);
  useFrame(() => {
    if (initialized.current) return;
    initialized.current = true;
    const m = _tmpMat;
    const q = _tmpQuat;
    const s = _tmpScale;
    const p = _tmpPos;
    const towers = towersRef.current;
    if (towers) {
      const crand = mulberry32(0xc0105);
      city.towers.forEach((t, i) => {
        p.set(t.x, t.h / 2, t.z);
        q.setFromAxisAngle(_UP, t.rotY);
        s.set(t.w, t.h, t.d);
        m.compose(p, q, s);
        towers.setMatrixAt(i, m);
        // Phase 47: per-tower luminance variation (instanceColor multiplies
        // the material color) — a flat single-tone ring read as a cardboard
        // cutout; ±35% with a faint warm/cool split gives the skyline depth.
        const lum = 0.65 + crand() * 0.7;
        const warm = crand() < 0.35;
        _tmpColor.setRGB(
          lum * (warm ? 1.12 : 0.95),
          lum,
          lum * (warm ? 0.9 : 1.15),
        );
        towers.setColorAt(i, _tmpColor);
      });
      towers.instanceMatrix.needsUpdate = true;
      if (towers.instanceColor) towers.instanceColor.needsUpdate = true;
    }
    const windows = windowsRef.current;
    if (windows) {
      windowSpecs.forEach((w, i) => {
        q.setFromAxisAngle(_UP, w.rotY);
        s.set(w.s, w.s * 1.4, 1);
        m.compose(w.pos, q, s);
        windows.setMatrixAt(i, m);
      });
      windows.instanceMatrix.needsUpdate = true;
    }
  });

  // ONE throttled driver for windows + beacons + god rays. Review fix:
  // memoized — a bare call in the component body rebuilt the throttle on
  // every gameState broadcast, resetting its clock each render.
  const _should = useMemo(() => makeThrottle(150), []);
  useFrame(() => {
    if (!_should()) return;
    const nf = dayNightShared.nightFactor;
    const now = performance.now();

    const wm = windowMatRef.current;
    // Phase 47: brighter night windows — more contrast against the darker,
    // luminance-varied towers.
    if (wm) wm.emissiveIntensity = 0.05 + nf * 1.6;

    for (let i = 0; i < 3; i++) {
      const bm = beaconMatRefs.current[i];
      if (bm) {
        // Slow phase-offset blink; full red at night, faint by day.
        const blink = Math.sin(now * 0.0021 + i * 2.1) > 0.2 ? 1 : 0.12;
        const lum = (0.25 + nf * 1.15) * blink;
        bm.color.setRGB(lum, lum * 0.08, lum * 0.06);
      }
      const rm = rayMatRefs.current[i];
      if (rm) rm.opacity = nf * 0.07;
      const ray = rayRefs.current[i];
      if (ray) {
        // Phase 46: a transparent cone at opacity 0 still rasterizes its full
        // footprint — cull the rays entirely while the sun is up.
        ray.visible = nf > 0.02;
        ray.rotation.y = now * 0.00002 * (i % 2 === 0 ? 1 : -1);
      }
    }
  });

  return (
    <group>
      {/* Tower silhouettes */}
      <instancedMesh
        ref={towersRef}
        args={[undefined, undefined, TOWER_COUNT]}
        castShadow={false}
        receiveShadow={false}
        frustumCulled={false}
      >
        <boxGeometry args={[1, 1, 1]} />
        <meshStandardMaterial color="#0e1626" roughness={0.9} metalness={0.05} />
      </instancedMesh>

      {/* Lit windows — one shared emissive material, driven above. */}
      <instancedMesh
        ref={windowsRef}
        args={[undefined, undefined, WINDOW_COUNT]}
        castShadow={false}
        receiveShadow={false}
        frustumCulled={false}
      >
        <planeGeometry args={[1, 1]} />
        <meshStandardMaterial
          ref={windowMatRef}
          color="#0a0f1a"
          emissive="#ffd98a"
          emissiveIntensity={0.05}
          side={THREE.DoubleSide}
        />
      </instancedMesh>

      {/* Aviation beacons on the 3 tallest rooftops. */}
      {city.tallest.map((t, i) => (
        <mesh key={`beacon-${i}`} position={[t.x, t.h + 0.08, t.z]} castShadow={false}>
          <sphereGeometry args={[0.07, 8, 8]} />
          <meshBasicMaterial
            ref={(m) => { beaconMatRefs.current[i] = m; }}
            color="#420a08"
            toneMapped={false}
          />
        </mesh>
      ))}

      {/* Fake god rays — additive cones from the "table lamp" above. */}
      {RAY_SPECS.map((r, i) => (
        <mesh
          key={`ray-${i}`}
          ref={(m) => { rayRefs.current[i] = m; }}
          position={[r.x, 7.5, r.z]}
          rotation={[0, 0, r.tilt]}
          castShadow={false}
          receiveShadow={false}
          renderOrder={1}
        >
          <coneGeometry args={[2.6, 13, 24, 1, true]} />
          <meshBasicMaterial
            ref={(m) => { rayMatRefs.current[i] = m; }}
            color="#ffe9b8"
            transparent
            opacity={0}
            blending={THREE.AdditiveBlending}
            depthWrite={false}
            side={THREE.DoubleSide}
          />
        </mesh>
      ))}
    </group>
  );
});

const RAY_SPECS = [
  { x: 0, z: 0, tilt: 0 },
  { x: -2.2, z: 1.6, tilt: 0.10 },
  { x: 2.4, z: -1.8, tilt: -0.12 },
];

const _tmpMat = new THREE.Matrix4();
const _tmpColor = new THREE.Color();
const _tmpQuat = new THREE.Quaternion();
const _tmpScale = new THREE.Vector3();
const _tmpPos = new THREE.Vector3();
const _UP = new THREE.Vector3(0, 1, 0);
