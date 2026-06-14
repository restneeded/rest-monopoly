// Phase 59: Rent Gulag — procedural PBR texture factory for the Soviet-industrial
// arena overhaul.
//
// ───────────────────────────────────────────────────────────────────────────
// WHY PROCEDURAL (no texture files)
// ───────────────────────────────────────────────────────────────────────────
// The old arena was flat-colored boxes ("looks like a 2-year-old made it"). A
// real look needs weathered concrete, rust, and oily ground — but shipping photo
// PBR maps means more assets to serve, and ANY runtime fetch is a fragility we
// just spent Phase 59 removing (the freeze was partly a no-error-boundary throw
// on a missing/slow asset, and drei's GLTF path even reaches for a gstatic draco
// CDN). So instead we BUILD the maps on a <canvas> at duel-start: value-noise +
// fbm albedo, a height field, and a Sobel-derived normal map. Zero network, zero
// new files, fully theme-controllable, and cheap (a handful of 256–512px canvases
// generated ONCE and cached at module scope, then tiled via RepeatWrapping).
//
// All surfaces share the same generator so the concrete floor, walls, drums and
// crates read as one material family. Colors come from ARENA_PALETTE so the
// art-direction lives in one place (duelArena.ts).
//
// PURITY: imports three only. Imported by duelSetPieces / DuelScene (the lazy
// duel chunk) — never by anything on the landing entry.
// ───────────────────────────────────────────────────────────────────────────

import * as THREE from "three";

// ─────────────────────────────────────────────────────────────────────────────
// SEEDED NOISE (deterministic so a texture looks the same every duel)
// ─────────────────────────────────────────────────────────────────────────────
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A tileable value-noise field sampled into a Float32 grid, then bilinearly
 *  read. Generated on a coarse lattice so it WRAPS (last row/col == first). */
function makeValueNoise(size: number, rng: () => number): (x: number, y: number) => number {
  const grid = size;
  const lat = new Float32Array(grid * grid);
  for (let i = 0; i < lat.length; i++) lat[i] = rng();
  const at = (gx: number, gy: number) => lat[(gy % grid) * grid + (gx % grid)];
  return (x: number, y: number) => {
    // x,y in [0,1) → lattice coords; wraps by construction.
    const fx = x * grid;
    const fy = y * grid;
    const x0 = Math.floor(fx) % grid;
    const y0 = Math.floor(fy) % grid;
    const x1 = (x0 + 1) % grid;
    const y1 = (y0 + 1) % grid;
    const tx = fx - Math.floor(fx);
    const ty = fy - Math.floor(fy);
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);
    const a = at(x0, y0) + sx * (at(x1, y0) - at(x0, y0));
    const b = at(x0, y1) + sx * (at(x1, y1) - at(x0, y1));
    return a + sy * (b - a);
  };
}

/** Fractal sum of value noise (fbm). Octaves on doubling lattices, all wrapping. */
function makeFbm(rng: () => number, octaves = 5): (x: number, y: number) => number {
  const layers: Array<{ n: (x: number, y: number) => number; freq: number; amp: number }> = [];
  let freq = 4;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    layers.push({ n: makeValueNoise(freq, rng), freq, amp });
    norm += amp;
    freq *= 2;
    amp *= 0.5;
  }
  return (x: number, y: number) => {
    let sum = 0;
    for (const l of layers) sum += l.amp * l.n((x * l.freq) % 1 || x * l.freq, (y * l.freq) % 1 || y * l.freq);
    return sum / norm;
  };
}

function makeCanvas(size: number): { c: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d")!;
  return { c, ctx };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

interface RGB {
  r: number;
  g: number;
  b: number;
}
function hexToRgb(hex: string): RGB {
  const h = hex.replace("#", "");
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}
function mixRgb(a: RGB, b: RGB, t: number): RGB {
  return { r: lerp(a.r, b.r, t), g: lerp(a.g, b.g, t), b: lerp(a.b, b.b, t) };
}

// ─────────────────────────────────────────────────────────────────────────────
// HEIGHT → NORMAL (Sobel)
// ─────────────────────────────────────────────────────────────────────────────
/** Build a tangent-space normal map from a grayscale height canvas. `strength`
 *  scales the bump. Output is a fresh canvas wrapping at the edges. */
function heightToNormalTexture(height: HTMLCanvasElement, strength: number): THREE.CanvasTexture {
  const size = height.width;
  const hctx = height.getContext("2d")!;
  const src = hctx.getImageData(0, 0, size, size).data;
  const lum = (x: number, y: number) => {
    const xx = (x + size) % size;
    const yy = (y + size) % size;
    const i = (yy * size + xx) * 4;
    return src[i] / 255; // R channel as height
  };
  const { c, ctx } = makeCanvas(size);
  const out = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Sobel gradient.
      const tl = lum(x - 1, y - 1), t = lum(x, y - 1), tr = lum(x + 1, y - 1);
      const l = lum(x - 1, y), r = lum(x + 1, y);
      const bl = lum(x - 1, y + 1), b = lum(x, y + 1), br = lum(x + 1, y + 1);
      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);
      const nx = -dx * strength;
      const ny = -dy * strength;
      const nz = 1;
      const inv = 1 / Math.hypot(nx, ny, nz);
      const i = (y * size + x) * 4;
      out.data[i] = (nx * inv * 0.5 + 0.5) * 255;
      out.data[i + 1] = (ny * inv * 0.5 + 0.5) * 255;
      out.data[i + 2] = (nz * inv * 0.5 + 0.5) * 255;
      out.data[i + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

function finishColorTexture(c: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}
function finishDataTexture(t: THREE.Texture): THREE.Texture {
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC SHAPE
// ─────────────────────────────────────────────────────────────────────────────
export interface SurfaceMaps {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
}

// Module-scope cache — build each surface ONCE, reuse everywhere.
const _cache = new Map<string, SurfaceMaps>();

// ─────────────────────────────────────────────────────────────────────────────
// CONCRETE — poured, weathered, stained. Floor / walls / bunker.
// ─────────────────────────────────────────────────────────────────────────────
function buildConcrete(opts: {
  base: string;
  dark: string;
  stain: string;
  size?: number;
  cracks?: number;
  seed?: number;
}): SurfaceMaps {
  const size = opts.size ?? 512;
  const rng = mulberry32(opts.seed ?? 1337);
  const fbm = makeFbm(rng, 5);
  const fine = makeFbm(rng, 6);
  const base = hexToRgb(opts.base);
  const dark = hexToRgb(opts.dark);
  const stain = hexToRgb(opts.stain);

  const { c, ctx } = makeCanvas(size);
  const { c: hc, ctx: hctx } = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const himg = hctx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const mottle = fbm(u, v); // big stains
      const grain = fine(u * 2, v * 2); // aggregate speckle
      // Albedo: base concrete, darkened by low-freq mottle, tinted by stains.
      let col = mixRgb(base, dark, Math.pow(mottle, 1.5) * 0.8);
      col = mixRgb(col, stain, Math.max(0, mottle - 0.62) * 1.4);
      // Fine speckle modulates brightness a touch (aggregate).
      const sp = (grain - 0.5) * 26;
      const i = (y * size + x) * 4;
      img.data[i] = col.r + sp;
      img.data[i + 1] = col.g + sp;
      img.data[i + 2] = col.b + sp;
      img.data[i + 3] = 255;
      // Height: aggregate bumps + stains slightly recessed.
      const h = 150 + (grain - 0.5) * 120 - Math.max(0, mottle - 0.6) * 90;
      himg.data[i] = himg.data[i + 1] = himg.data[i + 2] = h;
      himg.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  hctx.putImageData(himg, 0, 0);

  // Cracks: a few dark wandering polylines etched into both albedo and height.
  const cracks = opts.cracks ?? 5;
  for (let k = 0; k < cracks; k++) {
    let px = rng() * size;
    let py = rng() * size;
    let ang = rng() * Math.PI * 2;
    const segs = 18 + Math.floor(rng() * 18);
    ctx.lineCap = "round";
    hctx.lineCap = "round";
    for (let s = 0; s < segs; s++) {
      ang += (rng() - 0.5) * 0.9;
      const nx = px + Math.cos(ang) * 7;
      const ny = py + Math.sin(ang) * 7;
      const w = 0.6 + rng() * 1.6;
      ctx.strokeStyle = `rgba(0,0,0,${0.18 + rng() * 0.22})`;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(nx, ny);
      ctx.stroke();
      hctx.strokeStyle = `rgba(20,20,20,0.8)`; // crack = recessed (dark height)
      hctx.lineWidth = w;
      hctx.beginPath();
      hctx.moveTo(px, py);
      hctx.lineTo(nx, ny);
      hctx.stroke();
      px = nx;
      py = ny;
    }
  }

  // Spalling — chipped patches that expose lighter aggregate (irregular blobs).
  const spall = Math.max(3, Math.round((opts.cracks ?? 5) * 0.6));
  for (let k = 0; k < spall; k++) {
    const sx = rng() * size;
    const sy = rng() * size;
    const r = 6 + rng() * 16;
    ctx.beginPath();
    const pts = 7;
    for (let p = 0; p <= pts; p++) {
      const a = (p / pts) * Math.PI * 2;
      const rr = r * (0.7 + rng() * 0.5);
      const xx = sx + Math.cos(a) * rr;
      const yy = sy + Math.sin(a) * rr;
      if (p === 0) ctx.moveTo(xx, yy);
      else ctx.lineTo(xx, yy);
    }
    ctx.closePath();
    ctx.fillStyle = `rgba(${Math.min(255, base.r + 24)},${Math.min(255, base.g + 22)},${Math.min(255, base.b + 18)},0.5)`;
    ctx.fill();
    hctx.fillStyle = "rgba(195,195,195,0.5)"; // chipped = proud exposed aggregate
    hctx.beginPath();
    hctx.arc(sx, sy, r * 0.8, 0, Math.PI * 2);
    hctx.fill();
  }

  // Oil stains + wet patches — dark blotches that also read GLOSSY (low rough),
  // painted to a wet mask the roughness map samples. This is what makes the floor
  // catch the floodlights as wet sheen.
  const { c: wc, ctx: wctx } = makeCanvas(size);
  wctx.fillStyle = "#000";
  wctx.fillRect(0, 0, size, size);
  const oils = 3 + Math.floor(rng() * 3);
  for (let k = 0; k < oils; k++) {
    const ox = rng() * size;
    const oy = rng() * size;
    const r = 14 + rng() * 30;
    const og = ctx.createRadialGradient(ox, oy, 0, ox, oy, r);
    og.addColorStop(0, "rgba(8,6,5,0.55)");
    og.addColorStop(0.6, "rgba(8,6,5,0.26)");
    og.addColorStop(1, "rgba(8,6,5,0)");
    ctx.fillStyle = og;
    ctx.beginPath();
    ctx.arc(ox, oy, r, 0, Math.PI * 2);
    ctx.fill();
    const wg = wctx.createRadialGradient(ox, oy, 0, ox, oy, r);
    wg.addColorStop(0, "rgba(255,255,255,0.9)");
    wg.addColorStop(0.6, "rgba(255,255,255,0.5)");
    wg.addColorStop(1, "rgba(255,255,255,0)");
    wctx.fillStyle = wg;
    wctx.beginPath();
    wctx.arc(ox, oy, r, 0, Math.PI * 2);
    wctx.fill();
  }

  // Roughness: off the height (rough concrete), driven GLOSSY where the wet mask
  // says oil/water sits.
  const { c: rc, ctx: rctx } = makeCanvas(size);
  const hdata = hctx.getImageData(0, 0, size, size).data;
  const wdata = wctx.getImageData(0, 0, size, size).data;
  const rimg = rctx.createImageData(size, size);
  for (let i = 0; i < rimg.data.length; i += 4) {
    const h = hdata[i] / 255;
    const wet = wdata[i] / 255;
    const dry = 200 + (1 - h) * 45; // 0.78–0.96
    const rough = dry * (1 - wet) + 55 * wet; // wet → ~0.22 (glossy sheen)
    rimg.data[i] = rimg.data[i + 1] = rimg.data[i + 2] = rough;
    rimg.data[i + 3] = 255;
  }
  rctx.putImageData(rimg, 0, 0);
  void wc;

  return {
    map: finishColorTexture(c),
    normalMap: finishDataTexture(heightToNormalTexture(hc, 2.2)),
    roughnessMap: finishDataTexture((() => {
      const t = new THREE.CanvasTexture(rc);
      t.colorSpace = THREE.NoColorSpace;
      return t;
    })()),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// RUSTED STEEL — faded industrial paint eaten by rust. Drums / crates / towers.
// ─────────────────────────────────────────────────────────────────────────────
function buildRustedSteel(opts: {
  paint: string;
  rust: string;
  rustDark: string;
  size?: number;
  seed?: number;
}): SurfaceMaps {
  const size = opts.size ?? 512;
  const rng = mulberry32(opts.seed ?? 7);
  const fbm = makeFbm(rng, 5);
  const streak = makeFbm(rng, 4);
  const paint = hexToRgb(opts.paint);
  const rust = hexToRgb(opts.rust);
  const rustDark = hexToRgb(opts.rustDark);

  const { c, ctx } = makeCanvas(size);
  const { c: hc, ctx: hctx } = makeCanvas(size);
  const { c: rc, ctx: rctx } = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const himg = hctx.createImageData(size, size);
  const rimg = rctx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      // Vertical streaking: rust runs down. Bias the rust field with vertical fbm.
      const run = streak(u, v * 0.25);
      const rustAmt = Math.min(1, Math.max(0, fbm(u, v) * 0.7 + run * 0.6 - 0.35) * 1.6);
      let col = paint;
      col = mixRgb(col, rust, Math.min(1, rustAmt * 1.1));
      col = mixRgb(col, rustDark, Math.max(0, rustAmt - 0.7) * 1.5);
      // Subtle paint sheen variation where there's no rust.
      const sheen = (fbm(u * 3, v * 3) - 0.5) * 18 * (1 - rustAmt);
      const i = (y * size + x) * 4;
      img.data[i] = col.r + sheen;
      img.data[i + 1] = col.g + sheen;
      img.data[i + 2] = col.b + sheen;
      img.data[i + 3] = 255;
      // Height: rust pits/flakes raise micro-relief; paint is flat.
      const h = 140 + (fbm(u * 4, v * 4) - 0.5) * 70 * rustAmt;
      himg.data[i] = himg.data[i + 1] = himg.data[i + 2] = h;
      himg.data[i + 3] = 255;
      // Roughness: rust very rough (~0.95), paint semi-gloss (~0.45).
      const rough = lerp(115, 245, rustAmt);
      rimg.data[i] = rimg.data[i + 1] = rimg.data[i + 2] = rough;
      rimg.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  hctx.putImageData(himg, 0, 0);
  rctx.putImageData(rimg, 0, 0);

  return {
    map: finishColorTexture(c),
    normalMap: finishDataTexture(heightToNormalTexture(hc, 1.6)),
    roughnessMap: finishDataTexture((() => {
      const t = new THREE.CanvasTexture(rc);
      t.colorSpace = THREE.NoColorSpace;
      return t;
    })()),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC GETTERS (cached) — colors pulled from the palette by the caller.
// ─────────────────────────────────────────────────────────────────────────────
export function concreteMaps(palette: { base: string; dark: string; stain: string }): SurfaceMaps {
  const key = `concrete:${palette.base}:${palette.dark}:${palette.stain}`;
  let m = _cache.get(key);
  if (!m) {
    m = buildConcrete({ base: palette.base, dark: palette.dark, stain: palette.stain, size: 256, cracks: 6, seed: 4241 });
    _cache.set(key, m);
  }
  return m;
}

/** Darker, oilier ground variant of concrete (more stain, more cracks). */
export function groundMaps(palette: { base: string; dark: string; stain: string }): SurfaceMaps {
  const key = `ground:${palette.base}:${palette.dark}:${palette.stain}`;
  let m = _cache.get(key);
  if (!m) {
    m = buildConcrete({ base: palette.base, dark: palette.dark, stain: palette.stain, size: 256, cracks: 11, seed: 99173 });
    _cache.set(key, m);
  }
  return m;
}

export function rustedSteelMaps(palette: { paint: string; rust: string; rustDark: string }): SurfaceMaps {
  const key = `rust:${palette.paint}:${palette.rust}:${palette.rustDark}`;
  let m = _cache.get(key);
  if (!m) {
    m = buildRustedSteel({ paint: palette.paint, rust: palette.rust, rustDark: palette.rustDark, size: 256, seed: 5519 });
    _cache.set(key, m);
  }
  return m;
}

/** Clone a SurfaceMaps' textures with an independent repeat (so one surface can
 *  tile 1× and another 6× off the same cached source without clobbering it). */
export function withRepeat(maps: SurfaceMaps, rx: number, ry: number): SurfaceMaps {
  const clone = (t: THREE.Texture): THREE.Texture => {
    const n = t.clone();
    n.wrapS = n.wrapT = THREE.RepeatWrapping;
    n.repeat.set(rx, ry);
    n.needsUpdate = true;
    return n;
  };
  return { map: clone(maps.map), normalMap: clone(maps.normalMap), roughnessMap: clone(maps.roughnessMap) };
}

/** Dispose every cached texture (call when the duel module unmounts if desired;
 *  optional — the GPU cost is small and a duel re-uses the same maps). */
export function disposeDuelTextures(): void {
  for (const m of _cache.values()) {
    m.map.dispose();
    m.normalMap.dispose();
    m.roughnessMap.dispose();
  }
  _cache.clear();
}
