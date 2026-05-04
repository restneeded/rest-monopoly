// Phase 23: ambient soundscape toggle. Sits next to SfxToggle.
// Same visual pattern as SfxToggle — gold icon, mute/unmute crossed-out
// state, persists in localStorage via Ambient bus.

import { useEffect, useState } from "react";
import { Ambient } from "./Ambient";

export function AmbientToggle() {
  const [muted, setMuted] = useState(Ambient.muted);
  useEffect(() => {
    Ambient.preload();
    return Ambient.subscribe(setMuted);
  }, []);

  return (
    <button
      className={`ambient-toggle ${muted ? "muted" : ""}`}
      onClick={() => Ambient.toggle()}
      title={muted ? "Unmute ambient soundscape" : "Mute ambient soundscape"}
      aria-label={muted ? "Unmute ambient soundscape" : "Mute ambient soundscape"}
    >
      {/* Cityscape silhouette icon — same gold visual rhythm as the other corner pills. */}
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
        <path d="M3 21V11l3-2 3 2v10" />
        <path d="M9 21V7l4-3 4 3v14" />
        <path d="M17 21V13l4-2v10" />
        <line x1="2" y1="21" x2="22" y2="21" />
        {muted && <line x1="3" y1="3" x2="21" y2="21" stroke="#c44" />}
      </svg>
    </button>
  );
}
