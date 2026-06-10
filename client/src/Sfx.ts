// Phase 16: lightweight HTML5 Audio sfx manager.
// All sounds preloaded once; play() is fire-and-forget and clones the buffer
// so rapid-fire (e.g. multiple particles per money flow) doesn't cancel itself.
//
// Mute state persists in localStorage under "monopoly:sfx-muted".
//
// Phase 31:
//   * Removed the Phase 23 Ambient bus dependency. Ambient soundscape was
//     deleted entirely; SFX no longer needs to duck the bed because there is
//     no bed.
//   * Default per-sound volumes lowered to ~0.35× the Phase 16 baseline. The
//     SFX as a whole was reading too loud against the rest of the mix. Users
//     who already toggled mute keep their preference (we only persist the
//     mute flag, not a per-sound volume).
//
// Phase 45: AudioEvents bridge — semantic gameplay events (emitted by the
//   App.tsx state differ onto the AudioEvents bus) route through EVENT_ROUTES
//   at the bottom of this file. See initAudioEventBridge().

import { audioEvents, type AudioEventName } from "./AudioEvents";

type SoundKey =
  | "diceRoll"
  | "diceSettle"
  | "buttonClick"
  | "moneyChime"
  | "cardFlip"
  | "achievement"
  | "winFanfare";

const SOURCES: Record<SoundKey, string> = {
  diceRoll:    "/sfx/dice-roll.mp3",
  diceSettle:  "/sfx/dice-settle.mp3",
  buttonClick: "/sfx/button-click.mp3",
  moneyChime:  "/sfx/money-chime.mp3",
  cardFlip:    "/sfx/card-flip.mp3",
  achievement: "/sfx/achievement.mp3",
  winFanfare:  "/sfx/win-fanfare.mp3",
};

// Phase 31: each value is the previous Phase 16 volume × 0.35, clamped to
// sensible audible floors. Win fanfare and achievement keep a slightly higher
// share — they're scored cues that should still feel celebratory, just not
// blast-the-headphones loud. The 0.35× target was chosen by the user; we
// calibrate by ear post-deploy and adjust if needed.
const VOLUMES: Record<SoundKey, number> = {
  diceRoll:    0.19,  // was 0.55
  diceSettle:  0.19,  // was 0.55
  buttonClick: 0.12,  // was 0.35
  moneyChime:  0.16,  // was 0.45
  cardFlip:    0.18,  // was 0.50
  achievement: 0.24,  // was 0.60
  winFanfare:  0.28,  // was 0.70
};

const KEY = "monopoly:sfx-muted";

class SfxBus {
  private buffers: Partial<Record<SoundKey, HTMLAudioElement>> = {};
  private _muted: boolean;
  private listeners = new Set<(muted: boolean) => void>();

  constructor() {
    this._muted = false;
    try { this._muted = localStorage.getItem(KEY) === "1"; } catch { /* ignore */ }
  }

  preload() {
    for (const k of Object.keys(SOURCES) as SoundKey[]) {
      if (this.buffers[k]) continue;
      const a = new Audio(SOURCES[k]);
      a.preload = "auto";
      a.volume = VOLUMES[k];
      this.buffers[k] = a;
    }
  }

  play(k: SoundKey, opts?: { playbackRate?: number }) {
    if (this._muted) return;
    const tpl = this.buffers[k];
    if (!tpl) return;
    try {
      const a = tpl.cloneNode(true) as HTMLAudioElement;
      a.volume = VOLUMES[k];
      // Phase 35: optional playbackRate lets callers detune a cue (used by
      // PaymentToasts to make the outbound "you paid" chime sound lower
      // than the inbound "you got paid" version, without adding a new asset).
      if (opts?.playbackRate && opts.playbackRate > 0) a.playbackRate = opts.playbackRate;
      void a.play().catch(() => { /* user gesture not yet — silently ignore */ });
      // Phase 31: ambient ducking notification removed alongside Ambient bus.
    } catch { /* ignore */ }
  }

  get muted() { return this._muted; }

  setMuted(v: boolean) {
    this._muted = v;
    try { localStorage.setItem(KEY, v ? "1" : "0"); } catch { /* ignore */ }
    this.listeners.forEach((fn) => fn(v));
  }

  toggle() { this.setMuted(!this._muted); }

  subscribe(fn: (muted: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }
}

export const Sfx = new SfxBus();

// ---------------------------------------------------------------------------
// Phase 45: AudioEvents → Sfx routing table.
//
// THIS is where a sound designer wires real audio later: add the asset under
// /public/sfx/, register a new SoundKey + SOURCES + VOLUMES entry above, then
// flip the matching row below from `null` to `{ key: "..." }`. Game code never
// changes — it only ever emits semantic events on the AudioEvents bus.
//
// Rows are `null` (documented no-op) when either:
//   a) no fitting asset exists yet (suggested filename noted inline), or
//   b) the moment is already voiced by a direct Sfx call site elsewhere —
//      routing it again here would double-trigger the same sample.

type AudioRoute = { key: SoundKey; playbackRate?: number } | null;

const EVENT_ROUTES: Record<AudioEventName, AudioRoute> = {
  "purchase":         null, // money movement already chimes via MoneyFlow; suggested: purchase-stamp.mp3
  "rent-paid":        null, // PaymentToasts plays detuned moneyChime (rate 0.55) for the debtor
  "rent-received":    null, // PaymentToasts plays moneyChime for the recipient
  "card-draw":        null, // App.tsx plays cardFlip directly on lastCardDrawn change
  "jail":             null, // suggested: jail-door.mp3
  "doubles":          null, // suggested: doubles-sting.mp3
  "build":            null, // suggested: build-thunk.mp3
  "mortgage":         null, // suggested: mortgage-ledger.mp3 (no emitter yet either — hook reserved)
  "your-turn":        null, // suggested: your-turn-ping.mp3
  "win":              null, // App.tsx plays winFanfare directly on phase → finished
  "bankrupt":         null, // suggested: bankrupt-trombone.mp3
  // Pot payout has no direct call site anywhere — reuse the achievement sting
  // as a jackpot cue until a dedicated asset (free-parking-jackpot.mp3) lands.
  "free-parking-win": { key: "achievement" },
};

let bridgeInitialized = false;

/** Phase 45: subscribe the routing table to every AudioEventName. Called once
 *  from App.tsx on mount; idempotent so StrictMode double-effects are safe. */
export function initAudioEventBridge(): void {
  if (bridgeInitialized) return;
  bridgeInitialized = true;
  for (const name of Object.keys(EVENT_ROUTES) as AudioEventName[]) {
    audioEvents.on(name, () => {
      const route = EVENT_ROUTES[name];
      if (!route) return; // documented no-op — see table above
      Sfx.play(
        route.key,
        route.playbackRate !== undefined ? { playbackRate: route.playbackRate } : undefined,
      );
    });
  }
}
