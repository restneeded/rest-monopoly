import { useEffect, useState } from "react";
import { Sfx } from "./Sfx";

export function SfxToggle() {
  const [muted, setMuted] = useState(Sfx.muted);
  useEffect(() => {
    Sfx.preload();
    return Sfx.subscribe(setMuted);
  }, []);
  return (
    <button
      className={`sfx-toggle ${muted ? "muted" : ""}`}
      onClick={() => Sfx.toggle()}
      title={muted ? "Unmute sounds" : "Mute sounds"}
      aria-label={muted ? "Unmute sounds" : "Mute sounds"}
    >
      {muted ? (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
          <path d="M11 5L6 9H2v6h4l5 4V5z"/>
          <line x1="22" y1="9" x2="16" y2="15"/>
          <line x1="16" y1="9" x2="22" y2="15"/>
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
          <path d="M11 5L6 9H2v6h4l5 4V5z"/>
          <path d="M15.5 8.5a4 4 0 0 1 0 7"/>
          <path d="M19 5a8 8 0 0 1 0 14"/>
        </svg>
      )}
    </button>
  );
}
