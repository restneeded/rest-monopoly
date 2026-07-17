import { Sfx, initAudioEventBridge } from "./Sfx";
// Phase 45: semantic audio events — the state differ below emits onto this
// bus; Sfx.ts's routing table decides what (if anything) actually plays.
import { audioEvents } from "./AudioEvents";
// Phase 31: Ambient bus removed — Phase 23 soundscape was deleted entirely.
import { TokenChip } from "./PlayerIdentity";
import { pieceName, isPieceId, PIECE_COLOR, PIECE_ORDER, type PieceId } from "./tokens";
// Phase 30: post-settle dice readout — slim glass pill at top-center.
import { DiceRollBanner } from "./DiceRollBanner";
// Phase 13 root component. View states: landing -> lobby -> in-game.
// HUD reorganized: top-row player cards, big bottom action bar with
// integrated Roll/Trade/Wait, right-rail My Properties, left-bottom event log.
//
// Phase 13 changes:
//   - HOP_MS imported from ./Tokens (single source of truth — was 150 here,
//     220 in Tokens, causing end-turn timer to drift).
//   - MyPropertiesPanel rendered as right rail.
//   - DicePanel hosts the Trade button (replaces the floating top-right one).
//   - SimpleTradeModal replaces TradeModal.

import { useEffect, useMemo, useRef, useState, lazy, Suspense } from "react";
// Phase 40: rejoin session helpers persist roomCode+playerId across hard
// refresh so a flaky network or accidental close doesn't drop the slot.
import { getSocket, loadSession, saveSession, clearSession } from "./socket";
import { Landing } from "./Landing";
import { Lobby } from "./Lobby";
import { requestPractice } from "./duelPractice";
import { getDicePhaseMs } from "./anim";
import { HOP_MS } from "./anim";
import {
  BuyModal, CardModal, DicePanel, EventLog, PlayerStrip,
  MyPropertiesPanel,
  SimpleTradeModal, IncomingTradeModal, OutgoingTradeIndicator,
  PendingPaymentModal, OtherSettlingIndicator,
  // Phase 42: AFK auto-action self-banner.
  AfkSelfBanner,
} from "./HUD";
import { isWinSimEnabled, getSimRoom } from "./winSim";
// Phase 50b: IS_MOBILE is a tiny module-load const (perf.ts, no three). The
// MobileShell component itself is LAZY (below) — it pulls the three-based
// day/night + cinematic toggles, which must stay out of the landing entry
// chunk (Phase 46.1 bundle-split; see monopoly-vps-topology memory).
import { IS_MOBILE } from "./perf";
import { useChat, useAchievements, type PlayerStats } from "./Phase15Panels";
// Phase 34: payment-received toasts (rent, GO, card payouts, trade in).
import { usePaymentToasts, PaymentReceivedToasts } from "./PaymentToasts";
import type { Ack, GamePhaseState, GamePlayer, Room, TradeBundle } from "./types";
import { TILES } from "./board";

// Phase 27: lazy-load heavy 3D + celebration code.
//   - GameCanvas pulls in three / @react-three/fiber / drei / rapier and the
//     canvas-rendered tile textures. The landing + lobby don't need any of it.
//   - WinCelebration pulls the 5-act orchestrator + scoreboard reveal —
//     only needed once per session, on win.
//   - The Phase15Panels chat / stats / toast UI doesn't run until the player
//     joins a game; we lazy-load the runtime panels but keep the type/hook
//     imports static (above) so React state lives in the always-loaded App.
const GameCanvas = lazy(() => import("./Scene").then((m) => ({ default: m.GameCanvas })));
const WinCelebration = lazy(() => import("./WinCelebration").then((m) => ({ default: m.WinCelebration })));
const ChatPanel = lazy(() => import("./Phase15Panels").then((m) => ({ default: m.ChatPanel })));
// Phase 34: StatsPanel removed from HUD entirely (toggle + rail). The
// PlayerStats data still flows to WinCelebration's scoreboard reveal.
const AchievementToasts = lazy(() => import("./Phase15Panels").then((m) => ({ default: m.AchievementToasts })));
const MoneyFlow = lazy(() => import("./MoneyFlow").then((m) => ({ default: m.MoneyFlow })));
// Phase 29: HudControlsCluster groups the SFX/Cinematic/DayNight/HudCompact
// pills + Layout-Reset into one draggable cluster. GameCodeCorner extracts the
// room-code chip into its own draggable panel.
// Phase 46.1: these (plus HudTintBridge) import DayNightCycle → three +
// @react-three/fiber, so they're lazy like the rest of the in-game stack —
// otherwise vendor-three/vendor-r3f land back on the landing entry.
const HudTintBridge = lazy(() => import("./HudTintBridge").then((m) => ({ default: m.HudTintBridge })));
const HudControlsCluster = lazy(() => import("./HudControls").then((m) => ({ default: m.HudControlsCluster })));
const GameCodeCorner = lazy(() => import("./HudControls").then((m) => ({ default: m.GameCodeCorner })));
const FreeParkingPotPill = lazy(() => import("./HudControls").then((m) => ({ default: m.FreeParkingPotPill })));
// Phase 50b: lazy for the same reason — MobileShell pulls DayNightCycle +
// CameraDirector (three/r3f) via its menu toggles. Only mounts in-game.
const MobileShell = lazy(() => import("./MobileShell").then((m) => ({ default: m.MobileShell })));
// Phase 55b: the Rent Gulag duel layer. Lazy (it lazy-loads the three-based
// DuelScene one level deeper, so three stays off the landing entry). Mounted
// for the whole in-game session and self-activates on a 'duel:start' socket
// event — it does NOT gate on gs.activeDuel, because the Phase 55 debug
// trigger starts a duel without setting that field (rent wiring is Phase 57).
const DuelLayer = lazy(() => import("./DuelLayer").then((m) => ({ default: m.DuelLayer })));
// Phase 59 freeze fix: pure-React error boundary (no three) — an outer guard so a
// throw anywhere in the duel module (even the prediction hook) degrades to null
// instead of white-screening the whole game.
import { DuelErrorBoundary } from "./DuelErrorBoundary";

type View = "landing" | "lobby" | "in-game";

const LS_NAME = "monopoly:name";
const LS_COLOR = "monopoly:color";   // legacy — read for migration only
const LS_PIECE = "monopoly:piece";   // Phase 32 source of truth for landing pre-pick

function loadInitialName(): string {
  try {
    return (localStorage.getItem(LS_NAME) ?? "").slice(0, 16);
  } catch {
    return "";
  }
}
function loadInitialPiece(): PieceId {
  try {
    const v = localStorage.getItem(LS_PIECE);
    if (isPieceId(v)) return v;
    // Phase 32 migration: legacy installs only stored colour; map it back to
    // its canonical piece so returning players keep their identity.
    const legacyColor = localStorage.getItem(LS_COLOR);
    if (legacyColor) {
      for (const p of PIECE_ORDER) {
        if (PIECE_COLOR[p] === legacyColor) return p;
      }
    }
  } catch { /* ignore */ }
  return PIECE_ORDER[0];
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
  if (myLines.find((e) => e.includes("paid $") && e.includes("bank"))) return `-$${neg}`;
  return `-$${neg}`;
}

export default function App() {
  const [view, setView] = useState<View>("landing");
  const [room, setRoom] = useState<Room | null>(null);
  // Solo "Test 1v1" practice duel: true once a practice duel is requested (drops
  // straight into the Rent Gulag arena, no lobby). Mounts DuelLayer + hides the
  // landing form; cleared on Exit. See onTestDuel / onExitPractice.
  const [practice, setPractice] = useState(false);

  // Phase 26: ?winsim=1 — locally render the win celebration without a real game.
  useEffect(() => {
    if (!isWinSimEnabled()) return;
    setRoom(getSimRoom());
    setView("in-game");
    setSelfId("sim-0");
  }, []);
  const [selfId, setSelfId] = useState<string>("");
  const [connected, setConnected] = useState(false);
  const [transport, setTransport] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rolling, setRolling] = useState(false);
  const [tradeModalOpen, setTradeModalOpen] = useState(false);
  // Phase 40: shows the "Reconnecting…" splash while we replay
  // `lobby:rejoin` on app boot. Initialised from localStorage so the splash
  // appears on the very first render rather than flashing the landing UI
  // while the websocket is still negotiating.
  const [reconnecting, setReconnecting] = useState<boolean>(() => !!loadSession());

  const [moneyPulses, setMoneyPulses] = useState<Record<string, { delta: number; key: number; label: string }>>({});

  const initialName = loadInitialName();
  const initialPiece = loadInitialPiece();

  const ackedSeqRef = useRef<number | null>(null);
  const ackedCardSeqRef = useRef<number | null>(null);
  const prevMoneyRef = useRef<Record<string, number>>({});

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

    const moverPresent = gs.players.some(
      (p) => p.socketId === move.playerSocketId && !p.disconnected,
    );
    const isCardMove = move.d1 === 0 && move.d2 === 0;
    const baseDelay = isCardMove ? 100 : getDicePhaseMs(move.trajectory);
    const delayMs = !moverPresent
      ? 0
      : baseDelay + move.path.length * HOP_MS + 60;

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

  // ---- Phase 42: AFK auto-action timer ---------------------------------
  //
  // The server emits `turn:timer` whenever it (re-)arms or clears the AFK
  // countdown. We store the local-clock deadline (Date.now() + remainingMs)
  // so a 1Hz tick can render whole seconds without depending on server
  // clock alignment. Cleared (set to null) when the server emits expiresAt
  // === null, e.g. on debt, trade, disconnect of active, or game-over.
  const [afkDeadline, setAfkDeadline] = useState<number | null>(null);
  const [afkPhase, setAfkPhase] = useState<string | null>(null);
  const [afkTick, setAfkTick] = useState(0);

  useEffect(() => {
    const socket = getSocket();
    type AfkTimerPayload = {
      expiresAt: number | null;
      remainingMs?: number;
      phase?: string;
      currentTurnIdx?: number;
    };
    const onTurnTimer = (payload: AfkTimerPayload) => {
      if (!payload || payload.expiresAt == null) {
        setAfkDeadline(null);
        setAfkPhase(null);
        return;
      }
      const remainingMs = typeof payload.remainingMs === "number"
        ? payload.remainingMs
        : Math.max(0, payload.expiresAt - Date.now());
      setAfkDeadline(Date.now() + remainingMs);
      setAfkPhase(typeof payload.phase === "string" ? payload.phase : null);
    };
    socket.on("turn:timer", onTurnTimer);
    return () => { socket.off("turn:timer", onTurnTimer); };
  }, []);

  // 1Hz tick while a deadline is set. The interval is cleaned up as soon as
  // afkDeadline goes null so we don't re-render needlessly off-turn.
  useEffect(() => {
    if (afkDeadline == null) return;
    const id = window.setInterval(() => setAfkTick((t) => t + 1), 250);
    return () => window.clearInterval(id);
  }, [afkDeadline]);

  const afkSecondsLeft = useMemo<number | null>(() => {
    if (afkDeadline == null) return null;
    const ms = afkDeadline - Date.now();
    if (ms <= 0) return 0;
    return Math.ceil(ms / 1000);
    // afkTick is intentionally a dep so re-renders happen on each tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [afkDeadline, afkTick]);

  // Phase 40: ensure we only attempt the auto-rejoin once per page load.
  // Without this guard a transient network blip would re-fire `connect` and
  // spam the server with rejoin requests for an already-rebound slot.
  const rejoinAttemptedRef = useRef(false);

  useEffect(() => {
    const socket = getSocket();
    const onConnect = () => {
      setConnected(true);
      setSelfId(socket.id ?? "");
      const t = socket.io?.engine?.transport?.name ?? "";
      setTransport(t);

      // Phase 40 + audit fix: replay the localStorage session on EVERY connect
      // that has one — not just the first. socket.io reconnects with a NEW
      // socket.id on any transient blip; without re-emitting lobby:rejoin the
      // server never re-binds (remapSocketId) or re-joins the new socket to the
      // room, so the client is orphaned (can't roll, panels vanish, broadcasts
      // stop). lobby:rejoin is idempotent server-side, so re-emitting is safe.
      const sess = loadSession();
      if (sess) {
        const firstConnect = !rejoinAttemptedRef.current;
        rejoinAttemptedRef.current = true;
        // The full-screen "Reconnecting…" splash is only wanted on the initial
        // page-load rejoin (view==='landing'); a mid-game transient reconnect
        // keeps view==='in-game' so it shows nothing regardless.
        if (firstConnect) setReconnecting(true);
        socket.emit(
          "lobby:rejoin",
          { code: sess.roomCode, playerId: sess.playerId },
          (ack: Ack<{ room: Room; playerId: string; selfId: string }>) => {
            if (firstConnect) setReconnecting(false);
            if (ack?.ok && ack.room) {
              setRoom(ack.room);
              setView(ack.room.phase === "in-game" ? "in-game" : "lobby");
              if (ack.selfId) setSelfId(ack.selfId);
            } else if (firstConnect) {
              // Stale session on initial load (room dead, slot forfeited) —
              // wipe and fall through to landing. A TRANSIENT reconnect
              // failure must NOT nuke the session (the room may still be live;
              // socket.io will retry the next reconnect).
              clearSession();
            }
          },
        );
      }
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

  const persistIdentity = (name: string, piece: PieceId) => {
    try {
      localStorage.setItem(LS_NAME, name);
      localStorage.setItem(LS_PIECE, piece);
      localStorage.setItem(LS_COLOR, PIECE_COLOR[piece]);
    } catch { /* ignore */ }
  };

  // Phase 32: landing screen now hands the chosen Piece (not a colour) to
  // App.tsx. We derive `color = PIECE_COLOR[piece]` and ship both to the
  // server. The server treats `piece` as the source of truth and falls back
  // to the next available piece on collision (so the join never errors out
  // just because someone else grabbed your colour first).
  const onCreate = (name: string, piece: PieceId) => {
    setBusy(true);
    setError(null);
    persistIdentity(name, piece);
    const color = PIECE_COLOR[piece];
    // Phase 40: forward any cached playerId so a hard refresh that hits
    // create-instead-of-rejoin (e.g. session was cleared but the user opened
    // another tab) keeps a stable identity.
    const cached = loadSession();
    getSocket().emit(
      "lobby:create",
      { name, color, piece, playerId: cached?.playerId },
      (ack: Ack<{ code: string; room: Room; playerId: string }>) => {
        setBusy(false);
        if (!ack?.ok) {
          setError(ack?.error ?? "Failed to create room");
          return;
        }
        setRoom(ack.room);
        setView("lobby");
        if (ack.code && ack.playerId) {
          saveSession({ roomCode: ack.code, playerId: ack.playerId });
        }
      },
    );
  };

  const onJoin = (code: string, name: string, piece: PieceId) => {
    setBusy(true);
    setError(null);
    persistIdentity(name, piece);
    const color = PIECE_COLOR[piece];
    const cached = loadSession();
    getSocket().emit(
      "lobby:join",
      { code: code.toUpperCase(), name, color, piece, playerId: cached?.playerId },
      (ack: Ack<{ room: Room; playerId: string }>) => {
        setBusy(false);
        if (!ack?.ok) {
          setError(ack?.error ?? "Failed to join");
          return;
        }
        setRoom(ack.room);
        setView("lobby");
        if (ack.room?.code && ack.playerId) {
          saveSession({ roomCode: ack.room.code, playerId: ack.playerId });
        }
      },
    );
  };

  // Solo "Test 1v1": drop straight into a practice duel vs a stationary dummy
  // (keyed by this socket — no room). We DON'T emit here: flipping `practice`
  // mounts the lazy DuelLayer, and useDuel fires the actual "duel:practice"
  // request once it's listening (so the server's one-shot duel:start can't be
  // missed — see duelPractice.ts). The callback only fires on failure.
  const onTestDuel = () => {
    setError(null);
    requestPractice((ok, err) => {
      if (!ok) {
        setPractice(false);
        setError(err ?? "Could not start practice duel");
      }
    });
    setPractice(true);
  };

  const onExitPractice = () => {
    getSocket().emit("duel:practice-leave", {}, () => {});
    setPractice(false);
  };

  // While in a practice duel, return to the landing page shortly after it ends
  // (the player killed the dummy, or the round timed out) — the delay lets the
  // outcome card show first (matches useDuel's DUEL_OUTCOME_DISPLAY_MS).
  useEffect(() => {
    if (!practice) return;
    const socket = getSocket();
    let backTimer: ReturnType<typeof setTimeout> | undefined;
    const onEnd = (ev: { kind?: string }) => {
      if (ev?.kind !== "end") return;
      if (backTimer) clearTimeout(backTimer);
      backTimer = setTimeout(() => setPractice(false), 4500);
    };
    socket.on("duel:event", onEnd);
    return () => {
      if (backTimer) clearTimeout(backTimer);
      socket.off("duel:event", onEnd);
    };
  }, [practice]);

  // Phase 32: token picker — server pulls colour into lockstep with the
  // chosen piece, so we don't send a colour from the client. The legacy
  // lobby:change-color path is preserved on the server for any out-of-band
  // clients but is no longer used from this UI.
  const onPickPiece = (piece: PieceId) => {
    setError(null);
    getSocket().emit("lobby:pick-piece", { piece }, (ack: Ack) => {
      if (!ack?.ok) setError(ack?.error ?? "Could not select token");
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
    // Phase 40: leaving is an explicit "give up the slot" action — clear the
    // rejoin session so a refresh doesn't try to re-enter a room the user
    // just walked out of.
    clearSession();
    getSocket().emit("lobby:leave", {}, () => {
      setBusy(false);
      setRoom(null);
      setError(null);
      setView("landing");
    });
  };

  const onRoll = () => {
    Sfx.play("diceRoll");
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

  const onCardAck = () => {
    const seq = room?.gameState?.lastCardDrawn?.seq;
    if (seq == null) return;
    if (ackedCardSeqRef.current === seq) return;
    ackedCardSeqRef.current = seq;
    getSocket().emit("game:card-acked", {}, (ack: Ack) => {
      if (!ack?.ok) {
        ackedCardSeqRef.current = null;
        setError(ack?.error ?? "Could not ack card");
      }
    });
  };

  const onUseJailFree = (source: "chance" | "cc") => {
    setError(null);
    getSocket().emit("game:use-jail-free", { source }, (ack: Ack) => {
      if (!ack?.ok) setError(ack?.error ?? "Could not use card");
    });
  };

  const onBuildHouse = (tileIdx: number) => {
    setError(null);
    getSocket().emit("game:build-house", { tileIdx }, (ack: Ack) => {
      if (!ack?.ok) setError(ack?.error ?? "Could not build");
    });
  };
  const onSellHouse = (tileIdx: number) => {
    setError(null);
    getSocket().emit("game:sell-house", { tileIdx }, (ack: Ack) => {
      if (!ack?.ok) setError(ack?.error ?? "Could not sell");
    });
  };
  const onMortgage = (tileIdx: number) => {
    setError(null);
    getSocket().emit("game:mortgage", { tileIdx }, (ack: Ack) => {
      if (!ack?.ok) setError(ack?.error ?? "Could not mortgage");
    });
  };
  const onUnmortgage = (tileIdx: number) => {
    setError(null);
    getSocket().emit("game:unmortgage", { tileIdx }, (ack: Ack) => {
      if (!ack?.ok) setError(ack?.error ?? "Could not unmortgage");
    });
  };

  const onProposeTrade = (targetPlayerId: string, give: TradeBundle, want: TradeBundle) => {
    setError(null);
    getSocket().emit(
      "game:propose-trade",
      { targetPlayerId, give, want },
      (ack: Ack) => {
        if (!ack?.ok) setError(ack?.error ?? "Could not propose trade");
        else setTradeModalOpen(false);
      },
    );
  };
  const onRespondTrade = (tradeId: string, accept: boolean) => {
    setError(null);
    getSocket().emit("game:respond-trade", { tradeId, accept }, (ack: Ack) => {
      if (!ack?.ok) setError(ack?.error ?? "Could not respond to trade");
    });
  };
  const onCancelTrade = () => {
    setError(null);
    getSocket().emit("game:cancel-trade", {}, (ack: Ack) => {
      if (!ack?.ok) setError(ack?.error ?? "Could not cancel trade");
    });
  };
  const onSettlePayment = () => {
    setError(null);
    getSocket().emit("game:settle-payment", {}, (ack: Ack) => {
      if (!ack?.ok) setError(ack?.error ?? "Could not settle");
    });
  };
  const onDeclareBankruptcy = () => {
    setError(null);
    if (!window.confirm("Declare bankruptcy? All your assets will be transferred to your creditor and you're out of the game.")) return;
    getSocket().emit("game:bankrupt", {}, (ack: Ack) => {
      if (!ack?.ok) setError(ack?.error ?? "Could not declare bankruptcy");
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

  const showingCard =
    gs &&
    gs.turnPhase === "showing-card" &&
    gs.lastCardDrawn != null;
  const isCardActive =
    showingCard &&
    gs.players[gs.currentTurnIdx]?.socketId === selfId;

  const me = gs?.players.find((p) => p.socketId === selfId) ?? null;
  const incomingTrade = gs?.pendingTrade && gs.pendingTrade.targetId === selfId ? gs.pendingTrade : null;
  const outgoingTrade = gs?.pendingTrade && gs.pendingTrade.proposerId === selfId ? gs.pendingTrade : null;

  useEffect(() => {
    if (incomingTrade && tradeModalOpen) setTradeModalOpen(false);
  }, [incomingTrade, tradeModalOpen]);

  // Phase 15: chat + achievements. Both hooks attach socket listeners only
  // while we're in-game (avoids leaking handlers in lobby/landing).
  const inGame = view === "in-game";
  const socket = inGame ? getSocket() : null;
  const { messages: chatMessages, send: sendChat } = useChat(socket, inGame);
  const { unlocks: achievementUnlocks, dismiss: dismissAchievement } = useAchievements(socket, inGame);
  // Phase 34: subscribe to per-recipient payment events from the server.
  // Hook is statically imported (always-loaded) so the listener attaches the
  // moment we enter a game; the toast renderer below is colocated.
  const { toasts: paymentToasts, flash: paymentFlash } = usePaymentToasts(socket, inGame);
  // Server attaches `playerStats` to the room object (not part of GameState
  // serialization for unit tests — Phase 15 addition).
  const playerStats: Record<string, PlayerStats> =
    (room as unknown as { playerStats?: Record<string, PlayerStats> })?.playerStats ?? {};

  // Phase 16: preload SFX once on mount.
  // Phase 31: Ambient bus + train-whistle accent removed alongside the
  // Phase 23 soundscape. SFX preload stands alone now.
  // Phase 45: also attach the AudioEvents → Sfx routing bridge (idempotent).
  useEffect(() => { Sfx.preload(); initAudioEventBridge(); }, []);

  // Phase 16: play SFX on dice / money / card / win events.
  useEffect(() => {
    if (!gs) return;
    if (gs.lastRoll) Sfx.play("diceSettle");
  }, [gs?.lastRoll?.[0], gs?.lastRoll?.[1]]);

  useEffect(() => {
    if (!gs?.lastCardDrawn) return;
    Sfx.play("cardFlip");
  }, [gs?.lastCardDrawn]);

  useEffect(() => {
    // Phase enum may be a string union; guard via stringly comparison.
    if ((gs?.phase as string) === "game-over" || (gs?.phase as string) === "ended" || (gs?.phase as string) === "finished") {
      Sfx.play("winFanfare");
      // Phase 40: game ended → wipe the rejoin session so a refresh on the
      // win screen doesn't try to re-enter a finished game (which would
      // succeed and replant the same finished state, but: confusing UX).
      clearSession();
    }
  }, [gs?.phase]);

  // ---- Phase 45: semantic audio-event differ -----------------------------
  // One self-contained effect that diffs successive GameState snapshots held
  // in a ref and emits typed events on the AudioEvents bus (routed to sounds
  // by initAudioEventBridge in Sfx.ts). No setState — zero extra renders.
  // The first snapshot per game (keyed by startedAt) only baselines the ref,
  // so joining or rejoining mid-game never replays a burst of stale events.
  const audioPrevRef = useRef<{
    gameId: number;
    ownership: Record<number, string>;
    houses: Record<number, number>;
    inJail: Record<string, boolean>;
    bankrupt: Record<string, boolean>;
    selfMoney: number | null;
    cardSeq: number | null;
    moveSeq: number | null;
    turnSocketId: string | null;
    phase: GamePhaseState;
    pot: number;
  } | null>(null);

  useEffect(() => {
    if (!gs) { audioPrevRef.current = null; return; }
    const pot = room?.freeParkingPot ?? 0;
    const self = gs.players.find((p) => p.socketId === selfId) ?? null;
    const building = gs.building ?? {};
    const snap = () => {
      const houses: Record<number, number> = {};
      for (const k of Object.keys(building)) houses[Number(k)] = building[Number(k)].houses;
      const inJail: Record<string, boolean> = {};
      const bankrupt: Record<string, boolean> = {};
      for (const p of gs.players) {
        inJail[p.socketId] = p.inJail;
        bankrupt[p.socketId] = p.bankrupt;
      }
      return {
        gameId: gs.startedAt,
        ownership: { ...(gs.propertyOwnership ?? {}) },
        houses,
        inJail,
        bankrupt,
        selfMoney: self ? self.money : null,
        cardSeq: gs.lastCardDrawn?.seq ?? null,
        moveSeq: gs.lastMove?.seq ?? null,
        turnSocketId: gs.players[gs.currentTurnIdx]?.socketId ?? null,
        phase: gs.phase,
        pot,
      };
    };
    const prev = audioPrevRef.current;
    if (!prev || prev.gameId !== gs.startedAt) {
      audioPrevRef.current = snap();
      return;
    }

    // purchase: a tile gained an owner it didn't have before. Trades change
    // an existing key's value, so they don't fire this.
    const ownershipNow = gs.propertyOwnership ?? {};
    for (const k of Object.keys(ownershipNow)) {
      const tileIdx = Number(k);
      if (!(tileIdx in prev.ownership)) {
        const ownerId = ownershipNow[tileIdx];
        audioEvents.emit("purchase", { tileIdx, ownerId, self: ownerId === selfId });
      }
    }

    // rent-paid / rent-received: money deltas are the only state-level
    // payment signal; same heuristic as labelForDelta above — a lastMove
    // event line naming self + "rent" classifies the delta.
    if (self && prev.selfMoney != null && self.money !== prev.selfMoney) {
      const delta = self.money - prev.selfMoney;
      const events = gs.lastMove?.events ?? [];
      if (events.some((e) => e.includes("rent") && e.includes(self.name))) {
        audioEvents.emit(delta < 0 ? "rent-paid" : "rent-received", { amount: Math.abs(delta) });
      }
    }

    // card-draw / doubles: seq-guarded, same idiom as the ack effects above.
    if (gs.lastCardDrawn && gs.lastCardDrawn.seq !== prev.cardSeq) {
      audioEvents.emit("card-draw", { deck: gs.lastCardDrawn.deck, cardId: gs.lastCardDrawn.cardId });
    }
    if (gs.lastMove && gs.lastMove.seq !== prev.moveSeq && gs.lastMove.isDoubles) {
      audioEvents.emit("doubles", { d1: gs.lastMove.d1, d2: gs.lastMove.d2 });
    }

    // jail / bankrupt: per-player false→true transitions. Strict === false
    // so a freshly rebound socketId (Phase 40 rejoin) baselines silently.
    for (const p of gs.players) {
      if (prev.inJail[p.socketId] === false && p.inJail) {
        audioEvents.emit("jail", { playerId: p.socketId, self: p.socketId === selfId });
      }
      if (prev.bankrupt[p.socketId] === false && p.bankrupt) {
        audioEvents.emit("bankrupt", { playerId: p.socketId, self: p.socketId === selfId });
      }
    }

    // build: houses count increased on any tile (0..4 houses, 5 = hotel).
    for (const k of Object.keys(building)) {
      const tileIdx = Number(k);
      const now = building[tileIdx].houses;
      if (now > (prev.houses[tileIdx] ?? 0)) {
        audioEvents.emit("build", { tileIdx, houses: now });
      }
    }

    // your-turn: the active seat just became mine.
    const turnSocketId = gs.players[gs.currentTurnIdx]?.socketId ?? null;
    if (turnSocketId === selfId && prev.turnSocketId !== selfId) {
      audioEvents.emit("your-turn");
    }

    // win: playing → finished.
    if (prev.phase === "playing" && gs.phase === "finished") {
      audioEvents.emit("win", { winnerId: gs.winnerId });
    }

    // free-parking-win: the pot lives on Room (Phase 41), not GameState — a
    // >0 → 0 drop mid-game means someone landed on Free Parking and collected.
    if (prev.pot > 0 && pot === 0 && gs.phase === "playing") {
      audioEvents.emit("free-parking-win", { amount: prev.pot });
    }

    audioPrevRef.current = snap();
  }, [gs, room?.freeParkingPot, selfId]);

  return (
    <>
      {/* Phase 27: GameCanvas is lazy AND conditionally mounted. Mounting
          only after the user leaves the landing screen ensures three.js,
          drei, rapier, and the GLB token models do not download until the
          player has actually committed to playing. The lobby screen still
          shows a 3D scene (lobby spinning knot) — we just defer it past the
          first interaction so the landing form is interactive immediately. */}
      {view !== "landing" && !(gs?.turnPhase === "dueling" || gs?.activeDuel != null) && (
        <Suspense fallback={<div style={{ position: "fixed", inset: 0, zIndex: 0, background: "#0a1422" }} />}>
          <GameCanvas
            view={view === "in-game" ? "in-game" : "lobby"}
            gameState={view === "in-game" ? room?.gameState ?? null : null}
            onMoveComplete={onMoveComplete}
          />
        </Suspense>
      )}
      {/* THE FREEZE FIX: a Rent Gulag duel mounts its OWN full-screen WebGL canvas
          (the arena). Running it alongside the heavy board canvas (the whole 3D
          city + its post-FX) means TWO big GL contexts at once — on real GPUs one
          gets dropped ("context lost") and the screen freezes on its last frame.
          So while a duel is live (server-authoritative: turnPhase 'dueling' /
          activeDuel set) we UNMOUNT the board entirely on EVERY platform, leaving
          exactly one context. The board remounts when the duel resolves (a brief
          reload the outcome card / kill-cam covers). */}

      {(view !== "in-game" || !connected) && (
        <div className="status-pill">
          <span className={`led ${connected ? "led-on" : "led-off"}`} />
          {connected ? `connected · ${transport || "ws"}` : "connecting…"}
        </div>
      )}

      {/* Phase 40: while we replay lobby:rejoin from localStorage, mask the
          UI with a brief "Reconnecting…" splash so the user doesn't see the
          landing screen flicker before being warped back into their game. */}
      {reconnecting && view === "landing" && (
        <div
          className="overlay"
          style={{
            background: "linear-gradient(rgba(10,22,40,0.65), rgba(10,22,40,0.65)), #0a1628",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <div style={{ textAlign: "center", color: "rgba(255,255,255,0.85)", fontFamily: "Cinzel, serif" }}>
            <div style={{ fontSize: 28, letterSpacing: "0.2em" }}>RECONNECTING…</div>
            <div style={{ fontSize: 13, marginTop: 12, opacity: 0.65, letterSpacing: "0.05em" }}>
              Restoring your slot
            </div>
          </div>
        </div>
      )}

      {view === "landing" && !reconnecting && !practice && (
        <div className="overlay">
          <Landing
            initialName={initialName}
            initialPiece={initialPiece}
            busy={busy || !connected}
            error={error}
            onCreate={onCreate}
            onJoin={onJoin}
            onTestDuel={onTestDuel}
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
            onPickPiece={onPickPiece}
            onStart={onStart}
            onLeave={onLeave}
          />
        </div>
      )}

      {/* Phase 55b: Rent Gulag duel overlay — self-activates on duel:start,
          renders null otherwise. Lazy so three loads only when it fires. Mounted
          once here (not inside the in-game block) so it also covers the solo
          "Test 1v1" practice duel started from the landing page. Phase 59: outer
          error boundary so a duel-module throw can never take the whole app down. */}
      {((view === "in-game" && room && room.gameState) || practice) && (
        <DuelErrorBoundary label="DuelLayer">
          <Suspense fallback={null}><DuelLayer /></Suspense>
        </DuelErrorBoundary>
      )}
      {/* Exit affordance for the solo practice duel (press Esc first to free the
          cursor if the pointer is locked, then click). */}
      {practice && (
        <button
          className="btn btn-secondary"
          onClick={onExitPractice}
          style={{ position: "fixed", top: 12, right: 12, zIndex: 100000 }}
        >
          ✕ Exit
        </button>
      )}

      {view === "in-game" && room && room.gameState && (
        <>
          <Suspense fallback={null}><MoneyFlow gameState={room.gameState} /></Suspense>

          {/* HudTintBridge (day/night CSS var) runs on both; the draggable
              desktop chrome below it is gated off on mobile — MobileShell
              renders the pot, room code, and toggles in its own layout. */}
          <Suspense fallback={null}>
            <HudTintBridge />
            {!IS_MOBILE && (
              <>
                <HudControlsCluster />
                <GameCodeCorner code={room.code} onLeave={onLeave} />
                <FreeParkingPotPill pot={room.freeParkingPot ?? 0} />
              </>
            )}
          </Suspense>

          {!IS_MOBILE && (
            <PlayerStrip
              players={room.gameState.players}
              lobbyPlayers={room.players}
              currentTurnIdx={room.gameState.currentTurnIdx}
              selfId={selfId}
              ownership={room.gameState.propertyOwnership}
              building={room.gameState.building ?? {}}
              moneyPulses={moneyPulses}
              afkSecondsLeft={afkSecondsLeft}
            />
          )}

          {/* Right rail: My Properties (collapsible) — desktop only; on mobile
              it's the Property sheet inside MobileShell. */}
          {!IS_MOBILE && me && !me.bankrupt && (
            <MyPropertiesPanel
              selfId={selfId}
              myMoney={me.money}
              ownership={room.gameState.propertyOwnership}
              building={room.gameState.building ?? {}}
              lastDiceSum={(room.gameState.lastRoll?.[0] ?? 0) + (room.gameState.lastRoll?.[1] ?? 0)}
              onBuildHouse={onBuildHouse}
              onSellHouse={onSellHouse}
              onMortgage={onMortgage}
              onUnmortgage={onUnmortgage}
            />
          )}

          {/* Phase 30: post-settle dice readout banner. Pops in ~2.9s into
              a roll (just after the snap completes), persists ~2.4s, then
              fades. Fixed top-center, pointer-events:none. */}
          <DiceRollBanner gameState={room.gameState} />

          {/* Phase 42: AFK self-banner — only renders for the active player
              and only in the urgent half of the countdown. Other players
              see the subtle "Ns" badge on the active card via PlayerStrip. */}
          {gs && gs.players[gs.currentTurnIdx]?.socketId === selfId &&
            !gs.players[gs.currentTurnIdx]?.disconnected && (
            <AfkSelfBanner secondsLeft={afkSecondsLeft} phase={afkPhase} />
          )}

          {/* Bottom action bar — Roll / Wait + Trade button. Desktop only;
              MobileShell renders its own (reused) DicePanel. */}
          {!IS_MOBILE && (
            <DicePanel
              gameState={room.gameState}
              selfId={selfId}
              onRoll={onRoll}
              rolling={rolling}
              onUseJailFree={onUseJailFree}
              onOpenTrade={() => {
                if (incomingTrade) return;
                setTradeModalOpen(true);
              }}
              tradeEnabled={
                gs?.phase === "playing" &&
                !!me &&
                !me.bankrupt &&
                (!gs.pendingTrade || gs.pendingTrade.targetId === selfId)
              }
              hasIncomingTrade={!!incomingTrade}
            />
          )}

          {!IS_MOBILE && <EventLog events={inGameLog} />}

          {/* Phase 50b: the entire mobile HUD — top bar, reused action bar,
              tab strip, and Players/Property/Chat/Log/Menu sheets. Lazy so
              its three-pulling toggles stay off the landing entry. */}
          {IS_MOBILE && (
            <Suspense fallback={null}>
            <MobileShell
              gameState={room.gameState}
              selfId={selfId}
              me={me}
              code={room.code}
              freeParkingPot={room.freeParkingPot ?? 0}
              events={inGameLog}
              chatMessages={chatMessages}
              onRoll={onRoll}
              rolling={rolling}
              onUseJailFree={onUseJailFree}
              onOpenTrade={() => {
                if (incomingTrade) return;
                setTradeModalOpen(true);
              }}
              tradeEnabled={
                gs?.phase === "playing" &&
                !!me &&
                !me.bankrupt &&
                (!gs.pendingTrade || gs.pendingTrade.targetId === selfId)
              }
              hasIncomingTrade={!!incomingTrade}
              onBuildHouse={onBuildHouse}
              onSellHouse={onSellHouse}
              onMortgage={onMortgage}
              onUnmortgage={onUnmortgage}
              onSendChat={sendChat}
              onLeave={onLeave}
            />
            </Suspense>
          )}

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
              <TokenChip piece={otherDeciding.piece} color={otherDeciding.color} size={12} />
              <span style={{ marginLeft: 6 }}>
                <strong>{otherDeciding.name}</strong>
                {otherDeciding.piece && (
                  <em style={{ marginLeft: 4, color: "rgba(255,255,255,0.55)", fontStyle: "normal" }}>
                    · {pieceName(otherDeciding.piece)}
                  </em>
                )}{" "}
                is deciding whether to buy{" "}
                <strong>{tileNameForIdx(gs.pendingPurchase.tileIdx)}</strong>…
              </span>
            </div>
          )}

          {showingCard && gs?.lastCardDrawn && (
            <CardModal
              card={gs.lastCardDrawn}
              isActive={!!isCardActive}
              onAck={onCardAck}
            />
          )}

          {tradeModalOpen && gs && me && (
            <SimpleTradeModal
              selfId={selfId}
              players={gs.players}
              ownership={gs.propertyOwnership}
              building={gs.building ?? {}}
              myMoney={me.money}
              myJailFree={me.jailFreeCards}
              lastDiceSum={(gs.lastRoll?.[0] ?? 0) + (gs.lastRoll?.[1] ?? 0)}
              onSend={onProposeTrade}
              onClose={() => setTradeModalOpen(false)}
            />
          )}

          {incomingTrade && (
            <IncomingTradeModal
              trade={incomingTrade}
              proposer={gs?.players.find((p) => p.socketId === incomingTrade.proposerId) ?? null}
              target={gs?.players.find((p) => p.socketId === incomingTrade.targetId) ?? null}
              ownership={gs?.propertyOwnership ?? {}}
              building={gs?.building ?? {}}
              lastDiceSum={(gs?.lastRoll?.[0] ?? 0) + (gs?.lastRoll?.[1] ?? 0)}
              onAccept={() => onRespondTrade(incomingTrade.id, true)}
              onDecline={() => onRespondTrade(incomingTrade.id, false)}
            />
          )}

          {outgoingTrade && (
            <OutgoingTradeIndicator
              trade={outgoingTrade}
              target={gs?.players.find((p) => p.socketId === outgoingTrade.targetId) ?? null}
              onCancel={onCancelTrade}
            />
          )}

          {gs && gs.pendingPayment && gs.pendingPayment.debtorId === selfId && (
            <PendingPaymentModal
              amount={gs.pendingPayment.amount}
              reason={gs.pendingPayment.reason}
              creditorName={
                gs.pendingPayment.creditor === "bank"
                  ? "the bank"
                  : gs.players.find((p) => p.socketId === gs.pendingPayment!.creditor)?.name ?? "creditor"
              }
              myMoney={me?.money ?? 0}
              onSettle={onSettlePayment}
              onBankrupt={onDeclareBankruptcy}
            />
          )}
          {gs && gs.pendingPayment && gs.pendingPayment.debtorId !== selfId && (
            <OtherSettlingIndicator
              debtorName={gs.players.find((p) => p.socketId === gs.pendingPayment!.debtorId)?.name ?? "?"}
              amount={gs.pendingPayment.amount}
            />
          )}

          {gs && gs.phase === "finished" && (
            <Suspense fallback={null}>
            <WinCelebration
              winnerId={gs.winnerId}
              players={gs.players}
              ownership={gs.propertyOwnership}
              building={gs.building ?? {}}
              stats={playerStats}
              achievementsByPlayer={
                (room as unknown as { achievementsByPlayer?: Record<string, string[]> })?.achievementsByPlayer ?? {}
              }
              onBackToLobby={onLeave}
            />
            </Suspense>
          )}

          {/* Phase 15 / 27: chat + toasts share one Suspense boundary so
              they stream in together once the in-game chunk loads.
              Phase 34: StatsPanel removed from HUD. */}
          <Suspense fallback={null}>
            {/* Chat is desktop-only here; mobile uses the Chat sheet. */}
            {!IS_MOBILE && (
              <ChatPanel
                messages={chatMessages}
                onSend={sendChat}
                selfName={me?.name ?? ""}
              />
            )}
            <AchievementToasts
              unlocks={achievementUnlocks}
              onDismiss={dismissAchievement}
            />
          </Suspense>
          {/* Phase 34: payment-received toasts — not lazy. The component is
              tiny and the listener that feeds it must attach immediately
              after entering a game (no initial Suspense fallback). */}
          <PaymentReceivedToasts toasts={paymentToasts} flash={paymentFlash} />

          {error && (
            <div className="game-error">{error}</div>
          )}
        </>
      )}
    </>
  );
}
