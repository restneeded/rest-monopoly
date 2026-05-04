// Phase 2 root component. View states: landing -> lobby -> in-game.
// Refresh kicks back to landing (reconnect-into-room is deferred).

import { useEffect, useState } from "react";
import { getSocket } from "./socket";
import { Landing } from "./Landing";
import { Lobby } from "./Lobby";
import { GameCanvas } from "./Scene";
import type { Ack, Room } from "./types";
import { TOKEN_COLORS } from "./types";

type View = "landing" | "lobby" | "in-game";

const LS_NAME = "monopoly:name";
const LS_COLOR = "monopoly:color";

function loadInitialName(): string {
  try {
    return (localStorage.getItem(LS_NAME) ?? "").slice(0, 16);
  } catch {
    return "";
  }
}
function loadInitialColor(): string {
  try {
    const v = localStorage.getItem(LS_COLOR);
    if (v && (TOKEN_COLORS as readonly string[]).includes(v)) return v;
  } catch { /* ignore */ }
  return TOKEN_COLORS[0];
}

export default function App() {
  const [view, setView] = useState<View>("landing");
  const [room, setRoom] = useState<Room | null>(null);
  const [selfId, setSelfId] = useState<string>("");
  const [connected, setConnected] = useState(false);
  const [transport, setTransport] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const initialName = loadInitialName();
  const initialColor = loadInitialColor();

  // Wire socket once.
  useEffect(() => {
    const socket = getSocket();
    const onConnect = () => {
      setConnected(true);
      setSelfId(socket.id ?? "");
      const t = socket.io?.engine?.transport?.name ?? "";
      setTransport(t);
    };
    const onDisconnect = () => {
      setConnected(false);
      setTransport("");
    };
    const onState = (payload: { room: Room }) => {
      setRoom(payload.room);
      if (payload.room.phase === "in-game") setView("in-game");
      else setView("lobby");
    };

    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("lobby:state", onState);

    if (socket.connected) onConnect();

    return () => {
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("lobby:state", onState);
    };
  }, []);

  const persistIdentity = (name: string, color: string) => {
    try {
      localStorage.setItem(LS_NAME, name);
      localStorage.setItem(LS_COLOR, color);
    } catch { /* ignore */ }
  };

  const onCreate = (name: string, color: string) => {
    setBusy(true);
    setError(null);
    persistIdentity(name, color);
    getSocket().emit("lobby:create", { name, color }, (ack: Ack<{ code: string; room: Room }>) => {
      setBusy(false);
      if (!ack?.ok) {
        setError(ack?.error ?? "Failed to create room");
        return;
      }
      setRoom(ack.room);
      setView("lobby");
    });
  };

  const onJoin = (code: string, name: string, color: string) => {
    setBusy(true);
    setError(null);
    persistIdentity(name, color);
    getSocket().emit("lobby:join", { code: code.toUpperCase(), name, color }, (ack: Ack<{ room: Room }>) => {
      setBusy(false);
      if (!ack?.ok) {
        setError(ack?.error ?? "Failed to join");
        return;
      }
      setRoom(ack.room);
      setView("lobby");
    });
  };

  const onChangeColor = (color: string) => {
    setError(null);
    getSocket().emit("lobby:change-color", { color }, (ack: Ack) => {
      if (!ack?.ok) setError(ack?.error ?? "Could not change color");
      else persistIdentity(initialName, color);
    });
  };

  const onStart = () => {
    setError(null);
    setBusy(true);
    getSocket().emit("lobby:start", {}, (ack: Ack) => {
      setBusy(false);
      if (!ack?.ok) setError(ack?.error ?? "Could not start game");
    });
  };

  const onLeave = () => {
    setBusy(true);
    getSocket().emit("lobby:leave", {}, () => {
      setBusy(false);
      setRoom(null);
      setError(null);
      setView("landing");
    });
  };

  return (
    <>
      <GameCanvas view={view === "in-game" ? "in-game" : "lobby"} />

      <div className="status-pill">
        <span className={`led ${connected ? "led-on" : "led-off"}`} />
        {connected ? `connected · ${transport || "ws"}` : "connecting…"}
      </div>

      {view === "landing" && (
        <div className="overlay">
          <Landing
            initialName={initialName}
            initialColor={initialColor}
            busy={busy || !connected}
            error={error}
            onCreate={onCreate}
            onJoin={onJoin}
          />
        </div>
      )}

      {view === "lobby" && room && (
        <div className="overlay">
          <Lobby
            room={room}
            selfId={selfId}
            busy={busy}
            error={error}
            onChangeColor={onChangeColor}
            onStart={onStart}
            onLeave={onLeave}
          />
        </div>
      )}

      {view === "in-game" && room && (
        <>
          <div className="game-code-corner">
            <span style={{ color: "#8a9ab0", fontSize: 12 }}>code</span>{" "}
            <span className="mono" style={{ fontSize: 16 }}>{room.code}</span>
          </div>
          <div className="hero">
            <h1 style={{ margin: 0 }}>🎲 Game started</h1>
            <p style={{ margin: "8px 0 0", color: "#8a9ab0" }}>
              Phase 3 will bring the actual board.
            </p>
            <button className="btn btn-ghost" style={{ marginTop: 18 }} onClick={onLeave}>
              Leave
            </button>
          </div>
        </>
      )}
    </>
  );
}
