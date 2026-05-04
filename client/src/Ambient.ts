// Phase 23: ambient soundscape.
//
// Provides a global "ambient bus" with:
//   * Two looping HTMLAudioElement beds (city-day, city-night) crossfaded
//     against the day/night cycle (`dayNightShared.t` from DayNightCycle.ts).
//   * One-shot accent scheduler — every ~30–90s a contextual one-shot
//     (horn / train / owl / wind / faint jazz) plays at low volume.
//   * SFX-aware ducking — when a SFX fires, the bed dips to ~50% for 0.6s.
//     This is wired in Sfx.ts (Sfx.play subscribers).
//   * Browser-autoplay-aware: starts beds on the first user gesture.
//   * Mute toggle persisting in localStorage under "monopoly:ambient-muted".
//
// Architecture mirrors Sfx.ts — a singleton with a tiny subscribe API for
// React components. The Scene-side useFrame ticker calls Ambient.tick() at
// ~10 Hz with the current `t` value.

import { dayNightShared, Time } from "./DayNightCycle";

// We read time-of-day from the Time singleton rather than dayNightShared,
// because dayNightShared is only mutated by the in-Canvas DayNightDriver and
// stays at 0 on the landing screen. Time.t advances regardless of whether
// the Canvas is mounted, so the bed crossfades correctly from app launch.
function tNow(): number {
  return Time?.t ?? dayNightShared.t ?? 0;
}

const LS_KEY = "monopoly:ambient-muted";

const SRC = {
  day:        "/sfx/ambient/city-day-loop.mp3",
  night:      "/sfx/ambient/city-night-loop.mp3",
  trainWhistle: "/sfx/ambient/train-whistle.ogg",
  carHorn:      "/sfx/ambient/car-horn-distant.ogg",
  jazz:         "/sfx/ambient/distant-jazz.ogg",
  owl:          "/sfx/ambient/owl-hoot.ogg",
  wind:         "/sfx/ambient/wind-gust.ogg",
} as const;

// Target volumes (full / undimmed bed).
const DAY_VOL_TARGET = 0.20;
const NIGHT_VOL_TARGET = 0.18;

// Ducking — applied to the BED when a SFX plays.
const DUCK_FACTOR = 0.50;   // dip to 50% of computed target
const DUCK_HOLD_MS = 250;
const DUCK_RELEASE_MS = 450;

// Accent scheduler.
const ACCENT_MIN_MS = 30_000;
const ACCENT_MAX_MS = 90_000;
const ACCENT_VOL_MIN = 0.30;
const ACCENT_VOL_MAX = 0.50;

function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}
function lerp(a: number, b: number, u: number) { return a + (b - a) * u; }
function smoothstep(a: number, b: number, x: number): number {
  const u = clamp((x - a) / (b - a), 0, 1);
  return u * u * (3 - 2 * u);
}

/** dayFactor(t): 1 in midday, 0 at deep night, smooth in between. */
function dayFactor(t: number): number {
  // Awake daytime band ~ [0.05, 0.45]; transition twilights at 0.45–0.55 and 0.95–1.05.
  if (t < 0.05) return smoothstep(-0.05, 0.05, t);            // before dawn → coming up
  if (t < 0.45) return 1;
  if (t < 0.55) return 1 - smoothstep(0.45, 0.55, t);
  if (t < 0.92) return 0;
  return smoothstep(0.92, 1.0, t);                            // pre-dawn ramp back up
}

class AmbientBus {
  private dayEl: HTMLAudioElement | null = null;
  private nightEl: HTMLAudioElement | null = null;
  private accentEls: Partial<Record<keyof typeof SRC, HTMLAudioElement>> = {};

  private _muted: boolean;
  private _started = false;
  private _interactionAttached = false;

  private duckMul = 1.0;
  private duckUntil = 0;          // ms timestamp of duck end
  private listeners = new Set<(muted: boolean) => void>();

  private accentTimer: number | null = null;
  private tickTimer: number | null = null;

  constructor() {
    let m = false;
    try { m = localStorage.getItem(LS_KEY) === "1"; } catch { /* ignore */ }
    this._muted = m;
  }

  get muted(): boolean { return this._muted; }

  /** Build elements + attach first-gesture autoplay handler. Idempotent. */
  preload(): void {
    if (this.dayEl) return;

    const make = (src: string, loop: boolean): HTMLAudioElement => {
      const a = new Audio(src);
      a.preload = "auto";
      a.loop = loop;
      a.volume = 0;
      return a;
    };

    this.dayEl = make(SRC.day, true);
    this.nightEl = make(SRC.night, true);

    // One-shot accent buffers.
    (Object.keys(SRC) as (keyof typeof SRC)[])
      .filter((k) => k !== "day" && k !== "night")
      .forEach((k) => { this.accentEls[k] = make(SRC[k], false); });

    if (!this._interactionAttached) {
      this._interactionAttached = true;
      const onGesture = () => this.startAfterGesture();
      window.addEventListener("pointerdown", onGesture, { once: true, capture: true });
      window.addEventListener("keydown", onGesture, { once: true, capture: true });
    }

    // Schedule the first accent.
    this.scheduleNextAccent();

    // Drive the volume crossfade ourselves at ~10 Hz. Independent of any
    // useFrame so it ticks during lobby + in-game alike.
    if (this.tickTimer == null) {
      this.tickTimer = window.setInterval(() => this.tick(), 100);
    }
  }

  private startAfterGesture(): void {
    if (this._started) return;
    this._started = true;
    if (this._muted) return;
    // Both loops play continuously; volumes are crossfaded by tick().
    this.dayEl?.play().catch(() => { /* ignore */ });
    this.nightEl?.play().catch(() => { /* ignore */ });
  }

  /** Call from a useFrame at ~10 Hz with the current time-of-day. */
  tick(): void {
    if (!this.dayEl || !this.nightEl) return;
    const now = performance.now();

    // Duck multiplier — exponential release toward 1.0 once the duck window passes.
    if (now < this.duckUntil) {
      this.duckMul = DUCK_FACTOR;
    } else if (this.duckMul < 1.0) {
      // Release ramp.
      const overshoot = now - this.duckUntil;
      const u = clamp(overshoot / DUCK_RELEASE_MS, 0, 1);
      this.duckMul = lerp(DUCK_FACTOR, 1.0, u);
    }

    if (this._muted) {
      this.dayEl.volume = 0;
      this.nightEl.volume = 0;
      return;
    }

    const t = tNow();
    const df = dayFactor(t);
    const dayTarget = DAY_VOL_TARGET * df * this.duckMul;
    const nightTarget = NIGHT_VOL_TARGET * (1 - df) * this.duckMul;

    this.dayEl.volume = clamp(dayTarget, 0, 1);
    this.nightEl.volume = clamp(nightTarget, 0, 1);

    // If we've never started (e.g. user toggled mute then ambient resumed),
    // try once — silently ignored if no gesture yet.
    if (!this._started && (dayTarget > 0 || nightTarget > 0)) {
      this.dayEl.play().catch(() => { /* ignore */ });
      this.nightEl.play().catch(() => { /* ignore */ });
    }
  }

  /** Notify the bus that an SFX is about to play. Triggers ducking. */
  notifySfxPlay(): void {
    const now = performance.now();
    this.duckUntil = now + DUCK_HOLD_MS;
    this.duckMul = DUCK_FACTOR;
  }

  setMuted(v: boolean): void {
    if (v === this._muted) return;
    this._muted = v;
    try { localStorage.setItem(LS_KEY, v ? "1" : "0"); } catch { /* ignore */ }

    if (v) {
      // Pause loops so they don't burn CPU/network when muted.
      this.dayEl?.pause();
      this.nightEl?.pause();
    } else if (this._started) {
      this.dayEl?.play().catch(() => { /* ignore */ });
      this.nightEl?.play().catch(() => { /* ignore */ });
    } else {
      // First gesture handler will start them; until then they stay silent.
    }
    this.listeners.forEach((fn) => fn(v));
  }

  toggle(): void { this.setMuted(!this._muted); }

  subscribe(fn: (muted: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  /** Public — fire an explicit accent on demand (e.g. railroad-land train whistle). */
  playAccent(name: Exclude<keyof typeof SRC, "day" | "night">, volume?: number): void {
    if (this._muted) return;
    const tpl = this.accentEls[name];
    if (!tpl) return;
    try {
      const a = tpl.cloneNode(true) as HTMLAudioElement;
      a.volume = clamp(volume ?? 0.55, 0, 1);
      void a.play().catch(() => { /* ignore */ });
    } catch { /* ignore */ }
  }

  // --- Accent scheduler ----------------------------------------------------
  private scheduleNextAccent(): void {
    if (this.accentTimer != null) {
      clearTimeout(this.accentTimer);
    }
    const delay = ACCENT_MIN_MS + Math.random() * (ACCENT_MAX_MS - ACCENT_MIN_MS);
    this.accentTimer = window.setTimeout(() => this.fireRandomAccent(), delay);
  }

  private fireRandomAccent(): void {
    if (!this._muted && this._started) {
      const t = tNow();
      const isNight = t >= 0.5 && t < 1.0;
      let pool: (Exclude<keyof typeof SRC, "day" | "night">)[];
      if (isNight) {
        pool = ["wind", "owl", "jazz", "carHorn"]; // mostly nocturnal, an occasional distant honk
      } else {
        pool = ["carHorn", "trainWhistle", "carHorn"]; // weighted toward horns during day
      }
      const pick = pool[Math.floor(Math.random() * pool.length)];
      const vol = ACCENT_VOL_MIN + Math.random() * (ACCENT_VOL_MAX - ACCENT_VOL_MIN);
      this.playAccent(pick, vol);
    }
    this.scheduleNextAccent();
  }
}

export const Ambient = new AmbientBus();

// Expose for browser-console verification (phase 23).
try {
  if (typeof window !== "undefined") {
    (window as unknown as { __ambient?: AmbientBus }).__ambient = Ambient;
  }
} catch { /* ignore */ }
