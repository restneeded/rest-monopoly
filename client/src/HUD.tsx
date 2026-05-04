// In-game HUD: top bar of player cards, bottom-right roll panel, log strip,
// buy modal, money-flash pulses.
//
// Phase 6 additions:
//   - CardModal: auto-dismissing card draw display, themed for chance/CC.
//   - PlayerStrip property panel shows jail-free card counts when held.
//   - DicePanel "Use Jail-Free Card" buttons in the in-jail variant.

import { useEffect, useState } from "react";
import type { BuildingState, GamePlayer, GameState, LastCardDrawn, Player } from "./types";
import { TILES, COLOR_GROUP_HEX, RAILROAD_HEX, UTILITY_HEX, colorGroupTiles, type ColorGroup } from "./board";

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
  building: Record<number, BuildingState>;
  moneyPulses: Record<string, Pulse>;
  onBuildHouse: (tileIdx: number) => void;
  onSellHouse: (tileIdx: number) => void;
  onMortgage: (tileIdx: number) => void;
  onUnmortgage: (tileIdx: number) => void;
}

export function PlayerStrip({ players, lobbyPlayers, currentTurnIdx, selfId, ownership, building, moneyPulses, onBuildHouse, onSellHouse, onMortgage, onUnmortgage }: PlayerStripProps) {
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
        const jfTotal = (p.jailFreeCards?.chance ?? 0) + (p.jailFreeCards?.cc ?? 0);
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
              {jfTotal > 0 && <span className="pcard-jf-tag">🎴 {jfTotal}</span>}
              <span className="caret">{open ? "▾" : "▸"}</span>
            </button>
            {open && (
              <div className="pcard-prop-list">
                {jfTotal > 0 && (
                  <div className="pcard-prop-jf">
                    🎴 Jail-free cards: <strong>{jfTotal}</strong>
                    {" "}({p.jailFreeCards.chance} Chance, {p.jailFreeCards.cc} CC)
                  </div>
                )}
                {owned.length > 0 ? (
                  isSelf ? (
                    <PropertyControls
                      owned={owned}
                      myMoney={p.money}
                      ownership={ownership}
                      building={building}
                      onBuildHouse={onBuildHouse}
                      onSellHouse={onSellHouse}
                      onMortgage={onMortgage}
                      onUnmortgage={onUnmortgage}
                    />
                  ) : owned.map((idx) => {
                    const t = TILES[idx];
                    const dotColor =
                      t.kind === "property" && t.group ? COLOR_GROUP_HEX[t.group]
                      : t.kind === "railroad" ? RAILROAD_HEX
                      : t.kind === "utility" ? UTILITY_HEX
                      : "#888";
                    const b = building[idx];
                    const housesIcon = b && b.houses === 5 ? " 🏨" : b && b.houses > 0 ? " " + "🏠".repeat(b.houses) : "";
                    const mort = b?.mortgaged ? " (mortgaged)" : "";
                    return (
                      <div key={idx} className="pcard-prop-row">
                        <span className="prop-dot" style={{ background: dotColor }} />
                        <span className="prop-name">{t.name}{housesIcon}{mort}</span>
                      </div>
                    );
                  })
                ) : <div className="pcard-prop-empty">— no properties yet —</div>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

interface PropertyControlsProps {
  owned: number[];
  myMoney: number;
  ownership: Record<number, string>;
  building: Record<number, BuildingState>;
  onBuildHouse: (tileIdx: number) => void;
  onSellHouse: (tileIdx: number) => void;
  onMortgage: (tileIdx: number) => void;
  onUnmortgage: (tileIdx: number) => void;
}

/**
 * Phase 7: list of owned properties, grouped by color group when applicable.
 * For each color group the player fully owns + none mortgaged: shows
 * +House / -House controls per property (with even-build/even-sell state).
 * For all owned properties: shows mortgage / unmortgage toggle.
 */
function PropertyControls({ owned, myMoney, ownership, building, onBuildHouse, onSellHouse, onMortgage, onUnmortgage }: PropertyControlsProps) {
  // Partition owned tiles by color group + non-property buyables.
  const propsByGroup: Record<string, number[]> = {};
  const nonPropBuyables: number[] = [];
  for (const idx of owned) {
    const t = TILES[idx];
    if (t.kind === "property" && t.group) {
      (propsByGroup[t.group] ||= []).push(idx);
    } else {
      nonPropBuyables.push(idx);
    }
  }

  const groups = Object.keys(propsByGroup) as ColorGroup[];

  function renderProperty(idx: number) {
    const t = TILES[idx];
    if (t.kind !== "property" || !t.group) return null;
    const groupTilesIdxs = colorGroupTiles(t.group);
    const ownsAllInGroup = groupTilesIdxs.every((i) => ownership[i] !== undefined);
    const ownAll = groupTilesIdxs.every((i) => ownership[i] === ownership[idx]);
    const groupHasMortgaged = groupTilesIdxs.some((i) => building[i]?.mortgaged);
    const b = building[idx] ?? { houses: 0, mortgaged: false };
    const houseCost = t.houseCost ?? 0;

    // Even-build: buildable iff this house count <= MIN of others.
    let minOther = Infinity;
    let maxOther = 0;
    for (const i of groupTilesIdxs) {
      if (i === idx) continue;
      const c = building[i]?.houses ?? 0;
      if (c < minOther) minOther = c;
      if (c > maxOther) maxOther = c;
    }
    const canBuild =
      ownAll &&
      ownsAllInGroup &&
      !groupHasMortgaged &&
      b.houses < 5 &&
      b.houses <= minOther &&
      myMoney >= houseCost;

    const buildTip = !ownAll
      ? "Need full color group"
      : groupHasMortgaged
      ? "Cannot build with mortgaged property in group"
      : b.houses >= 5
      ? "Already a hotel"
      : b.houses > minOther
      ? "Build on smaller properties first (even-build rule)"
      : myMoney < houseCost
      ? `Need $${houseCost}`
      : `Build for $${houseCost}`;

    const canSell = b.houses >= 1 && b.houses >= maxOther;
    const sellTip = b.houses < 1
      ? "No houses to sell"
      : b.houses < maxOther
      ? "Sell from larger properties first (even-sell rule)"
      : `Sell for +$${Math.floor(houseCost / 2)}`;

    const houseIcon =
      b.houses === 5 ? "🏨" :
      b.houses > 0 ? "🏠".repeat(b.houses) :
      "";
    const dotColor = COLOR_GROUP_HEX[t.group];
    const groupHasHouses = groupTilesIdxs.some((i) => (building[i]?.houses ?? 0) > 0);
    const canMortgage = !b.mortgaged && !groupHasHouses;
    const mortgageVal = Math.floor((t.price ?? 0) / 2);
    const unmortgageCost = Math.ceil(((t.price ?? 0) * 11) / 20);
    const canUnmortgage = b.mortgaged && myMoney >= unmortgageCost;

    return (
      <div key={idx} className={`pcard-prop-row prop-row-buildings ${b.mortgaged ? "prop-row-mortgaged" : ""}`}>
        <div className="prop-row-top">
          <span className="prop-dot" style={{ background: dotColor }} />
          <span className="prop-name">{t.name}</span>
          <span className="prop-houses">{houseIcon}</span>
        </div>
        <div className="prop-row-buttons">
          <button
            className="btn-mini btn-build"
            disabled={!canBuild}
            title={buildTip}
            onClick={() => onBuildHouse(idx)}
          >
            +🏠 ${houseCost}
          </button>
          <button
            className="btn-mini btn-sell"
            disabled={!canSell}
            title={sellTip}
            onClick={() => onSellHouse(idx)}
          >
            −🏠
          </button>
          {b.mortgaged ? (
            <button
              className="btn-mini btn-unmortgage"
              disabled={!canUnmortgage}
              title={canUnmortgage ? `Unmortgage for $${unmortgageCost}` : `Need $${unmortgageCost}`}
              onClick={() => onUnmortgage(idx)}
            >
              Unmortgage ${unmortgageCost}
            </button>
          ) : (
            <button
              className="btn-mini btn-mortgage"
              disabled={!canMortgage}
              title={!canMortgage ? "Sell houses in this group first" : `Mortgage for +$${mortgageVal}`}
              onClick={() => onMortgage(idx)}
            >
              Mortgage +${mortgageVal}
            </button>
          )}
        </div>
      </div>
    );
  }

  function renderNonProperty(idx: number) {
    const t = TILES[idx];
    const b = building[idx] ?? { houses: 0, mortgaged: false };
    const dotColor = t.kind === "railroad" ? RAILROAD_HEX : UTILITY_HEX;
    const mortgageVal = Math.floor((t.price ?? 0) / 2);
    const unmortgageCost = Math.ceil(((t.price ?? 0) * 11) / 20);
    const canUnmortgage = b.mortgaged && myMoney >= unmortgageCost;
    return (
      <div key={idx} className={`pcard-prop-row prop-row-buildings ${b.mortgaged ? "prop-row-mortgaged" : ""}`}>
        <div className="prop-row-top">
          <span className="prop-dot" style={{ background: dotColor }} />
          <span className="prop-name">{t.name}</span>
        </div>
        <div className="prop-row-buttons">
          {b.mortgaged ? (
            <button
              className="btn-mini btn-unmortgage"
              disabled={!canUnmortgage}
              title={canUnmortgage ? `Unmortgage for $${unmortgageCost}` : `Need $${unmortgageCost}`}
              onClick={() => onUnmortgage(idx)}
            >
              Unmortgage ${unmortgageCost}
            </button>
          ) : (
            <button
              className="btn-mini btn-mortgage"
              onClick={() => onMortgage(idx)}
              title={`Mortgage for +$${mortgageVal}`}
            >
              Mortgage +${mortgageVal}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="property-controls">
      {groups.map((g) => (
        <div key={g} className="prop-group">
          <div className="prop-group-header">
            <span className="prop-group-dot" style={{ background: COLOR_GROUP_HEX[g] }} />
            <span className="prop-group-name">{g}</span>
          </div>
          {propsByGroup[g].sort((a, b) => a - b).map((idx) => renderProperty(idx))}
        </div>
      ))}
      {nonPropBuyables.length > 0 && (
        <div className="prop-group">
          <div className="prop-group-header">
            <span className="prop-group-name">Other</span>
          </div>
          {nonPropBuyables.sort((a, b) => a - b).map((idx) => renderNonProperty(idx))}
        </div>
      )}
    </div>
  );
}

interface DicePanelProps {
  gameState: GameState;
  selfId: string;
  onRoll: () => void;
  rolling: boolean;
  onUseJailFree?: (source: "chance" | "cc") => void;
}

export function DicePanel({ gameState, selfId, onRoll, rolling, onUseJailFree }: DicePanelProps) {
  const me = gameState.players.find((p) => p.socketId === selfId);
  const active = gameState.players[gameState.currentTurnIdx];
  const isMyTurn = active && active.socketId === selfId;
  const canRoll = isMyTurn && gameState.turnPhase === "awaiting-roll" && !rolling && me && !me.disconnected;
  const [d1, d2] = gameState.lastRoll ?? [null, null];
  const inJail = isMyTurn && me?.inJail && gameState.turnPhase === "awaiting-roll";
  const jfChance = me?.jailFreeCards?.chance ?? 0;
  const jfCC = me?.jailFreeCards?.cc ?? 0;

  return (
    <div className="dice-panel">
      {gameState.lastRoll && d1 != null && d2 != null && (
        <div className="dice-row" style={{ justifyContent: "center" }}>
          <span className="dice-eq">last roll: {d1} + {d2} = {d1 + d2}</span>
          {gameState.lastMove?.isDoubles && <span className="dice-doubles">DOUBLES!</span>}
        </div>
      )}

      {inJail && (jfChance > 0 || jfCC > 0) && onUseJailFree && (
        <div className="jail-free-row">
          {jfChance > 0 && (
            <button className="btn btn-secondary jf-btn" onClick={() => onUseJailFree("chance")}>
              Use Jail Free (Chance · {jfChance})
            </button>
          )}
          {jfCC > 0 && (
            <button className="btn btn-secondary jf-btn" onClick={() => onUseJailFree("cc")}>
              Use Jail Free (CC · {jfCC})
            </button>
          )}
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

interface CardModalProps {
  card: LastCardDrawn;
  isActive: boolean;
  /** Called when the active player's modal auto-dismisses or is OK'd. */
  onAck: () => void;
  /** ms before auto-dismiss. */
  autoDismissMs?: number;
}

/**
 * Card-draw modal. Shown on every client whenever a card is drawn (gated by
 * turnPhase==='showing-card'). Auto-dismisses after `autoDismissMs`. Only the
 * active player's client emits `game:card-acked`.
 *
 * The card flips from rotateY(180deg) → rotateY(0) on mount; the inner
 * content fades in.
 */
export function CardModal({ card, isActive, onAck, autoDismissMs = 2500 }: CardModalProps) {
  const [acked, setAcked] = useState(false);

  useEffect(() => {
    setAcked(false);
    if (!isActive) return;
    const t = window.setTimeout(() => {
      if (!acked) {
        setAcked(true);
        onAck();
      }
    }, autoDismissMs);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.seq, isActive, autoDismissMs]);

  const isChance = card.deck === "chance";
  const deckLabel = isChance ? "CHANCE" : "COMMUNITY CHEST";
  const deckClass = isChance ? "card-modal-chance" : "card-modal-cc";

  const handleOk = () => {
    if (acked) return;
    setAcked(true);
    if (isActive) onAck();
  };

  return (
    <div className="card-modal-backdrop">
      <div className={`card-modal ${deckClass}`} key={card.seq}>
        <div className="card-modal-flipper">
          <div className="card-modal-front">
            <div className="card-modal-deck">{deckLabel}</div>
            <div className="card-modal-icon">{isChance ? "?" : "⌂"}</div>
            <div className="card-modal-text">{card.text}</div>
            <div className="card-modal-foot">
              <span className="card-modal-drawer">{card.playerName}</span>
              <button className="btn btn-secondary card-modal-ok" onClick={handleOk}>
                OK
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
