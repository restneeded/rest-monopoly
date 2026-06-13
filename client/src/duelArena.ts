// Phase 55b: Rent Gulag — pure geometry + palette helper for the 3D arena.
//
// ───────────────────────────────────────────────────────────────────────────
// WHY THIS FILE EXISTS
// ───────────────────────────────────────────────────────────────────────────
// DuelScene (the SOLE three importer) wants ready-to-instance box transforms for
// the floor, the four perimeter walls and the cover/platform AABBs, plus the
// art-deco/gulag palette + per-role team tints. Deriving that from an `ArenaSpec`
// is plain arithmetic — no three, no react — so it lives here as a pure module.
// Keeping it three-free means it costs nothing if a caller only wants the colors,
// and it stays trivially unit-testable. DuelScene maps these descriptors onto
// <mesh> boxes; the numbers here are the single source of geometry truth so the
// VISUAL walls/cover line up exactly with the COLLISION AABBs in duel-sim.ts
// (the "geometry must match the sim" discipline — a wall you can see but walk
// through, or vice-versa, is the classic arena bug this avoids).
//
// Units are the sim's metres. Convention matches duel-sim.ts: floor plane is XZ,
// +Y is up, the arena is the square [-half, half] on both X and Z.
// ───────────────────────────────────────────────────────────────────────────

import type { ArenaSpec, AABB, DuelRole } from "./duel-sim";

// ─────────────────────────────────────────────────────────────────────────────
// PALETTE — art-deco "gulag": cold concrete + oxidised brass trim, consistent
// with the board's deep-navy backdrop (#0a1422) and gold trim vocabulary.
// Plain hex strings so a `low`-tier flat material and a `high`-tier standard
// material draw from the same source.
// ─────────────────────────────────────────────────────────────────────────────
export const ARENA_PALETTE = {
  /** Canvas clear / sky behind the arena — matches the board background navy. */
  background: "#0a1422",
  /** Cold poured-concrete floor. */
  floor: "#2b3340",
  /** Inset floor grid / seam lines (deco hatch). */
  floorLine: "#3c4656",
  /** Perimeter wall concrete (slightly warmer/lighter than the floor). */
  wall: "#3a4150",
  /** Brass deco band capping the walls + framing the platform. */
  trim: "#c8a24a",
  /** Raised central platform top (worn brass-edged stone). */
  platform: "#4a5263",
  /** Side-cover blocks (riveted steel crates). */
  cover: "#39414e",
  /** Fog/haze tint for distance falloff (medium/high tiers). */
  fog: "#10161f",
} as const;

/** Per-role team tint for the fighter avatars. Lander = hot insurgent red-orange,
 *  Owner = cold institutional cyan-blue. High contrast against the cold arena so
 *  the two combatants read instantly even on a `low`-tier flat material. */
export const TEAM_TINT: Record<DuelRole, string> = {
  lander: "#ff5a3c",
  owner: "#3ca7ff",
};

/** Slightly brighter emissive/secondary accent per role (visor, muzzle glow). */
export const TEAM_ACCENT: Record<DuelRole, string> = {
  lander: "#ffd0a0",
  owner: "#bfe6ff",
};

// ─────────────────────────────────────────────────────────────────────────────
// BOX DESCRIPTORS — center + full-size, the shape a <boxGeometry args=[w,h,d]>
// at position=[cx,cy,cz] wants. Pure data; DuelScene instantiates the meshes.
// ─────────────────────────────────────────────────────────────────────────────
/** A world-space axis-aligned box ready to drop into a <mesh>: center + full
 *  extents (NOT half-extents — boxGeometry takes full width/height/depth). */
export interface BoxDesc {
  /** Center position [x, y, z]. */
  pos: [number, number, number];
  /** Full size [width(x), height(y), depth(z)]. */
  size: [number, number, number];
}

/** Wall thickness (visual only; collision is the arena bound clamp in the sim,
 *  so the wall just needs to read as solid at the play-area edge). */
const WALL_THICKNESS = 0.4;
/** Visual wall height. The sim has no ceiling (jumps are short); 4 m matches the
 *  arch-doc arena spec and comfortably contains the ~1.07 m jump apex. */
const WALL_HEIGHT = 4;
/** Brass trim band height, sitting at the top of each wall. */
const TRIM_HEIGHT = 0.25;
/** Side-cover boxes are full-height-ish blocks; the sim treats them as tall
 *  un-standable cover (top = 100). We render a believable ~1.6 m crate. */
const COVER_VISUAL_HEIGHT = 1.6;

/** Sentinel the sim uses for "side cover, never stood on" (mirrors COVER_TOP in
 *  duel-sim.ts). Boxes at/above this are walls/cover; below it is a platform. */
const COVER_TOP_SENTINEL = 100;

// ─────────────────────────────────────────────────────────────────────────────
// FLOOR
// ─────────────────────────────────────────────────────────────────────────────
/** The floor slab descriptor for an arena: a thin box centered at y just below
 *  0 so its top surface is exactly y=0 (the sim's floor plane). */
export function floorBox(arena: ArenaSpec): BoxDesc {
  const span = arena.half * 2;
  const thickness = 0.5;
  return {
    pos: [0, -thickness / 2, 0],
    size: [span, thickness, span],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// PERIMETER WALLS — four slabs flush with the play-area bound at ±half. Each
// wall spans the full side (plus the thickness so the corners close cleanly).
// ─────────────────────────────────────────────────────────────────────────────
/** The four perimeter wall boxes (+X, -X, +Z, -Z), in a fixed order. */
export function wallBoxes(arena: ArenaSpec): BoxDesc[] {
  const half = arena.half;
  const span = half * 2 + WALL_THICKNESS; // overlap corners
  const y = WALL_HEIGHT / 2;
  return [
    // +X wall (runs along Z).
    { pos: [half + WALL_THICKNESS / 2, y, 0], size: [WALL_THICKNESS, WALL_HEIGHT, span] },
    // -X wall.
    { pos: [-half - WALL_THICKNESS / 2, y, 0], size: [WALL_THICKNESS, WALL_HEIGHT, span] },
    // +Z wall (runs along X).
    { pos: [0, y, half + WALL_THICKNESS / 2], size: [span, WALL_HEIGHT, WALL_THICKNESS] },
    // -Z wall.
    { pos: [0, y, -half - WALL_THICKNESS / 2], size: [span, WALL_HEIGHT, WALL_THICKNESS] },
  ];
}

/** Brass trim caps sitting atop each perimeter wall (deco band). Same XZ
 *  footprint as the walls, parked at the wall top. Cosmetic only. */
export function wallTrimBoxes(arena: ArenaSpec): BoxDesc[] {
  return wallBoxes(arena).map((w) => ({
    pos: [w.pos[0], WALL_HEIGHT + TRIM_HEIGHT / 2, w.pos[2]],
    size: [w.size[0] + 0.05, TRIM_HEIGHT, w.size[2] + 0.05],
  }));
}

// ─────────────────────────────────────────────────────────────────────────────
// COVER + PLATFORM — derived 1:1 from the sim's cover AABBs so the visible
// geometry IS the collision geometry. A box with top < sentinel is the
// jump-on-able platform (rendered to its real height); a box at/above the
// sentinel is side cover (rendered as a believable crate height).
// ─────────────────────────────────────────────────────────────────────────────
/** True when an AABB is the jump-on-able platform (sim `top` below sentinel). */
export function isPlatform(box: AABB): boolean {
  return box.top < COVER_TOP_SENTINEL;
}

/** Render box for one cover/platform AABB. Platforms rise from the floor to
 *  their real `top`; side-cover crates render at a fixed believable height
 *  (their sim `top` is an un-standable sentinel, not a real height). */
export function coverBox(box: AABB): BoxDesc {
  const platform = isPlatform(box);
  const height = platform ? box.top : COVER_VISUAL_HEIGHT;
  return {
    pos: [box.cx, height / 2, box.cz],
    size: [box.hx * 2, height, box.hz * 2],
  };
}

/** All cover/platform render boxes, in the sim's fixed array order (so a caller
 *  iterating them matches the collision iteration order — handy for debugging). */
export function coverBoxes(arena: ArenaSpec): BoxDesc[] {
  return arena.cover.map(coverBox);
}

/** A thin brass edge cap for the platform top (deco detail; platforms only). */
export function platformTrimBoxes(arena: ArenaSpec): BoxDesc[] {
  const out: BoxDesc[] = [];
  for (let i = 0; i < arena.cover.length; i++) {
    const box = arena.cover[i];
    if (!isPlatform(box)) continue;
    out.push({
      pos: [box.cx, box.top + TRIM_HEIGHT / 2, box.cz],
      size: [box.hx * 2 + 0.1, TRIM_HEIGHT, box.hz * 2 + 0.1],
    });
  }
  return out;
}
