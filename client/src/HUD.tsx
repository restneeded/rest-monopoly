// In-game HUD components.
//
// Phase 13 redesign:
//   - PlayerStrip simplified to a horizontal info row at the top.
//   - DicePanel reskinned as a HUGE bottom action bar.
//   - MyPropertiesPanel collapsible right-rail.
//   - SimpleTradeModal: 3-step partner→offer→confirm.
//   - IncomingTradeModal restyled.
//
// Phase 24 (this revision):
//   - PlayerStrip rebuilt as a *dock* — distinct cards, hover/active states,
//     macOS dock vibe. Active player rises and is haloed in gold; idle cards
//     sit slightly lower with subtle reflections. New compact-mode collapses
//     each card to an avatar+money pill (HudPrefs.compact, persisted).
//   - All HUD iconography is now hand-tuned inline SVG (see Icons.tsx).
//     NO text glyphs anywhere — no $, no emoji, no triangles, no ⚠/✓/✕.
//   - Frosted glass v2: deeper blur, layered drop + inset highlight, refractive
//     tint reactive to the day/night cycle (CSS var --hud-tint sourced from
//     DayNightCycle's `Time.t` via App.tsx).
//   - Hierarchy pass: Build is now the primary action on a property row;
//     Mortgage demoted to secondary muted style. Skip / Decline are tertiary.
//   - Currency renders via <Money/> — number text + IconCash glyph, no $.
//
// Server protocol unchanged.

import type { ReactNode, RefObject } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  BuildingState, GamePlayer, GameState, LastCardDrawn, Player,
  PendingTrade, TradeBundle,
} from "./types";
import { TILES, COLOR_GROUP_HEX, RAILROAD_HEX, UTILITY_HEX, colorGroupTiles, type ColorGroup } from "./board";
import {
  IconCash, IconHotel, IconBuild, IconSellHouse,
  IconBank, IconBankUnlock, IconJail, IconJailFree, IconCrown, IconTrophy,
  IconHandshake, IconSwap, IconArrowRight, IconArrowLeft,
  IconClose, IconCheck, IconCaretRight, IconCaretLeft, IconCaretDown,
  IconWarn, IconBag, IconPin, IconStar, IconHost, IconDie, IconDice, IconHouseRow,
  IconGrip, TokenIcon,
} from "./Icons";
import { HudPrefs, useHudPref } from "./HudPrefs";
import { useDraggablePanel } from "./useDraggablePanel";
import { TokenChip, PlayerIdentity } from "./PlayerIdentity";
import { pieceName } from "./tokens";
// Phase 34: canonical rent calc (mirror of server/src/rent.ts) — used to
// show per-property income on the My Properties panel.
import { computeRent } from "./rent";

// ---------------------------------------------------------------------------
// <Money /> — numerical money rendering with the IconCash glyph instead of $.
// ---------------------------------------------------------------------------

interface MoneyProps {
  value: number;
  size?: number;
  className?: string;
  signed?: boolean;
  bare?: boolean;
}

export function Money({ value, size = 13, className = "", signed = false, bare = false }: MoneyProps) {
  const sign = signed && value > 0 ? "+" : "";
  const text = sign + Math.abs(value).toLocaleString();

  // Phase 45: money tick — when the displayed value changes, attach the
  // phase45.css .money-tick-up/-down flash for one animation cycle. The key
  // bump forces a span remount so back-to-back changes restart the CSS
  // animation instead of silently coalescing.
  const prevValueRef = useRef(value);
  const [tick, setTick] = useState<{ dir: "up" | "down"; key: number } | null>(null);
  useEffect(() => {
    const prev = prevValueRef.current;
    prevValueRef.current = value;
    if (value === prev) return;
    setTick((cur) => ({ dir: value > prev ? "up" : "down", key: (cur?.key ?? 0) + 1 }));
    const t = window.setTimeout(() => setTick(null), 520);
    return () => window.clearTimeout(t);
  }, [value]);
  const tickClass = tick ? ` money-tick-${tick.dir}` : "";

  if (bare) {
    return <span key={tick?.key ?? 0} className={`money-inline ${className}${tickClass}`}>{text}</span>;
  }
  return (
    <span key={tick?.key ?? 0} className={`money-inline ${className}${tickClass}`}>
      <IconCash size={size} />
      <span>{text}</span>
    </span>
  );
}

interface Pulse {
  delta: number;
  key: number;
  label: string;
}

// ---------------------------------------------------------------------------
// PlayerStrip — Phase 24 dock.
// ---------------------------------------------------------------------------
interface PlayerStripProps {
  players: GamePlayer[];
  lobbyPlayers: Player[];
  currentTurnIdx: number;
  selfId: string;
  ownership: Record<number, string>;
  building: Record<number, BuildingState>;
  moneyPulses: Record<string, Pulse>;
  /** Phase 42: seconds remaining on the AFK auto-action timer for the
   *  active player. null when no timer is armed (game finished, debt /
   *  trade in progress, or active player disconnected — Phase 40 takes
   *  over). Rendered as a subtle "Ns" badge on the active player's card. */
  afkSecondsLeft?: number | null;
}

export function PlayerStrip({ players, lobbyPlayers, currentTurnIdx, selfId, ownership, building, moneyPulses, afkSecondsLeft }: PlayerStripProps) {
  const [openOwnerId, setOpenOwnerId] = useState<string | null>(null);
  const [compact] = useHudPref("compact");
  // Phase 29: drag-to-reposition the whole player dock as a single panel.
  const { panelRef, handleRef } = useDraggablePanel<HTMLDivElement, HTMLSpanElement>("playerStrip");

  const ownedByPlayer: Record<string, number[]> = {};
  for (const [tileIdxStr, ownerId] of Object.entries(ownership)) {
    const idx = Number(tileIdxStr);
    (ownedByPlayer[ownerId] ||= []).push(idx);
  }
  for (const id of Object.keys(ownedByPlayer)) {
    ownedByPlayer[id].sort((a, b) => a - b);
  }

  return (
    <div
      ref={panelRef as RefObject<HTMLDivElement>}
      className={`player-strip player-dock hud-panel-draggable ${compact ? "player-dock-compact" : ""}`}
    >
      <span
        ref={handleRef as RefObject<HTMLSpanElement>}
        className="hud-drag-handle hud-drag-handle-floating"
        title="Drag to move player dock"
        aria-label="Drag to move player dock"
        role="button"
      >
        <IconGrip size={14} />
      </span>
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
            className={`pcard pcard-v2 dock-card ${isActive ? "pcard-active" : ""} ${p.disconnected ? "pcard-off" : ""} ${p.bankrupt ? "pcard-bankrupt" : ""} ${flashClass}`}
            data-pulse-key={pulse?.key}
            data-socket-id={p.socketId}
            style={{ ["--accent" as string]: p.color, borderTopColor: p.color }}
          >
            {/* Active-player gold halo */}
            <span className="dock-card-halo" aria-hidden />
            {/* Refraction tint layer (picks up day/night via --hud-tint) */}
            <span className="dock-card-tint" aria-hidden />

            {pulse && (
              <span
                key={pulse.key}
                className={`pcard-pulse ${pulse.delta > 0 ? "pulse-pos" : "pulse-neg"}`}
              >
                <Money value={pulse.delta} size={12} signed />
              </span>
            )}

            <div className="pcard-row dock-card-row">
              <span className="dot dock-avatar" style={{ background: p.color }}>
                {/* Phase 29: token icon overlays the avatar disc when a piece is
                    assigned. Initial drops to a small corner badge. */}
                {p.piece ? (
                  <span className="dock-avatar-token" aria-hidden>
                    <TokenIcon piece={p.piece} size={26} />
                  </span>
                ) : null}
                <span className="dock-avatar-initial">{p.name.slice(0, 1).toUpperCase()}</span>
                {isActive && (
                  <span className="dock-avatar-ring" aria-hidden />
                )}
              </span>
              <span className="dock-card-ident">
                <span className="pcard-name dock-name">{p.name}</span>
                {p.piece && (
                  <span className="dock-card-piece" title={pieceName(p.piece)}>
                    <TokenIcon piece={p.piece} size={11} />
                    <span>{pieceName(p.piece)}</span>
                  </span>
                )}
                <span className="dock-card-tags">
                  {isSelf && <span className="tag tag-you">YOU</span>}
                  {isHost && (
                    <span className="tag tag-host" title="Host">
                      <IconHost size={11} />
                    </span>
                  )}
                  {p.disconnected && <span className="tag tag-off" title="Player disconnected — waiting for them to rejoin">reconnecting…</span>}
                </span>
              </span>
              {isActive && (
                <span className="dock-card-turn-badge" title="Their turn">
                  <IconStar size={12} />
                </span>
              )}
              {/* Phase 42: subtle AFK-countdown badge on the active card so
                  spectators see the room won't stall. Hidden when the
                  player is disconnected (Phase 40 indicator wins) or when
                  no timer is armed. */}
              {isActive && !p.disconnected && afkSecondsLeft != null && afkSecondsLeft >= 0 && (
                <span
                  className={`dock-card-afk-pill ${afkSecondsLeft <= 3 ? "dock-card-afk-urgent" : ""}`}
                  title={`Auto-action in ${afkSecondsLeft}s if idle`}
                  aria-label={`Auto-action in ${afkSecondsLeft} seconds if idle`}
                >
                  {afkSecondsLeft}s
                </span>
              )}
            </div>

            <div className="pcard-money dock-money">
              <Money value={p.money} size={16} className="dock-money-num" />
            </div>

            <div className="pcard-bot dock-bot">
              {p.inJail ? (
                <span className="pcard-jail dock-state-chip dock-state-jail">
                  <IconJail size={12} />
                  <span>{p.jailTurns}/3</span>
                </span>
              ) : (
                <span className="pcard-tile dock-state-chip" title={TILES[p.position]?.name ?? `tile ${p.position}`}>
                  <IconPin size={12} />
                  <span>{p.position === 0 ? "Go" : (TILES[p.position]?.name ?? `Tile ${p.position}`)}</span>
                </span>
              )}
            </div>

            {/* Self never expands here — uses MyPropertiesPanel rail. */}
            {!isSelf && (
              <button
                className="pcard-props dock-card-props"
                onClick={() => setOpenOwnerId(open ? null : p.socketId)}
                title="View their properties"
              >
                <span className="pcard-stat-icon"><IconBag size={12} /></span>
                <span className="pcard-stat-label">Properties</span>
                <strong className="pcard-stat-value">{owned.length}</strong>
                {jfTotal > 0 && (
                  <span className="pcard-jf-tag" title={`${jfTotal}× Get-out-of-jail-free`}>
                    <IconJailFree size={11} />
                    <span>{jfTotal}</span>
                  </span>
                )}
                <span className="caret">{open ? <IconCaretDown size={12} /> : <IconCaretRight size={12} />}</span>
              </button>
            )}
            {isSelf && (
              <div className="pcard-self-summary dock-card-self-summary">
                <span className="pcard-stat-icon"><IconBag size={12} /></span>
                <span className="pcard-stat-label">Properties</span>
                <strong className="pcard-stat-value">{owned.length}</strong>
                {jfTotal > 0 && (
                  <span className="pcard-jf-tag" title={`${jfTotal}× Get-out-of-jail-free`}>
                    <IconJailFree size={11} />
                    <span>{jfTotal}</span>
                  </span>
                )}
              </div>
            )}
            {!isSelf && open && (
              <div className="pcard-prop-list dock-prop-list">
                {jfTotal > 0 && (
                  <div className="pcard-prop-jf">
                    <IconJailFree size={13} />
                    <span>Jail-free: <strong>{jfTotal}</strong>{" "}
                      ({p.jailFreeCards.chance} Ch, {p.jailFreeCards.cc} CC)
                    </span>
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
                  return (
                    <div key={idx} className="pcard-prop-row">
                      <span className="prop-dot" style={{ background: dotColor }} />
                      <span className="prop-name">{t.name}</span>
                      {b && b.houses === 5 ? <IconHotel size={12} /> :
                        (b && b.houses > 0 ? <IconHouseRow count={b.houses} size={11} /> : null)}
                      {b?.mortgaged && (
                        <span className="prop-row-mflag" title="Mortgaged">
                          <IconBank size={12} />
                        </span>
                      )}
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
  /** Phase 34: last dice sum (for utility rent display). 0 when no roll yet. */
  lastDiceSum: number;
  onBuildHouse: (tileIdx: number) => void;
  onSellHouse: (tileIdx: number) => void;
  onMortgage: (tileIdx: number) => void;
  onUnmortgage: (tileIdx: number) => void;
}

export function MyPropertiesPanel({ selfId, myMoney, ownership, building, lastDiceSum, onBuildHouse, onSellHouse, onMortgage, onUnmortgage }: MyPropertiesPanelProps) {
  const [open, setOpenInternal] = useState<boolean>(HudPrefs.propsOpen.value);
  useEffect(() => HudPrefs.propsOpen.subscribe(setOpenInternal), []);
  const setOpen = (v: boolean | ((o: boolean) => boolean)) => {
    if (typeof v === "function") HudPrefs.propsOpen.set((v as (o: boolean) => boolean)(open));
    else HudPrefs.propsOpen.set(v);
  };
  // Phase 29: rail is draggable.
  const { panelRef, handleRef } = useDraggablePanel<HTMLDivElement, HTMLSpanElement>("myProps");

  const owned = useMemo(() => {
    const o: number[] = [];
    for (const [k, v] of Object.entries(ownership)) {
      if (v === selfId) o.push(Number(k));
    }
    o.sort((a, b) => a - b);
    return o;
  }, [ownership, selfId]);

  return (
    <div
      ref={panelRef as RefObject<HTMLDivElement>}
      className={`my-props-rail glass-v2 hud-panel-draggable ${open ? "" : "my-props-rail-closed"}`}
    >
      <span
        ref={handleRef as RefObject<HTMLSpanElement>}
        className="hud-drag-handle hud-drag-handle-rail"
        title="Drag to move properties panel"
        aria-label="Drag to move properties panel"
        role="button"
      >
        <IconGrip size={11} />
      </span>
      <button className="my-props-toggle" onClick={() => setOpen((o: boolean) => !o)}>
        <span className="my-props-toggle-caret">{open ? <IconCaretRight size={14} /> : <IconCaretLeft size={14} />}</span>
        <span><IconBag size={14} /> My Properties</span>
        <span className="my-props-count">{owned.length}</span>
      </button>
      {open && (
        <div className="my-props-body">
          {owned.length === 0 ? (
            <div className="my-props-empty">No properties yet — buy one when you land on it.</div>
          ) : (
            <PropertyControls
              owned={owned}
              myMoney={myMoney}
              selfId={selfId}
              ownership={ownership}
              building={building}
              lastDiceSum={lastDiceSum}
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
  /** Phase 34: needed for canonical rent computation. */
  selfId: string;
  ownership: Record<number, string>;
  building: Record<number, BuildingState>;
  /** Phase 34: utility rent depends on dice. 0 when no roll yet. */
  lastDiceSum: number;
  onBuildHouse: (tileIdx: number) => void;
  onSellHouse: (tileIdx: number) => void;
  onMortgage: (tileIdx: number) => void;
  onUnmortgage: (tileIdx: number) => void;
}

// Phase 50: exported so the dedicated mobile Properties sheet (MobileShell)
// reuses the exact build/sell/mortgage logic instead of duplicating it.
export function PropertyControls({ owned, myMoney, selfId, ownership, building, lastDiceSum, onBuildHouse, onSellHouse, onMortgage, onUnmortgage }: PropertyControlsProps) {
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
      : myMoney < houseCost ? `Need ${houseCost}`
      : `+ House ${houseCost}`;

    const canSell = b.houses >= 1 && b.houses >= maxOther;
    const sellTip = b.houses < 1 ? "No houses" : b.houses < maxOther ? "Sell evenly" : `Sell +${Math.floor(houseCost / 2)}`;

    const dotColor = COLOR_GROUP_HEX[t.group];
    const groupHasHouses = groupTilesIdxs.some((i) => (building[i]?.houses ?? 0) > 0);
    const canMortgage = !b.mortgaged && !groupHasHouses;
    const mortgageVal = Math.floor((t.price ?? 0) / 2);
    const unmortgageCost = Math.ceil(((t.price ?? 0) * 11) / 20);
    const canUnmortgage = b.mortgaged && myMoney >= unmortgageCost;

    // Phase 34: per-property income at current state (canonical rent calc).
    const rent = computeRent(idx, selfId, ownership, lastDiceSum, building);
    return (
      <div key={idx} className={`pcard-prop-row prop-row-buildings ${b.mortgaged ? "prop-row-mortgaged" : ""}`}>
        <div className="prop-row-top">
          <span className="prop-dot" style={{ background: dotColor }} />
          <span className="prop-name">{t.name}</span>
          <span className="prop-houses">
            {b.houses === 5 ? <IconHotel size={14} /> : (b.houses > 0 ? <IconHouseRow count={b.houses} size={12} /> : null)}
          </span>
          <span className="prop-income" title={b.mortgaged ? "Mortgaged — collects no rent" : "Rent at current state"}>
            <Money value={rent} size={11} bare />
          </span>
        </div>
        {/* Phase 24 hierarchy: BUILD primary (gold), SELL secondary, MORTGAGE tertiary muted. */}
        <div className="prop-row-buttons prop-row-buttons-v2">
          <button
            className="btn-mini btn-build btn-mini-primary"
            disabled={!canBuild}
            title={buildTip}
            onClick={() => onBuildHouse(idx)}
          >
            <IconBuild size={14} />
            <Money value={houseCost} size={12} bare />
          </button>
          <button
            className="btn-mini btn-sell btn-mini-secondary"
            disabled={!canSell}
            title={sellTip}
            onClick={() => onSellHouse(idx)}
          >
            <IconSellHouse size={14} />
          </button>
          {b.mortgaged ? (
            <button
              className="btn-mini btn-unmortgage btn-mini-secondary"
              disabled={!canUnmortgage}
              title={canUnmortgage ? `Unmortgage ${unmortgageCost}` : `Need ${unmortgageCost}`}
              onClick={() => onUnmortgage(idx)}
            >
              <IconBankUnlock size={14} />
              <Money value={unmortgageCost} size={11} bare />
            </button>
          ) : (
            <button
              className="btn-mini btn-mortgage btn-mini-tertiary"
              disabled={!canMortgage}
              title={!canMortgage ? "Sell houses first" : `Mortgage +${mortgageVal}`}
              onClick={() => onMortgage(idx)}
            >
              <IconBank size={13} />
              <Money value={mortgageVal} size={11} bare signed />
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
    // Phase 34: rent income at current state. Utilities scale with dice — pass
    // sum=1 to canonical rent so we get the multiplier (4 or 10), then label
    // the row accordingly so the player understands it's per-pip.
    let incomeNode: ReactNode;
    if (t.kind === "utility") {
      const mult = computeRent(idx, selfId, ownership, 1, building);
      incomeNode = b.mortgaged
        ? <Money value={0} size={11} bare />
        : <span className="prop-income-utility">{mult}× <span className="prop-income-utility-suffix">dice</span></span>;
    } else {
      const rent = computeRent(idx, selfId, ownership, lastDiceSum, building);
      incomeNode = <Money value={rent} size={11} bare />;
    }
    return (
      <div key={idx} className={`pcard-prop-row prop-row-buildings ${b.mortgaged ? "prop-row-mortgaged" : ""}`}>
        <div className="prop-row-top">
          <span className="prop-dot" style={{ background: dotColor }} />
          <span className="prop-name">{t.name}</span>
          <span className="prop-income" title={b.mortgaged ? "Mortgaged — collects no rent" : (t.kind === "utility" ? "Utility rent multiplier (× dice roll)" : "Rent at current state")}>
            {incomeNode}
          </span>
        </div>
        <div className="prop-row-buttons prop-row-buttons-v2">
          {b.mortgaged ? (
            <button
              className="btn-mini btn-unmortgage btn-mini-secondary"
              disabled={!canUnmortgage}
              title={canUnmortgage ? `Unmortgage ${unmortgageCost}` : `Need ${unmortgageCost}`}
              onClick={() => onUnmortgage(idx)}
            >
              <IconBankUnlock size={14} />
              <Money value={unmortgageCost} size={11} bare />
            </button>
          ) : (
            <button
              className="btn-mini btn-mortgage btn-mini-tertiary"
              onClick={() => onMortgage(idx)}
              title={`Mortgage +${mortgageVal}`}
            >
              <IconBank size={13} />
              <Money value={mortgageVal} size={11} bare signed />
            </button>
          )}
        </div>
      </div>
    );
  }

  // Phase 34: total rent income at current state. Utilities are inherently
  // dice-dependent so we exclude them from this sum (each utility row shows
  // its own "4× / 10× dice" multiplier instead). Mortgaged tiles already
  // return 0 from computeRent.
  let incomeTotal = 0;
  for (const idx of owned) {
    const t = TILES[idx];
    if (t.kind === "utility") continue;
    incomeTotal += computeRent(idx, selfId, ownership, lastDiceSum, building);
  }
  const hasUtilities = owned.some((i) => TILES[i].kind === "utility");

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
      <div className="prop-income-total" title="Sum of rent each owned property would charge at current state. Utilities are dice-dependent and excluded.">
        <span className="prop-income-total-label">Total rent income at current state</span>
        <span className="prop-income-total-value">
          <Money value={incomeTotal} size={12} bare />
          {hasUtilities && <span className="prop-income-total-note"> + utilities</span>}
        </span>
      </div>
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
  // Phase 29: action-bar is draggable as a single panel (Roll + Trade move together).
  const { panelRef, handleRef } = useDraggablePanel<HTMLDivElement, HTMLSpanElement>("actionBar");

  return (
    <div
      ref={panelRef as RefObject<HTMLDivElement>}
      className="action-bar action-bar-v2 glass-v2 hud-panel-draggable"
    >
      <span
        ref={handleRef as RefObject<HTMLSpanElement>}
        className="hud-drag-handle hud-drag-handle-floating"
        title="Drag to move action bar"
        aria-label="Drag to move action bar"
        role="button"
      >
        <IconGrip size={14} />
      </span>
      <div className="action-bar-left">
        {gameState.lastRoll && d1 != null && d2 != null && (
          <div className="action-bar-roll">
            <span className="dice-eq">
              <IconDie size={14} />
              {d1} + {d2} = <strong>{d1 + d2}</strong>
            </span>
            {gameState.lastMove?.isDoubles && (
              <span className="dice-doubles">
                <IconDice size={14} />
                <span>DOUBLES!</span>
              </span>
            )}
          </div>
        )}
      </div>
      <div className="action-bar-center">
        {inJail && (jfChance > 0 || jfCC > 0) && onUseJailFree && (
          <div className="jail-free-row">
            {jfChance > 0 && (
              <button className="btn btn-secondary jf-btn" onClick={() => onUseJailFree("chance")}>
                <IconJailFree size={14} />
                <span>Jail-Free · Chance ({jfChance})</span>
              </button>
            )}
            {jfCC > 0 && (
              <button className="btn btn-secondary jf-btn" onClick={() => onUseJailFree("cc")}>
                <IconJailFree size={14} />
                <span>Jail-Free · CC ({jfCC})</span>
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
                <IconDie size={22} />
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
          <IconHandshake size={18} />
          <span>Trade</span>
          {hasIncomingTrade && <span className="trade-badge" aria-label="incoming trade" />}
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
  // Phase 29: event log is draggable. We always mount the panel (even when
  // empty) so the drag handle stays available and the user's saved offset
  // applies as soon as a row appears.
  const { panelRef, handleRef } = useDraggablePanel<HTMLDivElement, HTMLSpanElement>("eventLog");
  if (!events.length) return null;
  return (
    <div
      ref={panelRef as RefObject<HTMLDivElement>}
      className="event-log glass-v2 hud-panel-draggable"
    >
      <span
        ref={handleRef as RefObject<HTMLSpanElement>}
        className="hud-drag-handle hud-drag-handle-rail"
        title="Drag to move event log"
        aria-label="Drag to move event log"
        role="button"
      >
        <IconGrip size={11} />
      </span>
      {/* Phase 45 review fix: index keys reuse DOM nodes once the 6-row
          window is full, so the p45-event-flash mount animation never
          replays. Keying by content remounts rows whose text changes. */}
      {events.slice(-6).map((e, i, arr) => (
        <div key={`${i}:${e}`} className="event-row" style={{ opacity: 0.4 + (0.6 * (i + 1)) / arr.length }}>{e}</div>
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
        backgroundImage: `linear-gradient(180deg, rgba(0,0,0,0.0) 0%, rgba(0,0,0,0.45) 100%), url('/art/banner-${groupSlug}.svg')`,
        backgroundSize: "cover",
        backgroundPosition: "center",
        ["--band-color" as string]: bandColor,
      } as React.CSSProperties
    : { background: bandColor, ["--band-color" as string]: bandColor } as React.CSSProperties;

  type Row = { label: string; value: number; suffix?: string };
  const rentRows: Row[] = [];
  if (tile.kind === "property") {
    rentRows.push({ label: "Base rent", value: base });
    rentRows.push({ label: "With monopoly", value: mono });
    if (tile.houseRents) {
      const hr = tile.houseRents;
      rentRows.push({ label: "1 House", value: hr[0] });
      rentRows.push({ label: "2 Houses", value: hr[1] });
      rentRows.push({ label: "3 Houses", value: hr[2] });
      rentRows.push({ label: "4 Houses", value: hr[3] });
      rentRows.push({ label: "Hotel", value: hr[4] });
    }
    if (tile.houseCost != null) rentRows.push({ label: "House cost", value: tile.houseCost });
  } else if (tile.kind === "railroad") {
    rentRows.push({ label: "Rent (1 RR)", value: 25 });
    rentRows.push({ label: "2 RRs", value: 50 });
    rentRows.push({ label: "3 RRs", value: 100 });
    rentRows.push({ label: "4 RRs", value: 200 });
  } else if (tile.kind === "utility") {
    // utilities are formula-based; render label/text without a money column
    rentRows.push({ label: "Rent (1 utility)", value: 0, suffix: "4 × dice" });
    rentRows.push({ label: "Both utilities", value: 0, suffix: "10 × dice" });
  }

  return (
    <div className="buy-modal-backdrop">
      <div className="buy-modal glass-v2">
        <div className="buy-modal-band" style={bandStyle}>
          {tile.name}
        </div>
        <div className="buy-modal-body">
          <div className="buy-modal-price">
            <Money value={price} size={28} className="buy-modal-price-money" />
          </div>
          {rentRows.length > 0 && (
            <table className="buy-modal-rent-table">
              <tbody>
                {rentRows.map((r) => (
                  <tr key={r.label}>
                    <td>{r.label}</td>
                    <td>{r.suffix ? r.suffix : <Money value={r.value} size={11} bare />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="buy-modal-cash">
            Your cash: <strong><Money value={myMoney} size={12} /></strong>
          </div>
          {!canAfford && (
            <div className="buy-modal-warn">
              <IconWarn size={14} />
              <span>Not enough money to buy.</span>
            </div>
          )}
          <div className="buy-modal-buttons">
            <button className="btn btn-primary" onClick={onBuy} disabled={!canAfford}>
              <IconCash size={16} />
              <span>Buy for {price.toLocaleString()}</span>
            </button>
            <button className="btn btn-secondary" onClick={onSkip}>Skip</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// CardModal — slim text overlay (Phase 18).
// ---------------------------------------------------------------------------
interface CardModalProps {
  card: LastCardDrawn;
  isActive: boolean;
  onAck: () => void;
  autoDismissMs?: number;
}

export function CardModal({ card, isActive, onAck, autoDismissMs = 3200 }: CardModalProps) {
  const [acked, setAcked] = useState(false);

  useEffect(() => {
    setAcked(false);
    if (!isActive) return;
    const tDismiss = window.setTimeout(() => {
      if (!acked) {
        setAcked(true);
        onAck();
      }
    }, autoDismissMs);
    return () => { window.clearTimeout(tDismiss); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.seq, isActive, autoDismissMs]);

  const isChance = card.deck === "chance";
  const deckLabel = isChance ? "CHANCE" : "COMMUNITY CHEST";
  const accent = isChance ? "#ec6a1f" : "#2a6dc6";

  const handleOk = () => {
    if (acked) return;
    setAcked(true);
    if (isActive) onAck();
  };

  return (
    <div
      className="card-text-overlay"
      key={card.seq}
      style={{
        position: "fixed",
        left: "50%",
        bottom: "calc(var(--action-bar-h, 110px) + 24px)",
        transform: "translateX(-50%)",
        // Phase 47: was 40 — the open-by-default chat panel (z 80) could
        // cover the card OK button. Above chat + toasts, below modals (1100).
        zIndex: 1050,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 8,
        pointerEvents: "auto",
        animation: "card-text-rise 360ms ease-out",
      }}
    >
      <div
        style={{
          background: "rgba(20, 26, 40, 0.92)",
          border: `2px solid ${accent}`,
          borderRadius: 12,
          padding: "12px 22px",
          boxShadow: `0 8px 32px rgba(0,0,0,0.55), 0 0 0 1px rgba(255,255,255,0.08), 0 0 18px ${accent}55`,
          maxWidth: "min(520px, 88vw)",
          textAlign: "center",
          color: "#fff",
        }}
      >
        <div
          style={{
            fontFamily: '"Cinzel", Georgia, serif',
            fontWeight: 700,
            fontSize: 13,
            letterSpacing: "0.16em",
            color: accent,
            textTransform: "uppercase",
          }}
        >
          {deckLabel}
        </div>
        <div
          style={{
            fontSize: 18,
            fontWeight: 600,
            lineHeight: 1.3,
            margin: "6px 0 4px",
            color: "#fff",
          }}
        >
          {card.text}
        </div>
        <div
          style={{
            fontSize: 12,
            color: "rgba(255,255,255,0.65)",
            fontStyle: "italic",
          }}
        >
          drawn by {card.playerName}
        </div>
        {isActive && (
          <button
            className="btn btn-secondary card-modal-ok"
            onClick={handleOk}
            style={{ marginTop: 10, padding: "6px 18px" }}
          >
            OK
          </button>
        )}
      </div>
      <style>{`
        @keyframes card-text-rise {
          from { opacity: 0; transform: translate(-50%, 16px); }
          to   { opacity: 1; transform: translate(-50%, 0); }
        }
      `}</style>
    </div>
  );
}

// ===========================================================================
// SimpleTradeModal — phase 13 redesign, glyphs swapped to icons in Phase 24.
// ===========================================================================
interface SimpleTradeModalProps {
  selfId: string;
  players: GamePlayer[];
  ownership: Record<number, string>;
  building: Record<number, BuildingState>;
  myMoney: number;
  myJailFree: { chance: number; cc: number };
  /** Phase 43: passed through to PropMiniCard so each card shows current rent
   *  using the same canonical computeRent the My Properties panel uses. */
  lastDiceSum: number;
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

// Phase 43 — PropMiniCard: visual property card used in both the trade
// picker (clickable, toggle) and the incoming trade preview (readOnly).
// Shows color band, name, current rent at the property's current state
// (mirror of My Properties panel, via the same canonical computeRent),
// price + mortgage value, house/hotel pips, and a prominent MORTGAGED
// overlay so a player cannot accidentally accept a trade for paper.
interface PropMiniCardProps {
  idx: number;
  selected?: boolean;
  blocked?: boolean;
  blockedReason?: string;
  onToggle?: () => void;
  building: Record<number, BuildingState>;
  /** Ownership map — used to look up the owner for the rent calc. Optional;
   *  rent line is omitted if not provided (back-compat). */
  ownership?: Record<number, string>;
  /** Last dice sum — needed for utility rent. Optional. */
  lastDiceSum?: number;
  /** "picker" (clickable toggle) vs "readonly" (display only, no toggle/check). */
  mode?: "picker" | "readonly";
}

function PropMiniCard({
  idx, selected = false, blocked = false, blockedReason = "",
  onToggle, building, ownership, lastDiceSum = 0, mode = "picker",
}: PropMiniCardProps) {
  const t = TILES[idx];
  const b = building[idx];
  const mortgaged = !!b?.mortgaged;
  const price = t.price ?? 0;
  const mortgageVal = Math.floor(price / 2);
  const houses = b?.houses ?? 0;

  // Phase 43: current rent at current state. Identical to My Properties panel.
  // Utility rent shown as multiplier ("4× dice") since it depends on the roll.
  let rentNode: ReactNode = null;
  if (ownership && ownership[idx]) {
    const ownerId = ownership[idx];
    if (mortgaged) {
      rentNode = <span className="pmini-rent pmini-rent-zero">No rent</span>;
    } else if (t.kind === "utility") {
      const mult = computeRent(idx, ownerId, ownership, 1, building);
      rentNode = (
        <span className="pmini-rent">
          Rent {mult}× <span className="pmini-rent-suffix">dice</span>
        </span>
      );
    } else {
      const rent = computeRent(idx, ownerId, ownership, lastDiceSum, building);
      rentNode = (
        <span className="pmini-rent">
          Rent <Money value={rent} size={11} bare />
        </span>
      );
    }
  }

  const readOnly = mode === "readonly";
  const Tag: "button" | "div" = readOnly ? "div" : "button";
  const tagProps: Record<string, unknown> = readOnly
    ? { className: `pmini-card pmini-readonly ${mortgaged ? "pmini-mortgaged" : ""}` }
    : {
        className: `pmini-card ${selected ? "pmini-on" : ""} ${blocked ? "pmini-blocked" : ""} ${mortgaged ? "pmini-mortgaged" : ""}`,
        onClick: blocked ? undefined : onToggle,
        title: blocked ? blockedReason : selected ? "Remove from offer" : "Add to offer",
        disabled: blocked,
      };

  return (
    <Tag {...tagProps}>
      <div className="pmini-band" style={{ background: tileColor(idx) }} />
      <div className="pmini-body">
        <div className="pmini-name">{t.name}</div>
        <div className="pmini-meta">
          <span className="pmini-price" title="Purchase price">
            <Money value={price} size={11} bare />
          </span>
          {houses === 5 && <IconHotel size={12} title="Hotel" />}
          {houses > 0 && houses < 5 && <IconHouseRow count={houses} size={11} title={`${houses} house${houses === 1 ? "" : "s"}`} />}
          {mortgaged
            ? <span className="pmini-mort-tag" title={`Mortgaged — unmortgage costs ${Math.ceil((price * 11) / 20)}`}>MORTGAGED</span>
            : (price > 0 && <span className="pmini-mort-val" title="Mortgage value if you mortgage it">M <Money value={mortgageVal} size={10} bare /></span>)}
        </div>
        {rentNode && <div className="pmini-rent-row">{rentNode}</div>}
      </div>
      {!readOnly && selected && <div className="pmini-check"><IconCheck size={14} /></div>}
      {mortgaged && <div className="pmini-mort-overlay" aria-hidden />}
    </Tag>
  );
}

// Phase 43 — visual chips for cash and Get-Out-of-Jail-Free cards inside a
// trade bundle. Same gold/navy aesthetic as the rest of the modal.
function CashChip({ amount }: { amount: number }) {
  if (amount <= 0) return null;
  return (
    <div className="trade-chip trade-chip-cash" title={`${amount} cash`}>
      <IconCash size={16} />
      <Money value={amount} size={13} bare />
    </div>
  );
}

function JailFreeChip({ count, source }: { count: number; source: "chance" | "cc" }) {
  if (count <= 0) return null;
  const label = source === "chance" ? "Chance Jail-Free" : "Community Chest Jail-Free";
  return (
    <div className="trade-chip trade-chip-jf" title={label}>
      <IconJailFree size={14} />
      <span className="trade-chip-jf-label">{count}× {source === "chance" ? "Chance" : "CC"} Jail-Free</span>
    </div>
  );
}

// Phase 43 — read-only visualization of a TradeBundle: visual property
// cards + cash chip + jail-free chips. Used by IncomingTradeModal so the
// recipient sees identical visuals to what the proposer composed.
interface TradeBundleViewProps {
  bundle: TradeBundle;
  building: Record<number, BuildingState>;
  ownership: Record<number, string>;
  lastDiceSum: number;
}

function TradeBundleView({ bundle, building, ownership, lastDiceSum }: TradeBundleViewProps) {
  const empty =
    bundle.money === 0 && bundle.properties.length === 0 &&
    bundle.jailFree.chance === 0 && bundle.jailFree.cc === 0;
  if (empty) return <div className="trade-bundle-empty">— nothing —</div>;
  return (
    <div className="trade-bundle-view">
      {bundle.properties.length > 0 && (
        <div className="trade-bundle-props">
          {bundle.properties.map((idx) => (
            <PropMiniCard
              key={idx}
              idx={idx}
              building={building}
              ownership={ownership}
              lastDiceSum={lastDiceSum}
              mode="readonly"
            />
          ))}
        </div>
      )}
      {(bundle.money > 0 || bundle.jailFree.chance > 0 || bundle.jailFree.cc > 0) && (
        <div className="trade-bundle-chips">
          <CashChip amount={bundle.money} />
          <JailFreeChip count={bundle.jailFree.chance} source="chance" />
          <JailFreeChip count={bundle.jailFree.cc} source="cc" />
        </div>
      )}
    </div>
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
        <span className="money-slider-label"><IconCash size={12} /> {label}</span>
        <span className="money-slider-value" style={{ color }}><Money value={value} size={12} bare /></span>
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
      <div className="money-slider-cap">max <Money value={max} size={11} bare /></div>
    </div>
  );
}

export function SimpleTradeModal(props: SimpleTradeModalProps) {
  const { selfId, players, ownership, building, myMoney, myJailFree, lastDiceSum, onSend, onClose } = props;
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
  else if (target && wantMoney > target.money) invalidReason = `${target.name} doesn't have ${wantMoney}`;
  else if (giveJF.chance > myJailFree.chance || giveJF.cc > myJailFree.cc) invalidReason = "You don't hold those jail-free cards";
  else if (target && (wantJF.chance > target.jailFreeCards.chance || wantJF.cc > target.jailFreeCards.cc)) invalidReason = "They don't hold those jail-free cards";

  const valid = !invalidReason;

  const ownedByPlayer: Record<string, number[]> = {};
  for (const [k, v] of Object.entries(ownership)) (ownedByPlayer[v] ||= []).push(Number(k));

  // ---------------- Step 1: Pick partner -----------------
  if (step === "partner") {
    return (
      <div className="trade-v2-backdrop" onClick={onClose}>
        <div className="trade-v2-modal glass-v2" onClick={(e) => e.stopPropagation()}>
          <div className="trade-v2-header">
            <h2><IconHandshake size={18} /> Trade with…</h2>
            <button className="btn-icon" onClick={onClose} title="Close"><IconClose size={16} /></button>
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
                    <div className="trade-v2-partner-name">
                      <span>{p.name}</span>
                      <TokenChip piece={p.piece} color={p.color} size={11} />
                    </div>
                    <div className="trade-v2-partner-meta">
                      <Money value={p.money} size={11} bare />
                      <span> · {tokens} {tokens === 1 ? "property" : "properties"}</span>
                      {p.piece && <span> · {pieceName(p.piece)}</span>}
                    </div>
                  </div>
                  <span className="trade-v2-partner-arrow"><IconArrowRight size={16} /></span>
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
      <div className="trade-v2-modal trade-v2-modal-offer glass-v2" onClick={(e) => e.stopPropagation()}>
        <div className="trade-v2-header">
          {candidates.length > 1 && (
            <button className="btn-icon trade-v2-back" onClick={() => setStep("partner")} title="Back">
              <IconArrowLeft size={14} />
              <span>Back</span>
            </button>
          )}
          <h2>
            <IconHandshake size={16} /> Trade with{" "}
            <span className="trade-v2-target">
              <TokenChip piece={target?.piece} color={target?.color ?? "#888"} size={12} />
              <span>{target?.name ?? "?"}</span>
              {target?.piece && (
                <span style={{ color: "rgba(255,255,255,0.55)", fontSize: 12, marginLeft: 4 }}>
                  ({pieceName(target.piece)})
                </span>
              )}
            </span>
          </h2>
          <button className="btn-icon" onClick={onClose} title="Close"><IconClose size={16} /></button>
        </div>
        <div className="trade-v2-body">
          <TradeColumn
            heading="You give"
            color="#ff7a6c"
            props={myProps}
            selected={giveProps}
            onToggleProp={(idx) => toggleProp(giveProps, idx, setGiveProps)}
            building={building}
            ownership={ownership}
            lastDiceSum={lastDiceSum}
            money={giveMoney}
            onMoney={setGiveMoney}
            maxMoney={myMoney}
            jailFree={giveJF}
            availableJF={myJailFree}
            onJailFree={setGiveJF}
          />
          <div className="trade-v2-arrows" aria-hidden>
            <IconSwap size={28} />
          </div>
          <TradeColumn
            heading="You get"
            color="#7be0a4"
            props={targetProps}
            selected={wantProps}
            onToggleProp={(idx) => toggleProp(wantProps, idx, setWantProps)}
            building={building}
            ownership={ownership}
            lastDiceSum={lastDiceSum}
            money={wantMoney}
            onMoney={setWantMoney}
            maxMoney={target?.money ?? 0}
            jailFree={wantJF}
            availableJF={target?.jailFreeCards ?? { chance: 0, cc: 0 }}
            onJailFree={setWantJF}
          />
        </div>
        <div className="trade-v2-footer">
          {!valid && <div className="trade-v2-reason"><IconWarn size={14} /> {invalidReason}</div>}
          <button
            className="trade-v2-send"
            disabled={!valid}
            onClick={() => target && onSend(target.socketId, giveBundle, wantBundle)}
          >
            <IconHandshake size={16} />
            <span>Send Trade Offer</span>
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
  /** Phase 43: forwarded to PropMiniCard for the rent display. */
  ownership: Record<number, string>;
  lastDiceSum: number;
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
              ownership={p.ownership}
              lastDiceSum={p.lastDiceSum}
              mode="picker"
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
            <IconJailFree size={13} />
            <span>Chance Jail-Free</span>
            {p.jailFree.chance > 0 && <IconCheck size={13} />}
          </button>
        )}
        {p.availableJF.cc > 0 && (
          <button
            className={`trade-v2-jf-btn ${p.jailFree.cc > 0 ? "on" : ""}`}
            onClick={() => p.onJailFree({ ...p.jailFree, cc: p.jailFree.cc > 0 ? 0 : 1 })}
            title="Toggle Community Chest Get Out of Jail Free card"
          >
            <IconJailFree size={13} />
            <span>CC Jail-Free</span>
            {p.jailFree.cc > 0 && <IconCheck size={13} />}
          </button>
        )}
      </div>
    </div>
  );
}

// ===========================================================================
// IncomingTradeModal — clean accept/decline with slide-in animation.
// Phase 43: render bundles as visual property cards (TradeBundleView) so
// the recipient sees the same color-banded cards the proposer composed.
// ===========================================================================
interface IncomingTradeModalProps {
  trade: PendingTrade;
  proposer: GamePlayer | null;
  target: GamePlayer | null;
  /** Phase 43: passed through to TradeBundleView so each property in the
   *  trade renders as a visual card with current rent / mortgage / pips. */
  ownership: Record<number, string>;
  building: Record<number, BuildingState>;
  lastDiceSum: number;
  onAccept: () => void;
  onDecline: () => void;
}

export function IncomingTradeModal({
  trade, proposer, target: _target, ownership, building, lastDiceSum,
  onAccept, onDecline,
}: IncomingTradeModalProps) {
  return (
    <div className="trade-v2-backdrop">
      <div className="trade-v2-incoming trade-v2-incoming-v43 glass-v2" onClick={(e) => e.stopPropagation()}>
        <div className="trade-v2-incoming-head" style={{ borderTopColor: proposer?.color ?? "#888" }}>
          <TokenChip piece={proposer?.piece} color={proposer?.color ?? "#888"} size={14} />
          <span>
            <strong>{proposer?.name ?? "?"}</strong>
            {proposer?.piece && <em style={{ marginLeft: 4, color: "rgba(255,255,255,0.55)", fontStyle: "normal" }}>· {pieceName(proposer.piece)}</em>}
            {" "}wants to trade!
          </span>
        </div>
        <div className="trade-v2-incoming-body trade-v2-incoming-body-v43">
          <div className="trade-v2-incoming-side">
            <div className="trade-v2-incoming-tag" style={{ color: "#7be0a4" }}>They give</div>
            <TradeBundleView bundle={trade.give} building={building} ownership={ownership} lastDiceSum={lastDiceSum} />
          </div>
          <div className="trade-v2-incoming-arrow" aria-hidden><IconSwap size={22} /></div>
          <div className="trade-v2-incoming-side">
            <div className="trade-v2-incoming-tag" style={{ color: "#ff7a6c" }}>You give</div>
            <TradeBundleView bundle={trade.want} building={building} ownership={ownership} lastDiceSum={lastDiceSum} />
          </div>
        </div>
        <div className="trade-v2-incoming-buttons">
          <button className="trade-v2-decline" onClick={onDecline}>
            <IconClose size={14} />
            <span>Decline</span>
          </button>
          <button className="trade-v2-accept" onClick={onAccept}>
            <IconCheck size={14} />
            <span>Accept</span>
          </button>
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
    <div className="trade-outgoing-indicator glass-v2">
      <TokenChip piece={target?.piece} color={target?.color ?? "#888"} size={12} />
      <span>Waiting for <strong>{target?.name ?? "…"}</strong> to respond</span>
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
      <div className="payment-modal glass-v2">
        <div className="payment-modal-header">
          <IconWarn size={16} />
          <span>You owe <Money value={amount} size={14} /></span>
        </div>
        <div className="payment-modal-body">
          <div className="payment-modal-reason">{reason}</div>
          <div className="payment-modal-creditor">to <strong>{creditorName}</strong></div>
          <div className="payment-modal-cash">
            Your cash: <strong className={canSettle ? "" : "cash-short"}><Money value={myMoney} size={12} /></strong>
          </div>
          {!canSettle && (
            <div className="payment-modal-help">
              Open <strong>My Properties</strong> to <strong>sell houses</strong> or <strong>mortgage</strong> properties to raise cash, or declare bankruptcy.
            </div>
          )}
        </div>
        <div className="payment-modal-buttons">
          <button className="btn btn-primary" disabled={!canSettle} onClick={onSettle} title={canSettle ? `Pay ${amount}` : `Need ${amount - myMoney} more`}>
            <IconCash size={14} />
            <span>Settle {amount.toLocaleString()}</span>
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
    <div className="other-deciding glass-v2">
      <strong>{debtorName}</strong> is settling a <strong><Money value={amount} size={12} /></strong> debt…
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
      className="gameover-backdrop gameover-backdrop-flyover gameover-backdrop-win"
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
      <div className="gameover-card gameover-card-bottom glass-v2">
        <div className="gameover-band" style={{ background: winner?.color ?? "#888" }}>
          <IconTrophy size={18} />
          <span>Final Scoreboard</span>
        </div>
        <div className="gameover-body">
          <table className="scoreboard">
            <thead><tr><th>#</th><th>Player</th><th>Net worth</th><th>Status</th></tr></thead>
            <tbody>
              {sorted.map((p, i) => (
                <tr key={p.socketId} className={p.socketId === winnerId ? "scoreboard-winner" : ""}>
                  <td>{i + 1}</td>
                  <td>
                    <PlayerIdentity name={p.name} color={p.color} piece={p.piece} size={12} />
                    {p.socketId === winnerId && <IconCrown size={14} />}
                  </td>
                  <td><Money value={netWorth(p, ownership, building)} size={12} bare /></td>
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

// ---------------------------------------------------------------------------
// Phase 42: AFK auto-action self-banner.
//
// Prominent banner shown to the active player ("Your turn — auto-rolling in
// Ns") so they know the room won't sit waiting on them indefinitely. Hidden
// when:
//   - secondsLeft is null (timer cleared / game finished / disconnected /
//     debt or trade open)
//   - secondsLeft > VISIBLE_THRESHOLD (no urgency yet — keep the screen
//     clean for the first half of the countdown)
//   - phase isn't an auto-resolved phase (defensive — server already gates)
//
// Wording follows the current phase: "auto-rolling" for awaiting-roll,
// "auto-skipping" for awaiting-buy-decision, "auto-continuing" for
// animating-move + showing-card.
// ---------------------------------------------------------------------------

interface AfkSelfBannerProps {
  /** Whole seconds remaining, or null if no timer is armed. */
  secondsLeft: number | null;
  /** Active turnPhase, drives the verb. */
  phase: string | null;
}

const AFK_BANNER_VISIBLE_THRESHOLD_S = 7;

export function AfkSelfBanner({ secondsLeft, phase }: AfkSelfBannerProps) {
  if (secondsLeft == null) return null;
  if (secondsLeft < 0) return null;
  if (secondsLeft > AFK_BANNER_VISIBLE_THRESHOLD_S) return null;

  let verb = "auto-continuing";
  if (phase === "awaiting-roll") verb = "auto-rolling";
  else if (phase === "awaiting-buy-decision") verb = "auto-skipping";
  else if (phase === "showing-card") verb = "auto-continuing";
  else if (phase === "animating-move") verb = "auto-continuing";

  const urgent = secondsLeft <= 3;

  return (
    <div
      className={`afk-self-banner glass-v2 ${urgent ? "afk-self-urgent" : ""}`}
      role="status"
      aria-live="polite"
    >
      <span className="afk-self-banner-icon" aria-hidden>
        <IconWarn size={16} />
      </span>
      <span className="afk-self-banner-text">
        Your turn — {verb} in <strong>{secondsLeft}s</strong>
      </span>
    </div>
  );
}
