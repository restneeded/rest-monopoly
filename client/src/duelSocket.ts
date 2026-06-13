// Phase 55b: Rent Gulag — CLIENT duel wire types + a thin socket helper.
//
// ───────────────────────────────────────────────────────────────────────────
// WHY THIS FILE EXISTS
// ───────────────────────────────────────────────────────────────────────────
// `useDuel` needs typed views of the four duel wire messages and a single place
// that documents EXACTLY what the server sends (cross-checked against
// server/src/duel-runtime.ts and the debug:start-duel handler in
// server/src/index.ts ~3093). Keeping the shapes here — separate from the hook
// — means Agents B/C and the integration can import the same types instead of
// re-deriving them, and there is one obvious spot to update if the protocol ever
// changes. This module is PURE types + a getSocket() re-export wrapper: it
// imports NOTHING from three / r3f, so it stays on the lazy duel chunk and never
// drags rendering code into the netcode path.
//
// The four channels (server → client):
//   * 'duel:start'  (reliable, from index.ts): room-level "a duel began" with
//       names + maxHp + arena. This is where the client learns the two
//       combatant socketIds (→ role derivation) and the fighters' display names.
//   * 'duel:state'  (VOLATILE, ~30 Hz, from DuelRuntime.broadcastSnapshot): the
//       hot per-tick snapshot. Self is reconciled+predicted; opponent is
//       interpolated. Carries `ackSeqByRole` for prediction replay and the
//       folded `firing`/`shotSeq` muzzle-flash flags.
//   * 'duel:event'  (reliable, from DuelRuntime.emitEvent): discrete
//       {start,hit,kill,end}. The 'start' event carries the lifecycle CLOCKS
//       (countdownMs + roundDeadlineAt) the client needs for the HUD timers
//       (the client's duel.ts does NOT export DUEL_COUNTDOWN_MS / DUEL_ROUND_MS
//       — those are server-only — so the clocks MUST come off the wire). 'end'
//       carries the winner role (this is the duel:end the contract refers to).
//
// Client → server:
//   * 'duel:input'  a DuelInput (see duel-sim.ts). The server's
//       sanitizeDuelInput re-clamps everything; we still stamp a monotonic seq
//       so reconciliation can match acks to buffered inputs.
// ───────────────────────────────────────────────────────────────────────────

import { getSocket } from "./socket";
import type { Socket } from "socket.io-client";
import type { DuelRole, WeaponKind, DuelInput } from "./duel-sim";

// ─────────────────────────────────────────────────────────────────────────────
// SERVER → CLIENT PAYLOADS
// ─────────────────────────────────────────────────────────────────────────────

/** Lifecycle phase, mirrored from the runtime's `DuelStatePayload.phase`. */
export type DuelWirePhase = "countdown" | "live" | "ending";

/** Room-level 'duel:start' (index.ts → io.to(code).emit). Each combatant carries
 *  both its LIVE socketId AND its STABLE playerId. Phase 58: role derivation
 *  matches the client's OWN stable playerId (which survives a reconnect) against
 *  these, NOT the live socket.id — a reconnect mints a NEW socket.id, so matching
 *  on socket.id would silently demote a rejoining combatant to a spectator. The
 *  socketId is retained for wire-addressing/back-compat. */
export interface DuelStartMsg {
  roomCode: string;
  tileIdx: number;
  arenaId: string;
  lander: { socketId: string; playerId: string; name: string; maxHp: number };
  owner: { socketId: string; playerId: string; name: string; maxHp: number };
}

/** One fighter inside a 'duel:state' frame — the frozen WireFighter widened
 *  with the folded muzzle-flash flags (per the reliable-channel discipline,
 *  flashes ride the volatile snapshot, never their own reliable event). */
export interface DuelStateFighter {
  role: DuelRole;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  /** Already display-rounded by the server (alive → max(1, ceil(hp)), else 0). */
  hp: number;
  weapon: WeaponKind;
  alive: boolean;
  /** True on the tick this fighter actually fired (cadence+ammo passed). */
  firing: boolean;
  /** Monotonic per-fighter shot counter; de-dupes flashes across dropped frames. */
  shotSeq: number;
}

/** The volatile ~30 Hz 'duel:state' snapshot. */
export interface DuelStateMsg {
  tick: number;
  winner: DuelRole | null;
  phase: DuelWirePhase;
  /** Last input seq the server actually consumed per role — the reconciliation
   *  anchor: the client replays its buffered inputs with seq > this value. */
  ackSeqByRole: { lander: number; owner: number };
  fighters: DuelStateFighter[];
}

/** A reliable 'duel:event'. `kind` discriminates; extra fields vary by kind and
 *  are intentionally loose (Agents B/C consume hit/kill for SFX/feed). The two
 *  the hook itself cares about are 'start' (clocks) and 'end' (winner). */
export interface DuelEventBase {
  kind: "start" | "hit" | "kill" | "end";
  tick: number;
}
/** 'start' — carries the lifecycle clocks the HUD timers derive from. */
export interface DuelStartEvent extends DuelEventBase {
  kind: "start";
  roomCode: string;
  arenaId: string;
  lander: { socketId: string; maxHp: number };
  owner: { socketId: string; maxHp: number };
  /** Countdown duration (ms) — spawn-protection freeze before combat. */
  countdownMs: number;
  /** Wall-clock ms (Date.now on the server) when the round bell rings. */
  roundDeadlineAt: number;
}
export interface DuelHitEvent extends DuelEventBase {
  kind: "hit";
  attacker: DuelRole;
  target: DuelRole;
  damage: number;
  targetHp: number;
}
export interface DuelKillEvent extends DuelEventBase {
  kind: "kill";
  attacker: DuelRole;
  target: DuelRole;
}
/** 'end' — the duel:end the contract refers to (it rides duel:event). */
export interface DuelEndEvent extends DuelEventBase {
  kind: "end";
  winner: DuelRole;
  // Phase 58: server also emits 'idle' (silence-forfeit) and 'disconnect'.
  reason: "hp" | "timeout" | "cap" | "idle" | "disconnect";
  winnerSocketId: string;
}
export type DuelEventMsg =
  | DuelStartEvent
  | DuelHitEvent
  | DuelKillEvent
  | DuelEndEvent;

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/** The single socket the duel netcode rides — the same Socket.IO singleton the
 *  rest of the app uses (so we share the one websocket and never open a second). */
export function duelSocket(): Socket {
  return getSocket();
}

/** Emit one already-stamped DuelInput on the wire. Centralised so the event
 *  name lives in exactly one place. */
export function emitDuelInput(socket: Socket, input: DuelInput): void {
  socket.emit("duel:input", input);
}
