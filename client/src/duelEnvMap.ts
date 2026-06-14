// Phase 60 (AAA): Rent Gulag — a self-hosted procedural environment map so every
// PBR surface (rust, steel, the wet puddles) has something to REFLECT.
//
// Under physically-correct lights a MeshStandardMaterial with no scene.environment
// has a dead specular term — rust/steel read as matte plastic and the glossy
// (roughness 0.08) puddles mirror pure black. A tiny generated PMREM gives every
// metal a believable specular response and finally lets the puddles catch the
// amber floods. Pairs with bloom: the env supplies the speculars, bloom catches
// the bright ones.
//
// SELF-HOSTED: we build a 512×256 equirect CanvasTexture (night gradient + soft
// amber lobes at the four tower azimuths + a centre bounce), then PMREM it — NO
// drei Environment preset, NO HDR fetch, zero network.
//
// CONTEXT NOTE: the PMREM texture is a GPU resource tied to THIS renderer's
// context, and the duel canvas mounts/unmounts (new context) every duel — so we
// build it PER MOUNT inside the component's effect and dispose on unmount, never
// module-cache it across contexts (that would render a black/invalid env).

import * as THREE from "three";
import { useEffect } from "react";
import { useThree } from "@react-three/fiber";
import type { GfxTier } from "./perf";
import { ARENA_PALETTE } from "./duelArena";

function buildEquirect(): THREE.Texture {
  const w = 512;
  const h = 256;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  // Vertical night gradient (canvas row 0 = top of the sphere = zenith).
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, "#05070b");
  g.addColorStop(0.55, "#0a0e14");
  g.addColorStop(0.82, "#161d28");
  g.addColorStop(1, "#1d2532");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  // Soft amber lobes — the four floodlights + a broad centre-pool bounce. Added
  // so the metals reflect warm light, not a flat grey sky.
  ctx.globalCompositeOperation = "lighter";
  const lobe = (u: number, v: number, r: number, color: string, a: number) => {
    const x = u * w;
    const y = (1 - v) * h; // v measured up from the horizon
    const rad = ctx.createRadialGradient(x, y, 0, x, y, r);
    rad.addColorStop(0, color);
    rad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.globalAlpha = a;
    ctx.fillStyle = rad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  };
  const amber = ARENA_PALETTE.floodAmber;
  [0.125, 0.375, 0.625, 0.875].forEach((u) => lobe(u, 0.62, 70, amber, 0.9));
  lobe(0.5, 0.5, 130, amber, 0.4);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";

  const tex = new THREE.CanvasTexture(c);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Builds the PMREM env from the live renderer, sets it as scene.environment with
 *  a tier-scaled intensity, and tears it down cleanly. Renders null. */
export function DuelEnvironment({ tier }: { tier: GfxTier }): null {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    if (tier === "low") return;
    let env: THREE.Texture | null = null;
    try {
      const tex = buildEquirect();
      const pm = new THREE.PMREMGenerator(gl);
      pm.compileEquirectangularShader();
      env = pm.fromEquirectangular(tex).texture;
      pm.dispose();
      tex.dispose();
    } catch {
      env = null;
    }
    if (!env) return;
    const prevEnv = scene.environment;
    const sceneAny = scene as unknown as { environmentIntensity?: number };
    const prevI = sceneAny.environmentIntensity;
    scene.environment = env;
    sceneAny.environmentIntensity = tier === "high" ? 0.5 : 0.35; // tint, don't wash
    return () => {
      scene.environment = prevEnv;
      sceneAny.environmentIntensity = prevI === undefined ? 1 : prevI;
      env?.dispose();
    };
  }, [gl, scene, tier]);
  return null;
}
