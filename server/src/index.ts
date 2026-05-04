// Multiplayer 3D Monopoly — server entrypoint.
// Phase 6: Chance + Community Chest decks.
//   - Two ordered decks (server/src/cards.ts) shuffled at game start.
//   - Landing on a chance/CC tile sets turnPhase='showing-card' and broadcasts
//     `lastCardDrawn`. After the client acks (or the safety timer fires) the
//     server applies the effect, possibly triggering a follow-up move (which
//     re-enters the same animation/landing pipeline once, with a recursion
//     guard so card-driven moves don't draw further cards from the same pile).
//   - Get-Out-of-Jail-Free cards are held in player state until used; the use
//     endpoint returns the card to the bottom of the matching discard pile.
//
// NOTE: Player/Room/GameState types here are duplicated on the client
// (client/src/types.ts). Keep them in sync manually.

import express from "express";
import { createServer } from "http";
import { Server as SocketIOServer, Socket } from "socket.io";
import { NUM_TILES, TILES, forwardPath, isBuyable, colorGroupTiles, type ColorGroup } from "./board";
import { computeRent } from "./rent";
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

interface Player {
  socketId: string;
  name: string;
  color: string;
  isHost: boolean;
  // Set when the underlying socket disconnects mid-game. Phase 3 has no rejoin.
  disconnected?: boolean;
}

interface JailFreeHand {
  chance: number;
  cc: number;
}

interface GamePlayer {
  socketId: string;
  name: string;
  color: string;
  position: number;
  money: number;
  inJail: boolean;
  jailTurns: number;
  doublesInARow: number;
  disconnected: boolean;
  jailFreeCards: JailFreeHand;
}

type TurnPhase =
  | "awaiting-roll"
  | "animating-move"
  | "showing-card"
  | "awaiting-buy-decision"
  | "awaiting-end-turn";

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
interface BuildingState {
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
  startedAt: number;
}

interface Room {
  code: string;
  players: Player[];
  phase: Phase;
  createdAt: number;
  gameState: GameState | null;
}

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
  io.to(code).emit("lobby:state", { room });
}

function findActivePlayerSocketId(gs: GameState): string | null {
  const p = gs.players[gs.currentTurnIdx];
  return p ? p.socketId : null;
}

function nextActivePlayerIdx(gs: GameState, fromIdx: number): number {
  // Advance past any disconnected slots. If all are disconnected, return fromIdx unchanged.
  const n = gs.players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (fromIdx + step) % n;
    if (!gs.players[idx].disconnected) return idx;
  }
  return fromIdx;
}

function initGameState(players: Player[]): GameState {
  return {
    players: players.map((p) => ({
      socketId: p.socketId,
      name: p.name,
      color: p.color,
      position: 0,
      money: STARTING_MONEY,
      inJail: false,
      jailTurns: 0,
      doublesInARow: 0,
      disconnected: false,
      jailFreeCards: { chance: 0, cc: 0 },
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
    startedAt: Date.now(),
  };
}

let moveSeqCounter = 0;
let cardSeqCounter = 0;

/**
 * Resolve a dice roll for the current player. Mutates `gs` in place and
 * returns the LastMove animation hint for the client.
 */
function resolveRoll(gs: GameState): LastMove {
  // Fresh roll → cardResolutionInProgress is reset; next chance/CC tile draws.
  gs.cardResolutionInProgress = false;
  gs.cardRentOverride = null;

  const player = gs.players[gs.currentTurnIdx];
  const d1 = rollD6();
  const d2 = rollD6();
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
      return makeMove(player, d1, d2, isDoubles, path, false, passedGo, events);
    }

    // Failed to roll doubles.
    player.jailTurns += 1;
    if (player.jailTurns >= MAX_JAIL_TURNS) {
      // Auto-pay $50, exit jail, move per dice.
      player.money -= JAIL_FINE;
      player.inJail = false;
      player.jailTurns = 0;
      events.push(`${player.name} paid $${JAIL_FINE} (3rd failed jail roll) and is out`);
      const newPos = (player.position + total) % NUM_TILES;
      const path = forwardPath(player.position, newPos);
      const passedGo = newPos < player.position;
      if (passedGo) {
        player.money += PASS_GO_AWARD;
        events.push(`${player.name} passed GO, collected $${PASS_GO_AWARD}`);
      }
      player.position = newPos;
      events.push(`${player.name} landed on ${TILES[newPos].name}`);
      return makeMove(player, d1, d2, isDoubles, path, false, passedGo, events);
    }

    // Still in jail, no movement. Empty path.
    events.push(`${player.name} stays in jail (${player.jailTurns}/${MAX_JAIL_TURNS} attempts)`);
    return makeMove(player, d1, d2, isDoubles, [], false, false, events);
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
    return makeMove(player, d1, d2, isDoubles, path, true, false, events);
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
    return makeMove(player, d1, d2, isDoubles, path, true, passedGo, events);
  }

  events.push(`${player.name} landed on ${TILES[newPos].name}`);

  if (isDoubles) {
    player.doublesInARow += 1;
    events.push(`${player.name} rolled doubles — gets another turn`);
  } else {
    player.doublesInARow = 0;
  }

  return makeMove(player, d1, d2, isDoubles, path, false, passedGo, events);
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
function applyCurrentCardEffect(gs: GameState): boolean {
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
      player.money -= effect.amount;
      events.push(`${player.name} paid $${effect.amount} to the bank`);
      break;
    }
    case "receive-bank": {
      player.money += effect.amount;
      events.push(`${player.name} received $${effect.amount} from the bank`);
      break;
    }
    case "pay-each": {
      let total = 0;
      for (const other of gs.players) {
        if (other.socketId === player.socketId) continue;
        if (other.disconnected) continue;
        other.money += effect.amount;
        total += effect.amount;
      }
      player.money -= total;
      events.push(`${player.name} paid $${effect.amount} to each player ($${total} total)`);
      break;
    }
    case "receive-each": {
      let total = 0;
      for (const other of gs.players) {
        if (other.socketId === player.socketId) continue;
        if (other.disconnected) continue;
        other.money -= effect.amount;
        total += effect.amount;
      }
      player.money += total;
      events.push(`${player.name} collected $${effect.amount} from each player ($${total} total)`);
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
        player.money -= owed;
        events.push(`${player.name} paid $${owed} for repairs (${houses} houses, ${hotels} hotels)`);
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
function resolveLanding(gs: GameState): boolean {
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
      player.money -= rent;
      ownerP.money += rent;
      const tag = ovr ? " (card)" : "";
      events.push(`${player.name} paid $${rent} rent to ${ownerP.name}${tag}`);
    }
    return true;
  }

  // Tax tiles
  if (tile.kind === "tax") {
    if (tileIdx === 4) {
      player.money -= INCOME_TAX;
      events.push(`${player.name} paid $${INCOME_TAX} Income Tax`);
    } else if (tileIdx === 38) {
      player.money -= LUXURY_TAX;
      events.push(`${player.name} paid $${LUXURY_TAX} Luxury Tax`);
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
    // Mid-game: keep the slot, mark disconnected, do NOT remove from players[].
    const lobbyP = room.players.find((p) => p.socketId === socketId);
    if (lobbyP) lobbyP.disconnected = true;
    const gp = room.gameState.players.find((p) => p.socketId === socketId);
    if (gp) gp.disconnected = true;

    // If the disconnected player was the active turn, advance.
    const currentIdx = room.gameState.currentTurnIdx;
    if (
      room.gameState.players[currentIdx]?.socketId === socketId
    ) {
      const nextIdx = nextActivePlayerIdx(room.gameState, currentIdx);
      if (nextIdx !== currentIdx) {
        room.gameState.currentTurnIdx = nextIdx;
        room.gameState.turnPhase = "awaiting-roll";
        room.gameState.pendingPurchase = null;
        room.gameState.lastCardDrawn = null;
        room.gameState.cardResolutionInProgress = false;
        room.gameState.cardRentOverride = null;
        room.gameState.players[nextIdx].doublesInARow = 0;
      }
    }

    console.log(`[room] in-game disconnect code=${code} socketId=${socketId}`);
    broadcastRoomState(io, code);

    // If everyone's disconnected, drop the room.
    if (room.players.every((p) => p.disconnected)) {
      rooms.delete(code);
      console.log(`[room] deleted code=${code} (all disconnected)`);
    }
    return;
  }

  // Lobby-phase disconnect: original behavior.
  const idx = room.players.findIndex((p) => p.socketId === socketId);
  if (idx === -1) return;

  const wasHost = room.players[idx].isHost;
  room.players.splice(idx, 1);

  if (room.players.length === 0) {
    rooms.delete(code);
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
// finalize turns.
function finalizeTurn(gs: GameState) {
  const player = gs.players[gs.currentTurnIdx];
  const wasDoubles = !!gs.lastMove?.isDoubles;
  const stillHasTurn =
    wasDoubles &&
    !player.inJail &&
    player.doublesInARow >= 1 &&
    player.doublesInARow < 3;

  gs.pendingPurchase = null;
  gs.lastMove = null;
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
    const color = validColor(payload?.color);
    if (!name) return ack({ ok: false, error: "Invalid name" });
    if (!color) return ack({ ok: false, error: "Invalid color" });

    if (playerSockets.has(socket.id)) {
      removePlayerFromRoom(io, socket.id);
      const prev = playerSockets.get(socket.id);
      if (prev) socket.leave(prev);
    }

    const code = genCode();
    const room: Room = {
      code,
      players: [{ socketId: socket.id, name, color, isHost: true }],
      phase: "lobby",
      createdAt: Date.now(),
      gameState: null,
    };
    rooms.set(code, room);
    playerSockets.set(socket.id, code);
    socket.join(code);
    console.log(`[room] created code=${code} host=${name}`);
    ack({ ok: true, code, room });
    broadcastRoomState(io, code);
  });

  // -------- lobby:join --------
  socket.on("lobby:join", (payload, ack) => {
    if (typeof ack !== "function") return;
    const codeRaw = typeof payload?.code === "string" ? payload.code.toUpperCase().trim() : "";
    const name = sanitizeName(payload?.name);
    const color = validColor(payload?.color);
    if (!name) return ack({ ok: false, error: "Invalid name" });
    if (!color) return ack({ ok: false, error: "Invalid color" });
    if (!codeRaw) return ack({ ok: false, error: "Invalid code" });

    const room = rooms.get(codeRaw);
    if (!room) return ack({ ok: false, error: "Room not found" });
    if (room.phase !== "lobby") return ack({ ok: false, error: "Game already started" });
    if (room.players.some((p) => p.color === color)) {
      return ack({ ok: false, error: "Color taken" });
    }

    if (playerSockets.has(socket.id)) {
      removePlayerFromRoom(io, socket.id);
      const prev = playerSockets.get(socket.id);
      if (prev) socket.leave(prev);
    }

    room.players.push({ socketId: socket.id, name, color, isHost: false });
    playerSockets.set(socket.id, codeRaw);
    socket.join(codeRaw);
    console.log(`[room] joined code=${codeRaw} name=${name}`);
    ack({ ok: true, room });
    broadcastRoomState(io, codeRaw);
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

    const move = resolveRoll(gs);
    gs.lastMove = move;
    gs.turnPhase = "animating-move";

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

    const turnDone = resolveLanding(gs);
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

    const turnDone = applyCurrentCardEffect(gs);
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

  // -------- DEBUG: force position (dev only) --------
  // Useful for exercising card-tile landings during browser smoke tests.
  // Disabled in production.
  if (process.env.NODE_ENV !== "production") {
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
  }

  socket.on("disconnect", (reason) => {
    console.log(`[socket] disconnected id=${socket.id} reason=${reason}`);
    removePlayerFromRoom(io, socket.id);
  });
});

if (require.main === module) {
  httpServer.listen(PORT, HOST, () => {
    console.log(`[monopoly-server] phase 6 listening on http://${HOST}:${PORT}`);
  });
}

// Exports for unit tests (cards.test.ts).
export {
  initGameState,
  applyCurrentCardEffect,
  beginCardDraw,
  drawCard,
  discardCard,
  resolveLanding,
  finalizeTurn,
};
export type { GameState, GamePlayer, TurnPhase };
