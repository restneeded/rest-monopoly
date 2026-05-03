// Multiplayer 3D Monopoly — server entrypoint.
// Phase 1: stub. /healthz over HTTP, ping/pong echo over Socket.IO.
// Listens on 127.0.0.1 only — nginx is the public face.

import express from "express";
import { createServer } from "http";
import { Server as SocketIOServer } from "socket.io";

const PORT = Number(process.env.PORT ?? 4101);
const HOST = "127.0.0.1";

const app = express();

app.get("/healthz", (_req, res) => {
  res.status(200).json({ ok: true });
});

const httpServer = createServer(app);

const io = new SocketIOServer(httpServer, {
  // Same-origin only — nginx terminates TLS and proxies.
  cors: { origin: false },
});

io.on("connection", (socket) => {
  console.log(`[socket] connected id=${socket.id} addr=${socket.handshake.address}`);

  socket.on("ping", () => {
    socket.emit("pong", { t: Date.now() });
  });

  socket.on("disconnect", (reason) => {
    console.log(`[socket] disconnected id=${socket.id} reason=${reason}`);
  });
});

httpServer.listen(PORT, HOST, () => {
  console.log(`[monopoly-server] listening on http://${HOST}:${PORT}`);
});
