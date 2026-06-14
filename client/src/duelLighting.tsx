// Phase 59: Rent Gulag — the Soviet-industrial lighting rig.
//
// Prison-yard scheme:
//   • a cold high "moonlight" directional that casts the primary shadow,
//   • LOW cold ambient + hemisphere fill (overcast night) so the floods own the
//     drama and we get real key-to-rim separation,
//   • four AMBER sodium-vapor floodlights on the corner guard towers, each aimed
//     at the arena centre (default target = origin), and
//   • one dim warm amber point-light over centre stage that GUARANTEES a warm
//     pool where the fighters meet, independent of how far the angled floods
//     actually throw.
//
// three 0.169 uses PHYSICALLY-CORRECT light units (useLegacyLights removed), so
// spot/point intensities are luminous-intensity (CANDELA) values: with decay=2
// the surface irradiance falls as I / d², and the lamp-to-centre distance here is
// ~17m, so the floods need INTENSITY IN THE THOUSANDS to read as amber pools on
// the floor (the original 230–340 cd was ~100× too weak → a near-black yard).
// ACESFilmic tone mapping (exposure 1.0, set on the Canvas) compresses highlights,
// so these can be pushed hard before clipping. All tunables are grouped up top.
//
// Tier-gated: low → null (flat unlit materials); medium → key + fill + amber
// floods + the centre pool, NO spot shadows (the directional carries shadowing);
// high → + ONE spot casts a soft shadow for a long dramatic streak.

import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import type * as THREE from "three";
import type { ArenaSpec } from "./duel-sim";
import type { GfxTier } from "./perf";
import { ARENA_PALETTE, towerDescs } from "./duelArena";
import { litK, flickerK } from "./duelStage";

// ── Tunables (physical units / candela) ──────────────────────────────────────
const KEY_INTENSITY = 1.15;       // cold moonlight directional (drives the shadow)
const AMBIENT_INTENSITY = 0.14;   // very dim cold fill
const HEMI_INTENSITY = 0.28;
const FLOOD_INTENSITY_HIGH = 2400; // amber corner floods (candela, decay 2, ~17m throw)
const FLOOD_INTENSITY_MED = 1600;
const FLOOD_ANGLE = 0.6;          // half-cone (rad) — wide enough to lap the centre
const FLOOD_PENUMBRA = 0.65;
const FLOOD_DECAY = 2;
const CENTER_POOL_INTENSITY = 230; // warm amber pool over centre stage (candela)

/** Per-frame driver: the entrance snap-on (scales all floods + the centre pool)
 *  and the one broken/flickering tower. Runs inside the Canvas; mutates the light
 *  intensities directly so r3f's static props don't fight it. */
function StageDriver({
  floodRefs,
  centerRef,
  baseFlood,
  baseCenter,
}: {
  floodRefs: { current: (THREE.SpotLight | null)[] };
  centerRef: { current: THREE.PointLight | null };
  baseFlood: number;
  baseCenter: number;
}): null {
  useFrame(() => {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const k = litK(now);
    const refs = floodRefs.current;
    for (let i = 0; i < refs.length; i++) {
      const l = refs[i];
      if (!l) continue;
      l.intensity = baseFlood * k * (i === 1 ? flickerK(now) : 1);
    }
    if (centerRef.current) centerRef.current.intensity = baseCenter * k;
  });
  return null;
}

export function DuelLights({ arena, tier }: { arena: ArenaSpec; tier: GfxTier }): JSX.Element | null {
  const floodRefs = useRef<(THREE.SpotLight | null)[]>([]);
  const centerRef = useRef<THREE.PointLight | null>(null);
  if (tier === "low") return null;
  const half = arena.half;
  const high = tier === "high";
  const towers = towerDescs(arena);
  const floodIntensity = high ? FLOOD_INTENSITY_HIGH : FLOOD_INTENSITY_MED;

  return (
    <>
      {/* Overcast-night fill — cold and dim; the floods supply the drama. */}
      <ambientLight intensity={AMBIENT_INTENSITY} color={ARENA_PALETTE.floodCool} />
      <hemisphereLight args={[ARENA_PALETTE.floodCool, "#070a0d", HEMI_INTENSITY]} />

      {/* Cold moonlight key — the single primary shadow caster. */}
      <directionalLight
        position={[half * 0.55, half * 1.9, -half * 0.45]}
        intensity={KEY_INTENSITY}
        color={ARENA_PALETTE.floodCool}
        castShadow
        shadow-mapSize-width={high ? 2048 : 1024}
        shadow-mapSize-height={high ? 2048 : 1024}
        shadow-camera-left={-half - 2}
        shadow-camera-right={half + 2}
        shadow-camera-top={half + 2}
        shadow-camera-bottom={-half - 2}
        shadow-camera-near={1}
        shadow-camera-far={half * 4}
        shadow-bias={-0.0004}
      />

      {/* Four corner floodlights → amber pools converging on centre stage. Default
          target is (0,0,0) = arena centre, so no target object is required. ONLY
          ONE casts a shadow on high (a single dramatic streak); the rest are pure
          light + the volumetric cones sell them. No spot shadows on medium. */}
      {towers.map((t, i) => (
        <spotLight
          key={`flood-${i}`}
          ref={(el) => {
            floodRefs.current[i] = el as unknown as THREE.SpotLight | null;
          }}
          position={[t.pos[0], t.height, t.pos[2]]}
          color={ARENA_PALETTE.floodAmber}
          intensity={floodIntensity}
          distance={half * 3.4}
          angle={FLOOD_ANGLE}
          penumbra={FLOOD_PENUMBRA}
          decay={FLOOD_DECAY}
          castShadow={high && i === 0}
          shadow-mapSize-width={1024}
          shadow-mapSize-height={1024}
          shadow-camera-near={2}
          shadow-camera-far={half * 4}
          shadow-bias={-0.0006}
        />
      ))}

      {/* Guaranteed warm pool over centre stage (where the fighters meet) so the
          duel always has a hot amber heart even if the angled floods fall short.
          No shadow — pure fill. */}
      <pointLight
        ref={centerRef}
        position={[0, 5.5, 0]}
        color={ARENA_PALETTE.floodAmber}
        intensity={CENTER_POOL_INTENSITY}
        distance={half * 2}
        decay={2}
      />

      {/* Per-frame: entrance snap-on + the one broken/flickering flood. */}
      <StageDriver floodRefs={floodRefs} centerRef={centerRef} baseFlood={floodIntensity} baseCenter={CENTER_POOL_INTENSITY} />
    </>
  );
}
