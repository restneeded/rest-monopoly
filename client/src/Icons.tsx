// Phase 24: hand-tuned inline SVG icon set.
//
// HUD design rule (Phase 24): NO TEXT GLYPHS as iconography. No $, no emoji,
// no triangle carets, no ✓ ✕ ⇄ ←. Every visual mark is rendered as an inline
// SVG drawn at 1.5px stroke against a 24×24 viewBox. Icons inherit color via
// `currentColor` so they take on whatever the parent text color is — gold,
// muted, danger, etc. Sizes default to 16 but accept any number.
//
// Icons are pure presentational; aria-hidden by default. Add an explicit
// `title` prop to expose a label.

import type { CSSProperties, ReactNode, SVGProps } from "react";

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "size"> {
  size?: number | string;
  title?: string;
}

const baseSvg = (size: number | string | undefined, rest: SVGProps<SVGSVGElement>) => ({
  viewBox: "0 0 24 24",
  width: size ?? 16,
  height: size ?? 16,
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": rest["aria-hidden"] ?? true,
  focusable: false as unknown as boolean,
  ...rest,
});

function withTitle(title: string | undefined, children: ReactNode): ReactNode {
  if (!title) return children;
  return (
    <>
      <title>{title}</title>
      {children}
    </>
  );
}

// ---------------------------------------------------------------------------
// Money & values
// ---------------------------------------------------------------------------

/** Cash bill — replaces every "$" glyph in the HUD. */
export function IconCash({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <rect x="2.5" y="6" width="19" height="12" rx="2" />
          <circle cx="12" cy="12" r="2.5" />
          <path d="M5.5 9.2v-.2M5.5 14.8v.2M18.5 9.2v-.2M18.5 14.8v.2" />
        </>,
      )}
    </svg>
  );
}

/** Stack of coins — used in the action-bar money pulse. */
export function IconCoinStack({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <ellipse cx="12" cy="6" rx="7" ry="2.4" />
          <path d="M5 6v3.6c0 1.33 3.13 2.4 7 2.4s7-1.07 7-2.4V6" />
          <path d="M5 12v3.6c0 1.33 3.13 2.4 7 2.4s7-1.07 7-2.4V12" />
        </>,
      )}
    </svg>
  );
}

/** Up trending arrow — earned. */
export function IconTrendUp({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M3 17l6-6 4 4 8-9" />
          <path d="M14 6h7v7" />
        </>,
      )}
    </svg>
  );
}

/** Down trending arrow — spent. */
export function IconTrendDown({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M3 7l6 6 4-4 8 9" />
          <path d="M14 18h7v-7" />
        </>,
      )}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Buildings
// ---------------------------------------------------------------------------

/** A house silhouette — replaces 🏠. */
export function IconHouse({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M3.5 11.2l8.5-7 8.5 7" />
          <path d="M5.5 10v9h13v-9" />
          <rect x="10" y="13.5" width="4" height="5.5" />
        </>,
      )}
    </svg>
  );
}

/** A hotel — replaces 🏨. Wider footprint, twin-stacked windows. */
export function IconHotel({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M2.5 11.5L12 4l9.5 7.5" />
          <path d="M4 11v9h16v-9" />
          <rect x="7"  y="13" width="3" height="2.6" />
          <rect x="14" y="13" width="3" height="2.6" />
          <rect x="10.5" y="16" width="3" height="4" />
        </>,
      )}
    </svg>
  );
}

/** Combined house+plus — Build action. */
export function IconBuild({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M3.5 11.2l8.5-7 8.5 7" />
          <path d="M5.5 10v9h13v-9" />
          <path d="M14.5 14.5h4.5M16.75 12.25v4.5" strokeWidth="2" />
        </>,
      )}
    </svg>
  );
}

/** House with minus — Sell action. */
export function IconSellHouse({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M3.5 11.2l8.5-7 8.5 7" />
          <path d="M5.5 10v9h13v-9" />
          <path d="M14.5 14.5h4.5" strokeWidth="2" />
        </>,
      )}
    </svg>
  );
}

/** Bank columns — Mortgage action. */
export function IconBank({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M3 9.5L12 4l9 5.5" />
          <path d="M4 9.5h16" />
          <path d="M5.5 11v7.5M9 11v7.5M15 11v7.5M18.5 11v7.5" />
          <path d="M3 20h18" />
        </>,
      )}
    </svg>
  );
}

/** Bank with arrow up-right — Unmortgage. */
export function IconBankUnlock({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M3 9.5L12 4l9 5.5" />
          <path d="M4 9.5h16" />
          <path d="M5.5 11v6M9 11v6M15 11v6M18.5 11v6" />
          <path d="M3 20h18" />
          <path d="M16 5.5l3-1.5M19 4.5v3" strokeWidth="2" />
        </>,
      )}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Game state
// ---------------------------------------------------------------------------

/** Jail bars — for in-jail status. */
export function IconJail({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <rect x="3.5" y="4.5" width="17" height="15" rx="1.5" />
          <path d="M8 4.5v15M12 4.5v15M16 4.5v15" />
          <path d="M3.5 12h17" />
        </>,
      )}
    </svg>
  );
}

/** Get-out-of-jail-free — replaces 🎴. Card silhouette with key. */
export function IconJailFree({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <rect x="4.5" y="3.5" width="11" height="15" rx="1.5" transform="rotate(-6 4.5 3.5)" />
          <circle cx="14.5" cy="14" r="2.2" />
          <path d="M16.4 13.4l3.6-3.6M18.4 11.4l1 1M19.4 10.4l1 1" />
        </>,
      )}
    </svg>
  );
}

/** Crown — winner. */
export function IconCrown({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M3 8l4 4 5-7 5 7 4-4-1.5 11h-15z" />
          <path d="M5 19h14" />
        </>,
      )}
    </svg>
  );
}

/** Trophy — final scoreboard. */
export function IconTrophy({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M7 4h10v5a5 5 0 0 1-10 0V4z" />
          <path d="M5 5H3v2a3 3 0 0 0 3 3M19 5h2v2a3 3 0 0 1-3 3" />
          <path d="M9 14h6v3a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2v-3z" />
          <path d="M7 21h10" />
        </>,
      )}
    </svg>
  );
}

/** Two dice icon — used at the dice indicator. */
export function IconDice({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <rect x="3" y="3" width="14" height="14" rx="2.5" />
          <rect x="9.5" y="9.5" width="11" height="11" rx="2.5" />
          <circle cx="7"  cy="7"  r="1.1" fill="currentColor" stroke="none" />
          <circle cx="13" cy="13" r="1.1" fill="currentColor" stroke="none" />
          <circle cx="14.5" cy="14.5" r="1.1" fill="currentColor" stroke="none" />
          <circle cx="18" cy="18" r="1.1" fill="currentColor" stroke="none" />
        </>,
      )}
    </svg>
  );
}

/** Single die — for the equation row. */
export function IconDie({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <rect x="3" y="3" width="18" height="18" rx="3" />
          <circle cx="8.5"  cy="8.5"  r="1.4" fill="currentColor" stroke="none" />
          <circle cx="15.5" cy="8.5"  r="1.4" fill="currentColor" stroke="none" />
          <circle cx="12"   cy="12"   r="1.4" fill="currentColor" stroke="none" />
          <circle cx="8.5"  cy="15.5" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="15.5" cy="15.5" r="1.4" fill="currentColor" stroke="none" />
        </>,
      )}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Trade
// ---------------------------------------------------------------------------

/** Handshake — Trade button. */
export function IconHandshake({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M3 11l3-3h4l3 2 3-2h4l3 3" />
          <path d="M3 13l4 4a2 2 0 0 0 2.8 0l1.2-1.2 1 1a1.5 1.5 0 0 0 2.1-2.1l-3-3" />
          <path d="M21 13l-4 4a2 2 0 0 1-2.8 0L13 16" />
        </>,
      )}
    </svg>
  );
}

/** Two arrows swapping — replaces ⇄. */
export function IconSwap({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M4 8h14l-3-3M20 16H6l3 3" />
        </>,
      )}
    </svg>
  );
}

/** Arrow right. Direction-controlled by parent transform. */
export function IconArrowRight({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M4 12h15M13 6l6 6-6 6" />
        </>,
      )}
    </svg>
  );
}

/** Arrow left. */
export function IconArrowLeft({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M20 12H5M11 6l-6 6 6 6" />
        </>,
      )}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Generic UI
// ---------------------------------------------------------------------------

/** Close X — replaces ✕ / ×. */
export function IconClose({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M6 6l12 12M18 6L6 18" />
        </>,
      )}
    </svg>
  );
}

/** Check mark — replaces ✓. */
export function IconCheck({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M4 12.5l5 5L20 6" />
        </>,
      )}
    </svg>
  );
}

/** Caret right — replaces ▸. */
export function IconCaretRight({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M9 6l6 6-6 6" />
        </>,
      )}
    </svg>
  );
}

/** Caret left — replaces ◂. */
export function IconCaretLeft({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M15 6l-6 6 6 6" />
        </>,
      )}
    </svg>
  );
}

/** Caret down — replaces ▾. */
export function IconCaretDown({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M6 9l6 6 6-6" />
        </>,
      )}
    </svg>
  );
}

/** Caret up — replaces ▴. */
export function IconCaretUp({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M6 15l6-6 6 6" />
        </>,
      )}
    </svg>
  );
}

/** Warning triangle — replaces ⚠. */
export function IconWarn({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M12 3l10 17H2z" />
          <path d="M12 10v5M12 18v.6" />
        </>,
      )}
    </svg>
  );
}

/** Plus — Add. */
export function IconPlus({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M12 5v14M5 12h14" strokeWidth="2" />
        </>,
      )}
    </svg>
  );
}

/** Minus — Remove. */
export function IconMinus({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M5 12h14" strokeWidth="2" />
        </>,
      )}
    </svg>
  );
}

/** Bag — properties / inventory. */
export function IconBag({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M5 8h14l-1 12H6z" />
          <path d="M9 8a3 3 0 0 1 6 0" />
        </>,
      )}
    </svg>
  );
}

/** Chart bars — stats. */
export function IconStats({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M5 20V10M11 20V4M17 20v-7" strokeWidth="2" />
          <path d="M3 20h18" />
        </>,
      )}
    </svg>
  );
}

/** Speech bubble — chat. */
export function IconChat({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M4 5h16v11H9l-5 4z" />
        </>,
      )}
    </svg>
  );
}

/** Pin — current tile. */
export function IconPin({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M12 3a6 6 0 0 1 6 6c0 4-6 12-6 12S6 13 6 9a6 6 0 0 1 6-6z" />
          <circle cx="12" cy="9" r="2" />
        </>,
      )}
    </svg>
  );
}

/** Door — leave / log out. */
export function IconDoor({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M14 3H5v18h9" />
          <path d="M10 12h11M17 8l4 4-4 4" />
        </>,
      )}
    </svg>
  );
}

/** Star — featured/active. */
export function IconStar({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M12 3l2.7 5.6 6.3.9-4.6 4.4 1.1 6.1L12 17.1 6.5 20l1.1-6.1L3 9.5l6.3-.9z" />
        </>,
      )}
    </svg>
  );
}

/** Crown of dots — host indicator. */
export function IconHost({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M3 7l4 5 5-7 5 7 4-5v11H3z" />
          <circle cx="3" cy="7" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="21" cy="7" r="1.4" fill="currentColor" stroke="none" />
        </>,
      )}
    </svg>
  );
}

/** Compact toggle — one row vs two. */
export function IconCompact({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <path d="M3 6h18M3 12h18M3 18h18" strokeWidth="2" />
        </>,
      )}
    </svg>
  );
}

/** Spread (opposite of compact) — large rows. */
export function IconSpread({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <rect x="3" y="4"  width="18" height="6" rx="1.5" />
          <rect x="3" y="14" width="18" height="6" rx="1.5" />
        </>,
      )}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Phase 29 — token piece icons + draggable HUD chrome
// ---------------------------------------------------------------------------

import type { PieceId } from "./tokens";

interface TokenIconProps {
  piece?: PieceId | null;
  size?: number | string;
  title?: string;
  className?: string;
}

/** Inline SVG for a Monopoly piece. Stroked single-color glyph (24x24 viewBox)
 *  matching the rest of the Phase 24 icon set. Inherits `currentColor` so the
 *  piece visually picks up the player's accent color. */
export function TokenIcon({ piece, size = 16, title, className }: TokenIconProps) {
  if (!piece) return null;
  const common = baseSvg(size, { className });
  switch (piece) {
    case "top-hat":
      return (
        <svg {...common}>
          {withTitle(title ?? "Top Hat",
            <>
              <path d="M3 18 H21" />
              <path d="M5.5 18 V12 H18.5 V18" />
              <path d="M7 12 V5.5 Q7 4 8.5 4 H15.5 Q17 4 17 5.5 V12" />
              <path d="M5.5 14.6 H18.5" />
            </>,
          )}
        </svg>
      );
    case "race-car":
      return (
        <svg {...common}>
          {withTitle(title ?? "Race Car",
            <>
              <path d="M2.5 14.5 L4.2 11.5 L7.5 9.5 L12 9.5 L13.6 7.8 L17 7.8 L19.5 11 L21.5 14.5 Z" />
              <line x1="2.5" y1="14.5" x2="21.5" y2="14.5" />
              <circle cx="7"  cy="16.4" r="1.4" />
              <circle cx="17" cy="16.4" r="1.4" />
              <path d="M9.5 12 H14.5" />
            </>,
          )}
        </svg>
      );
    case "dog":
      return (
        <svg {...common}>
          {withTitle(title ?? "Dog",
            <>
              {/* Stylised Scottie silhouette */}
              <path d="M4 14 V11 L5.5 9.5 L8 9 L9 7 L10.5 5.5 L11 7 L13 7 L15.5 5 L15 7.5 L17.5 8 L19 9.5 V14 H17.5 V16 H15.5 V14 H8.5 V16 H6.5 V14 Z" />
              <circle cx="14.4" cy="9.5" r="0.5" fill="currentColor" stroke="none" />
            </>,
          )}
        </svg>
      );
    case "thimble":
      return (
        <svg {...common}>
          {withTitle(title ?? "Thimble",
            <>
              <path d="M7 5.5 Q7 3.5 12 3.5 Q17 3.5 17 5.5 L16.4 16 Q16.2 19 12 19 Q7.8 19 7.6 16 Z" />
              <path d="M9 7 V14" />
              <path d="M12 6.5 V13.5" />
              <path d="M15 7 V14" />
              <path d="M7.4 5.5 H16.6" />
            </>,
          )}
        </svg>
      );
    case "iron":
      return (
        <svg {...common}>
          {withTitle(title ?? "Iron",
            <>
              <path d="M3 16 L21 16 L18 9.5 L6 9.5 Z" />
              <path d="M9 9.5 V7.5 Q12 5.8 15 7.5 V9.5" />
              <line x1="6.5" y1="16" x2="17.5" y2="16" strokeOpacity="0" />
            </>,
          )}
        </svg>
      );
    case "wheelbarrow":
      return (
        <svg {...common}>
          {withTitle(title ?? "Wheelbarrow",
            <>
              <circle cx="7" cy="16.5" r="2" />
              <path d="M3 10.5 L9 10.5 L11 14 L17 14 L21 9 L21.5 11 L18 14.5" />
              <path d="M9 14 L17 14" />
              <path d="M16 14 L20 16.5" />
            </>,
          )}
        </svg>
      );
    case "boot":
      return (
        <svg {...common}>
          {withTitle(title ?? "Boot",
            <>
              <path d="M7 4 L7 13 L4 13 L4 18 L20 18 L20 14 L13.5 14 L13.5 11 L17 11 L17 8 L13 8 L11 6 L11 4 Z" />
              <path d="M7 13 L13.5 13" />
            </>,
          )}
        </svg>
      );
    case "battleship":
      return (
        <svg {...common}>
          {withTitle(title ?? "Battleship",
            <>
              <path d="M2 15.5 L4.2 18.5 L19.8 18.5 L22 15.5 Z" />
              <path d="M5 15.5 V11.5 L11 11.5 V7.5 L13 7.5 V11.5 L19 11.5 V15.5" />
              <line x1="14" y1="11.5" x2="14" y2="5" />
              <line x1="11.5" y1="9.5" x2="13" y2="9.5" />
              <circle cx="7.5"  cy="13.4" r="0.7" />
              <circle cx="16.5" cy="13.4" r="0.7" />
            </>,
          )}
        </svg>
      );
    // Phase 37 additions — same single-stroke 24×24 viewBox as the classic 8.
    case "cat":
      return (
        <svg {...common}>
          {withTitle(title ?? "Cat",
            <>
              {/* Sitting cat silhouette: triangular ears, round head, body */}
              <path d="M6 9 L7.5 5.5 L9.5 8 L14.5 8 L16.5 5.5 L18 9 Q19 11 18.5 13.5 Q18 16 16 17.5 L8 17.5 Q6 16 5.5 13.5 Q5 11 6 9 Z" />
              <circle cx="10" cy="11.5" r="0.6" fill="currentColor" stroke="none" />
              <circle cx="14" cy="11.5" r="0.6" fill="currentColor" stroke="none" />
              <path d="M11.5 13.5 L12 14.2 L12.5 13.5" />
              <path d="M18 17.5 Q21 17 21 14.5" />
            </>,
          )}
        </svg>
      );
    case "penguin":
      return (
        <svg {...common}>
          {withTitle(title ?? "Penguin",
            <>
              {/* Penguin: rounded body, white chest, beak, feet */}
              <path d="M8 5 Q12 3 16 5 Q18 9 17.5 14 Q17 18 12 19 Q7 18 6.5 14 Q6 9 8 5 Z" />
              <path d="M9.5 9 Q12 8 14.5 9 Q15 13 14 16.5 Q12 17.5 10 16.5 Q9 13 9.5 9 Z" />
              <path d="M11 7.5 L13 7.5 L12 9 Z" />
              <line x1="10" y1="19" x2="10" y2="21" />
              <line x1="14" y1="19" x2="14" y2="21" />
            </>,
          )}
        </svg>
      );
    case "t-rex":
      return (
        <svg {...common}>
          {withTitle(title ?? "T-Rex",
            <>
              {/* T-Rex: head/jaw, body, tail, two legs, tiny arm */}
              <path d="M3 16 L6 14 L8 11 L11 9 L13 6 L17 5 L19 6 L19.5 9 L17 11 L17 13 L19 13 L19 14.5 L17 14.5 L16 17 L13 17 L12 19 L11 19 L11.5 17 L8 17 L7 19 L6 19 L6.5 17 L4 17 Z" />
              <circle cx="17" cy="7.5" r="0.5" fill="currentColor" stroke="none" />
              <path d="M14 9 L14.5 9.5 L13.5 9.5 Z" fill="currentColor" stroke="none" />
              <path d="M11.5 13 L13 13.5 L12.5 14.5" />
            </>,
          )}
        </svg>
      );
    case "crown":
      return (
        <svg {...common}>
          {withTitle(title ?? "Crown",
            <>
              {/* Royal crown: 5-point silhouette with band + jewels */}
              <path d="M3 17 L4.5 7 L8.5 11 L12 5 L15.5 11 L19.5 7 L21 17 Z" />
              <path d="M3 17 L21 17 L21 19 L3 19 Z" />
              <circle cx="4.5"  cy="7"  r="0.9" fill="currentColor" stroke="none" />
              <circle cx="12"   cy="5"  r="1.0" fill="currentColor" stroke="none" />
              <circle cx="19.5" cy="7"  r="0.9" fill="currentColor" stroke="none" />
              <circle cx="8"    cy="18" r="0.5" fill="currentColor" stroke="none" />
              <circle cx="16"   cy="18" r="0.5" fill="currentColor" stroke="none" />
            </>,
          )}
        </svg>
      );
    default:
      return null;
  }
}

/** Drag handle grip — six-dot pattern. Used by Phase 29 draggable panels. */
export function IconGrip({ size = 12, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)} viewBox="0 0 12 16" stroke="none" fill="currentColor">
      {withTitle(title,
        <>
          <circle cx="3.5"  cy="3"  r="1.1" />
          <circle cx="8.5"  cy="3"  r="1.1" />
          <circle cx="3.5"  cy="8"  r="1.1" />
          <circle cx="8.5"  cy="8"  r="1.1" />
          <circle cx="3.5"  cy="13" r="1.1" />
          <circle cx="8.5"  cy="13" r="1.1" />
        </>,
      )}
    </svg>
  );
}

/** "Reset layout" button glyph — a layout grid with a circular reset arrow. */
export function IconLayoutReset({ size, title, ...rest }: IconProps) {
  return (
    <svg {...baseSvg(size, rest)}>
      {withTitle(title,
        <>
          <rect x="3"  y="3"  width="7" height="7" rx="1" />
          <rect x="14" y="3"  width="7" height="4" rx="1" />
          <rect x="3"  y="14" width="4" height="7" rx="1" />
          <path d="M21 13.5 a 4.5 4.5 0 1 1 -3.5 -2.4" />
          <path d="M21 11 V13.5 H18.5" />
        </>,
      )}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Repeat a small icon n times in a row — used in property rows for houses. */
export function IconHouseRow({ count, size = 12, gap = 1.5, hotel = false, title }: { count: number; size?: number; gap?: number; hotel?: boolean; title?: string }) {
  if (hotel) {
    return <IconHotel size={size + 2} title={title} />;
  }
  if (count <= 0) return null;
  const style: CSSProperties = { display: "inline-flex", gap, alignItems: "center" };
  return (
    <span style={style} aria-label={title} title={title}>
      {Array.from({ length: count }).map((_, i) => (
        <IconHouse key={i} size={size} />
      ))}
    </span>
  );
}
