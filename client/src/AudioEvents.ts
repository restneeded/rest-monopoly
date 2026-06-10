// Phase 45: typed pub/sub bus for sound-design hooks.
//
// Gameplay code emits semantic audio events ("purchase", "jail", …) without
// caring whether an asset exists for them yet. Sfx.ts subscribes to every
// event once via initAudioEventBridge() and routes through a routing table —
// a sound designer drops real files there later without touching game code.
//
// Module-level singleton, zero React. Emission is event-driven (socket state
// diffs), never inside useFrame, so the small per-emit allocations are fine.

export type AudioEventName =
  | "purchase"
  | "rent-paid"
  | "rent-received"
  | "card-draw"
  | "jail"
  | "doubles"
  | "build"
  | "mortgage"
  | "your-turn"
  | "win"
  | "bankrupt"
  | "free-parking-win";

export type AudioListener = (detail?: unknown) => void;

export interface AudioEventRecord {
  name: AudioEventName;
  detail: unknown;
  /** Date.now() at emit time. */
  at: number;
}

const listeners = new Map<AudioEventName, Set<AudioListener>>();

// Debug ring buffer: last RING_SIZE events, oldest first. push+shift is O(32)
// worst case and only runs on gameplay events — never on the frame loop.
const RING_SIZE = 32;
const ring: AudioEventRecord[] = [];

export const audioEvents = {
  emit(name: AudioEventName, detail?: unknown): void {
    ring.push({ name, detail, at: Date.now() });
    if (ring.length > RING_SIZE) ring.shift();
    const set = listeners.get(name);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(detail);
      } catch {
        // A broken listener must never break the game-state pipeline.
      }
    }
  },

  on(name: AudioEventName, fn: AudioListener): () => void {
    let set = listeners.get(name);
    if (!set) {
      set = new Set();
      listeners.set(name, set);
    }
    set.add(fn);
    // Capture as const — closures don't keep the `let` narrowing.
    const s = set;
    return () => { s.delete(fn); };
  },
};

// Dev-only verification hook: inspect `window.__audioEvents` in the console
// to see the last 32 emitted events with timestamps. The live array is
// exposed directly (mutated in place), so re-reading always shows fresh data.
declare global {
  interface Window { __audioEvents?: readonly AudioEventRecord[]; }
}
if (import.meta.env.DEV && typeof window !== "undefined") {
  window.__audioEvents = ring;
}
