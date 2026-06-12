// Phase 50: graphics-quality control.
//
// A pill (sits in the HudControlsCluster, and reused in the mobile menu
// sheet) that opens a small popover with the four tiers. The pipeline gates
// (postFX, dpr, shadows) are resolved at module load — see perf.ts GFX_TIER —
// so a change persists immediately but only takes visual effect on reload.
// We make that honest: a "Reload to apply" affordance appears after a change.
//
// If WebGL is running on a software rasterizer (no hardware accel), we say so
// plainly and explain the fix is the browser's own setting — a web page
// cannot turn acceleration on.

import { useEffect, useState } from "react";
import { Gfx, type GfxPref, IS_SOFTWARE_RENDER } from "./perf";

const OPTIONS: { value: GfxPref; label: string; hint: string }[] = [
  { value: "auto", label: "Auto", hint: "Match this device" },
  { value: "low", label: "Low", hint: "No effects · best performance" },
  { value: "medium", label: "Medium", hint: "Bloom · balanced" },
  { value: "high", label: "High", hint: "Ambient occlusion · best looks" },
];

export function QualitySettings({ variant = "pill" }: { variant?: "pill" | "inline" }) {
  const [open, setOpen] = useState(false);
  const [pref, setPref] = useState<GfxPref>(Gfx.pref);
  // The tier the pipeline is actually running (frozen at load) — a change
  // away from it means a reload is needed to see the difference.
  const [appliedPref] = useState<GfxPref>(Gfx.pref);

  useEffect(() => Gfx.subscribe(setPref), []);

  const dirty = pref !== appliedPref;
  const resolved = pref === "auto" ? Gfx.auto : pref;

  const panel = (
    <div className="gfx-panel" role="dialog" aria-label="Graphics quality">
      <div className="gfx-panel-title">Graphics quality</div>
      {OPTIONS.map((o) => (
        <button
          key={o.value}
          className={`gfx-opt ${pref === o.value ? "gfx-opt-on" : ""}`}
          onClick={() => Gfx.set(o.value)}
          aria-pressed={pref === o.value}
        >
          <span className="gfx-opt-label">
            {o.label}
            {o.value === "auto" && <em className="gfx-opt-auto"> → {Gfx.auto}</em>}
          </span>
          <span className="gfx-opt-hint">{o.hint}</span>
        </button>
      ))}
      {IS_SOFTWARE_RENDER && (
        <p className="gfx-note gfx-note-warn">
          Your browser is rendering without GPU acceleration (software mode),
          so it's pinned to Low. Turn on hardware acceleration in your browser
          settings for the full experience — a web page can't enable it.
        </p>
      )}
      {dirty && (
        <button className="gfx-reload" onClick={() => location.reload()}>
          Reload to apply
        </button>
      )}
      {!dirty && !IS_SOFTWARE_RENDER && (
        <p className="gfx-note">Running: {resolved}</p>
      )}
    </div>
  );

  if (variant === "inline") {
    // Mobile menu sheet renders the panel directly, no popover.
    return panel;
  }

  return (
    <div className="gfx-control">
      <button
        className={`gfx-toggle ${open ? "open" : ""}`}
        onClick={() => setOpen((o) => !o)}
        title="Graphics quality"
        aria-label="Graphics quality"
        aria-expanded={open}
      >
        {/* Gauge / speedometer glyph */}
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
          <path d="M5 18a9 9 0 1 1 14 0" />
          <line x1="12" y1="14" x2="16" y2="9" />
          <circle cx="12" cy="14" r="1.4" fill="currentColor" stroke="none" />
        </svg>
        {dirty && <span className="gfx-toggle-dot" aria-hidden />}
      </button>
      {open && (
        <>
          <div className="gfx-backdrop" onClick={() => setOpen(false)} aria-hidden />
          {panel}
        </>
      )}
    </div>
  );
}
