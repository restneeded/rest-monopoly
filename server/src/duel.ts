// Phase 52: Rent Gulag duel — shared types + balance constants + pure helpers.
//
// This is the SCAFFOLD phase: types and tunables only, no runtime, no wiring
// into the turn engine. Keeping them in their own module (a) lets the future
// DuelRuntime (Phase 54) and the rent incision (Phase 57) import them without
// growing index.ts, and (b) keeps the pure ownerSpawnHp() helper unit-testable
// in isolation (duel.test.ts) the way rent/building/cards already are.
//
// See docs/rent-gulag-architecture.md for the full design.

import type { BuildingState } from "./index";

// ── Balance constants (all env-overridable so Phase 59 can tune without a
//    rebuild; the defaults are the starting point the architecture proposes). ─

/** Attacker (the player who landed) always spawns at this fixed HP. */
export const DUEL_LANDER_HP = Number(process.env.MONOPOLY_DUEL_LANDER_HP ?? 100);
/** Defender (owner) HP on a bare, undeveloped property. */
export const DUEL_BASE_HP = Number(process.env.MONOPOLY_DUEL_BASE_HP ?? 100);
/** Added to the owner's HP per house (1-4). */
export const DUEL_HP_PER_HOUSE = Number(process.env.MONOPOLY_DUEL_HP_PER_HOUSE ?? 25);
/** Added to the owner's HP for a hotel (houses === 5), ON TOP of the 4-house value. */
export const DUEL_HOTEL_BONUS = Number(process.env.MONOPOLY_DUEL_HOTEL_BONUS ?? 150);

/** Authoritative simulation tick rate (Hz). Phase 53's load harness validates
 *  this against real VPS event-loop headroom before Phase 54 commits to it. */
export const DUEL_TICK_HZ = Number(process.env.MONOPOLY_DUEL_TICK_HZ ?? 30);
/** Admission cap — landings beyond this many simultaneous duels fall back to
 *  charging rent normally (shouldDuel returns false). Set from Phase 53 data. */
export const DUEL_MAX_CONCURRENT = Number(process.env.MONOPOLY_DUEL_MAX_CONCURRENT ?? 4);
/** Hard wall-clock cap on a single duel (ms) — watchdog → owner wins (rent paid). */
export const DUEL_MAX_MS = Number(process.env.MONOPOLY_DUEL_MAX_MS ?? 90_000);
/** Normal round length before sudden-death (ms). */
export const DUEL_ROUND_MS = Number(process.env.MONOPOLY_DUEL_ROUND_MS ?? 60_000);
/** Pre-round countdown / spawn protection (ms). */
export const DUEL_COUNTDOWN_MS = Number(process.env.MONOPOLY_DUEL_COUNTDOWN_MS ?? 3_000);

// ── Phase 58: disconnect / idle / forfeit hardening (docs §7 + Appendix A) ───
//
// THREE clocks the duel owns (all runtime-`.unref()`'d), driven off the duel's
// OWN input silence — NOT the socket.io `disconnect` event (default ping is
// ~25 s, so the disconnect event lags the actual drop badly). A combatant who
// stops sending `duel:input` is "silent"; silence is what freezes + decays +
// (eventually) forfeits them, so a clean tab-kill and a wifi blip are handled
// identically and promptly:
//
//   1. SILENCE → FREEZE+DECAY at DUEL_INPUT_SILENCE_MS (~1.5 s): the silent
//      fighter is treated as idle (the runtime already feeds `null` = idle on a
//      missing input — that IS the freeze) AND bleeds DUEL_DECAY_HP_PER_SEC HP so
//      a silent fighter can never out-stall a fighting opponent ("you must keep
//      playing"). The decay is a runtime-authoritative HP write (like gas-creep),
//      never a sim-deterministic op — the client renders HP off duel:state, so it
//      simply appears in the next snapshot.
//   2. FORFEIT on prolonged silence at DUEL_IDLE_MS (~10 s): the silent fighter
//      LOSES (reason "idle"). Symmetric for both roles.
//   3. DISCONNECT-GRACE at DUEL_DISCONNECT_GRACE_MS (~10 s): when index.ts tells
//      the runtime a combatant's SOCKET dropped (onCombatantDisconnect), we arm a
//      shorter, explicit grace; if it expires with the fighter still gone the
//      fighter LOSES (reason "disconnect"). A rejoin inside the grace (the live
//      remap) cancels it and the fight resumes at preserved HP.
//
// FORFEIT→RENT MAPPING (the truth-table invariant, docs §7 / Phase 59): a
// combatant who forfeits LOSES, mapped to rent by `resolveDuel`:
//   lander forfeits  → owner wins → rent PAID
//   owner  forfeits  → lander wins → rent WAIVED
//   both gone        → owner wins (rent paid) — matches "owner absent → charge"
//   DUEL_MAX_MS cap  → owner wins (rent paid)
// No quadrant lets a player get a strictly-better MONEY result by misbehaving:
// a losing lander who idles/quits still PAYS (same as dying), never dodges.

/** Silence (ms with no fresh `duel:input`) before a combatant is frozen + bleeds. */
export const DUEL_INPUT_SILENCE_MS = Number(
  process.env.MONOPOLY_DUEL_INPUT_SILENCE_MS ?? 1_500,
);
/** HP/sec a frozen (silent) fighter bleeds so stalling can never beat playing. */
export const DUEL_DECAY_HP_PER_SEC = Number(
  process.env.MONOPOLY_DUEL_DECAY_HP_PER_SEC ?? 12,
);
/** Total silence (ms) before a silent combatant forfeits (reason "idle"). */
export const DUEL_IDLE_MS = Number(process.env.MONOPOLY_DUEL_IDLE_MS ?? 10_000);
/** Grace (ms) after a combatant's SOCKET drops before they forfeit by
 *  "disconnect" — a rejoin inside this window resumes the fight at preserved HP. */
export const DUEL_DISCONNECT_GRACE_MS = Number(
  process.env.MONOPOLY_DUEL_DISCONNECT_GRACE_MS ?? 10_000,
);

/**
 * Owner's spawn HP for a duel over `tileIdx`, scaled by what's built there.
 * Bare lot = DUEL_BASE_HP (matches the lander). Each house adds
 * DUEL_HP_PER_HOUSE; a hotel (houses === 5) counts as the full 4-house value
 * plus DUEL_HOTEL_BONUS — so a hotel on Boardwalk is a genuinely fearsome,
 * high-HP defender, while a landing on a bare lot is an even fight.
 *
 * Pure function of the building map — no I/O — so it is unit-tested directly.
 */
export function ownerSpawnHp(
  building: Record<number, BuildingState> | undefined,
  tileIdx: number,
): number {
  const houses = building?.[tileIdx]?.houses ?? 0;
  if (houses >= 5) {
    // Hotel: 4 houses' worth of HP + the hotel bonus.
    return DUEL_BASE_HP + 4 * DUEL_HP_PER_HOUSE + DUEL_HOTEL_BONUS;
  }
  return DUEL_BASE_HP + Math.max(0, houses) * DUEL_HP_PER_HOUSE;
}

/**
 * The coarse, serializable duel record that lives on GameState.activeDuel.
 * It rides lobby:state and therefore survives a rejoin for free; the hot
 * per-tick state (positions, velocities, ammo) lives only in the in-memory
 * DuelRuntime (Phase 54) and is broadcast over the volatile duel:state channel.
 *
 * HP fields here are the RECONNECT SEED only — the live HP a client renders
 * comes from duel:state. They are stamped with `hpTick` so a client can ignore
 * a coarse value older than its last fine frame (stress-test resolution).
 */
export interface ActiveDuel {
  /** Monotonic per-game; clients detect a fresh duel like lastMove.seq. */
  seq: number;
  tileIdx: number;
  propertyName: string;
  arenaId: string;
  /** Addressed by socketId on the wire — remapped on a Phase 40 rejoin. */
  landerSocketId: string;
  ownerSocketId: string;
  /** Stable identities (survive the remap; identify which combatant dropped). */
  landerPlayerId: string;
  ownerPlayerId: string;
  /** Frozen, override-aware rent — charged VERBATIM on owner-win, never recomputed. */
  rent: number;
  /** Reused verbatim as tryDeductOrPend's `reason` on owner-win. */
  reason: string;
  /**
   * Snapshotted at beginDuel from lastMove.isDoubles. resolveDuel honors THIS,
   * never live lastMove — which stays stale for the 60-90s duel and would
   * otherwise make finalizeTurn wrongly grant a bonus turn (stress-test blocker).
   */
  landerGetsBonusTurn: boolean;
  landerMaxHp: number;
  ownerMaxHp: number;
  /** Reconnect-seed HP (see class doc). */
  landerHp: number;
  ownerHp: number;
  /** Tick of the last HP write — lets the client prefer fresher duel:state HP. */
  hpTick: number;
  phase: "countdown" | "live" | "ending";
  startedAt: number;
  roundDeadlineAt: number;
  outcome: "lander-won" | "owner-won" | null;
}
