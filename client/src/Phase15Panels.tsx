// Phase 15: live chat, stats panel, and achievement toasts.
//
// Pure presentational + small local state. Uses the Phase 15 design-system.css
// classnames. Server contract:
//   chat:send  (client→server) { text }                 ack: {ok}
//   chat:msg   (server→client) { id, authorId, name, color, text, ts }
//   stats:state (server→client embedded in Room.gameState.playerStats)
//   achievement:unlock (server→client) { id, playerId, playerName, label, name, desc, iconKey }

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Sfx as Sfx16 } from "./Sfx";
import type { Socket } from "socket.io-client";
import type { GamePlayer } from "./types";

// -------- Live chat --------------------------------------------------------

export interface ChatMessage {
  id: string;
  authorId: string;
  name: string;
  color: string;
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
  const [collapsed, setCollapsed] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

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
    <div className={`chat-panel ${collapsed ? "chat-collapsed" : ""}`}>
      <div className="chat-header" onClick={() => setCollapsed((c) => !c)}>
        <span className="chat-title">Chat</span>
        {collapsed && last && (
          <span className="chat-collapsed-preview">
            <span style={{ color: last.color, fontWeight: 600 }}>{last.name}:</span>{" "}
            {last.text}
          </span>
        )}
        <span className="chat-toggle-icon">{collapsed ? "▴" : "▾"}</span>
      </div>
      {!collapsed && (
        <>
          <div className="chat-messages" ref={scrollRef}>
            {messages.length === 0 ? (
              <div className="chat-system">No messages yet — say hi!</div>
            ) : (
              messages.map((m) => (
                <div key={m.id} className="chat-message">
                  <span className="chat-message-author" style={{ color: m.color }}>
                    {m.name}:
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
              Send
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
  const [open, setOpen] = useState(false);
  return (
    <div className={`stats-rail ${open ? "stats-rail-open" : "stats-rail-closed"}`}>
      <button className="stats-toggle" onClick={() => setOpen((o) => !o)}>
        {open ? "▸ Stats" : "◂ Stats"}
      </button>
      {open && (
        <div className="stats-body">
          {players.map((p) => {
            const s = statsFor(p, stats, ownership);
            return (
              <div key={p.socketId} className="stats-player-block">
                <div className="stats-player-head">
                  <span
                    className="dot"
                    style={{
                      background: p.color,
                      width: 14,
                      height: 14,
                      borderRadius: "50%",
                      display: "inline-block",
                    }}
                  />
                  <span>{p.name}</span>
                </div>
                <div className="stats-grid">
                  <span className="stats-label">Rolls</span>
                  <span className="stats-value">{s.rolls}</span>
                  <span className="stats-label">Doubles</span>
                  <span className="stats-value">{s.doublesRolled}</span>
                  <span className="stats-label">Earned</span>
                  <span className="stats-value">${s.moneyEarned.toLocaleString()}</span>
                  <span className="stats-label">Spent</span>
                  <span className="stats-value">${s.moneySpent.toLocaleString()}</span>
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
  id: string; // unique notification id, not the achievement key
  playerId: string;
  playerName: string;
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
  // Phase 16: chime when a new achievement appears
  useEffect(() => {
    if (unlocks.length > 0) Sfx16.play("achievement");
  }, [unlocks.length]);

  // Auto-dismiss each toast after 4s.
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
        <div key={u.id} className="achievement-toast">
          <div
            className="achievement-icon"
            style={{ backgroundImage: `url(${u.iconUrl})` }}
          />
          <div className="achievement-text">
            <span className="achievement-label">Achievement Unlocked</span>
            <span className="achievement-name">{u.name}</span>
            <span className="achievement-desc">
              {u.playerName} — {u.desc}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

export const ACHIEVEMENT_ICONS: Record<string, string> = {
  "first-property": "/art/achievement-first-property.png",
  "first-monopoly": "/art/achievement-monopoly.png",
  "first-house": "/art/achievement-first-property.png",
  "first-hotel": "/art/achievement-hotel.png",
  "first-jail": "/art/achievement-jail.png",
  "tycoon": "/art/achievement-tycoon.png",
  "pass-go-5": "/art/achievement-passgo.png",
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
        // Keep last 50 client-side too.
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

  // Reset on disable.
  useEffect(() => {
    if (!enabled) setMessages([]);
  }, [enabled]);

  const send = useCallback((text: string) => {
    if (!socket) return;
    socket.emit("chat:send", { text }, () => { /* ack */ });
  }, [socket]);

  return { messages, send };
}

// useAchievements hook — listens to achievement:unlock, exposes queue.
export function useAchievements(socket: Socket | null, enabled: boolean): {
  unlocks: AchievementUnlock[];
  dismiss: (id: string) => void;
} {
  const [unlocks, setUnlocks] = useState<AchievementUnlock[]>([]);

  useEffect(() => {
    if (!socket || !enabled) return;
    const onUnlock = (payload: { playerId: string; playerName: string; key: string }) => {
      const meta = ACHIEVEMENT_META[payload.key] ?? { name: payload.key, desc: "" };
      const icon = ACHIEVEMENT_ICONS[payload.key] ?? "/art/achievement-tycoon.png";
      const id = `${payload.playerId}-${payload.key}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setUnlocks((prev) => [
        ...prev,
        {
          id,
          playerId: payload.playerId,
          playerName: payload.playerName,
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

// Stats hook — picks playerStats off the most recent room state. The server
// embeds a Record<socketId, PlayerStats> on the room (Phase 15 addition).
export function useStats(rawStats: Record<string, PlayerStats> | undefined): Record<string, PlayerStats> {
  return useMemo(() => rawStats ?? {}, [rawStats]);
}
