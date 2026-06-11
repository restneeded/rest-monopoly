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
//
// PHASE 47 — CITY PERSONALITY PASS:
//   - Facade painting moved to cityTextures.ts: THREE neutral near-white
//     window-grid variants, painted ONCE from a seeded mulberry32 stream so
//     every client sees pixel-identical facades.
//   - Per-building tint: each building deterministically picks one of the 8
//     CITY_TINTS (muted, desaturated Monopoly-group colors — brownstone,
//     slate, sage, brick) via mulberry32(buildingIndex). Materials are cached
//     module-level per (variant, tint), so ~20 buildings share ~a dozen side
//     materials + ONE roof material.
//   - Lit windows now peak in the mild-bloom band (1.2–1.6 with the 0.85
//     bloom threshold) at full night; by day the grid reads as dark glass.
//   - Deterministic rooftop props: water towers on ~25% of mid/tall flat
//     roofs, AC units on the rest. Pure decoration, castShadow false.
//   - Center plaza emblem: gold embossed MONOPOLY plane + thin gold ring at
//     the board's dead center (see CenterEmblem for clearance math).
//
// PHASE 49 — GROUP-COLOR READABILITY PASS (mobile audit: "generic brown/tan
// boxes" — the muted palette failed at the ~17-unit game camera):
//   - CITY_TINTS went BOLD (see cityTextures.ts) so each building calls its
//     Monopoly group from across the board.
//   - Tint assignment rebuilt: the Phase 47 raw-hash pick dealt red 5×,
//     brown 4×, and green/pink ZERO times across 17 buildings. Now a
//     mulberry32-seeded Fisher–Yates over two full palette cycles (TINT_DECK)
//     gives every group exactly two buildings on bi 1–16, with the seed
//     searched offline so no spatial neighbors share a tint or near-hue
//     family and every cluster's tints are all distinct.
//   - HEIGHT RHYTHM: per-building multipliers (~0.65×–1.55×, RHYTHM table +
//     seeded jitter) give each cluster one tall landmark and one squat
//     member. The -Z (far-side) cluster is pinned under its existing 1.2u
//     ceiling — the sightline from the default camera to the far-edge tiles
//     crosses z=-3.05 at y≈1.0, so that cluster sits AT the clearance limit.
//   - ROOFLINE: flat roofs get a 4-strip parapet rim ~0.028 proud of the
//     roof edge in a darker shade of the wall tint; the squat tier
//     (post-rhythm h < 0.7 — the shortest ~30%) gets a pyramid roof instead
//     (4-segment cone rotated 45°, Board.tsx HouseArchitecture-style).
//     Water towers / AC units stay on the roofs that remain flat.

import { useFrame } from "@react-three/fiber";
import { memo, useMemo, useRef } from "react";
import * as THREE from "three";
import {
  CITY_TINTS,
  TINT_OCHRE,
  getCityFacades,
  getEmblemTexture,
  mulberry32,
} from "./cityTextures";
import { dayNightShared } from "./DayNightCycle";
import { IS_MOBILE, makeThrottle } from "./perf";

// Solid roof color — dark grey, no windows. Used for top faces.
const ROOF_COLOR = "#23232a";

// ---------------------------------------------------------------------------
// Phase 47: shared facade materials.
//
// The old system painted one canvas pair per palette and built one material
// pair PER BUILDING. Now cityTextures.ts paints three neutral facade
// variants once, and per-building personality comes from material.color
// tinting (multiplies the near-white albedo) with the bold Monopoly-group
// palette. Materials are cached module-level per (variant, tint) pair.
// Fast-flicker buildings get a private clone (same textures, own
// emissiveIntensity) so their twinkle phase doesn't drag every same-tint
// sibling along with it.
// ---------------------------------------------------------------------------

interface FacadeMaterials {
  side: THREE.MeshStandardMaterial;
  /** Box face order: [+X, -X, +Y, -Y, +Z, -Z]. */
  array: THREE.Material[];
}

// ONE roof material for the whole city (was: one per building).
const _roofMat = new THREE.MeshStandardMaterial({
  color: ROOF_COLOR,
  roughness: 0.88,
  metalness: 0.05,
});

const _facadeCache = new Map<string, FacadeMaterials>();

function getFacadeMaterials(variant: number, tintIdx: number, cloneKey?: number): FacadeMaterials {
  const key = cloneKey === undefined ? `${variant}|${tintIdx}` : `${variant}|${tintIdx}|f${cloneKey}`;
  const hit = _facadeCache.get(key);
  if (hit) return hit;
  const tex = getCityFacades()[variant];
  // Stone facades aren't metallic; emissive base stays warm-cream so the
  // lit-window mask isn't recoloured. Intensity starts at 0 — the
  // TwinkleDriver owns it (windows are dark glass by day).
  const side = new THREE.MeshStandardMaterial({
    map: tex.albedo,
    emissiveMap: tex.emissive,
    emissive: new THREE.Color("#fff7d8"),
    emissiveIntensity: 0,
    color: new THREE.Color(CITY_TINTS[tintIdx]),
    roughness: 0.92,
    metalness: 0.0,
  });
  const made: FacadeMaterials = { side, array: [side, side, _roofMat, _roofMat, side, side] };
  _facadeCache.set(key, made);
  return made;
}

// Phase 49: deterministic per-building tint pick, rebuilt as a BALANCED DECK.
// The Phase 47 raw-hash pick decorrelated neighbors but distributed terribly:
// across bi 1–17 it dealt red 5×, brown 4×, and green and pink never — fatal
// for "identify property groups by building color". TINT_DECK is two full
// palette cycles shuffled by a seeded Fisher–Yates (same seed on every client
// → identical city), so each of the 8 groups gets EXACTLY two buildings on
// bi 1–16. Seed 0x49230 was searched offline against the cluster layout so:
//   - no spatially adjacent pair shares a tint or a near-hue family
//     (brown/orange/red warm trio, light-blue/blue, red/pink, orange/yellow),
//   - each cluster's tints are all distinct,
//   - neither building flanking the ochre-pinned centerpiece (bi 3, 15) is
//     itself ochre.
// Resulting deal: +X red/green/yellow/pink · -X yellow/lt-blue/brown ·
// +Z red/blue/orange/lt-blue/green · -Z pink/orange/blue/brown.
const TINT_DECK: number[] = (() => {
  const d = [0, 1, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5, 6, 7];
  const rng = mulberry32(0x49230);
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
})();

function pickTintIdx(bi: number): number {
  // bi 0 is the centerpiece and always pins an explicit tintIdx, but keep the
  // modulo non-negative anyway so a future bi=0 caller can't index deck[-1].
  return TINT_DECK[(((bi - 1) % TINT_DECK.length) + TINT_DECK.length) % TINT_DECK.length];
}

// ---------------------------------------------------------------------------
// Phase 49: HEIGHT RHYTHM — per-building multipliers on the Phase 19 base
// heights so each cluster's skyline has one tall landmark, one squat member,
// and a varied middle instead of a uniform block row. Hand-assigned by height
// rank (the boost never lands on a cluster's current tallest, which already
// defines its ceiling) and clamped against the camera sightlines:
//   - default camera [0, 11.5, 13] → far-edge tiles (z≈-4.5) clears y≈3.0 at
//     x≈±3 side clusters, y≈2.7 over the +Z (near) cluster to the plaza, but
//     only y≈1.0 over the -Z (far) cluster — that cluster is AT the clearance
//     limit, so its boost is capped to keep post-multiplier max ≤ the
//     existing 1.2u ceiling (the 1.6-tall clocktower landmark was already
//     grandfathered there by Phase 19).
// ---------------------------------------------------------------------------
const RHYTHM: Record<number, number> = {
  // +X cluster — tower bi2 keeps the crown (×0.95), mid-rise bi3 becomes the
  // boosted landmark (1.15 → ~1.78 < tower's 1.9 < clearance 3.0).
  2: 0.95, 3: 1.55, 4: 0.70, 5: 0.80,
  // -X cluster — bi6 1.25 → ~1.75 (clearance ≈3.7), bi7 squat, bi8 cottage.
  6: 1.40, 7: 0.65, 8: 0.90,
  // +Z cluster — bi9 1.3 → ~1.76 (clearance ≈2.7), bi10 squat, townhouses
  // split tall/short so the front row isn't twins.
  9: 1.35, 10: 0.70, 11: 0.95, 12: 0.75, 13: 1.25,
  // -Z cluster (far side, AT the clearance limit): boost capped — bi16
  // 0.85 → ~1.16 stays under the existing 1.2 ceiling; the clocktower
  // remains this cluster's tall landmark.
  14: 0.85, 15: 0.68, 16: 1.36,
};

/** Phase 49: rhythm-adjusted height. Applied at the CALL SITE so everything
 *  derived from height (facade-variant pick, parapet-vs-peak split, rooftop
 *  props, gable position) sees the final value. The ±3% mulberry32 jitter
 *  keeps rows from reading machine-stamped while the curated table keeps the
 *  guarantees; both are pure functions of bi, so every client agrees. */
function rh(bi: number, h: number): number {
  const m = RHYTHM[bi] ?? 1;
  return h * m * (0.97 + mulberry32(Math.imul(bi + 1, 0x9e3779b1))() * 0.06);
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

// Phase 47: materials are SHARED across buildings now, so dedupe on
// registration — otherwise the centerpiece's four tiers would queue the same
// material four times (harmless writes, but wasted ones). Arrays are tiny
// (≤ a dozen entries) and this runs at render time only.
function pushFast(handle: TwinkleHandle, mat: THREE.MeshStandardMaterial | undefined) {
  if (mat && !handle.fast.includes(mat)) handle.fast.push(mat);
}
function pushBase(handle: TwinkleHandle, mat: THREE.MeshStandardMaterial | undefined) {
  if (mat && !handle.base.includes(mat)) handle.base.push(mat);
}

function TwinkleDriver({ handle }: { handle: TwinkleHandle }) {
  // Phase 27: split into slow / fast updates. The "base" breathing is a 7s
  // sin wave and runs at 30Hz (the eye cannot resolve sub-frame differences
  // at that envelope). The "fast" flickers — 3.2s period — keep a full 60Hz
  // cadence so they read as a proper twinkle. nightFactor is read fresh each
  // frame either way.
  // Phase 46: memoized — bare body calls reset the throttle every re-render.
  // Phase 47: intensity band lifted into mild bloom (threshold 0.85): base
  // breathes 1.26–1.50 at full night, flickers swing 1.16–1.64. By day
  // (nightFactor 0) everything is 0 and the grids read as dark glass.
  const _baseThrottle = useMemo(() => makeThrottle(33), []);
  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    const nf = dayNightShared.nightFactor;
    if (_baseThrottle()) {
      const slow = (1.38 + Math.sin(t * (Math.PI * 2 / 7)) * 0.12) * nf;
      for (const m of handle.base) {
        m.emissiveIntensity = slow;
      }
    }
    for (let i = 0; i < handle.fast.length; i++) {
      const m = handle.fast[i];
      const phase = i * 1.37;
      const f = (1.4 + Math.sin(t * (Math.PI * 2 / 3.2) + phase) * 0.24) * nf;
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
  /** Phase 47: building index — seeds the deterministic tint pick. Tiers of
   *  one logical building share a bi so the whole tower is one color. */
  bi: number;
  /** Phase 49: facade variant — 0 tall 3×9 grid, 1 mid 2×5, 2 low 2×3. */
  variant?: 0 | 1 | 2;
  /** Phase 47: pin a specific palette entry (landmarks stay curated). */
  tintIdx?: number;
  rotationY?: number;
  flicker?: boolean;
  handle: TwinkleHandle;
}

function BoxBuilding({ position, size, bi, variant = 1, tintIdx, rotationY = 0, flicker, handle }: BoxBuildingProps) {
  // Phase 47: materials come from the module-level cache (no useMemo — the
  // cache IS the memo, and it's shared across buildings). Flicker buildings
  // key a private clone so their twinkle phase stays per-building.
  const mats = getFacadeMaterials(variant, tintIdx ?? pickTintIdx(bi), flicker ? bi : undefined);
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

  // Phase 47: the landmark pins to the yellow-group tint — a sage or mauve
  // Empire State silhouette read as a toy in testing. Phase 49: that tint is
  // now warm ochre (bold palette), so the tower doubles as the yellow
  // group's ambassador; its silhouette + spire keep it reading "landmark".
  return (
    <group position={[px, 0, pz]}>
      {/* Tier 1 (base, 1.0 wide, h=1.4 → top at y=1.4) */}
      <BoxBuilding position={[0, 0, 0]} size={[1.0, 1.4, 1.0]} bi={0} variant={0} tintIdx={TINT_OCHRE} handle={handle} />
      {/* Cornice between tier 1 and tier 2 — wider than tier 2's footprint. */}
      <CorniceRing y={1.40} width={1.04} depth={1.04} thickness={0.07} overhang={0.06} />
      <CorniceRing y={1.46} width={0.84} depth={0.84} thickness={0.025} overhang={0.04} gold />

      {/* Tier 2 (h=1.05 → top at y=2.45) */}
      <BoxBuilding position={[0, 1.4, 0]} size={[0.78, 1.05, 0.78]} bi={0} variant={0} tintIdx={TINT_OCHRE} handle={handle} />
      {/* Cornice between tier 2 and tier 3. */}
      <CorniceRing y={2.45} width={0.82} depth={0.82} thickness={0.06} overhang={0.05} />
      <CorniceRing y={2.50} width={0.62} depth={0.62} thickness={0.022} overhang={0.035} gold />

      {/* Tier 3 (h=0.7 → top at y=3.15) */}
      <BoxBuilding position={[0, 2.45, 0]} size={[0.55, 0.7, 0.55]} bi={0} variant={1} tintIdx={TINT_OCHRE} handle={handle} />
      {/* Cornice between tier 3 and tier 4. */}
      <CorniceRing y={3.15} width={0.58} depth={0.58} thickness={0.05} overhang={0.04} />
      <CorniceRing y={3.19} width={0.36} depth={0.36} thickness={0.02} overhang={0.03} gold />

      {/* Tier 4 (h=0.32 → top at y=3.47, but the spire base sits at 3.85 = 3.15+0.7?
          Original spire was placed at y=3.85; tier4 was 0.32 tall starting at 3.15.
          We keep the spire base position unchanged. */}
      <BoxBuilding position={[0, 3.15, 0]} size={[0.30, 0.32, 0.30]} bi={0} variant={1} tintIdx={TINT_OCHRE} handle={handle} />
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
  bi,
  rotationY = 0,
  height = 2.2,
}: { position: [number, number, number]; handle: TwinkleHandle; bi: number; rotationY?: number; height?: number }) {
  const [px, , pz] = position;
  const baseH = height * 0.55;
  const midH = height * 0.30;
  const topH = height * 0.15;
  // Phase 47: all three tiers share `bi`, so the tower tints as one building.
  return (
    <group position={[px, 0, pz]} rotation={[0, rotationY, 0]}>
      <BoxBuilding position={[0, 0, 0]} size={[0.85, baseH, 0.85]} bi={bi} variant={1} handle={handle} />
      <CorniceRing y={baseH} width={0.88} depth={0.88} thickness={0.05} overhang={0.05} />
      <CorniceRing y={baseH + 0.04} width={0.70} depth={0.70} thickness={0.02} overhang={0.03} gold />

      <BoxBuilding position={[0, baseH, 0]} size={[0.65, midH, 0.65]} bi={bi} variant={1} handle={handle} />
      <CorniceRing y={baseH + midH} width={0.68} depth={0.68} thickness={0.04} overhang={0.04} />

      <BoxBuilding position={[0, baseH + midH, 0]} size={[0.42, topH, 0.42]} bi={bi} variant={2} handle={handle} />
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

// ---------------------------------------------------------------------------
// Phase 47: rooftop dressing — deterministic per-building props so flat
// roofs stop reading as chopped-off boxes. ~25% of mid/tall flat roofs get a
// classic NYC water tower (tank + conical lid + 4 legs); the rest get 1–2
// AC units. All decorative: castShadow false everywhere, shared geometries
// and materials, choices seeded by building index so every client agrees.
// ---------------------------------------------------------------------------

const _tankGeo = new THREE.CylinderGeometry(0.075, 0.075, 0.11, 10);
const _tankLidGeo = new THREE.ConeGeometry(0.084, 0.06, 10);
const _legGeo = new THREE.CylinderGeometry(0.007, 0.007, 0.07, 5);
const _acGeo = new THREE.BoxGeometry(0.11, 0.05, 0.09);
const _tankMat = new THREE.MeshStandardMaterial({ color: "#6e4f38", roughness: 0.85, metalness: 0.05 }); // weathered cedar
const _tankLidMat = new THREE.MeshStandardMaterial({ color: "#46474e", roughness: 0.80, metalness: 0.20 });
const _acMat = new THREE.MeshStandardMaterial({ color: "#9aa0a6", roughness: 0.60, metalness: 0.50 });

function RooftopProps({ bi, h, w, d }: { bi: number; h: number; w: number; d: number }) {
  // Fresh seeded stream per building — branch decisions and offsets are all
  // pure functions of bi, so every client places identical props.
  const rng = mulberry32(0x47b00 + bi * 7919);
  const wantsTower = rng() < 0.25 && h >= 0.9;
  const ox = (rng() - 0.5) * w * 0.35;
  const oz = (rng() - 0.5) * d * 0.35;
  const yaw = (rng() - 0.5) * 1.2;

  if (wantsTower) {
    // Legs (h 0.07) → tank (h 0.11) → lid (h 0.06), stacked from the roof.
    return (
      <group position={[ox, 0, oz]} rotation={[0, yaw, 0]}>
        <mesh geometry={_legGeo} material={_tankMat} position={[-0.05, h + 0.035, -0.05]} castShadow={false} />
        <mesh geometry={_legGeo} material={_tankMat} position={[0.05, h + 0.035, -0.05]} castShadow={false} />
        <mesh geometry={_legGeo} material={_tankMat} position={[-0.05, h + 0.035, 0.05]} castShadow={false} />
        <mesh geometry={_legGeo} material={_tankMat} position={[0.05, h + 0.035, 0.05]} castShadow={false} />
        <mesh geometry={_tankGeo} material={_tankMat} position={[0, h + 0.125, 0]} castShadow={false} />
        <mesh geometry={_tankLidGeo} material={_tankLidMat} position={[0, h + 0.21, 0]} castShadow={false} />
      </group>
    );
  }

  // AC units — one always, a second on a coin flip, pushed to the other side.
  const second = rng() < 0.5;
  const ox2 = -ox * 0.8 + (rng() - 0.5) * w * 0.2;
  const oz2 = -oz * 0.8 + (rng() - 0.5) * d * 0.2;
  return (
    <group>
      <mesh geometry={_acGeo} material={_acMat} position={[ox, h + 0.025, oz]} rotation={[0, yaw, 0]} castShadow={false} />
      {second && (
        <mesh geometry={_acGeo} material={_acMat} position={[ox2, h + 0.025, oz2]} rotation={[0, -yaw * 0.7, 0]} castShadow={false} />
      )}
    </group>
  );
}

// ---------------------------------------------------------------------------
// Phase 49: roofline silhouette — parapet rims on flat roofs, pyramid roofs
// on the squat tier. The Phase 31 limestone CorniceRing on mid-rise roofs was
// a full covering box, so every roof top read as the same flat tan slab; the
// parapet is a hollow 4-strip ring instead, leaving the dark roof visible.
// ---------------------------------------------------------------------------

// Parapet coping materials — a step darker than the wall tint so the rim
// reads as built masonry. Cached per tint (≤8 ever exist), like the facades.
const _parapetMats = new Map<number, THREE.MeshStandardMaterial>();
function getParapetMat(tintIdx: number): THREE.MeshStandardMaterial {
  let m = _parapetMats.get(tintIdx);
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color: new THREE.Color(CITY_TINTS[tintIdx]).multiplyScalar(0.72),
      roughness: 0.9,
      metalness: 0.0,
    });
    _parapetMats.set(tintIdx, m);
  }
  return m;
}

// ONE shared slate material for all pyramid roofs (Townhouse gable family).
const _peakMat = new THREE.MeshStandardMaterial({
  color: "#3f3028",
  roughness: 0.86,
  metalness: 0.05,
});

const PARA_T = 0.035; // strip plan thickness
const PARA_H = 0.055; // strip height — centered on the roof line → 0.028 proud

/** Phase 49: four thin coping strips ringing the roof edge, ~0.028 proud of
 *  the roof plane. The x-running strips span the corners; the z-running pair
 *  butts against them. Pure decoration: castShadow false, shared material. */
function ParapetRim({ w, d, h, tintIdx }: { w: number; d: number; h: number; tintIdx: number }) {
  const mat = getParapetMat(tintIdx);
  const lx = w + PARA_T * 2;
  return (
    <group position={[0, h, 0]}>
      <mesh material={mat} position={[0, 0, d / 2 + PARA_T / 2]} castShadow={false}>
        <boxGeometry args={[lx, PARA_H, PARA_T]} />
      </mesh>
      <mesh material={mat} position={[0, 0, -(d / 2 + PARA_T / 2)]} castShadow={false}>
        <boxGeometry args={[lx, PARA_H, PARA_T]} />
      </mesh>
      <mesh material={mat} position={[w / 2 + PARA_T / 2, 0, 0]} castShadow={false}>
        <boxGeometry args={[PARA_T, PARA_H, d]} />
      </mesh>
      <mesh material={mat} position={[-(w / 2 + PARA_T / 2), 0, 0]} castShadow={false}>
        <boxGeometry args={[PARA_T, PARA_H, d]} />
      </mesh>
    </group>
  );
}

// Mid-rise — single box, flat roof + parapet, or pyramid roof on the squat tier.
//
// Phase 47: flat roofs get deterministic rooftop props (water tower / AC).
// Phase 49: the limestone roof-covering cornice is gone — flat roofs wear a
// tint-matched ParapetRim; post-rhythm h < 0.7 (the shortest ~30% of the
// city) gets a Board.tsx-HouseArchitecture-style square pyramid instead.
// Pitched roofs drop their rooftop props (nothing perches on a peak); the
// roofs that remain flat keep the same bi-seeded water-tower/AC picks.
function MidRise({
  position,
  size,
  bi,
  variant,
  rotationY = 0,
  flicker,
  handle,
}: BoxBuildingProps) {
  const [px, py, pz] = position;
  const [w, h, d] = size;
  // Phase 47: short mid-rises read better with the low window grid.
  // Phase 49: the rhythm-boosted ~1.75u landmarks graduate to the tall grid
  // so their storey scale matches their new height. (bi 3/6/9 — the only
  // mid-rises that reach 1.5 — are all flicker buildings with private
  // material clones, so this adds no shared-material cache entries.)
  const v = variant ?? (h >= 1.5 ? 0 : h >= 1.0 ? 1 : 2);
  const tintIdx = pickTintIdx(bi);
  const peaked = h < 0.7;
  // 4-segment cone rotated 45° = square pyramid; corners land on the box
  // diagonals, so radius 0.78·min(w,d) ≈ half-diagonal + a small eave.
  const peakR = Math.min(w, d) * 0.78;
  const peakH = Math.min(w, d) * 0.42;
  return (
    <group position={[px, py, pz]} rotation={[0, rotationY, 0]}>
      <BoxBuilding position={[0, 0, 0]} size={[w, h, d]} bi={bi} variant={v} tintIdx={tintIdx} flicker={flicker} handle={handle} />
      {peaked ? (
        <mesh position={[0, h + peakH / 2, 0]} rotation={[0, Math.PI / 4, 0]} castShadow={false} material={_peakMat}>
          <coneGeometry args={[peakR, peakH, 4]} />
        </mesh>
      ) : (
        <>
          <ParapetRim w={w} d={d} h={h} tintIdx={tintIdx} />
          <RooftopProps bi={bi} h={h} w={w} d={d} />
        </>
      )}
    </group>
  );
}

// Townhouse — small box with a peaked roof.
function Townhouse({
  position,
  size,
  bi,
  rotationY = 0,
  handle,
}: { position: [number, number, number]; size: [number, number, number]; bi: number; rotationY?: number; handle: TwinkleHandle }) {
  const [px, , pz] = position;
  const [w, h, d] = size;
  return (
    <group position={[px, 0, pz]} rotation={[0, rotationY, 0]}>
      <BoxBuilding position={[0, 0, 0]} size={[w, h, d]} bi={bi} variant={2} handle={handle} />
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
function Clocktower({ position, bi, rotationY = 0, handle }: { position: [number, number, number]; bi: number; rotationY?: number; handle: TwinkleHandle }) {
  const [px, , pz] = position;
  return (
    <group position={[px, 0, pz]} rotation={[0, rotationY, 0]}>
      <BoxBuilding position={[0, 0, 0]} size={[0.55, 1.6, 0.55]} bi={bi} variant={1} handle={handle} />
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
// Phase 47: plaza emblem — classic gold embossed MONOPOLY at dead center.
//
// CLEARANCE: the corner landmarks sit at (±1.85, ∓1.85) with ~1.0-wide bases
// (inner corners ≈1.9 from center) and the card decks at (±1.85, ±1.85)
// reach inward to ≈2.0 (card half-diagonal ≈0.64). The plaza is therefore
// clear to r≈1.9: the ring tops out at r=1.56 and the lettering plane
// (2.7 × 0.675 — plane corners at r≈1.40) stays inside the ring.
//
// Z-FIGHTING: the felt overlays live at y 0.001–0.0025, so the emblem sits
// at y=0.004 with depthWrite off + polygonOffset (transparent plane renders
// after the opaque felt anyway); the ring gets polygonOffset too. Dice
// rolling across the plaza pass over the flat plane harmlessly.
//
// YAW: rotation [-PI/2, 0, +PI/4] (three.js XYZ order applies the Z spin in
// texture space BEFORE laying the plane flat) runs the lettering along the
// (-X,+Z) → (+X,-Z) diagonal — the building diagonal, perpendicular to the
// deck diagonal — which reads left-to-right RISING from the default camera
// at [0, 11.5, 13]. -PI/4 would read descending.
// ---------------------------------------------------------------------------

let _emblemMat: THREE.MeshStandardMaterial | null = null;
let _emblemRingMat: THREE.MeshStandardMaterial | null = null;

function getEmblemMats(): { emblem: THREE.MeshStandardMaterial; ring: THREE.MeshStandardMaterial } {
  if (!_emblemMat || !_emblemRingMat) {
    _emblemMat = new THREE.MeshStandardMaterial({
      map: getEmblemTexture(),
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      metalness: 0.85,
      roughness: 0.30,
      envMapIntensity: 1.5,
      // Tiny static emissive so the gold doesn't vanish at midnight — far
      // below the 0.85 bloom threshold, so the emblem itself never blooms.
      emissive: new THREE.Color("#3a2c10"),
      emissiveIntensity: 0.35,
    });
    // Matches the board's gold trim ring (Board.tsx: metalness 0.9 / rough 0.22).
    _emblemRingMat = new THREE.MeshStandardMaterial({
      color: "#d4af37",
      metalness: 0.9,
      roughness: 0.25,
      envMapIntensity: 1.5,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      side: THREE.DoubleSide,
    });
  }
  return { emblem: _emblemMat, ring: _emblemRingMat };
}

function CenterEmblem() {
  const mats = getEmblemMats(); // module-cached — render is allocation-free
  return (
    <group>
      <mesh position={[0, 0.004, 0]} rotation={[-Math.PI / 2, 0, Math.PI / 4]} material={mats.emblem}>
        <planeGeometry args={[2.7, 0.675]} />
      </mesh>
      {/* Thin ornamental ring framing the plaza, like the outer board trim. */}
      <mesh position={[0, 0.0035, 0]} rotation={[-Math.PI / 2, 0, 0]} material={mats.ring}>
        <ringGeometry args={[1.5, 1.56, 96]} />
      </mesh>
    </group>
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

      {/* Phase 47: gold MONOPOLY emblem + ring in the clear plaza center. */}
      <CenterEmblem />

      {/* CENTERPIECE SKYSCRAPER — placed at the +X,-Z free diagonal corner
          (opposite the chance deck which is at +X,+Z). This keeps it well
          out of the dice settlement zone. */}
      {/* Phase 47: bi indices 0–17 below are stable building ids — they seed
          the deterministic tint + rooftop-prop picks. Don't renumber. */}
      <CenterpieceSkyscraper position={[1.85, 0, -1.85]} handle={handleRef.current} />

      {/* MIRROR ART-DECO TOWER — at the -X,+Z free diagonal corner. */}
      <ArtDecoTower bi={1} position={[-1.85, 0, 1.85]} handle={handleRef.current} height={2.6} />

      {/* SIDE-MIDPOINT CLUSTERS — pushed close to inner tile edges (z≈±3.0,
          x≈±3.0) so the central dice area stays clear. */}

      {/* Phase 49: cluster heights run through rh(bi, base) — the second
          argument is the original Phase 19 base height; RHYTHM does the rest.
          Resulting skylines (≈): +X 1.9/1.8/0.66/0.44 · -X 1.75/0.62/0.50 ·
          +Z 1.76/0.60/0.95/0.38/0.63 · -Z 1.02/0.65/1.16 + clocktower. */}

      {/* +X side cluster */}
      <ArtDecoTower bi={2} position={[3.05, 0, 0.0]} handle={handleRef.current} rotationY={Math.PI / 2} height={rh(2, 2.0)} />
      <MidRise
        bi={3}
        position={[3.0, 0, -0.85]}
        size={[0.65, rh(3, 1.15), 0.55]}
        rotationY={Math.PI / 2}
        handle={handleRef.current}
        flicker
      />
      <MidRise
        bi={4}
        position={[3.05, 0, 0.85]}
        size={[0.55, rh(4, 0.95), 0.55]}
        rotationY={Math.PI / 2}
        handle={handleRef.current}
      />
      <Townhouse bi={5} position={[3.10, 0, 1.55]} size={[0.45, rh(5, 0.55), 0.45]} rotationY={Math.PI / 2} handle={handleRef.current} />

      {/* -X side cluster */}
      <MidRise
        bi={6}
        position={[-3.05, 0, 0.85]}
        size={[0.65, rh(6, 1.25), 0.55]}
        rotationY={-Math.PI / 2}
        handle={handleRef.current}
        flicker
      />
      <MidRise
        bi={7}
        position={[-3.0, 0, -0.85]}
        size={[0.55, rh(7, 0.95), 0.55]}
        rotationY={-Math.PI / 2}
        handle={handleRef.current}
      />
      <Townhouse bi={8} position={[-3.10, 0, -1.55]} size={[0.45, rh(8, 0.55), 0.45]} rotationY={-Math.PI / 2} handle={handleRef.current} />

      {/* +Z side cluster */}
      <MidRise
        bi={9}
        position={[0.0, 0, 3.05]}
        size={[0.7, rh(9, 1.30), 0.55]}
        handle={handleRef.current}
        flicker
      />
      <MidRise
        bi={10}
        position={[0.85, 0, 3.05]}
        size={[0.55, rh(10, 0.85), 0.55]}
        handle={handleRef.current}
      />
      <MidRise
        bi={11}
        position={[-0.85, 0, 3.05]}
        size={[0.55, rh(11, 1.0), 0.55]}
        handle={handleRef.current}
      />
      <Townhouse bi={12} position={[1.55, 0, 3.10]} size={[0.45, rh(12, 0.50), 0.45]} handle={handleRef.current} />
      <Townhouse bi={13} position={[-1.55, 0, 3.10]} size={[0.45, rh(13, 0.50), 0.45]} handle={handleRef.current} />

      {/* -Z side cluster */}
      <MidRise
        bi={14}
        position={[0.0, 0, -3.05]}
        size={[0.7, rh(14, 1.20), 0.55]}
        rotationY={Math.PI}
        handle={handleRef.current}
      />
      <MidRise
        bi={15}
        position={[0.85, 0, -3.05]}
        size={[0.55, rh(15, 0.95), 0.55]}
        rotationY={Math.PI}
        handle={handleRef.current}
        flicker
      />
      <MidRise
        bi={16}
        position={[-0.85, 0, -3.05]}
        size={[0.55, rh(16, 0.85), 0.55]}
        rotationY={Math.PI}
        handle={handleRef.current}
      />

      {/* LANDMARKS */}
      {/* Theater marquee on the -X side, facing +X (inward). */}
      <TheaterMarquee position={[-3.10, 0, 1.65]} rotationY={Math.PI / 2} />
      {/* Clocktower on the -Z side, slightly off-center. */}
      <Clocktower bi={17} position={[-1.4, 0, -3.15]} rotationY={Math.PI} handle={handleRef.current} />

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
