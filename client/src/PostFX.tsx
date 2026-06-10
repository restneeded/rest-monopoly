// Phase 45: screen-space ambient occlusion (N8AO) joins the composer.
//
// Phase 44 gave the night city its glow (Bloom) and the table its lamp-lit
// framing (Vignette); the missing ingredient was contact shadowing — houses,
// hotels and tokens sat on the felt with no grounding darkness in their
// creases. N8AO supplies it, but it's a real depth/normal-sampling pass, so
// it gets its own opt-in tier (HIGH_FX) on top of the Phase 44 gate.
//
// Stack (in order):
//   - N8AO (HIGH_FX only): screen-space AO tuned for this ~15-unit scene —
//     aoRadius 0.4 (about one house width), distanceFalloff 1, "performance"
//     quality. Grounds buildings/tokens against the board.
//   - Bloom: mipmap-blurred half-res chain, luminance-thresholded so only
//     genuinely hot pixels bleed (threshold 0.85 catches toneMapped=false
//     emissives and the brightest sun speculars, leaves the felt alone).
//   - Vignette: gentle edge darkening — sells the "felt table under a
//     lamp" composition and focuses the eye on the board.
//
// ?fx tiers (decided once at module load):
//   - ?fx=0 — composer off entirely; canvas keeps MSAA.
//   - ?fx=1 — bloom + vignette only (the Phase 44 stack), AO off.
//   - ?fx=2 — full stack forced on, AO included, regardless of hardware.
//   - default — bloom+vignette unless <=3 cores; AO additionally requires
//     navigator.hardwareConcurrency >= 6.
//
// Performance contract (60fps target):
//   - mipmapBlur bloom costs ~0.4ms on mid-tier GPUs; N8AO at "performance"
//     quality adds roughly another 1ms — hence the stricter core gate.
//   - Composer multisampling (2×) replaces canvas MSAA — Scene.tsx sets
//     antialias=false on the Canvas when FX are on, so AA isn't paid twice.

import { EffectComposer, N8AO, Bloom, Vignette } from "@react-three/postprocessing";
import { IS_MOBILE, IS_WEAK_MOBILE } from "./perf";

/** Decided once at module load — Scene.tsx reads this for its gl config. */
export const POSTFX_ENABLED: boolean = (() => {
  try {
    if (typeof window === "undefined") return false;
    const p = new URLSearchParams(window.location.search);
    const fx = p.get("fx");
    if (fx === "0") return false;
    if (fx === "1" || fx === "2") return true;
    // Phase 46: weak phones skip the composer entirely (canvas MSAA instead).
    // Core count alone was the wrong signal — see perf.ts IS_MOBILE.
    if (IS_WEAK_MOBILE) return false;
    const cores = navigator.hardwareConcurrency ?? 8;
    if (cores <= 3) return false;
  } catch {
    /* ignore — default on */
  }
  return true;
})();

/**
 * Phase 45: AO tier — same decision style as POSTFX_ENABLED. ?fx=2 forces it
 * on, ?fx=1 pins the bloom-only stack, default needs >=6 cores of headroom.
 * Phase 46: never by default on mobile — phones report 4-8 cores but their
 * GPUs can't afford a depth/normal AO pass on top of bloom at 60fps.
 */
export const HIGH_FX: boolean = (() => {
  try {
    if (typeof window === "undefined") return false;
    const p = new URLSearchParams(window.location.search);
    const fx = p.get("fx");
    if (fx === "2") return true;
    if (fx === "0" || fx === "1") return false;
    if (IS_MOBILE) return false;
    return (navigator.hardwareConcurrency ?? 8) >= 6;
  } catch {
    return false; // unlike bloom, AO defaults off when in doubt
  }
})();

export function PostFX() {
  if (!POSTFX_ENABLED) return null;
  if (!HIGH_FX) {
    // Phase 44 stack, byte-for-byte: bloom + vignette only.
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
  return (
    <EffectComposer multisampling={2}>
      {/* AO runs first so Bloom thresholds the occluded image, not the raw one. */}
      <N8AO
        aoRadius={0.4}
        intensity={1.1}
        distanceFalloff={1}
        quality="performance"
      />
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
