// Phase 15: live chat, stats panel, and achievement toasts.
//
// Phase 24: glyphs swapped for hand-tuned SVG icons. Stats earned/spent now
// show via <Money/> (cash icon + number, no $). Open/closed state of the
// stats rail and chat panel persists via HudPrefs (localStorage).

import type { RefObject } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Sfx as Sfx16 } from "./Sfx";
import type { Socket } from "socket.io-client";
import type { GamePlayer } from "./types";
import {
  IconCaretLeft, IconCaretRight, IconCaretDown, IconCaretUp,
  IconChat, IconStats, IconArrowRight, IconGrip,
} from "./Icons";
import { Money } from "./HUD";
import { HudPrefs } from "./HudPrefs";
import { useDraggablePanel } from "./useDraggablePanel";
import { TokenChip } from "./PlayerIdentity";
import type { PieceId } from "./tokens";
import { pieceName } from "./tokens";

// -------- Live chat --------------------------------------------------------

export interface ChatMessage {
  id: string;
  authorId: string;
  name: string;
  color: string;
  /** Phase 29: stamped server-side from Player.piece. */
  piece?: PieceId;
  text: string;
  ts: number;
}

interface ChatPanelProps {
  messages: ChatMessage[];
  onSend: (text: string) => void;
  selfName: string;
}

export function ChatPanel({ messages, onSend, selfName: _selfName }: ChatPanelProps) {
  const [text, setText] = useState("");
  const [open, setOpenInternal] = useState<boolean>(HudPrefs.chatOpen.value);
  useEffect(() => HudPrefs.chatOpen.subscribe(setOpenInternal), []);
  const collapsed = !open;
  const setCollapsed = (next: boolean | ((c: boolean) => boolean)) => {
    if (typeof next === "function") HudPrefs.chatOpen.set(!next(!HudPrefs.chatOpen.value));
    else HudPrefs.chatOpen.set(!next);
  };
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // Phase 29: chat panel is draggable from a dedicated grip — keeps the
  // chat-header free for collapse-toggle clicks.
  const { panelRef, handleRef } = useDraggablePanel<HTMLDivElement, HTMLSpanElement>("chat");

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, collapsed]);

  const last = messages[messages.length - 1];

  const submit = () => {
    const t = text.trim();
    if (!t) return;
    if (t.length > 200) {
      onSend(t.slice(0, 200));
    } else {
      onSend(t);
    }
    setText("");
  };

  return (
    <div
      ref={panelRef as RefObject<HTMLDivElement>}
      className={`chat-panel glass-v2 hud-panel-draggable ${collapsed ? "chat-collapsed" : ""}`}
    >
      <span
        ref={handleRef as RefObject<HTMLSpanElement>}
        className="hud-drag-handle hud-drag-handle-rail"
        title="Drag to move chat"
        aria-label="Drag to move chat"
        role="button"
      >
        <IconGrip size={11} />
      </span>
      <div className="chat-header" onClick={() => setCollapsed((c: boolean) => !c)}>
        <span className="chat-title"><IconChat size={14} /> Chat</span>
        {collapsed && last && (
          <span className="chat-collapsed-preview">
            <TokenChip piece={last.piece} color={last.color} size={11} />
            <span style={{ color: last.color, fontWeight: 600, marginLeft: 4 }}>{last.name}:</span>{" "}
            {last.text}
          </span>
        )}
        <span className="chat-toggle-icon">{collapsed ? <IconCaretUp size={12} /> : <IconCaretDown size={12} />}</span>
      </div>
      {!collapsed && (
        <>
          <div className="chat-messages" ref={scrollRef}>
            {messages.length === 0 ? (
              <div className="chat-system">No messages yet — say hi!</div>
            ) : (
              messages.map((m) => (
                <div key={m.id} className="chat-message">
                  <span className="chat-message-author-ident">
                    <TokenChip piece={m.piece} color={m.color} size={11} title={m.piece ? `${m.name} · ${pieceName(m.piece)}` : m.name} />
                    <span className="chat-message-author player-ident-name" style={{ color: m.color }}>
                      {m.name}:
                    </span>
                  </span>
                  <span>{m.text}</span>
                </div>
              ))
            )}
          </div>
          <div className="chat-input-row">
            <input
              type="text"
              maxLength={200}
              className="chat-input"
              placeholder="Type a message…"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <button
              className="chat-send"
              onClick={submit}
              disabled={!text.trim()}
            >
              <IconArrowRight size={14} />
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// -------- Stats panel ------------------------------------------------------

export interface PlayerStats {
  rolls: number;
  doublesRolled: number;
  moneyEarned: number;
  moneySpent: number;
  propertiesOwned: number;
  buildingsBuilt: number;
  timesInJail: number;
  /** Phase 15 server emits this; client doesn't render it yet but accept it. */
  timesPassedGo?: number;
}

interface StatsPanelProps {
  players: GamePlayer[];
  stats: Record<string, PlayerStats>;
  ownership: Record<number, string>;
}

function statsFor(
  player: GamePlayer,
  stats: Record<string, PlayerStats>,
  ownership: Record<number, string>,
): PlayerStats {
  const fallback: PlayerStats = {
    rolls: 0, doublesRolled: 0,
    moneyEarned: 0, moneySpent: 0,
    propertiesOwned: 0, buildingsBuilt: 0,
    timesInJail: 0,
  };
  const s = stats[player.socketId] ?? fallback;
  let owned = 0;
  for (const v of Object.values(ownership)) if (v === player.socketId) owned += 1;
  return { ...s, propertiesOwned: owned };
}

export function StatsPanel({ players, stats, ownership }: StatsPanelProps) {
  const [open, setOpenInternal] = useState<boolean>(HudPrefs.statsOpen.value);
  useEffect(() => HudPrefs.statsOpen.subscribe(setOpenInternal), []);
  const setOpen = (v: boolean | ((o: boolean) => boolean)) => {
    if (typeof v === "function") HudPrefs.statsOpen.set((v as (o: boolean) => boolean)(open));
    else HudPrefs.statsOpen.set(v);
  };
  // Phase 29: stats rail is draggable.
  const { panelRef, handleRef } = useDraggablePanel<HTMLDivElement, HTMLSpanElement>("stats");
  return (
    <div
      ref={panelRef as RefObject<HTMLDivElement>}
      className={`stats-rail glass-v2 hud-panel-draggable ${open ? "stats-rail-open" : "stats-rail-closed"}`}
    >
      <span
        ref={handleRef as RefObject<HTMLSpanElement>}
        className="hud-drag-handle hud-drag-handle-rail"
        title="Drag to move stats"
        aria-label="Drag to move stats"
        role="button"
      >
        <IconGrip size={11} />
      </span>
      <button className="stats-toggle" onClick={() => setOpen((o: boolean) => !o)}>
        <span>{open ? <IconCaretRight size={12} /> : <IconCaretLeft size={12} />}</span>
        <IconStats size={14} />
        <span>Stats</span>
      </button>
      {open && (
        <div className="stats-body">
          {players.map((p) => {
            const s = statsFor(p, stats, ownership);
            return (
              <div key={p.socketId} className="stats-player-block">
                <div className="stats-player-head">
                  <TokenChip piece={p.piece} color={p.color} size={12} />
                  <span style={{ marginLeft: 6 }}>{p.name}</span>
                  {p.piece && (
                    <span style={{ marginLeft: 6, fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "rgba(255,255,255,0.45)" }}>
                      {pieceName(p.piece)}
                    </span>
                  )}
                </div>
                <div className="stats-grid">
                  <span className="stats-label">Rolls</span>
                  <span className="stats-value">{s.rolls}</span>
                  <span className="stats-label">Doubles</span>
                  <span className="stats-value">{s.doublesRolled}</span>
                  <span className="stats-label">Earned</span>
                  <span className="stats-value"><Money value={s.moneyEarned} size={11} /></span>
                  <span className="stats-label">Spent</span>
                  <span className="stats-value"><Money value={s.moneySpent} size={11} /></span>
                  <span className="stats-label">Properties</span>
                  <span className="stats-value">{s.propertiesOwned}</span>
                  <span className="stats-label">Buildings</span>
                  <span className="stats-value">{s.buildingsBuilt}</span>
                  <span className="stats-label">Times in jail</span>
                  <span className="stats-value">{s.timesInJail}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// -------- Achievement toasts ----------------------------------------------

export interface AchievementUnlock {
  id: string;
  playerId: string;
  playerName: string;
  /** Phase 29: server now includes player color + piece in the unlock event. */
  playerColor?: string;
  piece?: PieceId;
  achievementKey: string;
  iconUrl: string;
  name: string;
  desc: string;
  ts: number;
}

interface AchievementToastsProps {
  unlocks: AchievementUnlock[];
  onDismiss: (id: string) => void;
}

export function AchievementToasts({ unlocks, onDismiss }: AchievementToastsProps) {
  useEffect(() => {
    if (unlocks.length > 0) Sfx16.play("achievement");
  }, [unlocks.length]);

  useEffect(() => {
    const timers = unlocks.map((u) => {
      return window.setTimeout(() => onDismiss(u.id), 4000);
    });
    return () => {
      timers.forEach((t) => window.clearTimeout(t));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unlocks.map((u) => u.id).join("|")]);

  return (
    <div className="achievement-toasts" aria-live="polite">
      {unlocks.map((u) => (
        <div key={u.id} className="achievement-toast glass-v2">
          <div
            className="achievement-icon"
            style={{ backgroundImage: `url(${u.iconUrl})` }}
          />
          <div className="achievement-text">
            <span className="achievement-label">Achievement Unlocked</span>
            <span className="achievement-name">{u.name}</span>
            <span className="achievement-desc">
              <span className="achievement-player-ident">
                <TokenChip piece={u.piece} color={u.playerColor ?? "#888"} size={11} />
                <span>{u.playerName}</span>
              </span>
              — {u.desc}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

// WebP-only (no PNG fallback): these land in <img src>, where image-set()
// doesn't apply, and every browser that runs this WebGL bundle decodes WebP.
export const ACHIEVEMENT_ICONS: Record<string, string> = {
  "first-property": "/art/achievement-first-property.webp",
  "first-monopoly": "/art/achievement-monopoly.webp",
  "first-house": "/art/achievement-first-property.webp",
  "first-hotel": "/art/achievement-hotel.webp",
  "first-jail": "/art/achievement-jail.webp",
  "tycoon": "/art/achievement-tycoon.webp",
  "pass-go-5": "/art/achievement-passgo.webp",
};

export const ACHIEVEMENT_META: Record<string, { name: string; desc: string }> = {
  "first-property": { name: "Land Baron", desc: "Bought your first property" },
  "first-monopoly": { name: "Monopoly!", desc: "Owns a complete color group" },
  "first-house": { name: "Builder", desc: "Built your first house" },
  "first-hotel": { name: "Hotelier", desc: "Built your first hotel" },
  "first-jail": { name: "Jailbird", desc: "Sent to jail" },
  "tycoon": { name: "Tycoon", desc: "Net worth above $5,000" },
  "pass-go-5": { name: "Globetrotter", desc: "Passed GO five times" },
};

// useChat hook — listens to chat:msg, exposes send + messages.

export function useChat(socket: Socket | null, enabled: boolean): {
  messages: ChatMessage[];
  send: (text: string) => void;
} {
  const [messages, setMessages] = useState<ChatMessage[]>([]);

  useEffect(() => {
    if (!socket || !enabled) return;
    const onMsg = (msg: ChatMessage) => {
      setMessages((prev) => {
        const next = [...prev, msg];
        if (next.length > 50) next.splice(0, next.length - 50);
        return next;
      });
    };
    const onHistory = (payload: { messages: ChatMessage[] }) => {
      setMessages(payload.messages.slice(-50));
    };
    socket.on("chat:msg", onMsg);
    socket.on("chat:history", onHistory);
    return () => {
      socket.off("chat:msg", onMsg);
      socket.off("chat:history", onHistory);
    };
  }, [socket, enabled]);

  useEffect(() => {
    if (!enabled) setMessages([]);
  }, [enabled]);

  const send = useCallback((text: string) => {
    if (!socket) return;
    socket.emit("chat:send", { text }, () => { /* ack */ });
  }, [socket]);

  return { messages, send };
}

// useAchievements hook
export function useAchievements(socket: Socket | null, enabled: boolean): {
  unlocks: AchievementUnlock[];
  dismiss: (id: string) => void;
} {
  const [unlocks, setUnlocks] = useState<AchievementUnlock[]>([]);

  useEffect(() => {
    if (!socket || !enabled) return;
    const onUnlock = (payload: { playerId: string; playerName: string; playerColor?: string; piece?: PieceId; key: string }) => {
      const meta = ACHIEVEMENT_META[payload.key] ?? { name: payload.key, desc: "" };
      const icon = ACHIEVEMENT_ICONS[payload.key] ?? "/art/achievement-tycoon.webp";
      const id = `${payload.playerId}-${payload.key}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setUnlocks((prev) => [
        ...prev,
        {
          id,
          playerId: payload.playerId,
          playerName: payload.playerName,
          // Phase 29: forward color + piece for the chip render. Older
          // server payloads without these fields fall back to the muted dot.
          playerColor: payload.playerColor,
          piece: payload.piece,
          achievementKey: payload.key,
          iconUrl: icon,
          name: meta.name,
          desc: meta.desc,
          ts: Date.now(),
        },
      ]);
    };
    socket.on("achievement:unlock", onUnlock);
    return () => {
      socket.off("achievement:unlock", onUnlock);
    };
  }, [socket, enabled]);

  useEffect(() => {
    if (!enabled) setUnlocks([]);
  }, [enabled]);

  const dismiss = useCallback((id: string) => {
    setUnlocks((prev) => prev.filter((u) => u.id !== id));
  }, []);

  return { unlocks, dismiss };
}

// Stats hook
export function useStats(rawStats: Record<string, PlayerStats> | undefined): Record<string, PlayerStats> {
  return useMemo(() => rawStats ?? {}, [rawStats]);
}
