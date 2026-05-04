// Phase 7: house/hotel/mortgage rules.
//
// Pure validation + state-mutation helpers. The socket handlers in index.ts
// thin-wrap these so the same logic can be unit-tested without booting a
// Socket.IO server.

import { TILES, colorGroupTiles, isBuyable } from "./board";

export interface BuildingState {
  houses: number; // 0..5 (5 = hotel)
  mortgaged: boolean;
}

export type BuildingMap = Record<number, BuildingState>;

interface CtxPlayer {
  socketId: string;
  money: number;
}

interface Ctx {
  ownership: Record<number, string>;
  building: BuildingMap;
  player: CtxPlayer;
}

function getBuilding(building: BuildingMap, idx: number): BuildingState {
  return building[idx] ?? { houses: 0, mortgaged: false };
}

export type BuildResult =
  | { ok: true; cost: number; newCount: number }
  | { ok: false; error: string };

/** Validate + apply a build on tileIdx. Mutates ctx.player.money + ctx.building. */
export function tryBuildHouse(ctx: Ctx, tileIdx: number): BuildResult {
  const tile = TILES[tileIdx];
  if (!tile || tile.kind !== "property" || !tile.group) {
    return { ok: false, error: "Not a buildable property" };
  }
  if (ctx.ownership[tileIdx] !== ctx.player.socketId) {
    return { ok: false, error: "You don't own this" };
  }

  const groupTiles = colorGroupTiles(tile.group);
  for (const idx of groupTiles) {
    if (ctx.ownership[idx] !== ctx.player.socketId) {
      return { ok: false, error: "Need full color group" };
    }
    const b = ctx.building[idx];
    if (b?.mortgaged) {
      return { ok: false, error: "Cannot build with mortgaged property in group" };
    }
  }

  const myCount = getBuilding(ctx.building, tileIdx).houses;
  if (myCount >= 5) return { ok: false, error: "Already a hotel" };

  let minOther = Infinity;
  for (const idx of groupTiles) {
    if (idx === tileIdx) continue;
    const c = getBuilding(ctx.building, idx).houses;
    if (c < minOther) minOther = c;
  }
  if (myCount > minOther) {
    return { ok: false, error: "Even-build rule" };
  }

  const cost = tile.houseCost ?? 0;
  if (ctx.player.money < cost) return { ok: false, error: "Not enough money" };

  ctx.player.money -= cost;
  ctx.building[tileIdx] = { houses: myCount + 1, mortgaged: false };
  return { ok: true, cost, newCount: myCount + 1 };
}

export type SellResult =
  | { ok: true; refund: number; newCount: number }
  | { ok: false; error: string };

/** Validate + apply a sell on tileIdx. Mutates state. */
export function trySellHouse(ctx: Ctx, tileIdx: number): SellResult {
  const tile = TILES[tileIdx];
  if (!tile || tile.kind !== "property" || !tile.group) {
    return { ok: false, error: "Not a property" };
  }
  if (ctx.ownership[tileIdx] !== ctx.player.socketId) {
    return { ok: false, error: "You don't own this" };
  }

  const myCount = getBuilding(ctx.building, tileIdx).houses;
  if (myCount < 1) return { ok: false, error: "No houses to sell" };

  const groupTiles = colorGroupTiles(tile.group);
  let maxOther = 0;
  for (const idx of groupTiles) {
    if (idx === tileIdx) continue;
    const c = getBuilding(ctx.building, idx).houses;
    if (c > maxOther) maxOther = c;
  }
  if (myCount < maxOther) {
    return { ok: false, error: "Even-sell rule" };
  }

  const refund = Math.floor((tile.houseCost ?? 0) / 2);
  ctx.player.money += refund;
  const newCount = myCount - 1;
  const wasMortgaged = ctx.building[tileIdx]?.mortgaged ?? false;
  ctx.building[tileIdx] = { houses: newCount, mortgaged: wasMortgaged };
  return { ok: true, refund, newCount };
}

export type MortgageResult =
  | { ok: true; value: number }
  | { ok: false; error: string };

export function tryMortgage(ctx: Ctx, tileIdx: number): MortgageResult {
  const tile = TILES[tileIdx];
  if (!tile || !isBuyable(tile)) return { ok: false, error: "Not mortgageable" };
  if (ctx.ownership[tileIdx] !== ctx.player.socketId) {
    return { ok: false, error: "You don't own this" };
  }
  const cur = ctx.building[tileIdx];
  if (cur?.mortgaged) return { ok: false, error: "Already mortgaged" };

  if (tile.kind === "property" && tile.group) {
    const groupTiles = colorGroupTiles(tile.group);
    for (const idx of groupTiles) {
      const b = ctx.building[idx];
      if (b && b.houses > 0) {
        return { ok: false, error: "Sell houses in this group first" };
      }
    }
  }

  const value = Math.floor((tile.price ?? 0) / 2);
  ctx.player.money += value;
  ctx.building[tileIdx] = { houses: cur?.houses ?? 0, mortgaged: true };
  return { ok: true, value };
}

export type UnmortgageResult =
  | { ok: true; cost: number }
  | { ok: false; error: string };

export function tryUnmortgage(ctx: Ctx, tileIdx: number): UnmortgageResult {
  const tile = TILES[tileIdx];
  if (!tile || !isBuyable(tile)) return { ok: false, error: "Not mortgageable" };
  if (ctx.ownership[tileIdx] !== ctx.player.socketId) {
    return { ok: false, error: "You don't own this" };
  }
  const cur = ctx.building[tileIdx];
  if (!cur?.mortgaged) return { ok: false, error: "Not mortgaged" };

  const price = tile.price ?? 0;
  // ceil(price/2 * 1.1) — compute via integer math to dodge FP rounding noise.
  const cost = Math.ceil((price * 11) / 20);
  if (ctx.player.money < cost) return { ok: false, error: `Need $${cost} to unmortgage` };

  ctx.player.money -= cost;
  ctx.building[tileIdx] = { houses: cur.houses, mortgaged: false };
  return { ok: true, cost };
}
