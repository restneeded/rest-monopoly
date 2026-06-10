// Phase 24: persisted HUD preferences.
//
// Mirrors the SfxToggle / Cinematic Mode pattern: a module-level singleton
// owns each preference, serializes to localStorage on change, and exposes
// a subscribe API for React components.
//
// Currently tracks:
//   - compact     — dock-style strip collapses to a thin row of avatars only
//   - propsOpen   — My Properties rail open vs collapsed
//   - statsOpen   — Stats rail open vs collapsed
//   - chatOpen    — Chat panel expanded vs collapsed
//
// Each preference has its own key under the `monopoly:hud:` namespace.

import { useEffect, useState } from "react";
import { IconCompact, IconSpread } from "./Icons";

type Listener<T> = (v: T) => void;

// Phase 46: small-screen check for mobile-specific pref defaults.
function isSmallScreen(): boolean {
  try {
    return typeof window !== "undefined"
      && window.matchMedia("(max-width: 640px), (pointer: coarse)").matches;
  } catch {
    return false;
  }
}

class BoolPref {
  private _value: boolean;
  private _key: string;
  private _subs = new Set<Listener<boolean>>();

  constructor(key: string, defaultVal: boolean, mobileDefault?: boolean) {
    this._key = key;
    // Phase 46: panels that are ambient on desktop (chat, properties rail)
    // hog the screen on a phone — small screens get their own default. A
    // stored value (user's explicit choice) always wins.
    let v = defaultVal;
    if (mobileDefault !== undefined && isSmallScreen()) v = mobileDefault;
    try {
      const raw = localStorage.getItem(key);
      if (raw === "0") v = false;
      else if (raw === "1") v = true;
    } catch { /* ignore */ }
    this._value = v;
  }

  get value(): boolean { return this._value; }

  set(v: boolean) {
    if (this._value === v) return;
    this._value = v;
    try { localStorage.setItem(this._key, v ? "1" : "0"); } catch { /* ignore */ }
    this._subs.forEach((fn) => fn(v));
  }

  toggle() { this.set(!this._value); }

  subscribe(fn: Listener<boolean>): () => void {
    this._subs.add(fn);
    return () => { this._subs.delete(fn); };
  }
}

export const HudPrefs = {
  // Phase 46 mobile defaults: compact dock ON, ambient panels collapsed —
  // at 390px the full dock + open chat + open rail covered most of the board.
  compact:   new BoolPref("monopoly:hud:compact",   false, true),
  propsOpen: new BoolPref("monopoly:hud:propsOpen", true,  false),
  statsOpen: new BoolPref("monopoly:hud:statsOpen", false),
  chatOpen:  new BoolPref("monopoly:hud:chatOpen",  true,  false),
};

export type HudPrefKey = keyof typeof HudPrefs;

/** React hook reading + subscribing to a single boolean pref. */
export function useHudPref(key: HudPrefKey): [boolean, (v: boolean) => void] {
  const pref = HudPrefs[key];
  const [v, setV] = useState<boolean>(pref.value);
  useEffect(() => pref.subscribe(setV), [pref]);
  return [v, (n: boolean) => pref.set(n)];
}

// ---------------------------------------------------------------------------
// HUD compact toggle — sits with the other corner pills.
// ---------------------------------------------------------------------------

export function HudCompactToggle() {
  const [compact, setCompact] = useHudPref("compact");
  return (
    <button
      className={`hud-compact-toggle ${compact ? "compact" : ""}`}
      onClick={() => setCompact(!compact)}
      title={compact ? "Expand player dock" : "Compact player dock"}
      aria-label={compact ? "Expand player dock" : "Compact player dock"}
      aria-pressed={compact}
    >
      {compact ? <IconSpread size={18} /> : <IconCompact size={18} />}
    </button>
  );
}
