// Phase 9: HUD-overlay money particle effect.
//
// When a money transfer happens between players (rent, trade payouts) or to/
// from the bank (tax, card pay/collect, purchase, build/sell, mortgage), we
// fly 4-6 small "$" sprites from the source HUD card to the destination HUD
// card. For bank transfers, the source/destination is a fixed point off the
// nearest board edge.
//
// We do this purely as DOM elements positioned via CSS transforms; no R3F
// integration. That keeps it simple and avoids GL <-> DOM coordinate hassle.
//
// Inputs: the current GameState. The component diffs the per-player money on
// each render and decides which transfers to emit. Single source of truth is
// `lastMove.events` (string log) plus money deltas — combined to figure out
// who owes whom.

import { useEffect, useRef, useState } from "react";
import type { GameState, GamePlayer } from "./types";

/** A single in-flight bundle of $ particles from a source point to a dest point. */
interface FlowBundle {
  id: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  color: string;
  count: number;
  startedAt: number;
}

const FLIGHT_MS = 800;
const PARTICLES_PER_TRANSFER = 5;

interface MoneyFlowProps {
  gameState: GameState | null;
}

/**
 * Look up a HUD player card's screen-center coords by socketId.
 * PlayerStrip renders pcards with data-socket-id; we use that.
 */
function lookupCardCenter(socketId: string): { x: number; y: number } | null {
  const el = document.querySelector(`[data-socket-id="${CSS.escape(socketId)}"]`);
  if (!el) return null;
  const rect = (el as HTMLElement).getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/** Bank "position" = top edge of viewport, slightly off-center. */
function bankPosition(): { x: number; y: number } {
  return { x: window.innerWidth / 2, y: 8 };
}

/**
 * Decide one transfer per money-delta tick. Returns a list of { fromId, toId,
 * amount } pairs. fromId/toId === "bank" for bank transfers.
 *
 * Logic: we look at the events from the latest lastMove + delta sums. If a
 * player's money went UP, find a player whose money went DOWN by an amount
 * matching (or matching one of the events). If no exact match found, mark as
 * bank.
 */
type Transfer = { from: string; to: string; amount: number };

function inferTransfers(
  prev: Record<string, number>,
  cur: Record<string, GamePlayer>,
  events: string[],
): Transfer[] {
  const deltas: { socketId: string; delta: number }[] = [];
  for (const id of Object.keys(cur)) {
    const before = prev[id];
    if (before === undefined) continue;
    const d = cur[id].money - before;
    if (d !== 0) deltas.push({ socketId: id, delta: d });
  }
  if (deltas.length === 0) return [];

  // Try to pair positive deltas with negative deltas of equal magnitude.
  const pos = deltas.filter((d) => d.delta > 0);
  const neg = deltas.filter((d) => d.delta < 0);
  const used = new Set<string>();
  const transfers: Transfer[] = [];
  for (const p of pos) {
    const match = neg.find(
      (n) => !used.has(n.socketId) && Math.abs(n.delta) === p.delta,
    );
    if (match) {
      used.add(match.socketId);
      used.add(p.socketId);
      transfers.push({ from: match.socketId, to: p.socketId, amount: p.delta });
    } else {
      // Bank → player (collect $200, GO, win 2nd prize, etc.)
      used.add(p.socketId);
      transfers.push({ from: "bank", to: p.socketId, amount: p.delta });
    }
  }
  for (const n of neg) {
    if (used.has(n.socketId)) continue;
    // Player → bank (tax, card pay, purchase, build, mortgage interest, etc.)
    transfers.push({ from: n.socketId, to: "bank", amount: -n.delta });
  }

  // events list is unused for the flow itself but available for debug.
  void events;
  return transfers;
}

export function MoneyFlow({ gameState }: MoneyFlowProps) {
  const [bundles, setBundles] = useState<FlowBundle[]>([]);
  const prevMoneyRef = useRef<Record<string, number>>({});
  const idRef = useRef(0);

  useEffect(() => {
    if (!gameState) {
      prevMoneyRef.current = {};
      return;
    }
    const cur: Record<string, GamePlayer> = {};
    for (const p of gameState.players) cur[p.socketId] = p;
    const prev = prevMoneyRef.current;

    // First broadcast: capture baseline only.
    const isFirstFrame = Object.keys(prev).length === 0;
    if (isFirstFrame) {
      for (const p of gameState.players) prev[p.socketId] = p.money;
      return;
    }

    const events = gameState.lastMove?.events ?? [];
    const transfers = inferTransfers(prev, cur, events);

    // Update baseline.
    for (const p of gameState.players) prev[p.socketId] = p.money;

    if (transfers.length === 0) return;

    // Resolve screen positions on next paint (so React has rendered the cards).
    requestAnimationFrame(() => {
      const newBundles: FlowBundle[] = [];
      for (const t of transfers) {
        const start =
          t.from === "bank"
            ? bankPosition()
            : lookupCardCenter(t.from) ?? bankPosition();
        const end =
          t.to === "bank"
            ? bankPosition()
            : lookupCardCenter(t.to) ?? bankPosition();
        const color =
          t.from === "bank"
            ? "#2ecc71" // bank → player: green positive
            : t.to === "bank"
              ? "#e74c3c" // player → bank: red outflow
              : "#f1c40f"; // player → player: yellow rent/transfer
        newBundles.push({
          id: idRef.current++,
          startX: start.x,
          startY: start.y,
          endX: end.x,
          endY: end.y,
          color,
          count: PARTICLES_PER_TRANSFER + (Math.abs(t.amount) > 200 ? 1 : 0),
          startedAt: performance.now(),
        });
      }
      setBundles((b) => [...b, ...newBundles]);
    });
  }, [gameState]);

  // Cleanup expired bundles periodically.
  useEffect(() => {
    const iv = window.setInterval(() => {
      const now = performance.now();
      setBundles((b) => b.filter((x) => now - x.startedAt < FLIGHT_MS + 400));
    }, 600);
    return () => window.clearInterval(iv);
  }, []);

  return (
    <div className="moneyflow-container" aria-hidden>
      {bundles.map((b) => (
        <FlowBundleEl key={b.id} bundle={b} />
      ))}
    </div>
  );
}

function FlowBundleEl({ bundle }: { bundle: FlowBundle }) {
  const dx = bundle.endX - bundle.startX;
  const dy = bundle.endY - bundle.startY;
  // Arc peak Y above the midpoint by a fraction of total distance.
  const dist = Math.hypot(dx, dy);
  const arcHeight = -Math.min(120, Math.max(40, dist * 0.18));
  return (
    <>
      {Array.from({ length: bundle.count }).map((_, i) => {
        // Spread the per-particle delays so they stagger.
        const delayMs = i * 60;
        // Per-particle horizontal jitter so they don't perfectly overlap.
        const jitterX = (i - bundle.count / 2) * 8;
        const jitterY = ((i * 7) % 5) * 4;
        return (
          <span
            key={i}
            className="moneyflow-particle"
            style={
              {
                left: `${bundle.startX + jitterX}px`,
                top: `${bundle.startY + jitterY}px`,
                color: bundle.color,
                animationDelay: `${delayMs}ms`,
                animationDuration: `${FLIGHT_MS}ms`,
                ["--mf-dx" as string]: `${dx}px`,
                ["--mf-dy" as string]: `${dy}px`,
                ["--mf-arcY" as string]: `${arcHeight}px`,
              } as React.CSSProperties
            }
          >
            $
          </span>
        );
      })}
    </>
  );
}
