// Phase 27: shared performance utilities.
//
// Frame budgeting helpers used by long-running useFrame drivers that don't
// need 60Hz fidelity (slow lights, ambient drivers, smoke, etc.).
//
// Design notes:
//   - "Throttle" is timestamp-based, not frame-counted, so the cadence is
//     stable across refresh rates (60 / 75 / 120 / 144).
//   - Visibility-pause: when document.hidden is true (tab in background)
//     drivers can short-circuit their work entirely. A central
//     `isVisible()` guard keeps the per-call cost to a single boolean read.
//   - Singleton — no React state, safe to call from inside useFrame.

let _hidden = false;
if (typeof document !== "undefined") {
  _hidden = document.hidden === true;
  document.addEventListener("visibilitychange", () => {
    _hidden = document.hidden === true;
  });
}

// ---------------------------------------------------------------------------
// Phase 46: mobile detection. Core count is the WRONG mobile signal (iPhones
// report 4-8, big.LITTLE Androids report 8) — pointer coarseness + touch
// points is the honest one. Decided once at module load; consumers branch on
// it for dpr, postFX tiers, shadow sizes, particle counts, light counts.
// ---------------------------------------------------------------------------

// A device is "mobile" (touch-primary) only when the PRIMARY pointer is coarse
// AND there is no fine pointer anywhere. The old check also OR'd in
// `maxTouchPoints > 1`, which is TRUE on touchscreen LAPTOPS/monitors that also
// have a mouse — wrongly forcing the on-screen joysticks (and the medium GFX
// tier) on a desktop. `(any-pointer: fine)` is true whenever a mouse/trackpad is
// present, so a touchscreen PC now correctly reads as desktop (pointer-lock +
// WASD), while a phone/tablet (coarse, no fine pointer) still reads as mobile.
export const IS_MOBILE: boolean =
  typeof window !== "undefined" &&
  window.matchMedia?.("(pointer: coarse)").matches === true &&
  window.matchMedia?.("(any-pointer: fine)").matches !== true;

/** Mobile AND few cores — the lowest tier: postFX fully off, no dice trails. */
export const IS_WEAK_MOBILE: boolean =
  IS_MOBILE && (navigator.hardwareConcurrency ?? 4) <= 4;

// ---------------------------------------------------------------------------
// Phase 50: graphics quality tiers + a user-facing override.
//
// Three tiers map onto the pipeline gates: low = no post-processing, dpr 1,
// no shadows; medium = bloom+vignette, dpr 1.5, plain shadows; high = +AO,
// dpr 2, soft shadows. "Auto" resolves from the hardware (software renderer
// or weak mobile → low; mobile → medium; else high).
//
// IMPORTANT: a web page CANNOT turn hardware acceleration on — that's a
// browser/OS setting (chrome://settings → "Use hardware acceleration"). What
// we CAN do is DETECT a software rasterizer (SwiftShader / llvmpipe / etc.)
// and drop to the low tier automatically, then tell the user. detectSoftware-
// Render() probes the unmasked renderer string from a throwaway context.
// ---------------------------------------------------------------------------

export type GfxTier = "low" | "medium" | "high";
export type GfxPref = GfxTier | "auto";
const GFX_LS_KEY = "monopoly:gfx";

function detectSoftwareRender(): boolean {
  try {
    if (typeof document === "undefined") return false;
    const c = document.createElement("canvas");
    const gl = (c.getContext("webgl") ||
      c.getContext("experimental-webgl")) as WebGLRenderingContext | null;
    if (!gl) return true; // no WebGL context at all → treat as worst case
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = dbg
      ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
      : "";
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return /swiftshader|llvmpipe|software|basic render|microsoft basic/i.test(renderer);
  } catch {
    return false;
  }
}

/** True when WebGL is running on a software rasterizer (no GPU accel). */
export const IS_SOFTWARE_RENDER: boolean = detectSoftwareRender();

function autoTier(): GfxTier {
  if (IS_SOFTWARE_RENDER || IS_WEAK_MOBILE) return "low";
  if (IS_MOBILE) return "medium";
  return "high";
}

function loadGfxPref(): GfxPref {
  try {
    const v = localStorage.getItem(GFX_LS_KEY);
    if (v === "low" || v === "medium" || v === "high" || v === "auto") return v;
  } catch { /* ignore */ }
  return "auto";
}

class _GfxStore {
  pref: GfxPref = loadGfxPref();
  /** What "auto" resolves to on this device — shown in the settings UI. */
  readonly auto: GfxTier = autoTier();
  private _subs = new Set<(p: GfxPref) => void>();
  /** Live resolved tier (auto → hardware tier). */
  get tier(): GfxTier { return this.pref === "auto" ? this.auto : this.pref; }
  set(p: GfxPref) {
    if (p === this.pref) return;
    this.pref = p;
    try { localStorage.setItem(GFX_LS_KEY, p); } catch { /* ignore */ }
    this._subs.forEach((fn) => fn(p));
  }
  subscribe(fn: (p: GfxPref) => void): () => void {
    this._subs.add(fn);
    return () => { this._subs.delete(fn); };
  }
}
export const Gfx = new _GfxStore();

/**
 * Resolved tier captured at MODULE LOAD — the GL-context-level gates
 * (postFX composer, canvas dpr, shadow type) read this, so changing the pref
 * requires a reload to re-resolve them. The settings UI surfaces that.
 */
export const GFX_TIER: GfxTier = Gfx.tier;

/** Canvas dpr ceiling for the resolved tier. */
export function gfxDprMax(): number {
  return GFX_TIER === "high" ? 2 : GFX_TIER === "medium" ? 1.5 : 1;
}

/** True when the tab is foreground / visible. */
export function isVisible(): boolean { return !_hidden; }

/**
 * Per-instance time-throttler. Returns a function `should()` that returns
 * true at most once every `intervalMs` (using performance.now() under the
 * hood). When the tab is hidden, it always returns false so callers can
 * cheaply skip work.
 *
 * Usage:
 *   const should = makeThrottle(100); // 10Hz
 *   useFrame(() => { if (!should()) return; ...heavy work... });
 */
export function makeThrottle(intervalMs: number): () => boolean {
  let next = 0;
  return () => {
    if (_hidden) return false;
    const now = performance.now();
    if (now < next) return false;
    next = now + intervalMs;
    return true;
  };
}

/**
 * Frame-skip throttler — fires every Nth frame regardless of clock. Cheaper
 * than time-based when called from inside useFrame because there is no
 * performance.now() call. Returns true approximately 1/N of the time.
 */
export function makeFrameSkip(every: number): () => boolean {
  let i = 0;
  const n = Math.max(1, every | 0);
  return () => {
    if (_hidden) return false;
    i = (i + 1) % n;
    return i === 0;
  };
}
