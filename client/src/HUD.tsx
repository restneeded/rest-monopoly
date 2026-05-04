// In-game HUD: top bar of player cards, bottom-right roll panel, log strip,
// buy modal, money-flash pulses.
//
// Phase 6 additions:
//   - CardModal: auto-dismissing card draw display, themed for chance/CC.
//   - PlayerStrip property panel shows jail-free card counts when held.
//   - DicePanel "Use Jail-Free Card" buttons in the in-jail variant.
//
// Phase 8 additions:
//   - TradeButton + TradeModal (compose / send a trade).
//   - IncomingTradeModal (target accepts/declines).
//   - PendingPaymentModal (forced; settle vs declare bankruptcy).
//   - GameOverOverlay (winner celebration with confetti).
//   - PlayerStrip greys out bankrupt players + shows BANKRUPT tag.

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
            className={`pcard ${isActive ? "pcard-active" : ""} ${p.disconnected ? "pcard-off" : ""} ${p.bankrupt ? "pcard-bankrupt" : ""} ${flashClass}`}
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

  // Phase 10: art-deco banner SVG when this tile belongs to a color group.
  // Map "blue" group -> "dark-blue" SVG slug to match the file name.
  const groupSlug =
    tile.kind === "property" && tile.group
      ? tile.group === "blue" ? "dark-blue" : tile.group
      : null;
  const bandStyle: React.CSSProperties = groupSlug
    ? {
        backgroundImage: `url('/art/banner-${groupSlug}.svg')`,
        backgroundSize: "cover",
        backgroundPosition: "center",
        height: 80,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        textShadow: "0 2px 6px rgba(0,0,0,0.85), 0 0 12px rgba(0,0,0,0.5)",
      }
    : { background: bandColor };

  return (
    <div className="buy-modal-backdrop">
      <div className="buy-modal">
        <div className="buy-modal-band" style={bandStyle}>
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
 * Card-draw modal. Phase 9 polish:
 *   - 3-stage flow: rises from deck (250ms) → flips face up & holds → flips
 *     back & sinks back to deck (500ms).
 *   - Real backface (deck-back design: orange "?" for Chance, blue chest for
 *     CC).
 *   - Drop-shadow lifts as the card rises (card-rise CSS variable).
 *   - Front + back sit in a flipper with backface-visibility:hidden.
 */
export function CardModal({ card, isActive, onAck, autoDismissMs = 2500 }: CardModalProps) {
  const [acked, setAcked] = useState(false);
  const [phase, setPhase] = useState<"rising" | "open" | "closing">("rising");

  useEffect(() => {
    setAcked(false);
    setPhase("rising");
    // 0–250ms: rising from deck, back-face visible.
    // 250ms: flip starts, front comes up.
    // 250+700 = 950ms: front fully shown.
    // After autoDismiss: closing → flip back over 500ms → unmount.
    const tFlip = window.setTimeout(() => setPhase("open"), 250);
    if (!isActive) return () => { window.clearTimeout(tFlip); };
    const tDismiss = window.setTimeout(() => {
      if (!acked) {
        setAcked(true);
        setPhase("closing");
        // small grace period for closing animation before onAck fires (so the
        // server transitions while the closing animation plays).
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
          {/* Backface — deck back design */}
          <div className="card-modal-back">
            <div className="card-modal-back-icon">{isChance ? "?" : "⌂"}</div>
            <div className="card-modal-back-deck">{deckLabel}</div>
          </div>
          {/* Front face — Phase 10 SVG art background */}
          <div
            className="card-modal-front"
            style={{
              backgroundImage: `url('/art/card-${isChance ? "chance" : "cc"}.svg')`,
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
                background:
                  "linear-gradient(to top, rgba(0,0,0,0.85), rgba(0,0,0,0.55) 60%, transparent)",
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

// ============================================================================
// Phase 8: Trade UI
// ============================================================================

interface TradeButtonProps {
  pendingTrade: PendingTrade | null;
  selfId: string;
  onOpen: () => void;
  enabled: boolean;
}

/** Always-visible Trade button. Badges if there's an incoming offer. */
export function TradeButton({ pendingTrade, selfId, onOpen, enabled }: TradeButtonProps) {
  const hasIncoming = pendingTrade != null && pendingTrade.targetId === selfId;
  return (
    <button
      className={`trade-btn ${hasIncoming ? "trade-btn-incoming" : ""}`}
      onClick={onOpen}
      disabled={!enabled}
      title="Propose a trade with another player"
    >
      🤝 Trade
      {hasIncoming && <span className="trade-badge">!</span>}
    </button>
  );
}

interface TradeModalProps {
  selfId: string;
  players: GamePlayer[];
  ownership: Record<number, string>;
  building: Record<number, BuildingState>;
  myMoney: number;
  myJailFree: { chance: number; cc: number };
  onSend: (targetId: string, give: TradeBundle, want: TradeBundle) => void;
  onClose: () => void;
}

/** Modal for composing & sending a trade. Self-contained; emits onSend. */
export function TradeModal(props: TradeModalProps) {
  const { selfId, players, ownership, building, myMoney, myJailFree, onSend, onClose } = props;
  const candidates = players.filter((p) => p.socketId !== selfId && !p.bankrupt && !p.disconnected);
  const [targetId, setTargetId] = useState<string>(candidates[0]?.socketId ?? "");
  const [giveMoney, setGiveMoney] = useState<number>(0);
  const [wantMoney, setWantMoney] = useState<number>(0);
  const [giveProps, setGiveProps] = useState<Set<number>>(new Set());
  const [wantProps, setWantProps] = useState<Set<number>>(new Set());
  const [giveJF, setGiveJF] = useState<{ chance: number; cc: number }>({ chance: 0, cc: 0 });
  const [wantJF, setWantJF] = useState<{ chance: number; cc: number }>({ chance: 0, cc: 0 });

  const target = players.find((p) => p.socketId === targetId) ?? null;

  const myProps = useMemo(() => {
    return Object.entries(ownership)
      .filter(([, oid]) => oid === selfId)
      .map(([k]) => Number(k))
      .sort((a, b) => a - b);
  }, [ownership, selfId]);

  const targetSocketId = target?.socketId;
  const targetProps = useMemo(() => {
    if (!targetSocketId) return [];
    return Object.entries(ownership)
      .filter(([, oid]) => oid === targetSocketId)
      .map(([k]) => Number(k))
      .sort((a, b) => a - b);
  }, [ownership, targetSocketId]);

  // When target changes, drop their props from wantProps.
  useEffect(() => {
    setWantProps(new Set());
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

  const giveMoneyOk = giveMoney <= myMoney;
  const giveJFOk = giveJF.chance <= myJailFree.chance && giveJF.cc <= myJailFree.cc;
  const wantMoneyOk = !target || wantMoney <= target.money;
  const wantJFOk = !target || (wantJF.chance <= target.jailFreeCards.chance && wantJF.cc <= target.jailFreeCards.cc);
  const valid = !!target && !isEmpty && giveMoneyOk && giveJFOk && wantMoneyOk && wantJFOk;

  function tileLine(idx: number): string {
    const t = TILES[idx];
    const b = building[idx];
    const mort = b?.mortgaged ? " (mortgaged)" : "";
    const houseTag = b && b.houses > 0 ? " ⚠ buildings" : "";
    return `${t.name}${mort}${houseTag}`;
  }
  function tileColor(idx: number): string {
    const t = TILES[idx];
    if (t.kind === "property" && t.group) return COLOR_GROUP_HEX[t.group];
    if (t.kind === "railroad") return RAILROAD_HEX;
    if (t.kind === "utility") return UTILITY_HEX;
    return "#888";
  }

  return (
    <div className="trade-modal-backdrop" onClick={onClose}>
      <div className="trade-modal" onClick={(e) => e.stopPropagation()}>
        <div className="trade-modal-header">
          <h2>Propose Trade</h2>
          <button className="btn-icon" onClick={onClose}>✕</button>
        </div>

        <div className="trade-modal-target">
          <label>Trade with:</label>
          <select value={targetId} onChange={(e) => setTargetId(e.target.value)}>
            {candidates.length === 0 && <option value="">No eligible players</option>}
            {candidates.map((p) => (
              <option key={p.socketId} value={p.socketId}>
                {p.name} (${p.money.toLocaleString()})
              </option>
            ))}
          </select>
        </div>

        <div className="trade-modal-body">
          <div className="trade-pane">
            <div className="trade-pane-header">You give</div>
            <div className="trade-pane-row">
              <label>$</label>
              <input
                type="number"
                min={0}
                max={myMoney}
                value={giveMoney}
                onChange={(e) => setGiveMoney(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
              />
              <span className={`trade-cap ${giveMoneyOk ? "" : "trade-cap-bad"}`}>cash: ${myMoney.toLocaleString()}</span>
            </div>
            <div className="trade-pane-row">
              <label>Chance JF</label>
              <input
                type="number"
                min={0}
                max={myJailFree.chance}
                value={giveJF.chance}
                onChange={(e) => setGiveJF({ ...giveJF, chance: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
              />
              <label>CC JF</label>
              <input
                type="number"
                min={0}
                max={myJailFree.cc}
                value={giveJF.cc}
                onChange={(e) => setGiveJF({ ...giveJF, cc: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
              />
              <span className={`trade-cap ${giveJFOk ? "" : "trade-cap-bad"}`}>have: {myJailFree.chance}c/{myJailFree.cc}cc</span>
            </div>
            <div className="trade-pane-list">
              {myProps.length === 0 && <div className="trade-empty">— no properties —</div>}
              {myProps.map((idx) => {
                const checked = giveProps.has(idx);
                const b = building[idx];
                const blocked = !!(b && b.houses > 0);
                return (
                  <label key={idx} className={`trade-prop ${checked ? "trade-prop-on" : ""} ${blocked ? "trade-prop-blocked" : ""}`} title={blocked ? "Sell buildings before trading" : ""}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={blocked}
                      onChange={() => toggleProp(giveProps, idx, setGiveProps)}
                    />
                    <span className="trade-prop-dot" style={{ background: tileColor(idx) }} />
                    <span>{tileLine(idx)}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="trade-divider">⇄</div>

          <div className="trade-pane">
            <div className="trade-pane-header">You get</div>
            <div className="trade-pane-row">
              <label>$</label>
              <input
                type="number"
                min={0}
                max={target?.money ?? 0}
                value={wantMoney}
                onChange={(e) => setWantMoney(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
              />
              <span className={`trade-cap ${wantMoneyOk ? "" : "trade-cap-bad"}`}>cash: ${(target?.money ?? 0).toLocaleString()}</span>
            </div>
            <div className="trade-pane-row">
              <label>Chance JF</label>
              <input
                type="number"
                min={0}
                max={target?.jailFreeCards.chance ?? 0}
                value={wantJF.chance}
                onChange={(e) => setWantJF({ ...wantJF, chance: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
              />
              <label>CC JF</label>
              <input
                type="number"
                min={0}
                max={target?.jailFreeCards.cc ?? 0}
                value={wantJF.cc}
                onChange={(e) => setWantJF({ ...wantJF, cc: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
              />
              <span className={`trade-cap ${wantJFOk ? "" : "trade-cap-bad"}`}>have: {target?.jailFreeCards.chance ?? 0}c/{target?.jailFreeCards.cc ?? 0}cc</span>
            </div>
            <div className="trade-pane-list">
              {targetProps.length === 0 && <div className="trade-empty">— no properties —</div>}
              {targetProps.map((idx) => {
                const checked = wantProps.has(idx);
                const b = building[idx];
                const blocked = !!(b && b.houses > 0);
                return (
                  <label key={idx} className={`trade-prop ${checked ? "trade-prop-on" : ""} ${blocked ? "trade-prop-blocked" : ""}`} title={blocked ? "Sell buildings before trading" : ""}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={blocked}
                      onChange={() => toggleProp(wantProps, idx, setWantProps)}
                    />
                    <span className="trade-prop-dot" style={{ background: tileColor(idx) }} />
                    <span>{tileLine(idx)}</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>

        <div className="trade-modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button
            className="btn btn-primary"
            disabled={!valid}
            onClick={() => target && onSend(target.socketId, giveBundle, wantBundle)}
          >
            Send Offer
          </button>
        </div>
      </div>
    </div>
  );
}

interface IncomingTradeModalProps {
  trade: PendingTrade;
  proposer: GamePlayer | null;
  target: GamePlayer | null;
  onAccept: () => void;
  onDecline: () => void;
}

/** Shown to the target when a trade arrives. */
export function IncomingTradeModal({ trade, proposer, target: _target, onAccept, onDecline }: IncomingTradeModalProps) {
  function describe(b: TradeBundle): string {
    const parts: string[] = [];
    if (b.money > 0) parts.push(`$${b.money}`);
    for (const p of b.properties) parts.push(TILES[p]?.name ?? `Tile ${p}`);
    if (b.jailFree.chance > 0) parts.push(`${b.jailFree.chance}× Chance JF`);
    if (b.jailFree.cc > 0) parts.push(`${b.jailFree.cc}× CC JF`);
    return parts.length ? parts.join(" · ") : "(nothing)";
  }
  return (
    <div className="trade-modal-backdrop">
      <div className="trade-incoming-modal" onClick={(e) => e.stopPropagation()}>
        <h2>Trade Offer</h2>
        <p className="trade-incoming-from">
          From <span className="dot" style={{ background: proposer?.color ?? "#888" }} /> <strong>{proposer?.name ?? "?"}</strong>
        </p>
        <div className="trade-incoming-body">
          <div className="trade-incoming-row">
            <span className="trade-incoming-label">They give you:</span>
            <span className="trade-incoming-val">{describe(trade.give)}</span>
          </div>
          <div className="trade-incoming-row">
            <span className="trade-incoming-label">You give them:</span>
            <span className="trade-incoming-val">{describe(trade.want)}</span>
          </div>
        </div>
        <div className="trade-incoming-buttons">
          <button className="btn btn-secondary" onClick={onDecline}>Decline</button>
          <button className="btn btn-primary" onClick={onAccept}>Accept</button>
        </div>
      </div>
    </div>
  );
}

interface OutgoingTradeIndicatorProps {
  trade: PendingTrade;
  target: GamePlayer | null;
  onCancel: () => void;
}

/** Shown to the proposer while waiting for response. */
export function OutgoingTradeIndicator({ trade: _trade, target, onCancel }: OutgoingTradeIndicatorProps) {
  return (
    <div className="trade-outgoing-indicator">
      <span className="dot" style={{ background: target?.color ?? "#888" }} />
      Waiting for {target?.name ?? "…"} to respond
      <button className="btn btn-ghost" onClick={onCancel} style={{ marginLeft: 12 }}>Cancel</button>
    </div>
  );
}

// ============================================================================
// Phase 8: Pending payment / bankruptcy modal
// ============================================================================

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
              Open your properties panel above to <strong>sell houses</strong> or <strong>mortgage</strong> properties to raise cash, or declare bankruptcy.
            </div>
          )}
        </div>
        <div className="payment-modal-buttons">
          <button
            className="btn btn-primary"
            disabled={!canSettle}
            onClick={onSettle}
            title={canSettle ? `Pay $${amount}` : `Need $${amount - myMoney} more`}
          >
            Settle ${amount.toLocaleString()}
          </button>
          <button className="btn btn-danger" onClick={onBankrupt}>
            Declare Bankruptcy
          </button>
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

// ============================================================================
// Phase 8: Game-over overlay (winner celebration)
// ============================================================================

interface GameOverOverlayProps {
  winnerId: string | null;
  players: GamePlayer[];
  ownership: Record<number, string>;
  building: Record<number, BuildingState>;
  onBackToLobby: () => void;
}

/** Compute net worth = cash + property values - mortgage cost. */
function netWorth(p: GamePlayer, ownership: Record<number, string>, building: Record<number, BuildingState>): number {
  if (p.bankrupt) return 0;
  let net = p.money;
  for (const [tileIdxStr, ownerId] of Object.entries(ownership)) {
    if (ownerId !== p.socketId) continue;
    const idx = Number(tileIdxStr);
    const tile = TILES[idx];
    const price = tile.price ?? 0;
    const b = building[idx];
    // Mortgaged: tile worth is half (mortgage value); else full price.
    if (b?.mortgaged) {
      net += Math.floor(price / 2);
    } else {
      net += price;
    }
    // Houses contribute their refund value (half cost).
    if (b && b.houses > 0 && tile.kind === "property") {
      const houseCost = tile.houseCost ?? 0;
      net += Math.floor((b.houses * houseCost) / 2);
    }
  }
  return net;
}

/**
 * Phase 9 win celebration:
 *   - Top: "ALICE WINS!" big bouncy entrance text (overlay above board).
 *   - Camera flyover handled in Scene.tsx (driven by gameState.phase ===
 *     "finished").
 *   - Bottom-center: scoreboard card with delayed "Back to lobby" button
 *     (appears at 3.5s into the celebration).
 *   - Confetti rain stays.
 */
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
        background:
          "linear-gradient(rgba(5,10,18,0.35), rgba(5,10,18,0.35)), url('/art/win-backdrop.svg') center/cover",
      }}
    >
      {/* CSS confetti rain — purely decorative. */}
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

      {/* Phase 9: big animated WINS text */}
      {winner && (
        <div className="gameover-bigtext">
          <div className="gameover-bigtext-name" style={{ color: winner.color }}>
            {winner.name.toUpperCase()}
          </div>
          <div className="gameover-bigtext-wins">WINS!</div>
        </div>
      )}

      <div className="gameover-card gameover-card-bottom">
        <div className="gameover-band" style={{ background: winner?.color ?? "#888" }}>
          🏆 Final Scoreboard
        </div>
        <div className="gameover-body">
          <table className="scoreboard">
            <thead>
              <tr>
                <th>#</th><th>Player</th><th>Net worth</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((p, i) => (
                <tr key={p.socketId} className={p.socketId === winnerId ? "scoreboard-winner" : ""}>
                  <td>{i + 1}</td>
                  <td>
                    <span className="dot" style={{ background: p.color }} /> {p.name}
                  </td>
                  <td>${netWorth(p, ownership, building).toLocaleString()}</td>
                  <td>{p.bankrupt ? "BANKRUPT" : p.socketId === winnerId ? "WINNER" : "Survived"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {showButton ? (
            <button className="btn btn-primary gameover-back-btn" onClick={onBackToLobby}>
              Back to lobby
            </button>
          ) : (
            <div className="gameover-back-pending">Celebrating…</div>
          )}
        </div>
      </div>
    </div>
  );
}
