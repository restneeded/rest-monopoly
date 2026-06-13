// Types shared between client and server.
// KEEP IN SYNC with server/src/index.ts (Player + Room + GameState).

import type { PieceId } from "./tokens";

export type Phase = "lobby" | "in-game";

export interface Player {
  socketId: string;
  name: string;
  color: string;
  /** Phase 29: server-assigned token piece (top hat, race car, …). The lobby
   *  picker for letting users choose lands in Phase 32 — for now this field
   *  is auto-assigned per seat order on join. Optional only for backward
   *  compatibility; the server always sets it. */
  piece?: PieceId;
  isHost: boolean;
  disconnected?: boolean;
  /** Phase 40: ms timestamp the player's socket dropped, set when
   *  `disconnected: true`. The grace timer expires REJOIN_GRACE_MS after this. */
  disconnectedAt?: number;
  /** Phase 40: stable identity that survives socket reconnects. Persisted
   *  client-side in localStorage, replayed on `lobby:rejoin`. */
  playerId?: string;
}

export interface JailFreeHand {
  chance: number;
  cc: number;
}

export interface GamePlayer {
  socketId: string;
  name: string;
  color: string;
  /** Phase 29: copied from Player.piece into game state at start. */
  piece?: PieceId;
  /** Phase 40: mirror of Player.playerId — stable across reconnects. */
  playerId?: string;
  position: number;
  money: number;
  inJail: boolean;
  jailTurns: number;
  doublesInARow: number;
  disconnected: boolean;
  /** Phase 6: held Get Out of Jail Free cards. */
  jailFreeCards: JailFreeHand;
  /** Phase 8: out of the game (assets liquidated). */
  bankrupt: boolean;
}

export type TurnPhase =
  | "awaiting-roll"
  | "animating-move"
  | "showing-card"
  | "awaiting-buy-decision"
  | "awaiting-end-turn"
  /** Phase 8: debtor must settle or declare bankruptcy. */
  | "awaiting-payment"
  /** Phase 52 (Rent Gulag): a real-time 1v1 duel decides the rent. */
  | "dueling";

/**
 * Phase 52 (Rent Gulag): mirror of server duel.ts ActiveDuel. Coarse,
 * serializable record that rides game state. Hot per-tick combat state arrives
 * separately over the duel:state channel (added in later phases).
 */
export interface ActiveDuel {
  seq: number;
  tileIdx: number;
  propertyName: string;
  arenaId: string;
  landerSocketId: string;
  ownerSocketId: string;
  landerPlayerId: string;
  ownerPlayerId: string;
  rent: number;
  reason: string;
  landerGetsBonusTurn: boolean;
  landerMaxHp: number;
  ownerMaxHp: number;
  landerHp: number;
  ownerHp: number;
  hpTick: number;
  phase: "countdown" | "live" | "ending";
  startedAt: number;
  roundDeadlineAt: number;
  outcome: "lander-won" | "owner-won" | null;
}

/** Phase 8. */
export type GamePhaseState = "playing" | "finished";

export interface TradeBundle {
  money: number;
  properties: number[];
  jailFree: { chance: number; cc: number };
}

export interface PendingTrade {
  id: string;
  proposerId: string;
  targetId: string;
  give: TradeBundle;
  want: TradeBundle;
  createdAt: number;
}

export interface PendingPayment {
  amount: number;
  /** socketId of the receiving player, or "bank". */
  creditor: string | "bank";
  debtorId: string;
  reason: string;
}

export interface LastMove {
  seq: number;
  playerSocketId: string;
  d1: number;
  d2: number;
  isDoubles: boolean;
  path: number[];
  teleportLast: boolean;
  passedGo: boolean;
  events: string[];
  /**
   * Phase 38: server-recorded rigid-body physics trajectory. Same recording
   * → identical replay on every client. `null` for card-driven moves
   * (no dice are rendered).
   */
  trajectory: DiceTrajectory | null;
}

/** A single 60Hz pose sample for the two dice (Phase 38). */
export interface DiceFrame {
  t: number;
  ax: number; ay: number; az: number;
  aqx: number; aqy: number; aqz: number; aqw: number;
  bx: number; by: number; bz: number;
  bqx: number; bqy: number; bqz: number; bqw: number;
}

/** Recorded server-side dice physics roll (Phase 38). */
export interface DiceTrajectory {
  durationMs: number;
  frames: DiceFrame[];
}

export interface PendingPurchase {
  tileIdx: number;
  price: number;
}

/** Phase 7: per-tile building state. */
export interface BuildingState {
  /** 0..4 = number of houses, 5 = hotel. */
  houses: number;
  mortgaged: boolean;
}

export type DeckId = "chance" | "cc";

export interface LastCardDrawn {
  deck: DeckId;
  cardId: number;
  text: string;
  seq: number;
  playerName: string;
  playerSocketId: string;
}

export interface CardRentOverride {
  kind: "railroad" | "utility";
  multiplier: number;
}

export interface GameState {
  players: GamePlayer[];
  currentTurnIdx: number;
  turnPhase: TurnPhase;
  lastRoll: [number, number] | null;
  lastMove: LastMove | null;
  /** tileIdx -> ownerSocketId. Phase 5+. */
  propertyOwnership: Record<number, string>;
  /** Phase 7: tileIdx -> { houses, mortgaged }. */
  building: Record<number, BuildingState>;
  pendingPurchase: PendingPurchase | null;
  /** Phase 6 deck/discard order arrays. */
  chanceDeckOrder: number[];
  chanceDiscardOrder: number[];
  ccDeckOrder: number[];
  ccDiscardOrder: number[];
  lastCardDrawn: LastCardDrawn | null;
  cardResolutionInProgress: boolean;
  cardRentOverride: CardRentOverride | null;
  /** Phase 8. */
  pendingTrade: PendingTrade | null;
  pendingPayment: PendingPayment | null;
  /** Phase 52 (Rent Gulag): live duel when turnPhase === 'dueling'. */
  activeDuel: ActiveDuel | null;
  phase: GamePhaseState;
  winnerId: string | null;
  startedAt: number;
}

export interface Room {
  code: string;
  players: Player[];
  phase: Phase;
  createdAt: number;
  gameState: GameState | null;
  /** Phase 41: Free Parking pot — accumulated tax payments. Optional in the
   *  client type for back-compat with rooms minted on a pre-Phase-41 server. */
  freeParkingPot?: number;
}

export const TOKEN_COLORS = [
  "#e74c3c", // red
  "#3498db", // blue
  "#2ecc71", // green
  "#f1c40f", // yellow
  "#e67e22", // orange
  "#9b59b6", // purple
  "#1abc9c", // cyan
  "#fd79a8", // pink
] as const;

export type AckOk<T = unknown> = { ok: true } & T;
export type AckErr = { ok: false; error: string };
export type Ack<T = unknown> = AckOk<T> | AckErr;
