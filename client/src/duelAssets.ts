// Phase 57 (duel juice): GLB loader helpers for the Rent Gulag fighters + rifle.
//
// ───────────────────────────────────────────────────────────────────────────
// WHY A SEPARATE MODULE
// ───────────────────────────────────────────────────────────────────────────
// DuelScene is the SOLE three/r3f importer in the duel module (so three rides
// the lazy chunk that only downloads when a duel mounts). This file is imported
// ONLY by DuelScene, so it lives on that same lazy chunk — it pulls three +
// drei's useGLTF + SkeletonUtils, which is fine here but would be a bundle
// regression anywhere else. Keep it imported nowhere but DuelScene.
//
// The CC0 GLBs (Quaternius, downloaded to the VPS at client/public/models/duel/)
// are runtime-loaded from /models/duel/<name>; a slow/failed load degrades to
// the capsule fallback DuelScene wraps these in (Suspense), so the duel always
// shows a fighter.
//
// The fighter GLBs are RIGGED (animated humanoids). A plain Object3D.clone(true)
// shares the skeleton across instances and breaks skinning when two fighters are
// on screen — SkeletonUtils.clone() deep-clones the bones per instance, the
// correct path for skinned meshes. We tint the same way Tokens.tsx does (lerp
// each material's color toward the team tint) so the lander reads hot-orange and
// the owner cold-blue against the cold arena.
// ───────────────────────────────────────────────────────────────────────────

import { useMemo } from "react";
import { useGLTF } from "@react-three/drei";
import * as THREE from "three";
import { clone as cloneSkeleton } from "three/examples/jsm/utils/SkeletonUtils.js";
import type { DuelRole } from "./duel-sim";
import { TEAM_TINT } from "./duelArena";

// ─────────────────────────────────────────────────────────────────────────────
// ASSET PATHS (runtime; resolved from the public dir on the server)
// ─────────────────────────────────────────────────────────────────────────────
export const FIGHTER_GLB: Record<DuelRole, string> = {
  lander: "/models/duel/fighter-a.glb", // animated platformer humanoid
  owner: "/models/duel/fighter-b.glb", // punk humanoid
};
export const RIFLE_GLB = "/models/duel/rifle.glb";

/** Target visible height for a fighter (~the sim's avatar height). The raw GLBs
 *  differ in scale, so we measure each and normalise to this. */
const FIGHTER_TARGET_HEIGHT = 1.8;
/** Approx rifle length we normalise the gun model to (reads as a carbine). */
const RIFLE_TARGET_LENGTH = 0.7;

// Preload at module scope so the GLBs start fetching the instant DuelScene's
// chunk evaluates (well before the first fighter actually renders).
//
// Phase 59: the SECOND arg `false` disables drei's DRACOLoader setup. Our GLBs
// are NOT draco-compressed, but the default path configures a DRACOLoader that
// reaches for a gstatic CDN decoder — an external fetch we don't want anywhere
// near the (now error-boundaried) duel path. Disabling it keeps the duel 100%
// self-hosted: zero third-party fetches, one less thing that can throw.
useGLTF.preload(FIGHTER_GLB.lander, false);
useGLTF.preload(FIGHTER_GLB.owner, false);
useGLTF.preload(RIFLE_GLB, false);

// ─────────────────────────────────────────────────────────────────────────────
// FIGHTER MODEL
// ─────────────────────────────────────────────────────────────────────────────
export interface FighterModel {
  /** A per-instance clone (deep-cloned skeleton) — safe to add to the scene
   *  graph and animate independently per fighter. Already scaled to
   *  FIGHTER_TARGET_HEIGHT and floored so its feet sit at local y=0. */
  object: THREE.Group;
  /** Animation clips from the GLB (may be empty for a static model). */
  animations: THREE.AnimationClip[];
}

/**
 * Load + prepare a team-tinted fighter clone. Suspends (drei useGLTF) until the
 * GLB is ready — the caller wraps this in <Suspense fallback={capsule}> so the
 * fallback shows while it streams (or forever, if the asset 404s on a build
 * that didn't ship the GLBs). Memoised per (role) so we don't re-clone every
 * render; the returned object is mutated only via animation, never per-frame.
 */
export function useFighterModel(role: DuelRole): FighterModel {
  const gltf = useGLTF(FIGHTER_GLB[role], false);
  const tint = TEAM_TINT[role];

  return useMemo(() => {
    // SkeletonUtils.clone → independent skeleton per instance (skinned-safe).
    const object = cloneSkeleton(gltf.scene) as THREE.Group;

    // Normalise scale to a known height and drop the feet to local y=0 so the
    // group can be placed at the fighter's world (x, y, z) base directly.
    const box = new THREE.Box3().setFromObject(object);
    const size = box.getSize(new THREE.Vector3());
    const maxY = Math.max(size.y, 0.001);
    const scale = FIGHTER_TARGET_HEIGHT / maxY;
    object.scale.setScalar(scale);
    const box2 = new THREE.Box3().setFromObject(object);
    object.position.y = -box2.min.y;

    // Team tint — same approach as Tokens.tsx: lerp each material's base color
    // toward the tint and add a faint emissive so the silhouette pops in the
    // cold arena. Clone materials so two fighters never share (and re-tint) one.
    const tintColor = new THREE.Color(tint);
    object.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.receiveShadow = false;
      const src = mesh.material as THREE.Material | THREE.Material[];
      const tintOne = (m: THREE.Material): THREE.Material => {
        const cl = m.clone() as THREE.MeshStandardMaterial;
        if ((cl as { color?: THREE.Color }).color) cl.color.lerp(tintColor, 0.5);
        if ((cl as { emissive?: THREE.Color }).emissive) {
          cl.emissive.copy(tintColor).multiplyScalar(0.14);
        }
        return cl;
      };
      mesh.material = Array.isArray(src) ? src.map(tintOne) : tintOne(src);
    });

    return { object, animations: gltf.animations };
  }, [gltf.scene, gltf.animations, tint]);
}

// ─────────────────────────────────────────────────────────────────────────────
// RIFLE MODEL
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Load + prepare a rifle clone, normalised to RIFLE_TARGET_LENGTH along its
 * longest axis and re-origined to its centre so the caller can position/rotate
 * it freely at a fighter's hands. The rifle is a static prop (no skinning), so a
 * plain clone(true) is fine. Memoised per call site. */
export function useRifleModel(): THREE.Group {
  const gltf = useGLTF(RIFLE_GLB, false);
  return useMemo(() => {
    const object = gltf.scene.clone(true);
    const box = new THREE.Box3().setFromObject(object);
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    object.scale.setScalar(RIFLE_TARGET_LENGTH / maxDim);
    object.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.receiveShadow = false;
    });
    return object;
  }, [gltf.scene]);
}
