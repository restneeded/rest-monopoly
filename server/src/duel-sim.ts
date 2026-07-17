// Phase 54: Rent Gulag — the SHARED, DETERMINISTIC duel simulation core.
//
// ───────────────────────────────────────────────────────────────────────────
// WHY THIS MODULE EXISTS / DETERMINISM CONTRACT (read before editing)
// ───────────────────────────────────────────────────────────────────────────
// This is the single source of truth for duel physics + combat. The SERVER runs
// `stepDuel` authoritatively; in Phase 55 the CLIENT will replay the very same
// `stepDuel` for prediction/reconciliation. For that to work without rubber-
// banding, running the SAME initial state + SAME input sequence through
// `stepDuel` any number of times, on any machine, MUST yield byte-identical
// state. The stress-test (Appendix A, "Prediction determinism contract") names
// integrator drift as the #1 netcode risk, so this file is written to these
// hard rules — every one is load-bearing:
//
//   1. FIXED TIMESTEP. `stepDuel(state, inputs, dt)` is a PURE function of its
//      three arguments. There is NO wall-clock source (`Date.now`,
//      `performance.now`, `process.hrtime`), NO timer, and NO ambient global
//      PRNG (`Math.random`) anywhere in this module or anything it calls. `dt`
//      is supplied by the caller and is expected to be exactly DUEL_DT.
//
//   2. SEEDED PRNG ONLY. Any randomness (e.g. future weapon spread) draws from
//      a `mulberry32` generator whose 32-bit seed lives IN the state
//      (`prngSeed`) and advances deterministically. The seed is threaded
//      through the step and written back, so two replays consume the identical
//      number stream. The Phase-54 rifle is pin-accurate hitscan and does not
//      draw, but the machinery is in place and exercised by `prngSeed` reseeding
//      at fire time so behavior is fixed even if spread is added later.
//
//   3. ORDER-DETERMINISM. Fighters are always processed in a FIXED role order
//      (ROLE_ORDER = ['lander','owner']). Collision resolves axes in a FIXED
//      order (X then Z then Y). Cover AABBs are iterated in array order. There
//      is no `Object.keys`/`for..in`/`Set`/`Map` iteration whose order could
//      vary; no `Array.sort` on floats with a wobbly comparator.
//
//   4. NO FLOATING-POINT NONDETERMINISM SOURCES. We use only +,-,*,/, Math.sqrt,
//      Math.sin/cos/tan, Math.min/max/abs/floor/round and comparisons — all
//      IEEE-754 deterministic across V8 builds. We never depend on Map/Set
//      insertion-order surprises, object key order, or hashing.
//
//   5. ZERO SERVER-ONLY IMPORTS. This module imports ONLY plain numeric balance
//      constants from `./duel` (Phase 52). It does NOT import socket.io, the
//      index.ts runtime, cannon-es, or anything with side effects. `./duel`'s
//      own `import type { BuildingState }` is a type-only import (erased at
//      compile time) so pulling constants from it adds no runtime dependency.
//      That keeps this file droppable into the client bundle verbatim.
//
//   6. IMMUTABLE-IN / IMMUTABLE-OUT. `stepDuel` never mutates its input
//      `state`; it returns a fresh state. This makes replay trivial (keep the
//      authoritative state, fork it for prediction) and removes a whole class
//      of aliasing bugs.
//
// See docs/rent-gulag-architecture.md §8 (combat & arena) and Appendix A.
// ───────────────────────────────────────────────────────────────────────────

import { DUEL_TICK_HZ, DUEL_LANDER_HP, DUEL_BASE_HP } from "./duel";

// ── Fixed timestep ──────────────────────────────────────────────────────────
/** The one true timestep, in seconds. Callers MUST step with exactly this dt
 *  (server accumulator + client replay both feed DUEL_DT) or determinism — and
 *  thus prediction — breaks. Derived from the Phase-52 DUEL_TICK_HZ (30). */
export const DUEL_DT = 1 / DUEL_TICK_HZ;

// ─────────────────────────────────────────────────────────────────────────────
// SEEDED DETERMINISTIC PRNG (mulberry32) — the ONLY randomness allowed here.
// ─────────────────────────────────────────────────────────────────────────────
/**
 * One step of mulberry32. Pure: given a 32-bit state it returns the next 32-bit
 * state AND a float in [0,1). The seed is stored in DuelSimState.prngSeed and
 * advanced deterministically, so a client replay consumes the identical stream.
 * (Phase-54 rifle is pin-accurate and does not draw; this exists so any future
 * spread is deterministic by construction, never via Math.random.)
 */
export function mulberry32(seed: number): { next: number; value: number } {
  // Force to uint32 so behavior is identical regardless of how the seed arrived.
  let a = seed >>> 0;
  a = (a + 0x6d2b79f5) >>> 0;
  let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { next: a, value };
}

// ─────────────────────────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────────────────────────

/** A 2D position / vector on the arena floor plane (Y is jump height, separate). */
export interface Vec2 {
  x: number;
  z: number;
}

/** An axis-aligned box collider on the floor plane, extruded full-height in Y.
 *  Movement collides against the XZ footprint; `top` lets the central platform
 *  be jumped on (see ARENA_DEFAULT). For pure side-cover boxes set top high. */
export interface AABB {
  /** Center on the floor plane. */
  cx: number;
  cz: number;
  /** Half-extents on X and Z. */
  hx: number;
  hz: number;
  /** World-Y of the box's top surface (stand-on height). Walls/cover use a tall
   *  value so they're never stood on; the platform uses its real height. */
  top: number;
}

/** All weapons a fighter can hold. Phase 54 fully implements only `rifle`
 *  (hitscan). `launcher`/`melee` constants exist for Phase 55 but have no step
 *  logic yet. The enum is fixed-order so a numeric switch is deterministic. */
export type WeaponKind = "rifle" | "launcher" | "melee";

/** The fixed list of weapons, in switch order. Iterating this (never Object
 *  keys) keeps ammo handling order-deterministic. */
export const WEAPON_ORDER: readonly WeaponKind[] = ["rifle", "launcher", "melee"] as const;

/** Static, immutable tuning for one weapon. */
export interface WeaponSpec {
  kind: WeaponKind;
  /** Damage per hit on the body. */
  damage: number;
  /** Headshot multiplier applied to `damage` on a head hit. */
  headMult: number;
  /** Rounds per second — converted to a minimum tick gap so cadence is
   *  frame-exact and identical on server + client. */
  rps: number;
  /** Starting / max ammo for this weapon. */
  ammo: number;
  /** Max hitscan range in metres (rays beyond this never connect). */
  range: number;
  /** True for instantaneous hitscan resolution this phase (rifle). Projectile /
   *  melee are deferred to Phase 55 and currently resolve no damage. */
  hitscan: boolean;
}

/** Per-tick intent from one combatant. The client sends ONLY intents — never a
 *  position, never an "I hit them" claim (server-authoritative, §10). All
 *  fields are clamped inside the step so a malicious or buggy client cannot
 *  inject impossible motion. */
export interface DuelInput {
  /** Desired local move on the fighter's right axis, expected in [-1,1]. */
  moveX: number;
  /** Desired local move on the fighter's forward axis, expected in [-1,1]. */
  moveZ: number;
  /** Yaw delta (radians) to apply THIS tick (mouse/stick look). */
  lookDX: number;
  /** Pitch delta (radians) to apply THIS tick. Clamped to ±PITCH_LIMIT. */
  lookDY: number;
  /** Jump requested this tick (edge-triggered against grounded state). */
  jump: boolean;
  /** Fire held this tick (cadence + ammo gate the actual shot). */
  fire: boolean;
  /** Aim-down-sights held this tick — tightens hitscan spread to near-pinpoint
   *  (the client also zooms FOV + centres the viewmodel). Optional on the wire
   *  (undefined = hip-fire); the sim treats only `=== true` as aiming. */
  ads?: boolean;
  /** Sprint held this tick — raises ground speed but DISABLES firing (you must
   *  release sprint to shoot). Optional (undefined = walk). */
  sprint?: boolean;
  /** Reload requested this tick (R key). Starts a reload that refills the
   *  magazine after RELOAD_TICKS; optional (undefined = no reload). The sim also
   *  auto-starts a reload when fire is held on an empty magazine. */
  reload?: boolean;
  /** Requested weapon, or null to keep current. */
  switchWeapon: WeaponKind | null;
  /** Client input sequence number — echoed back as ackSeq for reconciliation.
   *  Does NOT affect simulation; it's bookkeeping for the netcode layer. */
  seq: number;
}

/** Live per-tick state of one fighter. Positions are world-space; movement is a
 *  kinematic capsule (radius CAPSULE_RADIUS) on the floor plane plus a scalar
 *  jump height in `y`. */
export interface FighterState {
  /** Floor-plane position (capsule centre projected to the floor). */
  pos: Vec2;
  /** Jump height of the capsule base above the floor (0 = grounded). */
  y: number;
  /** Floor-plane velocity. */
  vx: number;
  vz: number;
  /** Vertical velocity (jump/gravity). */
  vy: number;
  /** Facing yaw in radians (0 = +Z, increasing toward +X — see localToWorld). */
  yaw: number;
  /** Look pitch in radians, clamped to ±PITCH_LIMIT. Up is positive. */
  pitch: number;
  hp: number;
  maxHp: number;
  weapon: WeaponKind;
  /** Ammo per weapon, indexed by WEAPON_ORDER position to stay order-stable. */
  ammo: { rifle: number; launcher: number; melee: number };
  /** Tick of this fighter's last successful shot, per weapon-cadence gate.
   *  -Infinity-equivalent sentinel is `-1` so the first shot always passes. */
  lastFireTick: number;
  /** Tick at which an in-progress reload COMPLETES, or -1 when not reloading.
   *  While `tick < reloadEndTick` the fighter cannot fire; on completion the
   *  current weapon's `ammo` (its magazine) refills to the spec max. */
  reloadEndTick: number;
  alive: boolean;
}

/** The two combatant roles. The duel is always lander-vs-owner; this fixed
 *  pairing also defines processing order (ROLE_ORDER). */
export type DuelRole = "lander" | "owner";

/** Fixed iteration order for fighters. NEVER iterate the fighters object via
 *  Object.keys — order is environment-defined; this constant is the contract. */
export const ROLE_ORDER: readonly DuelRole[] = ["lander", "owner"] as const;

/** Static arena geometry. Symmetric so neither spawn is advantaged; the only
 *  asymmetry in a duel is owner HP (§6). Held in state but never mutated. */
export interface ArenaSpec {
  id: string;
  /** Half-width of the square play area on both X and Z (walls at ±half). */
  half: number;
  /** Cover/platform boxes, iterated in array order during collision. */
  cover: AABB[];
  /** Spawn for the lander (one end) and owner (the opposite end). */
  spawns: { lander: Vec2; owner: Vec2 };
  /** Yaw each fighter spawns facing (toward arena centre). */
  spawnYaw: { lander: number; owner: number };
}

/** The complete deterministic simulation state. Everything `stepDuel` needs is
 *  here — there is no hidden/ambient state. Clone this, feed it inputs, get an
 *  identical successor every time. */
export interface DuelSimState {
  /** Monotonic tick counter, starts at 0, +1 per stepDuel call. */
  tick: number;
  /** Fixed-role fighter records. Access via ROLE_ORDER, never key enumeration. */
  fighters: { lander: FighterState; owner: FighterState };
  /** Immutable arena geometry (shared by reference; never written). */
  arena: ArenaSpec;
  /** 32-bit seed for the seeded PRNG; advanced deterministically per draw. */
  prngSeed: number;
  /** Set once a fighter dies (or null while both live). First to 0 HP loses. */
  winner: DuelRole | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// MOVEMENT / COMBAT TUNABLES (mirror docs §8; constants, not env, so the client
// replay compiles the identical numbers — env reads would diverge per machine).
// ─────────────────────────────────────────────────────────────────────────────
const MAX_SPEED = 7;          // m/s ground run speed (§8)
const SPRINT_SPEED = 9.5;     // m/s while sprinting (grounded; firing disabled)
const GROUND_ACCEL = 60;      // m/s^2 toward the wish-velocity on the ground
const GROUND_FRICTION = 12;   // 1/s velocity decay when no input on the ground
const AIR_CONTROL = 0.35;     // fraction of accel usable while airborne
const GRAVITY = -22;          // m/s^2 (snappy, §8)
const JUMP_SPEED = 6.8;       // m/s initial — apex ~1.07 m with GRAVITY (§8 ~1.1)

// FPS accuracy model (CoD-style): hitscan shots get a SPREAD cone whose half-
// angle (radians) depends on the shooter's state. ADS = pinpoint; hip-fire is
// wide; moving and being airborne add penalties. The cone is sampled from the
// seeded PRNG so it is deterministic + replay-stable on server and client.
const ADS_SPREAD = 0.006;     // ~0.34° — aimed shots are near-pinpoint
const HIP_SPREAD = 0.05;      // ~2.9° — hip-fire is loose; reward aiming
const MOVE_SPREAD_ADD = 0.035; // added to the cone while moving (>1.5 m/s)
const AIR_SPREAD_ADD = 0.06;  // added while airborne (jump-shots are wild)
const MOVE_SPREAD_SPEED = 1.5; // m/s horizontal speed above which "moving" applies
const CAPSULE_RADIUS = 0.4;   // m — used for wall/cover collision and hit width
const CAPSULE_HEIGHT = 1.8;   // m — total capsule height (head sphere sits atop)
const PITCH_LIMIT = (85 * Math.PI) / 180; // ±85° look clamp (§4.4)

// Hit model: two hitboxes per fighter, head sphere checked first (§8).
const HEAD_RADIUS = 0.18;     // m head sphere radius (§8)
/** Eye/camera height above the capsule base — also the rifle muzzle origin and
 *  the body-capsule top. Kept below CAPSULE_HEIGHT so the head sits above it. */
const EYE_HEIGHT = 1.6;
/** Centre height of the head sphere above the capsule base. */
const HEAD_CENTER_Y = CAPSULE_HEIGHT - HEAD_RADIUS; // 1.62

/** Reload duration in ticks (~1.5 s at 30 Hz). While reloading a fighter can't
 *  fire; on completion the current weapon's magazine (`ammo`) refills to its
 *  spec max. Melee (Infinity ammo) never reloads. */
const RELOAD_TICKS = 45;

// ─────────────────────────────────────────────────────────────────────────────
// WEAPONS — Phase 54 ships the rifle end-to-end; launcher/melee are stubs.
// ─────────────────────────────────────────────────────────────────────────────
/** All weapon specs, keyed by kind. Use WEAPONS[kind]; iterate WEAPON_ORDER.
 *  `ammo` is the MAGAZINE size (rounds per reload) — reserve is unlimited, so a
 *  reload always refills to this value. */
export const WEAPONS: Record<WeaponKind, WeaponSpec> = {
  // Hitscan rifle — the Phase-54 weapon (§8: 18/hit, ×1.6 head, 8 rps). Mag of
  // 30 (was 90) so the magazine actually empties and reloading is a real beat.
  rifle: { kind: "rifle", damage: 18, headMult: 1.6, rps: 8, ammo: 30, range: 40, hitscan: true },
  // Phase-55 projectile launcher (constants only; no step logic this phase).
  launcher: { kind: "launcher", damage: 55, headMult: 1.0, rps: 0.9, ammo: 6, range: 60, hitscan: false },
  // Phase-55 melee bat (constants only; no step logic this phase).
  melee: { kind: "melee", damage: 45, headMult: 1.0, rps: 1.5, ammo: Infinity, range: 1.6, hitscan: false },
};

/** Minimum whole-tick gap between shots for a weapon, derived from rps. Frame-
 *  exact and identical on both ends. ceil so we never fire faster than rps. */
export function minTicksBetweenShots(spec: WeaponSpec): number {
  if (spec.rps <= 0) return Number.MAX_SAFE_INTEGER; // never (defensive)
  return Math.max(1, Math.ceil(DUEL_TICK_HZ / spec.rps));
}

// ─────────────────────────────────────────────────────────────────────────────
// DEFAULT ARENA — a 36×36 (half-extent 18) prison yard, 180°-symmetric so the two
// opposite spawns are mirror-equal. The cover is COVER WALLS you hide behind: two
// long walls break the direct spawn-to-spawn sightline (forcing a flank), two
// flank walls give cover in the side lanes, four short walls give spawn-side
// cover, and a central low platform is jump-on high ground. Every wall is
// point-symmetric about the origin so neither spawn is favoured. All AABBs, in
// fixed array order (collision + hitscan iterate them in this order — contract).
// ─────────────────────────────────────────────────────────────────────────────
const ARENA_HALF = 18;
/** Tall sentinel `top` so a box is treated as un-standable side cover (a wall you
 *  cannot jump over or shoot through — full hide-behind cover). */
const COVER_TOP = 100;
export const ARENA_DEFAULT: ArenaSpec = {
  id: "gulag-v2",
  half: ARENA_HALF,
  cover: [
    // Central low platform — jump-reachable high ground.
    { cx: 0, cz: 0, hx: 2.5, hz: 1.5, top: 1.2 },
    // Two long walls breaking the central lane (point-symmetric N/S of centre).
    { cx: 0, cz: 6, hx: 5, hz: 0.5, top: COVER_TOP },
    { cx: 0, cz: -6, hx: 5, hz: 0.5, top: COVER_TOP },
    // Two flank walls in the side lanes (point-symmetric E/W).
    { cx: 9, cz: 0, hx: 0.5, hz: 4, top: COVER_TOP },
    { cx: -9, cz: 0, hx: 0.5, hz: 4, top: COVER_TOP },
    // Four short walls giving spawn-side cover (two point-symmetric pairs).
    { cx: 7, cz: 12, hx: 0.5, hz: 2.5, top: COVER_TOP },
    { cx: -7, cz: -12, hx: 0.5, hz: 2.5, top: COVER_TOP },
    { cx: -7, cz: 12, hx: 0.5, hz: 2.5, top: COVER_TOP },
    { cx: 7, cz: -12, hx: 0.5, hz: 2.5, top: COVER_TOP },
  ],
  // Spawns at opposite ends on the Z axis, each facing arena centre.
  spawns: { lander: { x: 0, z: -ARENA_HALF + 1.5 }, owner: { x: 0, z: ARENA_HALF - 1.5 } },
  // yaw 0 = +Z (lander faces +Z toward centre); PI = -Z (owner faces -Z).
  spawnYaw: { lander: 0, owner: Math.PI },
};

// ─────────────────────────────────────────────────────────────────────────────
// STATE CONSTRUCTION
// ─────────────────────────────────────────────────────────────────────────────
function freshFighter(spawn: Vec2, yaw: number, maxHp: number): FighterState {
  return {
    pos: { x: spawn.x, z: spawn.z },
    y: 0,
    vx: 0,
    vz: 0,
    vy: 0,
    yaw,
    pitch: 0,
    hp: maxHp,
    maxHp,
    weapon: "rifle",
    ammo: { rifle: WEAPONS.rifle.ammo, launcher: WEAPONS.launcher.ammo, melee: WEAPONS.melee.ammo },
    lastFireTick: -1,
    reloadEndTick: -1,
    alive: true,
  };
}

/**
 * Build a fresh duel state: both fighters at their spawns at full HP, tick 0,
 * no winner. `landerMaxHp`/`ownerMaxHp` come from the engine (DUEL_LANDER_HP and
 * ownerSpawnHp() respectively); they're passed in so this module stays decoupled
 * from the building map. Pure — same args yield identical state.
 *
 * @param seed 32-bit PRNG seed; default is a fixed constant so an unseeded test
 *             is still fully reproducible (never a clock/Math.random default).
 */
export function createDuelState(
  landerMaxHp: number = DUEL_LANDER_HP,
  ownerMaxHp: number = DUEL_BASE_HP,
  arena: ArenaSpec = ARENA_DEFAULT,
  seed = 0x9e3779b9, // golden-ratio constant; deterministic, not time-based
): DuelSimState {
  return {
    tick: 0,
    fighters: {
      lander: freshFighter(arena.spawns.lander, arena.spawnYaw.lander, landerMaxHp),
      owner: freshFighter(arena.spawns.owner, arena.spawnYaw.owner, ownerMaxHp),
    },
    arena,
    prngSeed: seed >>> 0,
    winner: null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// MATH HELPERS — all branch-free / IEEE-deterministic.
// ─────────────────────────────────────────────────────────────────────────────
function clamp(v: number, lo: number, hi: number): number {
  // NOTE: NaN passes straight through (NaN<lo and NaN>hi are both false), so any
  // value that could be NaN MUST be run through finite() first. We deliberately
  // do NOT NaN-guard here because clamp is also on the hot path for already-finite
  // internal values (arena bounds, pitch); the guard lives at the input boundary.
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Coerce a client-supplied scalar to a finite number, mapping NaN/±Infinity to
 * `fallback` (default 0). This is the simulation's anti-cheat boundary: raw
 * `DuelInput` floats arrive over the wire and a malicious/buggy client can send
 * NaN or Infinity. Because `clamp` lets NaN through, an unsanitized NaN in
 * moveX/moveZ/lookDX/lookDY would permanently poison pos/vel/yaw (NaN !== NaN →
 * the client replay can never reconcile → guaranteed permanent desync, and the
 * wire snapshot would silently JSON-encode NaN→null). Every field of DuelInput
 * promised "clamped inside the step" passes through here first.
 */
function finite(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

/**
 * Rotate a LOCAL move vector (right = +x, forward = +z) into world space by the
 * fighter's yaw. Convention: yaw 0 faces world +Z, and yaw increases turning the
 * forward axis toward world +X (so forward = (sin yaw, cos yaw)). Pure trig.
 */
function localToWorld(moveX: number, moveZ: number, yaw: number): Vec2 {
  const s = Math.sin(yaw);
  const c = Math.cos(yaw);
  // forward = (s, c); right = (c, -s).
  return {
    x: moveX * c + moveZ * s,
    z: -moveX * s + moveZ * c,
  };
}

/** Does the fighter's circular footprint (radius CAPSULE_RADIUS) at (x,z)
 *  overlap a box, given the fighter's current jump height `y`? A box is solid
 *  only up to its `top`; once the capsule base is at/above `top` the fighter is
 *  standing on / over it and is not blocked horizontally. */
function overlapsBox(x: number, z: number, y: number, box: AABB): boolean {
  if (y >= box.top) return false; // standing on top of (or above) the box
  // Closest point on the AABB footprint to the circle centre.
  const nx = clamp(x, box.cx - box.hx, box.cx + box.hx);
  const nz = clamp(z, box.cz - box.hz, box.cz + box.hz);
  const dx = x - nx;
  const dz = z - nz;
  return dx * dx + dz * dz < CAPSULE_RADIUS * CAPSULE_RADIUS;
}

/** True if ANY cover box (iterated in fixed array order) blocks the footprint. */
function blocked(x: number, z: number, y: number, arena: ArenaSpec): boolean {
  for (let i = 0; i < arena.cover.length; i++) {
    if (overlapsBox(x, z, y, arena.cover[i])) return true;
  }
  return false;
}

// ─────────────────────────────────────────────────────────────────────────────
// MOVEMENT INTEGRATION — the deterministic integrator (server + client identical)
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Integrate one fighter's movement for one fixed `dt`. Returns a NEW
 * FighterState (input is not mutated). Collision resolves axis-by-axis in the
 * FIXED order X then Z (then vertical Y last) so the result is order-stable.
 *
 * - Accelerate the horizontal velocity toward the wish-velocity (ground accel,
 *   or AIR_CONTROL-scaled in the air), apply ground friction when grounded.
 * - Integrate X, reject the move (and kill that axis' velocity) if it would
 *   intersect a wall or cover box; then integrate Z the same way.
 * - Apply gravity, integrate vertical Y, land on the floor or a platform top.
 */
function integrate(f: FighterState, input: DuelInput | null, arena: ArenaSpec): FighterState {
  const grounded = f.y <= 1e-6;

  // Wish-velocity from clamped local intent rotated to world space.
  let wishWorld: Vec2 = { x: 0, z: 0 };
  if (input) {
    // Sanitize NaN/Infinity FIRST (clamp lets NaN through), then clamp each axis
    // to [-1,1] and clamp the vector to unit length so a diagonal isn't faster
    // (and a malicious/buggy client can't over-drive or NaN-poison movement).
    let mx = clamp(finite(input.moveX), -1, 1);
    let mz = clamp(finite(input.moveZ), -1, 1);
    const mLen = Math.sqrt(mx * mx + mz * mz);
    if (mLen > 1) {
      mx /= mLen;
      mz /= mLen;
    }
    wishWorld = localToWorld(mx, mz, f.yaw);
  }
  // Sprint raises the ground speed cap (only while grounded; airborne keeps the
  // base cap so a jump can't launch at sprint speed).
  const maxSpeed = input && input.sprint === true && grounded ? SPRINT_SPEED : MAX_SPEED;
  const wishVx = wishWorld.x * maxSpeed;
  const wishVz = wishWorld.z * maxSpeed;

  let vx = f.vx;
  let vz = f.vz;

  // Ground friction when grounded and no input: shrink the speed by a fixed
  // per-tick fraction (GROUND_FRICTION * DUEL_DT), clamped so it never reverses.
  // Frame-rate fixed (uses DUEL_DT), so identical on server + client.
  if (grounded && wishVx === 0 && wishVz === 0) {
    const factor = Math.max(0, 1 - GROUND_FRICTION * DUEL_DT);
    vx *= factor;
    vz *= factor;
  }

  // Accelerate toward wish-velocity (ground accel, or air-control-scaled).
  const accel = (grounded ? GROUND_ACCEL : GROUND_ACCEL * AIR_CONTROL) * DUEL_DT;
  vx = approach(vx, wishVx, accel);
  vz = approach(vz, wishVz, accel);

  // Clamp horizontal speed to the (sprint-adjusted) cap (no diagonal over-speed).
  const hSpeed = Math.sqrt(vx * vx + vz * vz);
  if (hSpeed > maxSpeed) {
    const k = maxSpeed / hSpeed;
    vx *= k;
    vz *= k;
  }

  // ── Collide-resolve X then Z (FIXED axis order) ──────────────────────────
  let px = f.pos.x;
  let pz = f.pos.z;
  const bound = arena.half - CAPSULE_RADIUS;

  // X axis.
  let nx = px + vx * DUEL_DT;
  nx = clamp(nx, -bound, bound); // arena walls
  if (blocked(nx, pz, f.y, arena)) {
    nx = px; // reject into cover
    vx = 0;
  }
  px = nx;

  // Z axis.
  let nz = pz + vz * DUEL_DT;
  nz = clamp(nz, -bound, bound);
  if (blocked(px, nz, f.y, arena)) {
    nz = pz;
    vz = 0;
  }
  pz = nz;

  // ── Vertical (Y) last ────────────────────────────────────────────────────
  let vy = f.vy;
  // Edge-triggered jump: only when grounded.
  if (input && input.jump && grounded) {
    vy = JUMP_SPEED;
  }
  vy += GRAVITY * DUEL_DT;
  let y = f.y + vy * DUEL_DT;

  // Determine the floor under the new footprint: arena floor (0) or a platform
  // top the fighter is standing over. Iterate cover in fixed order; take the
  // highest top whose footprint we overlap and which we're descending onto.
  let floorY = 0;
  for (let i = 0; i < arena.cover.length; i++) {
    const box = arena.cover[i];
    if (box.top >= COVER_TOP) continue; // side cover, never stood on
    // Standing-over test ignores the height gate (use a tall y so footprint
    // overlap is purely XZ).
    if (overlapsBox(px, pz, -1, box) && box.top > floorY && f.y >= box.top - 1e-3) {
      floorY = box.top;
    }
  }
  if (y <= floorY) {
    y = floorY;
    vy = 0;
  }

  return {
    pos: { x: px, z: pz },
    y,
    vx,
    vz,
    vy,
    yaw: f.yaw,
    pitch: f.pitch,
    hp: f.hp,
    maxHp: f.maxHp,
    weapon: f.weapon,
    ammo: { rifle: f.ammo.rifle, launcher: f.ammo.launcher, melee: f.ammo.melee },
    lastFireTick: f.lastFireTick,
    reloadEndTick: f.reloadEndTick,
    alive: f.alive,
  };
}

/** Move `cur` toward `target` by at most `maxDelta` (deterministic, branch-min). */
function approach(cur: number, target: number, maxDelta: number): number {
  const d = target - cur;
  if (d > maxDelta) return cur + maxDelta;
  if (d < -maxDelta) return cur - maxDelta;
  return target;
}

// ─────────────────────────────────────────────────────────────────────────────
// LOOK
// ─────────────────────────────────────────────────────────────────────────────
/** Apply look deltas in place on a copy: yaw wraps to (-PI,PI], pitch clamps. */
function applyLook(f: FighterState, input: DuelInput | null): void {
  if (!input) return;
  // Sanitize the raw client look deltas: a NaN lookDX would make yaw NaN forever
  // (NaN survives the wrap and every later trig/comparison), and a NaN lookDY
  // would make pitch NaN (clamp lets NaN through). finite() maps them to 0.
  let yaw = f.yaw + finite(input.lookDX);
  // Wrap yaw to a canonical (-PI, PI] range so two replays that accumulate the
  // same deltas can never diverge by a 2π drift in the float representation.
  const TWO_PI = Math.PI * 2;
  yaw = yaw - TWO_PI * Math.floor((yaw + Math.PI) / TWO_PI);
  f.yaw = yaw;
  f.pitch = clamp(f.pitch + finite(input.lookDY), -PITCH_LIMIT, PITCH_LIMIT);
}

// ─────────────────────────────────────────────────────────────────────────────
// HITSCAN — server-authoritative ray from the firer's OWN yaw/pitch (never a
// client-supplied hit), against the opponent's head sphere + body capsule, with
// cover occlusion. Returns the hit (and whether it's a headshot) or null.
// ─────────────────────────────────────────────────────────────────────────────
/** Unit aim direction in world space from yaw+pitch. forward=(sin,cos) on XZ,
 *  pitch tilts toward +Y. */
function aimDir(yaw: number, pitch: number): { x: number; y: number; z: number } {
  const cp = Math.cos(pitch);
  return { x: Math.sin(yaw) * cp, y: Math.sin(pitch), z: Math.cos(yaw) * cp };
}

/** Ray vs sphere: nearest forward intersection distance, or Infinity if none. */
function rayHitsSphere(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  cx: number, cy: number, cz: number,
  r: number,
): number {
  const mx = ox - cx;
  const my = oy - cy;
  const mz = oz - cz;
  const b = mx * dx + my * dy + mz * dz;
  const c = mx * mx + my * my + mz * mz - r * r;
  if (c > 0 && b > 0) return Infinity; // origin outside, pointing away
  const disc = b * b - c;
  if (disc < 0) return Infinity;
  const t = -b - Math.sqrt(disc);
  return t < 0 ? 0 : t; // inside the sphere → 0
}

/** Ray vs a vertical line segment (the body capsule's spine) treated as a
 *  cylinder of radius r between y=[y0,y1]. Returns nearest forward distance or
 *  Infinity. Deterministic closed form (infinite-cylinder solve + cap clamp). */
function rayHitsCapsule(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  cx: number, cz: number, y0: number, y1: number, r: number,
): number {
  // Cylinder axis is world +Y; solve in the XZ plane for the radial hit.
  const mx = ox - cx;
  const mz = oz - cz;
  const a = dx * dx + dz * dz;
  if (a < 1e-9) return Infinity; // ray parallel to the cylinder axis
  const b = mx * dx + mz * dz;
  const c = mx * mx + mz * mz - r * r;
  const disc = b * b - a * c;
  if (disc < 0) return Infinity;
  const t = (-b - Math.sqrt(disc)) / a;
  if (t < 0) return Infinity;
  const hy = oy + dy * t;
  if (hy < y0 || hy > y1) return Infinity; // misses the finite spine
  return t;
}

/** Does the ray reach distance `maxT` without an arena cover box blocking it?
 *  Cover boxes are tested as AABB slabs (their footprint extruded 0..top); a
 *  hit strictly nearer than the target distance occludes the shot. */
function occluded(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  maxT: number, arena: ArenaSpec,
): boolean {
  for (let i = 0; i < arena.cover.length; i++) {
    const box = arena.cover[i];
    const t = rayHitsAabbSlab(ox, oy, oz, dx, dy, dz, box);
    if (t >= 0 && t < maxT) return true;
  }
  return false;
}

/** Slab method ray-vs-AABB (footprint extruded y∈[0,top]). Nearest forward
 *  entry distance or -1 if the ray misses. Deterministic min/max only. */
function rayHitsAabbSlab(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  box: AABB,
): number {
  const minX = box.cx - box.hx;
  const maxX = box.cx + box.hx;
  const minZ = box.cz - box.hz;
  const maxZ = box.cz + box.hz;
  const minY = 0;
  const maxY = box.top;
  let tmin = -Infinity;
  let tmax = Infinity;
  // X slab.
  if (Math.abs(dx) < 1e-9) {
    if (ox < minX || ox > maxX) return -1;
  } else {
    let t1 = (minX - ox) / dx;
    let t2 = (maxX - ox) / dx;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
  }
  // Y slab.
  if (Math.abs(dy) < 1e-9) {
    if (oy < minY || oy > maxY) return -1;
  } else {
    let t1 = (minY - oy) / dy;
    let t2 = (maxY - oy) / dy;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
  }
  // Z slab.
  if (Math.abs(dz) < 1e-9) {
    if (oz < minZ || oz > maxZ) return -1;
  } else {
    let t1 = (minZ - oz) / dz;
    let t2 = (maxZ - oz) / dz;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
  }
  if (tmax < Math.max(tmin, 0)) return -1;
  return tmin < 0 ? 0 : tmin;
}

/** Result of an authoritative hitscan trace. */
interface HitResult {
  hit: boolean;
  headshot: boolean;
  /** Forward distance to the connecting hitbox (for tracer length / debugging). */
  dist: number;
}

/**
 * Trace a hitscan shot from `shooter`'s eye along its OWN yaw/pitch against the
 * `target`'s head sphere and body capsule, with cover occlusion. The head is
 * checked first (§8) and on a tie the nearer hitbox wins. SERVER-AUTHORITATIVE:
 * the direction comes from the shooter's state, never from client input.
 */
export function traceHitscan(
  shooter: FighterState,
  target: FighterState,
  arena: ArenaSpec,
  range: number,
  yawJit = 0,
  pitchJit = 0,
): HitResult {
  const miss: HitResult = { hit: false, headshot: false, dist: 0 };
  if (!target.alive) return miss;
  const ox = shooter.pos.x;
  const oy = shooter.y + EYE_HEIGHT;
  const oz = shooter.pos.z;
  // Spread cone offsets (yawJit/pitchJit) are added to the aim — pinpoint when
  // aiming, wide on the hip. They come from the seeded PRNG so the trace stays
  // deterministic + replay-stable.
  const d = aimDir(shooter.yaw + yawJit, shooter.pitch + pitchJit);

  // Head sphere (checked first).
  const headCx = target.pos.x;
  const headCy = target.y + HEAD_CENTER_Y;
  const headCz = target.pos.z;
  const tHead = rayHitsSphere(ox, oy, oz, d.x, d.y, d.z, headCx, headCy, headCz, HEAD_RADIUS);

  // Body capsule spine from the capsule base to EYE_HEIGHT.
  const tBody = rayHitsCapsule(
    ox, oy, oz, d.x, d.y, d.z,
    target.pos.x, target.pos.z, target.y, target.y + EYE_HEIGHT, CAPSULE_RADIUS,
  );

  // Nearest connecting hitbox within range, head-priority on a tie.
  const best = Math.min(tHead, tBody);
  if (best === Infinity || best > range) return miss;
  if (occluded(ox, oy, oz, d.x, d.y, d.z, best, arena)) return miss;
  const isHead = tHead <= tBody && tHead !== Infinity;
  return { hit: true, headshot: isHead, dist: best };
}

// ─────────────────────────────────────────────────────────────────────────────
// FIRE RESOLUTION — cadence + ammo gate, then authoritative hitscan + damage.
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Resolve `shooter`'s fire intent for THIS tick against `target`, mutating the
 * (already-copied) fighters. Respects per-weapon cadence (lastFireTick) and
 * ammo; on a connecting rifle shot applies damage (×headMult on a headshot),
 * decrements ammo, stamps lastFireTick, and on lethal damage flips the target's
 * `alive`. Advances `prngSeedRef.v` deterministically per shot (future spread).
 * Returns whether a shot was actually fired (for event emission upstream).
 */
function resolveFire(
  tick: number,
  shooter: FighterState,
  target: FighterState,
  arena: ArenaSpec,
  input: DuelInput | null,
  prngSeedRef: { v: number },
): boolean {
  if (!input || !input.fire || !shooter.alive) return false;
  // Can't shoot while sprinting (CoD-style: drop sprint to fire).
  if (input.sprint === true) return false;
  // Can't shoot mid-reload (reloadEndTick is -1 when not reloading, so this only
  // blocks while a reload is actively in progress).
  if (tick < shooter.reloadEndTick) return false;
  const spec = WEAPONS[shooter.weapon];
  // Cadence gate (frame-exact).
  const gap = minTicksBetweenShots(spec);
  if (shooter.lastFireTick >= 0 && tick - shooter.lastFireTick < gap) return false;
  // Ammo gate.
  const ammo = shooter.ammo[shooter.weapon];
  if (ammo <= 0) return false;

  // Draw TWO seeded values per shot — a deterministic spread cone (angle +
  // radius). Same seed + same shot order on server and client → identical cone.
  const r1 = mulberry32(prngSeedRef.v);
  const r2 = mulberry32(r1.next >>> 0);
  prngSeedRef.v = r2.next >>> 0;
  const u1 = (r1.next >>> 0) / 4294967296;
  const u2 = (r2.next >>> 0) / 4294967296;

  // Stamp cadence + spend ammo regardless of hit (a missed shot still costs).
  shooter.lastFireTick = tick;
  if (Number.isFinite(ammo)) shooter.ammo[shooter.weapon] = ammo - 1;

  // Only the hitscan rifle resolves damage this phase.
  if (!spec.hitscan) return true;

  // Spread half-angle from shooter state: ADS = pinpoint, hip = wide, +moving,
  // +airborne. Sample the cone uniformly (sqrt of u2 for area-uniform radius).
  const moving = Math.sqrt(shooter.vx * shooter.vx + shooter.vz * shooter.vz) > MOVE_SPREAD_SPEED;
  const airborne = shooter.y > 1e-3 || Math.abs(shooter.vy) > 0.1;
  let spread = input.ads === true ? ADS_SPREAD : HIP_SPREAD;
  if (moving) spread += MOVE_SPREAD_ADD;
  if (airborne) spread += AIR_SPREAD_ADD;
  const ang = u1 * Math.PI * 2;
  const mag = Math.sqrt(u2) * spread;
  const yawJit = Math.cos(ang) * mag;
  const pitchJit = Math.sin(ang) * mag;

  const res = traceHitscan(shooter, target, arena, spec.range, yawJit, pitchJit);
  if (res.hit) {
    const dmg = res.headshot ? spec.damage * spec.headMult : spec.damage;
    target.hp = target.hp - dmg;
    if (target.hp <= 0) {
      target.hp = 0;
      target.alive = false;
    }
  }
  return true;
}

/**
 * Reload state machine for one fighter this tick (called BEFORE resolveFire so a
 * reload that completes this tick can fire immediately). Deterministic, mutates
 * the already-copied fighter:
 *   1. Complete an in-progress reload whose timer elapsed → magazine refilled.
 *   2. Otherwise start a reload — on an explicit R (input.reload) OR automatically
 *      when fire is held on an empty magazine — if the mag isn't already full.
 * Melee (Infinity ammo) never reloads. Reserve is unlimited (always refills full).
 */
function processReload(tick: number, f: FighterState, input: DuelInput | null): void {
  if (!f.alive) return;
  if (f.reloadEndTick >= 0 && tick >= f.reloadEndTick) {
    f.ammo[f.weapon] = WEAPONS[f.weapon].ammo;
    f.reloadEndTick = -1;
  }
  if (f.reloadEndTick >= 0) return; // still reloading
  const cap = WEAPONS[f.weapon].ammo;
  if (!Number.isFinite(cap) || f.ammo[f.weapon] >= cap) return; // melee / full mag
  const wantReload =
    input != null && (input.reload === true || (input.fire === true && f.ammo[f.weapon] <= 0));
  if (wantReload) f.reloadEndTick = tick + RELOAD_TICKS;
}

// ─────────────────────────────────────────────────────────────────────────────
// THE STEP — the single source of truth. PURE: (state, inputs, dt) → next state.
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Advance the duel by exactly one fixed tick. Deterministic and side-effect-free:
 *
 *   stepDuel(s, i, DUEL_DT) === stepDuel(s, i, DUEL_DT)  // byte-identical, always
 *
 * Order of operations (fixed, so server and client replay match exactly):
 *   1. If already decided (winner set), return a copy unchanged (terminal).
 *   2. For each fighter in ROLE_ORDER: apply look, then integrate movement.
 *      Movement uses positions from the START of the tick (both fighters see
 *      the same pre-step world), so processing order can't bias movement.
 *   3. For each fighter in ROLE_ORDER: resolve fire against the OTHER fighter,
 *      using the post-movement positions. Fire is sequenced lander→owner; a
 *      lethal lander shot can therefore prevent the owner's same-tick shot
 *      (consistent and replay-stable because the order is fixed).
 *   4. Set `winner` if exactly one fighter is dead (and tie → null winner only
 *      if both somehow die; resolved owner-favored by the engine, not here).
 *   5. tick + 1.
 *
 * `dt` is accepted for API symmetry and asserted to equal DUEL_DT in spirit;
 * the integrator uses the module constant DUEL_DT so a wrong dt cannot silently
 * desync one end. (We deliberately do NOT read `dt` for integration — see the
 * determinism contract; it is here so the signature matches the spec and future
 * sub-stepping can be added centrally.)
 */
export function stepDuel(
  state: DuelSimState,
  inputs: { lander: DuelInput | null; owner: DuelInput | null },
  dt: number,
): DuelSimState {
  // Reference dt so the param is "used" (strict noUnusedParameters-safe) and to
  // document that the integrator is pinned to DUEL_DT regardless of the arg.
  void dt;

  // (1) Terminal: a decided duel is frozen. Return a shallow-cloned snapshot so
  // callers still get a fresh object (immutable-out contract) without stepping.
  if (state.winner !== null) {
    return cloneState(state);
  }

  // (2) Look + movement, fighters in FIXED ROLE_ORDER, off the pre-step world.
  const next: { lander: FighterState; owner: FighterState } = {
    lander: state.fighters.lander,
    owner: state.fighters.owner,
  };
  for (let i = 0; i < ROLE_ORDER.length; i++) {
    const role = ROLE_ORDER[i];
    const f = copyFighter(state.fighters[role]);
    applyLook(f, inputs[role]);
    const moved = integrate(f, inputs[role], state.arena);
    // applyLook already set yaw/pitch on `f`; carry them onto the integrated
    // copy (integrate preserves yaw/pitch from its input, which is `f`).
    next[role] = moved;
  }

  // (3) Fire resolution, fighters in FIXED ROLE_ORDER, vs the post-move opponent.
  const seedRef = { v: state.prngSeed >>> 0 };
  for (let i = 0; i < ROLE_ORDER.length; i++) {
    const role = ROLE_ORDER[i];
    const other: DuelRole = role === "lander" ? "owner" : "lander";
    // Reload BEFORE fire so a reload that completes this tick can shoot, and a
    // fire-on-empty starts a reload (which then blocks this tick's shot).
    processReload(state.tick, next[role], inputs[role]);
    resolveFire(state.tick, next[role], next[other], state.arena, inputs[role], seedRef);
  }

  // (4) Decide a winner: first fighter to lose all HP loses. If both are dead
  // (pathological same-tick double-kill) leave winner null — the engine resolves
  // owner-favored; the pure sim doesn't invent a coin-flip.
  let winner: DuelRole | null = null;
  const landerDead = !next.lander.alive;
  const ownerDead = !next.owner.alive;
  if (landerDead && !ownerDead) winner = "owner";
  else if (ownerDead && !landerDead) winner = "lander";

  // (5) Advance the tick.
  return {
    tick: state.tick + 1,
    fighters: next,
    arena: state.arena,
    prngSeed: seedRef.v >>> 0,
    winner,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// CLONING — deep enough to keep `stepDuel` non-mutating.
// ─────────────────────────────────────────────────────────────────────────────
function copyFighter(f: FighterState): FighterState {
  return {
    pos: { x: f.pos.x, z: f.pos.z },
    y: f.y,
    vx: f.vx,
    vz: f.vz,
    vy: f.vy,
    yaw: f.yaw,
    pitch: f.pitch,
    hp: f.hp,
    maxHp: f.maxHp,
    weapon: f.weapon,
    ammo: { rifle: f.ammo.rifle, launcher: f.ammo.launcher, melee: f.ammo.melee },
    lastFireTick: f.lastFireTick,
    reloadEndTick: f.reloadEndTick,
    alive: f.alive,
  };
}

/** Fresh copy of a whole state (arena shared by reference — it's immutable). */
export function cloneState(s: DuelSimState): DuelSimState {
  return {
    tick: s.tick,
    fighters: { lander: copyFighter(s.fighters.lander), owner: copyFighter(s.fighters.owner) },
    arena: s.arena,
    prngSeed: s.prngSeed >>> 0,
    winner: s.winner,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// WEAPON SWITCH — applied as part of input processing in the (future) runtime;
// exposed as a pure helper so both ends switch identically. Validates the kind.
// ─────────────────────────────────────────────────────────────────────────────
/** Returns a new weapon kind for a fighter given a switch intent (null/invalid
 *  keeps the current weapon). Pure — no mutation. */
export function nextWeapon(current: WeaponKind, requested: WeaponKind | null): WeaponKind {
  if (requested === null) return current;
  // Validate against the fixed list (defensive against a junk client value).
  for (let i = 0; i < WEAPON_ORDER.length; i++) {
    if (WEAPON_ORDER[i] === requested) return requested;
  }
  return current;
}

// ─────────────────────────────────────────────────────────────────────────────
// WIRE SNAPSHOT — a compact, ROUNDED projection of the live state for the future
// `duel:state` channel (§10). PURE and lossy-but-stable: positions/angles are
// rounded to fixed precision so the payload is small and identical for identical
// state (no float jitter on the wire). This is presentation only — never fed
// back into the sim, so the rounding can never cause integrator drift.
// ─────────────────────────────────────────────────────────────────────────────
/** One fighter as it appears on the wire. */
export interface WireFighter {
  role: DuelRole;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  hp: number;
  weapon: WeaponKind;
  alive: boolean;
}

/** Compact snapshot for `duel:state`. `ackSeqByRole` echoes each combatant's
 *  last applied input seq for client reconciliation (Phase 55). */
export interface WireSnapshot {
  tick: number;
  fighters: WireFighter[];
  winner: DuelRole | null;
  ackSeqByRole: { lander: number; owner: number };
}

/** Round to `places` decimals deterministically (round-half-up via Math.round
 *  on a scaled value — identical on every V8). */
function round(v: number, places: number): number {
  const k = Math.pow(10, places);
  return Math.round(v * k) / k;
}

/**
 * Build the compact wire snapshot. Positions to 3 decimals (~1 mm), angles to
 * 4 decimals (~0.006°), HP to a whole number (ceil so 0.4 HP still shows 1
 * until it's truly dead — avoids a "0 HP but alive" flicker on spectators).
 * `ackSeqByRole` is supplied by the caller (the runtime tracks last-applied
 * input per role); defaults to -1 when unknown.
 */
export function serializeSnapshot(
  state: DuelSimState,
  ackSeqByRole: { lander: number; owner: number } = { lander: -1, owner: -1 },
): WireSnapshot {
  const fighters: WireFighter[] = [];
  for (let i = 0; i < ROLE_ORDER.length; i++) {
    const role = ROLE_ORDER[i];
    const f = state.fighters[role];
    fighters.push({
      role,
      x: round(f.pos.x, 3),
      y: round(f.y, 3),
      z: round(f.pos.z, 3),
      yaw: round(f.yaw, 4),
      pitch: round(f.pitch, 4),
      hp: f.alive ? Math.max(1, Math.ceil(f.hp)) : 0,
      weapon: f.weapon,
      alive: f.alive,
    });
  }
  return {
    tick: state.tick,
    fighters,
    winner: state.winner,
    ackSeqByRole: { lander: ackSeqByRole.lander, owner: ackSeqByRole.owner },
  };
}
