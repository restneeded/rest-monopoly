// Phase 29: shared player-identity rendering.
//
// Wherever a player is named in the in-game HUD we want a consistent visual:
// color dot + token icon (top hat, race car, …) + name. Used by:
//   - PlayerStrip dock cards (HUD.tsx)
//   - WinCelebration scoreboard rows (WinCelebration.tsx)
//   - Trade UX partner pickers + accept/decline + outgoing indicator (HUD.tsx)
//   - Chat author labels (Phase15Panels.tsx)
//   - Achievement toasts (Phase15Panels.tsx)
//   - "Other settling" / "Other deciding" indicators (HUD.tsx + App.tsx)
//
// This component never owns layout — it renders a flow inline span and
// stays composable inside whatever heading or row hosts it.

import type { PieceId } from "./tokens";
import { pieceName } from "./tokens";
import { TokenIcon } from "./Icons";

interface PlayerIdentityProps {
  name: string;
  color: string;
  piece?: PieceId | null;
  size?: number;       // size of the token icon
  showName?: boolean;  // default true; pass false for icon-only chip
  className?: string;
}

export function PlayerIdentity({
  name, color, piece, size = 14, showName = true, className = "",
}: PlayerIdentityProps) {
  const label = piece ? `${name} · ${pieceName(piece)}` : name;
  return (
    <span className={`player-ident ${className}`} title={label}>
      <span className="player-ident-chip" style={{ color, borderColor: color }} aria-hidden>
        {piece ? (
          <TokenIcon piece={piece} size={size} />
        ) : (
          <span className="player-ident-dot" style={{ background: color }} />
        )}
      </span>
      {showName && <span className="player-ident-name">{name}</span>}
    </span>
  );
}

/** Tiny icon-only chip — useful for chat author labels and other tight
 *  contexts where we want the token, not the full name+icon combo. */
interface TokenChipProps {
  piece?: PieceId | null;
  color: string;
  size?: number;
  title?: string;
}

export function TokenChip({ piece, color, size = 12, title }: TokenChipProps) {
  const label = title ?? pieceName(piece) ?? "";
  if (!piece) {
    return <span className="dot token-chip-fallback" style={{ background: color }} title={label} aria-hidden />;
  }
  return (
    <span className="token-chip" style={{ color, borderColor: color }} title={label} aria-hidden>
      <TokenIcon piece={piece} size={size} />
    </span>
  );
}
