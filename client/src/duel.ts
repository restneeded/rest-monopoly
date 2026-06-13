// Phase 55: client-side shim for the three constants that the mirrored
// duel-sim.ts imports from "./duel".
//
// duel-sim.ts is copied BYTE-FOR-BYTE from server/src/duel-sim.ts (so the
// client can replay stepDuel for prediction — see duel-sim-sync.test.ts on the
// server, which fails the build if the two ever drift). The server's real
// duel.ts pulls in server-only types + env reads and can't live in the client
// bundle, so the client resolves these three names from here instead.
//
// DUEL_TICK_HZ is DETERMINISM-CRITICAL: it MUST equal the server's tick rate
// (server/src/duel.ts default) or client prediction will desync. It is a fixed
// 30 Hz, validated by the Phase 53 load harness — not runtime-tuned.
// DUEL_LANDER_HP / DUEL_BASE_HP are only createDuelState fallbacks; real duels
// receive explicit max-HP values in the duel:start descriptor, so a drift in
// these two is cosmetic, not a desync.

export const DUEL_TICK_HZ = 30;
export const DUEL_LANDER_HP = 100;
export const DUEL_BASE_HP = 100;
