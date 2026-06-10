// Phase 44: post-processing pipeline.
//
// The single biggest perceived-fidelity jump since real lighting landed in
// Phase 16. Everything the project has been authoring as "hot" for 30 phases
// — hotel neon, dice settle glow, the GO pulse, fireworks, active-player
// rings — was rendering as flat bright pixels. With a thresholded bloom they
// actually GLOW, and the night city finally reads like a night city.
//
// Stack (in order):
//   - Bloom: mipmap-blurred half-res chain, luminance-thresholded so only
//     genuinely hot pixels bleed (threshold 0.85 catches toneMapped=false
//     emissives and the brightest sun speculars, leaves the felt alone).
//   - Vignette: gentle edge darkening — sells the "felt table under a
//     lamp" composition and focuses the eye on the board.
//
// Performance contract (60fps target):
//   - mipmapBlur bloom costs ~0.4ms on mid-tier GPUs.
//   - Composer multisampling (2×) replaces canvas MSAA — Scene.tsx sets
//     antialias=false on the Canvas when FX are on, so AA isn't paid twice.
//   - Escape hatches: ?fx=0 query param kills the composer entirely;
//     devices reporting <=3 cores auto-opt-out and keep canvas MSAA.

import { EffectComposer, Bloom, Vignette } from "@react-three/postprocessing";

/** Decided once at module load — Scene.tsx reads this for its gl config. */
export const POSTFX_ENABLED: boolean = (() => {
  try {
    if (typeof window === "undefined") return false;
    const p = new URLSearchParams(window.location.search);
    if (p.get("fx") === "0") return false;
    if (p.get("fx") === "1") return true;
    const cores = navigator.hardwareConcurrency ?? 8;
    if (cores <= 3) return false;
  } catch {
    /* ignore — default on */
  }
  return true;
})();

export function PostFX() {
  if (!POSTFX_ENABLED) return null;
  return (
    <EffectComposer multisampling={2}>
      <Bloom
        mipmapBlur
        intensity={0.75}
        luminanceThreshold={0.85}
        luminanceSmoothing={0.25}
      />
      <Vignette eskil={false} offset={0.18} darkness={0.42} />
    </EffectComposer>
  );
}
