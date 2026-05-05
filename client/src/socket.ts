// Socket.IO singleton with FORCED websocket transport (no polling).
// Phase 1 verification showed the default upgrade-from-polling path was sticky.

import { io, type Socket } from "socket.io-client";

let _socket: Socket | null = null;

export function getSocket(): Socket {
  if (_socket) return _socket;
  _socket = io({
    path: "/socket.io",
    transports: ["websocket"],
    upgrade: false,
    reconnection: true,
  });
  // Phase 7: expose for debug-endpoint browser tests. Server gates the
  // actual debug:* events on NODE_ENV !== 'production'.
  try {
    (window as unknown as { __monopolySocket?: Socket }).__monopolySocket = _socket;
  } catch { /* ignore */ }
  return _socket;
}

// ---- Phase 40: rejoin session persistence --------------------------------
//
// We store at most one active room session per browser. Stash it under a
// single localStorage key so a hard refresh (or accidental tab close) can
// replay `lobby:rejoin` on boot. The server identifies the slot by
// (roomCode, playerId); the client also caches name+piece for a graceful
// landing-screen fallback if the rejoin fails (slot forfeited / room dead).

const SESSION_LS_KEY = "monopoly:rejoin";

export interface RejoinSession {
  roomCode: string;
  playerId: string;
}

export function loadSession(): RejoinSession | null {
  try {
    const raw = localStorage.getItem(SESSION_LS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RejoinSession>;
    if (typeof parsed?.roomCode !== "string") return null;
    if (typeof parsed?.playerId !== "string") return null;
    if (!parsed.roomCode || !parsed.playerId) return null;
    return { roomCode: parsed.roomCode, playerId: parsed.playerId };
  } catch {
    return null;
  }
}

export function saveSession(s: RejoinSession): void {
  try {
    localStorage.setItem(SESSION_LS_KEY, JSON.stringify(s));
  } catch {
    /* localStorage may be disabled in some browsers; rejoin will simply not work */
  }
}

export function clearSession(): void {
  try {
    localStorage.removeItem(SESSION_LS_KEY);
  } catch {
    /* ignore */
  }
}
