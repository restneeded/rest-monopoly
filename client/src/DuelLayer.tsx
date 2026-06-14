// Phase 55b: Rent Gulag — CLIENT duel mount point. The bundle-discipline gate.
//
// ───────────────────────────────────────────────────────────────────────────
// WHAT THIS COMPONENT IS
// ───────────────────────────────────────────────────────────────────────────
// `DuelLayer` is the single thing App.tsx/Scene mounts when a duel is live. It:
//   1. runs `useDuel` (the prediction hook) once at the top,
//   2. returns null while no duel is active (so it's a free no-op otherwise),
//   3. lazy-loads <DuelScene/> — the ONLY piece that pulls three / r3f — behind
//      React.lazy + Suspense, and
//   4. renders the 2D overlays <DuelControls/> (touch sticks / pointer-lock) and
//      <DuelHUD/> (HP bars, countdown, crosshair) as normal imports.
//
// ───────────────────────────────────────────────────────────────────────────
// BUNDLE RULE (Phase 46.1 — must not regress)
// ───────────────────────────────────────────────────────────────────────────
// three/r3f must NEVER enter the landing entry chunk. Two layers enforce it:
//   * The PARENT lazy-loads DuelLayer (React.lazy from the in-game path), so this
//     whole module + useDuel + the 2D overlays sit on a lazy chunk already.
//   * DuelScene is a SECOND lazy boundary INSIDE here. It's the only importer of
//     three, so even though DuelControls/DuelHUD are static imports, the heavy
//     3D code only downloads when a duel actually starts — never on landing, and
//     not even when the game canvas mounts. Verify with:
//       grep -oE 'from"\./[^"]*"' client/dist/assets/index-*.js
//     (entry must remain preload-helper + vendor-net + vendor-react only).
//
// useDuel + duelSocket import duel-sim (pure math) and socket.io only — no three
// — so the prediction core never drags rendering into a non-render chunk.
//
// GFX_TIER: DuelLayer forwards the live tier so DuelScene (Agent B) can drop
// postFX / simpler materials on low, and DuelControls (Agent C) can pick touch
// vs pointer-lock from IS_MOBILE. The tier is read once here and passed down so
// the children don't each re-probe.
// ───────────────────────────────────────────────────────────────────────────

import { lazy, Suspense } from "react";
import { useDuel, type DuelClientState } from "./useDuel";
import { useDuelSfx } from "./duelSfx";
import { GFX_TIER, IS_MOBILE, type GfxTier } from "./perf";
// 2D overlays: normal (eager-within-this-lazy-chunk) imports — they're light and
// must paint immediately alongside the scene. Authored by Agent C.
import { DuelControls } from "./DuelControls";
import { DuelHUD } from "./DuelHUD";
// Phase 59: a render error boundary around the 3D scene only (pure React, no
// three) so a scene throw degrades the 3D layer instead of white-screening the
// whole app — the HUD/controls below stay live. See the freeze fix.
import { DuelErrorBoundary } from "./DuelErrorBoundary";

// The heavy 3D scene — the SOLE three/r3f importer — behind its own lazy split
// so three downloads only when a duel actually mounts. Authored by Agent B.
const DuelScene = lazy(() => import("./DuelScene").then((m) => ({ default: m.DuelScene })));

// Backdrop painted if the 3D scene errors out (matches the arena clear color so a
// degraded duel still reads as "you're in the gulag", just without geometry).
const ARENA_FALLBACK_BG = "#0b0e12";

// ─────────────────────────────────────────────────────────────────────────────
// SHARED CHILD PROP CONTRACT (Agents B/C implement components with this shape)
// ─────────────────────────────────────────────────────────────────────────────
/** Props every duel child receives. `duel` is the live client state from the
 *  prediction hook; `tier`/`isMobile` let children pick fidelity + input mode.
 *  Children read `duel.sendInput` to drive the local combatant. */
export interface DuelChildProps {
  duel: DuelClientState;
  tier: GfxTier;
  isMobile: boolean;
}

export interface DuelLayerProps {
  /** Optional override for the graphics tier (tests/QA). Defaults to GFX_TIER. */
  tier?: GfxTier;
}

// ─────────────────────────────────────────────────────────────────────────────
// COMPONENT
// ─────────────────────────────────────────────────────────────────────────────
export function DuelLayer({ tier = GFX_TIER }: DuelLayerProps): JSX.Element | null {
  const duel = useDuel();
  // Phase 57: duel SFX layer — called unconditionally (Rules of Hooks); it's a
  // free no-op while duel.active is false, and plays shots/hits/kills/countdown
  // off the same feed + firing flags the HUD/scene read.
  useDuelSfx(duel);

  // No duel → render nothing. (useDuel still ran its hooks unconditionally above,
  // so the early null return never violates the Rules of Hooks.)
  if (!duel.active) return null;

  const childProps: DuelChildProps = { duel, tier, isMobile: IS_MOBILE };

  return (
    <>
      {/* 3D arena — lazy so three is fetched only now. Suspense fallback is null:
          the 2D HUD/controls still paint instantly while the scene streams in.
          Phase 59: wrapped in DuelErrorBoundary so a three.js throw degrades to a
          black overlay (fallback below) instead of crashing the whole app — the
          HUD/controls outside this boundary keep working either way. */}
      <DuelErrorBoundary
        label="DuelScene"
        // Key off the duel's participants + role so a boundary that somehow
        // survives into a NEW duel (without a full unmount) clears its caught
        // error. (Between duels DuelLayer returns null and unmounts this anyway.)
        resetKey={`${duel.role}|${duel.names.lander}|${duel.names.owner}`}
        fallback={
          <div
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 1,
              background: ARENA_FALLBACK_BG,
              pointerEvents: "none",
            }}
            aria-hidden
          />
        }
      >
        <Suspense fallback={null}>
          <DuelScene {...childProps} />
        </Suspense>
      </DuelErrorBoundary>
      {/* 2D overlays paint immediately (no Suspense needed — static imports). */}
      <DuelHUD {...childProps} />
      <DuelControls {...childProps} />
    </>
  );
}
