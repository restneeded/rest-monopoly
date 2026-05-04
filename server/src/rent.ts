// Rent calculation. Pure function — given the ownership map and dice sum,
// return how much the lander owes to the owner.
//
// Phase 5 rules:
//   - Property: baseRent normally; rentWithMonopoly if owner holds the entire color group.
//                Houses (phase 7) are not yet considered.
//   - Railroad: [25, 50, 100, 200] indexed by (railroads_owned - 1).
//   - Utility:  4*lastDiceSum if owner has 1; 10*lastDiceSum if owner has both.
//
// Buyable tiles only — caller must have already verified the tile is owned by
// `ownerId`. If the catalog shape is wrong (missing rent fields), we fall back
// to 0 rather than throwing — the server should never crash on a rent calc.

import { TILES, RAILROAD_TILES, UTILITY_TILES } from "./board";

const RR_RENTS = [25, 50, 100, 200] as const;

export function computeRent(
  tileIdx: number,
  ownerId: string,
  ownership: Record<number, string>,
  lastDiceSum: number,
): number {
  const tile = TILES[tileIdx];
  if (!tile) return 0;

  if (tile.kind === "property") {
    if (!tile.group) return 0;
    const groupTiles = TILES.filter((t) => t.kind === "property" && t.group === tile.group);
    const ownsAll = groupTiles.every((t) => ownership[t.index] === ownerId);
    const base = tile.baseRent ?? 0;
    const mono = tile.rentWithMonopoly ?? base * 2;
    return ownsAll ? mono : base;
  }

  if (tile.kind === "railroad") {
    let count = 0;
    for (const idx of RAILROAD_TILES) {
      if (ownership[idx] === ownerId) count += 1;
    }
    if (count <= 0) return 0;
    return RR_RENTS[Math.min(count, 4) - 1];
  }

  if (tile.kind === "utility") {
    let count = 0;
    for (const idx of UTILITY_TILES) {
      if (ownership[idx] === ownerId) count += 1;
    }
    if (count <= 0) return 0;
    const mult = count === 1 ? 4 : 10;
    return mult * lastDiceSum;
  }

  return 0;
}
