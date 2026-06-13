// Phase 26: client-only debug helper to preview the win celebration without
// playing a full game. Activated when the URL contains ?winsim=1.
//
// When active, it returns a synthetic Room (with playerStats + achievements)
// from getSimRoom(), which App.tsx splices in for view/render purposes only.
// No socket traffic is sent — purely local view state.

import type { GamePlayer, GamePhaseState, GameState, Room } from "./types";
import type { PlayerStats } from "./Phase15Panels";

export function isWinSimEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const url = new URL(window.location.href);
    return url.searchParams.get("winsim") === "1";
  } catch {
    return false;
  }
}

const COLORS = ["#e74c3c", "#3498db", "#2ecc71", "#f1c40f"];

function mockPlayer(i: number, bankrupt = false): GamePlayer {
  return {
    socketId: `sim-${i}`,
    name: ["Aurelia", "Briar", "Calix", "Daphne"][i] ?? `P${i + 1}`,
    color: COLORS[i % COLORS.length],
    position: i * 7,
    money: bankrupt ? 0 : [4280, 1860, 920, 0][i] ?? 500,
    inJail: false,
    jailTurns: 0,
    doublesInARow: 0,
    disconnected: false,
    jailFreeCards: { chance: 0, cc: 0 },
    bankrupt,
  };
}

function mockStats(i: number): PlayerStats {
  const base = [
    { rolls: 47, doublesRolled: 6, moneyEarned: 9420, moneySpent: 5140, propertiesOwned: 14, buildingsBuilt: 11, timesInJail: 1 },
    { rolls: 45, doublesRolled: 4, moneyEarned: 6810, moneySpent: 4950, propertiesOwned: 8,  buildingsBuilt: 5,  timesInJail: 2 },
    { rolls: 44, doublesRolled: 3, moneyEarned: 4200, moneySpent: 3280, propertiesOwned: 5,  buildingsBuilt: 2,  timesInJail: 1 },
    { rolls: 38, doublesRolled: 2, moneyEarned: 1980, moneySpent: 1980, propertiesOwned: 0,  buildingsBuilt: 0,  timesInJail: 3 },
  ];
  return base[i] ?? base[0];
}

function mockOwnership(): Record<number, string> {
  // Distribute some tile indices across the first 3 players.
  return {
    1: "sim-0", 3: "sim-0", 6: "sim-0", 8: "sim-0", 9: "sim-0",
    11: "sim-0", 13: "sim-0", 14: "sim-0", 16: "sim-0", 19: "sim-0",
    21: "sim-1", 23: "sim-1", 24: "sim-1", 26: "sim-1", 27: "sim-1",
    29: "sim-1", 31: "sim-1", 32: "sim-1",
    34: "sim-2", 37: "sim-2", 39: "sim-2",
  };
}

function mockBuilding(): Record<number, { houses: number; mortgaged: boolean }> {
  return {
    1:  { houses: 4, mortgaged: false },
    3:  { houses: 4, mortgaged: false },
    6:  { houses: 3, mortgaged: false },
    8:  { houses: 3, mortgaged: false },
    9:  { houses: 5, mortgaged: false }, // hotel
    21: { houses: 2, mortgaged: false },
    23: { houses: 2, mortgaged: false },
    24: { houses: 2, mortgaged: false },
  };
}

export function getSimRoom(): Room {
  const players: GamePlayer[] = [
    mockPlayer(0),
    mockPlayer(1),
    mockPlayer(2),
    mockPlayer(3, true),
  ];
  const phase: GamePhaseState = "finished";
  const gs: GameState = {
    players,
    currentTurnIdx: 0,
    turnPhase: "awaiting-end-turn",
    lastRoll: [3, 5],
    lastMove: null,
    propertyOwnership: mockOwnership(),
    building: mockBuilding(),
    pendingPurchase: null,
    chanceDeckOrder: [],
    chanceDiscardOrder: [],
    ccDeckOrder: [],
    ccDiscardOrder: [],
    lastCardDrawn: null,
    cardResolutionInProgress: false,
    cardRentOverride: null,
    pendingTrade: null,
    pendingPayment: null,
    activeDuel: null,
    phase,
    winnerId: "sim-0",
    startedAt: Date.now() - 12 * 60 * 1000,
  };

  const playerStats: Record<string, PlayerStats> = {
    "sim-0": mockStats(0),
    "sim-1": mockStats(1),
    "sim-2": mockStats(2),
    "sim-3": mockStats(3),
  };
  const achievementsByPlayer: Record<string, string[]> = {
    "sim-0": ["first-property", "first-monopoly", "first-house", "first-hotel", "tycoon", "pass-go-5"],
    "sim-1": ["first-property", "first-monopoly", "first-house"],
    "sim-2": ["first-property", "first-jail"],
    "sim-3": ["first-jail"],
  };

  return {
    code: "SIMWIN",
    players: players.map((p) => ({
      socketId: p.socketId,
      name: p.name,
      color: p.color,
      isHost: p.socketId === "sim-0",
    })),
    phase: "in-game",
    createdAt: Date.now() - 13 * 60 * 1000,
    gameState: gs,
    // Server-side extras (not in client Room interface, attached via cast).
    ...({
      playerStats,
      chatMessages: [],
      achievementsByPlayer,
    } as Record<string, unknown>),
  } as Room;
}
