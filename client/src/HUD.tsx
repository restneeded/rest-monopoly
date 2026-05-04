// In-game HUD components.
//
// Phase 13 redesign:
//   - PlayerStrip simplified to a horizontal info row at the top (no inline
//     property controls — those moved to the right-rail MyPropertiesPanel for
//     self, and a tiny clickable list for other players).
//   - DicePanel reskinned as a HUGE bottom action bar (Roll vs Waiting vs
//     Trade-only) so it's always obvious what to do.
//   - NEW MyPropertiesPanel: collapsible right-rail with color-grouped
//     property cards + mortgage / build / sell controls.
//   - NEW SimpleTradeModal: 3-step partner→offer→confirm flow with big
//     clickable mini-cards, sliders, and a clear send button.
//   - IncomingTradeModal restyled with bigger "Accept" / "Decline" buttons +
//     slide-in animation.
//   - EventLog widened a touch (last 6 events).
// Server protocol unchanged — `game:propose-trade` / `game:respond-trade`
// payload shape is identical.

import { useEffect, useMemo, useState } from "react";
import type {
  BuildingState, GamePlayer, GameState, LastCardDrawn, Player,
  PendingTrade, TradeBundle,
} from "./types";
import { TILES, COLOR_GROUP_HEX, RAILROAD_HEX, UTILITY_HEX, colorGroupTiles, type ColorGroup } from "./board";

interface Pulse {
  delta: number;
  key: number;
  label: string;
}

// ---------------------------------------------------------------------------
// PlayerStrip — top horizontal row.
// ---------------------------------------------------------------------------
interface PlayerStripProps {
  players: GamePlayer[];
  lobbyPlayers: Player[];
  currentTurnIdx: number;
  selfId: string;
  ownership: Record<number, string>;
  building: Record<number, BuildingState>;
  moneyPulses: Record<string, Pulse>;
}

export function PlayerStrip({ players, lobbyPlayers, currentTurnIdx, selfId, ownership, building, moneyPulses }: PlayerStripProps) {
  const [openOwnerId, setOpenOwnerId] = useState<string | null>(null);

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
            className={`pcard pcard-v2 ${isActive ? "pcard-active" : ""} ${p.disconnected ? "pcard-off" : ""} ${p.bankrupt ? "pcard-bankrupt" : ""} ${flashClass}`}
            data-pulse-key={pulse?.key}
            data-socket-id={p.socketId}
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
              {p.bankrupt && <span className="tag tag-bankrupt">BANKRUPT</span>}
            </div>
            <div className="pcard-money">${p.money.toLocaleString()}</div>
            <div className="pcard-bot">
              {p.inJail ? (
                <span className="pcard-jail">In jail · {p.jailTurns}/3</span>
              ) : p.position === 0 ? (
                <span className="pcard-tile">On Go</span>
              ) : (
                <span className="pcard-tile" title={TILES[p.position]?.name ?? `tile ${p.position}`}>
                  {(TILES[p.position]?.name ?? `Tile ${p.position}`)}
                </span>
              )}
            </div>
            {/* Self never expands here — uses MyPropertiesPanel rail. */}
            {!isSelf && (
              <button
                className="pcard-props"
                onClick={() => setOpenOwnerId(open ? null : p.socketId)}
                title="View their properties"
              >
                <span className="pcard-stat-label">Properties</span>
                <strong className="pcard-stat-value">{owned.length}</strong>
                {jfTotal > 0 && <span className="pcard-jf-tag">{jfTotal}× JF</span>}
                <span className="caret">{open ? "▾" : "▸"}</span>
              </button>
            )}
            {isSelf && (
              <div className="pcard-self-summary">
                <span className="pcard-stat-label">Properties</span>
                <strong className="pcard-stat-value">{owned.length}</strong>
                {jfTotal > 0 && <span className="pcard-jf-tag">{jfTotal}× JF</span>}
              </div>
            )}
            {!isSelf && open && (
              <div className="pcard-prop-list">
                {jfTotal > 0 && (
                  <div className="pcard-prop-jf">
                    🎴 Jail-free: <strong>{jfTotal}</strong>
                    {" "}({p.jailFreeCards.chance} Ch, {p.jailFreeCards.cc} CC)
                  </div>
                )}
                {owned.length > 0 ? owned.map((idx) => {
                  const t = TILES[idx];
                  const dotColor =
                    t.kind === "property" && t.group ? COLOR_GROUP_HEX[t.group]
                    : t.kind === "railroad" ? RAILROAD_HEX
                    : t.kind === "utility" ? UTILITY_HEX
                    : "#888";
                  const b = building[idx];
                  const housesIcon = b && b.houses === 5 ? " 🏨" : b && b.houses > 0 ? " " + "🏠".repeat(b.houses) : "";
                  const mort = b?.mortgaged ? " (M)" : "";
                  return (
                    <div key={idx} className="pcard-prop-row">
                      <span className="prop-dot" style={{ background: dotColor }} />
                      <span className="prop-name">{t.name}{housesIcon}{mort}</span>
                    </div>
                  );
                }) : <div className="pcard-prop-empty">— no properties yet —</div>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// MyPropertiesPanel — right-rail collapsible panel with mortgage/build/sell.
// ---------------------------------------------------------------------------
interface MyPropertiesPanelProps {
  selfId: string;
  myMoney: number;
  ownership: Record<number, string>;
  building: Record<number, BuildingState>;
  onBuildHouse: (tileIdx: number) => void;
  onSellHouse: (tileIdx: number) => void;
  onMortgage: (tileIdx: number) => void;
  onUnmortgage: (tileIdx: number) => void;
}

export function MyPropertiesPanel({ selfId, myMoney, ownership, building, onBuildHouse, onSellHouse, onMortgage, onUnmortgage }: MyPropertiesPanelProps) {
  const [open, setOpen] = useState(true);

  const owned = useMemo(() => {
    const o: number[] = [];
    for (const [k, v] of Object.entries(ownership)) {
      if (v === selfId) o.push(Number(k));
    }
    o.sort((a, b) => a - b);
    return o;
  }, [ownership, selfId]);

  return (
    <div className={`my-props-rail ${open ? "" : "my-props-rail-closed"}`}>
      <button className="my-props-toggle" onClick={() => setOpen((o) => !o)}>
        {open ? "▸" : "◂"} My Properties <span className="my-props-count">{owned.length}</span>
      </button>
      {open && (
        <div className="my-props-body">
          {owned.length === 0 ? (
            <div className="my-props-empty">No properties yet — buy one when you land on it.</div>
          ) : (
            <PropertyControls
              owned={owned}
              myMoney={myMoney}
              ownership={ownership}
              building={building}
              onBuildHouse={onBuildHouse}
              onSellHouse={onSellHouse}
              onMortgage={onMortgage}
              onUnmortgage={onUnmortgage}
            />
          )}
        </div>
      )}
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

function PropertyControls({ owned, myMoney, ownership, building, onBuildHouse, onSellHouse, onMortgage, onUnmortgage }: PropertyControlsProps) {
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

    let minOther = Infinity;
    let maxOther = 0;
    for (const i of groupTilesIdxs) {
      if (i === idx) continue;
      const c = building[i]?.houses ?? 0;
      if (c < minOther) minOther = c;
      if (c > maxOther) maxOther = c;
    }
    const canBuild =
      ownAll && ownsAllInGroup && !groupHasMortgaged &&
      b.houses < 5 && b.houses <= minOther && myMoney >= houseCost;

    const buildTip = !ownAll
      ? "Need full color group"
      : groupHasMortgaged ? "Sell mortgages first"
      : b.houses >= 5 ? "Already a hotel"
      : b.houses > minOther ? "Build evenly"
      : myMoney < houseCost ? `Need $${houseCost}`
      : `+ House $${houseCost}`;

    const canSell = b.houses >= 1 && b.houses >= maxOther;
    const sellTip = b.houses < 1 ? "No houses" : b.houses < maxOther ? "Sell evenly" : `Sell +$${Math.floor(houseCost / 2)}`;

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
          <button className="btn-mini btn-build" disabled={!canBuild} title={buildTip} onClick={() => onBuildHouse(idx)}>+🏠 ${houseCost}</button>
          <button className="btn-mini btn-sell" disabled={!canSell} title={sellTip} onClick={() => onSellHouse(idx)}>−🏠</button>
          {b.mortgaged ? (
            <button className="btn-mini btn-unmortgage" disabled={!canUnmortgage} title={canUnmortgage ? `Unmortgage $${unmortgageCost}` : `Need $${unmortgageCost}`} onClick={() => onUnmortgage(idx)}>Unmortgage ${unmortgageCost}</button>
          ) : (
            <button className="btn-mini btn-mortgage" disabled={!canMortgage} title={!canMortgage ? "Sell houses first" : `Mortgage +$${mortgageVal}`} onClick={() => onMortgage(idx)}>Mortgage +${mortgageVal}</button>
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
            <button className="btn-mini btn-unmortgage" disabled={!canUnmortgage} title={canUnmortgage ? `Unmortgage $${unmortgageCost}` : `Need $${unmortgageCost}`} onClick={() => onUnmortgage(idx)}>Unmortgage ${unmortgageCost}</button>
          ) : (
            <button className="btn-mini btn-mortgage" onClick={() => onMortgage(idx)} title={`Mortgage +$${mortgageVal}`}>Mortgage +${mortgageVal}</button>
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

// ---------------------------------------------------------------------------
// DicePanel — bottom-center action bar.
// ---------------------------------------------------------------------------
interface DicePanelProps {
  gameState: GameState;
  selfId: string;
  onRoll: () => void;
  rolling: boolean;
  onUseJailFree?: (source: "chance" | "cc") => void;
  onOpenTrade: () => void;
  tradeEnabled: boolean;
  hasIncomingTrade: boolean;
}

export function DicePanel({ gameState, selfId, onRoll, rolling, onUseJailFree, onOpenTrade, tradeEnabled, hasIncomingTrade }: DicePanelProps) {
  const me = gameState.players.find((p) => p.socketId === selfId);
  const active = gameState.players[gameState.currentTurnIdx];
  const isMyTurn = !!(active && active.socketId === selfId);
  const canRoll = isMyTurn && gameState.turnPhase === "awaiting-roll" && !rolling && me && !me.disconnected;
  const [d1, d2] = gameState.lastRoll ?? [null, null];
  const inJail = isMyTurn && me?.inJail && gameState.turnPhase === "awaiting-roll";
  const jfChance = me?.jailFreeCards?.chance ?? 0;
  const jfCC = me?.jailFreeCards?.cc ?? 0;

  return (
    <div className="action-bar">
      <div className="action-bar-left">
        {gameState.lastRoll && d1 != null && d2 != null && (
          <div className="action-bar-roll">
            <span className="dice-eq">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="3"/>
              </svg>
              {d1} + {d2} = <strong>{d1 + d2}</strong>
            </span>
            {gameState.lastMove?.isDoubles && <span className="dice-doubles">DOUBLES!</span>}
          </div>
        )}
      </div>
      <div className="action-bar-center">
        {inJail && (jfChance > 0 || jfCC > 0) && onUseJailFree && (
          <div className="jail-free-row">
            {jfChance > 0 && (
              <button className="btn btn-secondary jf-btn" onClick={() => onUseJailFree("chance")}>
                Jail-Free (Ch · {jfChance})
              </button>
            )}
            {jfCC > 0 && (
              <button className="btn btn-secondary jf-btn" onClick={() => onUseJailFree("cc")}>
                Jail-Free (CC · {jfCC})
              </button>
            )}
          </div>
        )}
        {isMyTurn ? (
          <button
            className="action-roll-btn"
            onClick={onRoll}
            disabled={!canRoll}
            title={canRoll ? "Roll the dice" : rolling ? "Rolling…" : "Animating…"}
          >
            {rolling ? "Rolling…" : gameState.turnPhase === "awaiting-roll" ? (
              <>
                <svg className="icon-dice" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="3" width="18" height="18" rx="3"/>
                  <circle cx="8.5" cy="8.5" r="1.4" fill="currentColor" stroke="none"/>
                  <circle cx="15.5" cy="8.5" r="1.4" fill="currentColor" stroke="none"/>
                  <circle cx="8.5" cy="15.5" r="1.4" fill="currentColor" stroke="none"/>
                  <circle cx="15.5" cy="15.5" r="1.4" fill="currentColor" stroke="none"/>
                  <circle cx="12"  cy="12"  r="1.4" fill="currentColor" stroke="none"/>
                </svg>
                <span>Roll Dice</span>
              </>
            ) : "Animating…"}
          </button>
        ) : (
          <div className="action-wait">
            <span className="action-wait-spinner" />
            Waiting for <strong>{active?.name ?? "…"}</strong>
          </div>
        )}
      </div>
      <div className="action-bar-right">
        <button
          className={`action-trade-btn ${hasIncomingTrade ? "action-trade-btn-incoming" : ""}`}
          onClick={onOpenTrade}
          disabled={!tradeEnabled}
          title="Propose a trade"
        >
          <svg className="icon-trade" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
            <path d="M3 8h11l-3-3M21 16H10l3 3"/>
          </svg>
          Trade {hasIncomingTrade && <span className="trade-badge">!</span>}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// EventLog
// ---------------------------------------------------------------------------
interface EventLogProps {
  events: string[];
}

export function EventLog({ events }: EventLogProps) {
  if (!events.length) return null;
  return (
    <div className="event-log">
      {events.slice(-6).map((e, i, arr) => (
        <div key={i} className="event-row" style={{ opacity: 0.4 + (0.6 * (i + 1)) / arr.length }}>{e}</div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// BuyModal
// ---------------------------------------------------------------------------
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

  const groupSlug =
    tile.kind === "property" && tile.group
      ? tile.group === "blue" ? "dark-blue" : tile.group
      : null;
  const bandStyle: React.CSSProperties = groupSlug
    ? {
        backgroundImage: `linear-gradient(180deg, rgba(0,0,0,0.0) 0%, rgba(0,0,0,0.45) 100%), url('/art/banner-${groupSlug}.png')`,
        backgroundSize: "cover",
        backgroundPosition: "center",
        ["--band-color" as string]: bandColor,
      } as React.CSSProperties
    : { background: bandColor, ["--band-color" as string]: bandColor } as React.CSSProperties;

  // Phase 15: structured rent rows instead of one long overflow-prone string.
  // Clean tabulated layout — base / monopoly / each house / hotel.
  type Row = { label: string; value: string };
  const rentRows: Row[] = [];
  if (tile.kind === "property") {
    rentRows.push({ label: "Base rent", value: `$${base}` });
    rentRows.push({ label: "With monopoly", value: `$${mono}` });
    if (tile.houseRents) {
      const hr = tile.houseRents;
      rentRows.push({ label: "1 House", value: `$${hr[0]}` });
      rentRows.push({ label: "2 Houses", value: `$${hr[1]}` });
      rentRows.push({ label: "3 Houses", value: `$${hr[2]}` });
      rentRows.push({ label: "4 Houses", value: `$${hr[3]}` });
      rentRows.push({ label: "Hotel", value: `$${hr[4]}` });
    }
    if (tile.houseCost != null) rentRows.push({ label: "House cost", value: `$${tile.houseCost}` });
  } else if (tile.kind === "railroad") {
    rentRows.push({ label: "Rent (1 RR)", value: "$25" });
    rentRows.push({ label: "2 RRs", value: "$50" });
    rentRows.push({ label: "3 RRs", value: "$100" });
    rentRows.push({ label: "4 RRs", value: "$200" });
  } else if (tile.kind === "utility") {
    rentRows.push({ label: "Rent (1 utility)", value: "4 × dice" });
    rentRows.push({ label: "Both utilities", value: "10 × dice" });
  }

  return (
    <div className="buy-modal-backdrop">
      <div className="buy-modal">
        <div className="buy-modal-band" style={bandStyle}>
          {tile.name}
        </div>
        <div className="buy-modal-body">
          <div className="buy-modal-price">
            <span className="dollar">$</span>{price.toLocaleString()}
          </div>
          {rentRows.length > 0 && (
            <table className="buy-modal-rent-table">
              <tbody>
                {rentRows.map((r) => (
                  <tr key={r.label}>
                    <td>{r.label}</td>
                    <td>{r.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="buy-modal-cash">
            Your cash: <strong>${myMoney.toLocaleString()}</strong>
          </div>
          {!canAfford && <div className="buy-modal-warn">Not enough money to buy.</div>}
          <div className="buy-modal-buttons">
            <button className="btn btn-primary" onClick={onBuy} disabled={!canAfford}>
              Buy for ${price.toLocaleString()}
            </button>
            <button className="btn btn-secondary" onClick={onSkip}>Skip</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// CardModal (unchanged from phase 12)
// ---------------------------------------------------------------------------
interface CardModalProps {
  card: LastCardDrawn;
  isActive: boolean;
  onAck: () => void;
  autoDismissMs?: number;
}

export function CardModal({ card, isActive, onAck, autoDismissMs = 2500 }: CardModalProps) {
  const [acked, setAcked] = useState(false);
  const [phase, setPhase] = useState<"rising" | "open" | "closing">("rising");

  useEffect(() => {
    setAcked(false);
    setPhase("rising");
    const tFlip = window.setTimeout(() => setPhase("open"), 250);
    if (!isActive) return () => { window.clearTimeout(tFlip); };
    const tDismiss = window.setTimeout(() => {
      if (!acked) {
        setAcked(true);
        setPhase("closing");
        window.setTimeout(() => onAck(), 500);
      }
    }, autoDismissMs);
    return () => {
      window.clearTimeout(tFlip);
      window.clearTimeout(tDismiss);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.seq, isActive, autoDismissMs]);

  const isChance = card.deck === "chance";
  const deckLabel = isChance ? "CHANCE" : "COMMUNITY CHEST";
  const deckClass = isChance ? "card-modal-chance" : "card-modal-cc";

  const handleOk = () => {
    if (acked) return;
    setAcked(true);
    setPhase("closing");
    if (isActive) {
      window.setTimeout(() => onAck(), 500);
    }
  };

  const phaseClass =
    phase === "rising" ? "card-phase-rising"
    : phase === "open" ? "card-phase-open"
    : "card-phase-closing";

  return (
    <div className="card-modal-backdrop">
      <div className={`card-modal ${deckClass} ${phaseClass}`} key={card.seq}>
        <div className="card-modal-flipper">
          <div className="card-modal-back">
            <div className="card-modal-back-icon">{isChance ? "?" : "⌂"}</div>
            <div className="card-modal-back-deck">{deckLabel}</div>
          </div>
          <div
            className="card-modal-front"
            style={{
              backgroundImage: `url('/art/card-${isChance ? "chance" : "cc"}.png')`,
              backgroundSize: "cover",
              backgroundPosition: "center",
              justifyContent: "flex-end",
            }}
          >
            <div className="card-modal-deck" style={{ display: "none" }}>{deckLabel}</div>
            <div className="card-modal-icon" style={{ display: "none" }}>{isChance ? "?" : "⌂"}</div>
            <div
              className="card-modal-text"
              style={{
                background: "linear-gradient(to top, rgba(0,0,0,0.85), rgba(0,0,0,0.55) 60%, transparent)",
                padding: "24px 14px 16px",
                borderRadius: 8,
                color: "#ffffff",
                textShadow: "0 2px 6px rgba(0,0,0,0.85)",
                flex: "0 0 auto",
              }}
            >{card.text}</div>
            <div
              className="card-modal-foot"
              style={{
                color: "#ffffff",
                borderTop: "1px solid rgba(255,255,255,0.35)",
                background: "rgba(0,0,0,0.55)",
                padding: "10px 14px",
              }}
            >
              <span className="card-modal-drawer">{card.playerName}</span>
              <button className="btn btn-secondary card-modal-ok" onClick={handleOk}>OK</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ===========================================================================
// SimpleTradeModal — phase 13 redesign.
// ===========================================================================
interface SimpleTradeModalProps {
  selfId: string;
  players: GamePlayer[];
  ownership: Record<number, string>;
  building: Record<number, BuildingState>;
  myMoney: number;
  myJailFree: { chance: number; cc: number };
  onSend: (targetId: string, give: TradeBundle, want: TradeBundle) => void;
  onClose: () => void;
}

function tileColor(idx: number): string {
  const t = TILES[idx];
  if (t.kind === "property" && t.group) return COLOR_GROUP_HEX[t.group];
  if (t.kind === "railroad") return RAILROAD_HEX;
  if (t.kind === "utility") return UTILITY_HEX;
  return "#888";
}

interface PropMiniCardProps {
  idx: number;
  selected: boolean;
  blocked: boolean;
  blockedReason: string;
  onToggle: () => void;
  building: Record<number, BuildingState>;
}

function PropMiniCard({ idx, selected, blocked, blockedReason, onToggle, building }: PropMiniCardProps) {
  const t = TILES[idx];
  const b = building[idx];
  const houseIcon = b && b.houses === 5 ? "🏨" : b && b.houses > 0 ? "🏠".repeat(b.houses) : "";
  const mortgaged = b?.mortgaged;
  const price = t.price ?? 0;
  return (
    <button
      className={`pmini-card ${selected ? "pmini-on" : ""} ${blocked ? "pmini-blocked" : ""} ${mortgaged ? "pmini-mortgaged" : ""}`}
      onClick={blocked ? undefined : onToggle}
      title={blocked ? blockedReason : selected ? "Remove from offer" : "Add to offer"}
      disabled={blocked}
    >
      <div className="pmini-band" style={{ background: tileColor(idx) }} />
      <div className="pmini-body">
        <div className="pmini-name">{t.name}</div>
        <div className="pmini-meta">${price}{houseIcon ? ` · ${houseIcon}` : ""}{mortgaged ? " · M" : ""}</div>
      </div>
      {selected && <div className="pmini-check">✓</div>}
    </button>
  );
}

interface MoneySliderProps {
  label: string;
  value: number;
  max: number;
  onChange: (v: number) => void;
  color: string;
}

function MoneySlider({ label, value, max, onChange, color }: MoneySliderProps) {
  return (
    <div className="money-slider">
      <div className="money-slider-row">
        <span className="money-slider-label">{label}</span>
        <span className="money-slider-value" style={{ color }}>${value.toLocaleString()}</span>
      </div>
      <input
        type="range"
        min={0}
        max={Math.max(max, 0)}
        step={Math.max(1, Math.floor(Math.max(max, 1) / 100)) || 1}
        value={Math.min(value, max)}
        onChange={(e) => onChange(Math.max(0, Math.min(max, Math.floor(Number(e.target.value) || 0))))}
        className="money-slider-input"
        style={{ accentColor: color }}
      />
      <div className="money-slider-cap">max ${max.toLocaleString()}</div>
    </div>
  );
}

export function SimpleTradeModal(props: SimpleTradeModalProps) {
  const { selfId, players, ownership, building, myMoney, myJailFree, onSend, onClose } = props;
  const candidates = players.filter((p) => p.socketId !== selfId && !p.bankrupt && !p.disconnected);
  const autoSelectId = candidates.length === 1 ? candidates[0].socketId : "";
  const [step, setStep] = useState<"partner" | "offer">(autoSelectId ? "offer" : "partner");
  const [targetId, setTargetId] = useState<string>(autoSelectId);
  const [giveMoney, setGiveMoney] = useState(0);
  const [wantMoney, setWantMoney] = useState(0);
  const [giveProps, setGiveProps] = useState<Set<number>>(new Set());
  const [wantProps, setWantProps] = useState<Set<number>>(new Set());
  const [giveJF, setGiveJF] = useState<{ chance: number; cc: number }>({ chance: 0, cc: 0 });
  const [wantJF, setWantJF] = useState<{ chance: number; cc: number }>({ chance: 0, cc: 0 });

  const target = players.find((p) => p.socketId === targetId) ?? null;

  const myProps = useMemo(() => {
    const o: number[] = [];
    for (const [k, v] of Object.entries(ownership)) if (v === selfId) o.push(Number(k));
    o.sort((a, b) => a - b);
    return o;
  }, [ownership, selfId]);

  const targetSocketId = target?.socketId;
  const targetProps = useMemo(() => {
    if (!targetSocketId) return [];
    const o: number[] = [];
    for (const [k, v] of Object.entries(ownership)) if (v === targetSocketId) o.push(Number(k));
    o.sort((a, b) => a - b);
    return o;
  }, [ownership, targetSocketId]);

  useEffect(() => {
    setWantProps(new Set());
    setWantMoney(0);
    setWantJF({ chance: 0, cc: 0 });
  }, [targetId]);

  function toggleProp(set: Set<number>, idx: number, setter: (s: Set<number>) => void) {
    const next = new Set(set);
    if (next.has(idx)) next.delete(idx);
    else next.add(idx);
    setter(next);
  }

  const giveBundle: TradeBundle = {
    money: giveMoney,
    properties: Array.from(giveProps).sort((a, b) => a - b),
    jailFree: giveJF,
  };
  const wantBundle: TradeBundle = {
    money: wantMoney,
    properties: Array.from(wantProps).sort((a, b) => a - b),
    jailFree: wantJF,
  };

  const isEmpty =
    giveBundle.money === 0 && giveBundle.properties.length === 0 &&
    giveBundle.jailFree.chance === 0 && giveBundle.jailFree.cc === 0 &&
    wantBundle.money === 0 && wantBundle.properties.length === 0 &&
    wantBundle.jailFree.chance === 0 && wantBundle.jailFree.cc === 0;

  let invalidReason = "";
  if (!target) invalidReason = "Pick a partner first";
  else if (isEmpty) invalidReason = "Add something to the offer";
  else if (giveMoney > myMoney) invalidReason = "You don't have that much cash";
  else if (target && wantMoney > target.money) invalidReason = `${target.name} doesn't have $${wantMoney}`;
  else if (giveJF.chance > myJailFree.chance || giveJF.cc > myJailFree.cc) invalidReason = "You don't hold those jail-free cards";
  else if (target && (wantJF.chance > target.jailFreeCards.chance || wantJF.cc > target.jailFreeCards.cc)) invalidReason = "They don't hold those jail-free cards";

  const valid = !invalidReason;

  const ownedByPlayer: Record<string, number[]> = {};
  for (const [k, v] of Object.entries(ownership)) (ownedByPlayer[v] ||= []).push(Number(k));

  // ---------------- Step 1: Pick partner -----------------
  if (step === "partner") {
    return (
      <div className="trade-v2-backdrop" onClick={onClose}>
        <div className="trade-v2-modal" onClick={(e) => e.stopPropagation()}>
          <div className="trade-v2-header">
            <h2>Trade with…</h2>
            <button className="btn-icon" onClick={onClose}>✕</button>
          </div>
          <div className="trade-v2-partner-list">
            {candidates.length === 0 ? (
              <div className="trade-v2-empty">No eligible partners.</div>
            ) : candidates.map((p) => {
              const tokens = (ownedByPlayer[p.socketId] ?? []).length;
              return (
                <button
                  key={p.socketId}
                  className="trade-v2-partner"
                  onClick={() => { setTargetId(p.socketId); setStep("offer"); }}
                  style={{ borderLeftColor: p.color }}
                >
                  <span className="trade-v2-partner-dot" style={{ background: p.color }} />
                  <div className="trade-v2-partner-info">
                    <div className="trade-v2-partner-name">{p.name}</div>
                    <div className="trade-v2-partner-meta">
                      ${p.money.toLocaleString()} · {tokens} {tokens === 1 ? "property" : "properties"}
                    </div>
                  </div>
                  <span className="trade-v2-partner-arrow">→</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  // ---------------- Step 2: Compose offer -----------------
  return (
    <div className="trade-v2-backdrop" onClick={onClose}>
      <div className="trade-v2-modal trade-v2-modal-offer" onClick={(e) => e.stopPropagation()}>
        <div className="trade-v2-header">
          {candidates.length > 1 && (
            <button className="btn-icon trade-v2-back" onClick={() => setStep("partner")} title="Back">← Back</button>
          )}
          <h2>
            Trade with{" "}
            <span className="trade-v2-target">
              <span className="dot" style={{ background: target?.color ?? "#888" }} />
              {target?.name ?? "?"}
            </span>
          </h2>
          <button className="btn-icon" onClick={onClose}>✕</button>
        </div>
        <div className="trade-v2-body">
          <TradeColumn
            heading="You give"
            color="#ff7a6c"
            props={myProps}
            selected={giveProps}
            onToggleProp={(idx) => toggleProp(giveProps, idx, setGiveProps)}
            building={building}
            money={giveMoney}
            onMoney={setGiveMoney}
            maxMoney={myMoney}
            jailFree={giveJF}
            availableJF={myJailFree}
            onJailFree={setGiveJF}
          />
          <div className="trade-v2-arrows">⇄</div>
          <TradeColumn
            heading="You get"
            color="#7be0a4"
            props={targetProps}
            selected={wantProps}
            onToggleProp={(idx) => toggleProp(wantProps, idx, setWantProps)}
            building={building}
            money={wantMoney}
            onMoney={setWantMoney}
            maxMoney={target?.money ?? 0}
            jailFree={wantJF}
            availableJF={target?.jailFreeCards ?? { chance: 0, cc: 0 }}
            onJailFree={setWantJF}
          />
        </div>
        <div className="trade-v2-footer">
          {!valid && <div className="trade-v2-reason">{invalidReason}</div>}
          <button
            className="trade-v2-send"
            disabled={!valid}
            onClick={() => target && onSend(target.socketId, giveBundle, wantBundle)}
          >
            Send Trade Offer
          </button>
        </div>
      </div>
    </div>
  );
}

interface TradeColumnProps {
  heading: string;
  color: string;
  props: number[];
  selected: Set<number>;
  onToggleProp: (idx: number) => void;
  building: Record<number, BuildingState>;
  money: number;
  onMoney: (v: number) => void;
  maxMoney: number;
  jailFree: { chance: number; cc: number };
  availableJF: { chance: number; cc: number };
  onJailFree: (jf: { chance: number; cc: number }) => void;
}

function TradeColumn(p: TradeColumnProps) {
  return (
    <div className="trade-v2-col">
      <div className="trade-v2-col-head" style={{ color: p.color }}>{p.heading}</div>
      <div className="trade-v2-props">
        {p.props.length === 0 ? (
          <div className="trade-v2-empty-mini">— no properties —</div>
        ) : p.props.map((idx) => {
          const b = p.building[idx];
          const blocked = !!(b && b.houses > 0);
          return (
            <PropMiniCard
              key={idx}
              idx={idx}
              selected={p.selected.has(idx)}
              blocked={blocked}
              blockedReason={blocked ? "Sell buildings before trading" : ""}
              onToggle={() => p.onToggleProp(idx)}
              building={p.building}
            />
          );
        })}
      </div>
      <MoneySlider label="Cash" value={p.money} max={p.maxMoney} onChange={p.onMoney} color={p.color} />
      <div className="trade-v2-jf-row">
        {p.availableJF.chance > 0 && (
          <button
            className={`trade-v2-jf-btn ${p.jailFree.chance > 0 ? "on" : ""}`}
            onClick={() => p.onJailFree({ ...p.jailFree, chance: p.jailFree.chance > 0 ? 0 : 1 })}
            title="Toggle Chance Get Out of Jail Free card"
          >
            🎴 Chance Jail-Free {p.jailFree.chance > 0 ? "✓" : ""}
          </button>
        )}
        {p.availableJF.cc > 0 && (
          <button
            className={`trade-v2-jf-btn ${p.jailFree.cc > 0 ? "on" : ""}`}
            onClick={() => p.onJailFree({ ...p.jailFree, cc: p.jailFree.cc > 0 ? 0 : 1 })}
            title="Toggle Community Chest Get Out of Jail Free card"
          >
            🎴 CC Jail-Free {p.jailFree.cc > 0 ? "✓" : ""}
          </button>
        )}
      </div>
    </div>
  );
}

// ===========================================================================
// IncomingTradeModal — clean accept/decline with slide-in animation.
// ===========================================================================
interface IncomingTradeModalProps {
  trade: PendingTrade;
  proposer: GamePlayer | null;
  target: GamePlayer | null;
  onAccept: () => void;
  onDecline: () => void;
}

export function IncomingTradeModal({ trade, proposer, target: _target, onAccept, onDecline }: IncomingTradeModalProps) {
  function describe(b: TradeBundle): string {
    const parts: string[] = [];
    if (b.money > 0) parts.push(`$${b.money.toLocaleString()}`);
    for (const p of b.properties) parts.push(TILES[p]?.name ?? `Tile ${p}`);
    if (b.jailFree.chance > 0) parts.push(`${b.jailFree.chance}× Chance JF`);
    if (b.jailFree.cc > 0) parts.push(`${b.jailFree.cc}× CC JF`);
    return parts.length ? parts.join(" + ") : "(nothing)";
  }
  return (
    <div className="trade-v2-backdrop">
      <div className="trade-v2-incoming" onClick={(e) => e.stopPropagation()}>
        <div className="trade-v2-incoming-head" style={{ borderTopColor: proposer?.color ?? "#888" }}>
          <span className="dot" style={{ background: proposer?.color ?? "#888" }} />
          <span><strong>{proposer?.name ?? "?"}</strong> wants to trade!</span>
        </div>
        <div className="trade-v2-incoming-body">
          <div className="trade-v2-incoming-row">
            <span className="trade-v2-incoming-tag" style={{ color: "#7be0a4" }}>They give:</span>
            <span className="trade-v2-incoming-val">{describe(trade.give)}</span>
          </div>
          <div className="trade-v2-incoming-row">
            <span className="trade-v2-incoming-tag" style={{ color: "#ff7a6c" }}>You give:</span>
            <span className="trade-v2-incoming-val">{describe(trade.want)}</span>
          </div>
        </div>
        <div className="trade-v2-incoming-buttons">
          <button className="trade-v2-decline" onClick={onDecline}>Decline</button>
          <button className="trade-v2-accept" onClick={onAccept}>Accept</button>
        </div>
      </div>
    </div>
  );
}

// ===========================================================================
// OutgoingTradeIndicator
// ===========================================================================
interface OutgoingTradeIndicatorProps {
  trade: PendingTrade;
  target: GamePlayer | null;
  onCancel: () => void;
}

export function OutgoingTradeIndicator({ trade: _trade, target, onCancel }: OutgoingTradeIndicatorProps) {
  return (
    <div className="trade-outgoing-indicator">
      <span className="dot" style={{ background: target?.color ?? "#888" }} />
      Waiting for {target?.name ?? "…"} to respond
      <button className="btn btn-ghost" onClick={onCancel} style={{ marginLeft: 12 }}>Cancel</button>
    </div>
  );
}

// ===========================================================================
// PendingPaymentModal
// ===========================================================================
interface PendingPaymentModalProps {
  amount: number;
  reason: string;
  creditorName: string;
  myMoney: number;
  onSettle: () => void;
  onBankrupt: () => void;
}

export function PendingPaymentModal({ amount, reason, creditorName, myMoney, onSettle, onBankrupt }: PendingPaymentModalProps) {
  const canSettle = myMoney >= amount;
  return (
    <div className="payment-modal-backdrop">
      <div className="payment-modal">
        <div className="payment-modal-header">⚠ You owe ${amount.toLocaleString()}</div>
        <div className="payment-modal-body">
          <div className="payment-modal-reason">{reason}</div>
          <div className="payment-modal-creditor">to <strong>{creditorName}</strong></div>
          <div className="payment-modal-cash">
            Your cash: <strong className={canSettle ? "" : "cash-short"}>${myMoney.toLocaleString()}</strong>
          </div>
          {!canSettle && (
            <div className="payment-modal-help">
              Open <strong>My Properties</strong> to <strong>sell houses</strong> or <strong>mortgage</strong> properties to raise cash, or declare bankruptcy.
            </div>
          )}
        </div>
        <div className="payment-modal-buttons">
          <button className="btn btn-primary" disabled={!canSettle} onClick={onSettle} title={canSettle ? `Pay $${amount}` : `Need $${amount - myMoney} more`}>
            Settle ${amount.toLocaleString()}
          </button>
          <button className="btn btn-danger" onClick={onBankrupt}>Declare Bankruptcy</button>
        </div>
      </div>
    </div>
  );
}

interface OtherSettlingIndicatorProps {
  debtorName: string;
  amount: number;
}

export function OtherSettlingIndicator({ debtorName, amount }: OtherSettlingIndicatorProps) {
  return (
    <div className="other-deciding">
      <strong>{debtorName}</strong> is settling a <strong>${amount.toLocaleString()}</strong> debt…
    </div>
  );
}

// ===========================================================================
// GameOverOverlay
// ===========================================================================
interface GameOverOverlayProps {
  winnerId: string | null;
  players: GamePlayer[];
  ownership: Record<number, string>;
  building: Record<number, BuildingState>;
  onBackToLobby: () => void;
}

function netWorth(p: GamePlayer, ownership: Record<number, string>, building: Record<number, BuildingState>): number {
  if (p.bankrupt) return 0;
  let net = p.money;
  for (const [tileIdxStr, ownerId] of Object.entries(ownership)) {
    if (ownerId !== p.socketId) continue;
    const idx = Number(tileIdxStr);
    const tile = TILES[idx];
    const price = tile.price ?? 0;
    const b = building[idx];
    if (b?.mortgaged) net += Math.floor(price / 2);
    else net += price;
    if (b && b.houses > 0 && tile.kind === "property") {
      const houseCost = tile.houseCost ?? 0;
      net += Math.floor((b.houses * houseCost) / 2);
    }
  }
  return net;
}

export function GameOverOverlay({ winnerId, players, ownership, building, onBackToLobby }: GameOverOverlayProps) {
  const winner = players.find((p) => p.socketId === winnerId) ?? null;
  const sorted = [...players].sort((a, b) => netWorth(b, ownership, building) - netWorth(a, ownership, building));
  const [showButton, setShowButton] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setShowButton(true), 3500);
    return () => window.clearTimeout(t);
  }, []);

  return (
    <div
      className="gameover-backdrop gameover-backdrop-flyover"
      style={{
        background: "linear-gradient(rgba(5,10,18,0.35), rgba(5,10,18,0.35)), url('/art/win-backdrop.png') center/cover",
      }}
    >
      <div className="confetti-container" aria-hidden>
        {Array.from({ length: 100 }).map((_, i) => (
          <span
            key={i}
            className="confetti"
            style={{
              left: `${(i * 9.97) % 100}%`,
              animationDelay: `${(i * 71) % 3500}ms`,
              animationDuration: `${2200 + ((i * 137) % 2200)}ms`,
              background: ["#e74c3c", "#3498db", "#2ecc71", "#f1c40f", "#e67e22", "#9b59b6", "#1abc9c", "#fd79a8"][i % 8],
            }}
          />
        ))}
      </div>
      {winner && (
        <div className="gameover-bigtext">
          <div className="gameover-bigtext-name" style={{ color: winner.color }}>{winner.name.toUpperCase()}</div>
          <div className="gameover-bigtext-wins">WINS!</div>
        </div>
      )}
      <div className="gameover-card gameover-card-bottom">
        <div className="gameover-band" style={{ background: winner?.color ?? "#888" }}>🏆 Final Scoreboard</div>
        <div className="gameover-body">
          <table className="scoreboard">
            <thead><tr><th>#</th><th>Player</th><th>Net worth</th><th>Status</th></tr></thead>
            <tbody>
              {sorted.map((p, i) => (
                <tr key={p.socketId} className={p.socketId === winnerId ? "scoreboard-winner" : ""}>
                  <td>{i + 1}</td>
                  <td><span className="dot" style={{ background: p.color }} /> {p.name}</td>
                  <td>${netWorth(p, ownership, building).toLocaleString()}</td>
                  <td>{p.bankrupt ? "BANKRUPT" : p.socketId === winnerId ? "WINNER" : "Survived"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {showButton ? (
            <button className="btn btn-primary gameover-back-btn" onClick={onBackToLobby}>Back to lobby</button>
          ) : (
            <div className="gameover-back-pending">Celebrating…</div>
          )}
        </div>
      </div>
    </div>
  );
}
