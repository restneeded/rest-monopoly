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
