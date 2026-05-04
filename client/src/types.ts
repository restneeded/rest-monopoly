// Types shared between client and server.
// KEEP IN SYNC with server/src/index.ts (Player + Room + GameState).

export type Phase = "lobby" | "in-game";

export interface Player {
  socketId: string;
  name: string;
  color: string;
  isHost: boolean;
  disconnected?: boolean;
}

export interface JailFreeHand {
  chance: number;
  cc: number;
}

export interface GamePlayer {
  socketId: string;
  name: string;
  color: string;
  position: number;
  money: number;
  inJail: boolean;
  jailTurns: number;
  doublesInARow: number;
  disconnected: boolean;
  /** Phase 6: held Get Out of Jail Free cards. */
  jailFreeCards: JailFreeHand;
}

export type TurnPhase =
  | "awaiting-roll"
  | "animating-move"
  | "showing-card"
  | "awaiting-buy-decision"
  | "awaiting-end-turn";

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
  startedAt: number;
}

export interface Room {
  code: string;
  players: Player[];
  phase: Phase;
  createdAt: number;
  gameState: GameState | null;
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
