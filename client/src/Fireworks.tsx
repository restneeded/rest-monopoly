// Phase 26: 3D fireworks layer for the win celebration.
//
// Spawns rocket → burst sequences at randomized positions over the city. Each
// rocket is a single bright trail that ascends with a slight curve, then on
// detonation transforms into a radial burst of particles that expand outward,
// fade, and fall under gravity. Each burst owns its own THREE.Points geometry
// so we can colour the whole burst from a small palette (winner color biased).
//
// Performance:
//   - Pure THREE.Points / BufferGeometry — no instancing libs, ~80 particles
//     per burst, ~2 simultaneous bursts at peak. Cheap on GPU.
//   - active=false → component returns null and clears all bursts. Zero cost
//     when not celebrating.
//   - Burst objects are pooled via local refs and disposed on unmount.
//
// Reuses the existing additive-blended particle aesthetic from Phase 9 money
// flow, but in 3D world space rather than screen overlay.

import { useFrame } from "@react-three/fiber";
import { isVisible } from "./perf";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

const G = -9.8;            // gravity (units/sec^2)
// Phase 46: halved bursts + slower cadence on mobile (see useFrame).
import { IS_MOBILE } from "./perf";
const PARTICLES_PER_BURST = IS_MOBILE ? 40 : 80;
const BURST_LIFETIME = 2.4; // seconds for particles to fade
const ROCKET_LIFETIME = 1.1; // seconds before detonation

type BurstStage = "rocket" | "burst" | "dead";

interface Burst {
  id: number;
  stage: BurstStage;
  startedAt: number;
  // Rocket
  rocketStart: THREE.Vector3;
  rocketTarget: THREE.Vector3;
  rocketTrail: THREE.Points;
  // Burst
  burstPoints: THREE.Points;
  velocities: Float32Array; // 3 per particle
  ages: Float32Array;       // 1 per particle
  hue: number;              // 0..1
}

interface FireworksProps {
  active: boolean;
  /** Optional palette bias — winner's token color hex. */
  winnerColor?: string | null;
}

const SPAWN_RADIUS_X = 9;
const SPAWN_RADIUS_Z = 9;
const BURST_HEIGHT_MIN = 7;
const BURST_HEIGHT_MAX = 12;

export function Fireworks({ active, winnerColor }: FireworksProps) {
  const groupRef = useRef<THREE.Group>(null!);
  const burstsRef = useRef<Burst[]>([]);
  const idRef = useRef(0);
  const lastSpawnRef = useRef(0);
  const startedAtRef = useRef(0);

  // Convert winnerColor hex → hue 0..1 once.
  const winnerHue = useMemo(() => {
    if (!winnerColor) return null;
    const c = new THREE.Color(winnerColor);
    const hsl = { h: 0, s: 0, l: 0 };
    c.getHSL(hsl);
    return hsl.h;
  }, [winnerColor]);

  // Reset bursts when toggling off.
  useEffect(() => {
    if (!active) {
      const grp = groupRef.current;
      if (grp) {
        for (const b of burstsRef.current) {
          grp.remove(b.rocketTrail);
          grp.remove(b.burstPoints);
          b.rocketTrail.geometry.dispose();
          (b.rocketTrail.material as THREE.Material).dispose();
          b.burstPoints.geometry.dispose();
          (b.burstPoints.material as THREE.Material).dispose();
        }
      }
      burstsRef.current = [];
      return;
    }
    startedAtRef.current = performance.now();
    lastSpawnRef.current = 0;
  }, [active]);

  function spawnBurst(now: number) {
    const grp = groupRef.current;
    if (!grp) return;

    // Pick a target detonation point.
    const tx = (Math.random() * 2 - 1) * SPAWN_RADIUS_X;
    const tz = (Math.random() * 2 - 1) * SPAWN_RADIUS_Z;
    const ty = BURST_HEIGHT_MIN + Math.random() * (BURST_HEIGHT_MAX - BURST_HEIGHT_MIN);
    const target = new THREE.Vector3(tx, ty, tz);
    const start = new THREE.Vector3(tx + (Math.random() * 2 - 1) * 1.5, 0.3, tz + (Math.random() * 2 - 1) * 1.5);

    // Hue: biased toward winner's color about 35% of the time, otherwise full spectrum.
    let hue: number;
    if (winnerHue != null && Math.random() < 0.35) {
      hue = (winnerHue + (Math.random() * 0.08 - 0.04) + 1) % 1;
    } else {
      hue = Math.random();
    }

    // ---- Rocket trail ----
    // 16-vertex line of fading dots from rocket start to current rocket pos.
    const TRAIL_LEN = 16;
    const trailGeo = new THREE.BufferGeometry();
    const trailPos = new Float32Array(TRAIL_LEN * 3);
    const trailCol = new Float32Array(TRAIL_LEN * 3);
    for (let i = 0; i < TRAIL_LEN; i++) {
      trailPos[i * 3] = start.x;
      trailPos[i * 3 + 1] = start.y;
      trailPos[i * 3 + 2] = start.z;
      const c = new THREE.Color().setHSL(hue, 0.9, 0.7);
      trailCol[i * 3] = c.r;
      trailCol[i * 3 + 1] = c.g;
      trailCol[i * 3 + 2] = c.b;
    }
    trailGeo.setAttribute("position", new THREE.BufferAttribute(trailPos, 3));
    trailGeo.setAttribute("color", new THREE.BufferAttribute(trailCol, 3));
    const trailMat = new THREE.PointsMaterial({
      size: 0.18,
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const rocketTrail = new THREE.Points(trailGeo, trailMat);
    grp.add(rocketTrail);

    // ---- Burst points (pre-allocated, hidden until detonation) ----
    const burstGeo = new THREE.BufferGeometry();
    const burstPos = new Float32Array(PARTICLES_PER_BURST * 3);
    const burstCol = new Float32Array(PARTICLES_PER_BURST * 3);
    const velocities = new Float32Array(PARTICLES_PER_BURST * 3);
    const ages = new Float32Array(PARTICLES_PER_BURST);
    const baseColor = new THREE.Color().setHSL(hue, 0.9, 0.65);
    for (let i = 0; i < PARTICLES_PER_BURST; i++) {
      // Spherical distribution, slightly biased upward.
      const phi = Math.random() * Math.PI * 2;
      const cos = 1 - 2 * Math.random();
      const sin = Math.sqrt(1 - cos * cos);
      const speed = 4.5 + Math.random() * 3.5;
      velocities[i * 3] = sin * Math.cos(phi) * speed;
      velocities[i * 3 + 1] = (cos * speed) + 1.5; // upward bias
      velocities[i * 3 + 2] = sin * Math.sin(phi) * speed;
      // start at burst origin
      burstPos[i * 3] = target.x;
      burstPos[i * 3 + 1] = target.y;
      burstPos[i * 3 + 2] = target.z;
      // small per-particle hue variance
      const c = new THREE.Color().setHSL((hue + (Math.random() * 0.06 - 0.03) + 1) % 1, 0.85, 0.55 + Math.random() * 0.15);
      burstCol[i * 3] = c.r;
      burstCol[i * 3 + 1] = c.g;
      burstCol[i * 3 + 2] = c.b;
      ages[i] = 0;
    }
    void baseColor;
    burstGeo.setAttribute("position", new THREE.BufferAttribute(burstPos, 3));
    burstGeo.setAttribute("color", new THREE.BufferAttribute(burstCol, 3));
    const burstMat = new THREE.PointsMaterial({
      size: 0.32,
      vertexColors: true,
      transparent: true,
      opacity: 0.0, // invisible until detonation
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const burstPoints = new THREE.Points(burstGeo, burstMat);
    grp.add(burstPoints);

    burstsRef.current.push({
      id: idRef.current++,
      stage: "rocket",
      startedAt: now,
      rocketStart: start,
      rocketTarget: target,
      rocketTrail,
      burstPoints,
      velocities,
      ages,
      hue,
    });
  }

  useFrame((_, delta) => {
    if (!active) return;
    if (!isVisible()) return; // Phase 27: freeze celebrations in background tabs.
    const now = performance.now();

    // Spawn cadence: ~2 bursts/second, with a small jitter and a kickoff salvo.
    const sinceStart = now - startedAtRef.current;
    const sinceLast = now - lastSpawnRef.current;
    const targetGap = (IS_MOBILE ? 650 : 380) + Math.random() * 220;
    if (sinceLast > targetGap) {
      spawnBurst(now);
      // Kickoff salvo — burst clusters in the first 1.2s.
      if (sinceStart < 1200 && Math.random() < 0.55) spawnBurst(now);
      lastSpawnRef.current = now;
    }

    // Update bursts.
    const grp = groupRef.current;
    if (!grp) return;
    const dt = Math.min(0.05, delta);
    const survivors: Burst[] = [];
    for (const b of burstsRef.current) {
      const elapsed = (now - b.startedAt) / 1000;
      if (b.stage === "rocket") {
        // Linear ascent toward target.
        const t = Math.min(1, elapsed / ROCKET_LIFETIME);
        const cx = b.rocketStart.x + (b.rocketTarget.x - b.rocketStart.x) * t;
        const cy = b.rocketStart.y + (b.rocketTarget.y - b.rocketStart.y) * (t * t * (3 - 2 * t));
        const cz = b.rocketStart.z + (b.rocketTarget.z - b.rocketStart.z) * t;
        // Trail: shift positions back by one each frame and write head.
        const posAttr = b.rocketTrail.geometry.getAttribute("position") as THREE.BufferAttribute;
        const arr = posAttr.array as Float32Array;
        // shift in-place
        for (let i = arr.length - 3; i >= 3; i -= 3) {
          arr[i] = arr[i - 3];
          arr[i + 1] = arr[i - 2];
          arr[i + 2] = arr[i - 1];
        }
        arr[0] = cx;
        arr[1] = cy;
        arr[2] = cz;
        posAttr.needsUpdate = true;
        // Detonate
        if (t >= 1) {
          b.stage = "burst";
          b.startedAt = now;
          (b.rocketTrail.material as THREE.PointsMaterial).opacity = 0.6;
          (b.burstPoints.material as THREE.PointsMaterial).opacity = 1.0;
        }
        survivors.push(b);
      } else if (b.stage === "burst") {
        // Fade trail
        const trailMat = b.rocketTrail.material as THREE.PointsMaterial;
        trailMat.opacity = Math.max(0, trailMat.opacity - dt * 1.5);

        // Advance burst particles
        const posAttr = b.burstPoints.geometry.getAttribute("position") as THREE.BufferAttribute;
        const pos = posAttr.array as Float32Array;
        for (let i = 0; i < PARTICLES_PER_BURST; i++) {
          const j = i * 3;
          // gravity + slight drag
          b.velocities[j + 1] += G * dt;
          b.velocities[j] *= 0.99;
          b.velocities[j + 1] *= 0.99;
          b.velocities[j + 2] *= 0.99;
          pos[j] += b.velocities[j] * dt;
          pos[j + 1] += b.velocities[j + 1] * dt;
          pos[j + 2] += b.velocities[j + 2] * dt;
          b.ages[i] += dt;
        }
        posAttr.needsUpdate = true;

        // Fade material
        const mat = b.burstPoints.material as THREE.PointsMaterial;
        const lifeT = elapsed / BURST_LIFETIME;
        mat.opacity = Math.max(0, 1 - lifeT * lifeT);
        mat.size = 0.32 * (1 + lifeT * 0.4);

        if (lifeT >= 1) {
          b.stage = "dead";
        }
        if (b.stage !== "dead") survivors.push(b);
        else {
          grp.remove(b.rocketTrail);
          grp.remove(b.burstPoints);
          b.rocketTrail.geometry.dispose();
          (b.rocketTrail.material as THREE.Material).dispose();
          b.burstPoints.geometry.dispose();
          (b.burstPoints.material as THREE.Material).dispose();
        }
      }
    }
    burstsRef.current = survivors;
  });

  return <group ref={groupRef} />;
}
