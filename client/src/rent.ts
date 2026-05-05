// Rent calculation. Pure function — given the ownership map and dice sum,
// return how much the lander owes to the owner.
//
// MANUAL DUPLICATE: this file is copied byte-for-byte from
//   server/src/rent.ts
// Same convention as board.ts: keep them identical so the My Properties
// "income at current state" display can never drift from server-truth rent.
// We'll extract a shared package once it gets painful.
//
// Phase 7 rules:
//   - Property:
//       * If mortgaged: rent is 0.
//       * With houses 1..4 or hotel (5): use houseRents[count-1].
//       * With monopoly (and 0 houses): rentWithMonopoly. Mortgaged
//         properties don't count toward the monopoly check.
//       * Otherwise: baseRent.
//   - Railroad: [25, 50, 100, 200] indexed by (railroads_owned - 1).
//               Mortgaged railroads count as 0 (don't pay, don't count).
//   - Utility:  4*lastDiceSum if owner has 1 (non-mortgaged); 10*lastDiceSum
//               if both. Mortgaged utility pays 0.
//
// Buyable tiles only — caller must have already verified the tile is owned by
// `ownerId`. If the catalog shape is wrong (missing rent fields), we fall back
// to 0 rather than throwing — the server should never crash on a rent calc.

import { TILES, RAILROAD_TILES, UTILITY_TILES } from "./board";

const RR_RENTS = [25, 50, 100, 200] as const;

export interface BuildingState {
  houses: number; // 0..5 (5 = hotel)
  mortgaged: boolean;
}

export type BuildingMap = Record<number, BuildingState>;

function getBuilding(building: BuildingMap | undefined, idx: number): BuildingState {
  return building?.[idx] ?? { houses: 0, mortgaged: false };
}

export function computeRent(
  tileIdx: number,
  ownerId: string,
  ownership: Record<number, string>,
  lastDiceSum: number,
  building?: BuildingMap,
): number {
  const tile = TILES[tileIdx];
  if (!tile) return 0;

  const b = getBuilding(building, tileIdx);
  // Mortgaged tiles never charge rent.
  if (b.mortgaged) return 0;

  if (tile.kind === "property") {
    if (!tile.group) return 0;

    // Houses/hotel: use the per-house ladder regardless of monopoly status
    // (you can only build with monopoly, so the ladder implies it).
    if (b.houses >= 1 && b.houses <= 5 && tile.houseRents) {
      return tile.houseRents[b.houses - 1] ?? 0;
    }

    const groupTiles = TILES.filter((t) => t.kind === "property" && t.group === tile.group);
    // Monopoly check: every same-group tile owned by ownerId AND not mortgaged.
    const ownsAll = groupTiles.every((t) => {
      if (ownership[t.index] !== ownerId) return false;
      const gb = getBuilding(building, t.index);
      return !gb.mortgaged;
    });
    const base = tile.baseRent ?? 0;
    const mono = tile.rentWithMonopoly ?? base * 2;
    return ownsAll ? mono : base;
  }

  if (tile.kind === "railroad") {
    let count = 0;
    for (const idx of RAILROAD_TILES) {
      if (ownership[idx] !== ownerId) continue;
      const rb = getBuilding(building, idx);
      if (rb.mortgaged) continue;
      count += 1;
    }
    if (count <= 0) return 0;
    return RR_RENTS[Math.min(count, 4) - 1];
  }

  if (tile.kind === "utility") {
    let count = 0;
    for (const idx of UTILITY_TILES) {
      if (ownership[idx] !== ownerId) continue;
      const ub = getBuilding(building, idx);
      if (ub.mortgaged) continue;
      count += 1;
    }
    if (count <= 0) return 0;
    const mult = count === 1 ? 4 : 10;
    return mult * lastDiceSum;
  }

  return 0;
}
