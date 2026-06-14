// Phase 55b → Phase 59 overhaul: Rent Gulag — pure geometry + palette for the
// 3D arena. Now a SOVIET-INDUSTRIAL PRISON YARD: weathered concrete, rusted
// steel, chain-link + razor wire, corner guard-tower floodlights.
//
// ───────────────────────────────────────────────────────────────────────────
// WHY THIS FILE EXISTS
// ───────────────────────────────────────────────────────────────────────────
// DuelScene (the SOLE three importer) wants ready-to-instance transforms derived
// from the sim's `ArenaSpec`. That's plain arithmetic — no three, no react — so
// it lives here as a pure module. The load-bearing rule is unchanged: the
// COLLISION-relevant geometry (floor plane, perimeter bound, cover/platform
// AABBs) is derived 1:1 from the sim so what you SEE is what you COLLIDE with.
// Everything ELSE this file describes (towers, fence runs, prop placement) is
// COSMETIC set-dressing that sits on or outside the collision footprint and
// never changes where a bullet stops or a body clips.
//
// Units are the sim's metres. Floor plane is XZ, +Y up, arena = [-half, half].
// ───────────────────────────────────────────────────────────────────────────

import type { ArenaSpec, AABB, DuelRole } from "./duel-sim";

// ─────────────────────────────────────────────────────────────────────────────
// PALETTE — Soviet-industrial. Grouped so duelTextures.ts can pull a surface's
// {base,dark,stain} or {paint,rust,rustDark} triple straight out. Art direction
// lives HERE; every material reads from this one object.
// ─────────────────────────────────────────────────────────────────────────────
export const ARENA_PALETTE = {
  /** Overcast-night sky / canvas clear — near-black cold blue. */
  background: "#0b0e12",
  /** Cold haze for distance falloff. */
  fog: "#10151c",

  // Poured-concrete YARD FLOOR — dark, oily, stained.
  floorBase: "#3d4046",
  floorDark: "#1f2125",
  floorStain: "#2c281f",

  // Concrete PERIMETER WALLS — lighter than the floor, sun-bleached + dirty.
  wallBase: "#565a60",
  wallDark: "#313438",
  wallStain: "#3a3327",

  // Rusted STEEL DRUMS — oxidised orange over old hazard paint.
  drumPaint: "#7c5a30",
  drumRust: "#8a4a26",
  drumRustDark: "#3e2413",

  // Rusted shipping CRATES — faded army-green eaten by rust.
  cratePaint: "#586350",
  crateRust: "#79482a",
  crateRustDark: "#382213",

  /** Bare structural steel — tower lattice, fence posts, frames. */
  steel: "#2f3338",
  /** Galvanised chain-link + razor wire. */
  fence: "#8a9099",
  /** Sodium-vapor floodlight amber (the warm key + tower cones). */
  floodAmber: "#ffb24a",
  /** Cold searchlight / moonlight blue. */
  floodCool: "#9fb8e8",
  /** Hazard yellow (painted stripes / floodlight housings). */
  hazard: "#c9a23a",

  // ── Legacy keys kept so any stray reader still resolves to something sane ──
  floor: "#3d4046",
  floorLine: "#4a4e55",
  wall: "#565a60",
  trim: "#6a7078",
  platform: "#4a4e55",
  cover: "#5a5048",
} as const;

/** Per-role team tint — lander hot insurgent orange, owner cold institutional
 *  cyan. Picked for max contrast against the desaturated yard so the two read
 *  instantly even on a low-tier flat material. */
export const TEAM_TINT: Record<DuelRole, string> = {
  lander: "#ff5a3c",
  owner: "#3ca7ff",
};

/** Brighter accent per role (visor glow, ground ring, tracer). */
export const TEAM_ACCENT: Record<DuelRole, string> = {
  lander: "#ffd0a0",
  owner: "#bfe6ff",
};

// ─────────────────────────────────────────────────────────────────────────────
// BOX DESCRIPTORS
// ─────────────────────────────────────────────────────────────────────────────
/** A world-space AABB box for a <mesh>: center + FULL extents (not half). */
export interface BoxDesc {
  pos: [number, number, number];
  size: [number, number, number];
}

/** Visual wall height — taller than before for an imposing prison-yard wall.
 *  Collision is the sim's bound clamp, so this is purely how tall it reads. */
export const WALL_HEIGHT = 5;
const WALL_THICKNESS = 0.6;
/** Side-cover crates/drums render at a believable height; the sim treats them as
 *  tall un-standable cover (top = COVER_TOP sentinel). */
const COVER_VISUAL_HEIGHT = 1.6;
const COVER_TOP_SENTINEL = 100;

// ── FLOOR ──────────────────────────────────────────────────────────────────
/** Floor slab: top surface exactly at y=0 (the sim's floor plane). */
export function floorBox(arena: ArenaSpec): BoxDesc {
  const span = arena.half * 2;
  const thickness = 0.6;
  return { pos: [0, -thickness / 2, 0], size: [span, thickness, span] };
}

// ── PERIMETER WALLS ──────────────────────────────────────────────────────────
/** Four concrete retaining walls flush with the play-area bound at ±half. */
export function wallBoxes(arena: ArenaSpec): BoxDesc[] {
  const half = arena.half;
  const span = half * 2 + WALL_THICKNESS;
  const y = WALL_HEIGHT / 2;
  return [
    { pos: [half + WALL_THICKNESS / 2, y, 0], size: [WALL_THICKNESS, WALL_HEIGHT, span] },
    { pos: [-half - WALL_THICKNESS / 2, y, 0], size: [WALL_THICKNESS, WALL_HEIGHT, span] },
    { pos: [0, y, half + WALL_THICKNESS / 2], size: [span, WALL_HEIGHT, WALL_THICKNESS] },
    { pos: [0, y, -half - WALL_THICKNESS / 2], size: [span, WALL_HEIGHT, WALL_THICKNESS] },
  ];
}

/** Concrete coping that caps each wall (a slightly proud lighter band the fence
 *  + razor wire mount onto). Cosmetic. */
export function wallCapBoxes(arena: ArenaSpec): BoxDesc[] {
  return wallBoxes(arena).map((w) => ({
    pos: [w.pos[0], WALL_HEIGHT + 0.12, w.pos[2]],
    size: [w.size[0] + 0.18, 0.24, w.size[2] + 0.18],
  }));
}

// ── COVER + PLATFORM (collision-matched) ─────────────────────────────────────
/** True when an AABB is the jump-on-able platform (sim `top` below sentinel). */
export function isPlatform(box: AABB): boolean {
  return box.top < COVER_TOP_SENTINEL;
}

/** Render box for one cover/platform AABB. Platforms rise to their real `top`;
 *  side-cover renders at a believable crate height. */
export function coverBox(box: AABB): BoxDesc {
  const platform = isPlatform(box);
  const height = platform ? box.top : COVER_VISUAL_HEIGHT;
  return { pos: [box.cx, height / 2, box.cz], size: [box.hx * 2, height, box.hz * 2] };
}

export function coverBoxes(arena: ArenaSpec): BoxDesc[] {
  return arena.cover.map(coverBox);
}

// ─────────────────────────────────────────────────────────────────────────────
// SET-PIECE PLACEMENT (cosmetic — sits on/outside the collision footprint)
// ─────────────────────────────────────────────────────────────────────────────

/** What prop dresses a given cover AABB. The central platform (index 0, a real
 *  jump-on box) becomes a sandbag-ringed concrete bunker; the four side covers
 *  alternate rusted oil-drum clusters and steel shipping crates so the yard
 *  doesn't read as four identical blocks. */
export type CoverKind = "bunker" | "drums" | "crate";

export function coverKind(box: AABB, index: number): CoverKind {
  if (isPlatform(box)) return "bunker";
  return index % 2 === 0 ? "crate" : "drums";
}

export interface TowerDesc {
  /** Foot of the tower (on the floor). */
  pos: [number, number, number];
  /** Height of the lamp head above the floor. */
  height: number;
  /** Direction the floodlight aims (toward arena centre), as a unit-ish XZ. */
  aim: [number, number];
}

/** Four guard-tower floodlights, one just inside each corner, each aimed at the
 *  arena centre. Placement is outside the play area's prop zone so a fighter
 *  never spawns inside one. */
export function towerDescs(arena: ArenaSpec): TowerDesc[] {
  const h = arena.half;
  const inset = 1.0; // just inside the wall
  const d = h - inset;
  const height = WALL_HEIGHT + 2.6; // lamp head rides above the wall
  const corners: Array<[number, number]> = [
    [d, d],
    [-d, d],
    [-d, -d],
    [d, -d],
  ];
  return corners.map(([x, z]) => {
    const len = Math.hypot(x, z) || 1;
    return { pos: [x, 0, z], height, aim: [-x / len, -z / len] };
  });
}

/** Centre + half-extent + orientation for each of the four fence runs that sit
 *  atop the perimeter walls. `horizontal` runs along X (the ±Z walls). */
export interface FenceRun {
  pos: [number, number, number];
  /** Full length of the run. */
  length: number;
  /** True if the run lies along the X axis (caps the ±Z walls). */
  horizontal: boolean;
}

export function fenceRuns(arena: ArenaSpec): FenceRun[] {
  const half = arena.half;
  const y = WALL_HEIGHT + 0.24; // sit on the coping
  const span = half * 2;
  return [
    { pos: [half + WALL_THICKNESS / 2, y, 0], length: span, horizontal: false }, // +X
    { pos: [-half - WALL_THICKNESS / 2, y, 0], length: span, horizontal: false }, // -X
    { pos: [0, y, half + WALL_THICKNESS / 2], length: span, horizontal: true }, // +Z
    { pos: [0, y, -half - WALL_THICKNESS / 2], length: span, horizontal: true }, // -Z
  ];
}
