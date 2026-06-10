// Phase 29: draggable HUD panels with persisted layout.
//
// Design notes
// ------------
// We avoid React state entirely on the drag hot path: the hook owns refs,
// listens for pointer events, and writes the offset into two CSS custom
// properties on the panel element — `--hud-dx` and `--hud-dy`. The CSS rules
// for each panel compose those variables into their existing transform
// (e.g., `translate(calc(-50% + var(--hud-dx, 0px)), var(--hud-dy, 0px))`
// for centered panels, or just `translate(var(--hud-dx, 0px), …)` for
// corner-anchored ones). This is the same singleton/CSS-variable pattern
// Phase 24 introduced for the day/night HUD tint — it sidesteps full React
// re-renders during drag, which would otherwise wreck the 60fps board.
//
// Persistence keys live under `monopoly:hud:layout:<id>` (Phase 24 namespace
// convention). A custom window event `monopoly:hud:reset-layout` lets the
// "Reset layout" pill clear every panel back to its CSS-defined default.
//
// Drag is gated behind `window.innerWidth >= MIN_DRAG_WIDTH` (640px) so the
// existing mobile/narrow-viewport stack layout isn't compromised. On those
// viewports the saved offsets still apply, but the user can't initiate new
// drags — defaults stay correct when the device rotates back.

import { useEffect, useRef } from "react";

const NS = "monopoly:hud:layout:";
const SNAP_PX = 16;        // edge-snap distance
const KEEP_PX = 64;        // min visible portion of a panel after dragging
const MIN_DRAG_WIDTH = 640;

export const RESET_EVENT = "monopoly:hud:reset-layout";

interface Saved { dx: number; dy: number; }

function loadSaved(id: string): Saved | null {
  try {
    const raw = localStorage.getItem(NS + id);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (typeof v?.dx === "number" && typeof v?.dy === "number") {
      return { dx: v.dx, dy: v.dy };
    }
  } catch { /* ignore */ }
  return null;
}

function saveSaved(id: string, v: Saved): void {
  try {
    if (v.dx === 0 && v.dy === 0) localStorage.removeItem(NS + id);
    else localStorage.setItem(NS + id, JSON.stringify(v));
  } catch { /* ignore */ }
}

function clearSaved(id: string): void {
  try { localStorage.removeItem(NS + id); } catch { /* ignore */ }
}

/** Wipe ALL persisted panel offsets and broadcast the reset event so every
 *  mounted panel zeros its CSS variables back to defaults. */
export function resetHudLayout(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(NS)) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch { /* ignore */ }
  try {
    window.dispatchEvent(new CustomEvent(RESET_EVENT));
  } catch { /* ignore */ }
}

export interface DraggablePanelRefs<P extends HTMLElement = HTMLDivElement, H extends HTMLElement = HTMLElement> {
  panelRef: React.MutableRefObject<P | null>;
  handleRef: React.MutableRefObject<H | null>;
}

/** Wire a panel + drag handle. Persists position to localStorage. */
export function useDraggablePanel<P extends HTMLElement = HTMLDivElement, H extends HTMLElement = HTMLElement>(
  id: string,
): DraggablePanelRefs<P, H> {
  const panelRef = useRef<P | null>(null);
  const handleRef = useRef<H | null>(null);
  const offsetRef = useRef<Saved>({ dx: 0, dy: 0 });

  // Restore saved offset on mount, then listen for the reset event.
  useEffect(() => {
    const apply = (): void => {
      const el = panelRef.current;
      if (!el) return;
      const { dx, dy } = offsetRef.current;
      el.style.setProperty("--hud-dx", `${dx}px`);
      el.style.setProperty("--hud-dy", `${dy}px`);
      el.dataset.hudMoved = (dx !== 0 || dy !== 0) ? "1" : "0";
    };

    // Phase 46: clamp a restored offset to the CURRENT viewport. Offsets
    // saved on a desktop monitor can park a panel fully off-screen on a
    // landscape phone (the KEEP_PX clamp only ran during the original drag).
    // Measured against the panel's natural anchor: rect minus current offset.
    const clampToViewport = (): void => {
      const el = panelRef.current;
      if (!el) return;
      const { dx, dy } = offsetRef.current;
      if (dx === 0 && dy === 0) return;
      const r = el.getBoundingClientRect();
      const naturalLeft = r.left - dx;
      const naturalTop = r.top - dy;
      let cdx = dx;
      let cdy = dy;
      const minDx = -(naturalLeft + r.width - KEEP_PX);
      const maxDx = window.innerWidth - naturalLeft - KEEP_PX;
      const minDy = -(naturalTop + r.height - KEEP_PX);
      const maxDy = window.innerHeight - naturalTop - KEEP_PX;
      if (cdx < minDx) cdx = minDx;
      else if (cdx > maxDx) cdx = maxDx;
      if (cdy < minDy) cdy = minDy;
      else if (cdy > maxDy) cdy = maxDy;
      if (cdx !== dx || cdy !== dy) {
        offsetRef.current = { dx: cdx, dy: cdy };
        apply();
      }
    };

    const saved = loadSaved(id);
    offsetRef.current = saved ?? { dx: 0, dy: 0 };
    apply();
    clampToViewport();
    const onReset = (): void => {
      offsetRef.current = { dx: 0, dy: 0 };
      apply();
    };
    const onResize = (): void => clampToViewport();
    window.addEventListener(RESET_EVENT, onReset);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener(RESET_EVENT, onReset);
      window.removeEventListener("resize", onResize);
    };
  }, [id]);

  // Pointer wiring on the handle.
  useEffect(() => {
    const handle = handleRef.current;
    const panel = panelRef.current;
    if (!handle || !panel) return;

    let active = false;
    let pointerId = -1;
    let startX = 0, startY = 0;
    let baseDx = 0, baseDy = 0;
    let panelW = 0, panelH = 0;
    let naturalLeft = 0, naturalTop = 0;

    const onDown = (e: PointerEvent): void => {
      // Phase 46: also gate on height — landscape phones (844x390) pass the
      // width check but have no room for free-form panel layouts.
      if (window.innerWidth < MIN_DRAG_WIDTH || window.innerHeight < 480) return;
      // Only main mouse button (or any touch / pen primary).
      if (e.pointerType === "mouse" && e.button !== 0) return;
      // Stop if user clicked on a nested interactive element. The grip should
      // be a leaf, but defensively guard.
      const target = e.target as HTMLElement | null;
      if (target && target !== handle && target.closest("input, select, textarea, button[data-no-drag]")) {
        return;
      }
      active = true;
      pointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      baseDx = offsetRef.current.dx;
      baseDy = offsetRef.current.dy;
      const r = panel.getBoundingClientRect();
      panelW = r.width;
      panelH = r.height;
      naturalLeft = r.left - baseDx;
      naturalTop = r.top - baseDy;
      try { handle.setPointerCapture(pointerId); } catch { /* ignore */ }
      panel.classList.add("hud-dragging");
      document.body.classList.add("hud-drag-active");
      e.preventDefault();
    };

    const onMove = (e: PointerEvent): void => {
      if (!active || e.pointerId !== pointerId) return;
      const ddx = e.clientX - startX;
      const ddy = e.clientY - startY;
      let dx = baseDx + ddx;
      let dy = baseDy + ddy;
      const minDx = -(naturalLeft + panelW - KEEP_PX);
      const maxDx = window.innerWidth - naturalLeft - KEEP_PX;
      const minDy = -(naturalTop + panelH - KEEP_PX);
      const maxDy = window.innerHeight - naturalTop - KEEP_PX;
      if (dx < minDx) dx = minDx;
      else if (dx > maxDx) dx = maxDx;
      if (dy < minDy) dy = minDy;
      else if (dy > maxDy) dy = maxDy;
      offsetRef.current = { dx, dy };
      panel.style.setProperty("--hud-dx", `${dx}px`);
      panel.style.setProperty("--hud-dy", `${dy}px`);
    };

    const onUp = (e: PointerEvent): void => {
      if (!active || e.pointerId !== pointerId) return;
      active = false;
      try { handle.releasePointerCapture(pointerId); } catch { /* ignore */ }
      panel.classList.remove("hud-dragging");
      document.body.classList.remove("hud-drag-active");
      // Snap to viewport edges within SNAP_PX.
      const r = panel.getBoundingClientRect();
      let { dx, dy } = offsetRef.current;
      if (r.left >= 0 && r.left < SNAP_PX) {
        dx -= r.left;
      } else if (window.innerWidth - r.right < SNAP_PX && window.innerWidth - r.right >= 0) {
        dx += (window.innerWidth - r.right);
      }
      if (r.top >= 0 && r.top < SNAP_PX) {
        dy -= r.top;
      } else if (window.innerHeight - r.bottom < SNAP_PX && window.innerHeight - r.bottom >= 0) {
        dy += (window.innerHeight - r.bottom);
      }
      offsetRef.current = { dx, dy };
      panel.style.setProperty("--hud-dx", `${dx}px`);
      panel.style.setProperty("--hud-dy", `${dy}px`);
      panel.dataset.hudMoved = (dx !== 0 || dy !== 0) ? "1" : "0";
      saveSaved(id, offsetRef.current);
    };

    handle.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      handle.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [id]);

  return { panelRef, handleRef };
}

/** Standalone: clears one panel's saved layout and zeros its CSS vars. */
export function resetHudPanel(id: string, el: HTMLElement | null): void {
  clearSaved(id);
  if (!el) return;
  el.style.setProperty("--hud-dx", "0px");
  el.style.setProperty("--hud-dy", "0px");
  el.dataset.hudMoved = "0";
}
