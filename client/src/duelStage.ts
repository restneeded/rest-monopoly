// Phase 60 (AAA): Rent Gulag — stage drama scalars (module-scope, no React state,
// read by the lighting rig each frame — same pattern as duelShake/duelRecoil).
//
//  • litK(now): the ENTRANCE. When a duel mounts we beginEntrance(); litK holds
//    the floods near-dark for a beat, then SNAPS them on with a small overshoot,
//    reframing the duel reveal as a fighting-game stage intro. It multiplies ONLY
//    the floodlights + the centre pool (never the cold key/ambient), and floors at
//    0.1 — so even a mistimed ramp can never black the arena out.
//  • flickerK(now): the BROKEN floodlight. A buzzing scalar with occasional
//    dropouts for ONE tower (a failing sodium lamp), de-symmetrising the four
//    identical corners. Bounded to [0.12, 1.05].

let entranceStart = -1;

/** Call when a duel scene mounts to play the lights-snap-on entrance. */
export function beginEntrance(now: number): void {
  entranceStart = now;
}
export function resetEntrance(): void {
  entranceStart = -1;
}

/** Flood/centre intensity multiplier for the entrance reveal. 1 once settled. */
export function litK(now: number): number {
  if (entranceStart < 0) return 1;
  const t = (now - entranceStart) / 900;
  if (t >= 1) return 1;
  if (t < 0.2) return 0.1; // brief dark hold (never fully black)
  const u = (t - 0.2) / 0.8; // 0..1
  const base = 0.1 + 0.9 * Math.min(1, u * 1.4);
  const overshoot = u < 0.5 ? 0.3 * Math.sin((u / 0.5) * Math.PI) : 0; // snap punch
  return Math.min(1.45, base + overshoot);
}

/** Buzzing flicker with occasional dropouts for the one broken tower. */
export function flickerK(now: number): number {
  const t = now / 1000;
  const buzz = 0.92 + 0.08 * Math.sin(t * 53);
  const gate = Math.sin(t * 2.1) * Math.sin(t * 0.6);
  const drop = gate < -0.72 ? 0.2 + 0.25 * Math.abs(Math.sin(t * 70)) : 1;
  return Math.max(0.12, Math.min(1.05, buzz * drop));
}
