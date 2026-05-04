// Phase 9: HUD-overlay money particle effect.
//
// When a money transfer happens between players (rent, trade payouts) or to/
// from the bank (tax, card pay/collect, purchase, build/sell, mortgage), we
// fly several "$" sprites from the source HUD card to the destination HUD card.
// For bank transfers, the source/destination is a fixed point off the nearest
// board edge.
//
// Phase 12: drama upgrade
//   - PARTICLES_PER_TRANSFER 5 → 11
//   - FLIGHT_MS 800 → 1500 (slower, more visible)
//   - Each transfer ALSO emits a big floating "+$AMOUNT" text at the receiver
//     that scales up then back down over 900ms in green/red — way more
//     obvious "you got/lost money" feedback than the particles alone.
//   - Per-particle font is bumped via the .moneyflow-particle CSS rule
//     (32px instead of 22px); see index.html.

import { useEffect, useRef, useState } from "react";
import { Sfx } from "./Sfx";
import type { GameState, GamePlayer } from "./types";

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

interface AmountPop {
  id: number;
  x: number;
  y: number;
  amount: number;
  positive: boolean;
  startedAt: number;
}

const FLIGHT_MS = 900;
const POP_MS = 1200;
const PARTICLES_PER_TRANSFER = 5;

interface MoneyFlowProps {
  gameState: GameState | null;
}

function lookupCardCenter(socketId: string): { x: number; y: number } | null {
  const el = document.querySelector(`[data-socket-id="${CSS.escape(socketId)}"]`);
  if (!el) return null;
  const rect = (el as HTMLElement).getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

function bankPosition(): { x: number; y: number } {
  return { x: window.innerWidth / 2, y: 8 };
}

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
      used.add(p.socketId);
      transfers.push({ from: "bank", to: p.socketId, amount: p.delta });
    }
  }
  for (const n of neg) {
    if (used.has(n.socketId)) continue;
    transfers.push({ from: n.socketId, to: "bank", amount: -n.delta });
  }

  void events;
  return transfers;
}

export function MoneyFlow({ gameState }: MoneyFlowProps) {
  const [bundles, setBundles] = useState<FlowBundle[]>([]);
  const [pops, setPops] = useState<AmountPop[]>([]);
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

    const isFirstFrame = Object.keys(prev).length === 0;
    if (isFirstFrame) {
      for (const p of gameState.players) prev[p.socketId] = p.money;
      return;
    }

    const events = gameState.lastMove?.events ?? [];
    const transfers = inferTransfers(prev, cur, events);

    for (const p of gameState.players) prev[p.socketId] = p.money;

    if (transfers.length === 0) return;

    requestAnimationFrame(() => {
      const newBundles: FlowBundle[] = [];
      const newPops: AmountPop[] = [];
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
            ? "#2ecc71"
            : t.to === "bank"
              ? "#e74c3c"
              : "#f1c40f";
        newBundles.push({
          id: idRef.current++,
          startX: start.x,
          startY: start.y,
          endX: end.x,
          endY: end.y,
          color,
          count: PARTICLES_PER_TRANSFER + (Math.abs(t.amount) > 200 ? 2 : 0),
          startedAt: performance.now(),
        });
        // Phase 12: big floating amount text at the receiver. For bank → bank
        // (shouldn't really happen) we just skip the pop. For player ↔ player,
        // show "+$X" at the receiver in green and "−$X" at the sender in red.
        if (t.to !== "bank") {
          newPops.push({
            id: idRef.current++,
            x: end.x,
            y: end.y,
            amount: t.amount,
            positive: true,
            startedAt: performance.now(),
          });
        }
        if (t.from !== "bank") {
          newPops.push({
            id: idRef.current++,
            x: start.x,
            y: start.y,
            amount: t.amount,
            positive: false,
            startedAt: performance.now(),
          });
        }
      }
      if (newBundles.length > 0) Sfx.play("moneyChime");
      setBundles((b) => [...b, ...newBundles]);
      setPops((p) => [...p, ...newPops]);
    });
  }, [gameState]);

  // GC expired bundles + pops periodically.
  useEffect(() => {
    const iv = window.setInterval(() => {
      const now = performance.now();
      setBundles((b) => b.filter((x) => now - x.startedAt < FLIGHT_MS + 400));
      setPops((p) => p.filter((x) => now - x.startedAt < POP_MS + 200));
    }, 700);
    return () => window.clearInterval(iv);
  }, []);

  return (
    <div className="moneyflow-container" aria-hidden>
      {bundles.map((b) => (
        <FlowBundleEl key={b.id} bundle={b} />
      ))}
      {pops.map((p) => (
        <AmountPopEl key={p.id} pop={p} />
      ))}
    </div>
  );
}

function FlowBundleEl({ bundle }: { bundle: FlowBundle }) {
  const dx = bundle.endX - bundle.startX;
  const dy = bundle.endY - bundle.startY;
  const dist = Math.hypot(dx, dy);
  const arcHeight = -Math.min(180, Math.max(60, dist * 0.22));
  return (
    <>
      {Array.from({ length: bundle.count }).map((_, i) => {
        const delayMs = i * 75;
        const jitterX = (i - bundle.count / 2) * 10;
        const jitterY = ((i * 7) % 5) * 5;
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

function AmountPopEl({ pop }: { pop: AmountPop }) {
  const cls = pop.positive ? "moneyflow-pop moneyflow-pop-pos" : "moneyflow-pop moneyflow-pop-neg";
  const text = (pop.positive ? "+$" : "−$") + pop.amount.toLocaleString();
  return (
    <span
      className={cls}
      style={{
        left: `${pop.x}px`,
        top: `${pop.y}px`,
        animationDuration: `${POP_MS}ms`,
      }}
    >
      {text}
    </span>
  );
}
