// Phase 17: textured-tile rendering pipeline.
//
// Phase 45: beveled-edge illusion + material finish. Every tile canvas now
// receives a shared applyTileFinish() pass — mitered bevel strokes (light
// top/left, dark bottom/right), a light+dark paper-grain speckle, and a faint
// diagonal lacquer sheen — drawn after the tile art and under the outer
// border, so faces read as embossed card stock instead of flat vector fills.
// Canvas dimensions, layout math, fonts and the color-band system are
// untouched.
//
// Each tile's TOP face uses a high-resolution canvas-rendered texture instead
// of drei <Text> floating above the surface. Canvas pixel space is much
// crisper than 3D-text geometry at the typical viewing distance + angle, and
// orientation per side becomes a simple `rotation.y` on the box mesh instead
// of a tangle of inner-facing rotations.
//
// Canonical canvas layout for ALL tiles:
//   - Top edge of canvas == OUTER edge of tile (matches phase-11/12 convention
//     where the color band sits along the outer edge of the tile).
//   - Letter tops point toward the OUTER edge.
//   - Drawing functions never need to know which side of the board the tile
//     is on. Per-side rotation lives in Board.tsx.
//
// Cache: textures are built lazily and memoised by tile.index. They live on
// the GPU once uploaded and never need to be regenerated unless the tile
// catalog itself changes.

import * as THREE from "three";
import {
  COLOR_GROUP_HEX,
  type Tile,
} from "./board";

// Side tile aspect = sideW / sideD = 0.889 / 1.5 ≈ 0.593.
// Use 512×864 (= 0.593) for crisp text along both axes.
const SIDE_W = 512;
const SIDE_H = 864;
const CORNER_PX = 768;

// Cream paper background and accent colors.
const CREAM = "#f5e8d0";
const PAPER_SHADOW = "rgba(0,0,0,0.04)";
const TEXT_DARK = "#1a1a1a";
const TEXT_PRICE = "#5a5a5a";
const BORDER = "#1a1a1a";

const CHANCE_BG = "#f7941d";
const CC_BG = "#0072bb";
const RAILROAD_BLACK = "#111111";

// font stacks: Cinzel is loaded as a web font in the app's CSS, falls back to
// a generic serif for canvas glyph rendering.
const SERIF = '"Cinzel", "Times New Roman", serif';
const SANS = '"Inter", "Helvetica Neue", Arial, sans-serif';

const cache = new Map<number, THREE.CanvasTexture>();

export function makeTileTexture(tile: Tile): THREE.CanvasTexture {
  const cached = cache.get(tile.index);
  if (cached) return cached;
  const tex = build(tile);
  cache.set(tile.index, tex);
  return tex;
}

/** Test-only / hot-reload helper. */
export function clearTileTextureCache(): void {
  for (const t of cache.values()) t.dispose();
  cache.clear();
}

function build(tile: Tile): THREE.CanvasTexture {
  const isCorner =
    tile.kind === "go" || tile.kind === "jail" || tile.kind === "free-parking" || tile.kind === "go-to-jail";
  const w = isCorner ? CORNER_PX : SIDE_W;
  const h = isCorner ? CORNER_PX : SIDE_H;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  switch (tile.kind) {
    case "property": drawProperty(ctx, w, h, tile); break;
    case "railroad": drawRailroad(ctx, w, h, tile); break;
    case "utility": drawUtility(ctx, w, h, tile); break;
    case "tax": drawTax(ctx, w, h, tile); break;
    case "chance": drawChance(ctx, w, h); break;
    case "community-chest": drawCC(ctx, w, h); break;
    case "go": drawGo(ctx, w, h); break;
    case "jail": drawJail(ctx, w, h); break;
    case "free-parking": drawFreeParking(ctx, w, h); break;
    case "go-to-jail": drawGoToJail(ctx, w, h); break;
  }

  // Phase 45: shared finish pass (bevel, grain, sheen) over every tile kind,
  // applied before the border so the frame stays crisp on top.
  applyTileFinish(ctx, w, h);

  // Outer thin border on every tile, drawn last so it's always visible.
  drawBorder(ctx, w, h);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 16;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

// ---------- shared building blocks ----------

function fillCream(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = CREAM;
  ctx.fillRect(0, 0, w, h);
}

function drawPaperNoise(ctx: CanvasRenderingContext2D, w: number, h: number) {
  // Subtle speckle: small dark dots scattered to suggest paper grain.
  ctx.save();
  ctx.globalAlpha = 0.05;
  ctx.fillStyle = "#000";
  for (let i = 0; i < Math.floor((w * h) / 1100); i++) {
    const x = Math.random() * w;
    const y = Math.random() * h;
    const r = Math.random() * 1.4;
    ctx.fillRect(x, y, r, r);
  }
  ctx.restore();
  // Faint diagonal stripe wash to break flat fill.
  ctx.save();
  ctx.globalAlpha = 0.025;
  ctx.fillStyle = "#000";
  for (let y = -h; y < h * 2; y += 8) {
    ctx.fillRect(0, y, w, 1);
  }
  ctx.restore();
}

function drawBorder(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.save();
  ctx.strokeStyle = BORDER;
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, w - 4, h - 4);
  ctx.restore();
}

/**
 * Phase 45: beveled-edge illusion + material richness, drawn over the
 * finished tile art but UNDER drawBorder. Three cheap passes (no per-pixel
 * loops; a few hundred fillRects total, well under the 5ms/tile budget):
 *   1. Mitered bevel: light top/left edges, dark bottom/right edges. The
 *      trapezoids run to the canvas edge; drawBorder repaints the outer 4px
 *      afterwards, leaving a ~6px visible chamfer inside the frame.
 *   2. Paper grain: light + dark 1px speckles at ~2.5% alpha so flat fills
 *      (chance orange, chest blue, color bands) read as printed card stock.
 *   3. Lacquer sheen: faint white diagonal wash, top-left fading by center.
 */
function applyTileFinish(ctx: CanvasRenderingContext2D, w: number, h: number) {
  // Phase 47: deepened — the live audit still read tiles as flat. Wider
  // chamfer (10→16px, ~12px visible inside the border) and stronger
  // light/shadow contrast so the relief survives ACES tone mapping and the
  // ~17-unit camera distance.
  const b = 16; // bevel depth from canvas edge; 4px is later hidden by border
  ctx.save();

  // 1. Bevel — trapezoids with mitered 45° corners so the edges meet cleanly.
  ctx.fillStyle = "rgba(255,255,255,0.20)";
  ctx.beginPath(); // top highlight
  ctx.moveTo(0, 0);
  ctx.lineTo(w, 0);
  ctx.lineTo(w - b, b);
  ctx.lineTo(b, b);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath(); // left highlight
  ctx.moveTo(0, 0);
  ctx.lineTo(b, b);
  ctx.lineTo(b, h - b);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "rgba(0,0,0,0.34)";
  ctx.beginPath(); // bottom shadow
  ctx.moveTo(0, h);
  ctx.lineTo(b, h - b);
  ctx.lineTo(w - b, h - b);
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath(); // right shadow
  ctx.moveTo(w, 0);
  ctx.lineTo(w, h);
  ctx.lineTo(w - b, h - b);
  ctx.lineTo(w - b, b);
  ctx.closePath();
  ctx.fill();

  // 2. Paper grain — count scales mildly with canvas area (~290 dots on side
  // tiles, ~390 on corners). Two loops keep fillStyle state changes to two.
  const speckles = Math.floor((w * h) / 3000); // per tone
  ctx.globalAlpha = 0.025;
  ctx.fillStyle = "#fff";
  for (let i = 0; i < speckles; i++) {
    // occasional 2px vertical fleck breaks up the dot pattern
    ctx.fillRect(Math.random() * w, Math.random() * h, 1, Math.random() < 0.3 ? 2 : 1);
  }
  ctx.fillStyle = "#000";
  for (let i = 0; i < speckles; i++) {
    ctx.fillRect(Math.random() * w, Math.random() * h, 1, Math.random() < 0.3 ? 2 : 1);
  }
  ctx.globalAlpha = 1;

  // 3. Sheen — lacquered-card diagonal gloss, gone by the canvas center.
  const sheen = ctx.createLinearGradient(0, 0, w * 0.5, h * 0.5);
  sheen.addColorStop(0, "rgba(255,255,255,0.04)");
  sheen.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, w, h);

  ctx.restore();
}

/** Auto-shrink helper: returns a font size that fits `text` within maxWidth. */
function fitFont(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  startSize: number,
  minSize: number,
  weight: string,
  family: string,
): number {
  let size = startSize;
  while (size > minSize) {
    ctx.font = `${weight} ${size}px ${family}`;
    if (ctx.measureText(text).width <= maxWidth) return size;
    size -= 4;
  }
  ctx.font = `${weight} ${minSize}px ${family}`;
  return minSize;
}

/** Draw a horizontally-centered string with auto-shrink. Returns the px height used. */
function drawCenteredFit(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  cy: number,
  maxWidth: number,
  startSize: number,
  minSize: number,
  weight: string,
  family: string,
  color: string,
) {
  const size = fitFont(ctx, text, maxWidth, startSize, minSize, weight, family);
  ctx.font = `${weight} ${size}px ${family}`;
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, cx, cy);
  return size;
}

/**
 * Wrap a name into 1-2 lines, auto-shrinking until it fits, and draw it
 * centered around (cx, cy) vertically.
 */
function drawNameWrapped(
  ctx: CanvasRenderingContext2D,
  name: string,
  cx: number,
  cy: number,
  maxWidth: number,
  startSize: number,
  minSize: number,
  color: string,
) {
  // Try single-line first at progressively smaller sizes until it fits.
  let size = startSize;
  ctx.font = `bold ${size}px ${SERIF}`;
  if (ctx.measureText(name).width <= maxWidth) {
    drawCenteredFit(ctx, name, cx, cy, maxWidth, startSize, minSize, "bold", SERIF, color);
    return;
  }
  // Try splitting on the last space.
  const lastSpace = name.lastIndexOf(" ");
  const dotSpace = name.indexOf(". ");
  let line1 = name;
  let line2 = "";
  if (dotSpace > -1 && dotSpace < name.length - 2) {
    // "St. Charles Place" → ["St. Charles", "Place"] feels cleaner if Place fits alone
    line1 = name.substring(0, dotSpace + 1);
    line2 = name.substring(dotSpace + 2);
    // Prefer split on the LAST space if Place would be alone awkwardly
    if (lastSpace > dotSpace + 1) {
      line1 = name.substring(0, lastSpace);
      line2 = name.substring(lastSpace + 1);
    }
  } else if (lastSpace > -1) {
    line1 = name.substring(0, lastSpace);
    line2 = name.substring(lastSpace + 1);
  }
  // Auto-shrink so both lines fit.
  while (size > minSize) {
    ctx.font = `bold ${size}px ${SERIF}`;
    const w1 = ctx.measureText(line1).width;
    const w2 = ctx.measureText(line2).width;
    if (Math.max(w1, w2) <= maxWidth) break;
    size -= 4;
  }
  ctx.font = `bold ${size}px ${SERIF}`;
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const lh = size * 1.05;
  ctx.fillText(line1, cx, cy - lh / 2);
  if (line2) ctx.fillText(line2, cx, cy + lh / 2);
}

// ---------- property tile ----------

function drawProperty(ctx: CanvasRenderingContext2D, w: number, h: number, tile: Tile) {
  fillCream(ctx, w, h);
  drawPaperNoise(ctx, w, h);

  // Color band along the OUTER edge (top of canvas).
  const bandH = Math.round(h * 0.22);
  const bandColor = tile.group ? COLOR_GROUP_HEX[tile.group] : "#888";
  ctx.save();
  // Slight vertical gradient on the band so it doesn't feel like flat plastic.
  const grad = ctx.createLinearGradient(0, 0, 0, bandH);
  grad.addColorStop(0, shade(bandColor, -0.10));
  grad.addColorStop(1, shade(bandColor, 0.05));
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, bandH);
  // Bottom separator line.
  ctx.fillStyle = "#000";
  ctx.fillRect(0, bandH, w, 4);
  // Subtle top highlight stroke.
  ctx.fillStyle = "rgba(255,255,255,0.18)";
  ctx.fillRect(0, 0, w, 2);
  ctx.restore();

  // Property name — centered horizontally, in the upper-middle band.
  // Names come from the catalog (`Mediterranean Ave`, `Pennsylvania Ave`,
  // etc.); abbreviations are intentional to fit the tile.
  const name = tile.name;
  const nameCy = bandH + Math.round((h - bandH) * 0.40);
  drawNameWrapped(ctx, name, w / 2, nameCy, w * 0.86, 64, 32, TEXT_DARK);

  // Subtle horizontal divider rule below the name.
  ctx.fillStyle = "rgba(0,0,0,0.18)";
  ctx.fillRect(w * 0.15, h * 0.78, w * 0.70, 2);

  // Price line.
  if (tile.price !== undefined) {
    ctx.fillStyle = TEXT_PRICE;
    ctx.font = `600 ${Math.round(h * 0.052)}px ${SANS}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("PRICE", w / 2, h * 0.86);
    ctx.font = `700 ${Math.round(h * 0.062)}px ${SANS}`;
    ctx.fillStyle = TEXT_DARK;
    ctx.fillText(`$${tile.price}`, w / 2, h * 0.92);
  }

  // Soft inner shadow under the band for depth.
  ctx.save();
  const shadowGrad = ctx.createLinearGradient(0, bandH + 4, 0, bandH + 22);
  shadowGrad.addColorStop(0, "rgba(0,0,0,0.18)");
  shadowGrad.addColorStop(1, PAPER_SHADOW);
  ctx.fillStyle = shadowGrad;
  ctx.fillRect(0, bandH + 4, w, 22);
  ctx.restore();
}

// ---------- railroad ----------

function drawRailroad(ctx: CanvasRenderingContext2D, w: number, h: number, tile: Tile) {
  fillCream(ctx, w, h);
  drawPaperNoise(ctx, w, h);

  // Black band on top with railroad name.
  const bandH = Math.round(h * 0.18);
  ctx.fillStyle = RAILROAD_BLACK;
  ctx.fillRect(0, 0, w, bandH);
  ctx.fillStyle = "#000";
  ctx.fillRect(0, bandH, w, 4);

  // "RAILROAD" label in band
  ctx.fillStyle = "#f5e8d0";
  ctx.font = `bold ${Math.round(h * 0.045)}px ${SERIF}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("RAILROAD", w / 2, bandH * 0.55);

  // Train silhouette — stylized 1930s steam loco, dead-center vertically.
  const cx = w / 2;
  const cy = h * 0.50;
  drawTrainIcon(ctx, cx, cy, w * 0.58);

  // Property name below the train.
  drawNameWrapped(ctx, tile.name, w / 2, h * 0.78, w * 0.84, 56, 30, TEXT_DARK);

  // Price.
  ctx.fillStyle = TEXT_DARK;
  ctx.font = `700 ${Math.round(h * 0.05)}px ${SANS}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("PRICE $200", w / 2, h * 0.92);
}

function drawTrainIcon(ctx: CanvasRenderingContext2D, cx: number, cy: number, sz: number) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = "#222";
  // Main body
  const bodyW = sz * 0.70;
  const bodyH = sz * 0.22;
  ctx.fillRect(-bodyW / 2, -bodyH / 2, bodyW, bodyH);
  // Cab
  const cabW = sz * 0.26;
  const cabH = sz * 0.18;
  ctx.fillRect(bodyW / 2 - cabW, -bodyH / 2 - cabH, cabW, cabH);
  // Chimney
  const chW = sz * 0.07;
  const chH = sz * 0.16;
  ctx.fillRect(-bodyW * 0.36, -bodyH / 2 - chH, chW, chH);
  // Steam puff
  ctx.beginPath();
  ctx.fillStyle = "#ddd";
  ctx.arc(-bodyW * 0.36 + chW / 2, -bodyH / 2 - chH - sz * 0.05, sz * 0.07, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(-bodyW * 0.36 + chW / 2 - sz * 0.06, -bodyH / 2 - chH - sz * 0.10, sz * 0.05, 0, Math.PI * 2);
  ctx.fill();
  // Wheels
  ctx.fillStyle = "#1a1a1a";
  for (const dx of [-bodyW * 0.30, -bodyW * 0.04, bodyW * 0.22]) {
    ctx.beginPath();
    ctx.arc(dx, bodyH / 2 + sz * 0.06, sz * 0.075, 0, Math.PI * 2);
    ctx.fill();
    // Hub
    ctx.fillStyle = "#777";
    ctx.beginPath();
    ctx.arc(dx, bodyH / 2 + sz * 0.06, sz * 0.025, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#1a1a1a";
  }
  // Cowcatcher
  ctx.beginPath();
  ctx.moveTo(-bodyW / 2, -bodyH / 2 + bodyH * 0.20);
  ctx.lineTo(-bodyW / 2 - sz * 0.10, bodyH / 2);
  ctx.lineTo(-bodyW / 2, bodyH / 2);
  ctx.closePath();
  ctx.fill();
  // Cab window
  ctx.fillStyle = "#f5e8d0";
  ctx.fillRect(bodyW / 2 - cabW + cabW * 0.18, -bodyH / 2 - cabH + cabH * 0.18, cabW * 0.5, cabH * 0.4);
  ctx.restore();
}

// ---------- utility ----------

function drawUtility(ctx: CanvasRenderingContext2D, w: number, h: number, tile: Tile) {
  fillCream(ctx, w, h);
  drawPaperNoise(ctx, w, h);

  const isElectric = tile.name.toLowerCase().includes("electric");
  const cx = w / 2;
  const cy = h * 0.48;
  const sz = w * 0.55;
  if (isElectric) drawLightbulb(ctx, cx, cy, sz);
  else drawWaterDrop(ctx, cx, cy, sz);

  drawNameWrapped(ctx, tile.name, w / 2, h * 0.78, w * 0.84, 50, 30, TEXT_DARK);

  ctx.fillStyle = TEXT_DARK;
  ctx.font = `700 ${Math.round(h * 0.05)}px ${SANS}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("PRICE $150", w / 2, h * 0.92);
}

function drawLightbulb(ctx: CanvasRenderingContext2D, cx: number, cy: number, sz: number) {
  ctx.save();
  ctx.translate(cx, cy);
  // Glow halo
  const halo = ctx.createRadialGradient(0, -sz * 0.05, sz * 0.10, 0, -sz * 0.05, sz * 0.55);
  halo.addColorStop(0, "rgba(255,225,90,0.55)");
  halo.addColorStop(1, "rgba(255,225,90,0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, -sz * 0.05, sz * 0.55, 0, Math.PI * 2);
  ctx.fill();
  // Bulb glass
  const bulbGrad = ctx.createRadialGradient(-sz * 0.08, -sz * 0.12, sz * 0.05, 0, -sz * 0.05, sz * 0.34);
  bulbGrad.addColorStop(0, "#fff8c8");
  bulbGrad.addColorStop(0.6, "#ffd23a");
  bulbGrad.addColorStop(1, "#c98c0d");
  ctx.fillStyle = bulbGrad;
  ctx.beginPath();
  ctx.arc(0, -sz * 0.05, sz * 0.32, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#5b3304";
  ctx.lineWidth = 3;
  ctx.stroke();
  // Filament
  ctx.strokeStyle = "#7a4a08";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(-sz * 0.08, sz * 0.05);
  ctx.lineTo(-sz * 0.04, -sz * 0.10);
  ctx.lineTo(sz * 0.04, sz * 0.05);
  ctx.lineTo(sz * 0.08, -sz * 0.10);
  ctx.stroke();
  // Base (screw cap)
  ctx.fillStyle = "#888";
  ctx.fillRect(-sz * 0.13, sz * 0.20, sz * 0.26, sz * 0.10);
  ctx.fillStyle = "#666";
  ctx.fillRect(-sz * 0.13, sz * 0.30, sz * 0.26, sz * 0.04);
  ctx.fillRect(-sz * 0.13, sz * 0.37, sz * 0.26, sz * 0.04);
  ctx.fillStyle = "#444";
  ctx.beginPath();
  ctx.arc(0, sz * 0.46, sz * 0.06, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawWaterDrop(ctx: CanvasRenderingContext2D, cx: number, cy: number, sz: number) {
  ctx.save();
  ctx.translate(cx, cy);
  // Shadow halo
  const halo = ctx.createRadialGradient(0, sz * 0.10, sz * 0.10, 0, sz * 0.10, sz * 0.50);
  halo.addColorStop(0, "rgba(58,169,224,0.35)");
  halo.addColorStop(1, "rgba(58,169,224,0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, sz * 0.10, sz * 0.50, 0, Math.PI * 2);
  ctx.fill();
  // Drop body
  const dropGrad = ctx.createRadialGradient(-sz * 0.08, -sz * 0.10, sz * 0.04, 0, sz * 0.05, sz * 0.32);
  dropGrad.addColorStop(0, "#bfe7f8");
  dropGrad.addColorStop(0.6, "#3aa9e0");
  dropGrad.addColorStop(1, "#0a5b85");
  ctx.fillStyle = dropGrad;
  ctx.beginPath();
  // Teardrop: arc bottom, narrowing to a tip on top
  ctx.moveTo(0, -sz * 0.40);
  ctx.bezierCurveTo(sz * 0.36, -sz * 0.05, sz * 0.32, sz * 0.40, 0, sz * 0.40);
  ctx.bezierCurveTo(-sz * 0.32, sz * 0.40, -sz * 0.36, -sz * 0.05, 0, -sz * 0.40);
  ctx.fill();
  ctx.strokeStyle = "#08456b";
  ctx.lineWidth = 3;
  ctx.stroke();
  // Highlight
  ctx.fillStyle = "rgba(255,255,255,0.55)";
  ctx.beginPath();
  ctx.ellipse(-sz * 0.10, sz * 0.05, sz * 0.06, sz * 0.13, -0.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// ---------- tax ----------

function drawTax(ctx: CanvasRenderingContext2D, w: number, h: number, tile: Tile) {
  fillCream(ctx, w, h);
  drawPaperNoise(ctx, w, h);

  const isIncome = tile.name.toLowerCase().includes("income");
  const cx = w / 2;
  const cy = h * 0.45;
  const sz = w * 0.55;
  if (isIncome) {
    // Big "$" in dark green serif.
    ctx.save();
    ctx.font = `bold ${Math.round(sz)}px ${SERIF}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#1a5d2b";
    ctx.shadowColor = "rgba(0,0,0,0.30)";
    ctx.shadowOffsetX = 4;
    ctx.shadowOffsetY = 4;
    ctx.shadowBlur = 6;
    ctx.fillText("$", cx, cy);
    ctx.restore();
  } else {
    // Diamond (luxury tax).
    drawDiamond(ctx, cx, cy, sz * 0.6);
  }

  ctx.fillStyle = TEXT_DARK;
  ctx.font = `bold ${Math.round(h * 0.055)}px ${SERIF}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(tile.name.toUpperCase(), w / 2, h * 0.78);

  ctx.font = `700 ${Math.round(h * 0.052)}px ${SANS}`;
  ctx.fillText(isIncome ? "PAY $200" : "PAY $100", w / 2, h * 0.88);
}

function drawDiamond(ctx: CanvasRenderingContext2D, cx: number, cy: number, sz: number) {
  ctx.save();
  ctx.translate(cx, cy);
  // Outline
  ctx.beginPath();
  ctx.moveTo(0, -sz);
  ctx.lineTo(sz * 0.85, -sz * 0.15);
  ctx.lineTo(sz * 0.50, sz * 0.85);
  ctx.lineTo(-sz * 0.50, sz * 0.85);
  ctx.lineTo(-sz * 0.85, -sz * 0.15);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, -sz, 0, sz);
  grad.addColorStop(0, "#cbecff");
  grad.addColorStop(0.5, "#3aa9e0");
  grad.addColorStop(1, "#0a5b85");
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = "#062a4a";
  ctx.lineWidth = 5;
  ctx.stroke();
  // Facet lines
  ctx.strokeStyle = "rgba(255,255,255,0.55)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(0, -sz);
  ctx.lineTo(0, sz * 0.85);
  ctx.moveTo(-sz * 0.85, -sz * 0.15);
  ctx.lineTo(sz * 0.85, -sz * 0.15);
  ctx.moveTo(-sz * 0.50, sz * 0.85);
  ctx.lineTo(0, -sz * 0.15);
  ctx.lineTo(sz * 0.50, sz * 0.85);
  ctx.stroke();
  ctx.restore();
}

// ---------- Chance ----------

function drawChance(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = CHANCE_BG;
  ctx.fillRect(0, 0, w, h);

  // CHANCE label at top.
  ctx.fillStyle = "#fff";
  ctx.strokeStyle = "rgba(0,0,0,0.5)";
  ctx.lineWidth = 4;
  ctx.font = `bold ${Math.round(h * 0.07)}px ${SERIF}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("CHANCE", w / 2, h * 0.14);

  // Big "?" in gold gradient.
  ctx.save();
  const gradX = ctx.createLinearGradient(0, h * 0.30, 0, h * 0.78);
  gradX.addColorStop(0, "#fff3a0");
  gradX.addColorStop(0.5, "#ffd23a");
  gradX.addColorStop(1, "#a17a17");
  ctx.fillStyle = gradX;
  ctx.shadowColor = "rgba(0,0,0,0.50)";
  ctx.shadowOffsetX = 6;
  ctx.shadowOffsetY = 6;
  ctx.shadowBlur = 8;
  ctx.font = `bold ${Math.round(h * 0.55)}px ${SERIF}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("?", w / 2, h * 0.55);
  ctx.restore();

  // Decorative arrows around the ? for whimsy
  ctx.save();
  ctx.strokeStyle = "rgba(255,255,255,0.5)";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(w / 2, h * 0.55, w * 0.40, Math.PI * 0.15, Math.PI * 0.85);
  ctx.stroke();
  ctx.restore();
}

// ---------- Community Chest ----------

function drawCC(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = CC_BG;
  ctx.fillRect(0, 0, w, h);

  // Label at top.
  ctx.fillStyle = "#fff";
  ctx.font = `bold ${Math.round(h * 0.055)}px ${SERIF}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("COMMUNITY", w / 2, h * 0.13);
  ctx.fillText("CHEST", w / 2, h * 0.21);

  // Treasure chest centered.
  drawChestIcon(ctx, w / 2, h * 0.55, w * 0.55);
}

function drawChestIcon(ctx: CanvasRenderingContext2D, cx: number, cy: number, sz: number) {
  ctx.save();
  ctx.translate(cx, cy);
  // Base body
  const bodyW = sz;
  const bodyH = sz * 0.55;
  const bodyX = -bodyW / 2;
  const bodyY = -bodyH * 0.15;
  ctx.fillStyle = "#7a4a18";
  ctx.fillRect(bodyX, bodyY, bodyW, bodyH);
  // Wood grain
  ctx.strokeStyle = "rgba(0,0,0,0.30)";
  ctx.lineWidth = 2;
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(bodyX, bodyY + bodyH * 0.18 + i * bodyH * 0.15);
    ctx.lineTo(bodyX + bodyW, bodyY + bodyH * 0.18 + i * bodyH * 0.15);
    ctx.stroke();
  }
  // Lid (curved)
  const lidH = sz * 0.30;
  ctx.fillStyle = "#5b3304";
  ctx.beginPath();
  ctx.moveTo(bodyX, bodyY);
  ctx.quadraticCurveTo(0, bodyY - lidH, bodyX + bodyW, bodyY);
  ctx.closePath();
  ctx.fill();
  // Gold trim bands
  const goldGrad = ctx.createLinearGradient(0, 0, 0, sz * 0.2);
  goldGrad.addColorStop(0, "#fff3a0");
  goldGrad.addColorStop(0.5, "#ffd23a");
  goldGrad.addColorStop(1, "#a17a17");
  ctx.fillStyle = goldGrad;
  ctx.fillRect(bodyX, bodyY - 6, bodyW, 10);
  ctx.fillRect(bodyX, bodyY + bodyH - 16, bodyW, 10);
  // Gold corners
  ctx.fillRect(bodyX - 6, bodyY - 6, 22, bodyH + 16);
  ctx.fillRect(bodyX + bodyW - 16, bodyY - 6, 22, bodyH + 16);
  // Lock plate
  const lockW = sz * 0.18;
  const lockH = sz * 0.20;
  ctx.fillStyle = goldGrad;
  ctx.fillRect(-lockW / 2, bodyY - lockH * 0.45, lockW, lockH);
  // Keyhole
  ctx.fillStyle = "#222";
  ctx.beginPath();
  ctx.arc(0, bodyY + lockH * 0.10, sz * 0.025, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(-sz * 0.012, bodyY + lockH * 0.10, sz * 0.024, sz * 0.08);
  ctx.restore();
}

// ---------- corners ----------

function drawGo(ctx: CanvasRenderingContext2D, w: number, h: number) {
  fillCream(ctx, w, h);
  drawPaperNoise(ctx, w, h);

  // Big red "GO".
  ctx.save();
  ctx.font = `bold ${Math.round(w * 0.45)}px ${SERIF}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#cc2929";
  ctx.shadowColor = "rgba(0,0,0,0.30)";
  ctx.shadowOffsetX = 5;
  ctx.shadowOffsetY = 5;
  ctx.shadowBlur = 6;
  ctx.fillText("GO", w / 2, h * 0.45);
  ctx.restore();

  // Travel-direction arrow (pointing right, toward bottom row movement).
  ctx.save();
  ctx.fillStyle = "#cc2929";
  ctx.translate(w * 0.5, h * 0.78);
  ctx.beginPath();
  ctx.moveTo(-w * 0.18, -w * 0.04);
  ctx.lineTo(w * 0.10, -w * 0.04);
  ctx.lineTo(w * 0.10, -w * 0.10);
  ctx.lineTo(w * 0.22, 0);
  ctx.lineTo(w * 0.10, w * 0.10);
  ctx.lineTo(w * 0.10, w * 0.04);
  ctx.lineTo(-w * 0.18, w * 0.04);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // "COLLECT $200" in small text.
  ctx.save();
  ctx.font = `bold ${Math.round(h * 0.045)}px ${SANS}`;
  ctx.fillStyle = "#1a1a1a";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("COLLECT $200 SALARY", w / 2, h * 0.92);
  ctx.restore();

  drawCornerOrnament(ctx, w, h, true);
}

function drawJail(ctx: CanvasRenderingContext2D, w: number, h: number) {
  fillCream(ctx, w, h);
  drawPaperNoise(ctx, w, h);

  // "JUST VISITING" border on cream.
  ctx.save();
  ctx.font = `bold ${Math.round(h * 0.055)}px ${SERIF}`;
  ctx.fillStyle = "#1a1a1a";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("JUST VISITING", w / 2, h * 0.92);
  ctx.restore();

  // Inner JAIL square (smaller, positioned in upper-right area when canvas
  // top is outer and right is +X-side; this matches the typical Monopoly
  // board layout where JAIL inner is toward the +X direction along the
  // bottom row).
  const cellSize = Math.round(w * 0.62);
  const cellX = Math.round(w * 0.04);
  const cellY = Math.round(h * 0.04);
  ctx.fillStyle = "#f7941d"; // warm orange "in jail" cell
  ctx.fillRect(cellX, cellY, cellSize, cellSize);
  // Inner darker square (cell)
  const cellPad = Math.round(cellSize * 0.12);
  ctx.fillStyle = "#7a1a1a";
  ctx.fillRect(cellX + cellPad, cellY + cellPad, cellSize - cellPad * 2, cellSize - cellPad * 2);
  // Vertical bars
  ctx.strokeStyle = "#222";
  ctx.lineWidth = Math.round(cellSize * 0.04);
  const innerX = cellX + cellPad;
  const innerY = cellY + cellPad;
  const innerSz = cellSize - cellPad * 2;
  for (let i = 1; i < 5; i++) {
    const bx = innerX + (innerSz / 5) * i;
    ctx.beginPath();
    ctx.moveTo(bx, innerY + 4);
    ctx.lineTo(bx, innerY + innerSz - 4);
    ctx.stroke();
  }
  // "JAIL" text on top of the cell
  ctx.fillStyle = "#fff";
  ctx.font = `bold ${Math.round(cellSize * 0.20)}px ${SERIF}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("JAIL", cellX + cellSize / 2, cellY + cellSize * 0.25);
  // "IN" small label on the side
  ctx.fillStyle = "#1a1a1a";
  ctx.font = `bold ${Math.round(h * 0.05)}px ${SERIF}`;
  ctx.textAlign = "left";
  ctx.fillText("IN", w * 0.70, h * 0.20);

  drawCornerOrnament(ctx, w, h, false);
}

function drawFreeParking(ctx: CanvasRenderingContext2D, w: number, h: number) {
  fillCream(ctx, w, h);
  drawPaperNoise(ctx, w, h);

  // FREE label
  ctx.save();
  ctx.fillStyle = "#cc2929";
  ctx.font = `bold ${Math.round(h * 0.10)}px ${SERIF}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(0,0,0,0.30)";
  ctx.shadowOffsetX = 3;
  ctx.shadowOffsetY = 3;
  ctx.shadowBlur = 4;
  ctx.fillText("FREE", w / 2, h * 0.12);
  ctx.fillText("PARKING", w / 2, h * 0.88);
  ctx.restore();

  // Red car icon centered.
  drawCarIcon(ctx, w / 2, h / 2, w * 0.55);

  drawCornerOrnament(ctx, w, h, true);
}

function drawCarIcon(ctx: CanvasRenderingContext2D, cx: number, cy: number, sz: number) {
  ctx.save();
  ctx.translate(cx, cy);
  // Body
  const carGrad = ctx.createLinearGradient(0, -sz * 0.20, 0, sz * 0.10);
  carGrad.addColorStop(0, "#e94545");
  carGrad.addColorStop(1, "#a01a1a");
  ctx.fillStyle = carGrad;
  ctx.beginPath();
  // chassis
  ctx.roundRect(-sz * 0.45, -sz * 0.05, sz * 0.90, sz * 0.20, sz * 0.04);
  ctx.fill();
  // cabin
  ctx.beginPath();
  ctx.moveTo(-sz * 0.25, -sz * 0.05);
  ctx.lineTo(-sz * 0.15, -sz * 0.22);
  ctx.lineTo(sz * 0.18, -sz * 0.22);
  ctx.lineTo(sz * 0.30, -sz * 0.05);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = "#5b0c0c";
  ctx.lineWidth = 3;
  ctx.stroke();
  // windows
  ctx.fillStyle = "#cbecff";
  ctx.beginPath();
  ctx.moveTo(-sz * 0.20, -sz * 0.07);
  ctx.lineTo(-sz * 0.12, -sz * 0.18);
  ctx.lineTo(-sz * 0.01, -sz * 0.18);
  ctx.lineTo(-sz * 0.01, -sz * 0.07);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(sz * 0.01, -sz * 0.07);
  ctx.lineTo(sz * 0.01, -sz * 0.18);
  ctx.lineTo(sz * 0.16, -sz * 0.18);
  ctx.lineTo(sz * 0.24, -sz * 0.07);
  ctx.closePath();
  ctx.fill();
  // headlight
  ctx.fillStyle = "#fff8c8";
  ctx.beginPath();
  ctx.arc(sz * 0.42, sz * 0.02, sz * 0.025, 0, Math.PI * 2);
  ctx.fill();
  // wheels
  ctx.fillStyle = "#1a1a1a";
  ctx.beginPath();
  ctx.arc(-sz * 0.27, sz * 0.18, sz * 0.075, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(sz * 0.27, sz * 0.18, sz * 0.075, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#666";
  ctx.beginPath();
  ctx.arc(-sz * 0.27, sz * 0.18, sz * 0.030, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(sz * 0.27, sz * 0.18, sz * 0.030, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawGoToJail(ctx: CanvasRenderingContext2D, w: number, h: number) {
  fillCream(ctx, w, h);
  drawPaperNoise(ctx, w, h);

  // "GO TO JAIL" in big red.
  ctx.save();
  ctx.fillStyle = "#cc2929";
  ctx.font = `bold ${Math.round(h * 0.10)}px ${SERIF}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(0,0,0,0.30)";
  ctx.shadowOffsetX = 3;
  ctx.shadowOffsetY = 3;
  ctx.shadowBlur = 4;
  ctx.fillText("GO TO", w / 2, h * 0.14);
  ctx.fillText("JAIL", w / 2, h * 0.88);
  ctx.restore();

  // Handcuff icon — two interlocking circles.
  ctx.save();
  const cx = w / 2;
  const cy = h / 2;
  const r = w * 0.16;
  ctx.strokeStyle = "#444";
  ctx.lineWidth = Math.round(w * 0.04);
  ctx.beginPath();
  ctx.arc(cx - r * 0.85, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx + r * 0.85, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  // Chain link in the middle
  ctx.fillStyle = "#444";
  ctx.fillRect(cx - r * 0.14, cy - r * 0.10, r * 0.28, r * 0.20);
  // Inner shines
  ctx.strokeStyle = "rgba(255,255,255,0.45)";
  ctx.lineWidth = Math.round(w * 0.012);
  ctx.beginPath();
  ctx.arc(cx - r * 0.85, cy, r - r * 0.15, Math.PI * 1.2, Math.PI * 1.7);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx + r * 0.85, cy, r - r * 0.15, Math.PI * 1.2, Math.PI * 1.7);
  ctx.stroke();
  ctx.restore();

  drawCornerOrnament(ctx, w, h, true);
}

// ---------- corner ornaments ----------

function drawCornerOrnament(ctx: CanvasRenderingContext2D, w: number, h: number, full: boolean) {
  // Small gold filigree at the four corners — premium accent.
  const sz = Math.min(w, h) * 0.10;
  const positions: Array<[number, number, number]> = full
    ? [
        [12, 12, 0],
        [w - 12, 12, Math.PI / 2],
        [w - 12, h - 12, Math.PI],
        [12, h - 12, -Math.PI / 2],
      ]
    : [
        [12, 12, 0],
        [w - 12, h - 12, Math.PI],
      ];
  for (const [px, py, rot] of positions) {
    drawFiligree(ctx, px, py, sz, rot);
  }
}

function drawFiligree(ctx: CanvasRenderingContext2D, x: number, y: number, sz: number, rot: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  const grad = ctx.createLinearGradient(0, 0, sz, sz);
  grad.addColorStop(0, "#fff3a0");
  grad.addColorStop(0.5, "#ffd23a");
  grad.addColorStop(1, "#a17a17");
  ctx.strokeStyle = grad;
  ctx.lineWidth = 3;
  // L-shaped flourish with a curl
  ctx.beginPath();
  ctx.moveTo(0, sz * 0.7);
  ctx.lineTo(0, 0);
  ctx.lineTo(sz * 0.7, 0);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(sz * 0.30, sz * 0.30, sz * 0.18, Math.PI, Math.PI * 1.5);
  ctx.stroke();
  // Dot
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(sz * 0.30, sz * 0.30, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// ---------- color helpers ----------

function shade(hex: string, amount: number): string {
  // amount: -1..+1, negative darkens, positive lightens.
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const t = amount < 0 ? 0 : 255;
  const p = Math.abs(amount);
  const nr = Math.round((t - r) * p) + r;
  const ng = Math.round((t - g) * p) + g;
  const nb = Math.round((t - b) * p) + b;
  return `rgb(${nr},${ng},${nb})`;
}
