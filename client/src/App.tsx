// Phase 3 root component. View states: landing -> lobby -> in-game.
// In-game wires dice + token movement + turn engine; the HUD overlays
// the persistent <Canvas>.
//
// Phase 4: end-turn timer accounts for the new physics-dice phase before the
// per-tile token hop begins. DICE_PHASE_MS comes from DiceArena so the three
// places that key off the same delay (App, Tokens, dice arena itself) stay
// in lockstep.

import { useEffect, useMemo, useRef, useState } from "react";
import { getSocket } from "./socket";
import { Landing } from "./Landing";
import { Lobby } from "./Lobby";
import { GameCanvas } from "./Scene";
import { DICE_PHASE_MS } from "./DiceArena";
import { DicePanel, EventLog, PlayerStrip } from "./HUD";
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
  const [rolling, setRolling] = useState(false);

  const initialName = loadInitialName();
  const initialColor = loadInitialColor();

  // Track the seq number of the most recent move we've already
  // signaled "animation done" for, so we don't double-emit.
  const ackedSeqRef = useRef<number | null>(null);

  // Active-player timer: drive `game:end-turn` from a setTimeout matching the
  // animation duration, decoupled from R3F's useFrame so the turn engine
  // progresses even if the tab is hidden / WebGL is paused.
  //
  // Phase 4: the visual sequence is DICE_PHASE_MS (dice physics + snap + hold)
  // followed by path.length * HOP_MS (per-tile hops). End-turn fires after both.
  const lastMoveSeq = room?.gameState?.lastMove?.seq ?? null;
  useEffect(() => {
    const gs = room?.gameState;
    const move = gs?.lastMove;
    if (!gs || !move) return;
    const active = gs.players[gs.currentTurnIdx];
    if (!active || active.socketId !== selfId) return;
    if (ackedSeqRef.current === move.seq) return;
    if (gs.turnPhase !== "animating-move") return;

    const HOP_MS = 150;
    const moverPresent = gs.players.some(
      (p) => p.socketId === move.playerSocketId && !p.disconnected,
    );
    const delayMs = !moverPresent
      ? 0
      : DICE_PHASE_MS + move.path.length * HOP_MS + 60;

    const seq = move.seq;
    const t = window.setTimeout(() => {
      if (ackedSeqRef.current === seq) return;
      ackedSeqRef.current = seq;
      getSocket().emit("game:end-turn", {}, (ack: Ack) => {
        if (!ack?.ok) {
          ackedSeqRef.current = null;
          setError(ack?.error ?? "End-turn failed");
        }
      });
    }, delayMs);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastMoveSeq, selfId]);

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

  // When a brand-new lastMove arrives we reset rolling so the button stops spinning.
  useEffect(() => {
    if (room?.gameState?.lastMove) setRolling(false);
  }, [room?.gameState?.lastMove?.seq]);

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

  const onRoll = () => {
    setError(null);
    setRolling(true);
    getSocket().emit("game:roll", {}, (ack: Ack) => {
      if (!ack?.ok) {
        setRolling(false);
        setError(ack?.error ?? "Could not roll");
      }
      // success: rolling stays true until the next state arrives with lastMove
    });
  };

  // The R3F Tokens component still fires onMoveComplete from its useFrame
  // visual hop, but the authoritative end-turn timer lives above (in pure
  // React) so it works regardless of whether the canvas is rendering.
  const onMoveComplete = (_seq: number) => {
    // No-op (kept so the Tokens component prop interface stays clean).
  };

  const inGameLog = useMemo(() => room?.gameState?.lastMove?.events ?? [], [room?.gameState?.lastMove?.seq]);

  return (
    <>
      <GameCanvas
        view={view === "in-game" ? "in-game" : "lobby"}
        gameState={view === "in-game" ? room?.gameState ?? null : null}
        onMoveComplete={onMoveComplete}
      />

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

      {view === "in-game" && room && room.gameState && (
        <>
          <div className="game-code-corner">
            <span style={{ color: "#8a9ab0", fontSize: 12 }}>code</span>{" "}
            <span className="mono" style={{ fontSize: 16 }}>{room.code}</span>
            <button className="btn btn-ghost" onClick={onLeave} style={{ marginLeft: 12 }}>Leave</button>
          </div>

          <PlayerStrip
            players={room.gameState.players}
            lobbyPlayers={room.players}
            currentTurnIdx={room.gameState.currentTurnIdx}
            selfId={selfId}
          />

          <DicePanel
            gameState={room.gameState}
            selfId={selfId}
            onRoll={onRoll}
            rolling={rolling}
          />

          <EventLog events={inGameLog} />

          {error && (
            <div className="game-error">{error}</div>
          )}
        </>
      )}
    </>
  );
}
