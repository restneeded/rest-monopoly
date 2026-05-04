// Phase 5 root component. View states: landing -> lobby -> in-game.
// In-game wires dice + token movement + turn engine + property buying & rent.
//
// Phase 5 changes vs phase 4:
//   - The client still auto-emits `game:end-turn` after the dice+hop animation
//     completes. The server treats that as the animation-done signal. If the
//     landed tile is unowned-buyable, server parks turnPhase at
//     'awaiting-buy-decision' and returns a pendingPurchase. The active player
//     sees a Buy modal; non-active players see "X is deciding…" in the HUD.
//   - Money/ownership flash animations are derived from gameState diffs between
//     broadcasts.

import { useEffect, useMemo, useRef, useState } from "react";
import { getSocket } from "./socket";
import { Landing } from "./Landing";
import { Lobby } from "./Lobby";
import { GameCanvas } from "./Scene";
import { DICE_PHASE_MS } from "./DiceArena";
import { BuyModal, DicePanel, EventLog, PlayerStrip } from "./HUD";
import type { Ack, GamePlayer, Room } from "./types";
import { TILES } from "./board";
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

function tileNameForIdx(i: number): string {
  return TILES[i]?.name ?? `Tile ${i}`;
}

function labelForDelta(p: GamePlayer, delta: number, events: string[]): string {
  const myLines = events.filter((e) => e.includes(p.name));
  if (delta > 0) return `+$${delta}`;
  const neg = -delta;
  const taxLine = myLines.find((e) => e.includes("Tax"));
  if (taxLine) {
    if (taxLine.includes("Income")) return `-$${neg} Income Tax`;
    if (taxLine.includes("Luxury")) return `-$${neg} Luxury Tax`;
  }
  if (myLines.find((e) => e.includes("rent"))) return `-$${neg} rent`;
  if (myLines.find((e) => e.includes("bought"))) return `-$${neg}`;
  return `-$${neg}`;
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

  // Pulse state per socketId — incrementing "key" forces a re-trigger.
  const [moneyPulses, setMoneyPulses] = useState<Record<string, { delta: number; key: number; label: string }>>({});

  const initialName = loadInitialName();
  const initialColor = loadInitialColor();

  const ackedSeqRef = useRef<number | null>(null);
  const prevMoneyRef = useRef<Record<string, number>>({});

  // Money diff detection across broadcasts for flash animations.
  useEffect(() => {
    const gs = room?.gameState;
    if (!gs) {
      prevMoneyRef.current = {};
      return;
    }
    const prev = prevMoneyRef.current;
    const updates: Record<string, { delta: number; key: number; label: string }> = {};
    let any = false;
    const events = gs.lastMove?.events ?? [];
    for (const p of gs.players) {
      const before = prev[p.socketId];
      if (before !== undefined && before !== p.money) {
        const delta = p.money - before;
        updates[p.socketId] = {
          delta,
          key: Date.now() + Math.random(),
          label: labelForDelta(p, delta, events),
        };
        any = true;
      }
      prev[p.socketId] = p.money;
    }
    if (any) setMoneyPulses((m) => ({ ...m, ...updates }));
  }, [room?.gameState]);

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
    });
  };

  const onBuy = () => {
    setError(null);
    getSocket().emit("game:buy", {}, (ack: Ack) => {
      if (!ack?.ok) setError(ack?.error ?? "Could not buy");
    });
  };

  const onSkipBuy = () => {
    setError(null);
    getSocket().emit("game:skip-buy", {}, (ack: Ack) => {
      if (!ack?.ok) setError(ack?.error ?? "Could not skip");
    });
  };

  const onMoveComplete = (_seq: number) => {};

  const inGameLog = useMemo(() => room?.gameState?.lastMove?.events ?? [], [room?.gameState?.lastMove?.seq, room?.gameState?.lastMove?.events?.length]);

  const gs = room?.gameState ?? null;
  const isMyDecision =
    gs &&
    gs.turnPhase === "awaiting-buy-decision" &&
    gs.pendingPurchase != null &&
    gs.players[gs.currentTurnIdx]?.socketId === selfId;

  const otherDeciding =
    gs &&
    gs.turnPhase === "awaiting-buy-decision" &&
    gs.pendingPurchase != null &&
    gs.players[gs.currentTurnIdx]?.socketId !== selfId
      ? gs.players[gs.currentTurnIdx]
      : null;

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
            ownership={room.gameState.propertyOwnership}
            moneyPulses={moneyPulses}
          />

          <DicePanel
            gameState={room.gameState}
            selfId={selfId}
            onRoll={onRoll}
            rolling={rolling}
          />

          <EventLog events={inGameLog} />

          {isMyDecision && gs?.pendingPurchase && (
            <BuyModal
              tileIdx={gs.pendingPurchase.tileIdx}
              price={gs.pendingPurchase.price}
              myMoney={gs.players[gs.currentTurnIdx].money}
              onBuy={onBuy}
              onSkip={onSkipBuy}
            />
          )}

          {otherDeciding && gs?.pendingPurchase && (
            <div className="other-deciding">
              <span className="dot" style={{ background: otherDeciding.color }} />
              {otherDeciding.name} is deciding whether to buy{" "}
              <strong>{tileNameForIdx(gs.pendingPurchase.tileIdx)}</strong>…
            </div>
          )}

          {error && (
            <div className="game-error">{error}</div>
          )}
        </>
      )}
    </>
  );
}
