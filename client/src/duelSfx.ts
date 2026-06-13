// Phase 57 (duel juice): SELF-CONTAINED, ASSET-FREE WebAudio SFX for the Rent
// Gulag 1v1 duel.
//
// ───────────────────────────────────────────────────────────────────────────
// WHY A SEPARATE BUS (and not Sfx.ts)
// ───────────────────────────────────────────────────────────────────────────
// Sfx.ts is the board's HTML5-<audio> sample bus (preloaded .mp3 assets). The
// duel's cues are short, sharp, and combat-flavoured (shots, impacts, a kill
// sting, countdown beeps) — shipping a pile of tiny .mp3s for them would bloat
// the bundle and the CC0 asset story. So this module SYNTHESISES every sound at
// runtime with the WebAudio API (oscillators + a one-shot noise buffer + gain
// envelopes). Zero audio files, zero network, zero new assets.
//
// It is modelled on Sfx.ts's pattern (a lazily-built singleton + a persisted
// mute pref + fire-and-forget play), but it OWNS no DOM elements — only an
// AudioContext that it creates lazily and resumes on the first user gesture
// (browsers block autoplay until a gesture). It HONOURS the existing Sfx mute
// preference: a player who muted the board hears nothing here either. We don't
// re-import three or r3f — this stays on the lazy duel chunk and never touches
// the render bundle (DuelScene remains the sole three importer).
//
// PUBLIC API (the parent DuelLayer wires exactly this):
//   useDuelSfx(duel: DuelClientState): void
//
// The hook watches `duel.feed` (new entries since the previous render),
// `duel.phase` / `duel.countdownMsLeft`, and `duel.outcome`, and plays the
// matching synthesised cue from the perspective of the LOCAL fighter
// (`duel.role`). All scheduling rides off React's render cadence; we de-dupe via
// refs (last-seen feed id, last phase, last beeped countdown second, whether the
// outcome sting already fired) so nothing double-triggers across re-renders.
// ───────────────────────────────────────────────────────────────────────────

import { useEffect, useRef } from "react";
import { Sfx } from "./Sfx";
import type { DuelClientState, DuelFeedEvent } from "./useDuel";
import type { DuelRole } from "./duel-sim";

// ─────────────────────────────────────────────────────────────────────────────
// THE SYNTH BUS (lazy singleton)
// ─────────────────────────────────────────────────────────────────────────────

/** A short pre-baked white-noise buffer, reused for every percussive/impact cue
 *  (cheap: built once on first sound). */
type Ctx = AudioContext;

class DuelSfxBus {
  private ctx: Ctx | null = null;
  private noise: AudioBuffer | null = null;
  /** Master gain — also our global volume trim so the duel sits under the mix. */
  private master: GainNode | null = null;
  private gestureBound = false;

  /** Mirror of the board's mute pref. We don't own a separate toggle by default
   *  (the contract: a muted player hears nothing); we read Sfx.muted live and
   *  also subscribe so a toggle mid-duel takes effect. */
  private get muted(): boolean {
    return Sfx.muted;
  }

  /** Lazily create the AudioContext. Returns null if WebAudio is unavailable
   *  (SSR / very old browser) so every caller degrades to a silent no-op. */
  private ensureCtx(): Ctx | null {
    if (this.ctx) return this.ctx;
    if (typeof window === "undefined") return null;
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      const ctx = new Ctor();
      const master = ctx.createGain();
      master.gain.value = 0.5; // global trim; matches Sfx.ts's "sit under the mix"
      master.connect(ctx.destination);
      this.ctx = ctx;
      this.master = master;
      // Build the shared noise buffer once (~0.4 s of white noise).
      const len = Math.floor(ctx.sampleRate * 0.4);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this.noise = buf;
      return ctx;
    } catch {
      return null;
    }
  }

  /** Bind one-time gesture listeners that resume the (autoplay-suspended)
   *  context. Browsers create the ctx in "suspended" state until a gesture; we
   *  resume on the first pointer/key/touch. Idempotent. */
  bindGestureResume(): void {
    if (this.gestureBound || typeof window === "undefined") return;
    this.gestureBound = true;
    const resume = () => {
      const ctx = this.ensureCtx();
      if (ctx && ctx.state === "suspended") void ctx.resume().catch(() => { /* ignore */ });
    };
    const opts: AddEventListenerOptions = { passive: true };
    window.addEventListener("pointerdown", resume, opts);
    window.addEventListener("keydown", resume, opts);
    window.addEventListener("touchstart", resume, opts);
  }

  /** Common guard for every cue: muted → nothing; no ctx → nothing; try to
   *  resume a suspended ctx opportunistically (a gesture may have happened). */
  private prep(): { ctx: Ctx; now: number } | null {
    if (this.muted) return null;
    const ctx = this.ensureCtx();
    if (!ctx) return null;
    if (ctx.state === "suspended") void ctx.resume().catch(() => { /* ignore */ });
    return { ctx, now: ctx.currentTime };
  }

  // ── PRIMITIVES ──────────────────────────────────────────────────────────────

  /** A pitched tone with an attack/decay gain envelope. */
  private tone(
    p: { ctx: Ctx; now: number },
    opts: {
      type: OscillatorType;
      freq: number;
      /** Optional linear pitch glide target by the time the tone ends. */
      toFreq?: number;
      dur: number;
      gain: number;
      /** Delay before the tone starts, seconds. */
      delay?: number;
    },
  ): void {
    const { ctx } = p;
    const start = p.now + (opts.delay ?? 0);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = opts.type;
    osc.frequency.setValueAtTime(opts.freq, start);
    if (opts.toFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(1, opts.toFreq), start + opts.dur);
    }
    // Fast attack, exponential-ish decay (approximated with a linear-then-ramp).
    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(opts.gain, start + Math.min(0.008, opts.dur * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, start + opts.dur);
    osc.connect(g);
    g.connect(this.master!);
    osc.start(start);
    osc.stop(start + opts.dur + 0.02);
  }

  /** A filtered noise burst — the percussive body of shots/impacts. */
  private noiseBurst(
    p: { ctx: Ctx; now: number },
    opts: {
      dur: number;
      gain: number;
      /** Lowpass cutoff Hz (lower = thuddier). */
      cutoff: number;
      /** Optional highpass to thin it into a crack/snap. */
      highpass?: number;
      delay?: number;
    },
  ): void {
    const { ctx } = p;
    if (!this.noise) return;
    const start = p.now + (opts.delay ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = opts.cutoff;
    const g = ctx.createGain();
    g.gain.setValueAtTime(opts.gain, start);
    g.gain.exponentialRampToValueAtTime(0.0001, start + opts.dur);
    src.connect(lp);
    if (opts.highpass) {
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = opts.highpass;
      lp.connect(hp);
      hp.connect(g);
    } else {
      lp.connect(g);
    }
    g.connect(this.master!);
    src.start(start);
    src.stop(start + opts.dur + 0.02);
  }

  // ── CUES ──────────────────────────────────────────────────────────────────

  /** Sharp outgoing shot: a high noise crack + a quick pitched-down body. */
  shot(): void {
    const p = this.prep();
    if (!p) return;
    this.noiseBurst(p, { dur: 0.09, gain: 0.35, cutoff: 7000, highpass: 1200 });
    this.tone(p, { type: "square", freq: 420, toFreq: 110, dur: 0.07, gain: 0.18 });
  }

  /** Meaty incoming impact (self took damage): low thud + a bit of noise body. */
  impact(): void {
    const p = this.prep();
    if (!p) return;
    this.noiseBurst(p, { dur: 0.16, gain: 0.4, cutoff: 900 });
    this.tone(p, { type: "sine", freq: 150, toFreq: 55, dur: 0.18, gain: 0.5 });
  }

  /** Kill sting — a short triumphant/ominous two-note flourish. `inFavor` = the
   *  self fighter scored the kill (bright rising) vs. was killed (dark falling). */
  kill(inFavor: boolean): void {
    const p = this.prep();
    if (!p) return;
    if (inFavor) {
      this.tone(p, { type: "triangle", freq: 660, dur: 0.11, gain: 0.32 });
      this.tone(p, { type: "triangle", freq: 990, dur: 0.16, gain: 0.34, delay: 0.09 });
      this.noiseBurst(p, { dur: 0.12, gain: 0.18, cutoff: 6000, highpass: 2000 });
    } else {
      this.tone(p, { type: "sawtooth", freq: 300, toFreq: 90, dur: 0.32, gain: 0.34 });
      this.noiseBurst(p, { dur: 0.2, gain: 0.22, cutoff: 600 });
    }
  }

  /** Countdown tick (3 / 2 / 1): a short neutral blip. */
  beep(): void {
    const p = this.prep();
    if (!p) return;
    this.tone(p, { type: "square", freq: 660, dur: 0.1, gain: 0.22 });
  }

  /** "FIGHT!" go cue on the live transition: a brighter, higher double-blip. */
  fight(): void {
    const p = this.prep();
    if (!p) return;
    this.tone(p, { type: "square", freq: 880, dur: 0.12, gain: 0.28 });
    this.tone(p, { type: "square", freq: 1320, dur: 0.22, gain: 0.3, delay: 0.1 });
  }

  /** Outcome sting. win = ascending major arpeggio; lose = descending minor. */
  outcome(win: boolean): void {
    const p = this.prep();
    if (!p) return;
    const notes = win ? [523, 659, 784, 1047] : [523, 440, 349, 262];
    for (let i = 0; i < notes.length; i++) {
      this.tone(p, {
        type: win ? "triangle" : "sawtooth",
        freq: notes[i],
        dur: 0.26,
        gain: 0.3,
        delay: i * 0.13,
      });
    }
  }
}

/** The lazy singleton — one AudioContext for the whole app, shared across every
 *  duel (matches Sfx.ts's single-bus pattern). */
const bus = new DuelSfxBus();

// ─────────────────────────────────────────────────────────────────────────────
// THE HOOK (the parent DuelLayer calls `useDuelSfx(duel)`)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Watch the live duel state and play synthesised combat SFX from the LOCAL
 * fighter's perspective. Drives:
 *   - `shot`    when the self fighter fires (firing-flag rising edge), OR on a
 *               feed hit where self is the attacker (covers the case where the
 *               render firing flag was missed across a dropped frame).
 *   - `impact`  when self is the target of a feed `hit`.
 *   - `kill`    on a feed `kill` involving self (bright if self killed, dark if
 *               self died); a kill NOT involving self plays nothing (spectator-y).
 *   - `beep`    on each whole-second countdown crossing (3, 2, 1).
 *   - `fight`   on the countdown → live transition.
 *   - `outcome` once, when `duel.outcome` resolves (win/lose by role).
 *
 * All de-duped via refs so React re-renders never double-fire a cue.
 */
export function useDuelSfx(duel: DuelClientState): void {
  // De-dupe state (refs so they survive re-renders without re-triggering).
  const lastFeedId = useRef(0);
  const selfFiringPrev = useRef(false);
  const lastPhase = useRef<DuelClientState["phase"]>("idle");
  const lastBeepSec = useRef<number>(-1);
  const outcomeFired = useRef(false);

  // Bind the gesture→resume listeners once (browsers suspend the ctx until a
  // user gesture; this lets the very first cue actually sound).
  useEffect(() => {
    bus.bindGestureResume();
  }, []);

  // Reset per-duel de-dupe state when a duel begins / ends.
  useEffect(() => {
    if (!duel.active) {
      lastFeedId.current = 0;
      selfFiringPrev.current = false;
      lastPhase.current = "idle";
      lastBeepSec.current = -1;
      outcomeFired.current = false;
    }
  }, [duel.active]);

  // The hot watcher — runs every render (the hook re-renders at the duel's
  // cadence because useDuel surfaces fresh state each frame via React state).
  useEffect(() => {
    if (!duel.active) return;
    const self = duel.role;

    // ── New feed events (hits/kills) since we last looked ────────────────────
    const feed = duel.feed;
    if (feed.length > 0) {
      const newestId = feed[feed.length - 1].id;
      if (newestId !== lastFeedId.current) {
        for (let i = 0; i < feed.length; i++) {
          const ev: DuelFeedEvent = feed[i];
          if (ev.id <= lastFeedId.current) continue; // already played
          handleFeedEvent(ev, self);
        }
        lastFeedId.current = newestId;
      }
    }

    // ── Self firing rising-edge → shot (in case the feed missed it) ──────────
    if (self !== "spectator") {
      const sf = duel.fighters[self];
      const firingNow = !!sf && sf.firing && sf.alive;
      if (firingNow && !selfFiringPrev.current) bus.shot();
      selfFiringPrev.current = firingNow;
    } else {
      selfFiringPrev.current = false;
    }

    // ── Countdown beeps (3 → 2 → 1) ──────────────────────────────────────────
    if (duel.phase === "countdown") {
      // Whole seconds remaining; beep once as we cross each integer boundary
      // (3, 2, 1). ceil so e.g. 2400 ms → "3" reads, 1999 ms → "2", etc.
      const secLeft = Math.ceil(duel.countdownMsLeft / 1000);
      if (secLeft >= 1 && secLeft <= 3 && secLeft !== lastBeepSec.current) {
        lastBeepSec.current = secLeft;
        bus.beep();
      }
    } else {
      lastBeepSec.current = -1;
    }

    // ── Phase transition countdown → live → "FIGHT!" ─────────────────────────
    if (duel.phase === "live" && lastPhase.current === "countdown") {
      bus.fight();
    }
    lastPhase.current = duel.phase;

    // ── Outcome sting (once per duel) ────────────────────────────────────────
    if (duel.outcome && !outcomeFired.current) {
      outcomeFired.current = true;
      // A spectator hears the win sting (neutral celebratory) rather than a loss.
      const win = self === "spectator" ? true : duel.outcome === self;
      bus.outcome(win);
    }
  });
}

/** Route one feed event to its cue from the local fighter's perspective. */
function handleFeedEvent(ev: DuelFeedEvent, self: DuelClientState["role"]): void {
  if (ev.kind === "kill") {
    // Only sting on a kill that involves us; a purely-observed kill is silent.
    if (ev.attacker === self) bus.kill(true);
    else if (ev.target === self) bus.kill(false);
    return;
  }
  // hit
  const role = self as DuelRole; // narrowed below by the equality checks
  if (ev.target === role) bus.impact();
  else if (ev.attacker === role) bus.shot();
}
