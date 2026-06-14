// Phase 60 (AAA): Rent Gulag — the duel's post-processing composer.
//
// ───────────────────────────────────────────────────────────────────────────
// WHY THIS IS THE BIGGEST VISUAL JUMP
// ───────────────────────────────────────────────────────────────────────────
// The arena is full of `toneMapped:false` emitters that were already authored —
// the lamp bulbs (#ffe6b0), the amber god-ray cones, muzzle flashes (#fff1b0),
// glowing tracers/sparks. WITHOUT a composer they clamp at ~1.0 and read flat. A
// THRESHOLDED BLOOM converts all that existing work into real HDR glow for free,
// which is the single thing that makes a night FPS arena read as "shipped" rather
// than "programmer scene". This is affordable now: the board canvas is paused on
// desktop and fully unmounted on mobile during a duel, so the duel owns the GPU.
//
// ───────────────────────────────────────────────────────────────────────────
// TONE MAPPING (the one gotcha) — done EXPLICITLY here
// ───────────────────────────────────────────────────────────────────────────
// @react-three/postprocessing renders the scene into its own pipeline; the
// renderer's `toneMapping` is NOT reliably applied through the composer, so we do
// it ONCE, unambiguously: DuelScene sets the Canvas gl toneMapping to
// NoToneMapping whenever this composer is mounted (tier !== 'low'), and the
// composer applies ACES via the ToneMapping effect below. Bloom runs in linear
// HDR BEFORE tone mapping; the vignette + filmic grade run AFTER, on display
// values. On low tier there is no composer and the Canvas keeps ACESFilmic.
//
// PURITY: imports @react-three/postprocessing (which pulls postprocessing+three)
// — lives on the lazy duel chunk via DuelScene; never on the landing entry.
// ───────────────────────────────────────────────────────────────────────────

import {
  EffectComposer,
  Bloom,
  ToneMapping,
  Vignette,
  HueSaturation,
  BrightnessContrast,
} from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";
import type { GfxTier } from "./perf";

export function DuelPostFX({ tier }: { tier: GfxTier }): JSX.Element | null {
  if (tier === "low") return null;
  const high = tier === "high";
  return (
    <EffectComposer multisampling={high ? 4 : 2}>
      {/* HDR bloom on the emitters. Threshold 0.7 (not the usual 0.85): this is a
          near-black yard, so only the toneMapped:false emitters sit above 0.7
          linear — ACES-compressed concrete/steel stays well below, so nothing
          dull blooms. mipmapBlur = wide, cheap, soft halo. */}
      <Bloom
        mipmapBlur
        intensity={high ? 0.9 : 0.7}
        luminanceThreshold={0.7}
        luminanceSmoothing={0.22}
        radius={0.7}
      />
      {/* The single tone-mapping authority (renderer is NoToneMapping while this
          is mounted). ACES = filmic highlight rolloff so the bright bloom + hot
          lamps compress instead of clipping. */}
      <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
      {/* Display-space grade: pull the corners down, a touch more saturation +
          contrast for a cold, gritty, cinematic look. */}
      <Vignette eskil={false} offset={0.2} darkness={0.5} />
      <HueSaturation saturation={0.08} />
      <BrightnessContrast brightness={-0.04} contrast={0.12} />
    </EffectComposer>
  );
}
