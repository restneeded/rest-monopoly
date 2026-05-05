// Phase 29: canonical Monopoly piece roster.
//
// The lobby auto-assigns a piece per seat index (server-side, see
// server/src/index.ts). Phase 32 will replace auto-assign with a real picker
// that includes 3D previews and duplicate-prevention.

export type PieceId =
  | "top-hat"
  | "race-car"
  | "dog"
  | "thimble"
  | "iron"
  | "wheelbarrow"
  | "boot"
  | "battleship";

/** Canonical seat order — auto-assignment walks this list and picks the first
 *  piece not already taken in the room. */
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
}

export const PIECES: Record<PieceId, PieceMeta> = {
  "top-hat":     { id: "top-hat",     name: "Top Hat"     },
  "race-car":    { id: "race-car",    name: "Race Car"    },
  "dog":         { id: "dog",         name: "Dog"         },
  "thimble":     { id: "thimble",     name: "Thimble"     },
  "iron":        { id: "iron",        name: "Iron"        },
  "wheelbarrow": { id: "wheelbarrow", name: "Wheelbarrow" },
  "boot":        { id: "boot",        name: "Boot"        },
  "battleship":  { id: "battleship",  name: "Battleship"  },
};

export function pieceName(id: PieceId | undefined | null): string {
  if (!id) return "";
  return PIECES[id]?.name ?? "";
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
