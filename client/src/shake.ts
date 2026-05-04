// Phase 12: tiny module-shared "camera shake" trigger.
// DiceArena calls triggerShake() roughly when dice would impact the felt.
// CameraFocus reads the current shake amount each frame and applies a
// small position offset so the user feels the impact.
//
// Kept module-scoped (not React state) so we can fire-and-forget from any
// place without re-renders.

const SHAKE_DURATION_MS = 320;

let shakeStartedAt = 0;
let shakeMag = 0;

export function triggerShake(magnitude = 1, durationOverrideMs?: number): void {
  shakeStartedAt = performance.now();
  shakeMag = magnitude;
  if (durationOverrideMs !== undefined) {
    // Stash override into a global so shakeAmount can pick it up; cheap.
    customDuration = durationOverrideMs;
  } else {
    customDuration = SHAKE_DURATION_MS;
  }
}

let customDuration = SHAKE_DURATION_MS;

/** Returns a value in [0,1] that falls off over the shake window, else 0. */
export function shakeEnvelope(now: number): number {
  if (shakeStartedAt === 0) return 0;
  const dt = now - shakeStartedAt;
  if (dt >= customDuration) return 0;
  const t = dt / customDuration;
  // Ease-out: starts at full, falls quickly toward 0.
  return shakeMag * (1 - t) * (1 - t);
}
