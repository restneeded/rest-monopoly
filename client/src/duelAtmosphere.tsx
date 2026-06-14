// Phase 59: Rent Gulag — atmosphere. Overcast-night backdrop, drifting cold
// dust/snow, a low ground haze, and (high tier) one slow sweeping searchlight.
// These sell "cold prison yard at 3am" on top of the lighting + set pieces.
//
// Imports three/r3f + drei Sparkles — on the lazy duel chunk (via DuelScene).

import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { Sparkles } from "@react-three/drei";
import * as THREE from "three";
import type { ArenaSpec } from "./duel-sim";
import type { GfxTier } from "./perf";
import { ARENA_PALETTE, towerDescs } from "./duelArena";

// Height of the drifting-dust volume (a bit above the walls).
const WALL_VOL_Y = 6.5;

// ─────────────────────────────────────────────────────────────────────────────
// NIGHT BACKDROP — a big inverted sphere with a vertical gradient: near-black
// zenith fading to a faint cold "light-pollution" glow at the horizon. Cached.
// ─────────────────────────────────────────────────────────────────────────────
let _skyTex: THREE.Texture | null = null;
function skyGradient(): THREE.Texture {
  if (_skyTex) return _skyTex;
  const h = 256;
  const c = document.createElement("canvas");
  c.width = 4;
  c.height = h;
  const ctx = c.getContext("2d")!;
  const g = ctx.createLinearGradient(0, 0, 0, h);
  // v=1 (top of sphere) is canvas row 0 → zenith dark; bottom → horizon glow.
  g.addColorStop(0, "#05070b"); // zenith
  g.addColorStop(0.55, "#0a0e14");
  g.addColorStop(0.82, "#161d28"); // horizon haze
  g.addColorStop(1, "#1d2532");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 4, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  _skyTex = t;
  return t;
}

function NightBackdrop({ arena }: { arena: ArenaSpec }): JSX.Element {
  const tex = useMemo(() => skyGradient(), []);
  const r = arena.half * 5;
  return (
    <mesh>
      {/* Inside-out gradient dome: side=BackSide renders the inner faces. We do
          NOT also negative-scale the mesh — that double-flip can wind the faces
          back to front and produce an invisible/black sky. One inversion only.
          depthWrite off so it never occludes; fog off so the horizon glow
          survives the fog. Low tessellation — it's a smooth gradient. */}
      <sphereGeometry args={[r, 16, 8]} />
      <meshBasicMaterial map={tex} side={THREE.BackSide} depthWrite={false} fog={false} toneMapped={false} />
    </mesh>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SWEEPING SEARCHLIGHT — high only. A slow cold additive cone from a back-corner
// tower, rotating to rake the yard. Cheap fake-volumetric; no extra real light.
// ─────────────────────────────────────────────────────────────────────────────
function SweepingSearchlight({ arena }: { arena: ArenaSpec }): JSX.Element {
  const ref = useRef<THREE.Group>(null);
  const towers = towerDescs(arena);
  const t = towers[2] ?? towers[0]; // a back corner
  const headY = t.height;
  const len = arena.half * 1.9;
  useFrame((_, dt) => {
    if (ref.current) ref.current.rotation.y += dt * 0.18;
  });
  return (
    <group position={[t.pos[0], headY, t.pos[2]]} ref={ref}>
      {/* Tilt the beam down into the yard, then it sweeps as the group spins. */}
      <group rotation={[Math.PI / 2.5, 0, 0]}>
        <mesh position={[0, -len / 2, 0]}>
          <coneGeometry args={[2.4, len, 20, 1, true]} />
          <meshBasicMaterial
            color={ARENA_PALETTE.floodCool}
            transparent
            opacity={0.05}
            depthWrite={false}
            side={THREE.DoubleSide}
            blending={THREE.AdditiveBlending}
            toneMapped={false}
          />
        </mesh>
      </group>
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// GROUND HAZE — a faint additive disc hovering just above the floor so the
// floodlight pools read as light catching low fog. Subtle.
// ─────────────────────────────────────────────────────────────────────────────
function GroundHaze({ arena }: { arena: ArenaSpec }): JSX.Element {
  const r = arena.half * 1.3;
  return (
    <mesh position={[0, 0.4, 0]} rotation={[-Math.PI / 2, 0, 0]}>
      <circleGeometry args={[r, 32]} />
      <meshBasicMaterial color={ARENA_PALETTE.floodCool} transparent opacity={0.025} depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
    </mesh>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC — composed atmosphere, tier-gated.
// ─────────────────────────────────────────────────────────────────────────────
export function DuelAtmosphere({ arena, tier }: { arena: ArenaSpec; tier: GfxTier }): JSX.Element {
  const half = arena.half;
  return (
    <>
      <NightBackdrop arena={arena} />
      {tier !== "low" && <GroundHaze arena={arena} />}
      {/* Drifting cold dust / fine snow. Count scales with tier. */}
      {tier !== "low" && (
        <Sparkles
          count={tier === "high" ? 70 : 30}
          scale={[half * 2, WALL_VOL_Y, half * 2]}
          position={[0, WALL_VOL_Y / 2, 0]}
          size={tier === "high" ? 2.4 : 1.8}
          speed={0.25}
          opacity={0.5}
          color={ARENA_PALETTE.floodCool}
          noise={1.2}
        />
      )}
      {tier === "high" && <SweepingSearchlight arena={arena} />}
    </>
  );
}
