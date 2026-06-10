// Phase 21: dynamic day/night cycle.
//
// One continuous time-of-day variable `t` in [0, 1):
//   - 0.00  dawn      (sun rising in +X)
//   - 0.25  midday    (sun overhead)
//   - 0.50  sunset    (sun on -X horizon)
//   - 0.75  midnight  (moon overhead)
//   - 1.00  back to dawn
//
// Cycle period defaults to 8 minutes; URL ?fasttime=1 shortens it to 30s for
// quick verification.
//
// SHARED STATE
//   Following the codebase's Sfx pattern: a module-level singleton with a
//   subscribe API for React components and a getter for useFrame readers.
//   Inside the Canvas, the DayNightDriver is the SOLE writer — it ticks
//   the time once per frame and pushes derived values (nightFactor, sky
//   color, sun/moon positions) onto a single shared object that all consumers
//   read directly. This guarantees ONE shared scalar, not per-mesh writes.
//
//   Outside the Canvas (HUD), components subscribe to t-changes throttled to
//   ~10Hz so the indicator pill animates without re-rendering React 60fps.
//
// PERFORMANCE
//   - Sun and moon are real directionalLights — we mutate position/intensity/
//     color in useFrame instead of re-creating them.
//   - Sky background is updated by mutating scene.background (a THREE.Color)
//     in-place; no new color objects per frame.
//   - CityCenter consumes nightFactor from this module via its own
//     TwinkleDriver — multiplies its existing breathing curve.
//
// PAUSE
//   Time.paused freezes the clock at its current moment. The HUD provides a
//   toggle next to the SFX mute button.

import { useEffect, useMemo, useRef, useState } from "react";
import { IS_MOBILE, isVisible, makeThrottle } from "./perf";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { BOARD_SIZE } from "./board";

// ---------------------------------------------------------------------------
// Module singleton.
// ---------------------------------------------------------------------------

const DEFAULT_PERIOD_MS = 8 * 60 * 1000; // 8 minutes
const FAST_PERIOD_MS = 30 * 1000;        // 30 seconds for ?fasttime=1
const LS_PAUSED = "monopoly:dn-paused";

function detectFastTime(): boolean {
  try {
    if (typeof window === "undefined") return false;
    const params = new URLSearchParams(window.location.search);
    return params.get("fasttime") === "1";
  } catch {
    return false;
  }
}

class TimeStore {
  private startMs: number = performance.now();
  private _periodMs: number;
  private _t: number = 0.18; // start in mid-morning
  private _paused: boolean;
  private listeners = new Set<(t: number) => void>();
  private lastNotifyT = -1;

  constructor() {
    this._periodMs = detectFastTime() ? FAST_PERIOD_MS : DEFAULT_PERIOD_MS;
    let paused = false;
    try { paused = localStorage.getItem(LS_PAUSED) === "1"; } catch { /* ignore */ }
    this._paused = paused;
    this.startMs = performance.now() - this._t * this._periodMs;
  }

  get t(): number { return this._t; }
  get paused(): boolean { return this._paused; }
  get periodMs(): number { return this._periodMs; }

  /** Called once per frame from inside the Canvas. */
  tick(nowMs: number) {
    if (this._paused) return;
    const elapsed = nowMs - this.startMs;
    let nt = (elapsed / this._periodMs) % 1;
    if (nt < 0) nt += 1;
    this._t = nt;
    if (Math.abs(nt - this.lastNotifyT) > 0.005) {
      this.lastNotifyT = nt;
      this.listeners.forEach((fn) => fn(nt));
    }
  }

  setPaused(v: boolean) {
    if (v === this._paused) return;
    if (!v) {
      this.startMs = performance.now() - this._t * this._periodMs;
    }
    this._paused = v;
    try { localStorage.setItem(LS_PAUSED, v ? "1" : "0"); } catch { /* ignore */ }
    this.listeners.forEach((fn) => fn(this._t));
  }

  togglePaused() { this.setPaused(!this._paused); }

  subscribe(fn: (t: number) => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }
}

export const Time = new TimeStore();

// Expose for debug — phase 21 verification (browser console).
try {
  if (typeof window !== "undefined") {
    (window as unknown as { __dnTime?: TimeStore }).__dnTime = Time;
  }
} catch { /* ignore */ }

// ---------------------------------------------------------------------------
// Derived helpers — pure functions on t.
// ---------------------------------------------------------------------------

const SKY_KEYS: { t: number; color: string }[] = [
  { t: 0.00, color: "#f5a578" },  // dawn warm
  { t: 0.10, color: "#9bb8db" },  // morning
  { t: 0.25, color: "#6ba9d9" },  // midday
  { t: 0.42, color: "#9bb8db" },  // late afternoon
  { t: 0.50, color: "#b95f3f" },  // sunset
  { t: 0.58, color: "#5a4070" },  // dusk purple
  { t: 0.65, color: "#2a3858" },  // twilight
  { t: 0.80, color: "#0a1228" },  // deep night
  { t: 0.92, color: "#2a3858" },  // pre-dawn
  { t: 1.00, color: "#f5a578" },  // dawn loop
];

const _tmpA = new THREE.Color();
const _tmpB = new THREE.Color();

export function skyColor(t: number, out: THREE.Color): THREE.Color {
  let i = 0;
  for (; i < SKY_KEYS.length - 1; i++) {
    if (t >= SKY_KEYS[i].t && t <= SKY_KEYS[i + 1].t) break;
  }
  const a = SKY_KEYS[i];
  const b = SKY_KEYS[i + 1];
  const u = (t - a.t) / Math.max(1e-6, b.t - a.t);
  _tmpA.set(a.color);
  _tmpB.set(b.color);
  out.copy(_tmpA).lerp(_tmpB, u);
  return out;
}

export function nightFactor(t: number): number {
  if (t < 0.42) return 0;
  if (t < 0.55) return smoothstep(0.42, 0.55, t);
  if (t < 0.90) return 1;
  if (t < 1.00) return 1 - smoothstep(0.90, 1.00, t);
  return 0;
}

function smoothstep(a: number, b: number, x: number): number {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return u * u * (3 - 2 * u);
}

export function sunParams(t: number): { pos: [number, number, number]; color: string; intensity: number; aboveHorizon: boolean } {
  if (t >= 0.5) {
    return { pos: [-10, -3, 0], color: "#000000", intensity: 0, aboveHorizon: false };
  }
  // t in [0, 0.5] -> angle in [0, PI] where 0 = +X, PI/2 = +Y, PI = -X.
  const ang = t * 2 * Math.PI;
  const r = 16;
  const x = Math.cos(ang) * r;
  const y = Math.max(0.4, Math.sin(ang) * 15);
  const z = Math.sin(ang * 0.5) * 5;
  let color: string;
  let intensity: number;
  if (t < 0.25) {
    const u = smoothstep(0, 1, t / 0.25);
    color = lerpHex("#ff9966", "#ffffff", u);
    intensity = lerp(0.4, 1.5, u);
  } else {
    const u = smoothstep(0, 1, (t - 0.25) / 0.25);
    color = lerpHex("#ffffff", "#ff5533", u);
    intensity = lerp(1.5, 0.4, u);
  }
  return { pos: [x, y, z], color, intensity, aboveHorizon: true };
}

export function moonParams(t: number): { pos: [number, number, number]; color: string; intensity: number; visible: boolean } {
  if (t < 0.55 || t > 0.95) {
    return { pos: [0, -3, 0], color: "#b8c8ff", intensity: 0, visible: false };
  }
  const u = (t - 0.55) / 0.40;
  const ang = u * Math.PI;
  const r = 14;
  const x = -Math.cos(ang) * r;
  const y = Math.max(0.4, Math.sin(ang) * 14);
  const z = Math.sin(ang * 0.5) * 3;
  const peak = Math.sin(ang);
  const intensity = 0.4 * peak;
  return { pos: [x, y, z], color: "#b8c8ff", intensity, visible: true };
}

export function ambientParams(t: number): { color: string; intensity: number } {
  const nf = nightFactor(t);
  const color = lerpHex("#fff5e8", "#2a3858", nf);
  const intensity = lerp(0.5, 0.15, nf);
  return { color, intensity };
}

function lerp(a: number, b: number, u: number) { return a + (b - a) * u; }

function lerpHex(aHex: string, bHex: string, u: number): string {
  const a = parseHex(aHex), b = parseHex(bHex);
  const r = Math.round(lerp(a[0], b[0], u));
  const g = Math.round(lerp(a[1], b[1], u));
  const bl = Math.round(lerp(a[2], b[2], u));
  return `#${((1 << 24) | (r << 16) | (g << 8) | bl).toString(16).slice(1)}`;
}

function parseHex(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return [255, 255, 255];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

// ---------------------------------------------------------------------------
// Shared mutable state read by other components.
// ---------------------------------------------------------------------------

export interface DayNightShared {
  nightFactor: number;
  t: number;
}

export const dayNightShared: DayNightShared = { nightFactor: 0, t: 0 };

// ---------------------------------------------------------------------------
// In-Canvas driver — mutates lights + sky + shared state every frame.
// ---------------------------------------------------------------------------

interface DayNightDriverProps {
  sunRef: React.MutableRefObject<THREE.DirectionalLight | null>;
  moonRef: React.MutableRefObject<THREE.DirectionalLight | null>;
  ambientRef: React.MutableRefObject<THREE.AmbientLight | null>;
}

const _skyColor = new THREE.Color();
const _sunColor = new THREE.Color();
const _moonColor = new THREE.Color();
const _ambColor = new THREE.Color();

function DayNightDriver({ sunRef, moonRef, ambientRef }: DayNightDriverProps) {
  const { scene } = useThree();

  useEffect(() => {
    if (!scene.background || !(scene.background instanceof THREE.Color)) {
      scene.background = new THREE.Color("#0a1422");
    }
  }, [scene]);

  // Phase 27: 30Hz cadence — at an 8-minute cycle, t advances by ~7e-6 per
  // 1/60s frame, well below per-pixel discriminability. We still tick the
  // Time singleton every frame so other systems see fresh t/nightFactor; only
  // the heavy color/light writes are throttled.
  // Phase 45 review fix: memoized — a bare call in the component body
  // rebuilt the throttle (resetting its clock) on every re-render.
  const _shouldHeavy = useMemo(() => makeThrottle(33), []);
  useFrame(() => {
    Time.tick(performance.now());
    const t = Time.t;
    dayNightShared.t = t;
    dayNightShared.nightFactor = nightFactor(t);
    if (!_shouldHeavy()) return;

    skyColor(t, _skyColor);
    if (scene.background instanceof THREE.Color) {
      scene.background.copy(_skyColor);
    }

    // Phase 44: distance haze tracks the sky. Slightly darker than the sky
    // so silhouettes sink INTO it instead of washing out. Night pulls the
    // far plane in — the city rim dissolves and the lit board reads like an
    // island under a lamp.
    if (scene.fog && (scene.fog as THREE.Fog).isFog) {
      const fog = scene.fog as THREE.Fog;
      fog.color.copy(_skyColor).multiplyScalar(0.88);
      const nf = dayNightShared.nightFactor;
      fog.near = lerp(32, 25, nf);
      fog.far = lerp(85, 62, nf);
    }

    const sun = sunRef.current;
    if (sun) {
      const sp = sunParams(t);
      sun.position.set(sp.pos[0], sp.pos[1], sp.pos[2]);
      _sunColor.set(sp.color);
      sun.color.copy(_sunColor);
      sun.intensity = sp.intensity;
      sun.visible = sp.aboveHorizon;
    }

    const moon = moonRef.current;
    if (moon) {
      const mp = moonParams(t);
      moon.position.set(mp.pos[0], mp.pos[1], mp.pos[2]);
      _moonColor.set(mp.color);
      moon.color.copy(_moonColor);
      moon.intensity = mp.intensity;
      moon.visible = mp.visible;
    }

    const amb = ambientRef.current;
    if (amb) {
      const ap = ambientParams(t);
      _ambColor.set(ap.color);
      amb.color.copy(_ambColor);
      amb.intensity = ap.intensity;
    }
  });

  return null;
}

// ---------------------------------------------------------------------------
// Stars — drei has a Stars helper but to avoid extra imports we use a small
// inline points cloud at high y, fading in with nightFactor.
// ---------------------------------------------------------------------------

// Phase 44: two-layer star field (was a single 60-point cloud). A dense
// faint layer for depth plus a sparse bright layer that twinkles slowly.
// Still two draw calls, still gated behind nightFactor — negligible cost.
function NightStars() {
  const dimMatRef = useRef<THREE.PointsMaterial>(null!);
  const brightMatRef = useRef<THREE.PointsMaterial>(null!);

  const geoms = useRef<{ dim: THREE.BufferGeometry; bright: THREE.BufferGeometry } | null>(null);
  if (!geoms.current) {
    const make = (n: number) => {
      const g = new THREE.BufferGeometry();
      const pos = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const r = 21 + Math.random() * 6;
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(0.45 + Math.random() * 0.55); // upper hemisphere
        pos[i * 3 + 0] = r * Math.sin(phi) * Math.cos(theta);
        pos[i * 3 + 1] = r * Math.cos(phi);
        pos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
      }
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      return g;
    };
    geoms.current = { dim: make(120), bright: make(36) };
  }

  // Opacity tied to slow-changing nightFactor + a slow twinkle — 5Hz cadence.
  // Phase 45 review fix: memoized (see DayNightDriver).
  const _starsThrottle = useMemo(() => makeThrottle(200), []);
  useFrame(() => {
    if (!_starsThrottle()) return;
    const nf = dayNightShared.nightFactor;
    const tw = 0.8 + 0.2 * Math.sin(performance.now() * 0.0011);
    const dim = dimMatRef.current;
    if (dim) {
      dim.opacity = nf * 0.55;
      dim.visible = nf > 0.05;
    }
    const bright = brightMatRef.current;
    if (bright) {
      bright.opacity = nf * 0.95 * tw;
      bright.visible = nf > 0.05;
    }
  });

  return (
    <>
      <points geometry={geoms.current.dim}>
        <pointsMaterial
          ref={dimMatRef}
          color="#cdd8f5"
          size={0.12}
          sizeAttenuation
          transparent
          opacity={0}
          depthWrite={false}
        />
      </points>
      <points geometry={geoms.current.bright}>
        <pointsMaterial
          ref={brightMatRef}
          color="#f2f6ff"
          size={0.26}
          sizeAttenuation
          transparent
          opacity={0}
          depthWrite={false}
        />
      </points>
    </>
  );
}

// ---------------------------------------------------------------------------
// DayNightLights — drop into Scene in place of the old static lights.
// ---------------------------------------------------------------------------

export function DayNightLights() {
  const sunRef = useRef<THREE.DirectionalLight | null>(null);
  const moonRef = useRef<THREE.DirectionalLight | null>(null);
  const ambientRef = useRef<THREE.AmbientLight | null>(null);

  return (
    <>
      <ambientLight ref={ambientRef} intensity={0.5} color="#fff5e8" />
      <hemisphereLight intensity={0.20} color="#ffe9b8" groundColor="#0a3520" />

      <directionalLight
        ref={sunRef}
        position={[8, 16, 7]}
        intensity={1.45}
        color="#fff2dc"
        castShadow
        shadow-mapSize-width={IS_MOBILE ? 1024 : 2048}
        shadow-mapSize-height={IS_MOBILE ? 1024 : 2048}
        shadow-radius={6}
        shadow-bias={-0.0004}
        shadow-camera-near={1}
        shadow-camera-far={42}
        shadow-camera-left={-(BOARD_SIZE / 2 + 3)}
        shadow-camera-right={BOARD_SIZE / 2 + 3}
        shadow-camera-top={BOARD_SIZE / 2 + 3}
        shadow-camera-bottom={-(BOARD_SIZE / 2 + 3)}
      />

      <directionalLight
        ref={moonRef}
        position={[-8, 12, 0]}
        intensity={0}
        color="#b8c8ff"
      />

      <NightStars />

      <DayNightDriver sunRef={sunRef} moonRef={moonRef} ambientRef={ambientRef} />
    </>
  );
}

// ---------------------------------------------------------------------------
// HUD indicator — pill with sun/moon icon + sky-tinted gradient.
// ---------------------------------------------------------------------------

export function DayNightIndicator() {
  const [t, setT] = useState(Time.t);
  const [paused, setPaused] = useState(Time.paused);

  useEffect(() => {
    return Time.subscribe((nt) => {
      setT(nt);
      setPaused(Time.paused);
    });
  }, []);

  const bgRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!bgRef.current) return;
    const c = new THREE.Color();
    skyColor(t, c);
    const top = `#${c.getHexString()}`;
    const bottomCol = c.clone();
    const hsl = { h: 0, s: 0, l: 0 };
    bottomCol.getHSL(hsl);
    bottomCol.setHSL(hsl.h, hsl.s, Math.max(0, hsl.l - 0.15));
    bgRef.current.style.background = `linear-gradient(135deg, ${top} 0%, #${bottomCol.getHexString()} 100%)`;
  }, [t]);

  const phase =
    t < 0.10 ? "Dawn" :
    t < 0.40 ? "Day" :
    t < 0.55 ? "Sunset" :
    t < 0.92 ? "Night" : "Pre-dawn";

  const isNight = t >= 0.5 && t < 1.0;

  return (
    <button
      className={`daynight-pill ${paused ? "paused" : ""}`}
      onClick={() => Time.togglePaused()}
      title={paused ? `Resume time (${phase})` : `Pause time (${phase})`}
      aria-label={paused ? "Resume day/night cycle" : "Pause day/night cycle"}
    >
      <span className="daynight-pill-bg" ref={bgRef} aria-hidden />
      <span className="daynight-pill-icon" aria-hidden>
        {isNight ? (
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="4" fill="currentColor" />
            <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
          </svg>
        )}
      </span>
      {paused && (
        <span className="daynight-pill-pause" aria-hidden>
          <svg viewBox="0 0 24 24" width="10" height="10" fill="currentColor">
            <rect x="6" y="5" width="4" height="14" rx="1" />
            <rect x="14" y="5" width="4" height="14" rx="1" />
          </svg>
        </span>
      )}
    </button>
  );
}

// reserved for future use; suppresses noUnusedLocals.
void isVisible;
