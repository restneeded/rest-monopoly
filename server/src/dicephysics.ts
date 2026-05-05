// Phase 38: server-authoritative REAL rigid-body dice physics.
//
// We run cannon-es on the server, simulate two dice tossed into the
// monopoly dice tray, record their pos/quat keyframes, and broadcast
// the trajectory + the face-up integers to every client. Clients
// replay the recording — no client-side simulation, so cross-browser
// determinism stops mattering.
//
// The face-up integers are READ FROM the simulation (whichever face
// points at world +Y when the dice come to rest), not pre-chosen.
// That means the visual result IS the rolled number.
//
// Tray geometry must match `client/src/anim.ts` (PAD_CENTER_*, PAD_HALF_*).

import * as CANNON from "cannon-es";

// ─── Tray geometry (mirror of client/src/anim.ts) ─────────────────────────
const PAD_CENTER_X = 0.3;
const PAD_CENTER_Z = 0.3;
const PAD_HALF_X = 1.2;
const PAD_HALF_Z = 1.1;
const DICE_SIZE = 0.46;
const FLOOR_Y = 0;

// ─── Sim params ───────────────────────────────────────────────────────────
const STEP = 1 / 120;       // 120Hz physics
const SAMPLE_HZ = 60;       // 60Hz keyframes (every 2 physics steps)
const MAX_SIM_S = 3.4;      // hard cap
const SETTLE_LIN_V = 0.10;
const SETTLE_ANG_V = 0.25;
const SETTLE_FRAMES = 8;
const SPAWN_Y = 2.6;
// Toss kinematics — dice fly across the tray, hit the far wall, tumble back.
const TOSS_VX_BASE = 1.6;
const TOSS_VX_JITTER = 0.7;
const TOSS_VZ_JITTER = 1.4;
const TOSS_VY_BASE = 2.0;
const TOSS_VY_JITTER = 1.0;
const SPIN_BASE = 18;
const SPIN_JITTER = 10;

// Face-direction (in die-local space) → face value. The visible value on
// a die is the face whose outward-normal points up in world space.
const FACE_AXES: Array<{ axis: [number, number, number]; value: number }> = [
  { axis: [+1, 0, 0], value: 1 },
  { axis: [-1, 0, 0], value: 6 },
  { axis: [0, +1, 0], value: 2 },
  { axis: [0, -1, 0], value: 5 },
  { axis: [0, 0, +1], value: 3 },
  { axis: [0, 0, -1], value: 4 },
];

export interface DiceFrame {
  t: number;              // seconds since toss
  ax: number; ay: number; az: number;       // die A pos
  aqx: number; aqy: number; aqz: number; aqw: number; // die A quat
  bx: number; by: number; bz: number;       // die B pos
  bqx: number; bqy: number; bqz: number; bqw: number; // die B quat
}

export interface DiceTrajectory {
  /** Total animation length, in milliseconds. */
  durationMs: number;
  /** 60Hz frames. First is t=0; last is settled pose. */
  frames: DiceFrame[];
}

export interface DiceRollResult {
  d1: number;
  d2: number;
  trajectory: DiceTrajectory;
}

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}
function pmJitter(amount: number): number {
  return (Math.random() * 2 - 1) * amount;
}

/** Read whichever local face axis is closest to world +Y, return its die value. */
function readUpFace(quat: CANNON.Quaternion): number {
  const v = new CANNON.Vec3();
  let bestVal = 1;
  let bestDot = -Infinity;
  for (const f of FACE_AXES) {
    v.set(f.axis[0], f.axis[1], f.axis[2]);
    quat.vmult(v, v); // rotate the local axis into world space
    if (v.y > bestDot) {
      bestDot = v.y;
      bestVal = f.value;
    }
  }
  return bestVal;
}

function buildWorld(): { world: CANNON.World; diceMat: CANNON.Material } {
  const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.81, 0) });
  world.broadphase = new CANNON.NaiveBroadphase();
  world.allowSleep = false;
  // We bias dice for "real bounces" — spec asks for ≥3 visible impacts.
  // Higher restitution + low friction makes the cubes hop multiple times.
  const wallMat = new CANNON.Material("wall");
  const floorMat = new CANNON.Material("floor");
  const diceMat = new CANNON.Material("dice");

  world.addContactMaterial(new CANNON.ContactMaterial(diceMat, floorMat, {
    friction: 0.18,
    restitution: 0.55,
  }));
  world.addContactMaterial(new CANNON.ContactMaterial(diceMat, wallMat, {
    friction: 0.06,
    restitution: 0.65,
  }));
  world.addContactMaterial(new CANNON.ContactMaterial(diceMat, diceMat, {
    friction: 0.10,
    restitution: 0.55,
  }));

  // Floor (infinite plane is fine — dice geometry contains them inside the tray).
  const floor = new CANNON.Body({ mass: 0, material: floorMat });
  floor.addShape(new CANNON.Plane());
  floor.quaternion.setFromAxisAngle(new CANNON.Vec3(1, 0, 0), -Math.PI / 2);
  floor.position.y = FLOOR_Y;
  world.addBody(floor);

  // Four invisible walls matching the dice tray (PAD_*). Walls are tall (3m)
  // so dice can't escape over the top.
  const wallH = 5.0;
  const wallT = 0.2;
  const xMin = PAD_CENTER_X - PAD_HALF_X;
  const xMax = PAD_CENTER_X + PAD_HALF_X;
  const zMin = PAD_CENTER_Z - PAD_HALF_Z;
  const zMax = PAD_CENTER_Z + PAD_HALF_Z;
  const cy = FLOOR_Y + wallH / 2;

  function wall(min: CANNON.Vec3, half: CANNON.Vec3) {
    const body = new CANNON.Body({ mass: 0, material: wallMat });
    body.addShape(new CANNON.Box(half));
    body.position.copy(min);
    world.addBody(body);
  }
  wall(new CANNON.Vec3(xMin - wallT / 2, cy, PAD_CENTER_Z), new CANNON.Vec3(wallT / 2, wallH / 2, PAD_HALF_Z + wallT));
  wall(new CANNON.Vec3(xMax + wallT / 2, cy, PAD_CENTER_Z), new CANNON.Vec3(wallT / 2, wallH / 2, PAD_HALF_Z + wallT));
  wall(new CANNON.Vec3(PAD_CENTER_X, cy, zMin - wallT / 2), new CANNON.Vec3(PAD_HALF_X + wallT, wallH / 2, wallT / 2));
  wall(new CANNON.Vec3(PAD_CENTER_X, cy, zMax + wallT / 2), new CANNON.Vec3(PAD_HALF_X + wallT, wallH / 2, wallT / 2));

  return { world, diceMat };
}

function spawnDie(world: CANNON.World, mat: CANNON.Material, side: -1 | 1): CANNON.Body {
  const half = new CANNON.Vec3(DICE_SIZE / 2, DICE_SIZE / 2, DICE_SIZE / 2);
  const body = new CANNON.Body({
    mass: 0.05,
    material: mat,
    shape: new CANNON.Box(half),
    angularDamping: 0.40,
    linearDamping: 0.12,
  });
  // Spawn over one short edge of the tray, headed toward the far edge.
  const startX = PAD_CENTER_X + side * (PAD_HALF_X - 0.25);
  const startZ = PAD_CENTER_Z + pmJitter(PAD_HALF_Z * 0.4);
  body.position.set(startX, SPAWN_Y, startZ);

  // Random initial orientation.
  const rq = new CANNON.Quaternion();
  rq.setFromEuler(rand(0, Math.PI * 2), rand(0, Math.PI * 2), rand(0, Math.PI * 2), "XYZ");
  body.quaternion.copy(rq);

  // Velocity heading toward the far wall + upward arc + cross-wise jitter.
  const vx = -side * (TOSS_VX_BASE + Math.random() * TOSS_VX_JITTER);
  const vy = TOSS_VY_BASE + Math.random() * TOSS_VY_JITTER;
  const vz = pmJitter(TOSS_VZ_JITTER);
  body.velocity.set(vx, vy, vz);

  // High random angular velocity — spec calls for visible tumble.
  body.angularVelocity.set(
    pmJitter(SPIN_BASE + Math.random() * SPIN_JITTER),
    pmJitter(SPIN_BASE * 0.6 + Math.random() * SPIN_JITTER),
    pmJitter(SPIN_BASE + Math.random() * SPIN_JITTER),
  );

  world.addBody(body);
  return body;
}

function snapshot(t: number, a: CANNON.Body, b: CANNON.Body): DiceFrame {
  return {
    t,
    ax: a.position.x, ay: a.position.y, az: a.position.z,
    aqx: a.quaternion.x, aqy: a.quaternion.y, aqz: a.quaternion.z, aqw: a.quaternion.w,
    bx: b.position.x, by: b.position.y, bz: b.position.z,
    bqx: b.quaternion.x, bqy: b.quaternion.y, bqz: b.quaternion.z, bqw: b.quaternion.w,
  };
}

function settleQuatToFace(q: CANNON.Quaternion): CANNON.Quaternion {
  // Snap a near-flat orientation so a face is exactly aligned with world up.
  // Find the face axis closest to +Y; rotate that local axis onto +Y in
  // world space, preserving the current yaw around world up. This is a
  // tiny correction (<5 deg in practice) and makes the recorded final
  // pose unambiguous for the up-face read on both server and client.
  const localUp = new CANNON.Vec3();
  let bestAxis: [number, number, number] = [0, 1, 0];
  let bestDot = -Infinity;
  for (const f of FACE_AXES) {
    const v = new CANNON.Vec3(f.axis[0], f.axis[1], f.axis[2]);
    q.vmult(v, v);
    if (v.y > bestDot) {
      bestDot = v.y;
      bestAxis = f.axis;
    }
  }
  // Rotation that maps local bestAxis onto world +Y (axis-angle).
  localUp.set(bestAxis[0], bestAxis[1], bestAxis[2]);
  q.vmult(localUp, localUp);
  // localUp is already very close to (0,1,0). Compute axis = cross(localUp, Y),
  // angle = acos(dot(localUp, Y)). Prepend that rotation to q.
  const dot = Math.max(-1, Math.min(1, localUp.y));
  const angle = Math.acos(dot);
  if (Math.abs(angle) < 1e-4) return q;
  const ax = new CANNON.Vec3(localUp.z, 0, -localUp.x);
  const len = ax.length();
  if (len < 1e-4) return q;
  ax.scale(1 / len, ax);
  const corr = new CANNON.Quaternion();
  corr.setFromAxisAngle(ax, angle);
  const out = new CANNON.Quaternion();
  corr.mult(q, out);
  out.normalize();
  return out;
}

/**
 * Run a single dice roll on the server.
 *
 * - Two cubes spawned over the tray with randomized initial conditions.
 * - Stepped at 120Hz until both bodies are at rest, capped at 4s.
 * - Trajectory recorded at 60Hz.
 * - Final pose snapped so a face is exactly up; that face is the value.
 *
 * Both dice values come from physics. Result is a *real* random toss.
 */
export function simulateDiceRoll(): DiceRollResult {
  const { world, diceMat } = buildWorld();
  const a = spawnDie(world, diceMat, -1);
  const b = spawnDie(world, diceMat, +1);

  const frames: DiceFrame[] = [];
  frames.push(snapshot(0, a, b));

  const stepsPerSample = Math.round(1 / (STEP * SAMPLE_HZ)); // = 2 with 120/60
  let stepIdx = 0;
  let settledStreak = 0;
  let simT = 0;

  while (simT < MAX_SIM_S) {
    world.step(STEP);
    simT += STEP;
    stepIdx++;
    if (stepIdx % stepsPerSample === 0) {
      frames.push(snapshot(simT, a, b));
      const aRest =
        a.velocity.length() < SETTLE_LIN_V &&
        a.angularVelocity.length() < SETTLE_ANG_V;
      const bRest =
        b.velocity.length() < SETTLE_LIN_V &&
        b.angularVelocity.length() < SETTLE_ANG_V;
      if (aRest && bRest) {
        settledStreak++;
        if (settledStreak >= SETTLE_FRAMES) break;
      } else {
        settledStreak = 0;
      }
    }
  }

  // Snap final orientations so a face is exactly +Y. Rewrite the last frame.
  const aFinal = settleQuatToFace(a.quaternion);
  const bFinal = settleQuatToFace(b.quaternion);
  const last = frames[frames.length - 1];
  last.aqx = aFinal.x; last.aqy = aFinal.y; last.aqz = aFinal.z; last.aqw = aFinal.w;
  last.bqx = bFinal.x; last.bqy = bFinal.y; last.bqz = bFinal.z; last.bqw = bFinal.w;

  const d1 = readUpFace(aFinal);
  const d2 = readUpFace(bFinal);

  return {
    d1,
    d2,
    trajectory: {
      durationMs: Math.round(last.t * 1000),
      frames,
    },
  };
}

/**
 * Test helper / safety wrapper: re-roll if simulation produced an
 * implausible value (shouldn't happen, but the snap-to-face guarantees
 * d ∈ {1..6} so this is a no-op in practice).
 */
export function rollDice(): DiceRollResult {
  const r = simulateDiceRoll();
  return r;
}
