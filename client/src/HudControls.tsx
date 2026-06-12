// Phase 29: top-right HUD controls cluster + layout reset.
//
// The Phase 24 toggles (SFX, Ambient, Cinematic, day/night, Compact) used to
// sit as five independent fixed-position pills hardcoded across the top-right
// of the viewport. With the layout becoming user-arrangeable, they're grouped
// here into a single draggable cluster the player can move as a unit. The
// reset-layout pill is included as a sibling — small enough not to dominate
// but discoverable. Clicking it wipes every saved panel offset and broadcasts
// the reset event (see useDraggablePanel).
//
// Each child component keeps its own click behavior — we only override their
// positioning via phase29.css so they sit inline inside the cluster.
//
// Phase 31: AmbientToggle removed alongside the ambient soundscape itself.
// Cluster now holds DayNight / Cinematic / SFX / HudCompact + the reset pill.

import type { RefObject } from "react";
import { useDraggablePanel, resetHudLayout } from "./useDraggablePanel";
import { SfxToggle } from "./SfxToggle";
import { CinematicToggle } from "./CameraDirector";
import { DayNightIndicator } from "./DayNightCycle";
import { HudCompactToggle } from "./HudPrefs";
import { QualitySettings } from "./QualitySettings";
import { IconGrip, IconLayoutReset } from "./Icons";

export function HudControlsCluster() {
  const { panelRef, handleRef } = useDraggablePanel<HTMLDivElement, HTMLSpanElement>("controls");
  return (
    <div
      ref={panelRef as RefObject<HTMLDivElement>}
      className="hud-controls-cluster hud-panel-draggable"
    >
      <span
        ref={handleRef as RefObject<HTMLSpanElement>}
        className="hud-drag-handle hud-drag-handle-cluster"
        title="Drag to move controls"
        aria-label="Drag to move controls"
        role="button"
      >
        <IconGrip size={14} />
      </span>
      <div className="hud-controls-cluster-inner">
        <DayNightIndicator />
        <CinematicToggle />
        <SfxToggle />
        <QualitySettings />
        <HudCompactToggle />
        <LayoutResetButton />
      </div>
    </div>
  );
}

export function LayoutResetButton() {
  return (
    <button
      className="hud-layout-reset"
      data-no-drag
      onClick={resetHudLayout}
      title="Reset HUD layout to defaults"
      aria-label="Reset HUD layout to defaults"
    >
      <IconLayoutReset size={16} />
    </button>
  );
}

interface GameCodeCornerProps {
  code: string;
  onLeave: () => void;
}

/** Phase 29: game-code corner becomes its own draggable panel. Identical
 *  rendering to the inline JSX previously in App.tsx; we just give it a
 *  drag handle (the panel's own surface) and persist it under a distinct id. */
export function GameCodeCorner({ code, onLeave }: GameCodeCornerProps) {
  const { panelRef, handleRef } = useDraggablePanel<HTMLDivElement, HTMLDivElement>("gameCode");
  return (
    <div
      ref={panelRef as RefObject<HTMLDivElement>}
      className="game-code-corner game-code-corner-v2 hud-panel-draggable"
    >
      <div
        ref={handleRef as RefObject<HTMLDivElement>}
        className="hud-drag-handle hud-drag-handle-inline"
        title="Drag to move"
        aria-hidden
      >
        <IconGrip size={12} />
      </div>
      <span className="game-code-label">CODE</span>
      <span className="mono game-code-value">{code}</span>
      <button className="btn btn-ghost btn-leave-mini" data-no-drag onClick={onLeave}>Leave</button>
    </div>
  );
}

/** Phase 41: Free Parking pot indicator. House rule — Income/Luxury Tax
 *  payments accumulate here, the next player to land on Free Parking
 *  collects the lot. Live-updates from Room.freeParkingPot.
 *
 *  Subdued when the pot is empty (zero glow); pops with a gold pulse
 *  whenever the value increases. Draggable as its own panel under the
 *  shared HUD layout namespace. */
export function FreeParkingPotPill({ pot }: { pot: number }) {
  const { panelRef, handleRef } =
    useDraggablePanel<HTMLDivElement, HTMLDivElement>("freeParkingPot");
  const empty = pot <= 0;
  return (
    <div
      ref={panelRef as RefObject<HTMLDivElement>}
      className={`free-parking-pot hud-panel-draggable${empty ? " is-empty" : ""}`}
      title={empty ? "Free Parking pot is empty" : `Free Parking pot: $${pot}`}
      aria-label={`Free Parking pot ${pot} dollars`}
    >
      <div
        ref={handleRef as RefObject<HTMLDivElement>}
        className="hud-drag-handle hud-drag-handle-inline"
        title="Drag to move"
        aria-hidden
      >
        <IconGrip size={12} />
      </div>
      <span className="free-parking-pot-icon" aria-hidden>P</span>
      <span className="free-parking-pot-label">Free Parking</span>
      <span className="mono free-parking-pot-amount" key={pot}>${pot}</span>
    </div>
  );
}
