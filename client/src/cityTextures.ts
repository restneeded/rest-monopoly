// Phase 47: canvas-generated city textures + the muted city palette.
//
// Split out of CityCenter.tsx so the texture painters live apart from scene
// layout. Everything here is module-level and LAZY: canvases are painted
// once on first use and cached forever — zero per-frame cost, zero work at
// import time (important: this module is imported by the landing bundle's
// dependency graph, so nothing here may touch document until called).
//
// DETERMINISM: all "random" facade detail (lit windows, per-floor warmth
// variance, vacant floors) is drawn from a seeded mulberry32 stream, so
// every client paints pixel-identical facades and every player sees the
// same city. CityCenter reuses the same PRNG for per-building tint and
// rooftop-prop assignment.
//
// TINTING MODEL: the three facade variants are painted on a NEAR-WHITE wall
// so a building's personality comes from MeshStandardMaterial.color, which
// multiplies the albedo. That lets ~20 buildings share 3 texture pairs and
// a dozen materials instead of one canvas pair per palette entry.

import * as THREE from "three";
import { COLOR_GROUP_HEX } from "./board";
import type { ColorGroup } from "./board";

// ---------------------------------------------------------------------------
// Seeded PRNG
// ---------------------------------------------------------------------------

/** Phase 47: tiny deterministic PRNG (mulberry32). Same seed → same stream
 *  on every client, which is what keeps the city identical for all players. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Muted city palette — derived from the 8 Monopoly group colors.
// ---------------------------------------------------------------------------

/** Extract the HSL hue (0–360) of a #rrggbb color. */
function hueOf(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 0xff) / 255;
  const g = ((n >> 8) & 0xff) / 255;
  const b = (n & 0xff) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  const to = (v: number) => Math.round((v + m) * 255).toString(16).padStart(2, "0");
  return `#${to(r)}${to(g)}${to(b)}`;
}

// Phase 47: curated saturation/lightness targets per group. Each tint keeps
// its group's HUE (pulled live from COLOR_GROUP_HEX) but is desaturated to
// masonry midtones — brick red, brownstone, slate, sage — so the city stays
// sophisticated against the green felt and gold trim instead of reading as
// saturated toy blocks.
const GROUP_MUTE: Array<[ColorGroup, number, number]> = [
  ["brown",      0.30, 0.42], // → brownstone
  ["light-blue", 0.25, 0.58], // → slate sky
  ["pink",       0.22, 0.52], // → dusty mauve
  ["orange",     0.35, 0.50], // → terracotta
  ["red",        0.30, 0.44], // → brick red
  ["yellow",     0.24, 0.56], // → sandstone
  ["green",      0.18, 0.48], // → sage green
  ["blue",       0.26, 0.46], // → harbor slate
];

/** Phase 47: the 8 muted building tints, in Monopoly group order. */
export const CITY_TINTS: string[] = GROUP_MUTE.map(([g, s, l]) =>
  hslToHex(hueOf(COLOR_GROUP_HEX[g]), s, l),
);

/** Index of the sandstone (muted yellow-group) tint — landmark buildings pin
 *  to this so the centerpiece skyscraper always reads stately cream-stone. */
export const TINT_SANDSTONE = 5;

// ---------------------------------------------------------------------------
// Facade textures — three neutral window-grid variants shared by all
// buildings. Albedo walls are near-white (tinted later via material.color);
// the emissive mask carries the lit-window glow with per-window amplitude
// baked into the pixel values.
// ---------------------------------------------------------------------------

export interface CityFacadeTextures {
  albedo: THREE.CanvasTexture;
  emissive: THREE.CanvasTexture;
}

interface FacadeSpec {
  /** Window grid columns. */
  cols: number;
  /** Window grid rows. */
  rows: number;
  /** Lit-window probability (0–1). */
  litChance: number;
  /** Heavier street-level grime in the lower quarter. */
  weathered: boolean;
  /** Paint a stone-band cornice every N storeys. 0 disables. */
  cornicesEvery: number;
}

const TEX_W = 256;
const TEX_H = 512;

// Near-white wall — the per-building tint multiplies this, so keep it bright
// and only slightly warm to avoid skewing the palette hues.
const WALL = "#e6e2da";

function shade(hex: string, amt: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  let r = (n >> 16) & 0xff, g = (n >> 8) & 0xff, b = n & 0xff;
  r = Math.max(0, Math.min(255, Math.round(r * (1 + amt))));
  g = Math.max(0, Math.min(255, Math.round(g * (1 + amt))));
  b = Math.max(0, Math.min(255, Math.round(b * (1 + amt))));
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

// Nudge a hex color warm (+) or cool (-) by `delta` channel units. Used for
// floor-by-floor lamp variance so windows don't read as identical bulbs.
function tintWarm(hex: string, delta: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  let r = (n >> 16) & 0xff, g = (n >> 8) & 0xff, b = n & 0xff;
  r = Math.max(0, Math.min(255, r + delta));
  b = Math.max(0, Math.min(255, b - delta));
  g = Math.max(0, Math.min(255, g + Math.round(delta * 0.3)));
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

// Emissive painters encode per-window amplitude in the texture itself (the
// material-level emissiveIntensity drives a whole building uniformly).
function scaleEmissive(hex: string, amp: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  let r = (n >> 16) & 0xff, g = (n >> 8) & 0xff, b = n & 0xff;
  r = Math.max(0, Math.min(255, Math.round(r * amp)));
  g = Math.max(0, Math.min(255, Math.round(g * amp)));
  b = Math.max(0, Math.min(255, Math.round(b * amp)));
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

function paintFacade(spec: FacadeSpec, rng: () => number): CityFacadeTextures {
  const albedoCanvas = document.createElement("canvas");
  albedoCanvas.width = TEX_W;
  albedoCanvas.height = TEX_H;
  const emissiveCanvas = document.createElement("canvas");
  emissiveCanvas.width = TEX_W;
  emissiveCanvas.height = TEX_H;

  const a = albedoCanvas.getContext("2d")!;
  const e = emissiveCanvas.getContext("2d")!;

  // Vertical wall gradient — sun-bleached top, grimy base (Phase 31 look,
  // re-painted in neutral so the tint multiply keeps the weathering).
  const grad = a.createLinearGradient(0, 0, 0, TEX_H);
  grad.addColorStop(0, shade(WALL, +0.05));
  grad.addColorStop(0.4, WALL);
  grad.addColorStop(0.85, shade(WALL, -0.10));
  grad.addColorStop(1, shade(WALL, spec.weathered ? -0.28 : -0.18));
  a.fillStyle = grad;
  a.fillRect(0, 0, TEX_W, TEX_H);

  // Emissive starts black.
  e.fillStyle = "#000000";
  e.fillRect(0, 0, TEX_W, TEX_H);

  // Horizontal trim bands every ~80 px (storey breaks).
  a.fillStyle = shade(WALL, -0.16);
  for (let y = 60; y < TEX_H - 30; y += 80) {
    a.fillRect(0, y, TEX_W, 4);
  }

  // Window grid.
  const padX = 16;
  const padTop = 30;
  const padBottom = 50;
  const gridW = TEX_W - padX * 2;
  const gridH = TEX_H - padTop - padBottom;
  const cellW = gridW / spec.cols;
  const cellH = gridH / spec.rows;
  const winW = cellW * 0.55;
  const winH = cellH * 0.62;
  const windowLit = "#ffd966";
  const windowDark = "#1c2126"; // cold dark glass — day-time look

  for (let r = 0; r < spec.rows; r++) {
    // Per-floor "interior temperature" — some floors skew warm
    // (incandescent), some cool (LED office); brightness varies too.
    const floorWarm = (rng() - 0.5) * 28;          // -14..+14 hue tilt
    const floorBrightness = 0.78 + rng() * 0.32;   // 0.78..1.10
    // 8% of floors are entirely dark (everyone's away).
    const wholeFloorDark = rng() < 0.08;

    for (let c = 0; c < spec.cols; c++) {
      const x = padX + c * cellW + (cellW - winW) / 2;
      const y = padTop + r * cellH + (cellH - winH) / 2;
      const lit = !wholeFloorDark && rng() < spec.litChance;
      const winAmp = floorBrightness * (0.85 + rng() * 0.30); // 0.66..1.43
      const winTinted = tintWarm(windowLit, floorWarm + (rng() - 0.5) * 16);
      // Albedo: dark glass when off, dimmed warm pane when on — by day the
      // grid reads as glass either way; at night the emissive mask takes over.
      a.fillStyle = lit ? shade(winTinted, -0.55) : windowDark;
      a.fillRect(x, y, winW, winH);
      // Subtle frame.
      a.strokeStyle = "rgba(0,0,0,0.40)";
      a.lineWidth = 1;
      a.strokeRect(x + 0.5, y + 0.5, winW - 1, winH - 1);
      // Glass mullions — three thin vertical bars + sash bar.
      a.fillStyle = "rgba(0,0,0,0.32)";
      a.fillRect(x + winW * 0.34, y, 0.8, winH); // left mullion
      a.fillRect(x + winW * 0.66, y, 0.8, winH); // right mullion
      a.fillRect(x, y + winH * 0.42, winW, 0.8); // sash bar
      // Inner highlight — top-left glass shimmer (very subtle).
      a.fillStyle = "rgba(255,255,255,0.07)";
      a.fillRect(x + 1, y + 1, winW * 0.30, winH * 0.30);
      // Emissive: only lit windows; glow scales with the per-floor amp.
      if (lit) {
        e.fillStyle = scaleEmissive(winTinted, winAmp);
        e.fillRect(x, y, winW, winH);
      }
    }
  }

  // Stone-band cornices every N storeys — two-tone (highlight over shadow).
  if (spec.cornicesEvery > 0) {
    for (let r = spec.cornicesEvery; r < spec.rows; r += spec.cornicesEvery) {
      const y = padTop + r * cellH - 4;
      a.fillStyle = shade(WALL, -0.22);
      a.fillRect(0, y, TEX_W, 2);
      a.fillStyle = shade(WALL, +0.08);
      a.fillRect(0, y - 2, TEX_W, 1);
    }
  }

  // Street-level grime — soft dark gradient hugging the texture bottom.
  if (spec.weathered) {
    const grime = a.createLinearGradient(0, TEX_H * 0.70, 0, TEX_H);
    grime.addColorStop(0, "rgba(0,0,0,0)");
    grime.addColorStop(1, "rgba(0,0,0,0.32)");
    a.fillStyle = grime;
    a.fillRect(0, 0, TEX_W, TEX_H);
  }

  const albedo = new THREE.CanvasTexture(albedoCanvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.anisotropy = 4;
  albedo.needsUpdate = true;

  const emissive = new THREE.CanvasTexture(emissiveCanvas);
  emissive.colorSpace = THREE.SRGBColorSpace;
  emissive.anisotropy = 4;
  emissive.needsUpdate = true;

  return { albedo, emissive };
}

let _facades: CityFacadeTextures[] | null = null;

/** Phase 47: the three shared facade variants —
 *  [0] tall 4×14 grid, [1] mid 3×7 grid, [2] low 2×4 grid. */
export function getCityFacades(): CityFacadeTextures[] {
  if (_facades) return _facades;
  // One seeded stream across all three paints → identical on every client.
  const rng = mulberry32(0x47c17f);
  _facades = [
    paintFacade({ cols: 4, rows: 14, litChance: 0.62, weathered: true, cornicesEvery: 4 }, rng),
    paintFacade({ cols: 3, rows: 7, litChance: 0.58, weathered: true, cornicesEvery: 3 }, rng),
    paintFacade({ cols: 2, rows: 4, litChance: 0.52, weathered: false, cornicesEvery: 0 }, rng),
  ];
  return _facades;
}

// ---------------------------------------------------------------------------
// Center-plaza MONOPOLY emblem — gold embossed serif lettering on a
// transparent canvas. CityCenter lays it flat at the board's dead center.
// ---------------------------------------------------------------------------

let _emblemTex: THREE.CanvasTexture | null = null;

/** Phase 47: 1024×256 transparent canvas, "MONOPOLY" in Cinzel with a gold
 *  gradient fill, dark outline, and baked emboss (shadow down-right +
 *  highlight up-left). */
export function getEmblemTexture(): THREE.CanvasTexture {
  if (_emblemTex) return _emblemTex;
  const W = 1024;
  const H = 256;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d")!;
  // Background stays transparent — only the lettering is painted.

  const TEXT = "MONOPOLY";
  const FAMILY = '"Cinzel", "Times New Roman", serif';
  // Wide tracking where the engine supports it (no-op elsewhere).
  (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = "10px";

  // Auto-shrink to fit with side margins (Cinzel metrics vary by fallback).
  let size = 168;
  for (; size > 80; size -= 6) {
    ctx.font = `700 ${size}px ${FAMILY}`;
    if (ctx.measureText(TEXT).width <= W - 90) break;
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const cx = W / 2;
  const cy = H / 2 + 6;

  // 1. Emboss shadow — dark stamped copy offset down-right.
  ctx.fillStyle = "rgba(16, 10, 2, 0.60)";
  ctx.fillText(TEXT, cx + 3, cy + 5);
  // 2. Emboss highlight — pale copy offset up-left (catches the key light).
  ctx.fillStyle = "rgba(255, 241, 196, 0.40)";
  ctx.fillText(TEXT, cx - 2, cy - 3);
  // 3. Main fill — vertical gold gradient with a darker metallic band.
  const g = ctx.createLinearGradient(0, cy - size * 0.55, 0, cy + size * 0.55);
  g.addColorStop(0.0, "#f4d465");
  g.addColorStop(0.45, "#d4af37");
  g.addColorStop(0.62, "#b8902c");
  g.addColorStop(1.0, "#d4af37");
  ctx.fillStyle = g;
  ctx.fillText(TEXT, cx, cy);
  // 4. Thin dark outline keeps glyph edges crisp against the felt.
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = "rgba(58, 42, 8, 0.85)";
  ctx.strokeText(TEXT, cx, cy);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  _emblemTex = tex;
  return tex;
}
