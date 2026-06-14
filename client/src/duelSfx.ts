// Phase 57 → Phase 60 (AAA): SELF-CONTAINED, ASSET-FREE WebAudio for the Rent
// Gulag duel. Every sound is synthesised at runtime — zero audio files, zero
// network, zero new assets — and the whole thing rides the lazy duel chunk
// (no three/r3f import).
//
// Phase 60 rebuilt the mix into a real bus with a master LIMITER + sends, added a
// procedural CONVOLUTION REVERB tuned to a 24×24m concrete box, a layered
// prison-yard AMBIENT BED wired to the duel phase, and AAA-weight combat cues.
//
//   destination ← master(0.5) ← limiter ← preMaster(0.9) ←┬ combatBus
//                                                          ├ duck ← ambientBus ← bedLP
//                                                          └ convolver ← rvLP ← reverbSend
//
// Combat cues hit combatBus (dry) and also feed reverbSend (wet tail); the
// ambient bed sits on ambientBus and is DUCKED under transients. Reverb + the
// busier bed layers are gated to medium/high (GFX_TIER); low gets a lean dry mix.
//
// PUBLIC API: useDuelSfx(duel) — DuelLayer wires exactly this.

import { useEffect, useRef } from "react";
import { Sfx } from "./Sfx";
import { GFX_TIER } from "./perf";
import type { DuelClientState, DuelFeedEvent } from "./useDuel";
import type { DuelRole } from "./duel-sim";

type Ctx = AudioContext;

/** ±pct jitter around v (so 8rps fire never machine-guns identically). */
function jitter(v: number, pct: number): number {
  return v * (1 + (Math.random() * 2 - 1) * pct);
}

interface OutOpts {
  bus?: AudioNode;
  /** Reverb send level 0..1 (ignored on low / when reverb is off). */
  reverb?: number;
}

interface BedNodes {
  sources: AudioScheduledSourceNode[];
  lp: BiquadFilterNode;
  intensity: GainNode;
  oneShotTimer: ReturnType<typeof setTimeout> | null;
}

class DuelSfxBus {
  private ctx: Ctx | null = null;
  private noise: AudioBuffer | null = null;
  private gestureBound = false;

  // ── Bus graph (master/limiter/preMaster/conv are wired in ensureCtx via locals
  //    and never referenced again, so they aren't stored as fields). ───────────
  private combatBus: GainNode | null = null;
  private ambientBus: GainNode | null = null;
  private bedLP: BiquadFilterNode | null = null;
  private duck: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private reverbActive = false;

  private bed: BedNodes | null = null;

  private get muted(): boolean {
    return Sfx.muted;
  }

  private ensureCtx(): Ctx | null {
    if (this.ctx) return this.ctx;
    if (typeof window === "undefined") return null;
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      const ctx = new Ctor();

      // Output chain: preMaster → limiter → master → destination.
      const master = ctx.createGain();
      master.gain.value = 0.5;
      master.connect(ctx.destination);
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -6;
      limiter.knee.value = 6;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.003; // keep transients
      limiter.release.value = 0.18;
      limiter.connect(master);
      const preMaster = ctx.createGain();
      preMaster.gain.value = 0.9;
      preMaster.connect(limiter);

      // Buses.
      const combatBus = ctx.createGain();
      combatBus.gain.value = 1;
      combatBus.connect(preMaster);
      const duck = ctx.createGain();
      duck.gain.value = 1;
      duck.connect(preMaster);
      const bedLP = ctx.createBiquadFilter();
      bedLP.type = "lowpass";
      bedLP.frequency.value = 9000;
      bedLP.connect(duck);
      const ambientBus = ctx.createGain();
      ambientBus.gain.value = 0;
      ambientBus.connect(bedLP);
      const reverbSend = ctx.createGain();
      reverbSend.gain.value = 1;

      this.ctx = ctx;
      this.combatBus = combatBus;
      this.ambientBus = ambientBus;
      this.bedLP = bedLP;
      this.duck = duck;
      this.reverbSend = reverbSend;

      // Shared noise buffer (also feeds the wind/machinery loops).
      const len = Math.floor(ctx.sampleRate * 0.5);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      this.noise = buf;

      // Procedural concrete-box reverb (med/high only).
      if (GFX_TIER !== "low") {
        const ir = this.buildIR(ctx);
        const conv = ctx.createConvolver();
        conv.buffer = ir;
        conv.normalize = true;
        const rvLP = ctx.createBiquadFilter();
        rvLP.type = "lowpass";
        rvLP.frequency.value = 3500; // darker/stonier tail, not fizzy
        reverbSend.connect(rvLP);
        rvLP.connect(conv);
        conv.connect(preMaster);
        this.reverbActive = true;
      }
      return ctx;
    } catch {
      return null;
    }
  }

  /** Exponentially-decaying noise IR with a few discrete early reflections, sized
   *  to a 24×24m concrete yard. Stereo-decorrelated L/R. */
  private buildIR(ctx: Ctx): AudioBuffer {
    const TAIL = GFX_TIER === "high" ? 1.6 : 1.0;
    const len = Math.max(1, Math.floor(ctx.sampleRate * TAIL));
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    const ersL = [0.035, 0.05, 0.07]; // ~near cover + first wall bounce (~2*12/343)
    const ersR = [0.037, 0.052, 0.071];
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.5);
      const ers = ch === 0 ? ersL : ersR;
      for (const t of ers) {
        const idx = Math.floor(t * ctx.sampleRate);
        if (idx < len) d[idx] += 0.5 * (Math.random() * 2 - 1);
      }
    }
    return ir;
  }

  bindGestureResume(): void {
    if (this.gestureBound || typeof window === "undefined") return;
    this.gestureBound = true;
    const resume = () => {
      const ctx = this.ensureCtx();
      if (ctx && ctx.state === "suspended") void ctx.resume().catch(() => {});
    };
    const opts: AddEventListenerOptions = { passive: true };
    window.addEventListener("pointerdown", resume, opts);
    window.addEventListener("keydown", resume, opts);
    window.addEventListener("touchstart", resume, opts);
  }

  private prep(): { ctx: Ctx; now: number } | null {
    if (this.muted) return null;
    const ctx = this.ensureCtx();
    if (!ctx) return null;
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    return { ctx, now: ctx.currentTime };
  }

  /** Connect a voice's output to its bus (dry) and optionally the reverb send. */
  private out(ctx: Ctx, g: GainNode, opts?: OutOpts): void {
    const bus = opts?.bus ?? this.combatBus!;
    g.connect(bus);
    const rv = opts?.reverb ?? 0;
    if (rv > 0 && this.reverbActive && this.reverbSend) {
      const sg = ctx.createGain();
      sg.gain.value = rv;
      g.connect(sg);
      sg.connect(this.reverbSend);
    }
  }

  /** Briefly duck the ambient bed under a transient. */
  private duckAmbient(now: number): void {
    if (!this.duck) return;
    this.duck.gain.cancelScheduledValues(now);
    this.duck.gain.setValueAtTime(this.duck.gain.value, now);
    this.duck.gain.setTargetAtTime(0.35, now, 0.02);
    this.duck.gain.setTargetAtTime(1.0, now + 0.18, 0.25);
  }

  // ── PRIMITIVES ──────────────────────────────────────────────────────────────
  private tone(
    p: { ctx: Ctx; now: number },
    opts: { type: OscillatorType; freq: number; toFreq?: number; dur: number; gain: number; delay?: number } & OutOpts,
  ): void {
    const { ctx } = p;
    const start = p.now + (opts.delay ?? 0);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = opts.type;
    osc.frequency.setValueAtTime(opts.freq, start);
    if (opts.toFreq !== undefined) osc.frequency.exponentialRampToValueAtTime(Math.max(1, opts.toFreq), start + opts.dur);
    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(opts.gain, start + Math.min(0.008, opts.dur * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, start + opts.dur);
    osc.connect(g);
    this.out(ctx, g, opts);
    osc.start(start);
    osc.stop(start + opts.dur + 0.02);
  }

  private noiseBurst(
    p: { ctx: Ctx; now: number },
    opts: { dur: number; gain: number; cutoff: number; highpass?: number; delay?: number } & OutOpts,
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
    this.out(ctx, g, opts);
    src.start(start);
    src.stop(start + opts.dur + 0.02);
  }

  // ── CUES ──────────────────────────────────────────────────────────────────
  /** Outgoing shot: high crack transient + a chest-thump body + a mechanical
   *  pitch-drop, all jittered, with a reverb tail off the concrete. */
  shot(): void {
    const p = this.prep();
    if (!p) return;
    this.duckAmbient(p.now);
    this.noiseBurst(p, { dur: jitter(0.09, 0.06), gain: 0.32, cutoff: jitter(7000, 0.06), highpass: 1200, reverb: 0.5 });
    this.noiseBurst(p, { dur: 0.05, gain: 0.3, cutoff: jitter(1800, 0.06), reverb: 0.4 }); // body
    this.tone(p, { type: "square", freq: jitter(520, 0.06), toFreq: 90, dur: 0.05, gain: 0.16, reverb: 0.3 }); // mech
  }

  /** Incoming impact (self took damage): low thud + wet mid body + high tick. */
  impact(): void {
    const p = this.prep();
    if (!p) return;
    this.duckAmbient(p.now);
    this.tone(p, { type: "sine", freq: 150, toFreq: 55, dur: 0.18, gain: 0.5, reverb: 0.35 });
    this.noiseBurst(p, { dur: 0.08, gain: 0.32, cutoff: 400, reverb: 0.35 }); // wet body
    this.noiseBurst(p, { dur: 0.02, gain: 0.18, cutoff: 9000, highpass: 3000 }); // tick
  }

  /** Kill sting. inFavor = self scored (bright rising + sub whoomph); else dark
   *  detuned cluster with a downward lowpass sweep. */
  kill(inFavor: boolean): void {
    const p = this.prep();
    if (!p) return;
    this.duckAmbient(p.now);
    if (inFavor) {
      this.tone(p, { type: "sine", freq: 90, dur: 0.4, gain: 0.4, reverb: 0.5 }); // sub whoomph
      this.tone(p, { type: "triangle", freq: 660, dur: 0.11, gain: 0.3, reverb: 0.5 });
      this.tone(p, { type: "triangle", freq: 990, dur: 0.16, gain: 0.32, delay: 0.09, reverb: 0.5 });
      this.noiseBurst(p, { dur: 0.12, gain: 0.16, cutoff: 6000, highpass: 2000 });
    } else {
      this.tone(p, { type: "sawtooth", freq: 220, dur: 0.45, gain: 0.3, reverb: 0.5 });
      this.tone(p, { type: "sawtooth", freq: 233, dur: 0.45, gain: 0.26, reverb: 0.5 }); // minor-2nd cluster
      this.noiseBurst(p, { dur: 0.3, gain: 0.2, cutoff: 600, reverb: 0.4 });
    }
  }

  /** Countdown tick — a neutral blip that echoes for rising tension. */
  beep(): void {
    const p = this.prep();
    if (!p) return;
    this.tone(p, { type: "square", freq: 660, dur: 0.1, gain: 0.22, reverb: 0.3 });
  }

  /** "FIGHT!" — a struck-metal yard bell (additive inharmonic partials). */
  fight(): void {
    const p = this.prep();
    if (!p) return;
    const base = 660;
    const ratios = [1.0, 2.76, 5.4, 8.93];
    const decays = [0.9, 0.6, 0.4, 0.28];
    const gains = [0.3, 0.18, 0.12, 0.08];
    for (let i = 0; i < ratios.length; i++) {
      this.tone(p, { type: "sine", freq: base * ratios[i], dur: decays[i], gain: gains[i], reverb: 0.55 });
    }
  }

  /** Outcome sting. win = ascending major; lose = descending minor. */
  outcome(win: boolean): void {
    const p = this.prep();
    if (!p) return;
    const notes = win ? [523, 659, 784, 1047] : [523, 440, 349, 262];
    for (let i = 0; i < notes.length; i++) {
      this.tone(p, { type: win ? "triangle" : "sawtooth", freq: notes[i], dur: 0.26, gain: 0.3, delay: i * 0.13, reverb: 0.5 });
    }
  }

  // ── AMBIENT BED ─────────────────────────────────────────────────────────────
  /** Start the layered prison-yard bed and ramp ambientBus in. Idempotent. */
  startBed(): void {
    if (this.muted) return;
    const ctx = this.ensureCtx();
    if (!ctx || !this.ambientBus || !this.noise || this.bed) return;
    const now = ctx.currentTime;
    const sources: AudioScheduledSourceNode[] = [];
    const bedGain = ctx.createGain();
    bedGain.gain.value = 1;
    bedGain.connect(this.ambientBus);

    const addLoop = (cutoff: number, type: BiquadFilterType, gain: number, lfo?: { rate: number; depth: number; target: "freq" | "gain" }) => {
      const src = ctx.createBufferSource();
      src.buffer = this.noise!;
      src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = cutoff;
      const g = ctx.createGain();
      g.gain.value = gain;
      src.connect(f);
      f.connect(g);
      g.connect(bedGain);
      if (lfo) {
        const osc = ctx.createOscillator();
        osc.frequency.value = lfo.rate;
        const dg = ctx.createGain();
        dg.gain.value = lfo.depth;
        osc.connect(dg);
        dg.connect(lfo.target === "freq" ? f.frequency : g.gain);
        osc.start(now);
        sources.push(osc);
      }
      src.start(now);
      sources.push(src);
    };

    // (1) Wind — low filtered noise, slow LFO on the cutoff.
    addLoop(500, "lowpass", 0.06, { rate: 0.08, depth: 200, target: "freq" });
    // (3) Far machinery rumble (high only).
    if (GFX_TIER === "high") addLoop(120, "lowpass", 0.04);

    // (2) Sodium-lamp hum — 120Hz sine + 240Hz triangle, amplitude-flickered.
    const hum = ctx.createGain();
    hum.gain.value = 0.03;
    hum.connect(bedGain);
    const h1 = ctx.createOscillator();
    h1.type = "sine";
    h1.frequency.value = 120;
    h1.connect(hum);
    const h2 = ctx.createOscillator();
    h2.type = "triangle";
    h2.frequency.value = 240;
    const h2g = ctx.createGain();
    h2g.gain.value = 0.4;
    h2.connect(h2g);
    h2g.connect(hum);
    const flick = ctx.createOscillator(); // 0.3Hz buzz flicker on the hum gain
    flick.frequency.value = 0.3;
    const flickD = ctx.createGain();
    flickD.gain.value = 0.012;
    flick.connect(flickD);
    flickD.connect(hum.gain);
    h1.start(now);
    h2.start(now);
    flick.start(now);
    sources.push(h1, h2, flick);

    // Ramp the bus in.
    this.ambientBus.gain.cancelScheduledValues(now);
    this.ambientBus.gain.setValueAtTime(0.0001, now);
    this.ambientBus.gain.linearRampToValueAtTime(1, now + 1.5);
    if (this.bedLP) this.bedLP.frequency.setValueAtTime(9000, now);

    this.bed = { sources, lp: this.bedLP!, intensity: bedGain, oneShotTimer: null };

    // (4) Random metallic one-shots (med/high) routed through reverb.
    if (GFX_TIER !== "low") this.scheduleOneShot();
  }

  private scheduleOneShot(): void {
    if (!this.bed) return;
    const delay = 4000 + Math.random() * 5000;
    this.bed.oneShotTimer = setTimeout(() => {
      if (!this.bed || this.muted) return;
      const p = this.prep();
      if (p) {
        if (Math.random() < 0.5) {
          // metallic clank: detuned partials through a bandpass.
          this.tone(p, { type: "triangle", freq: jitter(600, 0.1), dur: 0.25, gain: 0.05, reverb: 0.6 });
          this.tone(p, { type: "triangle", freq: jitter(900, 0.1), dur: 0.18, gain: 0.035, reverb: 0.6 });
        } else {
          // chain rattle: a few filtered noise ticks.
          for (let i = 0; i < 5; i++) {
            this.noiseBurst(p, { dur: 0.03, gain: 0.04, cutoff: 5000, highpass: 1500, delay: i * 0.045, reverb: 0.5 });
          }
        }
      }
      this.scheduleOneShot();
    }, delay);
  }

  /** Set bed phase intensity/mood. */
  setBedPhase(phase: DuelClientState["phase"]): void {
    if (!this.ctx || !this.ambientBus || !this.bedLP || !this.bed) return;
    const now = this.ctx.currentTime;
    const g = this.ambientBus.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(Math.max(0.0001, g.value), now);
    if (phase === "countdown") {
      g.linearRampToValueAtTime(0.6, now + 0.4); // tension
      this.bedLP.frequency.setTargetAtTime(9000, now, 0.2);
    } else if (phase === "live") {
      g.linearRampToValueAtTime(1, now + 0.5);
      this.bedLP.frequency.setTargetAtTime(9000, now, 0.2);
    } else if (phase === "ending") {
      g.linearRampToValueAtTime(0.3, now + 0.4);
      this.bedLP.frequency.setTargetAtTime(600, now, 0.2); // muffle for the sting
    }
  }

  /** Ramp the bed out and TEAR DOWN every node + timer (else they stack). */
  stopBed(): void {
    const ctx = this.ctx;
    const bed = this.bed;
    if (!ctx || !bed || !this.ambientBus) {
      this.bed = null;
      return;
    }
    const now = ctx.currentTime;
    this.ambientBus.gain.cancelScheduledValues(now);
    this.ambientBus.gain.setValueAtTime(Math.max(0.0001, this.ambientBus.gain.value), now);
    this.ambientBus.gain.linearRampToValueAtTime(0.0001, now + 1.0);
    if (bed.oneShotTimer) clearTimeout(bed.oneShotTimer);
    const sources = bed.sources;
    this.bed = null;
    setTimeout(() => {
      for (const s of sources) {
        try {
          s.stop();
        } catch {
          /* already stopped */
        }
        try {
          s.disconnect();
        } catch {
          /* ignore */
        }
      }
    }, 1200);
  }
}

const bus = new DuelSfxBus();

// ─────────────────────────────────────────────────────────────────────────────
// THE HOOK
// ─────────────────────────────────────────────────────────────────────────────
export function useDuelSfx(duel: DuelClientState): void {
  const lastFeedId = useRef(0);
  const selfFiringPrev = useRef(false);
  const lastPhase = useRef<DuelClientState["phase"]>("idle");
  const lastBeepSec = useRef<number>(-1);
  const outcomeFired = useRef(false);
  const bedRunning = useRef(false);

  useEffect(() => {
    bus.bindGestureResume();
  }, []);

  // Start/stop the ambient bed on the duel's active edge (refs, never per-frame).
  useEffect(() => {
    if (duel.active) {
      if (!bedRunning.current) {
        bedRunning.current = true;
        bus.startBed();
      }
    } else {
      if (bedRunning.current) {
        bedRunning.current = false;
        bus.stopBed();
      }
      lastFeedId.current = 0;
      selfFiringPrev.current = false;
      lastPhase.current = "idle";
      lastBeepSec.current = -1;
      outcomeFired.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [duel.active]);

  useEffect(() => {
    if (!duel.active) return;
    const self = duel.role;

    const feed = duel.feed;
    if (feed.length > 0) {
      const newestId = feed[feed.length - 1].id;
      if (newestId !== lastFeedId.current) {
        for (let i = 0; i < feed.length; i++) {
          const ev: DuelFeedEvent = feed[i];
          if (ev.id <= lastFeedId.current) continue;
          handleFeedEvent(ev, self);
        }
        lastFeedId.current = newestId;
      }
    }

    if (self !== "spectator") {
      const sf = duel.fighters[self];
      const firingNow = !!sf && sf.firing && sf.alive;
      if (firingNow && !selfFiringPrev.current) bus.shot();
      selfFiringPrev.current = firingNow;
    } else {
      selfFiringPrev.current = false;
    }

    if (duel.phase === "countdown") {
      const secLeft = Math.ceil(duel.countdownMsLeft / 1000);
      if (secLeft >= 1 && secLeft <= 3 && secLeft !== lastBeepSec.current) {
        lastBeepSec.current = secLeft;
        bus.beep();
      }
    } else {
      lastBeepSec.current = -1;
    }

    if (duel.phase === "live" && lastPhase.current === "countdown") bus.fight();
    if (duel.phase !== lastPhase.current) {
      bus.setBedPhase(duel.phase);
      lastPhase.current = duel.phase;
    }

    if (duel.outcome && !outcomeFired.current) {
      outcomeFired.current = true;
      const win = self === "spectator" ? true : duel.outcome === self;
      bus.outcome(win);
    }
  });
}

function handleFeedEvent(ev: DuelFeedEvent, self: DuelClientState["role"]): void {
  if (ev.kind === "kill") {
    if (ev.attacker === self) bus.kill(true);
    else if (ev.target === self) bus.kill(false);
    return;
  }
  const role = self as DuelRole;
  if (ev.target === role) bus.impact();
  else if (ev.attacker === role) bus.shot();
}
