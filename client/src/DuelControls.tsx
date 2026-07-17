// Phase 55b: Rent Gulag — CLIENT input layer (Agent C).
//
// ───────────────────────────────────────────────────────────────────────────
// WHAT THIS COMPONENT IS
// ───────────────────────────────────────────────────────────────────────────
// DuelControls is the ONLY thing that reads raw device input during a duel and
// turns it into the abstract `DuelInput` partials the prediction hook
// (`duel.sendInput`) consumes. It branches on input modality:
//
//   DESKTOP (mouse + keyboard) — request Pointer Lock on the canvas; while
//     locked, mousemove → look deltas (sensitivity-scaled), WASD → a local move
//     vector, Space → jump (edge), mouse-down → fire (held), 1/2/3 + wheel →
//     weapon switch. Pointer lock is released the instant the duel ends.
//
//   MOBILE (pointer:coarse) — an on-screen TWIN-STICK over the scene: a floating
//     left stick → move vector, a floating right stick → look deltas, a big FIRE
//     button (held), a JUMP button, and a weapon-cycle button. touch-action:none
//     everywhere so a drag never scrolls/zooms the page.
//
// COALESCING (the netcode-friendliness contract): we DO NOT call sendInput on
// every pointer/mouse event. Look deltas and the held button state accumulate in
// a mutable `intent` ref, and a single requestAnimationFrame loop flushes ONE
// `sendInput(...)` per frame. The hook then throttles those to the 30 Hz tick
// and buffers them for prediction replay — so a 144 Hz mouse never outruns the
// sim and we never spam the hook. Look deltas SUM across the frame (so fast
// flicks aren't lost); move/jump/fire/weapon are level/edge state read at flush.
//
// SCOPE: combatants only. Spectators (role === "spectator") get NO controls —
// the component renders null and binds nothing.
//
// NO three / r3f import — this is a pure DOM-event + React overlay, so it rides
// the lazy duel chunk without dragging rendering into a non-render chunk. The
// CSS is imported here (not in main.tsx) so it code-splits onto this same chunk.
// ───────────────────────────────────────────────────────────────────────────

import { useEffect, useRef, useState } from "react";
import type { DuelChildProps } from "./DuelLayer";
import type { WeaponKind } from "./duel-sim";
import { WEAPON_ORDER } from "./duel-sim";
import { setDuelAds } from "./duelAds";
import "./duelControls.css";

// ─────────────────────────────────────────────────────────────────────────────
// TUNABLES
// ─────────────────────────────────────────────────────────────────────────────

/** Radians of yaw/pitch per CSS pixel of mouse motion (desktop). Mid-range; the
 *  player can dial sensitivity later — this is a sane default for a 1080p FOV. */
const MOUSE_SENSITIVITY = 0.0022;
/** Radians of look per pixel dragged on the mobile right stick. Touch drags are
 *  coarser than a mouse, so a touch more responsive. */
const TOUCH_LOOK_SENSITIVITY = 0.006;
/** Per-frame clamp on accumulated look delta (radians) — guards against a giant
 *  spurious mousemove (e.g. a pointer-lock re-grab) snapping the view. */
const MAX_LOOK_PER_FRAME = 0.6;
/** Travel (px) from the stick centre that maps to full deflection (|axis|=1). */
const STICK_RADIUS = 56;

// ─────────────────────────────────────────────────────────────────────────────
// PROPS (the shared child contract — Agent A's DuelChildProps)
// ─────────────────────────────────────────────────────────────────────────────
export type DuelControlsProps = DuelChildProps;

// Per-frame accumulated input intent. Look deltas SUM; the rest are level/edge.
interface InputIntent {
  moveX: number;
  moveZ: number;
  lookDX: number;
  lookDY: number;
  jump: boolean; // edge: set true on a jump press, cleared after one flush
  fire: boolean; // level: held state
  ads: boolean; // level: aim-down-sights held
  sprint: boolean; // level: sprint held
  reload: boolean; // edge: set on an R press, cleared after one flush
  switchWeapon: WeaponKind | null; // edge: a pending switch request, cleared on flush
  /** True while any input changed since the last flush — lets us skip dead frames. */
  dirty: boolean;
}

function freshIntent(): InputIntent {
  return {
    moveX: 0,
    moveZ: 0,
    lookDX: 0,
    lookDY: 0,
    jump: false,
    fire: false,
    ads: false,
    sprint: false,
    reload: false,
    switchWeapon: null,
    dirty: false,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Cycle to the next weapon in fixed WEAPON_ORDER (wraps). */
function nextWeapon(current: WeaponKind): WeaponKind {
  const i = WEAPON_ORDER.indexOf(current);
  return WEAPON_ORDER[(i + 1) % WEAPON_ORDER.length];
}

// ─────────────────────────────────────────────────────────────────────────────
// COMPONENT
// ─────────────────────────────────────────────────────────────────────────────
export function DuelControls(props: DuelControlsProps): JSX.Element | null {
  const { duel, isMobile } = props;
  const isCombatant = duel.role === "lander" || duel.role === "owner";
  // Only drive inputs while the round is actually live (countdown/ending freeze).
  const canAct = isCombatant && duel.phase === "live";

  // The accumulator the rAF loop flushes. A ref so event handlers mutate it
  // without re-rendering and without stale closures.
  const intent = useRef<InputIntent>(freshIntent());
  // Mirror of canAct for handlers/loop (avoids re-subscribing per phase flip).
  const canActRef = useRef(canAct);
  canActRef.current = canAct;
  // Mirror sendInput so the rAF loop always calls the latest (it's stable, but
  // belt-and-suspenders against an identity change).
  const sendRef = useRef(duel.sendInput);
  sendRef.current = duel.sendInput;
  // Current weapon (for the cycle button + wheel) — read from the self fighter.
  const selfWeapon = isCombatant ? duel.fighters[duel.role as "lander" | "owner"].weapon : "rifle";
  const weaponRef = useRef<WeaponKind>(selfWeapon);
  weaponRef.current = selfWeapon;

  // ── PER-FRAME FLUSH LOOP ────────────────────────────────────────────────────
  // One sendInput per animation frame: coalesces high-rate device events down to
  // the render cadence. The hook throttles further to 30 Hz + buffers for replay.
  useEffect(() => {
    if (!isCombatant) return; // spectators never flush
    let raf = 0;
    let cancelled = false;

    const flush = () => {
      if (cancelled) return;
      const it = intent.current;
      if (canActRef.current && it.dirty) {
        // Clamp the summed look delta so a single huge event can't whip the view.
        const lookDX = clamp(it.lookDX, -MAX_LOOK_PER_FRAME, MAX_LOOK_PER_FRAME);
        const lookDY = clamp(it.lookDY, -MAX_LOOK_PER_FRAME, MAX_LOOK_PER_FRAME);
        sendRef.current({
          moveX: clamp(it.moveX, -1, 1),
          moveZ: clamp(it.moveZ, -1, 1),
          lookDX,
          lookDY,
          jump: it.jump,
          fire: it.fire,
          ads: it.ads,
          sprint: it.sprint,
          reload: it.reload,
          switchWeapon: it.switchWeapon,
        });
        // Consume the per-frame edges/deltas; KEEP level state (move/fire/ads/
        // sprint) so a held key/stick keeps driving the next frame. Stays dirty
        // while any is held so the hook receives a continuous stream until release.
        it.lookDX = 0;
        it.lookDY = 0;
        it.jump = false;
        it.reload = false;
        it.switchWeapon = null;
        const stillHeld =
          it.moveX !== 0 || it.moveZ !== 0 || it.fire || it.ads || it.sprint;
        it.dirty = stillHeld;
      }
      raf = requestAnimationFrame(flush);
    };
    raf = requestAnimationFrame(flush);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [isCombatant]);

  // When acting stops (countdown/ending/duel over), zero the accumulator so no
  // stale held input leaks past the boundary.
  useEffect(() => {
    if (!canAct) {
      intent.current = freshIntent();
      setDuelAds(false);
    }
  }, [canAct]);

  if (!isCombatant) return null; // spectators: no controls at all

  return isMobile ? (
    <TouchControls intent={intent} canActRef={canActRef} weaponRef={weaponRef} />
  ) : (
    <DesktopControls intent={intent} canActRef={canActRef} weaponRef={weaponRef} />
  );
}

// Shared handle the two modality components mutate.
interface ModalityProps {
  intent: React.MutableRefObject<InputIntent>;
  canActRef: React.MutableRefObject<boolean>;
  weaponRef: React.MutableRefObject<WeaponKind>;
}

// ─────────────────────────────────────────────────────────────────────────────
// DESKTOP — Pointer Lock + keyboard/mouse.
// ─────────────────────────────────────────────────────────────────────────────
function DesktopControls({ intent, canActRef, weaponRef }: ModalityProps): JSX.Element {
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    const it = intent.current;

    // The pointer-lock target is the WebGL canvas (Agent B's <DuelScene>). It's
    // the one full-screen <canvas> in the document during a duel.
    const canvas = (): HTMLCanvasElement | null =>
      document.querySelector("canvas");

    const requestLock = () => {
      const c = canvas();
      c?.requestPointerLock?.();
    };

    const onLockChange = () => {
      setLocked(document.pointerLockElement != null);
    };

    // Mouse look (only meaningful while locked → movementX/Y are deltas).
    const onMouseMove = (e: MouseEvent) => {
      if (document.pointerLockElement == null || !canActRef.current) return;
      it.lookDX += e.movementX * MOUSE_SENSITIVITY;
      // Screen-down (positive movementY) should look DOWN → negative pitch.
      it.lookDY -= e.movementY * MOUSE_SENSITIVITY;
      it.dirty = true;
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 2) {
        // Right button = aim-down-sights (hold).
        if (document.pointerLockElement != null && canActRef.current) {
          it.ads = true;
          it.dirty = true;
          setDuelAds(true);
        }
        return;
      }
      if (e.button !== 0) return; // left button = fire
      if (document.pointerLockElement == null) {
        // First click grabs the lock; don't also fire on that click.
        requestLock();
        return;
      }
      if (!canActRef.current) return;
      it.fire = true;
      it.dirty = true;
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 2) {
        it.ads = false;
        it.dirty = true;
        setDuelAds(false);
        return;
      }
      if (e.button !== 0) return;
      it.fire = false;
      it.dirty = true;
    };
    // Suppress the right-click context menu so RMB can drive ADS.
    const onContextMenu = (e: MouseEvent) => e.preventDefault();

    const onWheel = (e: WheelEvent) => {
      if (document.pointerLockElement == null || !canActRef.current) return;
      e.preventDefault();
      it.switchWeapon = nextWeapon(weaponRef.current);
      it.dirty = true;
    };

    // WASD → local move vector. forward = +Z, right = +X (matches localToWorld
    // in duel-sim). We track keydown/keyup so diagonal + release work.
    const keys = { w: false, a: false, s: false, d: false };
    const recompute = () => {
      it.moveZ = (keys.w ? 1 : 0) - (keys.s ? 1 : 0);
      it.moveX = (keys.d ? 1 : 0) - (keys.a ? 1 : 0);
      it.dirty = true;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!canActRef.current) return;
      switch (e.code) {
        case "KeyW": keys.w = true; recompute(); break;
        case "KeyA": keys.a = true; recompute(); break;
        case "KeyS": keys.s = true; recompute(); break;
        case "KeyD": keys.d = true; recompute(); break;
        case "Space":
          e.preventDefault();
          it.jump = true; it.dirty = true; break;
        case "ShiftLeft":
        case "ShiftRight": it.sprint = true; it.dirty = true; break;
        case "KeyR": it.reload = true; it.dirty = true; break;
        case "Digit1": it.switchWeapon = "rifle"; it.dirty = true; break;
        case "Digit2": it.switchWeapon = "launcher"; it.dirty = true; break;
        case "Digit3": it.switchWeapon = "melee"; it.dirty = true; break;
        default: break;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      switch (e.code) {
        case "KeyW": keys.w = false; recompute(); break;
        case "KeyA": keys.a = false; recompute(); break;
        case "KeyS": keys.s = false; recompute(); break;
        case "KeyD": keys.d = false; recompute(); break;
        case "ShiftLeft":
        case "ShiftRight": it.sprint = false; it.dirty = true; break;
        default: break;
      }
    };

    document.addEventListener("pointerlockchange", onLockChange);
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("mouseup", onMouseUp);
    window.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);

    return () => {
      document.removeEventListener("pointerlockchange", onLockChange);
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      setDuelAds(false); // never leave ADS stuck on when the controls unmount
      // Release the lock when the duel tears this component down.
      if (document.pointerLockElement != null) document.exitPointerLock?.();
    };
    // intent/refs are stable; bind once for the component's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Click-to-lock hint (only while not locked). Clicking it grabs the canvas.
  if (locked) return <div className="duel-touch" aria-hidden />;
  return (
    <div className="duel-touch">
      <button
        type="button"
        className="duel-lock-hint"
        onClick={() => document.querySelector("canvas")?.requestPointerLock?.()}
      >
        Click to lock · <strong>WASD</strong> move · <strong>Space</strong> jump ·{" "}
        <strong>RMB</strong> aim · <strong>R</strong> reload
      </button>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// MOBILE — on-screen twin-stick + fire/jump/weapon buttons.
// ─────────────────────────────────────────────────────────────────────────────
function TouchControls({ intent, canActRef, weaponRef }: ModalityProps): JSX.Element {
  // Floating-stick visual state (nub offset + base position), one per stick.
  const [leftStick, setLeftStick] = useState<StickViz | null>(null);
  const [rightStick, setRightStick] = useState<StickViz | null>(null);
  const [fireDown, setFireDown] = useState(false);
  const [jumpDown, setJumpDown] = useState(false);

  // Per-pointer drag bookkeeping (a phone can have a thumb on each stick + a
  // finger on fire simultaneously, so we key everything by pointerId).
  const moveOrigin = useRef<{ id: number; x: number; y: number } | null>(null);
  const lookPointer = useRef<{ id: number; x: number; y: number } | null>(null);

  // ── LEFT STICK (move) ───────────────────────────────────────────────────────
  const onMoveStart = (e: React.PointerEvent) => {
    if (moveOrigin.current) return; // already tracking a thumb here
    (e.target as Element).setPointerCapture?.(e.pointerId);
    moveOrigin.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    setLeftStick({ baseX: e.clientX, baseY: e.clientY, nx: 0, ny: 0 });
  };
  const onMoveMove = (e: React.PointerEvent) => {
    const o = moveOrigin.current;
    if (!o || o.id !== e.pointerId) return;
    let dx = e.clientX - o.x;
    let dy = e.clientY - o.y;
    // Clamp visual nub to the ring; the axis value is the normalized deflection.
    const len = Math.hypot(dx, dy) || 1;
    const cl = Math.min(len, STICK_RADIUS);
    const nx = (dx / len) * cl;
    const ny = (dy / len) * cl;
    setLeftStick({ baseX: o.x, baseY: o.y, nx, ny });
    if (canActRef.current) {
      const it = intent.current;
      it.moveX = clamp(nx / STICK_RADIUS, -1, 1);
      // Screen-up (negative dy) is forward (+moveZ).
      it.moveZ = clamp(-ny / STICK_RADIUS, -1, 1);
      it.dirty = true;
    }
  };
  const onMoveEnd = (e: React.PointerEvent) => {
    const o = moveOrigin.current;
    if (!o || o.id !== e.pointerId) return;
    moveOrigin.current = null;
    setLeftStick(null);
    const it = intent.current;
    it.moveX = 0;
    it.moveZ = 0;
    it.dirty = true;
  };

  // ── RIGHT STICK (look) ──────────────────────────────────────────────────────
  const onLookStart = (e: React.PointerEvent) => {
    if (lookPointer.current) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    lookPointer.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    setRightStick({ baseX: e.clientX, baseY: e.clientY, nx: 0, ny: 0 });
  };
  const onLookMove = (e: React.PointerEvent) => {
    const p = lookPointer.current;
    if (!p || p.id !== e.pointerId) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    // Look is RELATIVE: each move event contributes a delta, then we re-anchor.
    lookPointer.current = { id: p.id, x: e.clientX, y: e.clientY };
    if (canActRef.current) {
      const it = intent.current;
      it.lookDX += dx * TOUCH_LOOK_SENSITIVITY;
      it.lookDY -= dy * TOUCH_LOOK_SENSITIVITY; // drag-down → look down
      it.dirty = true;
    }
    // Visual nub nudges toward the latest drag direction (cosmetic only — the
    // stick re-centres on the next event since look is relative, not absolute).
    const vlen = Math.hypot(dx, dy) || 1;
    const cl = Math.min(vlen, STICK_RADIUS);
    setRightStick((s) =>
      s ? { ...s, nx: (dx / vlen) * cl, ny: (dy / vlen) * cl } : s,
    );
  };
  const onLookEnd = (e: React.PointerEvent) => {
    const p = lookPointer.current;
    if (!p || p.id !== e.pointerId) return;
    lookPointer.current = null;
    setRightStick(null);
  };

  // ── BUTTONS ──────────────────────────────────────────────────────────────────
  const onFireDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    setFireDown(true);
    const it = intent.current;
    it.fire = true;
    it.dirty = true;
  };
  const onFireUp = () => {
    setFireDown(false);
    const it = intent.current;
    it.fire = false;
    it.dirty = true;
  };
  const onJumpDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    setJumpDown(true);
    const it = intent.current;
    it.jump = true;
    it.dirty = true;
  };
  const onJumpUp = () => setJumpDown(false);
  const onWeaponTap = () => {
    const it = intent.current;
    it.switchWeapon = nextWeapon(weaponRef.current);
    it.dirty = true;
  };

  return (
    <div className="duel-touch">
      {/* Left half captures the move thumb (floating stick under wherever it lands) */}
      <div
        className="duel-stick-zone is-left"
        onPointerDown={onMoveStart}
        onPointerMove={onMoveMove}
        onPointerUp={onMoveEnd}
        onPointerCancel={onMoveEnd}
      >
        {leftStick && <StickGlyph viz={leftStick} />}
      </div>

      {/* Right half captures the look thumb */}
      <div
        className="duel-stick-zone is-right"
        onPointerDown={onLookStart}
        onPointerMove={onLookMove}
        onPointerUp={onLookEnd}
        onPointerCancel={onLookEnd}
      >
        {rightStick && <StickGlyph viz={rightStick} />}
      </div>

      {/* Action buttons */}
      <button
        type="button"
        className={`duel-weapon-btn`}
        onPointerDown={onWeaponTap}
        aria-label="Switch weapon"
      >
        Wpn
      </button>
      <button
        type="button"
        className={`duel-jump-btn ${jumpDown ? "is-down" : ""}`}
        onPointerDown={onJumpDown}
        onPointerUp={onJumpUp}
        onPointerCancel={onJumpUp}
        aria-label="Jump"
      >
        Jump
      </button>
      <button
        type="button"
        className={`duel-fire-btn ${fireDown ? "is-down" : ""}`}
        onPointerDown={onFireDown}
        onPointerUp={onFireUp}
        onPointerCancel={onFireUp}
        aria-label="Fire"
      >
        Fire
      </button>
    </div>
  );
}

// Visual model for a floating stick: where its base sits and the nub's offset.
interface StickViz {
  baseX: number;
  baseY: number;
  nx: number;
  ny: number;
}

/** A floating stick base + nub, positioned at fixed (viewport) coords. */
function StickGlyph({ viz }: { viz: StickViz }): JSX.Element {
  return (
    <div className="duel-stick" style={{ left: viz.baseX, top: viz.baseY }} aria-hidden>
      <div
        className="duel-stick-nub"
        style={{ transform: `translate(${viz.nx}px, ${viz.ny}px)` }}
      />
    </div>
  );
}
