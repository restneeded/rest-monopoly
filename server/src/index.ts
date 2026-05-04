// Multiplayer 3D Monopoly — server entrypoint.
// Phase 5: property buying decisions, rent collection, tax tiles.
// Builds on phase 3 lobby/turn engine + phase 4 dice. In-memory rooms,
// full-state broadcast on changes. Listens on 127.0.0.1 only — nginx is the
// public face.
//
// NOTE: Player/Room/GameState types here are duplicated on the client
// (client/src/types.ts). Keep them in sync manually.

import express from "express";
import { createServer } from "http";
import { Server as SocketIOServer, Socket } from "socket.io";
import { NUM_TILES, TILES, forwardPath, isBuyable } from "./board";
import { computeRent } from "./rent";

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
}

type TurnPhase =
  | "awaiting-roll"
  | "animating-move"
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

interface GameState {
  players: GamePlayer[];
  currentTurnIdx: number;
  turnPhase: TurnPhase;
  lastRoll: [number, number] | null;
  lastMove: LastMove | null;
  /** tileIdx -> ownerSocketId. Phase 5. */
  propertyOwnership: Record<number, string>;
  /** Outstanding buy decision, if turnPhase === 'awaiting-buy-decision'. */
  pendingPurchase: PendingPurchase | null;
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
    })),
    currentTurnIdx: 0,
    turnPhase: "awaiting-roll",
    lastRoll: null,
    lastMove: null,
    propertyOwnership: {},
    pendingPurchase: null,
    startedAt: Date.now(),
  };
}

let moveSeqCounter = 0;

/**
 * Resolve a dice roll for the current player. Mutates `gs` in place and
 * returns the LastMove animation hint for the client. Phase 5: this no
 * longer decides the post-animation phase — that happens after the move
 * is reported done (handled in the end-turn endpoint).
 */
function resolveRoll(gs: GameState): LastMove {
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

/**
 * After a move animation completes, decide what happens on the landed tile.
 * Mutates `gs` (sets turnPhase, pendingPurchase, transfers money) and
 * appends to the LastMove's events array so clients see new log lines.
 *
 * Returns true if the turn is fully resolved (caller should advance turn);
 * returns false if we're now waiting on a buy decision (turnPhase=='awaiting-buy-decision').
 */
function resolveLanding(gs: GameState): boolean {
  const player = gs.players[gs.currentTurnIdx];
  const tileIdx = player.position;
  const tile = TILES[tileIdx];
  const move = gs.lastMove;
  const events = move?.events ?? [];

  // If the player ended up in jail (Go-to-Jail tile, or 3-doubles), the
  // landing is fully handled by resolveRoll. Just close the turn.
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
    const rent = computeRent(tileIdx, owner, gs.propertyOwnership, lastSum);
    if (ownerP && rent > 0) {
      player.money -= rent;
      ownerP.money += rent;
      events.push(`${player.name} paid $${rent} rent to ${ownerP.name}`);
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

  // Chance / Community Chest — placeholder for phase 6.
  if (tile.kind === "chance" || tile.kind === "community-chest") {
    events.push(`${player.name} drew a card (cards coming in phase 6)`);
    return true;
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
  // Phase 5: this is now the animation-completion signal. After the move
  // animation finishes, the server resolves the landing tile (rent / tax /
  // buy decision) and either:
  //   - closes the turn (no-op landing, owned-by-self, rent paid, tax paid,
  //     card placeholder), or
  //   - parks turnPhase at 'awaiting-buy-decision' for an unowned buyable.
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
    // Else: turnPhase is now 'awaiting-buy-decision', wait for game:buy / game:skip-buy.

    cb({ ok: true });
    broadcastRoomState(io, code);
  };

  socket.on("game:end-turn", handleEndTurn);
  socket.on("game:animation-done", handleEndTurn);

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

  socket.on("disconnect", (reason) => {
    console.log(`[socket] disconnected id=${socket.id} reason=${reason}`);
    removePlayerFromRoom(io, socket.id);
  });
});

httpServer.listen(PORT, HOST, () => {
  console.log(`[monopoly-server] phase 5 listening on http://${HOST}:${PORT}`);
});
