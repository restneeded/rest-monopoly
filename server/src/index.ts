// Multiplayer 3D Monopoly — server entrypoint.
// Phase 8: trades + bankruptcy + win condition.
//   - Trades: any player may propose a property/money/jail-free trade to any
//     other at any time (game:propose-trade). One pendingTrade at a time.
//     Target accepts/declines via game:respond-trade; on accept we re-validate
//     and atomically swap. Properties carrying houses (anywhere in their color
//     group) cannot be traded.
//   - Bankruptcy: when a player owes money they can't cover, instead of
//     letting cash go negative we set pendingPayment + turnPhase='awaiting-
//     payment'. The debtor can mortgage/sell to raise funds and emit
//     game:settle-payment, OR emit game:bankrupt to liquidate everything to
//     the creditor (or the bank). Bankrupt players are skipped in the turn
//     rotation.
//   - Win: when only one non-bankrupt player remains, gs.phase='finished',
//     gs.winnerId is set, and we emit game:over (HUD shows celebration).
//
// NOTE: Player/Room/GameState types here are duplicated on the client
// (client/src/types.ts). Keep them in sync manually.

import express from "express";
import { createServer } from "http";
import { Server as SocketIOServer, Socket } from "socket.io";
import { NUM_TILES, TILES, forwardPath, isBuyable, colorGroupTiles, type ColorGroup } from "./board";
import { computeRent } from "./rent";
// Phase 52: Rent Gulag duel record (type-only import — erased at compile time,
// so the duel.ts ↔ index.ts type cycle has no runtime edge).
import type { ActiveDuel } from "./duel";
// Phase 54: value imports for the debug duel spinner. `./duel` only TYPE-imports
// from this file, so this value edge resolves cleanly at runtime (CommonJS).
// Phase 57 adds DUEL_MAX_CONCURRENT (the shouldDuel admission cap).
import { DUEL_LANDER_HP, DUEL_MAX_CONCURRENT, ownerSpawnHp } from "./duel";
// Phase 54: Rent Gulag server runtime. The runtime owns the authoritative
// 30 Hz tick loop for ONE duel; this file only feeds it validated inputs and
// (behind the debug guard) spins test duels up. NO rent wiring here (Phase 57).
import {
  DuelRuntime,
  activeDuels,
  teardownDuel,
  sanitizeDuelInput,
  type Combatant,
  type DuelOutcome,
} from "./duel-runtime";
import { simulateDiceRoll, DiceTrajectory } from "./dicephysics";
import {
  tryBuildHouse,
  trySellHouse,
  tryMortgage,
  tryUnmortgage,
} from "./building";
import {
  CHANCE_DECK,
  CC_DECK,
  CardEffect,
  DeckId,
  findNearestTile,
  getDeck,
  shuffleIndices,
} from "./cards";

const PORT = Number(process.env.PORT ?? 4101);
const HOST = "127.0.0.1";

// ---- Types (keep in sync with client/src/types.ts) ----

type Phase = "lobby" | "in-game";

// Phase 29: token piece. Auto-assigned per seat order on join — Phase 32
// replaced this with a real lobby picker.
//
// Phase 37: roster expanded from 8 → 12 pieces. The classic 8 keep their
// IDs and colours; the 4 modern additions (cat / penguin / t-rex / crown)
// are appended so the existing 174 server tests' fixture orderings keep
// yielding the same first-8 picks. Room cap remains 8 players.
type PieceId =
  | "top-hat"
  | "race-car"
  | "dog"
  | "thimble"
  | "iron"
  | "wheelbarrow"
  | "boot"
  | "battleship"
  | "cat"
  | "penguin"
  | "t-rex"
  | "crown";

const PIECE_ORDER: readonly PieceId[] = [
  "top-hat", "race-car", "dog", "thimble",
  "iron",    "wheelbarrow", "boot", "battleship",
  "cat",     "penguin",     "t-rex", "crown",
] as const;

// Phase 32: piece <-> colour lockstep. The lobby token picker and the
// in-game token loader (client/src/Tokens.tsx COLOR_TO_TOKEN) both rely on
// these maps being canonical. Prior to Phase 32 piece was auto-assigned per
// seat order while the in-game model was looked up by colour, so a green
// player could be displayed as "Top Hat" but rendered as the dog model.
const PIECE_COLOR: Record<PieceId, string> = {
  "top-hat":     "#e74c3c",
  "race-car":    "#3498db",
  "dog":         "#2ecc71",
  "thimble":     "#f1c40f",
  "iron":        "#e67e22",
  "wheelbarrow": "#9b59b6",
  "boot":        "#1abc9c",
  "battleship":  "#fd79a8",
  "cat":         "#a0522d",
  "penguin":     "#34495e",
  "t-rex":       "#badc58",
  "crown":       "#d4af37",
};

const COLOR_TO_PIECE: Record<string, PieceId> = (() => {
  const out: Record<string, PieceId> = {};
  for (const id of PIECE_ORDER) out[PIECE_COLOR[id]] = id;
  return out;
})();

function isPieceId(v: unknown): v is PieceId {
  return typeof v === "string" && (PIECE_ORDER as readonly string[]).includes(v);
}

/** Phase 32: prefer the piece canonically associated with the player's
 *  colour. If that piece is already claimed, fall back to the next available
 *  piece in PIECE_ORDER. Defensive fallback to top-hat if all 12 are taken
 *  (impossible — only 8 player slots). */
function pickPieceForColor(
  color: string,
  used: ReadonlyArray<PieceId | undefined>,
): PieceId {
  const taken = new Set<PieceId>();
  for (const u of used) if (u) taken.add(u);
  const canonical = COLOR_TO_PIECE[color];
  if (canonical && !taken.has(canonical)) return canonical;
  for (const p of PIECE_ORDER) if (!taken.has(p)) return p;
  return "top-hat";
}

// Kept for legacy callers; new join paths use pickPieceForColor.
function autoPickPiece(used: ReadonlyArray<PieceId | undefined>): PieceId {
  const taken = new Set<PieceId>();
  for (const u of used) if (u) taken.add(u);
  for (const p of PIECE_ORDER) if (!taken.has(p)) return p;
  return "top-hat";
}
void autoPickPiece;

interface Player {
  socketId: string;
  name: string;
  color: string;
  /** Phase 29: token piece, auto-assigned on join. Optional only for tests
   *  fabricating Player[] inline — the lobby flow always assigns one. */
  piece?: PieceId;
  isHost: boolean;
  // Set when the underlying socket disconnects mid-game. Phase 40 keeps the
  // slot alive across the grace window so the player can rejoin with state
  // intact; on grace expiry the slot is forfeited (auto-bankrupt-on-debt /
  // turn auto-end) but the entry stays in players[] flagged disconnected.
  disconnected?: boolean;
  /** Phase 40: ms timestamp the socket dropped. Cleared on rejoin. */
  disconnectedAt?: number;
  /** Phase 40: stable, persistent identity that survives socket reconnects.
   *  The lobby flow generates one on first create/join (or accepts one from
   *  the client's localStorage on rejoin) and keeps it for the room lifetime.
   *  Optional only because the existing 174 tests fabricate Player[] inline. */
  playerId?: string;
}

interface JailFreeHand {
  chance: number;
  cc: number;
}

interface GamePlayer {
  socketId: string;
  name: string;
  color: string;
  /** Phase 29: copied from Player.piece when game starts. Optional for tests
   *  that synthesize GamePlayer[] inline. */
  piece?: PieceId;
  /** Phase 40: mirror of Player.playerId — stable identity across reconnects.
   *  Optional for the same reason: existing test fixtures don't set it. */
  playerId?: string;
  position: number;
  money: number;
  inJail: boolean;
  jailTurns: number;
  doublesInARow: number;
  disconnected: boolean;
  jailFreeCards: JailFreeHand;
  /** Phase 8: out of the game. Skipped in turn rotation; HUD greys out. */
  bankrupt: boolean;
}

type TurnPhase =
  | "awaiting-roll"
  | "animating-move"
  | "showing-card"
  | "awaiting-buy-decision"
  | "awaiting-end-turn"
  // Phase 8: debtor owes more than they hold; can mortgage/sell or declare
  // bankruptcy. Turn is frozen until game:settle-payment or game:bankrupt.
  | "awaiting-payment"
  // Phase 52 (Rent Gulag): a real-time 1v1 duel decides whether rent is paid.
  // The whole room's turn loop + AFK timer freeze until the duel resolves.
  | "dueling";

/** Phase 8: high-level game phase. 'finished' = winner declared. */
type GamePhaseState = "playing" | "finished";

/** Phase 8: bundle of stuff exchanged in one direction of a trade. */
interface TradeBundle {
  money: number;
  properties: number[];
  jailFree: { chance: number; cc: number };
}

interface PendingTrade {
  id: string;
  proposerId: string;
  targetId: string;
  give: TradeBundle;
  want: TradeBundle;
  createdAt: number;
}

/** Phase 8: outstanding payment that the debtor can't cover from cash. */
interface PendingPayment {
  amount: number;
  /** Socket id of the receiving player, "bank", or "free-parking" (Phase 41 pot). */
  creditor: string | "bank" | "free-parking";
  /** Socket id of the debtor — turn is frozen until they settle/bankrupt. */
  debtorId: string;
  /** Brief context for HUD (e.g. "rent on Boardwalk"). */
  reason: string;
}

interface LastMove {
  /** Monotonic per-game; lets the client detect a fresh move. */
  seq: number;
  playerSocketId: string;
  d1: number;
  d2: number;
  isDoubles: boolean;
  /** Tiles to hop through, in order. Excludes starting tile, includes final. */
  path: number[];
  /** True if the final entry is a teleport (e.g., to jail), not a hop. */
  teleportLast: boolean;
  passedGo: boolean;
  /** Human-readable game-log lines. */
  events: string[];
  /**
   * Phase 38: real rigid-body physics trajectory recorded on the server,
   * replayed identically on every client. `null` on synthetic card moves
   * (no dice rendered).
   */
  trajectory: DiceTrajectory | null;
}

interface PendingPurchase {
  tileIdx: number;
  price: number;
}

/**
 * Phase 7: house/hotel/mortgage state per tile.
 * houses: 0..4 = number of houses, 5 = hotel.
 * mortgaged: true if mortgaged (rent=0, doesn't count for monopoly).
 */
export interface BuildingState {
  houses: number;
  mortgaged: boolean;
}

interface LastCardDrawn {
  deck: DeckId;
  cardId: number;
  text: string;
  /** Per-game seq so clients can re-trigger the modal animation. */
  seq: number;
  /** Name of the player who drew it. */
  playerName: string;
  playerSocketId: string;
}

/**
 * When set, the next resolveLanding for a buyable tile uses this rent rule
 * instead of the normal one. Only set by card-driven moves
 * (move-to-nearest with rentMultiplier).
 */
interface CardRentOverride {
  /** "railroad-x" → multiplier × normal RR rent. */
  /** "utility-x"  → multiplier × dice sum. */
  kind: "railroad" | "utility";
  multiplier: number;
}

interface GameState {
  players: GamePlayer[];
  currentTurnIdx: number;
  turnPhase: TurnPhase;
  lastRoll: [number, number] | null;
  lastMove: LastMove | null;
  /** tileIdx -> ownerSocketId. Phase 5+. */
  propertyOwnership: Record<number, string>;
  /** Phase 7: tileIdx -> { houses, mortgaged }. Absent = no houses, not mortgaged. */
  building: Record<number, BuildingState>;
  /** Outstanding buy decision, if turnPhase === 'awaiting-buy-decision'. */
  pendingPurchase: PendingPurchase | null;
  /** Phase 6: chance + CC deck/discard order, by card index. */
  chanceDeckOrder: number[];
  chanceDiscardOrder: number[];
  ccDeckOrder: number[];
  ccDiscardOrder: number[];
  /** The card currently being shown to all clients (turnPhase==='showing-card'). */
  lastCardDrawn: LastCardDrawn | null;
  /**
   * Set during card resolution to suppress recursive card draws on a card-
   * driven landing. Cleared by finalizeTurn (and on every game:roll).
   */
  cardResolutionInProgress: boolean;
  /** When set, next buyable-landing rent calc uses this multiplier. */
  cardRentOverride: CardRentOverride | null;
  /** Phase 8: outstanding trade offer awaiting target response. */
  pendingTrade: PendingTrade | null;
  /** Phase 8: outstanding debt — turn frozen at 'awaiting-payment'. */
  pendingPayment: PendingPayment | null;
  /** Phase 52 (Rent Gulag): the live duel, if turnPhase === 'dueling'. Coarse
   *  + serializable, so it rides lobby:state and survives rejoin. Hot per-tick
   *  state lives in the in-memory DuelRuntime, not here. */
  activeDuel: ActiveDuel | null;
  /** Phase 8: 'playing' or 'finished'. */
  phase: GamePhaseState;
  /** Phase 8: socketId of the winner once phase==='finished'. */
  winnerId: string | null;
  startedAt: number;
}

interface Room {
  code: string;
  players: Player[];
  phase: Phase;
  createdAt: number;
  gameState: GameState | null;
  /** Phase 15: per-player live stats (separate from GameState so unit tests
   *  for game logic stay isolated). */
  playerStats: Record<string, PlayerStats>;
  /** Phase 15: rolling chat history (last CHAT_HISTORY_MAX). Server-authoritative. */
  chatMessages: ChatMessage[];
  /** Phase 15: achievement keys already unlocked, per player socketId. */
  achievementsByPlayer: Record<string, string[]>;
  /** Phase 41: Free Parking pot — accumulates Income/Luxury Tax payments,
   *  awarded in full to the next player who lands on Free Parking. Resets
   *  to 0 on collection and on lobby:start (new game). */
  freeParkingPot: number;
}

// ---------- Phase 15 types -------------------------------------------------

interface PlayerStats {
  rolls: number;
  doublesRolled: number;
  moneyEarned: number;
  moneySpent: number;
  propertiesOwned: number;
  buildingsBuilt: number;
  timesInJail: number;
  timesPassedGo: number;
}

interface ChatMessage {
  id: string;
  authorId: string;
  name: string;
  color: string;
  /** Phase 29: author's token piece, surfaced inline in chat. */
  piece?: PieceId;
  text: string;
  ts: number;
}

const CHAT_HISTORY_MAX = 50;
const CHAT_TEXT_MAX = 200;

const ACHIEVEMENT_KEYS = [
  "first-property",
  "first-monopoly",
  "first-house",
  "first-hotel",
  "first-jail",
  "tycoon",
  "pass-go-5",
] as const;
type AchievementKey = typeof ACHIEVEMENT_KEYS[number];

// ---- Config ----

const VALID_COLORS = new Set([
  "#e74c3c",
  "#3498db",
  "#2ecc71",
  "#f1c40f",
  "#e67e22",
  "#9b59b6",
  "#1abc9c",
  "#fd79a8",
]);

const NAME_MAX = 16;
const CODE_LEN = 6;
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const STARTING_MONEY = 1500;
const PASS_GO_AWARD = 200;
const JAIL_FINE = 50;
const JAIL_TILE = 10;
const GO_TO_JAIL_TILE = 30;
const MAX_JAIL_TURNS = 3;
const INCOME_TAX = 200;
const LUXURY_TAX = 100;

// ---- State ----

const rooms = new Map<string, Room>();
const playerSockets = new Map<string, string>();

// ---- Phase 40: rejoin / disconnect-grace state ---------------------------
//
// playerId → roomCode. Lets `lobby:rejoin` find the room without scanning
// every Map entry, and lets the disconnect handler look up the player's
// room even after the socket binding has been torn down.
const playerIdToRoom = new Map<string, string>();
// playerId → grace-timer handle. We forfeit the slot when this fires.
const disconnectTimers = new Map<string, NodeJS.Timeout>();
// 60s default; configurable via env so tests / QA can shrink the window.
const REJOIN_GRACE_MS = Math.max(
  500,
  Number(process.env.MONOPOLY_REJOIN_GRACE_MS ?? 60_000),
);

// ---- Phase 42: AFK auto-play timers --------------------------------------
//
// One per room, keyed on room.code. Re-armed every time broadcastRoomState
// runs while the active player is connected, the game is live, and the
// turn phase is one we know how to auto-resolve. On expiry the server
// dispatches the appropriate auto-action (roll / end-turn / skip-buy /
// card-ack) and broadcasts state again — which naturally re-arms for the
// next phase, producing the cascade behaviour Phase 42 wants.
//
// 10s default; configurable via env. Tests shrink it to a few ms.
const roomAfkTimers = new Map<string, NodeJS.Timeout>();
// Last-emitted expiresAt per room. Used to skip duplicate `turn:timer`
// emits when the deadline hasn't shifted (also lets tests assert state).
const roomAfkExpiresAt = new Map<string, number>();
const AFK_TIMER_MS = Math.max(
  1000,
  Number(process.env.MONOPOLY_AFK_TIMER_MS ?? 10_000),
);

// ---- Helpers ----

function genCode(): string {
  for (let attempt = 0; attempt < 16; attempt++) {
    let code = "";
    for (let i = 0; i < CODE_LEN; i++) {
      code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  throw new Error("Failed to generate unique room code");
}

// Phase 40: generate a stable, opaque player identity. crypto.randomUUID is
// available on Node ≥14.17 / 16.7. The client persists this in localStorage
// and replays it on `lobby:rejoin`.
function genPlayerId(): string {
  // require at the call site — no top-level import to avoid touching the
  // import block in this big file (surgical-changes rule).
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { randomUUID } = require("crypto") as typeof import("crypto");
  return randomUUID();
}

// Phase 40: a disconnected playerId is only valid for rejoin if the client
// supplies a string we'd plausibly have minted. Defensive sanitization —
// reject anything other than a 32-128-char alphanumeric/dash token.
function isValidPlayerIdShape(raw: unknown): raw is string {
  return typeof raw === "string" && /^[A-Za-z0-9-]{8,128}$/.test(raw);
}

/**
 * Phase 40: remap every reference to `oldSocketId` inside `room` (and the
 * global playerSockets map) to `newSocketId`. Called on `lobby:rejoin` after
 * the player's slot is located by `playerId`. We rewrite identifiers in
 * place rather than introduce a parallel id model so the gameplay handlers
 * — which still address players by socketId — keep working unchanged.
 *
 * Touches:
 *   - room.players[i].socketId
 *   - room.playerStats[oldId]            → [newId]
 *   - room.achievementsByPlayer[oldId]   → [newId]
 *   - room.chatMessages[i].authorId
 *   - room.gameState.players[i].socketId
 *   - room.gameState.propertyOwnership values
 *   - room.gameState.lastMove.playerSocketId
 *   - room.gameState.lastCardDrawn.playerSocketId
 *   - room.gameState.pendingPayment.{debtorId, creditor (if not "bank")}
 *   - room.gameState.pendingTrade.{proposerId, targetId}
 *   - room.gameState.winnerId
 *   - room.gameState.activeDuel.{landerSocketId, ownerSocketId}   (Phase 58)
 *   - the LIVE DuelRuntime (activeDuels.get(code)): combatant socketId +
 *     spectators set, and a markReconnected to resume the fight (Phase 58)
 *   - global playerSockets map
 */
function remapSocketId(room: Room, oldId: string, newId: string): void {
  if (oldId === newId) return;

  for (const p of room.players) if (p.socketId === oldId) p.socketId = newId;

  if (room.playerStats[oldId]) {
    room.playerStats[newId] = room.playerStats[oldId];
    delete room.playerStats[oldId];
  }
  if (room.achievementsByPlayer[oldId]) {
    room.achievementsByPlayer[newId] = room.achievementsByPlayer[oldId];
    delete room.achievementsByPlayer[oldId];
  }
  for (const m of room.chatMessages) if (m.authorId === oldId) m.authorId = newId;

  const gs = room.gameState;
  if (gs) {
    for (const gp of gs.players) if (gp.socketId === oldId) gp.socketId = newId;
    for (const [tileIdxStr, ownerId] of Object.entries(gs.propertyOwnership)) {
      if (ownerId === oldId) gs.propertyOwnership[Number(tileIdxStr)] = newId;
    }
    if (gs.lastMove && gs.lastMove.playerSocketId === oldId) {
      gs.lastMove.playerSocketId = newId;
    }
    if (gs.lastCardDrawn && gs.lastCardDrawn.playerSocketId === oldId) {
      gs.lastCardDrawn.playerSocketId = newId;
    }
    if (gs.pendingPayment) {
      if (gs.pendingPayment.debtorId === oldId) gs.pendingPayment.debtorId = newId;
      if (gs.pendingPayment.creditor === oldId) gs.pendingPayment.creditor = newId;
    }
    if (gs.pendingTrade) {
      if (gs.pendingTrade.proposerId === oldId) gs.pendingTrade.proposerId = newId;
      if (gs.pendingTrade.targetId === oldId) gs.pendingTrade.targetId = newId;
    }
    if (gs.winnerId === oldId) gs.winnerId = newId;
    // Phase 58: rewrite the COARSE, serializable duel summary so a reconnecting
    // combatant stays addressed correctly on the wire (this rides lobby:state).
    if (gs.activeDuel) {
      if (gs.activeDuel.landerSocketId === oldId) gs.activeDuel.landerSocketId = newId;
      if (gs.activeDuel.ownerSocketId === oldId) gs.activeDuel.ownerSocketId = newId;
    }
  }

  // Phase 58: reach into the LIVE runtime — keyed by ROLE, so only the
  // combatant's socketId field (and the spectators set) changes; HP/position are
  // preserved. If the remapped socket is a combatant, mark them RECONNECTED so
  // the runtime cancels its disconnect-grace and the fight resumes at preserved
  // HP. The stable playerId never changes, so role is unaffected.
  const runtime = activeDuels.get(room.code);
  if (runtime) {
    const role = runtime.remapCombatantSocket(oldId, newId);
    if (role) {
      const gp = room.gameState?.players.find((p) => p.socketId === newId);
      if (gp?.playerId) runtime.markReconnected(gp.playerId);
    }
  }

  if (playerSockets.get(oldId) === room.code) playerSockets.delete(oldId);
  playerSockets.set(newId, room.code);
}

/**
 * Phase 40: mark a player slot as disconnected and schedule the grace timer.
 * Does NOT auto-bankrupt or advance the turn — those are forfeit-time effects
 * deferred to `forfeitDisconnected` when the timer fires. Idempotent: a second
 * call (e.g. another connection drop while still in grace) re-arms the timer.
 *
 * Phase 58 — DUEL-AWARE: if a duel is live for this room (turnPhase==='dueling'
 * or a runtime is registered) AND the dropped playerId is one of the two
 * combatants, notify the runtime (`onCombatantDisconnect`) so it freezes+decays
 * that fighter and arms its OWN shorter disconnect-grace. The slow ~60 s board
 * REJOIN_GRACE forfeit timer is STILL armed (it governs whether the player keeps
 * their seat in the GAME afterward), but `forfeitDisconnected` will NOT resolve
 * or strand the duel — the runtime's own short grace decides the fight first,
 * and `forfeitDisconnected`'s backstop only steps in if the duel somehow outlives
 * it (resolving it deterministically before the board cleanup). A combatant is
 * thus never double-penalized: absence is decided once, by the duel.
 */
function markDisconnected(io: SocketIOServer, room: Room, playerId: string): void {
  const lobbyP = room.players.find((p) => p.playerId === playerId);
  if (!lobbyP) return;
  lobbyP.disconnected = true;
  lobbyP.disconnectedAt = Date.now();
  if (room.gameState) {
    const gp = room.gameState.players.find((p) => p.playerId === playerId);
    if (gp) gp.disconnected = true;
  }
  // Phase 58: tell a live duel one of its combatants just dropped. The runtime
  // decides the fight on ITS short grace; the board REJOIN_GRACE below still
  // arms for seat-keeping but defers to the duel (forfeitDisconnected backstop).
  const runtime = activeDuels.get(room.code);
  if (runtime && runtime.roleForPlayer(playerId)) {
    runtime.onCombatantDisconnect(playerId);
  }
  // Reset any pending forfeit timer; reschedule fresh.
  const existing = disconnectTimers.get(playerId);
  if (existing) clearTimeout(existing);
  const t = setTimeout(() => {
    disconnectTimers.delete(playerId);
    const r = rooms.get(room.code);
    if (!r) return;
    forfeitDisconnected(io, r, playerId);
  }, REJOIN_GRACE_MS);
  // Don't keep the event loop alive purely for this timer (matters in tests).
  if (typeof t.unref === "function") t.unref();
  disconnectTimers.set(playerId, t);
  broadcastRoomState(io, room.code);
}

/**
 * Phase 40: grace timer expired without rejoin — apply the aggressive cleanup
 * the pre-Phase-40 disconnect handler used to do inline:
 *   - Auto-bankrupt the slot if it has an outstanding pendingPayment debt.
 *   - Cancel any in-flight trade involving this slot.
 *   - If it was their turn, auto-end the turn (no roll, no buys).
 *   - Drop the room if every slot is now disconnected.
 * The slot itself stays in players[] flagged disconnected — we don't splice.
 */
function forfeitDisconnected(io: SocketIOServer, room: Room, playerId: string): void {
  const lobbyP = room.players.find((p) => p.playerId === playerId);
  if (!lobbyP || !lobbyP.disconnected) return;
  if (room.phase !== "in-game" || !room.gameState) {
    // Lobby-phase forfeit: drop the slot. Promote a new host if needed.
    const idx = room.players.findIndex((p) => p.playerId === playerId);
    if (idx >= 0) {
      const wasHost = room.players[idx].isHost;
      room.players.splice(idx, 1);
      if (room.players.length === 0) {
        // Phase 58: single teardown chokepoint — clears any live duel's 30 Hz
        // timer + the board AFK timer before the room vanishes.
        teardownRoom(room.code);
        playerIdToRoom.delete(playerId);
        return;
      }
      if (wasHost) room.players[0].isHost = true;
    }
    playerIdToRoom.delete(playerId);
    broadcastRoomState(io, room.code);
    return;
  }
  const gs = room.gameState;
  const gp = gs.players.find((p) => p.playerId === playerId);

  // Phase 58 BACKSTOP: if the slow board grace fires while a duel is STILL live
  // for this room and this player is a combatant, resolve the duel first so the
  // room can never be stranded in "dueling" forever. The runtime's own short
  // disconnect-grace normally fires long before this (DUEL_DISCONNECT_GRACE_MS ≪
  // REJOIN_GRACE_MS), but a torn-down-runtime-without-resolution edge (or a test
  // shrinking REJOIN_GRACE below the duel grace) must still terminate cleanly.
  // The disconnector LOSES: lander-DC → owner wins → rent paid; owner-DC →
  // lander wins → rent waived. teardownDuel first (clears any lingering timer),
  // then resolveDuel (idempotent — a no-op if the runtime already resolved).
  if (gs.turnPhase === "dueling" && gs.activeDuel) {
    const duel = gs.activeDuel;
    const combatant =
      duel.landerPlayerId === playerId
        ? "lander"
        : duel.ownerPlayerId === playerId
        ? "owner"
        : null;
    if (combatant) {
      teardownDuel(room.code);
      // Disconnector loses → the OTHER role wins.
      resolveDuel(io, room, combatant === "lander" ? "owner-won" : "lander-won", "disconnect");
    }
  }

  if (gp && gs.pendingPayment && gs.pendingPayment.debtorId === gp.socketId) {
    const events = gs.lastMove?.events ?? [];
    events.push(`${gp.name} forfeited (rejoin window expired) — auto-bankrupting`);
    liquidateBankrupt(gs, gp, gs.pendingPayment.creditor, events, room);
    gs.pendingPayment = null;
    if (gs.lastMove) gs.lastMove.events = events;
  }
  if (gp && gs.pendingTrade &&
      (gs.pendingTrade.proposerId === gp.socketId ||
       gs.pendingTrade.targetId === gp.socketId)) {
    gs.pendingTrade = null;
  }
  const ended = checkWinCondition(gs);
  if (ended) {
    const winner = gs.players.find((p) => p.socketId === gs.winnerId);
    io.to(room.code).emit("game:over", {
      winnerId: gs.winnerId,
      winnerName: winner?.name ?? null,
    });
  } else if (gp) {
    // If it was their turn, auto-end without roll/buys (Karpathy: simplest
    // policy that's correct — finalizeTurn already handles the bankrupt /
    // disconnected skip in nextActivePlayerIdx).
    if (gs.players[gs.currentTurnIdx]?.socketId === gp.socketId) {
      const nextIdx = nextActivePlayerIdx(gs, gs.currentTurnIdx);
      if (nextIdx !== gs.currentTurnIdx) {
        gs.currentTurnIdx = nextIdx;
        gs.turnPhase = "awaiting-roll";
        gs.pendingPurchase = null;
        gs.lastCardDrawn = null;
        gs.cardResolutionInProgress = false;
        gs.cardRentOverride = null;
        gs.players[nextIdx].doublesInARow = 0;
      }
    }
  }
  console.log(`[room] forfeit code=${room.code} playerId=${playerId}`);
  broadcastRoomState(io, room.code);

  if (room.players.every((p) => p.disconnected)) {
    // Phase 58: single teardown chokepoint (duel interval + AFK timer + delete).
    teardownRoom(room.code);
    for (const p of room.players) if (p.playerId) playerIdToRoom.delete(p.playerId);
    console.log(`[room] deleted code=${room.code} (all disconnected)`);
  }
}

function sanitizeName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\x00-\x1F\x7F]/g, "").trim().slice(0, NAME_MAX);
  if (!cleaned) return null;
  return cleaned;
}

function validColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  return VALID_COLORS.has(raw) ? raw : null;
}

function rollD6(): number {
  return 1 + Math.floor(Math.random() * 6);
}

function broadcastRoomState(io: SocketIOServer, code: string) {
  const room = rooms.get(code);
  if (!room) return;
  // Phase 15: derive propertiesOwned snapshot per player at broadcast time.
  if (room.gameState) syncPropertiesOwnedStat(room);
  io.to(code).emit("lobby:state", { room });
  // Phase 42: re-evaluate AFK timer after every state change.
  evaluateAfkTimer(io, code);
}

// ---- Phase 42: AFK auto-play helpers -------------------------------------

/** Phases on which we auto-resolve when the active player goes idle. */
const AFK_AUTO_PHASES: ReadonlySet<TurnPhase> = new Set<TurnPhase>([
  "awaiting-roll",
  "animating-move",
  "awaiting-buy-decision",
  "showing-card",
]);

function clearAfkTimer(code: string): void {
  const t = roomAfkTimers.get(code);
  if (t) clearTimeout(t);
  roomAfkTimers.delete(code);
  roomAfkExpiresAt.delete(code);
}

/**
 * Phase 58: the SINGLE chokepoint for deleting a room. Every site that drops a
 * room funnels through here so a vanishing room can NEVER strand a 30 Hz duel
 * interval or a board AFK timer:
 *   - teardownDuel(code): clears the live runtime's interval + any duel timers
 *     and removes the activeDuels entry (idempotent / no-op if no duel),
 *   - clearAfkTimer(code): clears the board AFK timer + its expiry bookkeeping,
 *   - rooms.delete(code).
 * Idempotent and safe to call for an unknown room. (Caller still removes the
 * relevant playerIdToRoom entries — those are per-player, not per-room.)
 */
function teardownRoom(code: string): void {
  teardownDuel(code);
  clearAfkTimer(code);
  rooms.delete(code);
}

/**
 * Decide whether a room currently *wants* an armed AFK timer, and emit
 * `turn:timer` accordingly. Called from broadcastRoomState so every state
 * mutation re-evaluates implicitly. Cancellation rules:
 *   - game finished / no gameState → cleared
 *   - active player disconnected (Phase 40 handles them) → cleared
 *   - pendingPayment / pendingTrade open → cleared (debt + trade have
 *     their own resolution paths)
 *   - turnPhase not in AFK_AUTO_PHASES → cleared
 * Otherwise: arm a fresh AFK_TIMER_MS deadline and emit it.
 */
function evaluateAfkTimer(io: SocketIOServer, code: string): void {
  const room = rooms.get(code);
  if (!room) {
    clearAfkTimer(code);
    return;
  }
  const gs = room.gameState;
  const active = gs?.players[gs.currentTurnIdx];
  const shouldArm =
    room.phase === "in-game" &&
    !!gs &&
    gs.phase !== "finished" &&
    !!active &&
    !active.disconnected &&
    !active.bankrupt &&
    !gs.pendingPayment &&
    !gs.pendingTrade &&
    // Phase 57 freeze: during a duel the whole board (turn loop + AFK clock) is
    // frozen. `"dueling"` is already absent from AFK_AUTO_PHASES, but guard the
    // live-runtime registry too so even a stale timer can never re-arm mid-duel.
    gs.turnPhase !== "dueling" &&
    !activeDuels.has(code) &&
    AFK_AUTO_PHASES.has(gs.turnPhase);

  if (!shouldArm) {
    if (roomAfkTimers.has(code) || roomAfkExpiresAt.has(code)) {
      clearAfkTimer(code);
      io.to(code).emit("turn:timer", { expiresAt: null });
    }
    return;
  }

  const expiresAt = Date.now() + AFK_TIMER_MS;
  // Clear any pre-existing timer (we always rearm to a fresh deadline).
  const existing = roomAfkTimers.get(code);
  if (existing) clearTimeout(existing);
  const handle = setTimeout(() => {
    roomAfkTimers.delete(code);
    roomAfkExpiresAt.delete(code);
    const r = rooms.get(code);
    if (r) fireAfkAutoAction(io, r);
  }, AFK_TIMER_MS);
  if (typeof handle.unref === "function") handle.unref();
  roomAfkTimers.set(code, handle);
  roomAfkExpiresAt.set(code, expiresAt);
  io.to(code).emit("turn:timer", {
    expiresAt,
    remainingMs: AFK_TIMER_MS,
    phase: gs!.turnPhase,
    currentTurnIdx: gs!.currentTurnIdx,
  });
}

/**
 * Auto-action dispatcher. Looks at the current turnPhase and runs the
 * server-side equivalent of the player's expected interaction. Each branch
 * mirrors the body of the corresponding socket handler. broadcastRoomState
 * at the end re-arms the AFK timer for whatever phase the game has now
 * landed in (or clears it, if the game is over / a payment/trade opened).
 */
function fireAfkAutoAction(io: SocketIOServer, room: Room): void {
  if (!room.gameState) return;
  const gs = room.gameState;
  if (gs.phase === "finished") return;
  // Phase 57 freeze: never auto-act during a duel (the board is frozen for the
  // whole room until resolveDuel restores the turn phase). Belt-and-suspenders
  // alongside the AFK_AUTO_PHASES omission of "dueling".
  if (gs.turnPhase === "dueling" || activeDuels.has(room.code)) return;
  const player = gs.players[gs.currentTurnIdx];
  if (!player || player.disconnected || player.bankrupt) return;
  if (gs.pendingPayment || gs.pendingTrade) return;
  if (!AFK_AUTO_PHASES.has(gs.turnPhase)) return;

  const phase = gs.turnPhase;
  if (phase === "awaiting-roll") {
    autoRoll(io, room);
  } else if (phase === "animating-move") {
    autoEndTurn(io, room);
  } else if (phase === "awaiting-buy-decision") {
    autoSkipBuy(io, room);
  } else if (phase === "showing-card") {
    autoAckCard(io, room);
  }
  broadcastRoomState(io, room.code);
}

/** Mirrors the body of the `game:roll` handler — same dice trajectory,
 *  same stats/achievement bookkeeping. The only difference is the action
 *  is server-initiated, so there's no socket callback. */
function autoRoll(io: SocketIOServer, room: Room): void {
  const gs = room.gameState!;
  const beforeJail = gs.players[gs.currentTurnIdx].inJail;
  const move = resolveRoll(gs);
  gs.lastMove = move;
  gs.turnPhase = "animating-move";

  const player = gs.players[gs.currentTurnIdx];
  const stats = ensureStats(room, player.socketId);
  stats.rolls += 1;
  if (move.isDoubles) stats.doublesRolled += 1;
  if (move.passedGo) {
    stats.timesPassedGo += 1;
    stats.moneyEarned += PASS_GO_AWARD;
    notifyPaymentIn(io, player.socketId, PASS_GO_AWARD, "passing GO");
  }
  if (player.inJail && !beforeJail) {
    stats.timesInJail += 1;
  }
  syncPropertiesOwnedStat(room);
  checkAchievements(io, room, player);
  if (gs.lastMove) {
    gs.lastMove.events = [
      ...gs.lastMove.events,
      `${player.name} auto-rolled (idle)`,
    ];
  }
}

/** Mirrors the body of the `game:end-turn` / `game:animation-done` handler.
 *  The active player went idle through dice animation — server resolves
 *  landing on their behalf. resolveLanding may park at awaiting-buy-decision
 *  or showing-card; if so, the cascading AFK timer takes over. */
function autoEndTurn(io: SocketIOServer, room: Room): void {
  const gs = room.gameState!;
  const turnDone = resolveLanding(gs, room, io);
  if (turnDone) finalizeTurn(gs);
}

/** Mirrors `game:skip-buy`. */
function autoSkipBuy(io: SocketIOServer, room: Room): void {
  const gs = room.gameState!;
  if (!gs.pendingPurchase) return;
  const player = gs.players[gs.currentTurnIdx];
  const { tileIdx } = gs.pendingPurchase;
  if (gs.lastMove) {
    gs.lastMove.events = [
      ...gs.lastMove.events,
      `${player.name} auto-skipped ${TILES[tileIdx].name} (idle)`,
    ];
  }
  finalizeTurn(gs);
  void io;
}

/** Mirrors `game:card-acked`. */
function autoAckCard(io: SocketIOServer, room: Room): void {
  const gs = room.gameState!;
  if (!gs.lastCardDrawn) return;
  const turnDone = applyCurrentCardEffect(gs, room, io);
  if (turnDone) finalizeTurn(gs);
}

/**
 * Phase 34: emit a "you got paid" event to a single recipient socket. Used
 * for rent received, GO bonus, Chance/Community Chest payouts, trade money
 * coming in. The client renders a centered toast + plays the moneyChime SFX.
 *
 * No-op when amount <= 0 or io is missing (test contexts).
 */
function notifyPaymentIn(
  io: SocketIOServer | undefined,
  recipientSocketId: string,
  amount: number,
  reason: string,
): void {
  if (!io) return;
  if (amount <= 0) return;
  io.to(recipientSocketId).emit("payment:received", { amount, reason });
}

/**
 * Phase 35: mirror of notifyPaymentIn for the payer. Whenever a player loses
 * money — rent owed, taxes, card pay-bank/pay-each, deferred debt settled —
 * the server emits payment:sent so the client can paint a red "you paid"
 * toast + screen flash. Goal is zero ambiguity for either party that money
 * just changed hands. No-op when amount<=0 or io is missing.
 */
function notifyPaymentOut(
  io: SocketIOServer | undefined,
  payerSocketId: string,
  amount: number,
  reason: string,
): void {
  if (!io) return;
  if (amount <= 0) return;
  io.to(payerSocketId).emit("payment:sent", { amount, reason });
}

// ---------- Phase 15 helpers ----------------------------------------------

function emptyStats(): PlayerStats {
  return {
    rolls: 0,
    doublesRolled: 0,
    moneyEarned: 0,
    moneySpent: 0,
    propertiesOwned: 0,
    buildingsBuilt: 0,
    timesInJail: 0,
    timesPassedGo: 0,
  };
}

function ensureStats(room: Room, socketId: string): PlayerStats {
  if (!room.playerStats[socketId]) room.playerStats[socketId] = emptyStats();
  return room.playerStats[socketId];
}

function syncPropertiesOwnedStat(room: Room): void {
  if (!room.gameState) return;
  const counts: Record<string, number> = {};
  for (const ownerId of Object.values(room.gameState.propertyOwnership)) {
    counts[ownerId] = (counts[ownerId] ?? 0) + 1;
  }
  for (const p of room.gameState.players) {
    const s = ensureStats(room, p.socketId);
    s.propertiesOwned = counts[p.socketId] ?? 0;
  }
}

/** Track a money delta — positive = earned, negative = spent. */
function trackMoneyDelta(room: Room, socketId: string, delta: number): void {
  const s = ensureStats(room, socketId);
  if (delta > 0) s.moneyEarned += delta;
  else if (delta < 0) s.moneySpent += -delta;
}

function unlockAchievement(
  io: SocketIOServer,
  room: Room,
  player: GamePlayer,
  key: AchievementKey,
): void {
  const list = room.achievementsByPlayer[player.socketId] ?? [];
  if (list.includes(key)) return;
  list.push(key);
  room.achievementsByPlayer[player.socketId] = list;
  io.to(room.code).emit("achievement:unlock", {
    playerId: player.socketId,
    playerName: player.name,
    // Phase 29: include color + piece so toasts can render the player chip.
    playerColor: player.color,
    piece: player.piece,
    key,
  });
}

/** Check all relevant achievements for the given player after a state change. */
function checkAchievements(io: SocketIOServer, room: Room, player: GamePlayer): void {
  if (!room.gameState) return;
  const gs = room.gameState;
  // first-property: any property owned.
  let owned = 0;
  for (const v of Object.values(gs.propertyOwnership)) if (v === player.socketId) owned += 1;
  if (owned >= 1) unlockAchievement(io, room, player, "first-property");
  // first-monopoly: full color group owned.
  const groups: ColorGroup[] = ["brown", "light-blue", "pink", "orange", "red", "yellow", "green", "blue"];
  for (const g of groups) {
    const tiles = colorGroupTiles(g);
    if (tiles.length > 0 && tiles.every((idx) => gs.propertyOwnership[idx] === player.socketId)) {
      unlockAchievement(io, room, player, "first-monopoly");
      break;
    }
  }
  // first-house / first-hotel: any building they own.
  for (const [tileIdxStr, ownerId] of Object.entries(gs.propertyOwnership)) {
    if (ownerId !== player.socketId) continue;
    const idx = Number(tileIdxStr);
    const b = gs.building[idx];
    if (!b) continue;
    if (b.houses >= 1 && b.houses <= 4) unlockAchievement(io, room, player, "first-house");
    if (b.houses === 5) unlockAchievement(io, room, player, "first-hotel");
  }
  // tycoon: net worth ≥ 5000.
  let netWorth = player.money;
  for (const [tileIdxStr, ownerId] of Object.entries(gs.propertyOwnership)) {
    if (ownerId !== player.socketId) continue;
    const idx = Number(tileIdxStr);
    const tile = TILES[idx];
    const price = tile.price ?? 0;
    const b = gs.building[idx];
    if (b?.mortgaged) netWorth += Math.floor(price / 2);
    else netWorth += price;
    if (b && b.houses > 0 && tile.kind === "property") {
      const houseCost = tile.houseCost ?? 0;
      netWorth += Math.floor((b.houses * houseCost) / 2);
    }
  }
  if (netWorth >= 5000) unlockAchievement(io, room, player, "tycoon");
  // pass-go-5: stats counter.
  const s = ensureStats(room, player.socketId);
  if (s.timesPassedGo >= 5) unlockAchievement(io, room, player, "pass-go-5");
  if (s.timesInJail >= 1) unlockAchievement(io, room, player, "first-jail");
}

function chatMsgId(): string {
  return `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Phase 54: derive a stable 32-bit PRNG seed from a room code so a debug duel
 *  is reproducible (the duel sim demands a deterministic, non-clock seed). FNV-1a
 *  over the code's char codes — pure, no clock, no Math.random. */
function hashRoomSeed(code: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < code.length; i++) {
    h ^= code.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function findActivePlayerSocketId(gs: GameState): string | null {
  const p = gs.players[gs.currentTurnIdx];
  return p ? p.socketId : null;
}

function nextActivePlayerIdx(gs: GameState, fromIdx: number): number {
  // Advance past disconnected OR bankrupt slots. If everyone is out, return
  // fromIdx unchanged (caller should already have detected the win condition).
  const n = gs.players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (fromIdx + step) % n;
    const p = gs.players[idx];
    if (!p.disconnected && !p.bankrupt) return idx;
  }
  return fromIdx;
}

// Phase 8: count of players still in the game (not bankrupt; disconnect alone
// doesn't eliminate, since they could conceivably reconnect — but they're
// skipped in turn rotation just like a bankrupt player).
function activePlayerCount(gs: GameState): number {
  let n = 0;
  for (const p of gs.players) if (!p.bankrupt) n += 1;
  return n;
}

function initGameState(players: Player[]): GameState {
  return {
    players: players.map((p) => ({
      socketId: p.socketId,
      name: p.name,
      color: p.color,
      // Phase 29: snapshot piece into game state (immutable for the duration
      // of the game).
      piece: p.piece,
      // Phase 40: snapshot stable playerId so rejoin can locate this slot.
      playerId: p.playerId,
      position: 0,
      money: STARTING_MONEY,
      inJail: false,
      jailTurns: 0,
      doublesInARow: 0,
      disconnected: false,
      jailFreeCards: { chance: 0, cc: 0 },
      bankrupt: false,
    })),
    currentTurnIdx: 0,
    turnPhase: "awaiting-roll",
    lastRoll: null,
    lastMove: null,
    propertyOwnership: {},
    building: {},
    pendingPurchase: null,
    chanceDeckOrder: shuffleIndices(CHANCE_DECK.length),
    chanceDiscardOrder: [],
    ccDeckOrder: shuffleIndices(CC_DECK.length),
    ccDiscardOrder: [],
    lastCardDrawn: null,
    cardResolutionInProgress: false,
    cardRentOverride: null,
    pendingTrade: null,
    pendingPayment: null,
    activeDuel: null,
    phase: "playing",
    winnerId: null,
    startedAt: Date.now(),
  };
}

let moveSeqCounter = 0;
let cardSeqCounter = 0;
let tradeIdCounter = 0;
// Phase 57: monotonic per-process duel seq, stamped onto gs.activeDuel.seq so a
// client can detect a fresh duel (the lastMove.seq idiom).
let duelSeqCounter = 0;

// ---- Phase 8: payment / bankruptcy / trade helpers ----------------------

/**
 * Try to deduct `amount` from `debtor` and pay `creditor` (or just the bank).
 * If the debtor's cash is below `amount`, set pendingPayment + freeze the
 * turn at 'awaiting-payment' instead. Returns true iff the deduction was
 * applied immediately.
 */
function tryDeductOrPend(
  gs: GameState,
  debtor: GamePlayer,
  amount: number,
  creditor: string | "bank" | "free-parking",
  reason: string,
  room?: Room,
  io?: SocketIOServer,
): boolean {
  if (amount <= 0) return true;
  if (debtor.money >= amount) {
    debtor.money -= amount;
    if (creditor === "free-parking") {
      // Phase 41 house rule: tax payments accumulate in the room's Free
      // Parking pot instead of vanishing to the bank. Earned/Spent stats
      // still credit the debtor's spend column.
      if (room) {
        room.freeParkingPot += amount;
        trackMoneyDelta(room, debtor.socketId, -amount);
      }
    } else if (creditor !== "bank") {
      const c = gs.players.find((p) => p.socketId === creditor);
      if (c) c.money += amount;
      // Phase 24: track money flow for both sides (Earned was missing for
      // rent receipts before — see settle handler below for the deferred path).
      if (room) {
        trackMoneyDelta(room, debtor.socketId, -amount);
        if (c) trackMoneyDelta(room, c.socketId, amount);
      }
      // Phase 34: notify the recipient with a "you got paid" toast.
      if (c) notifyPaymentIn(io, c.socketId, amount, reason);
    } else if (room) {
      trackMoneyDelta(room, debtor.socketId, -amount);
    }
    // Phase 35: notify the payer with a "you paid" toast (red variant +
    // screen flash). Fires regardless of creditor — paying the bank still
    // hurts and should register.
    notifyPaymentOut(io, debtor.socketId, amount, reason);
    return true;
  }
  // Insufficient — pend. Money flow tracking deferred until settle/bankrupt.
  gs.pendingPayment = {
    amount,
    creditor,
    debtorId: debtor.socketId,
    reason,
  };
  gs.turnPhase = "awaiting-payment";
  return false;
}

/**
 * Liquidate everything `debtor` owns to `creditor` ("bank" or socketId) and
 * mark them bankrupt. After this:
 *   - debtor.bankrupt = true, money = 0
 *   - all properties: if creditor is a player, ownership transfers (mortgage
 *     status preserved, houses/hotels demolished and their refund value goes
 *     to the creditor); if creditor is the bank, properties become unowned
 *     and houses are returned to the bank with no refund.
 *   - jail-free cards: transferred to creditor (bank → discard piles).
 */
function liquidateBankrupt(
  gs: GameState,
  debtor: GamePlayer,
  creditor: string | "bank" | "free-parking",
  events: string[],
  room?: Room,
): void {
  // 1. Demolish houses; collect refund.
  let refund = 0;
  for (const [tileIdxStr, ownerId] of Object.entries(gs.propertyOwnership)) {
    if (ownerId !== debtor.socketId) continue;
    const idx = Number(tileIdxStr);
    const tile = TILES[idx];
    const b = gs.building[idx];
    if (b && b.houses > 0 && tile?.kind === "property") {
      const houseCost = tile.houseCost ?? 0;
      // Hotel = 5 (= 4 houses + 1 hotel-step). Refund half.
      refund += Math.floor((b.houses * houseCost) / 2);
      gs.building[idx] = { houses: 0, mortgaged: b.mortgaged };
    }
  }

  // 2. Transfer cash + refund to creditor.
  let cashTransfer = debtor.money + refund;
  if (cashTransfer < 0) cashTransfer = 0;
  if (creditor === "free-parking") {
    // Phase 41: bankrupt while owing tax — whatever the debtor can scrape
    // together (cash + house-sale refunds) still flows into the pot.
    if (room) room.freeParkingPot += cashTransfer;
  } else if (creditor !== "bank") {
    const c = gs.players.find((p) => p.socketId === creditor);
    if (c) c.money += cashTransfer;
  }
  debtor.money = 0;

  // Phase 41: "free-parking" behaves like "bank" for non-cash assets — the
  // pot can't own properties or hold jail-free cards.
  const nonPlayerCreditor = creditor === "bank" || creditor === "free-parking";

  // 3. Transfer property ownership.
  for (const [tileIdxStr, ownerId] of Object.entries(gs.propertyOwnership)) {
    if (ownerId !== debtor.socketId) continue;
    const idx = Number(tileIdxStr);
    if (nonPlayerCreditor) {
      delete gs.propertyOwnership[idx];
      // Building state for an unowned tile is irrelevant; clear it.
      if (gs.building[idx]) delete gs.building[idx];
    } else {
      gs.propertyOwnership[idx] = creditor;
    }
  }

  // 4. Transfer jail-free cards.
  const jfChance = debtor.jailFreeCards.chance;
  const jfCC = debtor.jailFreeCards.cc;
  if (!nonPlayerCreditor) {
    const c = gs.players.find((p) => p.socketId === creditor);
    if (c) {
      c.jailFreeCards.chance += jfChance;
      c.jailFreeCards.cc += jfCC;
    }
  } else {
    // Return to bottom of respective discard piles.
    const chId = CHANCE_DECK.findIndex((c) => c.effect.kind === "get-out-of-jail-free");
    const ccId = CC_DECK.findIndex((c) => c.effect.kind === "get-out-of-jail-free");
    for (let i = 0; i < jfChance; i++) if (chId >= 0) gs.chanceDiscardOrder.push(chId);
    for (let i = 0; i < jfCC; i++) if (ccId >= 0) gs.ccDiscardOrder.push(ccId);
  }
  debtor.jailFreeCards.chance = 0;
  debtor.jailFreeCards.cc = 0;

  // 5. Mark bankrupt and freeze position. Also clear in-jail state — they're
  // out of the game, jail status is moot.
  debtor.bankrupt = true;
  debtor.inJail = false;
  debtor.jailTurns = 0;
  debtor.doublesInARow = 0;

  const creditorName =
    creditor === "bank"
      ? "the bank"
      : creditor === "free-parking"
        ? "the Free Parking pot"
        : gs.players.find((p) => p.socketId === creditor)?.name ?? "creditor";
  events.push(`${debtor.name} declared BANKRUPTCY → ${creditorName}`);
}

/**
 * Phase 8: check whether only one non-bankrupt player remains. If so, set
 * gs.phase='finished' + gs.winnerId. Returns true if the game just ended.
 */
function checkWinCondition(gs: GameState): boolean {
  if (gs.phase === "finished") return false;
  const survivors = gs.players.filter((p) => !p.bankrupt);
  if (survivors.length <= 1) {
    gs.phase = "finished";
    gs.winnerId = survivors[0]?.socketId ?? null;
    gs.turnPhase = "awaiting-roll"; // value doesn't matter after game ends
    gs.pendingPayment = null;
    gs.pendingTrade = null;
    gs.pendingPurchase = null;
    return true;
  }
  return false;
}

// ---- Phase 8: trade validation + execution -------------------------------

interface TradeValidationResult {
  ok: boolean;
  error?: string;
}

function isValidTradeBundle(b: unknown): b is TradeBundle {
  if (!b || typeof b !== "object") return false;
  const t = b as Partial<TradeBundle>;
  if (typeof t.money !== "number" || !Number.isFinite(t.money) || t.money < 0) return false;
  if (!Array.isArray(t.properties)) return false;
  for (const p of t.properties) {
    if (!Number.isInteger(p) || p < 0 || p >= NUM_TILES) return false;
  }
  if (!t.jailFree || typeof t.jailFree !== "object") return false;
  const jf = t.jailFree as Partial<JailFreeHand>;
  if (
    typeof jf.chance !== "number" || jf.chance < 0 || !Number.isInteger(jf.chance) ||
    typeof jf.cc !== "number" || jf.cc < 0 || !Number.isInteger(jf.cc)
  ) return false;
  return true;
}

function bundleIsEmpty(b: TradeBundle): boolean {
  return b.money === 0 && b.properties.length === 0 && b.jailFree.chance === 0 && b.jailFree.cc === 0;
}

/**
 * Validate that `owner` can deliver `bundle`. Properties must be owned and
 * have NO houses anywhere in the same color group (transferring would break
 * the even-build invariant). Money + jail-free counts must be sufficient.
 */
function validateTradeBundle(
  gs: GameState,
  ownerId: string,
  bundle: TradeBundle,
): TradeValidationResult {
  const owner = gs.players.find((p) => p.socketId === ownerId);
  if (!owner || owner.bankrupt) return { ok: false, error: "Owner not in game" };

  if (owner.money < bundle.money) return { ok: false, error: `${owner.name} needs $${bundle.money}` };
  if (owner.jailFreeCards.chance < bundle.jailFree.chance)
    return { ok: false, error: `${owner.name} doesn't have ${bundle.jailFree.chance} Chance jail-free cards` };
  if (owner.jailFreeCards.cc < bundle.jailFree.cc)
    return { ok: false, error: `${owner.name} doesn't have ${bundle.jailFree.cc} CC jail-free cards` };

  const seen = new Set<number>();
  for (const tileIdx of bundle.properties) {
    if (seen.has(tileIdx)) return { ok: false, error: "Duplicate property in trade" };
    seen.add(tileIdx);
    const tile = TILES[tileIdx];
    if (!tile || !isBuyable(tile)) return { ok: false, error: `Tile ${tileIdx} not tradable` };
    if (gs.propertyOwnership[tileIdx] !== ownerId) {
      return { ok: false, error: `${owner.name} doesn't own ${tile.name}` };
    }
    // Check houses on THIS property.
    const b = gs.building[tileIdx];
    if (b && b.houses > 0) {
      return { ok: false, error: `${tile.name} has buildings — sell first` };
    }
    // Check houses anywhere in same color group (would break even-build if
    // ownership of one tile changes mid-monopoly).
    if (tile.kind === "property" && tile.group) {
      const groupTiles = colorGroupTiles(tile.group);
      for (const gIdx of groupTiles) {
        const gb = gs.building[gIdx];
        if (gb && gb.houses > 0) {
          return { ok: false, error: `${TILES[gIdx].name} (same group) has buildings — sell first` };
        }
      }
    }
  }
  return { ok: true };
}

/** Atomically execute a validated trade. Caller must validate first. */
function executeTrade(
  gs: GameState,
  trade: PendingTrade,
  events: string[],
  io?: SocketIOServer,
): void {
  const proposer = gs.players.find((p) => p.socketId === trade.proposerId)!;
  const target = gs.players.find((p) => p.socketId === trade.targetId)!;

  // Money.
  proposer.money -= trade.give.money;
  target.money += trade.give.money;
  target.money -= trade.want.money;
  proposer.money += trade.want.money;

  // Phase 34: notify each side that received cash. Properties/jail-free cards
  // don't trigger a cash toast — only money in does.
  // Phase 35: also toast the payer side of each cash leg.
  if (trade.give.money > 0) {
    notifyPaymentIn(io, target.socketId, trade.give.money, `trade with ${proposer.name}`);
    notifyPaymentOut(io, proposer.socketId, trade.give.money, `trade with ${target.name}`);
  }
  if (trade.want.money > 0) {
    notifyPaymentIn(io, proposer.socketId, trade.want.money, `trade with ${target.name}`);
    notifyPaymentOut(io, target.socketId, trade.want.money, `trade with ${proposer.name}`);
  }

  // Properties: proposer → target.
  for (const idx of trade.give.properties) {
    gs.propertyOwnership[idx] = target.socketId;
  }
  // Properties: target → proposer.
  for (const idx of trade.want.properties) {
    gs.propertyOwnership[idx] = proposer.socketId;
  }

  // Jail-free cards.
  proposer.jailFreeCards.chance -= trade.give.jailFree.chance;
  proposer.jailFreeCards.cc -= trade.give.jailFree.cc;
  target.jailFreeCards.chance += trade.give.jailFree.chance;
  target.jailFreeCards.cc += trade.give.jailFree.cc;

  target.jailFreeCards.chance -= trade.want.jailFree.chance;
  target.jailFreeCards.cc -= trade.want.jailFree.cc;
  proposer.jailFreeCards.chance += trade.want.jailFree.chance;
  proposer.jailFreeCards.cc += trade.want.jailFree.cc;

  events.push(`Trade accepted: ${proposer.name} ↔ ${target.name}`);
}

function describeBundle(b: TradeBundle): string {
  const parts: string[] = [];
  if (b.money > 0) parts.push(`$${b.money}`);
  if (b.properties.length > 0) {
    parts.push(b.properties.map((i) => TILES[i]?.name ?? `Tile ${i}`).join(", "));
  }
  if (b.jailFree.chance > 0) parts.push(`${b.jailFree.chance}× Chance jail-free`);
  if (b.jailFree.cc > 0) parts.push(`${b.jailFree.cc}× CC jail-free`);
  return parts.join(" + ") || "nothing";
}

/**
 * Resolve a dice roll for the current player. Mutates `gs` in place and
 * returns the LastMove animation hint for the client.
 */
function resolveRoll(gs: GameState): LastMove {
  // Fresh roll → cardResolutionInProgress is reset; next chance/CC tile draws.
  gs.cardResolutionInProgress = false;
  gs.cardRentOverride = null;

  const player = gs.players[gs.currentTurnIdx];
  // Phase 38: dice values come FROM the physics simulation. The face-up
  // on each die at rest IS the rolled number — no pre-pick + snap.
  const sim = simulateDiceRoll();
  const d1 = sim.d1;
  const d2 = sim.d2;
  const trajectory = sim.trajectory;
  const isDoubles = d1 === d2;
  const total = d1 + d2;
  const events: string[] = [];

  gs.lastRoll = [d1, d2];

  // ---- In jail ----
  if (player.inJail) {
    if (isDoubles) {
      // Free! Move per the rolled total. Don't grant a "doubles bonus turn"
      // — that's the standard Monopoly rule.
      player.inJail = false;
      player.jailTurns = 0;
      player.doublesInARow = 0;
      events.push(`${player.name} rolled doubles and escaped jail!`);
      const newPos = (player.position + total) % NUM_TILES;
      const path = forwardPath(player.position, newPos);
      const passedGo = newPos < player.position;
      if (passedGo) {
        player.money += PASS_GO_AWARD;
        events.push(`${player.name} passed GO, collected $${PASS_GO_AWARD}`);
      }
      player.position = newPos;
      events.push(`${player.name} landed on ${TILES[newPos].name}`);
      return makeMove(player, d1, d2, isDoubles, path, false, passedGo, events, trajectory);
    }

    // Failed to roll doubles.
    player.jailTurns += 1;
    if (player.jailTurns >= MAX_JAIL_TURNS) {
      // Auto-pay $50, exit jail, move per dice.
      // Audit fix: clamp so a player with < $50 can't go negative (the
      // never-negative-cash invariant). Full debt-deferral of the forced fine
      // (pend at awaiting-payment before moving) is left to the turn-flow
      // hardening pass — it would have to restructure the exit-then-move
      // sequence; clamping removes the state-corrupting bug with zero risk.
      const fine = Math.min(JAIL_FINE, Math.max(0, player.money));
      player.money -= fine;
      player.inJail = false;
      player.jailTurns = 0;
      events.push(`${player.name} paid $${fine} (3rd failed jail roll) and is out`);
      const newPos = (player.position + total) % NUM_TILES;
      const path = forwardPath(player.position, newPos);
      const passedGo = newPos < player.position;
      if (passedGo) {
        player.money += PASS_GO_AWARD;
        events.push(`${player.name} passed GO, collected $${PASS_GO_AWARD}`);
      }
      player.position = newPos;
      events.push(`${player.name} landed on ${TILES[newPos].name}`);
      return makeMove(player, d1, d2, isDoubles, path, false, passedGo, events, trajectory);
    }

    // Still in jail, no movement. Empty path.
    events.push(`${player.name} stays in jail (${player.jailTurns}/${MAX_JAIL_TURNS} attempts)`);
    return makeMove(player, d1, d2, isDoubles, [], false, false, events, trajectory);
  }

  // ---- Normal turn ----

  // Check for triple doubles → straight to jail.
  if (isDoubles && player.doublesInARow === 2) {
    // This would be the 3rd consecutive doubles. Animate to landed tile, then teleport to jail.
    const landed = (player.position + total) % NUM_TILES;
    const path = forwardPath(player.position, landed);
    path.push(JAIL_TILE);
    player.position = JAIL_TILE;
    player.inJail = true;
    player.doublesInARow = 0;
    events.push(`${player.name} rolled a 3rd consecutive doubles — straight to jail!`);
    return makeMove(player, d1, d2, isDoubles, path, true, false, events, trajectory);
  }

  // Normal advance.
  const newPos = (player.position + total) % NUM_TILES;
  const path = forwardPath(player.position, newPos);
  const passedGo = newPos < player.position;
  if (passedGo) {
    player.money += PASS_GO_AWARD;
    events.push(`${player.name} passed GO, collected $${PASS_GO_AWARD}`);
  }
  player.position = newPos;

  // Did we land on Go To Jail? Animate to it, then teleport to jail.
  if (newPos === GO_TO_JAIL_TILE) {
    path.push(JAIL_TILE);
    player.position = JAIL_TILE;
    player.inJail = true;
    player.doublesInARow = 0;
    events.push(`${player.name} landed on Go To Jail`);
    return makeMove(player, d1, d2, isDoubles, path, true, passedGo, events, trajectory);
  }

  events.push(`${player.name} landed on ${TILES[newPos].name}`);

  if (isDoubles) {
    player.doublesInARow += 1;
    events.push(`${player.name} rolled doubles — gets another turn`);
  } else {
    player.doublesInARow = 0;
  }

  return makeMove(player, d1, d2, isDoubles, path, false, passedGo, events, trajectory);
}

function makeMove(
  player: GamePlayer,
  d1: number,
  d2: number,
  isDoubles: boolean,
  path: number[],
  teleportLast: boolean,
  passedGo: boolean,
  events: string[],
  trajectory: DiceTrajectory | null,
): LastMove {
  moveSeqCounter += 1;
  return {
    seq: moveSeqCounter,
    playerSocketId: player.socketId,
    d1,
    d2,
    isDoubles,
    path,
    teleportLast,
    passedGo,
    events,
    trajectory,
  };
}

// ---- Card flow ------------------------------------------------------------

/**
 * Pop the top card from the given deck. Reshuffles from discard if empty
 * (the discard becomes the new deck order; classic rules use the same shuffle
 * as game-start but reshuffling is friendlier for v1).
 */
function drawCard(gs: GameState, deck: DeckId): { cardId: number } {
  const orderKey = deck === "chance" ? "chanceDeckOrder" : "ccDeckOrder";
  const discardKey = deck === "chance" ? "chanceDiscardOrder" : "ccDiscardOrder";
  if (gs[orderKey].length === 0) {
    gs[orderKey] = gs[discardKey];
    gs[discardKey] = [];
  }
  const cardId = gs[orderKey].shift()!;
  return { cardId };
}

function discardCard(gs: GameState, deck: DeckId, cardId: number) {
  if (deck === "chance") gs.chanceDiscardOrder.push(cardId);
  else gs.ccDiscardOrder.push(cardId);
}

/**
 * Begin a card draw: pops the top card, sets lastCardDrawn + turnPhase.
 * Doesn't apply the effect yet — the client acks with `game:card-acked`,
 * after which `applyCurrentCardEffect` runs.
 */
function beginCardDraw(gs: GameState, deck: DeckId) {
  const player = gs.players[gs.currentTurnIdx];
  const { cardId } = drawCard(gs, deck);
  const card = getDeck(deck)[cardId];
  cardSeqCounter += 1;
  gs.lastCardDrawn = {
    deck,
    cardId,
    text: card.text,
    seq: cardSeqCounter,
    playerName: player.name,
    playerSocketId: player.socketId,
  };
  gs.turnPhase = "showing-card";
  if (gs.lastMove) {
    const label = deck === "chance" ? "Chance" : "Community Chest";
    gs.lastMove.events.push(`${player.name} drew a ${label} card`);
  }
}

/**
 * Apply the current card effect (popped during beginCardDraw, currently
 * referenced by gs.lastCardDrawn). Sets turnPhase to whatever comes next.
 *
 * Returns true if the turn is fully resolved (caller should finalizeTurn);
 * false if waiting on something (animating-move for follow-up movement, or
 * awaiting-buy-decision after a card-driven landing on an unowned property).
 */
function applyCurrentCardEffect(gs: GameState, room?: Room, io?: SocketIOServer): boolean {
  const drawn = gs.lastCardDrawn;
  if (!drawn) return true; // safety
  const card = getDeck(drawn.deck)[drawn.cardId];
  const effect = card.effect;
  const player = gs.players[gs.currentTurnIdx];
  const events = gs.lastMove?.events ?? [];

  // Default: card returns to bottom of discard once applied. Held jail-free
  // cards are the exception.
  let keepCard = false;

  switch (effect.kind) {
    case "pay-bank": {
      if (tryDeductOrPend(gs, player, effect.amount, "bank", `card: pay $${effect.amount}`, room, io)) {
        events.push(`${player.name} paid $${effect.amount} to the bank`);
      } else {
        events.push(`${player.name} owes $${effect.amount} to the bank — needs to settle`);
        if (!keepCard) discardCard(gs, drawn.deck, drawn.cardId);
        return false;
      }
      break;
    }
    case "receive-bank": {
      player.money += effect.amount;
      if (room) trackMoneyDelta(room, player.socketId, effect.amount);
      events.push(`${player.name} received $${effect.amount} from the bank`);
      // Phase 34: card payout in.
      notifyPaymentIn(io, player.socketId, effect.amount, "card payout");
      break;
    }
    case "pay-each": {
      // Phase 8: pay each non-bankrupt non-disconnected opponent. If the
      // debtor can't cover the total, the bank "covers" the shortfall and
      // they owe the bank the deficit (settled via mortgaging or
      // bankruptcy). This keeps the recipients made whole.
      let total = 0;
      for (const other of gs.players) {
        if (other.socketId === player.socketId) continue;
        if (other.disconnected || other.bankrupt) continue;
        other.money += effect.amount;
        if (room) trackMoneyDelta(room, other.socketId, effect.amount);
        // Phase 34: each opponent receives money — toast each one.
        notifyPaymentIn(io, other.socketId, effect.amount, `card from ${player.name}`);
        total += effect.amount;
      }
      player.money -= total;
      if (room && total > 0) trackMoneyDelta(room, player.socketId, -total);
      // Phase 35: single "you paid" toast for the active player covering the
      // total outflow. Each opponent already gets their own payment:received.
      if (total > 0) notifyPaymentOut(io, player.socketId, total, "card to each player");
      events.push(`${player.name} paid $${effect.amount} to each player ($${total} total)`);
      if (player.money < 0) {
        const deficit = -player.money;
        player.money = 0;
        gs.pendingPayment = {
          amount: deficit,
          creditor: "bank",
          debtorId: player.socketId,
          reason: `Chairman of the Board shortfall ($${deficit})`,
        };
        gs.turnPhase = "awaiting-payment";
        events.push(`${player.name} owes $${deficit} to the bank — needs to settle`);
        if (!keepCard) discardCard(gs, drawn.deck, drawn.cardId);
        return false;
      }
      break;
    }
    case "receive-each": {
      let total = 0;
      for (const other of gs.players) {
        if (other.socketId === player.socketId) continue;
        if (other.disconnected || other.bankrupt) continue;
        // Audit fix: never drive an opponent negative (the codebase's
        // never-negative-cash invariant). pendingPayment can only freeze ONE
        // debtor, so an opponent who can't cover pays what they have and the
        // active player collects only the actually-available sum.
        const paid = Math.min(effect.amount, Math.max(0, other.money));
        other.money -= paid;
        if (room && paid > 0) trackMoneyDelta(room, other.socketId, -paid);
        // Phase 35: each opponent loses money to the active player — toast
        // them too so they feel it.
        if (paid > 0) notifyPaymentOut(io, other.socketId, paid, `card to ${player.name}`);
        total += paid;
      }
      player.money += total;
      if (room && total > 0) trackMoneyDelta(room, player.socketId, total);
      events.push(`${player.name} collected $${effect.amount} from each player ($${total} total)`);
      // Phase 34: card payout in (collected from all opponents).
      notifyPaymentIn(io, player.socketId, total, "card collection");
      break;
    }
    case "repairs": {
      // Phase 7: count houses/hotels on properties owned by current player.
      let houses = 0;
      let hotels = 0;
      for (const [tileIdxStr, ownerId] of Object.entries(gs.propertyOwnership)) {
        if (ownerId !== player.socketId) continue;
        const idx = Number(tileIdxStr);
        const b = gs.building[idx];
        if (!b) continue;
        if (b.houses >= 1 && b.houses <= 4) houses += b.houses;
        else if (b.houses === 5) hotels += 1;
      }
      const owed = houses * effect.perHouse + hotels * effect.perHotel;
      if (owed > 0) {
        if (tryDeductOrPend(gs, player, owed, "bank", `card: repairs ($${owed})`, room, io)) {
          events.push(`${player.name} paid $${owed} for repairs (${houses} houses, ${hotels} hotels)`);
        } else {
          events.push(`${player.name} owes $${owed} repairs — needs to settle`);
          if (!keepCard) discardCard(gs, drawn.deck, drawn.cardId);
          return false;
        }
      } else {
        events.push(`${player.name} owed $0 for repairs (no houses or hotels)`);
      }
      break;
    }
    case "get-out-of-jail-free": {
      if (drawn.deck === "chance") player.jailFreeCards.chance += 1;
      else player.jailFreeCards.cc += 1;
      events.push(`${player.name} kept a Get Out of Jail Free card`);
      keepCard = true;
      break;
    }
    case "go-to-jail": {
      // Jump straight to jail tile. No pass-go.
      player.position = JAIL_TILE;
      player.inJail = true;
      player.jailTurns = 0;
      player.doublesInARow = 0;
      events.push(`${player.name} was sent to Jail`);
      // Synthesize a teleport "lastMove" so the client moves the token visibly.
      const move = synthCardMove(player, [JAIL_TILE], true, false, []);
      gs.lastMove = move;
      // Discard the card now (we won't re-enter applyCurrentCardEffect).
      discardCard(gs, drawn.deck, drawn.cardId);
      gs.cardResolutionInProgress = true;
      gs.turnPhase = "animating-move";
      // Turn is "in flight": end-turn handler will finalize after animation.
      // The recursion guard means resolveLanding will see jail and just close.
      return false;
    }
    case "move-to-tile": {
      const oldPos = player.position;
      const target = effect.tileIdx;
      const passedGo = effect.allowPassGo && willPassGo(oldPos, target);
      if (passedGo) {
        player.money += PASS_GO_AWARD;
        events.push(`${player.name} passed GO, collected $${PASS_GO_AWARD}`);
        // Phase 34: GO bonus during a card-driven advance.
        notifyPaymentIn(io, player.socketId, PASS_GO_AWARD, "passing GO");
      }
      player.position = target;
      const path = forwardPath(oldPos, target);
      // If the path is empty (target == oldPos), still queue a "no-op" so the
      // client transitions through animating-move cleanly.
      const useTeleport = path.length === 0;
      const move = synthCardMove(player, useTeleport ? [target] : path, useTeleport, passedGo, []);
      events.push(`${player.name} advanced to ${TILES[target].name}`);
      gs.lastMove = move;
      discardCard(gs, drawn.deck, drawn.cardId);
      gs.cardResolutionInProgress = true;
      gs.turnPhase = "animating-move";
      return false;
    }
    case "move-relative": {
      const oldPos = player.position;
      const target = ((oldPos + effect.delta) % NUM_TILES + NUM_TILES) % NUM_TILES;
      player.position = target;
      // Backward move: don't grant pass-GO.
      const move = synthCardMove(player, [target], true, false, []);
      events.push(`${player.name} moved ${effect.delta > 0 ? "forward" : "back"} ${Math.abs(effect.delta)} → ${TILES[target].name}`);
      gs.lastMove = move;
      discardCard(gs, drawn.deck, drawn.cardId);
      gs.cardResolutionInProgress = true;
      gs.turnPhase = "animating-move";
      return false;
    }
    case "move-to-nearest": {
      const oldPos = player.position;
      const target = findNearestTile(oldPos, effect.kinds);
      const passedGo = willPassGo(oldPos, target);
      if (passedGo) {
        player.money += PASS_GO_AWARD;
        events.push(`${player.name} passed GO, collected $${PASS_GO_AWARD}`);
        // Phase 34: GO bonus during a card-driven advance.
        notifyPaymentIn(io, player.socketId, PASS_GO_AWARD, "passing GO");
      }
      player.position = target;
      const path = forwardPath(oldPos, target);
      const useTeleport = path.length === 0;
      const move = synthCardMove(player, useTeleport ? [target] : path, useTeleport, passedGo, []);
      events.push(`${player.name} advanced to nearest ${effect.kinds.join("/")} → ${TILES[target].name}`);
      // Set rent override if multiplier is provided.
      if (effect.rentMultiplier && effect.kinds.length > 0) {
        gs.cardRentOverride = {
          kind: effect.kinds[0],
          multiplier: effect.rentMultiplier,
        };
      }
      gs.lastMove = move;
      discardCard(gs, drawn.deck, drawn.cardId);
      gs.cardResolutionInProgress = true;
      gs.turnPhase = "animating-move";
      return false;
    }
  }

  // Non-move effects: discard (or keep) and finish.
  if (!keepCard) discardCard(gs, drawn.deck, drawn.cardId);
  return true;
}

function synthCardMove(
  player: GamePlayer,
  path: number[],
  teleportLast: boolean,
  passedGo: boolean,
  events: string[],
): LastMove {
  moveSeqCounter += 1;
  return {
    seq: moveSeqCounter,
    playerSocketId: player.socketId,
    d1: 0,
    d2: 0,
    isDoubles: false,
    path,
    teleportLast,
    passedGo,
    events,
    // Phase 38: card-driven moves don't render dice.
    trajectory: null,
  };
}

/**
 * True if a forward advance from oldPos to newPos crosses GO. (Doesn't apply
 * to oldPos===newPos; that's a no-op.)
 */
function willPassGo(oldPos: number, newPos: number): boolean {
  if (oldPos === newPos) return false;
  return newPos < oldPos;
}

// ---- Landing -------------------------------------------------------------

/**
 * After a move animation completes, decide what happens on the landed tile.
 * Mutates `gs` (sets turnPhase, pendingPurchase, transfers money) and
 * appends to the LastMove's events array so clients see new log lines.
 *
 * Returns true if the turn is fully resolved (caller should advance turn);
 * returns false if we're now waiting on:
 *   - turnPhase==='awaiting-buy-decision' (game:buy / game:skip-buy), or
 *   - turnPhase==='showing-card' (game:card-acked).
 */
function resolveLanding(gs: GameState, room?: Room, io?: SocketIOServer): boolean {
  const player = gs.players[gs.currentTurnIdx];
  const tileIdx = player.position;
  const tile = TILES[tileIdx];
  const move = gs.lastMove;
  const events = move?.events ?? [];

  // If the player ended up in jail (Go-to-Jail tile, 3-doubles, go-to-jail
  // card), the landing is fully handled by the move logic. Just close the turn.
  if (player.inJail) {
    return true;
  }

  // Phase 28: defensive Go-to-Jail handler. applyDiceMove jails the player
  // BEFORE resolveLanding runs in the dice path, so this branch normally never
  // fires there. But anything that puts a player on tile 30 without going
  // through applyDiceMove (debug:force-land, future card effects) would
  // otherwise no-op. Send them to jail.
  if (tileIdx === GO_TO_JAIL_TILE) {
    player.position = JAIL_TILE;
    player.inJail = true;
    player.jailTurns = 0;
    player.doublesInARow = 0;
    events.push(`${player.name} was sent to Jail`);
    return true;
  }

  // Buyable tiles
  if (isBuyable(tile)) {
    const owner = gs.propertyOwnership[tileIdx];
    if (!owner) {
      const price = tile.price ?? 0;
      gs.pendingPurchase = { tileIdx, price };
      gs.turnPhase = "awaiting-buy-decision";
      events.push(`${player.name} can buy ${tile.name} for $${price}`);
      return false;
    }
    if (owner === player.socketId) {
      events.push(`${player.name} owns ${tile.name}`);
      return true;
    }
    // Owned by another — collect rent.
    const ownerP = gs.players.find((p) => p.socketId === owner);
    const lastSum = (gs.lastRoll?.[0] ?? 0) + (gs.lastRoll?.[1] ?? 0);
    let rent: number;
    const ovr = gs.cardRentOverride;
    // Mortgaged tile pays no rent (computeRent returns 0).
    if (ovr && ovr.kind === "railroad" && tile.kind === "railroad") {
      const normal = computeRent(tileIdx, owner, gs.propertyOwnership, lastSum, gs.building);
      rent = normal * ovr.multiplier;
    } else if (ovr && ovr.kind === "utility" && tile.kind === "utility") {
      // Utility card: pay multiplier × dice sum, regardless of count. But
      // mortgaged utility still pays 0.
      const mb = gs.building[tileIdx];
      rent = mb?.mortgaged ? 0 : ovr.multiplier * lastSum;
    } else {
      rent = computeRent(tileIdx, owner, gs.propertyOwnership, lastSum, gs.building);
    }
    if (ownerP && rent > 0) {
      const tag = ovr ? " (card)" : "";
      const reason = `rent on ${tile.name}${tag}`;
      // Phase 57 (Rent Gulag) GATE — in FRONT of the unchanged charge. If
      // eligible, the lander fights the owner instead of paying immediately;
      // the turn is PARKED at "dueling" (return false, exactly like awaiting-
      // buy-decision) and resolveDuel later either waives the rent (lander won)
      // or replays the SAME tryDeductOrPend below (owner won). `rent` here is
      // the frozen, override-aware value — NEVER recomputed in the duel path.
      if (shouldDuel(gs, room, player, ownerP, tileIdx, io)) {
        beginDuel(io!, room!, gs, {
          tileIdx,
          landerSocketId: player.socketId,
          ownerSocketId: ownerP.socketId,
          rent,
          reason,
        });
        gs.turnPhase = "dueling";
        events.push(`${player.name} entered the Gulag against ${ownerP.name} over ${tile.name}!`);
        return false; // turn parked — resolveDuel resumes it when the duel ends
      }
      // ---- unchanged existing rent path ----
      if (tryDeductOrPend(gs, player, rent, ownerP.socketId, reason, room, io)) {
        events.push(`${player.name} paid $${rent} rent to ${ownerP.name}${tag}`);
        return true;
      }
      events.push(`${player.name} owes $${rent} rent to ${ownerP.name}${tag} — needs to settle`);
      return false;
    }
    return true;
  }

  // Tax tiles — Phase 41: route into Free Parking pot instead of the bank.
  if (tile.kind === "tax") {
    if (tileIdx === 4) {
      if (tryDeductOrPend(gs, player, INCOME_TAX, "free-parking", "Income Tax", room, io)) {
        events.push(`${player.name} paid $${INCOME_TAX} Income Tax → Free Parking pot`);
        return true;
      }
      events.push(`${player.name} owes $${INCOME_TAX} Income Tax — needs to settle`);
      return false;
    } else if (tileIdx === 38) {
      if (tryDeductOrPend(gs, player, LUXURY_TAX, "free-parking", "Luxury Tax", room, io)) {
        events.push(`${player.name} paid $${LUXURY_TAX} Luxury Tax → Free Parking pot`);
        return true;
      }
      events.push(`${player.name} owes $${LUXURY_TAX} Luxury Tax — needs to settle`);
      return false;
    }
    return true;
  }

  // Free Parking — Phase 41: collect the room's pot if any has accumulated.
  if (tile.kind === "free-parking") {
    if (room && room.freeParkingPot > 0) {
      const jackpot = room.freeParkingPot;
      room.freeParkingPot = 0;
      player.money += jackpot;
      trackMoneyDelta(room, player.socketId, jackpot);
      notifyPaymentIn(io, player.socketId, jackpot, "Free Parking jackpot");
      events.push(`${player.name} collected $${jackpot} from the Free Parking pot!`);
    }
    return true;
  }

  // Chance / Community Chest.
  if (tile.kind === "chance" || tile.kind === "community-chest") {
    // Recursion guard: card-driven moves don't trigger another draw.
    if (gs.cardResolutionInProgress) {
      events.push(`${player.name} landed on a card tile (no further draw)`);
      return true;
    }
    const deck: DeckId = tile.kind === "chance" ? "chance" : "cc";
    beginCardDraw(gs, deck);
    return false; // turnPhase is now 'showing-card'; wait for ack.
  }

  // GO, Jail/Just Visiting, Free Parking, Go-to-Jail (already handled): no-op.
  return true;
}

function removePlayerFromRoom(io: SocketIOServer, socketId: string) {
  const code = playerSockets.get(socketId);
  if (!code) return;
  playerSockets.delete(socketId);

  const room = rooms.get(code);
  if (!room) return;

  if (room.phase === "in-game" && room.gameState) {
    // Phase 40: mid-game disconnect = mark slot offline + start grace timer.
    // The aggressive cleanup that used to live here (auto-bankrupt, advance
    // turn, drop room) is deferred to forfeitDisconnected when the grace
    // timer expires. If the player rejoins within the window via
    // lobby:rejoin, the timer is cancelled and state is intact.
    const lobbyP = room.players.find((p) => p.socketId === socketId);
    if (!lobbyP || !lobbyP.playerId) {
      // No playerId on the slot (legacy path before Phase 40, or ghost
      // entry) — fall back to the old immediate-forfeit behaviour so we
      // don't strand the room. This branch should not fire on real Phase 40
      // clients because lobby:create/join always assigns a playerId.
      if (lobbyP) lobbyP.disconnected = true;
      return;
    }
    console.log(`[room] in-game disconnect code=${code} playerId=${lobbyP.playerId} (grace ${REJOIN_GRACE_MS}ms)`);
    markDisconnected(io, room, lobbyP.playerId);
    return;
  }

  // Lobby-phase disconnect: original behavior — drop the slot immediately so
  // someone else can claim the colour/piece.
  const idx = room.players.findIndex((p) => p.socketId === socketId);
  if (idx === -1) return;

  const wasHost = room.players[idx].isHost;
  const goneId = room.players[idx].playerId;
  room.players.splice(idx, 1);
  if (goneId) playerIdToRoom.delete(goneId);

  if (room.players.length === 0) {
    // Phase 58: single teardown chokepoint (duel interval + AFK timer + delete).
    teardownRoom(code);
    console.log(`[room] deleted code=${code} (empty)`);
    return;
  }

  if (wasHost) {
    room.players[0].isHost = true;
    console.log(`[room] host promoted code=${code} -> ${room.players[0].name}`);
  }

  broadcastRoomState(io, code);
}

// Advance to next player & reset their per-turn flags. Mirrors the previous
// inline logic in handleEndTurn but is now a helper since buy/skip-buy also
// finalize turns. Phase 8: also clears pendingPayment, refuses to advance if
// the game has finished, and skips bankrupt players in rotation.
function finalizeTurn(gs: GameState) {
  if (gs.phase === "finished") return;
  const player = gs.players[gs.currentTurnIdx];
  // Bankrupt players never get another turn.
  // Audit fix: gate the doubles bonus turn on player.doublesInARow ALONE (the
  // authoritative per-turn counter), NOT gs.lastMove.isDoubles — a Chance/CC
  // card that MOVES the player overwrites lastMove with a synthCardMove whose
  // isDoubles is hardcoded false, which used to wrongly deny the earned extra
  // turn. lastMove.isDoubles is now display-only.
  const stillHasTurn =
    !player.bankrupt &&
    !player.inJail &&
    player.doublesInARow >= 1 &&
    player.doublesInARow < 3;

  gs.pendingPurchase = null;
  gs.pendingPayment = null;
  gs.lastMove = null;
  // Audit fix: clear lastRoll so the NEXT player's rent/utility previews
  // (MyPropertiesPanel, trade modals — lastDiceSum) don't inherit this
  // player's dice. Re-set on their roll.
  gs.lastRoll = null;
  gs.lastCardDrawn = null;
  gs.cardResolutionInProgress = false;
  gs.cardRentOverride = null;

  if (stillHasTurn) {
    gs.turnPhase = "awaiting-roll";
  } else {
    const nextIdx = nextActivePlayerIdx(gs, gs.currentTurnIdx);
    gs.currentTurnIdx = nextIdx;
    gs.turnPhase = "awaiting-roll";
    // Reset the new active player's doubles counter so they start fresh.
    gs.players[nextIdx].doublesInARow = 0;
  }
}

// ---- Phase 57 (Rent Gulag): the rent incision ----------------------------
//
// The duel is a GATE in front of the UNCHANGED rent charge, not a replacement.
// `shouldDuel` decides eligibility; `beginDuel` spins up the runtime + parks the
// turn at "dueling"; `resolveDuel` (the runtime's onResolve) either WAIVES rent
// (lander won) or replays the SAME tryDeductOrPend (owner won) so card-rent /
// mortgage-zeroing / the awaiting-payment fallback / the bankruptcy cascade all
// behave byte-for-byte as they do without a duel.

/**
 * Eligibility for the Rent Gulag. Returns true ONLY when a real, present,
 * solvent, distinct owner is collecting >0 rent and the concurrency cap has
 * headroom. Every false branch falls through to the UNCHANGED rent charge —
 * money is always safe. Because the only caller sits inside resolveLanding's
 * `if (ownerP && rent > 0)` block, the `rent === 0` / unowned / owner-is-bank /
 * owner-is-lander cases already can't reach here; the re-guards below are
 * defensive (and keep `shouldDuel` correct if ever called elsewhere).
 */
function shouldDuel(
  gs: GameState,
  room: Room | undefined,
  lander: GamePlayer,
  ownerP: GamePlayer | undefined,
  tileIdx: number,
  io?: SocketIOServer,
): boolean {
  // Room-less / io-less calls (rent.test's pure computeRent path, afk.test's
  // unowned-railroad path) keep the legacy rent behavior — no duel.
  if (!room || !io) return false;
  if (!ownerP) return false;
  if (ownerP.socketId === lander.socketId) return false; // owner is the lander
  if (ownerP.bankrupt) return false; // owner being liquidated → charge rent
  if (ownerP.disconnected) return false; // owner absent → charge rent (spec skip)
  if (gs.building[tileIdx]?.mortgaged) return false; // computeRent already 0; explicit-safe
  if (activeDuels.size >= DUEL_MAX_CONCURRENT) return false; // admission guard → rent
  return true;
}

/**
 * Spin up the authoritative DuelRuntime for `room`, set the coarse serializable
 * `gs.activeDuel` summary, park the turn at "dueling", and wire the runtime's
 * onResolve to `resolveDuel`. The runtime owns the 30 Hz tick loop + the
 * duel:start/state/event broadcasts; this just builds it and records the coarse
 * truth that rides lobby:state and survives rejoin.
 *
 * `rent` and `reason` are FROZEN here (override-aware, computed by resolveLanding
 * BEFORE this call) and charged VERBATIM on an owner-win — never recomputed.
 *
 * `landerGetsBonusTurn` is SNAPSHOTTED from lander.doublesInARow at entry (the
 * stress-test blocker): lastMove stays live + stale for the whole 60-90s duel,
 * so resolveDuel MUST honor this snapshot, never live lastMove/doublesInARow.
 */
function beginDuel(
  io: SocketIOServer,
  room: Room,
  gs: GameState,
  args: {
    tileIdx: number;
    landerSocketId: string;
    ownerSocketId: string;
    rent: number;
    reason: string;
  },
): void {
  const { tileIdx, landerSocketId, ownerSocketId, rent, reason } = args;
  const lander = gs.players.find((p) => p.socketId === landerSocketId);
  const ownerP = gs.players.find((p) => p.socketId === ownerSocketId);
  const tile = TILES[tileIdx];

  const landerC: Combatant = {
    role: "lander",
    socketId: landerSocketId,
    playerId: lander?.playerId ?? landerSocketId,
  };
  const ownerC: Combatant = {
    role: "owner",
    socketId: ownerSocketId,
    playerId: ownerP?.playerId ?? ownerSocketId,
  };

  const ownerMaxHp = ownerSpawnHp(gs.building, tileIdx);

  const runtime = new DuelRuntime({
    io,
    roomCode: room.code,
    lander: landerC,
    owner: ownerC,
    landerMaxHp: DUEL_LANDER_HP,
    ownerMaxHp,
    // Deterministic per-room seed (never a clock) — a duel is reproducible.
    seed: hashRoomSeed(room.code),
    onResolve: (outcome: DuelOutcome) => {
      resolveDuel(io, room, outcome.winner === "lander" ? "lander-won" : "owner-won", outcome.reason);
    },
  });
  activeDuels.set(room.code, runtime);

  // Snapshot the bonus-turn entitlement NOW (see doc-comment / stress-test).
  const landerGetsBonusTurn =
    !!lander && lander.doublesInARow >= 1 && lander.doublesInARow < 3;

  duelSeqCounter += 1;
  gs.activeDuel = {
    seq: duelSeqCounter,
    tileIdx,
    propertyName: tile?.name ?? `tile ${tileIdx}`,
    arenaId: runtime.arenaId,
    landerSocketId,
    ownerSocketId,
    landerPlayerId: landerC.playerId,
    ownerPlayerId: ownerC.playerId,
    rent,
    reason,
    landerGetsBonusTurn,
    landerMaxHp: runtime.landerMaxHp,
    ownerMaxHp: runtime.ownerMaxHp,
    landerHp: runtime.landerMaxHp,
    ownerHp: runtime.ownerMaxHp,
    hpTick: 0,
    phase: "countdown",
    startedAt: runtime.startedAt,
    roundDeadlineAt: runtime.roundDeadlineAt,
    outcome: null,
  };

  // Tell the whole room a duel started so every client spawns the arena.
  // Phase 58: include each combatant's STABLE playerId so the client derives its
  // role by playerId (which survives a reconnect) — NOT the live socket.id, which
  // changes on reconnect and would silently strip a rejoining combatant back to
  // a spectator (the Appendix A role-by-playerId blocker).
  io.to(room.code).emit("duel:start", {
    seq: gs.activeDuel.seq,
    roomCode: room.code,
    tileIdx,
    propertyName: gs.activeDuel.propertyName,
    arenaId: runtime.arenaId,
    rent,
    lander: {
      socketId: landerSocketId,
      playerId: landerC.playerId,
      name: lander?.name ?? "?",
      maxHp: runtime.landerMaxHp,
    },
    owner: {
      socketId: ownerSocketId,
      playerId: ownerC.playerId,
      name: ownerP?.name ?? "?",
      maxHp: runtime.ownerMaxHp,
      houses: gs.building[tileIdx]?.houses ?? 0,
    },
  });
}

/**
 * Re-enter the turn engine when a duel resolves (the runtime's onResolve). The
 * runtime has ALREADY emitted duel:event{kind:'end'} and torn itself down.
 *
 *   lander-won → rent WAIVED (no charge at all).
 *   owner-won  → replay the SAME tryDeductOrPend(lander, frozenRent, owner,
 *                frozenReason) — identical to the no-duel rent charge, so an
 *                unaffordable owner-win cascades into awaiting-payment /
 *                bankruptcy exactly as it does today.
 *
 * Then clear gs.activeDuel, restore the turn phase, and resume via finalizeTurn
 * — HONORING the landerGetsBonusTurn SNAPSHOT (never live lastMove) so a doubles
 * lander keeps the extra turn. If the owner-win pended at awaiting-payment, we
 * leave the turn PARKED (do NOT finalize — that would clear the fresh debt).
 *
 * Idempotent: guarded on gs.activeDuel + turnPhase==='dueling' against a
 * double-resolve (e.g. a forfeit backstop racing the runtime's own resolution).
 */
function resolveDuel(
  io: SocketIOServer,
  room: Room,
  outcome: "lander-won" | "owner-won",
  reason?: string,
): void {
  const gs = room.gameState;
  if (!gs || !gs.activeDuel || gs.turnPhase !== "dueling") return; // idempotent guard
  const duel = gs.activeDuel;
  const lander = gs.players.find((p) => p.socketId === duel.landerSocketId);
  const ownerP = gs.players.find((p) => p.socketId === duel.ownerSocketId);
  const events = gs.lastMove?.events ?? [];
  let turnDone = true;

  if (outcome === "lander-won") {
    events.push(`${lander?.name ?? "Lander"} survived the Gulag — rent on ${duel.propertyName} WAIVED`);
  } else {
    // Owner won → the SAME charge the no-duel path would have run.
    if (lander && ownerP) {
      if (tryDeductOrPend(gs, lander, duel.rent, ownerP.socketId, duel.reason, room, io)) {
        events.push(`${lander.name} lost the Gulag — paid $${duel.rent} to ${ownerP.name}`);
      } else {
        events.push(`${lander.name} lost the Gulag — owes $${duel.rent}, must settle`);
        turnDone = false; // tryDeductOrPend parked at awaiting-payment; DO NOT finalize
      }
    } else {
      // A combatant vanished (shouldn't reach here in practice — disconnect is
      // owned by Phase 58). Nothing to charge; just resume the turn.
    }
  }

  duel.outcome = outcome;
  gs.activeDuel = null;
  if (gs.lastMove) gs.lastMove.events = events;

  if (turnDone) {
    // Restore from "dueling" so finalizeTurn operates on a sane phase, then let
    // it decide the bonus turn off the LIVE lander.doublesInARow. Review fix:
    // we do NOT realign the counter to the landerGetsBonusTurn snapshot — the
    // whole room (every game:* handler + the AFK actor) is frozen during the
    // duel, so doublesInARow is never mutated and still holds its post-roll
    // value; finalizeTurn (gated on doublesInARow since Phase 56) reads it
    // correctly. Forcing it to 1/0 was redundant AND collapsed a count of 2,
    // breaking the triple-doubles-to-jail rule on the bonus roll.
    gs.turnPhase = "awaiting-roll"; // safety; finalizeTurn resets it anyway
    finalizeTurn(gs);
  }
  // Else: the owner-win pended at awaiting-payment — turnPhase is already
  // "awaiting-payment", pendingPayment is set; the existing settle/bankrupt
  // handlers take over (zero duel-specific debt code).

  io.to(room.code).emit("duel:end", {
    winner: outcome === "lander-won" ? "lander" : "owner",
    reason: reason ?? null,
    rentCharged: outcome === "owner-won" ? duel.rent : 0,
  });
  broadcastRoomState(io, room.code); // re-arms the board AFK timer for the new phase
}

// ---- HTTP + Socket.IO ----

const app = express();

app.get("/healthz", (_req, res) => {
  res.status(200).json({ ok: true, rooms: rooms.size });
});

const httpServer = createServer(app);

const io = new SocketIOServer(httpServer, {
  cors: { origin: false },
});

io.on("connection", (socket: Socket) => {
  console.log(`[socket] connected id=${socket.id}`);

  // -------- lobby:create --------
  socket.on("lobby:create", (payload, ack) => {
    if (typeof ack !== "function") return;
    const name = sanitizeName(payload?.name);
    // Phase 32: landing now sends a Piece. Colour is derived from
    // PIECE_COLOR[piece]; the legacy `color`-only payload still works for
    // backward compatibility.
    const reqPiece = payload?.piece;
    const reqColor = validColor(payload?.color);
    let piece: PieceId;
    let color: string;
    if (isPieceId(reqPiece)) {
      piece = reqPiece;
      color = PIECE_COLOR[piece];
    } else if (reqColor) {
      color = reqColor;
      piece = pickPieceForColor(color, []);
    } else {
      return ack({ ok: false, error: "Invalid token" });
    }
    if (!name) return ack({ ok: false, error: "Invalid name" });

    if (playerSockets.has(socket.id)) {
      removePlayerFromRoom(io, socket.id);
      const prev = playerSockets.get(socket.id);
      if (prev) socket.leave(prev);
    }

    // Phase 40: prefer client-supplied playerId iff it looks well-shaped;
    // otherwise mint a fresh one. The client persists this id in
    // localStorage and replays it on hard refresh / reconnect.
    const playerId = isValidPlayerIdShape(payload?.playerId)
      ? payload.playerId
      : genPlayerId();
    const code = genCode();
    const room: Room = {
      code,
      players: [{ socketId: socket.id, name, color, piece, isHost: true, playerId }],
      phase: "lobby",
      createdAt: Date.now(),
      gameState: null,
      // Phase 15: side-channel state.
      playerStats: { [socket.id]: emptyStats() },
      chatMessages: [],
      achievementsByPlayer: {},
      // Phase 41: house-rule pot starts empty.
      freeParkingPot: 0,
    };
    rooms.set(code, room);
    playerSockets.set(socket.id, code);
    playerIdToRoom.set(playerId, code);
    socket.join(code);
    console.log(`[room] created code=${code} host=${name} playerId=${playerId}`);
    ack({ ok: true, code, room, playerId });
    broadcastRoomState(io, code);
  });

  // -------- lobby:join --------
  socket.on("lobby:join", (payload, ack) => {
    if (typeof ack !== "function") return;
    const codeRaw = typeof payload?.code === "string" ? payload.code.toUpperCase().trim() : "";
    const name = sanitizeName(payload?.name);
    // Phase 32: joiner now sends a preferred Piece. We try that piece first;
    // if it's taken in the room we silently fall back to the next available
    // piece (and its canonical colour) instead of erroring out — the player
    // can re-pick from the lobby. This unblocks the "Color taken" paper cut.
    const reqPiece = payload?.piece;
    const reqColor = validColor(payload?.color);
    let preferredColor: string;
    if (isPieceId(reqPiece)) {
      preferredColor = PIECE_COLOR[reqPiece];
    } else if (reqColor) {
      preferredColor = reqColor;
    } else {
      return ack({ ok: false, error: "Invalid token" });
    }
    if (!name) return ack({ ok: false, error: "Invalid name" });
    if (!codeRaw) return ack({ ok: false, error: "Invalid code" });

    const room = rooms.get(codeRaw);
    if (!room) return ack({ ok: false, error: "Room not found" });
    if (room.phase !== "lobby") return ack({ ok: false, error: "Game already started" });
    if (room.players.length >= 8) return ack({ ok: false, error: "Room full" });

    if (playerSockets.has(socket.id)) {
      removePlayerFromRoom(io, socket.id);
      const prev = playerSockets.get(socket.id);
      if (prev) socket.leave(prev);
    }

    // Phase 32: assign the piece canonically tied to the joiner's colour
    // (auto-falls back to the next available piece if the canonical one is
    // already claimed). Colour is then derived from the assigned piece so
    // the two stay in lockstep.
    const piece: PieceId = pickPieceForColor(
      preferredColor,
      room.players.map((p) => p.piece),
    );
    const color = PIECE_COLOR[piece];
    // Phase 40: same playerId-handshake as lobby:create. Defensive: if the
    // client-supplied id collides with an existing slot (two tabs of the
    // same browser sharing localStorage, malicious replay, etc.) drop it
    // and mint a fresh one — never let two slots share a playerId.
    let playerId = isValidPlayerIdShape(payload?.playerId) ? payload.playerId : null;
    if (playerId && room.players.some((p) => p.playerId === playerId)) playerId = null;
    if (!playerId) playerId = genPlayerId();
    room.players.push({ socketId: socket.id, name, color, piece, isHost: false, playerId });
    // Phase 15: ensure stats slot exists for newcomer.
    if (!room.playerStats[socket.id]) room.playerStats[socket.id] = emptyStats();
    playerSockets.set(socket.id, codeRaw);
    playerIdToRoom.set(playerId, codeRaw);
    socket.join(codeRaw);
    console.log(`[room] joined code=${codeRaw} name=${name} playerId=${playerId}`);
    ack({ ok: true, room, playerId });
    broadcastRoomState(io, codeRaw);
    // Phase 15: replay chat history just to the joiner.
    socket.emit("chat:history", { messages: room.chatMessages });
  });

  // -------- lobby:rejoin (Phase 40) --------
  // Client supplies { code, playerId } from localStorage after a hard refresh
  // or a transient disconnect. We locate the slot by playerId, rebind it to
  // this fresh socket.id, cancel the grace timer, and ack with the full Room
  // snapshot so the client can rebuild its UI without bouncing back to the
  // landing screen.
  socket.on("lobby:rejoin", (payload, ack) => {
    if (typeof ack !== "function") return;
    const codeRaw = typeof payload?.code === "string" ? payload.code.toUpperCase().trim() : "";
    const pid = isValidPlayerIdShape(payload?.playerId) ? payload.playerId : null;
    if (!codeRaw) return ack({ ok: false, error: "Invalid code" });
    if (!pid) return ack({ ok: false, error: "Invalid playerId" });

    const room = rooms.get(codeRaw);
    if (!room) return ack({ ok: false, error: "Room not found" });
    const slot = room.players.find((p) => p.playerId === pid);
    if (!slot) return ack({ ok: false, error: "Slot not found" });

    // If THIS socket was already in some other room, clear it first (a refresh
    // tab can win the rejoin race before the old socket's `disconnect` fires).
    if (playerSockets.has(socket.id) && playerSockets.get(socket.id) !== codeRaw) {
      removePlayerFromRoom(io, socket.id);
      const prev = playerSockets.get(socket.id);
      if (prev) socket.leave(prev);
    }

    // Cancel any pending forfeit timer.
    const t = disconnectTimers.get(pid);
    if (t) {
      clearTimeout(t);
      disconnectTimers.delete(pid);
    }

    const oldSocketId = slot.socketId;
    remapSocketId(room, oldSocketId, socket.id);
    slot.disconnected = false;
    delete slot.disconnectedAt;
    if (room.gameState) {
      const gp = room.gameState.players.find((p) => p.playerId === pid);
      if (gp) gp.disconnected = false;
    }

    playerIdToRoom.set(pid, codeRaw);
    socket.join(codeRaw);
    console.log(`[room] rejoin code=${codeRaw} playerId=${pid} oldSocket=${oldSocketId} newSocket=${socket.id}`);
    ack({ ok: true, room, playerId: pid, selfId: socket.id, phase: room.phase });
    broadcastRoomState(io, codeRaw);
    // Replay chat history to the rejoining socket only.
    socket.emit("chat:history", { messages: room.chatMessages });

    // Phase 58 review fix: if a duel is live, re-send duel:start to THIS socket
    // so the reconnecting client RE-ENTERS the arena. The client duel UI only
    // mounts on a duel:start; a plain lobby:state won't bring it back, so a
    // reconnecting combatant would otherwise sit on the board (not sending
    // inputs → silence-forfeit). remapSocketId already repointed the runtime +
    // gs.activeDuel to the new socket.id, and role derives from the stable
    // playerId, so this resumes the SAME fighter at preserved HP. (Round/
    // countdown timers re-seed off the next duel:state; the one-shot 'start'
    // duel:event clocks aren't replayed — a minor cosmetic gap on resume.)
    const ad = room.gameState?.activeDuel;
    if (ad) {
      const nm = (sid: string) =>
        room.gameState?.players.find((p) => p.socketId === sid)?.name ?? "?";
      socket.emit("duel:start", {
        seq: ad.seq,
        roomCode: codeRaw,
        tileIdx: ad.tileIdx,
        propertyName: ad.propertyName,
        arenaId: ad.arenaId,
        rent: ad.rent,
        lander: { socketId: ad.landerSocketId, playerId: ad.landerPlayerId, name: nm(ad.landerSocketId), maxHp: ad.landerMaxHp },
        owner: { socketId: ad.ownerSocketId, playerId: ad.ownerPlayerId, name: nm(ad.ownerSocketId), maxHp: ad.ownerMaxHp, houses: room.gameState?.building[ad.tileIdx]?.houses ?? 0 },
      });
    }
  });

  // -------- lobby:leave --------
  socket.on("lobby:leave", (_payload, ack) => {
    const code = playerSockets.get(socket.id);
    removePlayerFromRoom(io, socket.id);
    if (code) socket.leave(code);
    if (typeof ack === "function") ack({ ok: true });
  });

  // -------- lobby:change-color --------
  socket.on("lobby:change-color", (payload, ack) => {
    if (typeof ack !== "function") return;
    const color = validColor(payload?.color);
    if (!color) return ack({ ok: false, error: "Invalid color" });

    const code = playerSockets.get(socket.id);
    if (!code) return ack({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room) return ack({ ok: false, error: "Room not found" });
    if (room.phase !== "lobby") return ack({ ok: false, error: "Game already started" });

    const me = room.players.find((p) => p.socketId === socket.id);
    if (!me) return ack({ ok: false, error: "Not in room" });

    if (me.color === color) return ack({ ok: true });
    if (room.players.some((p) => p.color === color)) {
      return ack({ ok: false, error: "Color taken" });
    }
    me.color = color;
    // Phase 32: keep piece in lockstep with colour. The lobby picker is the
    // primary path; this handler is kept for any legacy clients still using
    // colour swatches and for forward-compatibility with deep links.
    const usedPieces = room.players
      .filter((p) => p.socketId !== socket.id)
      .map((p) => p.piece);
    me.piece = pickPieceForColor(color, usedPieces);
    ack({ ok: true });
    broadcastRoomState(io, code);
  });

  // -------- lobby:pick-piece (Phase 32) --------
  // Player explicitly chooses a token from the lobby picker. The picker
  // prevents duplicate selection on the client; the server re-validates.
  // Selecting a piece also pulls the player's colour to that piece's
  // signature colour (the in-game token model is keyed off colour, so they
  // must move together).
  socket.on("lobby:pick-piece", (payload, ack) => {
    if (typeof ack !== "function") return;
    const piece = payload?.piece;
    if (!isPieceId(piece)) return ack({ ok: false, error: "Invalid piece" });

    const code = playerSockets.get(socket.id);
    if (!code) return ack({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room) return ack({ ok: false, error: "Room not found" });
    if (room.phase !== "lobby") return ack({ ok: false, error: "Game already started" });

    const me = room.players.find((p) => p.socketId === socket.id);
    if (!me) return ack({ ok: false, error: "Not in room" });

    if (me.piece === piece) return ack({ ok: true });
    if (room.players.some((p) => p.socketId !== socket.id && p.piece === piece)) {
      return ack({ ok: false, error: "Token taken" });
    }

    const newColor = PIECE_COLOR[piece];
    if (!newColor) return ack({ ok: false, error: "Invalid piece" });
    if (room.players.some((p) => p.socketId !== socket.id && p.color === newColor)) {
      return ack({ ok: false, error: "Token taken" });
    }

    me.piece = piece;
    me.color = newColor;
    ack({ ok: true });
    broadcastRoomState(io, code);
  });

  // -------- lobby:start --------
  socket.on("lobby:start", (_payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room) return cb({ ok: false, error: "Room not found" });
    const me = room.players.find((p) => p.socketId === socket.id);
    if (!me?.isHost) return cb({ ok: false, error: "Only host can start" });
    if (room.players.length < 2) return cb({ ok: false, error: "Need 2+ players" });
    if (room.phase !== "lobby") return cb({ ok: false, error: "Already started" });

    room.phase = "in-game";
    room.gameState = initGameState(room.players);
    // Phase 15: ensure each player has a stats slot.
    for (const p of room.players) {
      if (!room.playerStats[p.socketId]) room.playerStats[p.socketId] = emptyStats();
    }
    // Phase 41: fresh game = fresh pot (covers re-start of an existing room).
    room.freeParkingPot = 0;
    console.log(`[room] started code=${code}`);
    cb({ ok: true });
    broadcastRoomState(io, code);
  });

  // -------- game:roll --------
  socket.on("game:roll", (_payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });

    const gs = room.gameState;
    const activeId = findActivePlayerSocketId(gs);
    if (activeId !== socket.id) return cb({ ok: false, error: "Not your turn" });
    if (gs.turnPhase !== "awaiting-roll") return cb({ ok: false, error: "Already rolled" });

    const beforeJail = gs.players[gs.currentTurnIdx].inJail;
    const beforePos = gs.players[gs.currentTurnIdx].position;
    const move = resolveRoll(gs);
    gs.lastMove = move;
    gs.turnPhase = "animating-move";

    // Phase 15: stats + achievements after a roll.
    const player = gs.players[gs.currentTurnIdx];
    const stats = ensureStats(room, player.socketId);
    stats.rolls += 1;
    if (move.isDoubles) stats.doublesRolled += 1;
    if (move.passedGo) {
      stats.timesPassedGo += 1;
      stats.moneyEarned += PASS_GO_AWARD;
      // Phase 34: GO bonus on a normal roll (or jail-doubles escape, or
      // 3rd-fail jail exit) — recipient gets a "you got paid" toast.
      notifyPaymentIn(io, player.socketId, PASS_GO_AWARD, "passing GO");
    }
    if (player.inJail && !beforeJail) {
      stats.timesInJail += 1;
    }
    // Recompute properties and check achievements.
    syncPropertiesOwnedStat(room);
    checkAchievements(io, room, player);
    void beforePos;

    cb({ ok: true });
    broadcastRoomState(io, code);
  });

  // -------- game:end-turn (alias: game:animation-done) --------
  // Phase 5+: animation-completion signal. Server resolves the landing tile
  // (rent / tax / buy decision / card draw) and either:
  //   - closes the turn (no-op landing, owned-by-self, rent paid, tax paid), or
  //   - parks turnPhase at 'awaiting-buy-decision', or
  //   - parks turnPhase at 'showing-card' (waits for game:card-acked).
  const handleEndTurn = (_payload: unknown, ack?: unknown) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });

    const gs = room.gameState;
    const activeId = findActivePlayerSocketId(gs);
    if (activeId !== socket.id) return cb({ ok: false, error: "Not your turn" });
    if (gs.turnPhase !== "animating-move") return cb({ ok: false, error: "Not awaiting end-turn" });

    const turnDone = resolveLanding(gs, room, io);
    if (turnDone) {
      finalizeTurn(gs);
    }
    // Else: turnPhase is now 'awaiting-buy-decision' or 'showing-card'.

    cb({ ok: true });
    broadcastRoomState(io, code);
  };

  socket.on("game:end-turn", handleEndTurn);
  socket.on("game:animation-done", handleEndTurn);

  // -------- game:card-acked --------
  // Active player's client signals the card modal has been seen; server
  // applies the effect.
  socket.on("game:card-acked", (_payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });

    const gs = room.gameState;
    if (findActivePlayerSocketId(gs) !== socket.id) return cb({ ok: false, error: "Not your turn" });
    if (gs.turnPhase !== "showing-card" || !gs.lastCardDrawn) {
      return cb({ ok: false, error: "Nothing to ack" });
    }

    const turnDone = applyCurrentCardEffect(gs, room, io);
    if (turnDone) {
      finalizeTurn(gs);
    }
    // else: turnPhase is now 'animating-move' (card-driven move) — client
    // animates and re-emits game:end-turn. Recursion guard prevents another
    // card draw.

    cb({ ok: true });
    broadcastRoomState(io, code);
  });

  // -------- game:use-jail-free --------
  socket.on("game:use-jail-free", (payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const source: DeckId = payload?.source === "cc" ? "cc" : "chance";
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });

    const gs = room.gameState;
    if (findActivePlayerSocketId(gs) !== socket.id) return cb({ ok: false, error: "Not your turn" });
    if (gs.turnPhase !== "awaiting-roll") return cb({ ok: false, error: "Can only use before rolling" });
    const player = gs.players[gs.currentTurnIdx];
    if (!player.inJail) return cb({ ok: false, error: "Not in jail" });

    if (source === "chance") {
      if (player.jailFreeCards.chance <= 0) return cb({ ok: false, error: "No Chance jail-free card" });
      player.jailFreeCards.chance -= 1;
      // Find the held card id (the get-out-of-jail-free card in the chance deck is id 8).
      const cardId = CHANCE_DECK.findIndex((c) => c.effect.kind === "get-out-of-jail-free");
      if (cardId >= 0) gs.chanceDiscardOrder.push(cardId);
    } else {
      if (player.jailFreeCards.cc <= 0) return cb({ ok: false, error: "No Community Chest jail-free card" });
      player.jailFreeCards.cc -= 1;
      const cardId = CC_DECK.findIndex((c) => c.effect.kind === "get-out-of-jail-free");
      if (cardId >= 0) gs.ccDiscardOrder.push(cardId);
    }
    player.inJail = false;
    player.jailTurns = 0;
    if (gs.lastMove) {
      gs.lastMove.events.push(`${player.name} used a Get Out of Jail Free card`);
    }

    cb({ ok: true });
    broadcastRoomState(io, code);
  });

  // -------- game:buy --------
  socket.on("game:buy", (_payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });

    const gs = room.gameState;
    if (findActivePlayerSocketId(gs) !== socket.id) return cb({ ok: false, error: "Not your turn" });
    if (gs.turnPhase !== "awaiting-buy-decision" || !gs.pendingPurchase) {
      return cb({ ok: false, error: "Nothing to buy" });
    }

    const { tileIdx, price } = gs.pendingPurchase;
    const player = gs.players[gs.currentTurnIdx];
    if (player.money < price) return cb({ ok: false, error: "Not enough money" });
    if (gs.propertyOwnership[tileIdx]) return cb({ ok: false, error: "Already owned" });

    player.money -= price;
    gs.propertyOwnership[tileIdx] = player.socketId;

    if (gs.lastMove) {
      gs.lastMove.events = [
        ...gs.lastMove.events,
        `${player.name} bought ${TILES[tileIdx].name} for $${price}`,
      ];
    }

    // Phase 15: track + achievements.
    trackMoneyDelta(room, player.socketId, -price);
    syncPropertiesOwnedStat(room);
    checkAchievements(io, room, player);

    finalizeTurn(gs);

    cb({ ok: true });
    broadcastRoomState(io, code);
  });

  // -------- game:skip-buy --------
  socket.on("game:skip-buy", (_payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });

    const gs = room.gameState;
    if (findActivePlayerSocketId(gs) !== socket.id) return cb({ ok: false, error: "Not your turn" });
    if (gs.turnPhase !== "awaiting-buy-decision" || !gs.pendingPurchase) {
      return cb({ ok: false, error: "Nothing to skip" });
    }

    const player = gs.players[gs.currentTurnIdx];
    const { tileIdx } = gs.pendingPurchase;
    if (gs.lastMove) {
      gs.lastMove.events = [
        ...gs.lastMove.events,
        `${player.name} skipped ${TILES[tileIdx].name}`,
      ];
    }

    finalizeTurn(gs);

    cb({ ok: true });
    broadcastRoomState(io, code);
  });

  // -------- Phase 7: build / sell / mortgage / unmortgage --------
  // Pure-rule logic lives in building.ts; these are thin socket wrappers.
  function buildingCtx(gs: GameState) {
    const player = gs.players.find((p) => p.socketId === socket.id);
    return player
      ? { ownership: gs.propertyOwnership, building: gs.building, player }
      : null;
  }

  socket.on("game:build-house", (payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });
    const gs = room.gameState;
    if (gs.turnPhase === "dueling") return cb({ ok: false, error: "duel in progress" });
    const tileIdx = Number(payload?.tileIdx);
    if (!Number.isInteger(tileIdx) || tileIdx < 0 || tileIdx >= NUM_TILES) {
      return cb({ ok: false, error: "Bad tile" });
    }
    const ctx = buildingCtx(gs);
    if (!ctx) return cb({ ok: false, error: "Not in game" });

    const result = tryBuildHouse(ctx, tileIdx);
    if (!result.ok) return cb(result);

    const tile = TILES[tileIdx];
    const label = result.newCount === 5 ? "hotel" : `${result.newCount} house${result.newCount === 1 ? "" : "s"}`;
    if (gs.lastMove) {
      gs.lastMove.events = [
        ...gs.lastMove.events,
        `${ctx.player.name} built on ${tile.name} (now ${label}, -$${result.cost})`,
      ];
    }
    // Phase 15: stats + achievements.
    const stats = ensureStats(room, ctx.player.socketId);
    stats.buildingsBuilt += 1;
    trackMoneyDelta(room, ctx.player.socketId, -result.cost);
    checkAchievements(io, room, ctx.player);
    cb({ ok: true });
    broadcastRoomState(io, code);
  });

  socket.on("game:sell-house", (payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });
    const gs = room.gameState;
    if (gs.turnPhase === "dueling") return cb({ ok: false, error: "duel in progress" });
    const tileIdx = Number(payload?.tileIdx);
    if (!Number.isInteger(tileIdx) || tileIdx < 0 || tileIdx >= NUM_TILES) {
      return cb({ ok: false, error: "Bad tile" });
    }
    const ctx = buildingCtx(gs);
    if (!ctx) return cb({ ok: false, error: "Not in game" });

    const result = trySellHouse(ctx, tileIdx);
    if (!result.ok) return cb(result);

    const tile = TILES[tileIdx];
    const label = result.newCount === 0 ? "no buildings" : result.newCount === 5 ? "hotel" : `${result.newCount} house${result.newCount === 1 ? "" : "s"}`;
    if (gs.lastMove) {
      gs.lastMove.events = [
        ...gs.lastMove.events,
        `${ctx.player.name} sold a building on ${tile.name} (now ${label}, +$${result.refund})`,
      ];
    }
    cb({ ok: true });
    broadcastRoomState(io, code);
  });

  socket.on("game:mortgage", (payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });
    const gs = room.gameState;
    if (gs.turnPhase === "dueling") return cb({ ok: false, error: "duel in progress" });
    const tileIdx = Number(payload?.tileIdx);
    if (!Number.isInteger(tileIdx) || tileIdx < 0 || tileIdx >= NUM_TILES) {
      return cb({ ok: false, error: "Bad tile" });
    }
    const ctx = buildingCtx(gs);
    if (!ctx) return cb({ ok: false, error: "Not in game" });

    const result = tryMortgage(ctx, tileIdx);
    if (!result.ok) return cb(result);

    const tile = TILES[tileIdx];
    if (gs.lastMove) {
      gs.lastMove.events = [
        ...gs.lastMove.events,
        `${ctx.player.name} mortgaged ${tile.name} (+$${result.value})`,
      ];
    }
    cb({ ok: true });
    broadcastRoomState(io, code);
  });

  socket.on("game:unmortgage", (payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });
    const gs = room.gameState;
    if (gs.turnPhase === "dueling") return cb({ ok: false, error: "duel in progress" });
    const tileIdx = Number(payload?.tileIdx);
    if (!Number.isInteger(tileIdx) || tileIdx < 0 || tileIdx >= NUM_TILES) {
      return cb({ ok: false, error: "Bad tile" });
    }
    const ctx = buildingCtx(gs);
    if (!ctx) return cb({ ok: false, error: "Not in game" });

    const result = tryUnmortgage(ctx, tileIdx);
    if (!result.ok) return cb(result);

    const tile = TILES[tileIdx];
    if (gs.lastMove) {
      gs.lastMove.events = [
        ...gs.lastMove.events,
        `${ctx.player.name} unmortgaged ${tile.name} (-$${result.cost})`,
      ];
    }
    cb({ ok: true });
    broadcastRoomState(io, code);
  });

  // -------- Phase 8: trades --------------------------------------------

  socket.on("game:propose-trade", (payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });
    const gs = room.gameState;
    if (gs.phase === "finished") return cb({ ok: false, error: "Game is over" });
    // Phase 57: trades can fire off-turn at any time — explicitly freeze them
    // during a duel (the whole room is paused until the Gulag resolves).
    if (gs.turnPhase === "dueling") return cb({ ok: false, error: "duel in progress" });

    const me = gs.players.find((p) => p.socketId === socket.id);
    if (!me || me.bankrupt) return cb({ ok: false, error: "Not in game" });

    const targetId = String(payload?.targetPlayerId ?? "");
    const target = gs.players.find((p) => p.socketId === targetId);
    if (!target) return cb({ ok: false, error: "Target not found" });
    if (target.socketId === me.socketId) return cb({ ok: false, error: "Cannot trade with yourself" });
    if (target.bankrupt) return cb({ ok: false, error: "Target is bankrupt" });
    if (target.disconnected) return cb({ ok: false, error: "Target disconnected" });

    const give = payload?.give;
    const want = payload?.want;
    if (!isValidTradeBundle(give) || !isValidTradeBundle(want)) {
      return cb({ ok: false, error: "Bad trade payload" });
    }
    if (bundleIsEmpty(give) && bundleIsEmpty(want)) {
      return cb({ ok: false, error: "Trade is empty" });
    }
    if (gs.pendingTrade) {
      return cb({ ok: false, error: "Another trade is pending" });
    }

    const v1 = validateTradeBundle(gs, me.socketId, give);
    if (!v1.ok) return cb({ ok: false, error: v1.error ?? "Invalid offer" });
    const v2 = validateTradeBundle(gs, target.socketId, want);
    if (!v2.ok) return cb({ ok: false, error: v2.error ?? "Invalid request" });

    tradeIdCounter += 1;
    const trade: PendingTrade = {
      id: `t${tradeIdCounter}`,
      proposerId: me.socketId,
      targetId: target.socketId,
      give,
      want,
      createdAt: Date.now(),
    };
    gs.pendingTrade = trade;
    cb({ ok: true, tradeId: trade.id });
    console.log(`[trade] proposed code=${code} ${me.name}→${target.name} id=${trade.id}`);
    broadcastRoomState(io, code);
  });

  socket.on("game:respond-trade", (payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });
    const gs = room.gameState;
    if (gs.turnPhase === "dueling") return cb({ ok: false, error: "duel in progress" });
    const trade = gs.pendingTrade;
    if (!trade) return cb({ ok: false, error: "No pending trade" });
    if (trade.id !== String(payload?.tradeId ?? "")) {
      return cb({ ok: false, error: "Trade id mismatch" });
    }
    if (trade.targetId !== socket.id) {
      return cb({ ok: false, error: "Not your trade to answer" });
    }
    const accept = !!payload?.accept;
    const events = gs.lastMove?.events ?? [];
    const proposer = gs.players.find((p) => p.socketId === trade.proposerId);
    const target = gs.players.find((p) => p.socketId === trade.targetId);

    if (!accept) {
      gs.pendingTrade = null;
      const ev = `Trade declined: ${proposer?.name ?? "?"} ↔ ${target?.name ?? "?"}`;
      if (gs.lastMove) gs.lastMove.events = [...events, ev];
      console.log(`[trade] declined code=${code} id=${trade.id}`);
      cb({ ok: true });
      broadcastRoomState(io, code);
      return;
    }

    // Re-validate at execution time. State may have changed (mortgages,
    // bankruptcies, other trades).
    const v1 = validateTradeBundle(gs, trade.proposerId, trade.give);
    if (!v1.ok) {
      gs.pendingTrade = null;
      cb({ ok: false, error: `Re-validation failed: ${v1.error}` });
      broadcastRoomState(io, code);
      return;
    }
    const v2 = validateTradeBundle(gs, trade.targetId, trade.want);
    if (!v2.ok) {
      gs.pendingTrade = null;
      cb({ ok: false, error: `Re-validation failed: ${v2.error}` });
      broadcastRoomState(io, code);
      return;
    }

    const liveEvents: string[] = [];
    executeTrade(gs, trade, liveEvents, io);
    if (gs.lastMove) {
      gs.lastMove.events = [...events, ...liveEvents];
    }
    gs.pendingTrade = null;
    console.log(`[trade] accepted code=${code} id=${trade.id}`);
    cb({ ok: true });
    broadcastRoomState(io, code);
  });

  socket.on("game:cancel-trade", (_payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });
    const gs = room.gameState;
    if (gs.turnPhase === "dueling") return cb({ ok: false, error: "duel in progress" });
    const trade = gs.pendingTrade;
    if (!trade) return cb({ ok: false, error: "No pending trade" });
    if (trade.proposerId !== socket.id) return cb({ ok: false, error: "Only proposer can cancel" });
    gs.pendingTrade = null;
    cb({ ok: true });
    broadcastRoomState(io, code);
  });

  // -------- Phase 8: settle outstanding debt -----------------------------

  socket.on("game:settle-payment", (_payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });
    const gs = room.gameState;
    if (gs.turnPhase === "dueling") return cb({ ok: false, error: "duel in progress" });
    const pp = gs.pendingPayment;
    if (!pp) return cb({ ok: false, error: "No outstanding debt" });
    if (pp.debtorId !== socket.id) return cb({ ok: false, error: "Not your debt" });

    const debtor = gs.players.find((p) => p.socketId === pp.debtorId);
    if (!debtor) return cb({ ok: false, error: "Debtor missing" });
    if (debtor.money < pp.amount) {
      return cb({ ok: false, error: `Need $${pp.amount} (have $${debtor.money})` });
    }

    debtor.money -= pp.amount;
    trackMoneyDelta(room, debtor.socketId, -pp.amount);
    if (pp.creditor === "free-parking") {
      // Phase 41: deferred tax debt — settle straight into the pot.
      room.freeParkingPot += pp.amount;
    } else if (pp.creditor !== "bank") {
      const cred = gs.players.find((p) => p.socketId === pp.creditor);
      if (cred) {
        cred.money += pp.amount;
        // Phase 24: rent receipts now flow into the stats panel's Earned.
        trackMoneyDelta(room, cred.socketId, pp.amount);
        // Phase 34: notify recipient that the deferred debt was just settled.
        notifyPaymentIn(io, cred.socketId, pp.amount, pp.reason);
      }
    }
    // Phase 35: matching "you paid" toast for the debtor when they finally
    // settle a deferred debt (rent shortfall etc.).
    notifyPaymentOut(io, debtor.socketId, pp.amount, pp.reason);
    const credName = pp.creditor === "bank"
      ? "the bank"
      : pp.creditor === "free-parking"
        ? "the Free Parking pot"
        : gs.players.find((p) => p.socketId === pp.creditor)?.name ?? "creditor";
    if (gs.lastMove) {
      gs.lastMove.events = [
        ...gs.lastMove.events,
        `${debtor.name} settled $${pp.amount} debt to ${credName}`,
      ];
    }
    gs.pendingPayment = null;

    finalizeTurn(gs);
    cb({ ok: true });
    broadcastRoomState(io, code);
  });

  socket.on("game:bankrupt", (_payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });
    const gs = room.gameState;
    if (gs.turnPhase === "dueling") return cb({ ok: false, error: "duel in progress" });
    const pp = gs.pendingPayment;
    if (!pp) return cb({ ok: false, error: "No outstanding debt" });
    if (pp.debtorId !== socket.id) return cb({ ok: false, error: "Not your debt" });

    const debtor = gs.players.find((p) => p.socketId === pp.debtorId);
    if (!debtor) return cb({ ok: false, error: "Debtor missing" });

    const events = gs.lastMove?.events ?? [];
    const creditor = pp.creditor;
    liquidateBankrupt(gs, debtor, creditor, events, room);
    gs.pendingPayment = null;

    if (gs.lastMove) gs.lastMove.events = events;

    const ended = checkWinCondition(gs);
    if (ended) {
      const winner = gs.players.find((p) => p.socketId === gs.winnerId);
      if (winner) {
        events.push(`🏆 ${winner.name} WINS!`);
        if (gs.lastMove) gs.lastMove.events = events;
      }
      io.to(code).emit("game:over", {
        winnerId: gs.winnerId,
        winnerName: winner?.name ?? null,
      });
    } else {
      // Continue rotation with the next non-bankrupt player.
      finalizeTurn(gs);
    }

    cb({ ok: true });
    broadcastRoomState(io, code);
  });

  // -------- Phase 54 (Rent Gulag): hot-path combatant input --------------
  // The ONLY high-frequency C→S duel message. Fire-and-forget (no ack on the
  // hot path). It is server-authoritative and anti-cheat hardened HERE:
  //   - the socket must be in a room that has a live duel,
  //   - and must be one of that duel's two combatants (spectators dropped),
  // then `sanitizeDuelInput` clamps move/look + validates weapon/seq before the
  // runtime even sees it (the pure sim re-sanitizes too — defense in depth).
  // The runtime coalesces latest-wins and rejects stale seqs internally.
  socket.on("duel:input", (payload) => {
    // Normal duels route via the player's room; a solo PRACTICE duel ("Test 1v1")
    // has no room and is keyed by the socket's own id, so fall back to that.
    const code = playerSockets.get(socket.id) ?? socket.id;
    const runtime = activeDuels.get(code);
    if (!runtime) return;
    // Bind the input to a combatant role; spectator/foreign inputs are dropped.
    const role = runtime.roleForSocket(socket.id);
    if (!role) return;
    const input = sanitizeDuelInput(payload);
    if (!input) return;
    runtime.applyInput(role, input);
  });

  // -------- Solo PRACTICE duel ("Test 1v1" on the landing page) --------
  // A real DuelRuntime vs a STATIONARY bot owner, keyed by THIS socket (its own
  // Socket.IO room), so it needs no lobby/gameState and never touches the rent or
  // turn engine. `practice: true` disables the forfeit watchdogs so the lone
  // player can take their time; it still ends on hp / round-timeout / hard-cap /
  // explicit leave / disconnect. One per socket, and it shares the global
  // concurrency budget with real duels.
  socket.on("duel:practice", (_payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    if (activeDuels.has(socket.id)) return cb({ ok: false, error: "Already in a practice duel" });
    if (activeDuels.size >= DUEL_MAX_CONCURRENT) return cb({ ok: false, error: "Server busy — try again shortly" });

    const botId = `bot:${socket.id}`;
    const landerC: Combatant = { role: "lander", socketId: socket.id, playerId: socket.id };
    const ownerC: Combatant = { role: "owner", socketId: botId, playerId: botId };
    const ownerMaxHp = ownerSpawnHp(undefined, 0); // bare-lot dummy HP

    const runtime = new DuelRuntime({
      io,
      roomCode: socket.id, // broadcast to the caller's own socket room
      lander: landerC,
      owner: ownerC,
      landerMaxHp: DUEL_LANDER_HP,
      ownerMaxHp,
      seed: hashRoomSeed(socket.id),
      practice: true,
      // No rent, no turn engine: the runtime already emitted duel:event{end}; the
      // client returns to the landing page on its own (or via duel:practice-leave).
      onResolve: () => {},
    });
    activeDuels.set(socket.id, runtime);

    // The room-level start message the client's useDuel needs to spawn the arena
    // and derive its role (mirrors beginDuel's emit; no rent for practice).
    io.to(socket.id).emit("duel:start", {
      seq: 0,
      roomCode: socket.id,
      tileIdx: 0,
      propertyName: "Training Yard",
      arenaId: runtime.arenaId,
      rent: 0,
      lander: { socketId: socket.id, playerId: socket.id, name: "You", maxHp: runtime.landerMaxHp },
      owner: { socketId: botId, playerId: botId, name: "Training Dummy", maxHp: runtime.ownerMaxHp, houses: 0 },
    });
    cb({ ok: true });
  });

  // Leave a practice duel early (the "Exit" button). Idempotent — safe if the
  // duel already resolved (teardownDuel no-ops on an unknown key).
  socket.on("duel:practice-leave", (_payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    teardownDuel(socket.id);
    cb({ ok: true });
  });

  // -------- DEBUG: force position (dev only) --------
  // Useful for exercising card-tile landings during browser smoke tests.
  // Disabled in production.
  // Phase 28: also enabled when MONOPOLY_DEBUG=1 so QA can drive state in production.
  if (process.env.NODE_ENV !== "production" || process.env.MONOPOLY_DEBUG === "1") {
    socket.on("debug:set-position", (payload, ack) => {
      const cb = typeof ack === "function" ? ack : () => {};
      const code = playerSockets.get(socket.id);
      if (!code) return cb({ ok: false, error: "Not in a room" });
      const room = rooms.get(code);
      if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });
      const gs = room.gameState;
      if (findActivePlayerSocketId(gs) !== socket.id) return cb({ ok: false, error: "Not your turn" });
      const tile = Number(payload?.tile);
      if (!Number.isInteger(tile) || tile < 0 || tile >= NUM_TILES) {
        return cb({ ok: false, error: "Bad tile" });
      }
      const player = gs.players[gs.currentTurnIdx];
      player.position = tile;
      cb({ ok: true });
      broadcastRoomState(io, code);
    });

    // Phase 7 debug: grant a player full ownership of a color group + bonus money.
    // payload: { group: ColorGroup, money?: number }
    socket.on("debug:grant-group", (payload, ack) => {
      const cb = typeof ack === "function" ? ack : () => {};
      const code = playerSockets.get(socket.id);
      if (!code) return cb({ ok: false, error: "Not in a room" });
      const room = rooms.get(code);
      if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });
      const gs = room.gameState;
      const player = gs.players.find((p) => p.socketId === socket.id);
      if (!player) return cb({ ok: false, error: "Not in game" });

      const group = String(payload?.group ?? "") as ColorGroup;
      const validGroups: ColorGroup[] = ["brown", "light-blue", "pink", "orange", "red", "yellow", "green", "blue"];
      if (!validGroups.includes(group)) return cb({ ok: false, error: "Bad group" });
      const groupTiles = colorGroupTiles(group);
      for (const idx of groupTiles) {
        gs.propertyOwnership[idx] = socket.id;
        // Reset any building state so we start clean.
        gs.building[idx] = { houses: 0, mortgaged: false };
      }

      const bonus = Number(payload?.money);
      if (Number.isFinite(bonus) && bonus > 0) {
        player.money += bonus;
      }

      cb({ ok: true });
      broadcastRoomState(io, code);
    });

    // Phase 8 debug: directly set a player's cash (defaults to self).
    // payload: { socketId?: string, money: number }
    socket.on("debug:set-money", (payload, ack) => {
      const cb = typeof ack === "function" ? ack : () => {};
      const code = playerSockets.get(socket.id);
      if (!code) return cb({ ok: false, error: "Not in a room" });
      const room = rooms.get(code);
      if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });
      const gs = room.gameState;
      const targetId = typeof payload?.socketId === "string" ? payload.socketId : socket.id;
      const target = gs.players.find((p) => p.socketId === targetId);
      if (!target) return cb({ ok: false, error: "Player not found" });
      const m = Number(payload?.money);
      if (!Number.isFinite(m) || m < 0) return cb({ ok: false, error: "Bad money" });
      target.money = Math.floor(m);
      cb({ ok: true });
      broadcastRoomState(io, code);
    });

    // Phase 8 debug: grant ownership of a single property (or any buyable
    // tile) to a player (defaults to self). payload: { tileIdx, socketId? }
    socket.on("debug:grant-property", (payload, ack) => {
      const cb = typeof ack === "function" ? ack : () => {};
      const code = playerSockets.get(socket.id);
      if (!code) return cb({ ok: false, error: "Not in a room" });
      const room = rooms.get(code);
      if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });
      const gs = room.gameState;
      const tileIdx = Number(payload?.tileIdx);
      if (!Number.isInteger(tileIdx) || tileIdx < 0 || tileIdx >= NUM_TILES) {
        return cb({ ok: false, error: "Bad tile" });
      }
      const tile = TILES[tileIdx];
      if (!isBuyable(tile)) return cb({ ok: false, error: "Not a buyable tile" });
      const targetId = typeof payload?.socketId === "string" ? payload.socketId : socket.id;
      const target = gs.players.find((p) => p.socketId === targetId);
      if (!target) return cb({ ok: false, error: "Player not found" });
      gs.propertyOwnership[tileIdx] = targetId;
      gs.building[tileIdx] = { houses: 0, mortgaged: false };
      cb({ ok: true });
      broadcastRoomState(io, code);
    });

    // Phase 8 debug: teleport active player to tileIdx and immediately
    // resolveLanding. Mimics rolling exactly onto that tile.
    socket.on("debug:force-land", (payload, ack) => {
      const cb = typeof ack === "function" ? ack : () => {};
      const code = playerSockets.get(socket.id);
      if (!code) return cb({ ok: false, error: "Not in a room" });
      const room = rooms.get(code);
      if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });
      const gs = room.gameState;
      if (findActivePlayerSocketId(gs) !== socket.id) return cb({ ok: false, error: "Not your turn" });
      const tile = Number(payload?.tile);
      if (!Number.isInteger(tile) || tile < 0 || tile >= NUM_TILES) {
        return cb({ ok: false, error: "Bad tile" });
      }
      const player = gs.players[gs.currentTurnIdx];
      player.position = tile;
      // Synthesize a lastMove so resolveLanding has events array to push to.
      moveSeqCounter += 1;
      gs.lastMove = {
        seq: moveSeqCounter,
        playerSocketId: player.socketId,
        d1: 0, d2: 0, isDoubles: false,
        path: [tile], teleportLast: true, passedGo: false,
        events: [`${player.name} (debug) teleported to ${TILES[tile].name}`],
        // Phase 38: debug teleport doesn't render dice.
        trajectory: null,
      };
      gs.lastRoll = [0, 0];
      gs.turnPhase = "animating-move";
      const turnDone = resolveLanding(gs, room);
      if (turnDone) finalizeTurn(gs);
      cb({ ok: true });
      broadcastRoomState(io, code);
    });

    // Phase 8 debug: set houses on a property. payload: { tileIdx, houses }
    // Doesn't enforce ownership/even-build; used to set up bankruptcy demos.
    socket.on("debug:set-houses", (payload, ack) => {
      const cb = typeof ack === "function" ? ack : () => {};
      const code = playerSockets.get(socket.id);
      if (!code) return cb({ ok: false, error: "Not in a room" });
      const room = rooms.get(code);
      if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });
      const gs = room.gameState;
      const tileIdx = Number(payload?.tileIdx);
      const houses = Number(payload?.houses);
      if (!Number.isInteger(tileIdx) || tileIdx < 0 || tileIdx >= NUM_TILES) {
        return cb({ ok: false, error: "Bad tile" });
      }
      if (!Number.isInteger(houses) || houses < 0 || houses > 5) {
        return cb({ ok: false, error: "Houses must be 0..5" });
      }
      const cur = gs.building[tileIdx] ?? { houses: 0, mortgaged: false };
      gs.building[tileIdx] = { houses, mortgaged: cur.mortgaged };
      cb({ ok: true });
      broadcastRoomState(io, code);
    });

    // Phase 54 debug → UNIFIED in Phase 57: spin up a duel for the caller's room
    // through the SAME beginDuel path the rent incision uses, so the board is
    // actually FROZEN (turnPhase="dueling" + gs.activeDuel set) and the duel
    // resolves through resolveDuel exactly like a real eligible landing. The
    // only difference from a real landing is that the debug entry synthesizes a
    // lastMove (so resolveDuel has an events sink) and a (display-only) rent.
    // Strictly a QA hook — gated by the same debug guard as the other debug:*
    // handlers. payload: { tileIdx?, ownerSocketId? } — both optional.
    socket.on("debug:start-duel", (payload, ack) => {
      const cb = typeof ack === "function" ? ack : () => {};
      const code = playerSockets.get(socket.id);
      if (!code) return cb({ ok: false, error: "Not in a room" });
      const room = rooms.get(code);
      if (!room || !room.gameState) return cb({ ok: false, error: "Game not started" });
      const gs = room.gameState;

      // One duel per room (the board is frozen during a duel).
      if (activeDuels.has(code)) return cb({ ok: false, error: "Duel already active" });
      if (gs.turnPhase === "dueling") return cb({ ok: false, error: "Already dueling" });

      // Caller is the lander; pick the owner from payload or the first other
      // connected player. Both must be real, distinct, connected players.
      const lander = gs.players.find((p) => p.socketId === socket.id && !p.disconnected);
      if (!lander) return cb({ ok: false, error: "Caller not in game" });
      const ownerSocketId =
        typeof payload?.ownerSocketId === "string" ? payload.ownerSocketId : null;
      const ownerP = ownerSocketId
        ? gs.players.find((p) => p.socketId === ownerSocketId && !p.disconnected)
        : gs.players.find((p) => p.socketId !== socket.id && !p.disconnected);
      if (!ownerP) return cb({ ok: false, error: "Need a second connected player" });
      if (ownerP.socketId === lander.socketId) return cb({ ok: false, error: "Owner must differ from lander" });

      // Owner HP scales off whatever is built on tileIdx (default 0 → base HP).
      const tileIdxRaw = Number(payload?.tileIdx);
      const tileIdx =
        Number.isInteger(tileIdxRaw) && tileIdxRaw >= 0 && tileIdxRaw < NUM_TILES ? tileIdxRaw : 0;
      const tile = TILES[tileIdx];

      // Synthesize a lastMove if there isn't one, so resolveDuel's event sink and
      // finalizeTurn have something coherent to operate on (debug duels are not
      // entered from a roll). A debug duel's "rent" is illustrative only.
      if (!gs.lastMove) {
        moveSeqCounter += 1;
        gs.lastMove = {
          seq: moveSeqCounter,
          playerSocketId: lander.socketId,
          d1: 0, d2: 0, isDoubles: false,
          path: [tileIdx], teleportLast: true, passedGo: false,
          events: [`${lander.name} (debug) started a Gulag duel over ${tile?.name ?? "a tile"}`],
          trajectory: null,
        };
      }
      const debugRent = tile?.price ?? 0;

      beginDuel(io, room, gs, {
        tileIdx,
        landerSocketId: lander.socketId,
        ownerSocketId: ownerP.socketId,
        rent: debugRent,
        reason: `debug rent on ${tile?.name ?? `tile ${tileIdx}`}`,
      });
      gs.turnPhase = "dueling"; // freeze the board for the whole room
      cb({ ok: true, roomCode: code });
      broadcastRoomState(io, code); // push the frozen "dueling" state + clear AFK
    });
  }

  // -------- Phase 15: live chat ------------------------------------------
  socket.on("chat:send", (payload, ack) => {
    const cb = typeof ack === "function" ? ack : () => {};
    const code = playerSockets.get(socket.id);
    if (!code) return cb({ ok: false, error: "Not in a room" });
    const room = rooms.get(code);
    if (!room) return cb({ ok: false, error: "Room not found" });
    const me = room.players.find((p) => p.socketId === socket.id);
    if (!me) return cb({ ok: false, error: "Not in room" });
    let text = typeof payload?.text === "string" ? payload.text : "";
    // Strip control chars, collapse whitespace, truncate.
    // eslint-disable-next-line no-control-regex
    text = text.replace(/[\x00-\x1F\x7F]/g, "").trim().slice(0, CHAT_TEXT_MAX);
    if (!text) return cb({ ok: false, error: "Empty message" });
    const msg: ChatMessage = {
      id: chatMsgId(),
      authorId: me.socketId,
      name: me.name,
      color: me.color,
      // Phase 29: stamp the author's token piece on each message so chat can
      // render it inline (and stays correct when re-replayed via history).
      piece: me.piece,
      text,
      ts: Date.now(),
    };
    room.chatMessages.push(msg);
    if (room.chatMessages.length > CHAT_HISTORY_MAX) {
      room.chatMessages.splice(0, room.chatMessages.length - CHAT_HISTORY_MAX);
    }
    io.to(code).emit("chat:msg", msg);
    cb({ ok: true });
  });

  socket.on("disconnect", (reason) => {
    console.log(`[socket] disconnected id=${socket.id} reason=${reason}`);
    // Tear down any solo practice duel this socket owned (keyed by socket.id) so
    // its 30 Hz timer never outlives the connection. No-op for normal players.
    teardownDuel(socket.id);
    removePlayerFromRoom(io, socket.id);
  });
});

if (require.main === module) {
  httpServer.listen(PORT, HOST, () => {
    console.log(`[monopoly-server] phase 8 listening on http://${HOST}:${PORT}`);
  });
}

// Exports for unit tests (cards.test.ts, trades.test.ts, bankruptcy.test.ts,
// rejoin.test.ts).
export {
  initGameState,
  applyCurrentCardEffect,
  beginCardDraw,
  drawCard,
  discardCard,
  resolveLanding,
  finalizeTurn,
  // Phase 57 — Rent Gulag rent incision:
  shouldDuel,
  beginDuel,
  resolveDuel,
  // Phase 8:
  validateTradeBundle,
  executeTrade,
  bundleIsEmpty,
  isValidTradeBundle,
  tryDeductOrPend,
  liquidateBankrupt,
  checkWinCondition,
  nextActivePlayerIdx,
  activePlayerCount,
  // Phase 40 — rejoin / disconnect grace:
  remapSocketId,
  isValidPlayerIdShape,
  genPlayerId,
  // Phase 58 — duel disconnect / rejoin / forfeit hardening:
  markDisconnected,
  forfeitDisconnected,
  teardownRoom,
  // Phase 42 — AFK auto-play:
  fireAfkAutoAction,
  evaluateAfkTimer,
  AFK_TIMER_MS,
};
export type {
  GameState,
  GamePlayer,
  TurnPhase,
  PendingTrade,
  TradeBundle,
  PendingPayment,
  Player,
  Room,
};
