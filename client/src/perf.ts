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

export const IS_MOBILE: boolean =
  typeof window !== "undefined" &&
  (window.matchMedia?.("(pointer: coarse)").matches ||
    (navigator.maxTouchPoints ?? 0) > 1);

/** Mobile AND few cores — the lowest tier: postFX fully off, no dice trails. */
export const IS_WEAK_MOBILE: boolean =
  IS_MOBILE && (navigator.hardwareConcurrency ?? 4) <= 4;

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
