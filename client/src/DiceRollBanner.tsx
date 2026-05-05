// Phase 30: post-settle dice readout banner.
//
// A slim non-blocking glass pill that pops in at the top-center of the
// viewport AFTER the dice snap completes, displaying both rolled values
// and the total. Belt-and-suspenders readability layer paired with the
// CameraDirector dice-shot retarget — even if the camera framing is off
// (cinematic mode disabled, user is dragging the camera, etc.) the player
// can always read the result here.
//
// Lifecycle (per gameState.lastMove.seq change):
//   t = 0          roll begins; banner stays hidden
//   t = ~2900ms    ROLL_MS + SNAP_MS — snap completes, dice are stable
//                  → banner pops in (fade + slight slide-down)
//   t = ~5500ms    banner fades out (~600ms ease)
//
// Hidden when:
//   - No lastMove yet (first turn)
//   - The "card move" pseudo-roll (d1 = d2 = 0)
//   - ~2.6s window has elapsed since the banner became visible
//
// Style: glass-v2 with gold accent on the total. Pointer-events: none so
// it can't block any HUD interaction.

import { useEffect, useState } from "react";
import type { GameState } from "./types";
import { getDiceRollMs } from "./anim";

// Phase 38: reveal delay is derived per-roll from the recorded trajectory
// duration, since simulated rolls vary in length. 80ms early so the pop
// coincides with landing rather than catching the tail of it.
const HOLD_MS = 2400;
const FADE_MS = 600;

interface DiceRollBannerProps {
  gameState: GameState | null | undefined;
}

interface BannerVisible {
  d1: number;
  d2: number;
  doubles: boolean;
  seq: number;
  state: "in" | "out";
}

export function DiceRollBanner({ gameState }: DiceRollBannerProps) {
  const move = gameState?.lastMove;
  const lastRoll = gameState?.lastRoll;
  const [visible, setVisible] = useState<BannerVisible | null>(null);

  useEffect(() => {
    if (!move || !lastRoll) return;
    const [d1, d2] = lastRoll;
    if (d1 === 0 && d2 === 0) return; // card-driven move, no roll

    const seq = move.seq;
    const isDoubles = !!move.isDoubles;
    const REVEAL_DELAY_MS = Math.max(0, getDiceRollMs(move.trajectory) - 80);

    const tIn = window.setTimeout(() => {
      setVisible({ d1, d2, doubles: isDoubles, seq, state: "in" });
    }, REVEAL_DELAY_MS);

    const tOut = window.setTimeout(() => {
      setVisible((cur) => (cur && cur.seq === seq ? { ...cur, state: "out" } : cur));
    }, REVEAL_DELAY_MS + HOLD_MS);

    const tClear = window.setTimeout(() => {
      setVisible((cur) => (cur && cur.seq === seq ? null : cur));
    }, REVEAL_DELAY_MS + HOLD_MS + FADE_MS + 50);

    return () => {
      window.clearTimeout(tIn);
      window.clearTimeout(tOut);
      window.clearTimeout(tClear);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [move?.seq]);

  if (!visible) return null;

  const total = visible.d1 + visible.d2;
  return (
    <div
      className={`dice-roll-banner glass-v2 dice-roll-banner-${visible.state}`}
      role="status"
      aria-live="polite"
    >
      <span className="dice-roll-banner-die" aria-label={`die one shows ${visible.d1}`}>
        <PipFace value={visible.d1} />
      </span>
      <span className="dice-roll-banner-plus" aria-hidden="true">+</span>
      <span className="dice-roll-banner-die" aria-label={`die two shows ${visible.d2}`}>
        <PipFace value={visible.d2} />
      </span>
      <span className="dice-roll-banner-eq" aria-hidden="true">=</span>
      <span className="dice-roll-banner-total" aria-label={`total ${total}`}>{total}</span>
      {visible.doubles && (
        <span className="dice-roll-banner-doubles" aria-label="doubles">DOUBLES</span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// PipFace — tiny inline-SVG die face. Matches the in-game ivory + indented
// pip aesthetic without dragging in a canvas texture.
// ---------------------------------------------------------------------------

const PIP_POSITIONS: Record<number, [number, number][]> = {
  1: [[12, 12]],
  2: [[7, 7], [17, 17]],
  3: [[7, 7], [12, 12], [17, 17]],
  4: [[7, 7], [17, 7], [7, 17], [17, 17]],
  5: [[7, 7], [17, 7], [12, 12], [7, 17], [17, 17]],
  6: [[7, 7], [17, 7], [7, 12], [17, 12], [7, 17], [17, 17]],
};

function PipFace({ value }: { value: number }) {
  const v = Math.max(1, Math.min(6, Math.round(value)));
  const pips = PIP_POSITIONS[v] ?? [];
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <defs>
        <linearGradient id={`die-grad-${v}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#fbf3df" />
          <stop offset="100%" stopColor="#f0e3c2" />
        </linearGradient>
      </defs>
      <rect x="1.5" y="1.5" width="21" height="21" rx="3.5" ry="3.5"
            fill={`url(#die-grad-${v})`} stroke="rgba(120,100,70,0.55)" strokeWidth="0.8" />
      {pips.map(([cx, cy], i) => (
        <circle key={i} cx={cx} cy={cy} r="1.7" fill="#1a1410" />
      ))}
    </svg>
  );
}
