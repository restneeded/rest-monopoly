// Client-local AIM-DOWN-SIGHTS signal (module scalar, read in useFrame — same
// pattern as duelShake/duelRecoil). DuelControls sets it from the player's aim
// input (right-mouse / mobile ADS button); CameraRig reads it to ZOOM the FOV,
// the viewmodel reads it to pull the gun to a centred sighted pose, and the HUD
// reads it to swap the hip crosshair for a sighted reticle. This is purely the
// CLIENT-COSMETIC half of ADS — the deterministic sim gets ADS separately via
// the `ads` field on duel:input (which tightens the hitscan spread).

let _ads = false;

export function setDuelAds(on: boolean): void {
  _ads = on;
}
export function isDuelAds(): boolean {
  return _ads;
}
