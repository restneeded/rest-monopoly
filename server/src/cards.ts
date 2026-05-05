// Phase 6: Chance + Community Chest decks.
//
// Pure data + helpers. No socket/io references — index.ts owns the flow.
// Effect kinds are a discriminated union; the resolver in index.ts switches
// on `effect.kind`.
//
// Card index: 0..15 within each deck. Stable. Don't reorder.
//
// Deck order is held in GameState.chanceDeckOrder / ccDeckOrder as an array
// of card indices (0..15). When drawn, the head index is popped and (unless
// it's a kept Get-Out-of-Jail-Free card) pushed to the discard order. When
// the deck order is empty, the discard becomes the new deck (no shuffle —
// matches classic rules; the deck was shuffled once at game start).

export type CardEffect =
  | { kind: "pay-bank"; amount: number }
  | { kind: "receive-bank"; amount: number }
  | { kind: "pay-each"; amount: number }
  | { kind: "receive-each"; amount: number }
  | { kind: "move-to-tile"; tileIdx: number; allowPassGo: boolean }
  | { kind: "move-relative"; delta: number }
  | {
      kind: "move-to-nearest";
      kinds: ("railroad" | "utility")[];
      rentMultiplier?: number;
    }
  | { kind: "go-to-jail" }
  | { kind: "get-out-of-jail-free" }
  | { kind: "repairs"; perHouse: number; perHotel: number };

export interface CardDef {
  id: number;
  text: string;
  effect: CardEffect;
}

// ---- Chance deck (24) ----
export const CHANCE_DECK: CardDef[] = [
  { id: 0,  text: "Advance to GO. Collect $200.",
    effect: { kind: "move-to-tile", tileIdx: 0, allowPassGo: true } },
  { id: 1,  text: "Advance to Illinois Avenue.",
    effect: { kind: "move-to-tile", tileIdx: 24, allowPassGo: true } },
  { id: 2,  text: "Advance to St. Charles Place.",
    effect: { kind: "move-to-tile", tileIdx: 11, allowPassGo: true } },
  { id: 3,  text: "Advance to nearest Utility. If unowned, may buy. If owned, throw dice and pay 10x the amount thrown.",
    effect: { kind: "move-to-nearest", kinds: ["utility"], rentMultiplier: 10 } },
  { id: 4,  text: "Advance to nearest Railroad. If unowned, may buy. If owned, pay double rent.",
    effect: { kind: "move-to-nearest", kinds: ["railroad"], rentMultiplier: 2 } },
  { id: 5,  text: "Advance to nearest Railroad. If unowned, may buy. If owned, pay double rent.",
    effect: { kind: "move-to-nearest", kinds: ["railroad"], rentMultiplier: 2 } },
  { id: 6,  text: "Advance to Reading Railroad. If you pass GO, collect $200.",
    effect: { kind: "move-to-tile", tileIdx: 5, allowPassGo: true } },
  { id: 7,  text: "Advance to Boardwalk.",
    effect: { kind: "move-to-tile", tileIdx: 39, allowPassGo: false } },
  { id: 8,  text: "Get Out of Jail Free. This card may be kept until needed.",
    effect: { kind: "get-out-of-jail-free" } },
  { id: 9,  text: "Bank pays you a dividend of $50.",
    effect: { kind: "receive-bank", amount: 50 } },
  { id: 10, text: "Go back 3 spaces.",
    effect: { kind: "move-relative", delta: -3 } },
  { id: 11, text: "Go to Jail. Do not pass GO. Do not collect $200.",
    effect: { kind: "go-to-jail" } },
  { id: 12, text: "Make general repairs on all your properties: $25 per house, $100 per hotel.",
    effect: { kind: "repairs", perHouse: 25, perHotel: 100 } },
  { id: 13, text: "Speeding fine $15.",
    effect: { kind: "pay-bank", amount: 15 } },
  { id: 14, text: "Take a trip to Reading Railroad. If you pass GO, collect $200.",
    effect: { kind: "move-to-tile", tileIdx: 5, allowPassGo: true } },
  { id: 15, text: "You have been elected Chairman of the Board. Pay each player $50.",
    effect: { kind: "pay-each", amount: 50 } },
  // Phase 39: deck expansion (ids 16-23) — broader effect coverage and tempo cards.
  { id: 16, text: "Driving without a license. Pay $50.",
    effect: { kind: "pay-bank", amount: 50 } },
  { id: 17, text: "Stock dividend matures. Collect $150.",
    effect: { kind: "receive-bank", amount: 150 } },
  { id: 18, text: "Advance to St. James Place. If you pass GO, collect $200.",
    effect: { kind: "move-to-tile", tileIdx: 16, allowPassGo: true } },
  { id: 19, text: "Caught in traffic. Go back 2 spaces.",
    effect: { kind: "move-relative", delta: -2 } },
  { id: 20, text: "Lunch is on you at the country club. Pay each player $25.",
    effect: { kind: "pay-each", amount: 25 } },
  { id: 21, text: "You win the office football pool. Collect $20 from every player.",
    effect: { kind: "receive-each", amount: 20 } },
  { id: 22, text: "Library fine. Pay $15.",
    effect: { kind: "pay-bank", amount: 15 } },
  { id: 23, text: "Cashback rebate. Collect $25.",
    effect: { kind: "receive-bank", amount: 25 } },
];

// ---- Community Chest deck (24) ----
export const CC_DECK: CardDef[] = [
  { id: 0,  text: "Advance to GO. Collect $200.",
    effect: { kind: "move-to-tile", tileIdx: 0, allowPassGo: true } },
  { id: 1,  text: "Bank error in your favor. Collect $200.",
    effect: { kind: "receive-bank", amount: 200 } },
  { id: 2,  text: "Doctor's fees. Pay $50.",
    effect: { kind: "pay-bank", amount: 50 } },
  { id: 3,  text: "From sale of stock you get $50.",
    effect: { kind: "receive-bank", amount: 50 } },
  { id: 4,  text: "Get Out of Jail Free. This card may be kept until needed.",
    effect: { kind: "get-out-of-jail-free" } },
  { id: 5,  text: "Go to Jail. Do not pass GO. Do not collect $200.",
    effect: { kind: "go-to-jail" } },
  { id: 6,  text: "Grand Opera Night. Collect $50 from every player.",
    effect: { kind: "receive-each", amount: 50 } },
  { id: 7,  text: "Holiday Fund matures. Receive $100.",
    effect: { kind: "receive-bank", amount: 100 } },
  { id: 8,  text: "Income tax refund. Collect $20.",
    effect: { kind: "receive-bank", amount: 20 } },
  { id: 9,  text: "It is your birthday. Collect $10 from each player.",
    effect: { kind: "receive-each", amount: 10 } },
  { id: 10, text: "Life insurance matures. Collect $100.",
    effect: { kind: "receive-bank", amount: 100 } },
  { id: 11, text: "Pay hospital fees of $100.",
    effect: { kind: "pay-bank", amount: 100 } },
  { id: 12, text: "Pay school fees of $50.",
    effect: { kind: "pay-bank", amount: 50 } },
  { id: 13, text: "Receive $25 consultancy fee.",
    effect: { kind: "receive-bank", amount: 25 } },
  { id: 14, text: "You are assessed for street repairs: $40 per house, $115 per hotel.",
    effect: { kind: "repairs", perHouse: 40, perHotel: 115 } },
  { id: 15, text: "You have won second prize in a beauty contest. Collect $10.",
    effect: { kind: "receive-bank", amount: 10 } },
  // Phase 39: deck expansion (ids 16-23) — adds pay-each, movement, and tempo cards.
  { id: 16, text: "Inheritance dispute settled. Pay each player $25.",
    effect: { kind: "pay-each", amount: 25 } },
  { id: 17, text: "Take a trip to the train station. Advance to the nearest Railroad. If unowned, you may buy. If owned, pay double rent.",
    effect: { kind: "move-to-nearest", kinds: ["railroad"], rentMultiplier: 2 } },
  { id: 18, text: "Annuity matures. Collect $75.",
    effect: { kind: "receive-bank", amount: 75 } },
  { id: 19, text: "Plumber's bill. Pay $40.",
    effect: { kind: "pay-bank", amount: 40 } },
  { id: 20, text: "Visit family. Advance to Vermont Avenue. If you pass GO, collect $200.",
    effect: { kind: "move-to-tile", tileIdx: 8, allowPassGo: true } },
  { id: 21, text: "Return parcel to the post office. Go back 2 spaces.",
    effect: { kind: "move-relative", delta: -2 } },
  { id: 22, text: "You win first prize at the pet show. Collect $15 from every player.",
    effect: { kind: "receive-each", amount: 15 } },
  { id: 23, text: "Year-end tax refund. Collect $30.",
    effect: { kind: "receive-bank", amount: 30 } },
];

export type DeckId = "chance" | "cc";

export function getDeck(id: DeckId): CardDef[] {
  return id === "chance" ? CHANCE_DECK : CC_DECK;
}

/** Fisher-Yates in place. Uses Math.random by default. */
export function shuffleIndices(n: number, rng: () => number = Math.random): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(i);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

const RAILROAD_TILE_INDICES = [5, 15, 25, 35] as const;
const UTILITY_TILE_INDICES = [12, 28] as const;

/**
 * Find the nearest tile of the given kinds going FORWARD around the ring
 * from `fromTile`. Strict next: if you're on a tile of the same kind, the
 * answer is the *next* one, not the same tile. (This matches classic
 * Monopoly "advance to nearest"; you never stay put.)
 */
export function findNearestTile(
  fromTile: number,
  kinds: ("railroad" | "utility")[],
): number {
  const targets: number[] = [];
  if (kinds.includes("railroad")) targets.push(...RAILROAD_TILE_INDICES);
  if (kinds.includes("utility")) targets.push(...UTILITY_TILE_INDICES);
  if (targets.length === 0) return fromTile;
  // Forward distance, strict (>0).
  let best = -1;
  let bestDist = Infinity;
  for (const t of targets) {
    let d = (t - fromTile + 40) % 40;
    if (d === 0) d = 40;
    if (d < bestDist) {
      bestDist = d;
      best = t;
    }
  }
  return best;
}
