// Phase 24: bridges DayNightCycle.Time onto CSS custom properties.
//
// `Time.subscribe` fires throttled (~10Hz) with the new normalized `t`. We
// translate t into three glass tints — a subtle wash on the body of every
// glass-v2 surface, a brighter rim that shifts with the sun/moon position,
// and a deep-shadow color used by drop-shadows.
//
// Renders nothing; just touches document.documentElement.style.

import { useEffect } from "react";
import { Time, nightFactor, skyColor } from "./DayNightCycle";
import * as THREE from "three";

const _sky = new THREE.Color();

function hsl(c: THREE.Color, hShift = 0, sShift = 0, lShift = 0): string {
  const h = { h: 0, s: 0, l: 0 };
  c.getHSL(h);
  const nh = (h.h + hShift + 1) % 1;
  const ns = Math.max(0, Math.min(1, h.s + sShift));
  const nl = Math.max(0, Math.min(1, h.l + lShift));
  const out = new THREE.Color().setHSL(nh, ns, nl);
  return `#${out.getHexString()}`;
}

function rgba(c: THREE.Color, a: number): string {
  const r = Math.round(c.r * 255);
  const g = Math.round(c.g * 255);
  const b = Math.round(c.b * 255);
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
}

function applyTint(t: number) {
  if (typeof document === "undefined") return;
  skyColor(t, _sky);
  const nf = nightFactor(t);

  // Body wash — pull the sky color down to a low-saturation, low-alpha gloss.
  const bodyTint = new THREE.Color(_sky.r, _sky.g, _sky.b);
  // mute saturation a touch
  const h = { h: 0, s: 0, l: 0 };
  bodyTint.getHSL(h);
  bodyTint.setHSL(h.h, h.s * 0.55, Math.max(0.18, h.l * 0.6));
  const bodyAlpha = 0.10 + nf * 0.06;

  // Edge — warmer at sunrise/sunset, cooler at midnight, gold-leaning by day.
  const edgeColor = new THREE.Color(_sky.r, _sky.g, _sky.b);
  edgeColor.getHSL(h);
  // sunset/sunrise = warm boost
  const sunsetness =
    Math.max(0, 1 - Math.min(Math.abs(t - 0.05) * 6, Math.abs(t - 0.5) * 6, Math.abs(t - 0.95) * 6));
  edgeColor.setHSL(
    (h.h + (1 - nf) * 0.05) % 1,
    Math.min(1, h.s * 0.9 + sunsetness * 0.3 + 0.05),
    Math.min(0.78, h.l * 1.1 + 0.18),
  );
  const edgeAlpha = 0.16 + nf * 0.08 + sunsetness * 0.08;

  // Shadow — deep navy at midnight, slightly purple at dusk, cooler navy at noon.
  const shadowColor = new THREE.Color(_sky.r * 0.18, _sky.g * 0.18, _sky.b * 0.22);
  const shadowAlpha = 0.55 + nf * 0.1;

  const root = document.documentElement.style;
  root.setProperty("--hud-tint",        rgba(bodyTint, bodyAlpha));
  root.setProperty("--hud-tint-edge",   rgba(edgeColor, edgeAlpha));
  root.setProperty("--hud-tint-shadow", rgba(shadowColor, shadowAlpha));

  // Optional bonus: expose nightFactor so future css can use it.
  root.setProperty("--night-factor", nf.toFixed(3));
  // Avoid lint about unused
  void hsl;
}

export function HudTintBridge() {
  useEffect(() => {
    applyTint(Time.t);
    return Time.subscribe((t: number) => applyTint(t));
  }, []);
  return null;
}
