// Phase 60 (AAA): Rent Gulag — first-person WEAPON VIEWMODEL.
//
// The biggest missing FPS cue: in first-person DuelScene hides the self body, and
// the world rifle is parented to that hidden body — so your OWN gun was invisible.
// A view-anchored weapon is what makes the duel read as a first-person shooter.
//
// IMPLEMENTATION: we do NOT use a separate overlay scene (that fights the post
// composer for control of the render). Instead the gun is a normal scene child
// that we PIN to the camera every frame — copy the camera's world position +
// orientation, then translate in camera-local space to the lower-right, then add
// idle sway + the per-shot recoil kick (read from the shared duelRecoil channel).
// Because it lives in the main scene it gets the same lighting, env reflections,
// tone map and bloom as everything else — composer-safe by construction.
//
// Only mounts for a LIVE combatant (not spectator, not the kill-cam, not low tier,
// not when dead). Reuses the shipped rifle.glb via useRifleModel (a fresh clone).

import { Suspense, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { useRifleModel } from "./duelAssets";
import { duelRecoilEnvelope } from "./duelRecoil";
import { isDuelAds } from "./duelAds";
import type { DuelClientState } from "./useDuel";
import type { GfxTier } from "./perf";

// Rest (hip) pose in CAMERA-LOCAL space: right, down, forward (−Z is forward).
const REST_X = 0.22;
const REST_Y = -0.2;
const REST_Z = -0.5;
// Aimed (ADS) pose: gun pulled to screen centre, sights raised to the crosshair,
// drawn a touch closer to the lens. Blended in/out so the raise reads smoothly.
const ADS_X = 0.0;
const ADS_Y = -0.052;
const ADS_Z = -0.4;

function ViewmodelInner({ tier }: { tier: GfxTier }): JSX.Element {
  const camera = useThree((s) => s.camera);
  const rifle = useRifleModel(); // fresh clone, normalised to ~0.7m
  const groupRef = useRef<THREE.Group>(null);
  const flashRef = useRef<THREE.Group>(null);
  const flashMat = useRef<THREE.MeshBasicMaterial>(null);
  const flashLight = useRef<THREE.PointLight>(null);
  const sway = useRef(0);
  const ads = useRef(0); // 0 = hip, 1 = aimed (smoothed, matches camera zoom)
  const high = tier === "high";

  useFrame((_, dt) => {
    const g = groupRef.current;
    if (!g) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const rec = duelRecoilEnvelope(now);
    ads.current += ((isDuelAds() ? 1 : 0) - ads.current) * Math.min(1, dt * 12);
    const a = ads.current;
    sway.current += dt;
    // Idle sway fades out as we aim (steady hold on the sights).
    const swayK = 1 - a * 0.85;
    const sx = Math.sin(sway.current * 1.3) * 0.004 * swayK;
    const sy = Math.sin(sway.current * 0.9) * 0.004 * swayK;

    // Blend hip → aimed pose, then add recoil. (1 − a) keeps recoil from
    // shoving the gun off-centre while sighted, but still gives a kick.
    const restX = REST_X + (ADS_X - REST_X) * a;
    const restY = REST_Y + (ADS_Y - REST_Y) * a;
    const restZ = REST_Z + (ADS_Z - REST_Z) * a;

    // Pin to the camera, then offset in camera-local space + recoil.
    g.position.copy(camera.position);
    g.quaternion.copy(camera.quaternion);
    g.translateX(restX + sx);
    g.translateY(restY + sy + rec * 0.01);
    g.translateZ(restZ + rec * 0.03); // recoil pulls the gun back toward the lens
    g.rotateX(rec * 0.06 * (1 - a * 0.6)); // muzzle climb (subtle; damped while aiming)

    // Muzzle flash: bright only in the first ~75ms of the recoil window. Bloom
    // turns this into a real flash; the point-light kicks the hands + cover.
    const flashK = Math.max(0, rec - 0.5) * 2; // 0..1
    const fg = flashRef.current;
    if (fg) {
      const on = flashK > 0.02;
      fg.visible = on;
      if (on) fg.scale.setScalar(0.09 * (0.7 + Math.random() * 0.5));
    }
    if (flashMat.current) flashMat.current.opacity = flashK;
    if (flashLight.current) flashLight.current.intensity = high ? 420 * flashK : 0;
  });

  return (
    <group ref={groupRef}>
      {/* model forward is −Z after the PI yaw (matches the world RifleProp). */}
      <primitive object={rifle} rotation={[0, Math.PI, 0]} />
      {/* Muzzle flash at the barrel tip (~0.4m ahead of the gun centre). */}
      <group ref={flashRef} position={[0, -0.01, -0.42]} visible={false}>
        <mesh>
          <sphereGeometry args={[1, 8, 6]} />
          <meshBasicMaterial ref={flashMat} color="#fff1b0" transparent opacity={0} toneMapped={false} depthWrite={false} blending={THREE.AdditiveBlending} />
        </mesh>
        {high && <pointLight ref={flashLight} color="#ffd98a" intensity={0} distance={5} decay={2} />}
      </group>
    </group>
  );
}

export function DuelViewmodel({ duel, tier }: { duel: DuelClientState; tier: GfxTier }): JSX.Element | null {
  const role = duel.role;
  const combatant = role === "lander" || role === "owner";
  const ending = duel.phase === "ending" || duel.outcome != null;
  const self = combatant ? duel.fighters[role] : null;
  if (tier === "low" || !combatant || !self || !self.alive || ending) return null;
  return (
    <Suspense fallback={null}>
      <ViewmodelInner tier={tier} />
    </Suspense>
  );
}
