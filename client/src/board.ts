// Property catalog + board geometry constants.
//
// MANUAL DUPLICATE: this file is the source of truth and is copied to
//   server/src/board.ts   (used for game-rule validation in phases 5+)
//   client/src/board.ts   (used for rendering in phase 3+)
// They must stay byte-identical. We'll extract a shared package once it gets painful.

export type ColorGroup =
  | "brown"
  | "light-blue"
  | "pink"
  | "orange"
  | "red"
  | "yellow"
  | "green"
  | "blue";

export type TileKind =
  | "go"
  | "jail"
  | "free-parking"
  | "go-to-jail"
  | "property"
  | "railroad"
  | "utility"
  | "tax"
  | "chance"
  | "community-chest";

export interface Tile {
  index: number;
  name: string;
  kind: TileKind;
  group?: ColorGroup;
  price?: number;
}

export const COLOR_GROUP_HEX: Record<ColorGroup, string> = {
  "brown": "#8b4513",
  "light-blue": "#aae0fa",
  "pink": "#d93a96",
  "orange": "#f7941d",
  "red": "#ed1b24",
  "yellow": "#fef200",
  "green": "#1fb25a",
  "blue": "#0072bb",
};

export const RAILROAD_HEX = "#111111";
export const UTILITY_HEX = "#cccccc";
export const TAX_HEX = "#cccccc";
export const SPECIAL_HEX = "#cccccc";

export const TILES: Tile[] = [
  { index: 0, name: "GO", kind: "go" },
  { index: 1, name: "Mediterranean Ave", kind: "property", group: "brown", price: 60 },
  { index: 2, name: "Community Chest", kind: "community-chest" },
  { index: 3, name: "Baltic Ave", kind: "property", group: "brown", price: 60 },
  { index: 4, name: "Income Tax", kind: "tax" },
  { index: 5, name: "Reading Railroad", kind: "railroad", price: 200 },
  { index: 6, name: "Oriental Ave", kind: "property", group: "light-blue", price: 100 },
  { index: 7, name: "Chance", kind: "chance" },
  { index: 8, name: "Vermont Ave", kind: "property", group: "light-blue", price: 100 },
  { index: 9, name: "Connecticut Ave", kind: "property", group: "light-blue", price: 120 },
  { index: 10, name: "Just Visiting / Jail", kind: "jail" },
  { index: 11, name: "St. Charles Place", kind: "property", group: "pink", price: 140 },
  { index: 12, name: "Electric Company", kind: "utility", price: 150 },
  { index: 13, name: "States Ave", kind: "property", group: "pink", price: 140 },
  { index: 14, name: "Virginia Ave", kind: "property", group: "pink", price: 160 },
  { index: 15, name: "Pennsylvania RR", kind: "railroad", price: 200 },
  { index: 16, name: "St. James Place", kind: "property", group: "orange", price: 180 },
  { index: 17, name: "Community Chest", kind: "community-chest" },
  { index: 18, name: "Tennessee Ave", kind: "property", group: "orange", price: 180 },
  { index: 19, name: "New York Ave", kind: "property", group: "orange", price: 200 },
  { index: 20, name: "Free Parking", kind: "free-parking" },
  { index: 21, name: "Kentucky Ave", kind: "property", group: "red", price: 220 },
  { index: 22, name: "Chance", kind: "chance" },
  { index: 23, name: "Indiana Ave", kind: "property", group: "red", price: 220 },
  { index: 24, name: "Illinois Ave", kind: "property", group: "red", price: 240 },
  { index: 25, name: "B&O Railroad", kind: "railroad", price: 200 },
  { index: 26, name: "Atlantic Ave", kind: "property", group: "yellow", price: 260 },
  { index: 27, name: "Ventnor Ave", kind: "property", group: "yellow", price: 260 },
  { index: 28, name: "Water Works", kind: "utility", price: 150 },
  { index: 29, name: "Marvin Gardens", kind: "property", group: "yellow", price: 280 },
  { index: 30, name: "Go To Jail", kind: "go-to-jail" },
  { index: 31, name: "Pacific Ave", kind: "property", group: "green", price: 300 },
  { index: 32, name: "North Carolina Ave", kind: "property", group: "green", price: 300 },
  { index: 33, name: "Community Chest", kind: "community-chest" },
  { index: 34, name: "Pennsylvania Ave", kind: "property", group: "green", price: 320 },
  { index: 35, name: "Short Line", kind: "railroad", price: 200 },
  { index: 36, name: "Chance", kind: "chance" },
  { index: 37, name: "Park Place", kind: "property", group: "blue", price: 350 },
  { index: 38, name: "Luxury Tax", kind: "tax" },
  { index: 39, name: "Boardwalk", kind: "property", group: "blue", price: 400 },
];

// ---- Geometry constants ----
//
// World units. Board is centered at origin in the XZ plane; +Y is up.
// Convention: GO is at the bottom-right corner (+X, +Z). Tiles increase
// counter-clockwise — i.e., 1-9 along the bottom row going from +X to -X.

export const BOARD_SIZE = 11;
export const CORNER_SIZE = 1.5;
export const SIDE_DEPTH = 1.5;
export const SIDE_TILE_WIDTH = (BOARD_SIZE - CORNER_SIZE * 2) / 9; // ~0.889
export const TILE_THICKNESS = 0.05;
export const BOARD_THICKNESS = 0.2;
export const NUM_TILES = 40;

export type SideKind = "bottom" | "left" | "top" | "right" | "corner";

export interface TileTransform {
  /** Tile center, world X. */
  x: number;
  /** Tile center, world Z. */
  z: number;
  /** Which side of the board this tile is on. */
  side: SideKind;
  /** Tile X-axis size in world units. */
  width: number;
  /** Tile Z-axis size in world units. */
  depth: number;
}

/** Convert tile index 0-39 to world transform. */
export function tileTransform(i: number): TileTransform {
  const half = BOARD_SIZE / 2;
  const cornerHalf = CORNER_SIZE / 2;
  const sideW = SIDE_TILE_WIDTH;
  const sideD = SIDE_DEPTH;

  if (i === 0)
    return { x: half - cornerHalf, z: half - cornerHalf, side: "corner", width: CORNER_SIZE, depth: CORNER_SIZE };
  if (i === 10)
    return { x: -(half - cornerHalf), z: half - cornerHalf, side: "corner", width: CORNER_SIZE, depth: CORNER_SIZE };
  if (i === 20)
    return { x: -(half - cornerHalf), z: -(half - cornerHalf), side: "corner", width: CORNER_SIZE, depth: CORNER_SIZE };
  if (i === 30)
    return { x: half - cornerHalf, z: -(half - cornerHalf), side: "corner", width: CORNER_SIZE, depth: CORNER_SIZE };

  if (i >= 1 && i <= 9) {
    const k = i - 1;
    const x = (half - CORNER_SIZE) - sideW * (k + 0.5);
    return { x, z: half - sideD / 2, side: "bottom", width: sideW, depth: sideD };
  }
  if (i >= 11 && i <= 19) {
    const k = i - 11;
    const z = (half - CORNER_SIZE) - sideW * (k + 0.5);
    return { x: -half + sideD / 2, z, side: "left", width: sideD, depth: sideW };
  }
  if (i >= 21 && i <= 29) {
    const k = i - 21;
    const x = -(half - CORNER_SIZE) + sideW * (k + 0.5);
    return { x, z: -half + sideD / 2, side: "top", width: sideW, depth: sideD };
  }
  if (i >= 31 && i <= 39) {
    const k = i - 31;
    const z = -(half - CORNER_SIZE) + sideW * (k + 0.5);
    return { x: half - sideD / 2, z, side: "right", width: sideD, depth: sideW };
  }
  throw new Error(`tileTransform: bad index ${i}`);
}

/** Color-band hex for a tile, or null if no band should be drawn. */
export function tileBandColor(t: Tile): string | null {
  if (t.kind === "property" && t.group) return COLOR_GROUP_HEX[t.group];
  if (t.kind === "railroad") return RAILROAD_HEX;
  return null; // utilities/tax/special: no band; the tile gets a label instead.
}

/** Inclusive forward path from `oldPos` to `newPos` around the 40-tile ring. */
export function forwardPath(oldPos: number, newPos: number): number[] {
  const out: number[] = [];
  let cur = oldPos;
  while (cur !== newPos) {
    cur = (cur + 1) % NUM_TILES;
    out.push(cur);
  }
  return out;
}
