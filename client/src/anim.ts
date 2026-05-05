// Phase 27: shared animation constants. HOP_MS moved here from Tokens.tsx
// so App.tsx can import it without dragging Tokens (and its useGLTF.preload
// calls) into the main bundle.
export const HOP_MS = 220;

// Phase 9: shared easing helpers + tiny animation primitives. Pure math, no
// React, no Three. Imported by Tokens / DiceArena / Scene / Board / HUD.
//
// Why a separate module: the same easing curves get used in 3D position lerps,
// HUD CSS overlays, and camera moves. Centralizing keeps the feel consistent.

/** Cubic ease in/out. Smooth start, smooth end. */
export function easeInOutCubic(t: number): number {
  if (t < 0.5) return 4 * t * t * t;
  const p = -2 * t + 2;
  return 1 - (p * p * p) / 2;
}

/** Cubic ease out — fast start, soft landing. */
export function easeOutCubic(t: number): number {
  const p = 1 - t;
  return 1 - p * p * p;
}

/** Cubic ease in — slow start, fast end. */
export function easeInCubic(t: number): number {
  return t * t * t;
}

/**
 * Elastic-like overshoot easing (like Penner's easeOutBack with k=1.5):
 * starts at 0, overshoots ~1.1 at ~80%, settles to 1.
 */
export function easeOutBack(t: number, k = 1.5): number {
  const c3 = k + 1;
  const p = t - 1;
  return 1 + c3 * p * p * p + k * p * p;
}

/** Damped sine for elastic emergence. */
export function easeOutElastic(t: number): number {
  if (t === 0 || t === 1) return t;
  const c4 = (2 * Math.PI) / 3;
  return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * c4) + 1;
}

/** Linear interpolate. */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Clamp t to [0,1]. */
export function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

/**
 * Per-step easing variant for the token hop chain. Index `i` in a path of
 * length `n` (0-based) gets:
 *   - first step (i=0): ease-out (anticipation start, fast launch).
 *   - last step (i=n-1): ease-in-out with longer feel (decel landing).
 *   - middle steps: ease-in-out (smooth).
 * Returns the eased t.
 */
export function tokenHopEase(t: number, i: number, n: number): number {
  if (n <= 1) return easeInOutCubic(t);
  if (i === 0) return easeOutCubic(t);
  if (i === n - 1) return easeInOutCubic(t);
  return easeInOutCubic(t);
}

// Phase 27: dice timing constants. Source of truth is here so App.tsx and
// Tokens.tsx can read DICE_PHASE_MS without dragging in DiceArena.tsx (which
// imports @react-three/rapier and thus vendor-rapier).
export const DICE_ROLL_MS = 2400;
export const DICE_SNAP_MS = 500;
export const DICE_HOLD_MS = 900;
export const DICE_PHASE_MS = DICE_ROLL_MS + DICE_SNAP_MS + DICE_HOLD_MS;

// Phase 30: dice ROLL PAD geometry (world units). Source of truth is here
// so CameraDirector + the new readout banner can target the pad without
// importing DiceArena (which would drag rapier into their bundles).
//
// The pad is a tight rectangle between dead-center and the GO corner,
// well clear of every Phase 19 city building / Phase 18 card deck. See
// the header of DiceArena.tsx for the clearance breakdown.
export const PAD_CENTER_X = 0.3;
export const PAD_CENTER_Z = 0.3;
export const PAD_HALF_X = 1.2;
export const PAD_HALF_Z = 1.1;


// ─── Phase 38: dice trajectory-aware durations ────────────────────────────
// The Phase 38 server records a real physics trajectory whose duration
// varies per roll. The constants above (DICE_ROLL_MS / DICE_PHASE_MS) are
// kept as fallbacks for code paths without a trajectory (card-driven moves,
// pre-Phase-38 transitions). Callers that DO have a trajectory should
// derive their delays via these helpers instead.
import type { DiceTrajectory } from "./types";

export function getDiceRollMs(traj: DiceTrajectory | null | undefined): number {
  if (!traj) return DICE_ROLL_MS + DICE_SNAP_MS; // legacy roll+snap budget
  return traj.durationMs;
}

export function getDicePhaseMs(traj: DiceTrajectory | null | undefined): number {
  return getDiceRollMs(traj) + DICE_HOLD_MS;
}
