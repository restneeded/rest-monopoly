// Phase 22: cinematic camera director.
//
// State machine on top of useFrame that drives the camera position + lookAt
// based on game events. Replaces the inline CameraFocus from phase 9/12.
//
// Shots, in priority order:
//   100  intro flyover    — once when game enters in-game; user-interruptible
//    90  win celebration  — when phase=finished
//    70  dice focus       — when dice are rolled (transient)
//    65  jail slam        — Phase 45: a player is thrown into jail
//    60  card cinematic   — while a card is being shown
//    55  purchase dolly   — Phase 45: a property is bought (new ownership key)
//    50  token spotlight  — while a token is hopping
//    10  idle drift       — after >15s of no events + no interaction
//     0  default          — at DEFAULT_CAMERA_POS, lookAt origin
//
// Phase 45: jail < dice on purpose — the jail teleport always follows a roll,
// so a jail event arriving during the dice shot is queued (pending ref with a
// ~6s TTL) and promoted the moment the dice shot evolves back to default.
//
// User OrbitControls drag pauses ALL director shots for SUPPRESS_AFTER_DRAG_MS.
// During suppression we don't write camera position at all — OrbitControls
// owns the camera. An ongoing intro is interrupted by a drag and demoted to
// default at its current position.
//
// Cinematic toggle: when OFF, only intro + idle drift fire. Dice/card/token
// shots are gated. The win celebration always fires (it's the game's payoff).
// Cinematic preference is persisted in localStorage.

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { PerspectiveCamera } from "three";
import { tileTransform } from "./board";
import {
  lerp,
  clamp01,
  easeInOutCubic,
  PAD_CENTER_X,
  PAD_CENTER_Z,
} from "./anim";
import { shakeEnvelope } from "./shake";
import type { GameState } from "./types";

// ---- Constants ------------------------------------------------------------
export const DEFAULT_CAMERA_POS: [number, number, number] = [0, 11.5, 13];
// Phase 46: portrait phones. FOV 45 is VERTICAL; at aspect 390/844 the
// horizontal FOV shrinks to ~22° and the landscape default shows only ~58%
// of the board's width. Pulling up/back to [0,19.5,22] puts the visible
// half-width at ~5.6 units vs the 5.7-unit board+trim — the whole table
// fits. Still inside OrbitControls maxDistance 32.
export const DEFAULT_CAMERA_POS_PORTRAIT: [number, number, number] = [0, 19.5, 22];
export const DEFAULT_LOOK_AT: [number, number, number] = [0, 0.5, 0];
export const DEFAULT_FOV = 45;
// Phase 49: live mobile audit — the angled perspective still clipped the
// near (bottom-right) corner in portrait: the Phase 46 fit math measured
// the mid-plane, but the GO corner is ~6 units nearer the camera and
// projects wider. A vertical-FOV boost (45 → 56) restores the margin
// without pulling the camera so far back the board turns into a postage
// stamp. Applied as a delta to EVERY shot so cinematics keep their
// relative framing in portrait.
const PORTRAIT_FOV_BOOST = 11;

/** Aspect-aware default — portrait (aspect < 0.9) gets the high wide shot. */
function defaultCamPos(aspect: number): [number, number, number] {
  return aspect < 0.9 ? DEFAULT_CAMERA_POS_PORTRAIT : DEFAULT_CAMERA_POS;
}

/** Phase 49: per-shot FOV widening for narrow viewports. */
export function fovFor(baseFov: number, aspect: number): number {
  return aspect < 0.9 ? baseFov + PORTRAIT_FOV_BOOST : baseFov;
}

const SUPPRESS_AFTER_DRAG_MS = 5000;
const FOV_LERP = 0.05;
const SHAKE_AMPLITUDE = 0.18;

// Shot timings
const INTRO_DURATION_MS = 4000;
const DICE_FOCUS_IN_MS = 400;
// Phase 30: dice hold extended from 2400 → 3000ms so the camera frames
// the pad through the entire ROLL+SNAP+HOLD window (3800ms total) plus a
// short readability beat after the snap settles. IN(400)+HOLD(3000)+OUT(500)
// = 3900ms, ~100ms past DICE_PHASE_MS so the camera is already easing back
// just as the dice despawn.
const DICE_FOCUS_HOLD_MS = 3000;
const DICE_FOCUS_OUT_MS = 500;
const TOKEN_FOCUS_SAFETY_MS = 4000;
const IDLE_TRIGGER_MS = 15_000;
const WIN_ORBIT_MS = 12000; // Phase 26: multi-act flyover
// Phase 45: purchase dolly — IN + hold + OUT = ~1800ms total.
const PURCHASE_IN_MS = 600;
const PURCHASE_OUT_MS = 600;
const PURCHASE_SHOT_MS = 1800;
// Phase 45: jail slam — swing in, hold ~1.2s on the cell, ease back.
const JAIL_IN_MS = 600;
const JAIL_HOLD_MS = 1200;
const JAIL_OUT_MS = 400;
const JAIL_SHOT_MS = JAIL_IN_MS + JAIL_HOLD_MS + JAIL_OUT_MS; // 2200
// Phase 45: how long a queued jail shot survives waiting for the dice shot.
const PENDING_JAIL_TTL_MS = 6000;
const JAIL_TILE_IDX = 10;

// ---- Cinematic mode singleton (persisted) --------------------------------
const LS_KEY = "monopoly:cinematic";
function loadCinematic(): boolean {
  try {
    const v = localStorage.getItem(LS_KEY);
    if (v === "0") return false;
    if (v === "1") return true;
  } catch { /* ignore */ }
  return true; // default ON
}

class _CinematicMode {
  enabled: boolean = loadCinematic();
  private _subs = new Set<(b: boolean) => void>();
  set(v: boolean) {
    if (this.enabled === v) return;
    this.enabled = v;
    try { localStorage.setItem(LS_KEY, v ? "1" : "0"); } catch { /* ignore */ }
    this._subs.forEach((fn) => fn(this.enabled));
  }
  toggle() { this.set(!this.enabled); }
  subscribe(fn: (b: boolean) => void): () => void {
    this._subs.add(fn);
    return () => { this._subs.delete(fn); };
  }
}
export const CinematicMode = new _CinematicMode();

// ---- Toggle UI ------------------------------------------------------------
export function CinematicToggle() {
  const [on, setOn] = useState<boolean>(CinematicMode.enabled);
  useEffect(() => CinematicMode.subscribe(setOn), []);
  return (
    <button
      className={`cinematic-toggle ${on ? "" : "off"}`}
      onClick={() => CinematicMode.toggle()}
      title={on ? "Cinematic camera ON — click to disable dramatic camera moves" : "Cinematic camera OFF — click to enable dramatic camera moves"}
      aria-label={on ? "Disable cinematic camera" : "Enable cinematic camera"}
    >
      {/* Film camera icon */}
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
        <rect x="2" y="7" width="14" height="10" rx="2" />
        <path d="M16 11l5-3v8l-5-3z" />
        {!on && <line x1="3" y1="3" x2="21" y2="21" stroke="#a44" strokeWidth="2" />}
      </svg>
    </button>
  );
}

// ---- Director -------------------------------------------------------------
type ShotKind =
  | "default" | "intro" | "dice" | "card" | "token" | "win" | "idle"
  | "purchase" | "jail"; // Phase 45

const PRIO: Record<ShotKind, number> = {
  default: 0,
  idle: 10,
  token: 50,
  purchase: 55, // Phase 45
  card: 60,
  jail: 65, // Phase 45
  dice: 70,
  win: 90,
  intro: 100,
};

interface ShotState {
  kind: ShotKind;
  startedAt: number;
  /** Phase 45: target tile for the purchase dolly (the freshly bought tile). */
  tileIdx?: number;
}

interface CameraDirectorProps {
  gameState: GameState;
  controlsRef: React.MutableRefObject<{ isDragging: boolean; lastDragAt: number }>;
  /** Notifies parent when a shot needs OrbitControls disabled (intro/win). */
  onLockedChange?: (locked: boolean) => void;
}

export function CameraDirector({ gameState, controlsRef, onLockedChange }: CameraDirectorProps) {
  const { camera } = useThree();

  const tmpPos = useMemo(() => new THREE.Vector3(), []);
  const tmpLook = useMemo(() => new THREE.Vector3(), []);
  const currentLook = useMemo(() => new THREE.Vector3(...DEFAULT_LOOK_AT), []);

  const shotRef = useRef<ShotState>({ kind: "default", startedAt: 0 });
  const lastEventAtRef = useRef<number>(performance.now());
  const lockedRef = useRef<boolean>(false);

  // Cinematic mode (read live, no re-render needed)
  const cinematicRef = useRef<boolean>(CinematicMode.enabled);
  useEffect(() => CinematicMode.subscribe((b) => { cinematicRef.current = b; }), []);

  // Event-detection refs
  const initializedRef = useRef<boolean>(false);
  const prevMoveSeqRef = useRef<number | null>(null);
  const prevCardSeqRef = useRef<number | null>(null);
  const prevFinishedRef = useRef<boolean>(false);
  // Phase 45: purchase + jail event detection
  const prevOwnedRef = useRef<Set<string>>(new Set());
  // First ownership sync is skipped so a mid-game (re)join doesn't read every
  // already-owned tile as a fresh purchase.
  const ownershipSyncedRef = useRef<boolean>(false);
  const prevInJailRef = useRef<Map<string, boolean>>(new Map());
  /** Expiry timestamp (ms) of a jail shot queued behind an active dice shot. */
  const pendingJailUntilRef = useRef<number>(0);

  // ---- One-time initial camera placement (high above) for intro flyover ----
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    const cam = camera as PerspectiveCamera;
    cam.position.set(0, 25, 0.001);
    cam.lookAt(0, 0.5, 0);
    cam.fov = fovFor(DEFAULT_FOV, cam.aspect); // Phase 49: portrait-aware
    cam.updateProjectionMatrix();
    const now = performance.now();
    shotRef.current = { kind: "intro", startedAt: now };
    lastEventAtRef.current = now;
    lockedRef.current = true;
    onLockedChange?.(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Phase 45: cheap derived deps so the event effect re-runs on ownership /
  // jail changes without depending on the whole gameState object. Note
  // propertyOwnership may be undefined on early/partial states.
  // Review fix: fingerprint IDENTITIES, not counts — offsetting changes in
  // one broadcast (a purchase + an equal bankruptcy forfeiture, a jailing +
  // a release) leave counts unchanged and would skip the effect entirely.
  const ownedKey = Object.keys(gameState.propertyOwnership ?? {}).join("|");
  let jailKey = "";
  for (const p of gameState.players) if (p.inJail) jailKey += p.socketId + "|";

  // ---- Event detection (effect-driven, dependent on observable seq fields) ----
  useEffect(() => {
    const now = performance.now();

    // Win celebration — always fires regardless of cinematic toggle
    if (gameState.phase === "finished" && !prevFinishedRef.current) {
      shotRef.current = { kind: "win", startedAt: now };
      lastEventAtRef.current = now;
      setLocked(true);
    }
    prevFinishedRef.current = gameState.phase === "finished";

    if (gameState.phase === "finished") return;

    const cinematic = cinematicRef.current;

    // Dice roll → dice focus shot
    const move = gameState.lastMove;
    if (move && move.seq !== prevMoveSeqRef.current) {
      prevMoveSeqRef.current = move.seq;
      const isCardMove = move.d1 === 0 && move.d2 === 0;
      if (cinematic) {
        if (!isCardMove && canOverride(shotRef.current.kind, "dice")) {
          shotRef.current = { kind: "dice", startedAt: now };
        } else if (isCardMove && canOverride(shotRef.current.kind, "token")) {
          shotRef.current = { kind: "token", startedAt: now };
        }
      }
      lastEventAtRef.current = now;
    }

    // Card draw → card cinematic shot
    const card = gameState.lastCardDrawn;
    const showingCard = gameState.turnPhase === "showing-card";
    if (cinematic && card && showingCard && card.seq !== prevCardSeqRef.current) {
      prevCardSeqRef.current = card.seq;
      if (canOverride(shotRef.current.kind, "card")) {
        shotRef.current = { kind: "card", startedAt: now };
      }
      lastEventAtRef.current = now;
    }

    // Phase 45: property purchase → gentle dolly toward the bought tile.
    // A purchase is a NEW key in propertyOwnership (trades/transfers reuse
    // existing keys and must not fire this shot).
    const ownership = gameState.propertyOwnership;
    if (ownership) {
      let newTile: number | null = null;
      for (const k in ownership) {
        if (!prevOwnedRef.current.has(k)) newTile = Number(k);
      }
      // Rebuild the prev set (also handles bankruptcies returning tiles).
      prevOwnedRef.current.clear();
      for (const k in ownership) prevOwnedRef.current.add(k);
      if (newTile !== null && ownershipSyncedRef.current && cinematic
          && canOverride(shotRef.current.kind, "purchase")) {
        shotRef.current = { kind: "purchase", startedAt: now, tileIdx: newTile };
        lastEventAtRef.current = now;
      }
      ownershipSyncedRef.current = true;
    }

    // Phase 45: player transitions INTO jail → dramatic jail-corner shot.
    // The teleport follows a dice roll, so if the dice shot is still running
    // we queue the jail shot and promote it when the dice shot ends.
    let jailedNow = false;
    for (const p of gameState.players) {
      // Review fix: require an explicitly observed false — a Phase 40
      // reconnect rebinds socketId, and an unseen id whose player is already
      // sitting in jail must baseline silently, not fire the cinematic.
      const was = prevInJailRef.current.get(p.socketId);
      if (p.inJail && was === false) jailedNow = true;
      prevInJailRef.current.set(p.socketId, p.inJail);
    }
    if (jailedNow && cinematic) {
      if (canOverride(shotRef.current.kind, "jail")) {
        shotRef.current = { kind: "jail", startedAt: now };
      } else if (shotRef.current.kind === "dice") {
        pendingJailUntilRef.current = now + PENDING_JAIL_TTL_MS;
      }
      lastEventAtRef.current = now;
    }

    // Token spotlight — fires on animating-move regardless of card vs dice path
    if (cinematic && gameState.turnPhase === "animating-move") {
      // Will be evolved/cleared in useFrame when phase changes back.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameState.phase, gameState.lastMove?.seq, gameState.lastCardDrawn?.seq,
      gameState.turnPhase, ownedKey, jailKey]);

  function setLocked(v: boolean) {
    if (lockedRef.current === v) return;
    lockedRef.current = v;
    onLockedChange?.(v);
  }

  // ---- Per-frame lerp ------------------------------------------------------
  useFrame(() => {
    const cam = camera as PerspectiveCamera;
    const now = performance.now();

    const sinceDrag = now - controlsRef.current.lastDragAt;
    const userControlled = sinceDrag < SUPPRESS_AFTER_DRAG_MS;

    if (userControlled) {
      // User is in control — refresh idle, kill non-essential director shots.
      lastEventAtRef.current = now;
      // Phase 45: a queued jail shot is non-essential too — drop it.
      pendingJailUntilRef.current = 0;
      // Intro is interruptible — exit early to default.
      if (shotRef.current.kind === "intro") {
        shotRef.current = { kind: "default", startedAt: now };
        setLocked(false);
      }
      // Demote idle if user grabbed the camera.
      if (shotRef.current.kind === "idle") {
        shotRef.current = { kind: "default", startedAt: now };
      }
      // Keep win locked (user shouldn't override the celebration).
      // Apply shake even during user control.
      applyShake(cam, now);
      return;
    }

    // Auto-evolve current shot
    const shot = shotRef.current;
    const elapsed = now - shot.startedAt;
    switch (shot.kind) {
      case "intro":
        if (elapsed > INTRO_DURATION_MS) {
          shotRef.current = { kind: "default", startedAt: now };
          setLocked(false);
        }
        break;
      case "dice":
        if (elapsed > DICE_FOCUS_IN_MS + DICE_FOCUS_HOLD_MS + DICE_FOCUS_OUT_MS) {
          // Phase 45: promote a queued jail shot the moment the dice shot
          // ends (the jail teleport always follows a roll, see header).
          if (pendingJailUntilRef.current > now && cinematicRef.current
              && gameState.phase !== "finished") {
            pendingJailUntilRef.current = 0;
            shotRef.current = { kind: "jail", startedAt: now };
            lastEventAtRef.current = now;
          } else {
            shotRef.current = { kind: "default", startedAt: now };
          }
        }
        break;
      case "purchase":
        if (elapsed > PURCHASE_SHOT_MS) {
          shotRef.current = { kind: "default", startedAt: now };
        }
        break;
      case "jail":
        if (elapsed > JAIL_SHOT_MS) {
          shotRef.current = { kind: "default", startedAt: now };
        }
        break;
      case "token":
        if (gameState.turnPhase !== "animating-move" || elapsed > TOKEN_FOCUS_SAFETY_MS) {
          shotRef.current = { kind: "default", startedAt: now };
        }
        break;
      case "card":
        if (gameState.turnPhase !== "showing-card") {
          shotRef.current = { kind: "default", startedAt: now };
        }
        break;
      case "win":
        if (gameState.phase !== "finished") {
          shotRef.current = { kind: "default", startedAt: now };
          setLocked(false);
        }
        break;
      case "idle":
        if (now - lastEventAtRef.current < 200) {
          shotRef.current = { kind: "default", startedAt: now };
        }
        break;
      case "default":
        // Trigger token spotlight if the move hop is currently animating.
        if (cinematicRef.current
            && gameState.turnPhase === "animating-move"
            && canOverride("default", "token")) {
          shotRef.current = { kind: "token", startedAt: now };
          lastEventAtRef.current = now;
        }
        // Trigger idle drift after long quiet
        else if (now - lastEventAtRef.current > IDLE_TRIGGER_MS) {
          shotRef.current = { kind: "idle", startedAt: now };
        }
        break;
    }

    // Compute target pos / lookAt / fov for current shot
    const cur = shotRef.current;
    computeShotTarget(cur, now, gameState, tmpPos, tmpLook, cam.aspect);
    let fovTarget = DEFAULT_FOV;
    let posAlpha = 0.07;

    switch (cur.kind) {
      case "intro": fovTarget = 38; posAlpha = 0.06; break;
      case "win":   fovTarget = 36; posAlpha = 0.07; break;
      case "dice":  fovTarget = 40; posAlpha = 0.10; break;
      case "card":  fovTarget = 41; posAlpha = 0.06; break;
      case "token": fovTarget = 42; posAlpha = 0.05; break;
      case "purchase": fovTarget = 42; posAlpha = 0.07; break; // Phase 45
      case "jail":  fovTarget = 38; posAlpha = 0.08; break;    // Phase 45
      case "idle":  fovTarget = 45; posAlpha = 0.015; break;
      default:      fovTarget = DEFAULT_FOV; posAlpha = 0.07;
    }
    // Phase 49: widen every shot on narrow viewports (aspect updates live on
    // orientation change — the lerp below glides to the new target).
    fovTarget = fovFor(fovTarget, cam.aspect);

    // Lerp position
    cam.position.x = lerp(cam.position.x, tmpPos.x, posAlpha);
    cam.position.y = lerp(cam.position.y, tmpPos.y, posAlpha);
    cam.position.z = lerp(cam.position.z, tmpPos.z, posAlpha);

    // Lookat: only override for high-priority shots where OrbitControls is
    // disabled (intro, win). Lower-priority shots leave OrbitControls' target
    // at origin to avoid fighting it.
    currentLook.x = lerp(currentLook.x, tmpLook.x, posAlpha);
    currentLook.y = lerp(currentLook.y, tmpLook.y, posAlpha);
    currentLook.z = lerp(currentLook.z, tmpLook.z, posAlpha);
    if (cur.kind === "intro" || cur.kind === "win" || cur.kind === "dice"
        || cur.kind === "purchase" || cur.kind === "jail") {
      // Phase 30: dice shot also applies lookAt so the camera tracks the
      // ROLL PAD (which is offset from origin) rather than fighting
      // OrbitControls' default origin target. OrbitControls is suppressed
      // during the dice shot anyway (no drag = no conflict).
      // Phase 45: purchase + jail target off-origin tiles for the same reason.
      cam.lookAt(currentLook.x, currentLook.y, currentLook.z);
    }

    cam.fov = lerp(cam.fov, fovTarget, FOV_LERP);
    cam.updateProjectionMatrix();

    applyShake(cam, now);
  });

  return null;
}

function canOverride(current: ShotKind, incoming: ShotKind): boolean {
  return PRIO[incoming] >= PRIO[current];
}

function computeShotTarget(
  shot: ShotState, now: number, gs: GameState,
  outPos: THREE.Vector3, outLook: THREE.Vector3, aspect: number,
) {
  const elapsed = now - shot.startedAt;
  // Phase 46: every DEFAULT_CAMERA_POS-relative shot frames from the
  // aspect-aware base so portrait phones keep the whole board in view.
  const BASE = defaultCamPos(aspect);

  switch (shot.kind) {
    case "intro": {
      const tRaw = clamp01(elapsed / INTRO_DURATION_MS);
      const t = easeInOutCubic(tRaw);
      // Start: high above looking down. End: DEFAULT.
      const startY = 25;
      const endY = BASE[1];
      const startZ = 0.001;
      const endZ = BASE[2];
      // Slight orbit during descent — rotate ~30° around Y.
      const orbit = (Math.PI / 6) * t; // 0 -> ~30°
      const radius = lerp(0, endZ, t);
      const x = -Math.sin(orbit) * radius * 0.4;
      const z = lerp(startZ, endZ, t) * Math.cos(orbit);
      outPos.set(x, lerp(startY, endY, t), z);
      outLook.set(0, 0.5, 0);
      return;
    }
    case "win": {
      // Phase 26: multi-act epic flyover composition.
      //   Act A (0.00–0.16): high pull-back from default — board reveal
      //   Act B (0.16–0.42): wide orbit at altitude, long arc
      //   Act C (0.42–0.65): swooping low pass close to the winner's token
      //   Act D (0.65–0.85): rise to a cinematic 3/4 hero shot on the winner
      //   Act E (0.85–1.00): settle into a slow stationary pano with breathing
      // After WIN_ORBIT_MS we loop just Act E (gentle pano) so the camera
      // never freezes during a long celebration.
      const looped = elapsed > WIN_ORBIT_MS
        ? WIN_ORBIT_MS * 0.85 + ((elapsed - WIN_ORBIT_MS * 0.85) % (WIN_ORBIT_MS * 0.15))
        : elapsed;
      const tRaw = clamp01(looped / WIN_ORBIT_MS);

      // Winner tile world position (for swoop + hero shot).
      let wx = 0, wz = 0;
      if (gs.winnerId) {
        const winner = gs.players.find((p) => p.socketId === gs.winnerId);
        if (winner) {
          const tt = tileTransform(winner.position);
          wx = tt.x;
          wz = tt.z;
        }
      }

      // Helper: re-normalize tRaw within an act window.
      const subT = (a: number, b: number) =>
        clamp01((tRaw - a) / Math.max(0.0001, b - a));

      let camX = 0, camY = 0, camZ = 0;
      let lx = 0, ly = 0.5, lz = 0;

      if (tRaw < 0.16) {
        // Act A: pull back from default upward.
        const t = easeInOutCubic(subT(0, 0.16));
        const startR = 13;
        const r = lerp(startR, 22, t);
        const y = lerp(11.5, 18, t);
        const ang = Math.PI * 0.25 - 0.05 * t;
        camX = Math.cos(ang) * r;
        camY = y;
        camZ = Math.sin(ang) * r;
      } else if (tRaw < 0.42) {
        // Act B: long altitude orbit.
        const t = subT(0.16, 0.42);
        const r = 22;
        const ang = Math.PI * 0.25 + t * Math.PI * 1.1;
        camX = Math.cos(ang) * r;
        camY = 18 + 1.5 * Math.sin(elapsed / 700);
        camZ = Math.sin(ang) * r;
      } else if (tRaw < 0.65) {
        // Act C: swooping low pass — descend toward winner from a side angle.
        const t = easeInOutCubic(subT(0.42, 0.65));
        const startR = 22;
        const endR = 7.5;
        const r = lerp(startR, endR, t);
        const startAng = Math.PI * 0.25 + Math.PI * 1.1;
        const endAng = startAng + Math.PI * 0.6;
        const ang = lerp(startAng, endAng, t);
        camX = wx + Math.cos(ang) * r;
        camY = lerp(18, 4.2, t);
        camZ = wz + Math.sin(ang) * r;
        // start looking at center, end at winner
        lx = lerp(0, wx, t);
        lz = lerp(0, wz, t);
        ly = lerp(0.5, 1.0, t);
      } else if (tRaw < 0.85) {
        // Act D: rise to a 3/4 hero shot on the winner.
        const t = easeInOutCubic(subT(0.65, 0.85));
        const r = lerp(7.5, 11, t);
        const ang = Math.PI * 0.25 + Math.PI * 1.1 + Math.PI * 0.6 + t * Math.PI * 0.5;
        camX = wx + Math.cos(ang) * r;
        camY = lerp(4.2, 9.5, t);
        camZ = wz + Math.sin(ang) * r;
        lx = wx;
        lz = wz;
        ly = 1.0;
      } else {
        // Act E: settle into a slow stationary pano with subtle breathing.
        // This loops while the celebration overlay remains visible.
        const t = subT(0.85, 1.0);
        const phase = (elapsed - WIN_ORBIT_MS * 0.85) / 7000;
        const breathe = Math.sin(phase * Math.PI * 2);
        const breatheY = 12 + 0.45 * breathe;
        const breatheR = 16 + 0.35 * Math.cos(phase * Math.PI * 2);
        const ang = Math.PI * 1.45 + Math.sin(phase * 0.6) * 0.18;
        camX = lerp(wx + Math.cos(ang) * 11, Math.cos(ang) * breatheR, t);
        camY = lerp(9.5, breatheY, t);
        camZ = lerp(wz + Math.sin(ang) * 11, Math.sin(ang) * breatheR, t);
        lx = lerp(wx, wx * 0.5, t);
        lz = lerp(wz, wz * 0.5, t);
        ly = 0.8;
      }
      outPos.set(camX, camY, camZ);
      outLook.set(lx, ly, lz);
      return;
    }
    case "dice": {
      // Phase 30: retargeted at the ROLL PAD (between center and GO corner).
      // Pull slightly closer + lower + nudge x toward pad center over IN,
      // hold, then ease back over OUT. The lookAt walks from the origin to
      // pad center so OrbitControls' target (origin) doesn't yank us.
      let z01: number;
      if (elapsed < DICE_FOCUS_IN_MS) {
        z01 = elapsed / DICE_FOCUS_IN_MS;
      } else if (elapsed > DICE_FOCUS_IN_MS + DICE_FOCUS_HOLD_MS) {
        const o = (elapsed - DICE_FOCUS_IN_MS - DICE_FOCUS_HOLD_MS) / DICE_FOCUS_OUT_MS;
        z01 = 1 - clamp01(o);
      } else {
        z01 = 1;
      }
      const ez = easeInOutCubic(z01);
      // Camera nudges slightly toward the pad (small x shift, lower y, closer
      // z). Magnitudes kept conservative so the framing change reads as a
      // gentle dolly rather than a cut.
      outPos.set(
        lerp(BASE[0], BASE[0] + PAD_CENTER_X * 0.55, ez),
        lerp(BASE[1], BASE[1] - 1.8, ez),
        lerp(BASE[2], BASE[2] - 2.4, ez),
      );
      outLook.set(
        lerp(0, PAD_CENTER_X, ez),
        lerp(0, 0.4, ez),
        lerp(0, PAD_CENTER_Z, ez),
      );
      return;
    }
    case "card": {
      // Tilt slightly upward — bring camera higher and pull in a touch so the
      // 3D flying card (at y=3 over center) sits more centrally in frame.
      const t = easeInOutCubic(clamp01(elapsed / 600));
      outPos.set(
        BASE[0],
        lerp(BASE[1], BASE[1] + 0.6, t),
        lerp(BASE[2], BASE[2] - 1.2, t),
      );
      outLook.set(0, 1.0, 0);
      return;
    }
    case "token": {
      // Pan subtly toward the active player's projected landing tile.
      const move = gs.lastMove;
      let landingX = 0, landingZ = 0;
      if (move && move.path.length > 0) {
        const lastIdx = move.path[move.path.length - 1];
        const tt = tileTransform(lastIdx);
        landingX = tt.x;
        landingZ = tt.z;
      }
      const k = 0.18;
      outPos.set(
        BASE[0] + landingX * k,
        BASE[1],
        BASE[2] + landingZ * k,
      );
      outLook.set(0, 0, 0);
      return;
    }
    case "purchase": {
      // Phase 45: gentle dolly toward the freshly bought tile. Camera eases
      // 35% of the way from DEFAULT toward a point above/just outboard of the
      // tile; lookAt walks from the origin to the tile; then both ease back.
      let z01: number;
      if (elapsed < PURCHASE_IN_MS) {
        z01 = elapsed / PURCHASE_IN_MS;
      } else if (elapsed > PURCHASE_SHOT_MS - PURCHASE_OUT_MS) {
        z01 = 1 - clamp01((elapsed - (PURCHASE_SHOT_MS - PURCHASE_OUT_MS)) / PURCHASE_OUT_MS);
      } else {
        z01 = 1;
      }
      const ez = easeInOutCubic(z01);
      const tt = tileTransform(shot.tileIdx ?? 0);
      // Position only travels 35% of the way — a nudge, not a cut.
      const dolly = ez * 0.35;
      outPos.set(
        lerp(BASE[0], tt.x * 1.3, dolly),
        lerp(BASE[1], 4.5, dolly),
        lerp(BASE[2], tt.z * 1.3, dolly),
      );
      // lookAt walks the full distance so the tile lands near frame center.
      // Review fix: y eases from 0 (not DEFAULT_LOOK_AT.y) — at ez=0 the
      // lookAt must coincide with OrbitControls' (0,0,0) target or the
      // controls snap the pitch the frame the shot ends (dice-shot
      // convention, Phase 30).
      outLook.set(
        lerp(0, tt.x, ez),
        lerp(0, 0.3, ez),
        lerp(0, tt.z, ez),
      );
      return;
    }
    case "jail": {
      // Phase 45: dramatic low swing to the jail corner. Ease in over IN,
      // hold ~1.2s framing the cell from a low 3/4 angle, ease back over OUT.
      let z01: number;
      if (elapsed < JAIL_IN_MS) {
        z01 = elapsed / JAIL_IN_MS;
      } else if (elapsed > JAIL_IN_MS + JAIL_HOLD_MS) {
        z01 = 1 - clamp01((elapsed - JAIL_IN_MS - JAIL_HOLD_MS) / JAIL_OUT_MS);
      } else {
        z01 = 1;
      }
      const ez = easeInOutCubic(z01);
      const tt = tileTransform(JAIL_TILE_IDX);
      // Camera sits on the outward radial through the corner, swung toward
      // the default-camera side so the move reads as a swing, not a cut.
      // Horizontal 4.5 + (y 6 vs tile ~0.6) ≈ 7 units from the tile.
      const ang = Math.atan2(tt.z, tt.x) - 0.45 * ez;
      const cx = tt.x + Math.cos(ang) * 4.5;
      const cz = tt.z + Math.sin(ang) * 4.5;
      outPos.set(
        lerp(BASE[0], cx, ez),
        lerp(BASE[1], 6, ez),
        lerp(BASE[2], cz, ez),
      );
      // Review fix: y from 0 — same OrbitControls-handoff convention as the
      // purchase shot above.
      outLook.set(
        lerp(0, tt.x, ez),
        lerp(0, 0.6, ez),
        lerp(0, tt.z, ez),
      );
      return;
    }
    case "idle": {
      // Very slow lateral pan, period ~20s, amplitude ~0.5 units.
      const phase = (elapsed / 20_000) * Math.PI * 2;
      const dx = Math.sin(phase) * 0.5;
      const dz = Math.cos(phase) * 0.3;
      outPos.set(
        BASE[0] + dx,
        BASE[1],
        BASE[2] + dz,
      );
      outLook.set(0, 0, 0);
      return;
    }
    default: {
      outPos.set(BASE[0], BASE[1], BASE[2]);
      outLook.set(...DEFAULT_LOOK_AT);
    }
  }
}

function applyShake(cam: PerspectiveCamera, now: number) {
  const env = shakeEnvelope(now);
  if (env > 0) {
    const dx = Math.sin(now * 0.085) * env * SHAKE_AMPLITUDE;
    const dy = Math.sin(now * 0.121 + 1.7) * env * SHAKE_AMPLITUDE * 0.6;
    cam.position.x += dx;
    cam.position.y += dy;
  }
}
