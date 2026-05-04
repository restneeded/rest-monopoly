// Phase 16: lightweight HTML5 Audio sfx manager.
// All sounds preloaded once; play() is fire-and-forget and clones the buffer
// so rapid-fire (e.g. multiple particles per money flow) doesn't cancel itself.
//
// Mute state persists in localStorage under "monopoly:sfx-muted".
//
// Phase 23: every play() also notifies the Ambient bus so the looping
// soundscape ducks for ~600ms whenever a foreground SFX fires.

import { Ambient } from "./Ambient";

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

const VOLUMES: Record<SoundKey, number> = {
  diceRoll: 0.55,
  diceSettle: 0.55,
  buttonClick: 0.35,
  moneyChime: 0.45,
  cardFlip: 0.5,
  achievement: 0.6,
  winFanfare: 0.7,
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

  play(k: SoundKey) {
    if (this._muted) return;
    const tpl = this.buffers[k];
    if (!tpl) return;
    try {
      const a = tpl.cloneNode(true) as HTMLAudioElement;
      a.volume = VOLUMES[k];
      void a.play().catch(() => { /* user gesture not yet — silently ignore */ });
      // Phase 23: duck the ambient bed under foreground SFX. Cheap (just a
      // timestamp write); does nothing if Ambient is muted/unstarted.
      Ambient.notifySfxPlay();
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
