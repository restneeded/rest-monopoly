// Phase 60 (AAA): Rent Gulag — atmosphere particles + distant skyline. Cheap,
// self-hosted life for the yard: dark smoke curling off a burning drum, amber
// embers drifting up from the fight, and a fogged industrial skyline beyond the
// walls. Tier-gated (nothing on low).

import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { Sparkles } from "@react-three/drei";
import * as THREE from "three";
import type { ArenaSpec } from "./duel-sim";
import type { GfxTier } from "./perf";
import { ARENA_PALETTE } from "./duelArena";

// Soft radial puff sprite (built once).
let _puff: THREE.Texture | null = null;
function puffTex(): THREE.Texture {
  if (_puff) return _puff;
  const s = 64;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, "rgba(255,255,255,0.9)");
  g.addColorStop(0.5, "rgba(190,190,190,0.4)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  _puff = t;
  return t;
}

/** A column of rising, recycling smoke puffs from a point (a burning drum). */
function Smoke({ x, z, base, tier }: { x: number; z: number; base: number; tier: GfxTier }) {
  const n = tier === "high" ? 6 : 4;
  const tex = useMemo(() => puffTex(), []);
  const refs = useRef<(THREE.Sprite | null)[]>([]);
  const seeds = useMemo(() => Array.from({ length: n }, (_, i) => i / n), [n]);
  useFrame((_, dt) => {
    for (let i = 0; i < n; i++) {
      const s = refs.current[i];
      if (!s) continue;
      let life = (s.userData.life ?? seeds[i]) as number;
      life += dt * 0.18;
      if (life > 1) life -= 1;
      s.userData.life = life;
      const y = base + life * 2.4;
      s.position.set(x + Math.sin((life + i) * 3) * 0.35, y, z + Math.cos((life + i) * 2.5) * 0.25);
      s.scale.setScalar(0.4 + life * 1.7);
      (s.material as THREE.SpriteMaterial).opacity = Math.sin(life * Math.PI) * 0.18;
    }
  });
  return (
    <group>
      {seeds.map((_, i) => (
        <sprite key={i} ref={(el) => { refs.current[i] = el; }} position={[x, base, z]}>
          <spriteMaterial map={tex} transparent opacity={0} depthWrite={false} color="#23201b" />
        </sprite>
      ))}
    </group>
  );
}

/** A fogged industrial skyline (smokestacks + blocks) beyond the +Z/-Z walls. */
function Skyline({ arena }: { arena: ArenaSpec }) {
  const blocks = useMemo(() => {
    const out: Array<{ pos: [number, number, number]; size: [number, number, number] }> = [];
    const d = arena.half * 2.3;
    const seed = (i: number) => {
      const v = Math.sin(i * 127.1) * 43758.5453;
      return v - Math.floor(v);
    };
    let k = 0;
    for (const sign of [1, -1]) {
      for (let i = 0; i < 7; i++) {
        const x = (i - 3) * 5.5 + seed(k) * 2;
        const h = 4 + seed(k + 1) * 9;
        const w = 2 + seed(k + 2) * 3;
        out.push({ pos: [x, h / 2, sign * d], size: [w, h, w] });
        // a thin smokestack on some
        if (seed(k + 3) > 0.6) out.push({ pos: [x + 1, (h + 4) / 2, sign * d], size: [0.6, h + 4, 0.6] });
        k += 4;
      }
    }
    return out;
  }, [arena]);
  return (
    <group>
      {blocks.map((b, i) => (
        <mesh key={i} position={b.pos}>
          <boxGeometry args={b.size} />
          <meshBasicMaterial color="#0a0d12" />
        </mesh>
      ))}
    </group>
  );
}

export function DuelParticles({ arena, tier }: { arena: ArenaSpec; tier: GfxTier }): JSX.Element | null {
  if (tier === "low") return null;
  const half = arena.half;
  return (
    <>
      {/* Burning drum(s) — smoke curls off the cover. */}
      <Smoke x={5} z={5} base={1.4} tier={tier} />
      {tier === "high" && <Smoke x={-5} z={5} base={1.4} tier={tier} />}
      {/* Amber embers drifting up from the centre of the fight. */}
      <Sparkles
        count={tier === "high" ? 40 : 20}
        scale={[half * 1.2, 5, half * 1.2]}
        position={[0, 2.6, 0]}
        size={tier === "high" ? 3 : 2.2}
        speed={0.4}
        opacity={0.7}
        color={ARENA_PALETTE.floodAmber}
        noise={2}
      />
      {/* Distant fogged skyline (high only). */}
      {tier === "high" && <Skyline arena={arena} />}
    </>
  );
}
