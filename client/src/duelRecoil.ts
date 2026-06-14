// Phase 60 (AAA): Rent Gulag — per-shot recoil channel. A tiny module-scope
// signal (same proven pattern as duelShake.ts) that the camera rig + the weapon
// viewmodel both read each frame, so a shot kicks the view up, punches the FOV,
// and snaps the gun back — the per-trigger reward loop that makes the gun feel
// alive. No React state (refs only), so it costs a couple of reads per frame and
// can be fired from inside a useFrame without a re-render.

let firedAt = -1;
let magnitude = 0;
const RECOIL_MS = 130;

/** Fire a recoil kick (mag ~1 per shot; scale down for a weaker weapon). */
export function triggerDuelRecoil(mag = 1): void {
  firedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  magnitude = mag;
}

/** Current recoil amount [0..mag]: a fast attack then an ease-out over RECOIL_MS.
 *  Returns 0 when idle. */
export function duelRecoilEnvelope(now: number): number {
  if (firedAt < 0) return 0;
  const t = (now - firedAt) / RECOIL_MS;
  if (t >= 1) return 0;
  const k = t < 0.15 ? t / 0.15 : 1 - (t - 0.15) / 0.85; // snap up, ease down
  return Math.max(0, k) * magnitude;
}

export function resetDuelRecoil(): void {
  firedAt = -1;
  magnitude = 0;
}
