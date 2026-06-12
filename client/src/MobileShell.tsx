// Phase 50b: dedicated mobile HUD.
//
// The desktop HUD is a field of draggable glass panels — great with a mouse,
// unusable on a phone (the user's words: "the one where people can move stuff
// around doesnt really work"). On touch devices App.tsx renders THIS instead
// of the desktop chrome (dock, properties rail, chat, event log, control
// cluster). The transient modals (buy / trade / payment / card / win) are
// shared — they already got bottom-sheet treatment in Phases 46-49.
//
// Layout (no dragging, everything thumb-reachable):
//   - top-left  : whose-turn chip + Free Parking pot
//   - top-right : ⋯ menu  → sheet (game code, quality, day/night, sfx, leave)
//   - bottom    : the SHARED <DicePanel> action bar (Roll / Trade), reused
//   - above it  : a tab strip → Players / Properties / Chat / Log bottom-sheets
//
// Reuse over rebuild: the action bar (<DicePanel>) and the build/sell/mortgage
// engine (<PropertyControls>) are the exact desktop components; only the
// navigation chrome and the lean list views are mobile-native.

import { useState } from "react";
import { DicePanel, PropertyControls, Money } from "./HUD";
import { DayNightIndicator } from "./DayNightCycle";
import { SfxToggle } from "./SfxToggle";
import { CinematicToggle } from "./CameraDirector";
import { QualitySettings } from "./QualitySettings";
import { TokenChip } from "./PlayerIdentity";
import { TILES } from "./board";
import {
  IconBag, IconChat, IconJail, IconPin, IconCaretDown,
} from "./Icons";
import type { GameState, GamePlayer } from "./types";
import type { ChatMessage } from "./Phase15Panels";

type Sheet = "players" | "props" | "chat" | "log" | "menu" | null;

interface MobileShellProps {
  gameState: GameState;
  selfId: string;
  me: GamePlayer | null;
  code: string;
  freeParkingPot: number;
  events: string[];
  chatMessages: ChatMessage[];
  // action bar (passed straight to the shared DicePanel)
  onRoll: () => void;
  rolling: boolean;
  onUseJailFree: (source: "chance" | "cc") => void;
  onOpenTrade: () => void;
  tradeEnabled: boolean;
  hasIncomingTrade: boolean;
  // properties
  onBuildHouse: (tileIdx: number) => void;
  onSellHouse: (tileIdx: number) => void;
  onMortgage: (tileIdx: number) => void;
  onUnmortgage: (tileIdx: number) => void;
  // chat + menu
  onSendChat: (text: string) => void;
  onLeave: () => void;
}

function tileName(pos: number): string {
  return TILES[pos]?.name ?? (pos === 0 ? "Go" : `Tile ${pos}`);
}

export function MobileShell(props: MobileShellProps) {
  const { gameState: gs, selfId, me } = props;
  const [sheet, setSheet] = useState<Sheet>(null);

  const current = gs.players[gs.currentTurnIdx];
  const yourTurn = current?.socketId === selfId;

  const myOwned: number[] = [];
  for (const [k, v] of Object.entries(gs.propertyOwnership ?? {})) {
    if (v === selfId) myOwned.push(Number(k));
  }
  myOwned.sort((a, b) => a - b);

  const lastDiceSum = (gs.lastRoll?.[0] ?? 0) + (gs.lastRoll?.[1] ?? 0);
  const close = () => setSheet(null);

  return (
    <div className="mshell" data-sheet={sheet ?? ""}>
      {/* ── Top bar ─────────────────────────────────────────────────── */}
      <div className="mshell-top">
        <button className="mshell-turn" onClick={() => setSheet("players")}>
          <span
            className={`mshell-turn-dot ${yourTurn ? "is-you" : ""}`}
            style={{ background: current?.color ?? "#888" }}
          />
          <span className="mshell-turn-text">
            {yourTurn ? "Your turn" : `${current?.name ?? "—"}'s turn`}
          </span>
        </button>

        {props.freeParkingPot > 0 && (
          <span className="mshell-pot" title="Free Parking pot">
            <span className="mshell-pot-p" aria-hidden>P</span>
            <span className="mono">${props.freeParkingPot}</span>
          </span>
        )}

        <div className="mshell-top-right">
          {me && (
            <span className="mshell-cash">
              <Money value={me.money} size={15} />
            </span>
          )}
          <button className="mshell-menu-btn" onClick={() => setSheet("menu")} aria-label="Menu">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
              <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
            </svg>
          </button>
        </div>
      </div>

      {/* ── Shared action bar (Roll / Trade) ────────────────────────── */}
      <DicePanel
        gameState={gs}
        selfId={selfId}
        onRoll={props.onRoll}
        rolling={props.rolling}
        onUseJailFree={props.onUseJailFree}
        onOpenTrade={props.onOpenTrade}
        tradeEnabled={props.tradeEnabled}
        hasIncomingTrade={props.hasIncomingTrade}
      />

      {/* ── Tab strip ───────────────────────────────────────────────── */}
      <nav className="mshell-tabs">
        <button className={`mshell-tab ${sheet === "players" ? "on" : ""}`} onClick={() => setSheet(sheet === "players" ? null : "players")}>
          <IconPin size={18} /><span>Players</span>
        </button>
        <button className={`mshell-tab ${sheet === "props" ? "on" : ""}`} onClick={() => setSheet(sheet === "props" ? null : "props")}>
          <IconBag size={18} /><span>Property</span>
          {myOwned.length > 0 && <span className="mshell-tab-badge">{myOwned.length}</span>}
        </button>
        <button className={`mshell-tab ${sheet === "chat" ? "on" : ""}`} onClick={() => setSheet(sheet === "chat" ? null : "chat")}>
          <IconChat size={18} /><span>Chat</span>
        </button>
        <button className={`mshell-tab ${sheet === "log" ? "on" : ""}`} onClick={() => setSheet(sheet === "log" ? null : "log")}>
          <IconJail size={18} /><span>Log</span>
        </button>
      </nav>

      {/* ── Sheets ──────────────────────────────────────────────────── */}
      {sheet && <div className="mshell-sheet-backdrop" onClick={close} aria-hidden />}

      {sheet === "players" && (
        <MobileSheet title="Players" onClose={close}>
          <div className="mshell-players">
            {gs.players.map((p, i) => {
              const owned = Object.values(gs.propertyOwnership ?? {}).filter((v) => v === p.socketId).length;
              return (
                <div key={p.socketId} className={`mshell-player ${i === gs.currentTurnIdx ? "active" : ""} ${p.bankrupt ? "bankrupt" : ""}`}>
                  <TokenChip piece={p.piece} color={p.color} size={18} />
                  <div className="mshell-player-mid">
                    <span className="mshell-player-name" style={{ color: p.color }}>
                      {p.name}{p.socketId === selfId && <em> (you)</em>}
                    </span>
                    <span className="mshell-player-sub">
                      {p.inJail ? `Jail ${p.jailTurns}/3` : tileName(p.position)} · {owned} props
                    </span>
                  </div>
                  <Money value={p.money} size={14} />
                </div>
              );
            })}
          </div>
        </MobileSheet>
      )}

      {sheet === "props" && (
        <MobileSheet title="My Properties" onClose={close}>
          {!me || me.bankrupt ? (
            <div className="mshell-empty">You're out of the game.</div>
          ) : myOwned.length === 0 ? (
            <div className="mshell-empty">No properties yet — buy one when you land on it.</div>
          ) : (
            <PropertyControls
              owned={myOwned}
              myMoney={me.money}
              selfId={selfId}
              ownership={gs.propertyOwnership}
              building={gs.building ?? {}}
              lastDiceSum={lastDiceSum}
              onBuildHouse={props.onBuildHouse}
              onSellHouse={props.onSellHouse}
              onMortgage={props.onMortgage}
              onUnmortgage={props.onUnmortgage}
            />
          )}
        </MobileSheet>
      )}

      {sheet === "chat" && (
        <MobileSheet title="Chat" onClose={close}>
          <MobileChat messages={props.chatMessages} onSend={props.onSendChat} />
        </MobileSheet>
      )}

      {sheet === "log" && (
        <MobileSheet title="Game Log" onClose={close}>
          <div className="mshell-log">
            {props.events.length === 0 ? (
              <div className="mshell-empty">Nothing yet — roll to start.</div>
            ) : (
              props.events.slice(-40).reverse().map((e, i) => (
                <div key={`${i}:${e}`} className="mshell-log-row">{e}</div>
              ))
            )}
          </div>
        </MobileSheet>
      )}

      {sheet === "menu" && (
        <MobileSheet title="Menu" onClose={close}>
          <div className="mshell-menu">
            <div className="mshell-menu-code">
              <span className="mshell-menu-label">Room code</span>
              <span className="mono mshell-menu-codeval">{props.code}</span>
            </div>
            <div className="mshell-menu-toggles">
              <DayNightIndicator />
              <SfxToggle />
              <CinematicToggle />
            </div>
            <QualitySettings variant="inline" />
            <button className="btn btn-ghost mshell-leave" onClick={props.onLeave}>Leave game</button>
          </div>
        </MobileSheet>
      )}
    </div>
  );
}

// ── Bottom sheet shell ───────────────────────────────────────────────
function MobileSheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="mshell-sheet" role="dialog" aria-label={title}>
      <div className="mshell-sheet-head">
        <span className="mshell-sheet-title">{title}</span>
        <button className="mshell-sheet-close" onClick={onClose} aria-label="Close">
          <IconCaretDown size={18} />
        </button>
      </div>
      <div className="mshell-sheet-body">{children}</div>
    </div>
  );
}

// ── Lean mobile chat (reuses the .chat-message styling) ──────────────
function MobileChat({ messages, onSend }: { messages: ChatMessage[]; onSend: (t: string) => void }) {
  const [text, setText] = useState("");
  const submit = () => {
    const t = text.trim();
    if (!t) return;
    onSend(t.slice(0, 200));
    setText("");
  };
  return (
    <div className="mshell-chat">
      <div className="mshell-chat-msgs">
        {messages.length === 0 ? (
          <div className="chat-system">No messages yet — say hi!</div>
        ) : (
          messages.map((m) => (
            <div key={m.id} className="chat-message">
              <span className="chat-message-author-ident">
                <TokenChip piece={m.piece} color={m.color} size={11} />
                <span className="chat-message-author" style={{ color: m.color }}>{m.name}:</span>
              </span>{" "}
              <span>{m.text}</span>
            </div>
          ))
        )}
      </div>
      <div className="mshell-chat-input">
        <input
          type="text"
          value={text}
          maxLength={200}
          placeholder="Message…"
          enterKeyHint="send"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
        />
        <button className="btn btn-primary" onClick={submit}>Send</button>
      </div>
    </div>
  );
}
