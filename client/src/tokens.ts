// Phase 32: lobby token picker — canonical Monopoly piece roster.
//
// One source of truth for piece IDs, display names, signature colors, and
// the GLB model file name used by Tokens.tsx. The Phase 32 picker uses
// PIECE_COLOR / pieceModelName so the lobby chip, the in-game disc colour,
// and the loaded 3D model all stay in lockstep. Prior to Phase 32 these
// could desync — piece was auto-assigned per seat order while Tokens.tsx
// looked up the model from the colour, so a green player could be tagged
// as "Top Hat" in the HUD but render as the dog model on the board.

export type PieceId =
  | "top-hat"
  | "race-car"
  | "dog"
  | "thimble"
  | "iron"
  | "wheelbarrow"
  | "boot"
  | "battleship";

/** Canonical display order — also the seat-fallback order. */
export const PIECE_ORDER: readonly PieceId[] = [
  "top-hat",
  "race-car",
  "dog",
  "thimble",
  "iron",
  "wheelbarrow",
  "boot",
  "battleship",
] as const;

export interface PieceMeta {
  id: PieceId;
  name: string;
  /** Signature accent colour. Matches one of the eight values in TOKEN_COLORS. */
  color: string;
}

export const PIECES: Record<PieceId, PieceMeta> = {
  "top-hat":     { id: "top-hat",     name: "Top Hat",     color: "#e74c3c" },
  "race-car":    { id: "race-car",    name: "Race Car",    color: "#3498db" },
  "dog":         { id: "dog",         name: "Dog",         color: "#2ecc71" },
  "thimble":     { id: "thimble",     name: "Thimble",     color: "#f1c40f" },
  "iron":        { id: "iron",        name: "Iron",        color: "#e67e22" },
  "wheelbarrow": { id: "wheelbarrow", name: "Wheelbarrow", color: "#9b59b6" },
  "boot":        { id: "boot",        name: "Boot",        color: "#1abc9c" },
  "battleship":  { id: "battleship",  name: "Battleship",  color: "#fd79a8" },
};

/** Convenience map: piece -> signature colour. Mirrors PIECES[*].color. */
export const PIECE_COLOR: Record<PieceId, string> = {
  "top-hat":     "#e74c3c",
  "race-car":    "#3498db",
  "dog":         "#2ecc71",
  "thimble":     "#f1c40f",
  "iron":        "#e67e22",
  "wheelbarrow": "#9b59b6",
  "boot":        "#1abc9c",
  "battleship":  "#fd79a8",
};

/** Reverse map: colour -> piece. Used by the server when a legacy code path
 *  receives a colour and needs the matching piece (lobby:create / :join /
 *  :change-color all funnel through this so piece + colour stay locked). */
export const COLOR_TO_PIECE: Record<string, PieceId> = (() => {
  const out: Record<string, PieceId> = {};
  for (const id of PIECE_ORDER) out[PIECE_COLOR[id]] = id;
  return out;
})();

export function pieceName(id: PieceId | undefined | null): string {
  if (!id) return "";
  return PIECES[id]?.name ?? "";
}

export function pieceColor(id: PieceId | undefined | null): string {
  if (!id) return "#888";
  return PIECE_COLOR[id] ?? "#888";
}

/** Tokens.tsx loads GLBs by underscored name (e.g. /models/top_hat.glb).
 *  Convert kebab-case piece IDs to that file-name convention. */
export function pieceModelName(id: PieceId): string {
  return id.replace(/-/g, "_");
}

/** Pick the next-available piece given a list of pieces already assigned in
 *  the room. Defensive fallback to top-hat if all 8 are taken (shouldn't
 *  happen — only 8 player slots). */
export function autoPickPiece(used: ReadonlyArray<PieceId | undefined | null>): PieceId {
  const taken = new Set<PieceId>();
  for (const u of used) if (u) taken.add(u);
  for (const p of PIECE_ORDER) if (!taken.has(p)) return p;
  return "top-hat";
}

export function isPieceId(v: unknown): v is PieceId {
  return typeof v === "string" && (PIECE_ORDER as readonly string[]).includes(v);
}
