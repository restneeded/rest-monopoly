// Phase 57 (duel juice): duel-local camera-shake signal.
//
// The board's shake.ts drives the BOARD canvas (CameraDirector). The duel runs
// in its OWN overlay <Canvas> (DuelScene), so it needs its own shake channel —
// same fire-and-forget, module-scoped, no-React-state pattern: useDuel triggers
// it on hit/kill/death; DuelScene's camera rig reads the envelope each frame.

const SHAKE_DURATION_MS = 280;

let startedAt = 0;
let magnitude = 0;
let duration = SHAKE_DURATION_MS;

/** Fire a shake. magnitude ~0.2 (light hit) .. 1.4 (kill / you-died). */
export function triggerDuelShake(mag = 1, durationMs = SHAKE_DURATION_MS): void {
  // Don't let a small shake stomp a bigger one already in flight.
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  const remaining = startedAt > 0 ? Math.max(0, 1 - (now - startedAt) / duration) * magnitude : 0;
  if (mag < remaining) return;
  startedAt = now;
  magnitude = mag;
  duration = durationMs;
}

/** Current shake envelope in [0,1]·magnitude, ease-out; 0 when idle. Read once
 *  per frame in DuelScene's camera rig and apply a small positional offset. */
export function duelShakeEnvelope(now: number): number {
  if (startedAt === 0) return 0;
  const dt = now - startedAt;
  if (dt >= duration) { startedAt = 0; return 0; }
  const t = dt / duration;
  return magnitude * (1 - t) * (1 - t);
}

/** Reset (call on duel teardown so a stale envelope doesn't bleed into the next). */
export function resetDuelShake(): void {
  startedAt = 0;
  magnitude = 0;
}
