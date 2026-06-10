// Phase 19: living art-deco city in the inner board area.
//
// LAYOUT (world coords; +X right, +Y up, +Z toward camera at [0, 11.5, 13]):
//   - Inner play area is the 8x8 square from (-4,-4) to (+4,+4).
//   - Card decks (phase 18) occupy the +X+Z and -X-Z diagonals.
//   - Dice play area runs to ±3.8 with walls; dice height envelope ~2u.
//
// To keep the city visually rich without breaking dice physics:
//   - Buildings are PURE VISUALS — no rigid bodies / colliders. Dice pass
//     through harmlessly. We minimise overlap by hugging the inner edges
//     of the felt and pushing the densest clusters into the two diagonals
//     not occupied by decks.
//   - The "centerpiece" tall skyscraper sits at one of those FREE diagonals
//     (+X, -Z) so dice almost never reach it. Dead-center is intentionally
//     left clear so dice spawn / settle without visual conflict.
//   - Side midpoints (+X mid, -X mid, +Z mid, -Z mid) get smaller clusters
//     pressed up against the inner tile edges.
//
// WINDOW LIGHTING:
//   Each building's facade texture is a pair of canvas textures:
//     - albedo (wall color + dark window grid)
//     - emissive mask (black + bright yellow on ~60% of windows)
//   meshStandardMaterial uses both, so lit windows glow while walls stay
//   matte. A single Board-level useFrame slowly modulates emissiveIntensity
//   with a sin wave (period ~7s, amplitude 0.08) for the city's "breathing".
//   A handful of buildings get a faster 3-4s flicker to simulate windows
//   being switched on/off.
//
// LIGHTS:
//   ~6 small warm point lights are placed inside the city clusters at
//   y = 1.0–1.6, intensity 0.3–0.5, color #ffaa44. They give the city a
//   nighttime warmth without flooding the felt.
//
// ROADS / STREETLAMPS:
//   Thin dark-grey strips connect clusters along the inner perimeter.
//   Streetlamps are tiny emissive spheres on cylinders — also act as
//   sub-lights via low-intensity point lights.
//
// PHASE 31 — REALISM PASS:
//   Polish-only: no new buildings, no new landmarks, no new streets.
//   Façade textures got a meaningful upgrade:
//     - Per-floor random window-emissive intensity AND warm/cool tint
//       variance, with a small fraction of windows fully dark (vacant).
//     - Glass-style mullion rendering (3 thin vertical bars + crossbar +
//       inner highlight) replacing the cross-only pattern.
//     - Stone-band cornices painted at every 3rd storey for an art-deco
//       horizontal rhythm.
//     - Bottom-25% grime gradient + lighter-toward-top sun-bleach on
//       cream/stone palettes, for "weathered" look.
//   Material tuning: roughness/metalness rebalanced toward stone (rougher,
//   not at all metallic) and the spire/finial toward burnished metal.
//   Geometry detail: thin "cornice ring" extruded boxes wrap around each
//   setback on the centerpiece skyscraper and the art-deco towers. They
//   read as art-deco ledges from any of the camera angles. Cornices share a
//   single Phase-27-style material to keep draw calls cheap.

import { useFrame } from "@react-three/fiber";
import { memo, useMemo, useRef } from "react";
import * as THREE from "three";
import { dayNightShared } from "./DayNightCycle";
import { IS_MOBILE, makeThrottle } from "./perf";

// ---------------------------------------------------------------------------
// Texture helpers — one canvas per (palette, density). Cached at module load.
// ---------------------------------------------------------------------------

interface WindowSpec {
  /** Wall base color (e.g., "#d4c8a8" for cream stone). */
  wall: string;
  /** Optional darker wall accent for trim — drawn as horizontal bands. */
  trim?: string;
  /** Window grid columns. */
  cols: number;
  /** Window grid rows. */
  rows: number;
  /** Lit-window probability (0–1). */
  litChance?: number;
  /** Window color when lit. */
  windowLit?: string;
  /** Window color when dark. */
  windowDark?: string;
  /** Optional gold-deco crown pattern at top (art-deco look). */
  crown?: boolean;
  /** Phase 31: paint heavier grime in the lower 25% (street-level weathering). */
  weathered?: boolean;
  /** Phase 31: paint a stone-band cornice every N storeys (default 3). 0 disables. */
  cornicesEvery?: number;
}

interface BuildingTextures {
  albedo: THREE.CanvasTexture;
  emissive: THREE.CanvasTexture;
}

const TEX_W = 256;
const TEX_H = 512;

function makeBuildingTextures(spec: WindowSpec): BuildingTextures {
  const albedoCanvas = document.createElement("canvas");
  albedoCanvas.width = TEX_W;
  albedoCanvas.height = TEX_H;
  const emissiveCanvas = document.createElement("canvas");
  emissiveCanvas.width = TEX_W;
  emissiveCanvas.height = TEX_H;

  const a = albedoCanvas.getContext("2d")!;
  const e = emissiveCanvas.getContext("2d")!;

  // Phase 31: vertical wall gradient now exaggerates the top→bottom shading.
  // Top is slightly LIGHTER (sun-bleached cream/stone), bottom is markedly
  // DARKER (street grime + soot). The original was symmetric — buildings read
  // weathered now without screaming "dirty texture".
  const grad = a.createLinearGradient(0, 0, 0, TEX_H);
  grad.addColorStop(0, shade(spec.wall, +0.05));
  grad.addColorStop(0.4, spec.wall);
  grad.addColorStop(0.85, shade(spec.wall, -0.10));
  grad.addColorStop(1, shade(spec.wall, spec.weathered ? -0.28 : -0.18));
  a.fillStyle = grad;
  a.fillRect(0, 0, TEX_W, TEX_H);

  // Emissive starts black.
  e.fillStyle = "#000000";
  e.fillRect(0, 0, TEX_W, TEX_H);

  // Optional horizontal trim bands every ~80 px (storey breaks).
  if (spec.trim) {
    a.fillStyle = spec.trim;
    for (let y = 60; y < TEX_H - 30; y += 80) {
      a.fillRect(0, y, TEX_W, 4);
    }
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
  const windowLit = spec.windowLit ?? "#ffd966";
  const windowDark = spec.windowDark ?? "#1a1a1a";
  const litChance = spec.litChance ?? 0.6;

  for (let r = 0; r < spec.rows; r++) {
    // Phase 31: per-floor randomised "interior temperature" — some floors
    // skew warmer (incandescent, ~+12), some cooler (LED office, ~-15). We
    // also vary the per-floor base brightness so glow isn't uniform.
    const floorWarm = (Math.random() - 0.5) * 28;       // -14..+14 hue tilt
    const floorBrightness = 0.78 + Math.random() * 0.32; // 0.78..1.10
    // 8% of floors are entirely dark (everyone's away).
    const wholeFloorDark = Math.random() < 0.08;

    for (let c = 0; c < spec.cols; c++) {
      const x = padX + c * cellW + (cellW - winW) / 2;
      const y = padTop + r * cellH + (cellH - winH) / 2;
      const lit = !wholeFloorDark && Math.random() < litChance;
      // Per-window jitter for emissive amplitude & tint, on top of the floor
      // bias. Dim windows pull toward the cool end of the gradient.
      const winAmp = floorBrightness * (0.85 + Math.random() * 0.30); // 0.66..1.43
      const winTinted = tintWarm(windowLit, floorWarm + (Math.random() - 0.5) * 16);
      // Albedo: dark window when off, lit when on (so unlit area still
      // shows a window-shaped panel).
      a.fillStyle = lit ? shade(winTinted, -0.18) : windowDark;
      a.fillRect(x, y, winW, winH);
      // Subtle frame.
      a.strokeStyle = "rgba(0,0,0,0.40)";
      a.lineWidth = 1;
      a.strokeRect(x + 0.5, y + 0.5, winW - 1, winH - 1);
      // Phase 31: glass mullions — three thin vertical bars + horizontal
      // sash bar. Replaces the single-cross pattern with something that
      // reads as proper window panes from the default camera distance.
      a.fillStyle = "rgba(0,0,0,0.32)";
      a.fillRect(x + winW * 0.34, y, 0.8, winH); // left mullion
      a.fillRect(x + winW * 0.66, y, 0.8, winH); // right mullion
      a.fillRect(x, y + winH * 0.42, winW, 0.8); // sash bar
      // Inner highlight — top-left glass shimmer (very subtle).
      a.fillStyle = "rgba(255,255,255,0.06)";
      a.fillRect(x + 1, y + 1, winW * 0.30, winH * 0.30);
      // Emissive: only lit windows; glow scales with the per-floor amp.
      if (lit) {
        e.fillStyle = scaleEmissive(winTinted, winAmp);
        e.fillRect(x, y, winW, winH);
      }
    }
  }

  // Phase 31: stone-band cornices every N storeys. Two-tone (light line on
  // top of darker shadow) so they catch the camera light realistically.
  const cornicesEvery = spec.cornicesEvery ?? 3;
  if (cornicesEvery > 0) {
    for (let r = cornicesEvery; r < spec.rows; r += cornicesEvery) {
      const y = padTop + r * cellH - 4;
      a.fillStyle = shade(spec.wall, -0.22);  // shadow line
      a.fillRect(0, y, TEX_W, 2);
      a.fillStyle = shade(spec.wall, +0.10);  // highlight line above
      a.fillRect(0, y - 2, TEX_W, 1);
    }
  }

  // Phase 31: street-level grime overlay — a soft semi-transparent dark
  // gradient hugging the bottom of the texture. Skipped when !weathered so
  // small townhouses don't get overdone.
  if (spec.weathered) {
    const grime = a.createLinearGradient(0, TEX_H * 0.70, 0, TEX_H);
    grime.addColorStop(0, "rgba(0,0,0,0)");
    grime.addColorStop(1, "rgba(0,0,0,0.32)");
    a.fillStyle = grime;
    a.fillRect(0, 0, TEX_W, TEX_H);
  }

  // Optional art-deco crown — gold chevrons at the top.
  if (spec.crown) {
    const goldA = "#d4af37";
    a.fillStyle = goldA;
    const cy = padTop * 0.4;
    a.fillRect(0, cy + 8, TEX_W, 3);
    a.fillRect(0, cy + 14, TEX_W, 1);
    // Chevrons.
    const chevH = 14;
    for (let i = 0; i < 5; i++) {
      const cx = (TEX_W / 5) * (i + 0.5);
      a.beginPath();
      a.moveTo(cx - 14, 6);
      a.lineTo(cx, 6 + chevH);
      a.lineTo(cx + 14, 6);
      a.closePath();
      a.fill();
    }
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

// Phase 31: nudge a hex color warm (+) or cool (-) by `delta` channel units.
// Lifts R, drops B for warm; opposite for cool. Subtle — used for floor-by-
// floor variance so the city doesn't read as a uniform field of identical bulbs.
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

// Phase 31: emissive mask painters need to encode amplitude in the texture
// itself (since a single material-level emissiveIntensity drives the whole
// building uniformly). We just multiply each channel by amp.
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

// Solid roof texture — dark grey, no windows. Used for top faces.
const ROOF_COLOR = "#23232a";

// ---------------------------------------------------------------------------
// Shared texture palettes — generated lazily, cached.
// ---------------------------------------------------------------------------

let cachedTextures: Record<string, BuildingTextures> | null = null;

function getTextures(): Record<string, BuildingTextures> {
  if (cachedTextures) return cachedTextures;
  cachedTextures = {
    creamTall: makeBuildingTextures({
      wall: "#d4c8a8", trim: "#b8a880", cols: 4, rows: 14, litChance: 0.62,
      crown: true, weathered: true, cornicesEvery: 4,
    }),
    creamMid: makeBuildingTextures({
      wall: "#cfc298", trim: "#a89878", cols: 3, rows: 7, litChance: 0.58,
      crown: true, weathered: true, cornicesEvery: 3,
    }),
    brickRed: makeBuildingTextures({
      wall: "#8a3b2a", trim: "#5b2418", cols: 3, rows: 5, litChance: 0.55,
      windowLit: "#ffd066", weathered: true, cornicesEvery: 0,
    }),
    tanShort: makeBuildingTextures({
      wall: "#c9b288", trim: "#9c8460", cols: 3, rows: 4, litChance: 0.6,
      weathered: true, cornicesEvery: 0,
    }),
    stoneBeige: makeBuildingTextures({
      wall: "#bfb39a", trim: "#8c8270", cols: 4, rows: 3, litChance: 0.55,
      weathered: true, cornicesEvery: 0,
    }),
    townhouseBrick: makeBuildingTextures({
      wall: "#9d4a35", trim: "#5b2418", cols: 2, rows: 3, litChance: 0.5,
      windowLit: "#ffce5e", cornicesEvery: 0,
    }),
    townhouseCream: makeBuildingTextures({
      wall: "#d8caa6", trim: "#aa9876", cols: 2, rows: 3, litChance: 0.5,
      cornicesEvery: 0,
    }),
  };
  return cachedTextures;
}

// ---------------------------------------------------------------------------
// Materials helpers — build a 6-material array for a Box where the +Y face
// is roof and the four side faces share a façade texture.
// ---------------------------------------------------------------------------

interface FacadeMaterials {
  side: THREE.MeshStandardMaterial;
  roof: THREE.MeshStandardMaterial;
  /** Box face order: [+X, -X, +Y, -Y, +Z, -Z]. */
  array: THREE.Material[];
}

function buildFacadeMaterials(tex: BuildingTextures): FacadeMaterials {
  // Phase 31: stone façades aren't metallic at all and shouldn't read as
  // such. Roughness lifted slightly so highlights don't pop unrealistically.
  // emissive base color stays warm-cream so the lit-window mask doesn't get
  // recoloured into a mismatched hue.
  const side = new THREE.MeshStandardMaterial({
    map: tex.albedo,
    emissiveMap: tex.emissive,
    emissive: new THREE.Color("#fff7d8"),
    emissiveIntensity: 0.85,
    roughness: 0.92,
    metalness: 0.0,
  });
  const roof = new THREE.MeshStandardMaterial({
    color: ROOF_COLOR,
    roughness: 0.88,
    metalness: 0.05,
  });
  return {
    side,
    roof,
    array: [side, side, roof, roof, side, side],
  };
}

// Phase 31: thin cornice ring extruded around each setback. Shared geometry
// would have to be per-tier-width (different sizes), but we share the
// MATERIAL across all rings — that's where the GPU cost actually lives.
const _corniceMat = new THREE.MeshStandardMaterial({
  color: "#7d735c",      // weathered limestone
  roughness: 0.78,
  metalness: 0.05,
});
const _corniceMatGold = new THREE.MeshStandardMaterial({
  color: "#a08a4a",      // brushed bronze, for art-deco accent rings
  roughness: 0.55,
  metalness: 0.65,
  emissive: new THREE.Color("#3a2a10"),
  emissiveIntensity: 0.18,
});

interface CorniceRingProps {
  /** World y-position of the ring CENTER. */
  y: number;
  /** Tier base width (we pad a bit outward). */
  width: number;
  /** Tier base depth. */
  depth: number;
  /** Ring vertical thickness. */
  thickness?: number;
  /** Ring outward overhang. */
  overhang?: number;
  /** Use the gold/bronze material instead of stone. */
  gold?: boolean;
}

/** Phase 31: a cornice ring is a flat-topped ledge wrapping a tier. We model
 *  it as a single Box that's slightly larger in X/Z than the tier and very
 *  short in Y. Could be 4 strips for hollow-frame realism, but a single box
 *  reads identically from any over-the-board angle and keeps draw calls low. */
function CorniceRing({ y, width, depth, thickness = 0.06, overhang = 0.08, gold }: CorniceRingProps) {
  const w = width + overhang * 2;
  const d = depth + overhang * 2;
  return (
    <mesh position={[0, y, 0]} castShadow receiveShadow material={gold ? _corniceMatGold : _corniceMat}>
      <boxGeometry args={[w, thickness, d]} />
    </mesh>
  );
}

// ---------------------------------------------------------------------------
// Twinkle controller — single ref shared across many materials.
// One useFrame at the city level updates it once per frame.
// ---------------------------------------------------------------------------

interface TwinkleHandle {
  base: THREE.MeshStandardMaterial[];   // global slow breathing
  fast: THREE.MeshStandardMaterial[];   // 3–4s flickers
}

function pushFast(handle: TwinkleHandle, mat: THREE.MeshStandardMaterial | undefined) {
  if (mat) handle.fast.push(mat);
}
function pushBase(handle: TwinkleHandle, mat: THREE.MeshStandardMaterial | undefined) {
  if (mat) handle.base.push(mat);
}

function TwinkleDriver({ handle }: { handle: TwinkleHandle }) {
  // Phase 27: split into slow / fast updates. The "base" breathing is a 7s
  // sin wave with ±0.08 amplitude and runs at 30Hz (the eye cannot resolve
  // sub-frame differences at that envelope). The "fast" flickers — 3.2s
  // period, ±0.18 amplitude — keep a full 60Hz cadence so they read as a
  // proper twinkle. nightFactor is read fresh each frame either way.
  // Phase 46: memoized — bare body calls reset the throttle every re-render.
  const _baseThrottle = useMemo(() => makeThrottle(33), []);
  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    const nf = dayNightShared.nightFactor;
    if (_baseThrottle()) {
      const slow = (0.85 + Math.sin(t * (Math.PI * 2 / 7)) * 0.08) * nf;
      for (const m of handle.base) {
        m.emissiveIntensity = slow;
      }
    }
    for (let i = 0; i < handle.fast.length; i++) {
      const m = handle.fast[i];
      const phase = i * 1.37;
      const f = (0.85 + Math.sin(t * (Math.PI * 2 / 3.2) + phase) * 0.18) * nf;
      m.emissiveIntensity = f;
    }
  });
  return null;
}

// ---------------------------------------------------------------------------
// Building components.
//
// All building components accept a `handle` so their materials register for
// the global twinkle / flicker system, plus an optional `flicker` flag
// indicating "this one twinkles faster".
// ---------------------------------------------------------------------------

interface BoxBuildingProps {
  position: [number, number, number];
  size: [number, number, number]; // (w, h, d)
  texKey: keyof ReturnType<typeof getTextures>;
  rotationY?: number;
  flicker?: boolean;
  handle: TwinkleHandle;
}

function BoxBuilding({ position, size, texKey, rotationY = 0, flicker, handle }: BoxBuildingProps) {
  const tex = getTextures()[texKey];
  const mats = useMemo(() => buildFacadeMaterials(tex), [tex]);
  // Register for twinkle.
  if (flicker) pushFast(handle, mats.side);
  else pushBase(handle, mats.side);

  const [px, py, pz] = position;
  const [w, h, d] = size;
  return (
    <mesh
      position={[px, py + h / 2, pz]}
      rotation={[0, rotationY, 0]}
      castShadow
      receiveShadow
      material={mats.array}
    >
      <boxGeometry args={[w, h, d]} />
    </mesh>
  );
}

// Centerpiece skyscraper — Empire-State-inspired stepped silhouette.
//   Tier 1 (base):    1.0 × 1.0,  height 1.4
//   Tier 2 (middle):  0.78 × 0.78, height 1.05
//   Tier 3 (upper):   0.55 × 0.55, height 0.7
//   Tier 4 (top):     0.30 × 0.30, height 0.32
//   Spire:            cylinder    height 0.55
//   Gold orb finial on top.
//
// Phase 31: each tier transition gets a stone cornice ring + bronze accent
// band. Silhouette unchanged; the rings just make the setbacks read as
// architectural features instead of crude box stacks.
function CenterpieceSkyscraper({ position, handle }: { position: [number, number, number]; handle: TwinkleHandle }) {
  const [px, , pz] = position;

  return (
    <group position={[px, 0, pz]}>
      {/* Tier 1 (base, 1.0 wide, h=1.4 → top at y=1.4) */}
      <BoxBuilding position={[0, 0, 0]} size={[1.0, 1.4, 1.0]} texKey="creamTall" handle={handle} />
      {/* Cornice between tier 1 and tier 2 — wider than tier 2's footprint. */}
      <CorniceRing y={1.40} width={1.04} depth={1.04} thickness={0.07} overhang={0.06} />
      <CorniceRing y={1.46} width={0.84} depth={0.84} thickness={0.025} overhang={0.04} gold />

      {/* Tier 2 (h=1.05 → top at y=2.45) */}
      <BoxBuilding position={[0, 1.4, 0]} size={[0.78, 1.05, 0.78]} texKey="creamTall" handle={handle} />
      {/* Cornice between tier 2 and tier 3. */}
      <CorniceRing y={2.45} width={0.82} depth={0.82} thickness={0.06} overhang={0.05} />
      <CorniceRing y={2.50} width={0.62} depth={0.62} thickness={0.022} overhang={0.035} gold />

      {/* Tier 3 (h=0.7 → top at y=3.15) */}
      <BoxBuilding position={[0, 2.45, 0]} size={[0.55, 0.7, 0.55]} texKey="creamMid" handle={handle} />
      {/* Cornice between tier 3 and tier 4. */}
      <CorniceRing y={3.15} width={0.58} depth={0.58} thickness={0.05} overhang={0.04} />
      <CorniceRing y={3.19} width={0.36} depth={0.36} thickness={0.02} overhang={0.03} gold />

      {/* Tier 4 (h=0.32 → top at y=3.47, but the spire base sits at 3.85 = 3.15+0.7?
          Original spire was placed at y=3.85; tier4 was 0.32 tall starting at 3.15.
          We keep the spire base position unchanged. */}
      <BoxBuilding position={[0, 3.15, 0]} size={[0.30, 0.32, 0.30]} texKey="creamMid" handle={handle} />
      {/* Tiny ledge under the spire base. */}
      <CorniceRing y={3.47} width={0.32} depth={0.32} thickness={0.04} overhang={0.03} />

      {/* Spire — Phase 31: nudged metalness up + roughness down for burnished
          steel. Same dimensions, same position. */}
      <mesh position={[0, 3.85, 0]} castShadow>
        <cylinderGeometry args={[0.05, 0.10, 0.55, 12]} />
        <meshStandardMaterial color="#3a3324" roughness={0.42} metalness={0.78} />
      </mesh>
      {/* Gold orb finial */}
      <mesh position={[0, 4.18, 0]} castShadow>
        <sphereGeometry args={[0.07, 16, 12]} />
        <meshStandardMaterial
          color="#f8d24a"
          emissive="#ffb840"
          emissiveIntensity={0.6}
          roughness={0.22}
          metalness={0.92}
        />
      </mesh>
      {/* Tiny red aviation light — pulses slow */}
      <mesh position={[0, 4.34, 0]}>
        <sphereGeometry args={[0.03, 8, 6]} />
        <meshStandardMaterial color="#ff3030" emissive="#ff2a2a" emissiveIntensity={1.4} />
      </mesh>
    </group>
  );
}

// Art-deco tower — three steps + chevron crown.
//
// Phase 31: cornice rings added at each setback for the same art-deco
// horizontal rhythm as the centerpiece. Roof colour darkened slightly to
// reduce plastic-y look.
function ArtDecoTower({
  position,
  handle,
  rotationY = 0,
  height = 2.2,
}: { position: [number, number, number]; handle: TwinkleHandle; rotationY?: number; height?: number }) {
  const [px, , pz] = position;
  const baseH = height * 0.55;
  const midH = height * 0.30;
  const topH = height * 0.15;
  return (
    <group position={[px, 0, pz]} rotation={[0, rotationY, 0]}>
      <BoxBuilding position={[0, 0, 0]} size={[0.85, baseH, 0.85]} texKey="creamMid" handle={handle} />
      <CorniceRing y={baseH} width={0.88} depth={0.88} thickness={0.05} overhang={0.05} />
      <CorniceRing y={baseH + 0.04} width={0.70} depth={0.70} thickness={0.02} overhang={0.03} gold />

      <BoxBuilding position={[0, baseH, 0]} size={[0.65, midH, 0.65]} texKey="creamMid" handle={handle} />
      <CorniceRing y={baseH + midH} width={0.68} depth={0.68} thickness={0.04} overhang={0.04} />

      <BoxBuilding position={[0, baseH + midH, 0]} size={[0.42, topH, 0.42]} texKey="creamMid" handle={handle} />
      {/* Stepped pyramid roof */}
      <mesh position={[0, baseH + midH + topH + 0.06, 0]} castShadow>
        <coneGeometry args={[0.30, 0.18, 4]} />
        <meshStandardMaterial color="#4a4030" roughness={0.78} metalness={0.18} />
      </mesh>
      {/* Antenna */}
      <mesh position={[0, baseH + midH + topH + 0.30, 0]}>
        <cylinderGeometry args={[0.018, 0.025, 0.30, 6]} />
        <meshStandardMaterial color="#202020" roughness={0.55} metalness={0.6} />
      </mesh>
    </group>
  );
}

// Mid-rise — single box with a flat roof.
//
// Phase 31: wraps a slim parapet ring around the roof of taller mid-rises so
// the flat top doesn't read as a chopped-off cube. We add the parapet only
// when h ≥ 1.0 so squat tile-corner mid-rises don't get visually busy.
function MidRise({
  position,
  size,
  texKey,
  rotationY = 0,
  flicker,
  handle,
}: BoxBuildingProps) {
  const [px, py, pz] = position;
  const [w, h, d] = size;
  return (
    <group position={[px, py, pz]} rotation={[0, rotationY, 0]}>
      <BoxBuilding position={[0, 0, 0]} size={[w, h, d]} texKey={texKey} flicker={flicker} handle={handle} />
      {h >= 1.0 && (
        <CorniceRing y={h - 0.01} width={w} depth={d} thickness={0.06} overhang={0.045} />
      )}
    </group>
  );
}

// Townhouse — small box with a peaked roof.
function Townhouse({
  position,
  size,
  texKey,
  rotationY = 0,
  handle,
}: { position: [number, number, number]; size: [number, number, number]; texKey: keyof ReturnType<typeof getTextures>; rotationY?: number; handle: TwinkleHandle }) {
  const [px, , pz] = position;
  const [w, h, d] = size;
  return (
    <group position={[px, 0, pz]} rotation={[0, rotationY, 0]}>
      <BoxBuilding position={[0, 0, 0]} size={[w, h, d]} texKey={texKey} handle={handle} />
      {/* Simple gable roof from a thin box rotated 45° on Z */}
      <mesh position={[0, h + Math.min(w, d) * 0.18, 0]} rotation={[0, 0, Math.PI / 4]} castShadow>
        <boxGeometry args={[Math.min(w, d) * 0.72, Math.min(w, d) * 0.72, d * 0.98]} />
        <meshStandardMaterial color="#3d2a22" roughness={0.88} metalness={0.05} />
      </mesh>
    </group>
  );
}

// Theater marquee — bright glowing rectangle on a small base.
//
// Phase 20: the 7 bulbs do a sequential brighten/dim chase. Each bulb is
// offset by 250ms; period = 7 * 250ms = 1.75s. Driven by a single useFrame
// at this component's level.
function TheaterMarquee({ position, rotationY = 0 }: { position: [number, number, number]; rotationY?: number }) {
  const [px, , pz] = position;
  const NUM_BULBS = 7;
  const bulbMatRefs = useRef<(THREE.MeshStandardMaterial | null)[]>([]);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    const period = NUM_BULBS * 0.25; // 1.75s
    const u = (t % period) / period; // 0..1, the bright spot sweep
    for (let i = 0; i < NUM_BULBS; i++) {
      const m = bulbMatRefs.current[i];
      if (!m) continue;
      const myPhase = i / NUM_BULBS;
      let d = Math.abs(u - myPhase);
      if (d > 0.5) d = 1 - d;
      const k = Math.max(0, 1 - d / 0.18);
      m.emissiveIntensity = 0.35 + 2.4 * k;
    }
  });

  return (
    <group position={[px, 0, pz]} rotation={[0, rotationY, 0]}>
      {/* Base building */}
      <mesh position={[0, 0.45, 0]} castShadow receiveShadow>
        <boxGeometry args={[0.95, 0.9, 0.7]} />
        <meshStandardMaterial color="#3a2a22" roughness={0.85} metalness={0.05} />
      </mesh>
      {/* Marquee — wide glowing strip jutting out toward inside (-Z local) */}
      <mesh position={[0, 0.6, -0.42]} castShadow>
        <boxGeometry args={[1.1, 0.32, 0.20]} />
        <meshStandardMaterial
          color="#fff2a8"
          emissive="#ffd84d"
          emissiveIntensity={1.6}
          roughness={0.4}
          metalness={0.05}
        />
      </mesh>
      {/* Tiny "bulbs" — chase animation */}
      {Array.from({ length: NUM_BULBS }).map((_, i) => (
        <mesh key={i} position={[-0.45 + i * 0.15, 0.43, -0.52]}>
          <sphereGeometry args={[0.024, 10, 8]} />
          <meshStandardMaterial
            ref={(m) => { bulbMatRefs.current[i] = m; }}
            color="#ffe8a8"
            emissive="#ffd070"
            emissiveIntensity={1.0}
          />
        </mesh>
      ))}
      {/* Vertical sign behind */}
      <mesh position={[0, 1.05, 0.05]}>
        <boxGeometry args={[0.18, 0.5, 0.08]} />
        <meshStandardMaterial
          color="#cc2a2a"
          emissive="#ff4040"
          emissiveIntensity={1.2}
          roughness={0.45}
        />
      </mesh>
    </group>
  );
}

// Clocktower — slim square base, round clock face on a higher segment.
//
// Phase 31: clock head wears a small cornice; stone material reads stonier.
function Clocktower({ position, rotationY = 0, handle }: { position: [number, number, number]; rotationY?: number; handle: TwinkleHandle }) {
  const [px, , pz] = position;
  return (
    <group position={[px, 0, pz]} rotation={[0, rotationY, 0]}>
      <BoxBuilding position={[0, 0, 0]} size={[0.55, 1.6, 0.55]} texKey="stoneBeige" handle={handle} />
      <CorniceRing y={1.60} width={0.58} depth={0.58} thickness={0.05} overhang={0.05} />
      {/* Clock head — slightly wider */}
      <mesh position={[0, 1.78, 0]} castShadow>
        <boxGeometry args={[0.7, 0.36, 0.7]} />
        <meshStandardMaterial color="#bfb39a" roughness={0.85} metalness={0.0} />
      </mesh>
      <CorniceRing y={1.96} width={0.72} depth={0.72} thickness={0.035} overhang={0.04} />
      {/* Clock face (front) */}
      <mesh position={[0, 1.78, 0.36]}>
        <circleGeometry args={[0.15, 24]} />
        <meshStandardMaterial
          color="#fff2c8"
          emissive="#ffd070"
          emissiveIntensity={0.9}
          roughness={0.5}
        />
      </mesh>
      {/* Hands */}
      <mesh position={[0, 1.78, 0.365]}>
        <boxGeometry args={[0.012, 0.10, 0.005]} />
        <meshStandardMaterial color="#1a1a1a" />
      </mesh>
      <mesh position={[0.04, 1.78, 0.365]} rotation={[0, 0, Math.PI / 2.5]}>
        <boxGeometry args={[0.008, 0.075, 0.005]} />
        <meshStandardMaterial color="#1a1a1a" />
      </mesh>
      {/* Steeple */}
      <mesh position={[0, 2.13, 0]} castShadow>
        <coneGeometry args={[0.32, 0.5, 4]} />
        <meshStandardMaterial color="#3d2a22" roughness={0.85} metalness={0.05} />
      </mesh>
    </group>
  );
}

// Streetlamp — a tiny emissive sphere atop a thin cylinder, plus a low
// point light. Phase 21: emissive intensity ramps with nightFactor (off
// during day, on at twilight). Single shared driver below updates all lamp
// materials + point lights at once.
function Streetlamp({ position, registerBulb, registerLight }: {
  position: [number, number, number];
  registerBulb: (m: THREE.MeshStandardMaterial | null) => void;
  registerLight: (l: THREE.PointLight | null) => void;
}) {
  const [px, , pz] = position;
  return (
    <group position={[px, 0, pz]}>
      <mesh position={[0, 0.18, 0]} castShadow>
        <cylinderGeometry args={[0.012, 0.018, 0.36, 6]} />
        <meshStandardMaterial color="#202020" roughness={0.6} metalness={0.4} />
      </mesh>
      <mesh position={[0, 0.40, 0]}>
        <sphereGeometry args={[0.045, 10, 8]} />
        <meshStandardMaterial
          ref={registerBulb}
          color="#fff2c8"
          emissive="#ffd070"
          emissiveIntensity={0}
        />
      </mesh>
      {/* Phase 46: on mobile the emissive bulb alone reads as lit — 12
          extra point lights in every standard-material shader was the single
          biggest mobile shader cost. */}
      {!IS_MOBILE && (
        <pointLight
          ref={registerLight}
          position={[0, 0.42, 0]}
          intensity={0}
          distance={1.5}
          color="#ffaa55"
        />
      )}
    </group>
  );
}

// Phase 21: drives all streetlamp emissives + point lights from one shared
// scalar (dayNightShared.nightFactor).
function StreetlampDriver({ bulbs, lights }: {
  bulbs: React.MutableRefObject<(THREE.MeshStandardMaterial | null)[]>;
  lights: React.MutableRefObject<(THREE.PointLight | null)[]>;
}) {
  // Phase 27: streetlamps follow nightFactor (which itself only ramps over
  // ~30s of an 8-minute cycle). 5Hz is indistinguishable from 60Hz to the eye
  // and saves roughly a dozen material/light writes per frame.
  const _throttle = useMemo(() => makeThrottle(200), []);
  useFrame(() => {
    if (!_throttle()) return;
    const nf = dayNightShared.nightFactor;
    const bulbI = 1.5 * nf;
    const lightI = 0.18 * nf;
    for (const m of bulbs.current) if (m) m.emissiveIntensity = bulbI;
    for (const l of lights.current) if (l) l.intensity = lightI;
  });
  return null;
}

// Thin road strip — used to suggest streets between clusters.
function RoadStrip({
  position,
  size,
  rotationY = 0,
}: { position: [number, number, number]; size: [number, number]; rotationY?: number }) {
  const [px, , pz] = position;
  const [w, l] = size;
  return (
    <mesh position={[px, 0.012, pz]} rotation={[-Math.PI / 2, 0, rotationY]} receiveShadow>
      <planeGeometry args={[w, l]} />
      <meshStandardMaterial color="#1d1d22" roughness={0.92} metalness={0.05} />
    </mesh>
  );
}

// ---------------------------------------------------------------------------
// CityCenter — places everything.
// ---------------------------------------------------------------------------


// Phase 21: ramps the city-cluster warm point lights with nightFactor so the
// streets darken at midday and warm up at dusk. Same shared scalar pattern.
function WarmthDriver({ lights }: { lights: React.MutableRefObject<(THREE.PointLight | null)[]> }) {
  // Per-light max intensities (matches the original static values).
  const maxI = [0.40, 0.35, 0.25, 0.25, 0.25, 0.25];
  // Phase 27: nightFactor-driven only — 5Hz is plenty.
  const _throttle = useMemo(() => makeThrottle(200), []);
  useFrame(() => {
    if (!_throttle()) return;
    const nf = dayNightShared.nightFactor;
    for (let i = 0; i < lights.current.length; i++) {
      const l = lights.current[i];
      if (l) l.intensity = (maxI[i] ?? 0.25) * nf;
    }
  });
  return null;
}

// Phase 46: memoized like Skyline — no props, so per-broadcast re-renders
// of ~80 children were pure waste.
export const CityCenter = memo(function CityCenter() {
  // Stable refs to material lists for the twinkle driver.
  const handleRef = useRef<TwinkleHandle>({ base: [], fast: [] });
  // Reset between renders so we don't double-register on hot reload.
  handleRef.current = { base: [], fast: [] };

  // Phase 21: shared refs for streetlamp + warmth drivers.
  const lampBulbs = useRef<(THREE.MeshStandardMaterial | null)[]>([]);
  const lampLights = useRef<(THREE.PointLight | null)[]>([]);
  const warmth = useRef<(THREE.PointLight | null)[]>([]);

  return (
    <group>
      <TwinkleDriver handle={handleRef.current} />

      {/* CENTERPIECE SKYSCRAPER — placed at the +X,-Z free diagonal corner
          (opposite the chance deck which is at +X,+Z). This keeps it well
          out of the dice settlement zone. */}
      <CenterpieceSkyscraper position={[1.85, 0, -1.85]} handle={handleRef.current} />

      {/* MIRROR ART-DECO TOWER — at the -X,+Z free diagonal corner. */}
      <ArtDecoTower position={[-1.85, 0, 1.85]} handle={handleRef.current} height={2.6} />

      {/* SIDE-MIDPOINT CLUSTERS — pushed close to inner tile edges (z≈±3.0,
          x≈±3.0) so the central dice area stays clear. */}

      {/* +X side cluster */}
      <ArtDecoTower position={[3.05, 0, 0.0]} handle={handleRef.current} rotationY={Math.PI / 2} height={2.0} />
      <MidRise
        position={[3.0, 0, -0.85]}
        size={[0.65, 1.15, 0.55]}
        texKey="brickRed"
        rotationY={Math.PI / 2}
        handle={handleRef.current}
        flicker
      />
      <MidRise
        position={[3.05, 0, 0.85]}
        size={[0.55, 0.95, 0.55]}
        texKey="tanShort"
        rotationY={Math.PI / 2}
        handle={handleRef.current}
      />
      <Townhouse position={[3.10, 0, 1.55]} size={[0.45, 0.55, 0.45]} texKey="townhouseBrick" rotationY={Math.PI / 2} handle={handleRef.current} />

      {/* -X side cluster */}
      <MidRise
        position={[-3.05, 0, 0.85]}
        size={[0.65, 1.25, 0.55]}
        texKey="creamMid"
        rotationY={-Math.PI / 2}
        handle={handleRef.current}
        flicker
      />
      <MidRise
        position={[-3.0, 0, -0.85]}
        size={[0.55, 0.95, 0.55]}
        texKey="brickRed"
        rotationY={-Math.PI / 2}
        handle={handleRef.current}
      />
      <Townhouse position={[-3.10, 0, -1.55]} size={[0.45, 0.55, 0.45]} texKey="townhouseCream" rotationY={-Math.PI / 2} handle={handleRef.current} />

      {/* +Z side cluster */}
      <MidRise
        position={[0.0, 0, 3.05]}
        size={[0.7, 1.30, 0.55]}
        texKey="creamMid"
        handle={handleRef.current}
        flicker
      />
      <MidRise
        position={[0.85, 0, 3.05]}
        size={[0.55, 0.85, 0.55]}
        texKey="tanShort"
        handle={handleRef.current}
      />
      <MidRise
        position={[-0.85, 0, 3.05]}
        size={[0.55, 1.0, 0.55]}
        texKey="brickRed"
        handle={handleRef.current}
      />
      <Townhouse position={[1.55, 0, 3.10]} size={[0.45, 0.50, 0.45]} texKey="townhouseBrick" handle={handleRef.current} />
      <Townhouse position={[-1.55, 0, 3.10]} size={[0.45, 0.50, 0.45]} texKey="townhouseCream" handle={handleRef.current} />

      {/* -Z side cluster */}
      <MidRise
        position={[0.0, 0, -3.05]}
        size={[0.7, 1.20, 0.55]}
        texKey="creamMid"
        rotationY={Math.PI}
        handle={handleRef.current}
      />
      <MidRise
        position={[0.85, 0, -3.05]}
        size={[0.55, 0.95, 0.55]}
        texKey="brickRed"
        rotationY={Math.PI}
        handle={handleRef.current}
        flicker
      />
      <MidRise
        position={[-0.85, 0, -3.05]}
        size={[0.55, 0.85, 0.55]}
        texKey="tanShort"
        rotationY={Math.PI}
        handle={handleRef.current}
      />

      {/* LANDMARKS */}
      {/* Theater marquee on the -X side, facing +X (inward). */}
      <TheaterMarquee position={[-3.10, 0, 1.65]} rotationY={Math.PI / 2} />
      {/* Clocktower on the -Z side, slightly off-center. */}
      <Clocktower position={[-1.4, 0, -3.15]} rotationY={Math.PI} handle={handleRef.current} />

      {/* STREETS — thin dark strips along the inner perimeter, between
          clusters. These read as a faint ring road. */}
      <RoadStrip position={[3.55, 0, 0]} size={[0.18, 5.4]} rotationY={0} />
      <RoadStrip position={[-3.55, 0, 0]} size={[0.18, 5.4]} rotationY={0} />
      <RoadStrip position={[0, 0, 3.55]} size={[5.4, 0.18]} rotationY={0} />
      <RoadStrip position={[0, 0, -3.55]} size={[5.4, 0.18]} rotationY={0} />

      {/* STREETLAMPS — six positioned at cluster gaps. Phase 21: a single
          driver scales all bulbs + their point lights with nightFactor. */}
      <Streetlamp position={[3.55, 0, 1.0]} registerBulb={(m) => { lampBulbs.current[0] = m; }} registerLight={(l) => { lampLights.current[0] = l; }} />
      <Streetlamp position={[3.55, 0, -1.0]} registerBulb={(m) => { lampBulbs.current[1] = m; }} registerLight={(l) => { lampLights.current[1] = l; }} />
      <Streetlamp position={[-3.55, 0, 1.0]} registerBulb={(m) => { lampBulbs.current[2] = m; }} registerLight={(l) => { lampLights.current[2] = l; }} />
      <Streetlamp position={[-3.55, 0, -1.0]} registerBulb={(m) => { lampBulbs.current[3] = m; }} registerLight={(l) => { lampLights.current[3] = l; }} />
      <Streetlamp position={[1.0, 0, 3.55]} registerBulb={(m) => { lampBulbs.current[4] = m; }} registerLight={(l) => { lampLights.current[4] = l; }} />
      <Streetlamp position={[-1.0, 0, -3.55]} registerBulb={(m) => { lampBulbs.current[5] = m; }} registerLight={(l) => { lampLights.current[5] = l; }} />
      <StreetlampDriver bulbs={lampBulbs} lights={lampLights} />

      {/* AMBIENT WARMTH — a few low-intensity warm point lights inside the
          city clusters. Kept small (distance ~3) so they don't bleed onto
          the player tokens. Phase 21: registered with the warmth driver so
          they ramp on/off with nightFactor. */}
      {/* Phase 46: warmth lights skipped on mobile (see Streetlamp). */}
      {!IS_MOBILE && (
        <>
          <pointLight ref={(l) => { warmth.current[0] = l; }} position={[1.85, 1.4, -1.85]} intensity={0} distance={3.2} color="#ffaa55" />
          <pointLight ref={(l) => { warmth.current[1] = l; }} position={[-1.85, 1.2, 1.85]} intensity={0} distance={2.8} color="#ffaa55" />
          <pointLight ref={(l) => { warmth.current[2] = l; }} position={[3.0, 0.9, 0.0]} intensity={0} distance={2.2} color="#ffbb66" />
          <pointLight ref={(l) => { warmth.current[3] = l; }} position={[-3.0, 0.9, 0.0]} intensity={0} distance={2.2} color="#ffbb66" />
          <pointLight ref={(l) => { warmth.current[4] = l; }} position={[0.0, 0.9, 3.0]} intensity={0} distance={2.2} color="#ffbb66" />
          <pointLight ref={(l) => { warmth.current[5] = l; }} position={[0.0, 0.9, -3.0]} intensity={0} distance={2.2} color="#ffbb66" />
        </>
      )}
      <WarmthDriver lights={warmth} />
    </group>
  );
});
