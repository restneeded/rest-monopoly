// Phase 45: procedural photoreal felt for the board surface.
//
// Replaces the static /art/pattern-felt.png with a generated 512x512
// tileable canvas texture: a base casino-green fill, very subtle
// large-scale mottling (soft radial blobs), and thousands of 1px fiber
// strokes in a few green tones around #1a5e2f. Every primitive is drawn
// with wrap-around duplicates whenever it crosses a canvas edge, so the
// texture tiles seamlessly at repeat(2,2).
//
// Generated lazily exactly once and cached module-level — remounts and
// HMR reuse the same GPU texture instead of re-painting.

import * as THREE from "three";

const SIZE = 512;

// Palette: small steps around the base felt green (#1a5e2f).
const BASE = "#1a5e2f";
const FIBER_DARK = "#124b24";
const FIBER_LIGHT = "#2e7d46";
const FIBER_SHEEN = "#3f9458";
const MOTTLE_LIGHT = "#27753f";
const MOTTLE_DARK = "#114322";

let cached: THREE.CanvasTexture | null = null;

export function makeFeltTexture(): THREE.CanvasTexture {
  if (cached) return cached;

  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = BASE;
  ctx.fillRect(0, 0, SIZE, SIZE);

  drawMottling(ctx);
  drawFibers(ctx);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  cached = tex;
  return tex;
}

/**
 * Wrap-around offsets for a primitive spanning [lo, hi] on one axis: always
 * draw at 0, plus a +/-SIZE duplicate when the span crosses a canvas edge.
 */
function wrapOffsets(lo: number, hi: number): number[] {
  const out = [0];
  if (lo < 0) out.push(SIZE);
  if (hi > SIZE) out.push(-SIZE);
  return out;
}

function hexToRgba(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 0xff},${(n >> 8) & 0xff},${n & 0xff},${alpha})`;
}

// Large-scale mottling: a few dozen big, very faint radial blobs that break
// up the flat fill the way pressed felt catches light unevenly. Gradient
// fades to the SAME color at alpha 0 (not transparent black) so the falloff
// doesn't darken mid-ramp.
function drawMottling(ctx: CanvasRenderingContext2D) {
  for (let i = 0; i < 34; i++) {
    const cx = Math.random() * SIZE;
    const cy = Math.random() * SIZE;
    const r = 50 + Math.random() * 100;
    const color = i % 2 === 0 ? MOTTLE_LIGHT : MOTTLE_DARK;
    const alpha = 0.03 + Math.random() * 0.04;
    for (const ox of wrapOffsets(cx - r, cx + r)) {
      for (const oy of wrapOffsets(cy - r, cy + r)) {
        const x = cx + ox;
        const y = cy + oy;
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, hexToRgba(color, alpha));
        g.addColorStop(1, hexToRgba(color, 0));
        ctx.fillStyle = g;
        ctx.fillRect(x - r, y - r, r * 2, r * 2);
      }
    }
  }
}

// Fine fiber pass: thousands of short 1px strokes at random orientations.
// Batched into a handful of (tone, alpha) buckets so each bucket is a single
// path + stroke() call — one-time generation stays in the low tens of ms.
function drawFibers(ctx: CanvasRenderingContext2D) {
  ctx.lineWidth = 1;
  ctx.lineCap = "round";
  const batches: { color: string; alpha: number; count: number }[] = [
    { color: FIBER_DARK, alpha: 0.18, count: 2600 },
    { color: FIBER_DARK, alpha: 0.1, count: 1400 },
    { color: FIBER_LIGHT, alpha: 0.16, count: 2600 },
    { color: FIBER_LIGHT, alpha: 0.09, count: 1400 },
    { color: FIBER_SHEEN, alpha: 0.12, count: 700 },
  ];
  for (const b of batches) {
    ctx.strokeStyle = b.color;
    ctx.globalAlpha = b.alpha;
    ctx.beginPath();
    for (let i = 0; i < b.count; i++) {
      const x = Math.random() * SIZE;
      const y = Math.random() * SIZE;
      const ang = Math.random() * Math.PI * 2;
      const len = 2.5 + Math.random() * 4;
      const dx = Math.cos(ang) * len;
      const dy = Math.sin(ang) * len;
      for (const ox of wrapOffsets(Math.min(x, x + dx), Math.max(x, x + dx))) {
        for (const oy of wrapOffsets(Math.min(y, y + dy), Math.max(y, y + dy))) {
          ctx.moveTo(x + ox, y + oy);
          ctx.lineTo(x + dx + ox, y + dy + oy);
        }
      }
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}
