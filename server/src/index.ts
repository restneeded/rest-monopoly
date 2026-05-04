// Multiplayer 3D Monopoly — server entrypoint.
// Phase 2: lobby + game-room logic. In-memory rooms, full-state broadcast on changes.
// Listens on 127.0.0.1 only — nginx is the public face.
//
// NOTE: Player/Room types here are duplicated on the client (client/src/types.ts).
// Keep them in sync manually. We'll extract a shared package once it gets painful.

import express from "express";
import { createServer } from "http";
import { Server as SocketIOServer, Socket } from "socket.io";

const PORT = Number(process.env.PORT ?? 4101);
const HOST = "127.0.0.1";

// ---- Types (keep in sync with client/src/types.ts) ----

type Phase = "lobby" | "in-game";

interface Player {
  socketId: string;
  name: string;
  color: string;
  isHost: boolean;
}

interface Room {
  code: string;
  players: Player[];
  phase: Phase;
  createdAt: number;
}

// ---- Config ----

const VALID_COLORS = new Set([
  "#e74c3c", // red
  "#3498db", // blue
  "#2ecc71", // green
  "#f1c40f", // yellow
  "#e67e22", // orange
  "#9b59b6", // purple
  "#1abc9c", // cyan
  "#fd79a8", // pink
]);

const NAME_MAX = 16;
const CODE_LEN = 6;
// A-Z + 2-9, skipping I, L, O, 0, 1 to avoid look-alikes.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

// ---- State ----

const rooms = new Map<string, Room>();
// socketId -> roomCode (fast lookup on disconnect)
const playerSockets = new Map<string, string>();

// ---- Helpers ----

function genCode(): string {
  // Try until non-collision. With 31^6 = ~887M combos, collisions are vanishingly rare.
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
  // Strip control chars + trim + cap length.
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\x00-\x1F\x7F]/g, "").trim().slice(0, NAME_MAX);
  if (!cleaned) return null;
  return cleaned;
}

function validColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  return VALID_COLORS.has(raw) ? raw : null;
}

function broadcastRoomState(io: SocketIOServer, code: string) {
  const room = rooms.get(code);
  if (!room) return;
  io.to(code).emit("lobby:state", { room });
}

function removePlayerFromRoom(io: SocketIOServer, socketId: string) {
  const code = playerSockets.get(socketId);
  if (!code) return;
  playerSockets.delete(socketId);

  const room = rooms.get(code);
  if (!room) return;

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

// ---- HTTP + Socket.IO ----

const app = express();

app.get("/healthz", (_req, res) => {
  res.status(200).json({ ok: true, rooms: rooms.size });
});

const httpServer = createServer(app);

const io = new SocketIOServer(httpServer, {
  cors: { origin: false },
  // Allow both polling and websocket so the client can choose; modern clients
  // (and ours, post-phase-2) request websocket directly.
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

    // If this socket was already in a room, leave first.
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
    };
    rooms.set(code, room);
    playerSockets.set(socket.id, code);
    socket.join(code);
    console.log(`[room] created code=${code} host=${name}`);
    ack({ ok: true, code, room });
    // Broadcast (only the host is in the room, but be consistent).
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

    // Leave previous room if any.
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

    const me = room.players.find((p) => p.socketId === socket.id);
    if (!me) return ack({ ok: false, error: "Not in room" });

    if (me.color === color) return ack({ ok: true }); // no-op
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
    console.log(`[room] started code=${code}`);
    cb({ ok: true });
    broadcastRoomState(io, code);
  });

  socket.on("disconnect", (reason) => {
    console.log(`[socket] disconnected id=${socket.id} reason=${reason}`);
    removePlayerFromRoom(io, socket.id);
  });
});

httpServer.listen(PORT, HOST, () => {
  console.log(`[monopoly-server] phase 2 listening on http://${HOST}:${PORT}`);
});
