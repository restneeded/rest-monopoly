// In-game HUD: top bar of player cards, bottom-right roll panel, log strip,
// buy modal, money-flash pulses.
//
// Phase 5 additions:
//   - PlayerStrip: ownership ("Properties: N") with a hover/expand list,
//     plus money-pulse animation hooks (red flash when paying, green when
//     receiving, floating $X label that fades).
//   - BuyModal: centered card with property color band + Buy / Skip.

import { useState } from "react";
import type { GamePlayer, GameState, Player } from "./types";
import { TILES, COLOR_GROUP_HEX, RAILROAD_HEX, UTILITY_HEX } from "./board";

interface Pulse {
  delta: number;
  key: number;
  label: string;
}

interface PlayerStripProps {
  players: GamePlayer[];
  lobbyPlayers: Player[];
  currentTurnIdx: number;
  selfId: string;
  ownership: Record<number, string>;
  moneyPulses: Record<string, Pulse>;
}

export function PlayerStrip({ players, lobbyPlayers, currentTurnIdx, selfId, ownership, moneyPulses }: PlayerStripProps) {
  const [openOwnerId, setOpenOwnerId] = useState<string | null>(null);

  // Group ownership by ownerSocketId for quick lookup.
  const ownedByPlayer: Record<string, number[]> = {};
  for (const [tileIdxStr, ownerId] of Object.entries(ownership)) {
    const idx = Number(tileIdxStr);
    (ownedByPlayer[ownerId] ||= []).push(idx);
  }
  for (const id of Object.keys(ownedByPlayer)) {
    ownedByPlayer[id].sort((a, b) => a - b);
  }

  return (
    <div className="player-strip">
      {players.map((p, i) => {
        const isActive = i === currentTurnIdx;
        const isSelf = p.socketId === selfId;
        const isHost = lobbyPlayers.find((lp) => lp.socketId === p.socketId)?.isHost;
        const owned = ownedByPlayer[p.socketId] ?? [];
        const pulse = moneyPulses[p.socketId];
        const flashClass = pulse ? (pulse.delta > 0 ? "pcard-flash-pos" : "pcard-flash-neg") : "";
        const open = openOwnerId === p.socketId;
        return (
          <div
            key={p.socketId}
            className={`pcard ${isActive ? "pcard-active" : ""} ${p.disconnected ? "pcard-off" : ""} ${flashClass}`}
            data-pulse-key={pulse?.key}
            style={{ borderTopColor: p.color }}
          >
            {pulse && (
              <span
                key={pulse.key}
                className={`pcard-pulse ${pulse.delta > 0 ? "pulse-pos" : "pulse-neg"}`}
              >
                {pulse.label}
              </span>
            )}
            <div className="pcard-row">
              <span className="dot" style={{ background: p.color }} />
              <span className="pcard-name">{p.name}</span>
              {isSelf && <span className="tag">you</span>}
              {isHost && <span className="tag tag-host">host</span>}
              {p.disconnected && <span className="tag tag-off">offline</span>}
            </div>
            <div className="pcard-money">${p.money.toLocaleString()}</div>
            <div className="pcard-bot">
              {p.inJail ? (
                <span className="pcard-jail">in jail · {p.jailTurns}/3</span>
              ) : (
                <span className="pcard-tile">tile {p.position}</span>
              )}
              {isActive && <span className="pcard-turn">TURN</span>}
            </div>
            <button
              className="pcard-props"
              onClick={() => setOpenOwnerId(open ? null : p.socketId)}
              title="Toggle property list"
            >
              Properties: <strong>{owned.length}</strong>
              <span className="caret">{open ? "▾" : "▸"}</span>
            </button>
            {open && owned.length > 0 && (
              <div className="pcard-prop-list">
                {owned.map((idx) => {
                  const t = TILES[idx];
                  const dotColor =
                    t.kind === "property" && t.group ? COLOR_GROUP_HEX[t.group]
                    : t.kind === "railroad" ? RAILROAD_HEX
                    : t.kind === "utility" ? UTILITY_HEX
                    : "#888";
                  return (
                    <div key={idx} className="pcard-prop-row">
                      <span className="prop-dot" style={{ background: dotColor }} />
                      <span className="prop-name">{t.name}</span>
                    </div>
                  );
                })}
              </div>
            )}
            {open && owned.length === 0 && (
              <div className="pcard-prop-list pcard-prop-empty">— none yet —</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

interface DicePanelProps {
  gameState: GameState;
  selfId: string;
  onRoll: () => void;
  rolling: boolean;
}

export function DicePanel({ gameState, selfId, onRoll, rolling }: DicePanelProps) {
  const me = gameState.players.find((p) => p.socketId === selfId);
  const active = gameState.players[gameState.currentTurnIdx];
  const isMyTurn = active && active.socketId === selfId;
  const canRoll = isMyTurn && gameState.turnPhase === "awaiting-roll" && !rolling && me && !me.disconnected;
  const [d1, d2] = gameState.lastRoll ?? [null, null];

  return (
    <div className="dice-panel">
      {gameState.lastRoll && d1 != null && d2 != null && (
        <div className="dice-row" style={{ justifyContent: "center" }}>
          <span className="dice-eq">last roll: {d1} + {d2} = {d1 + d2}</span>
          {gameState.lastMove?.isDoubles && <span className="dice-doubles">DOUBLES!</span>}
        </div>
      )}

      {isMyTurn ? (
        <button className="btn btn-primary dice-btn" onClick={onRoll} disabled={!canRoll}>
          {rolling ? "Rolling…" : gameState.turnPhase === "awaiting-roll" ? "🎲 Roll Dice" : "Animating…"}
        </button>
      ) : (
        <div className="dice-wait">Waiting for {active?.name ?? "…"}</div>
      )}
    </div>
  );
}

interface EventLogProps {
  events: string[];
}

export function EventLog({ events }: EventLogProps) {
  if (!events.length) return null;
  return (
    <div className="event-log">
      {events.slice(-4).map((e, i) => (
        <div key={i} className="event-row">{e}</div>
      ))}
    </div>
  );
}

interface BuyModalProps {
  tileIdx: number;
  price: number;
  myMoney: number;
  onBuy: () => void;
  onSkip: () => void;
}

export function BuyModal({ tileIdx, price, myMoney, onBuy, onSkip }: BuyModalProps) {
  const tile = TILES[tileIdx];
  const bandColor =
    tile.kind === "property" && tile.group ? COLOR_GROUP_HEX[tile.group]
    : tile.kind === "railroad" ? RAILROAD_HEX
    : tile.kind === "utility" ? UTILITY_HEX
    : "#888";
  const base = tile.baseRent ?? 0;
  const mono = tile.rentWithMonopoly ?? base * 2;
  const canAfford = myMoney >= price;

  let bodyText = "";
  if (tile.kind === "property") {
    bodyText = `Price: $${price} · Base rent: $${base} · With monopoly: $${mono}`;
  } else if (tile.kind === "railroad") {
    bodyText = `Price: $${price} · Rent: $25 (1 RR) → $50 → $100 → $200 (4 RR)`;
  } else if (tile.kind === "utility") {
    bodyText = `Price: $${price} · Rent: 4×dice (1 utility) or 10×dice (both)`;
  } else {
    bodyText = `Price: $${price}`;
  }

  return (
    <div className="buy-modal-backdrop">
      <div className="buy-modal">
        <div className="buy-modal-band" style={{ background: bandColor }}>
          {tile.name}
        </div>
        <div className="buy-modal-body">
          <p className="buy-modal-info">{bodyText}</p>
          <div className="buy-modal-cash">Your cash: <strong>${myMoney.toLocaleString()}</strong></div>
          {!canAfford && (
            <div className="buy-modal-warn">Not enough money to buy.</div>
          )}
          <div className="buy-modal-buttons">
            <button className="btn btn-primary" onClick={onBuy} disabled={!canAfford}>
              Buy for ${price}
            </button>
            <button className="btn btn-secondary" onClick={onSkip}>
              Skip
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
