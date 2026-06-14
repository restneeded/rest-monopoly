// Rent Gulag — the arena lighting rig. CLEAN AND STEADY by design: a cold
// "moonlight" key that casts the main shadow, even cold fill so the yard reads
// (not a black cave), and four STEADY amber floods on the corner towers for warm
// prison-yard pools. No flicker, no sweeping searchlight, no snap-on ramp — all
// of that read as "random spotlights" and is gone. Just proper, readable light.
//
// three 0.169 physically-correct units: directional/ambient/hemisphere ~0.x–2;
// spot/point with decay 2 need high candela for a ~17m throw. ACESFilmic tone
// mapping (on the composer) compresses highlights so these can be generous.
//
// Tier: low → null (flat unlit materials); medium → key + fill + amber floods;
// high → + a single soft spot shadow for one dramatic streak.

import type { ArenaSpec } from "./duel-sim";
import type { GfxTier } from "./perf";
import { ARENA_PALETTE, towerDescs } from "./duelArena";

const KEY_INTENSITY = 1.6; // cold moonlight key (primary shadow caster)
const AMBIENT_INTENSITY = 0.5; // even cold fill — the yard should read clearly
const HEMI_INTENSITY = 0.55;
const FLOOD_INTENSITY_HIGH = 1900; // steady amber corner floods (candela, decay 2)
const FLOOD_INTENSITY_MED = 1500;
const FLOOD_ANGLE = 0.62;
const FLOOD_PENUMBRA = 0.7;
const CENTER_POOL_INTENSITY = 180; // gentle warm pool over centre stage

export function DuelLights({ arena, tier }: { arena: ArenaSpec; tier: GfxTier }): JSX.Element | null {
  if (tier === "low") return null;
  const half = arena.half;
  const high = tier === "high";
  const towers = towerDescs(arena);
  const floodIntensity = high ? FLOOD_INTENSITY_HIGH : FLOOD_INTENSITY_MED;

  return (
    <>
      {/* Even cold fill (overcast night) so the whole arena is readable. */}
      <ambientLight intensity={AMBIENT_INTENSITY} color={ARENA_PALETTE.floodCool} />
      <hemisphereLight args={[ARENA_PALETTE.floodCool, "#0c0f14", HEMI_INTENSITY]} />

      {/* Cold moonlight key — gives form + the primary shadow. */}
      <directionalLight
        position={[half * 0.6, half * 1.9, -half * 0.5]}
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

      {/* Four STEADY amber floods → even warm pools converging on centre. Default
          target is (0,0,0) = arena centre. Only one casts a soft shadow on high. */}
      {towers.map((t, i) => (
        <spotLight
          key={`flood-${i}`}
          position={[t.pos[0], t.height, t.pos[2]]}
          color={ARENA_PALETTE.floodAmber}
          intensity={floodIntensity}
          distance={half * 3.4}
          angle={FLOOD_ANGLE}
          penumbra={FLOOD_PENUMBRA}
          decay={2}
          castShadow={high && i === 0}
          shadow-mapSize-width={1024}
          shadow-mapSize-height={1024}
          shadow-camera-near={2}
          shadow-camera-far={half * 4}
          shadow-bias={-0.0006}
        />
      ))}

      {/* Gentle warm pool at centre stage where the fighters meet. */}
      <pointLight
        position={[0, 5.5, 0]}
        color={ARENA_PALETTE.floodAmber}
        intensity={CENTER_POOL_INTENSITY}
        distance={half * 2}
        decay={2}
      />
    </>
  );
}
