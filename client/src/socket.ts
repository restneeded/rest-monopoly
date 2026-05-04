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
  return _socket;
}
