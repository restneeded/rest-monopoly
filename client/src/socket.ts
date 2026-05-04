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
