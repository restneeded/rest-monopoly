// Phase 32: lobby token picker.
//
// Replaces the colour swatch row from Phase 15 with an explicit roster of
// the eight Monopoly pieces. A single shared 3D preview shows whichever
// token is currently hovered (or, when nothing is hovered, the player's
// own selection). Picking commits server-side via lobby:pick-piece.
//
// We intentionally use one Canvas instead of eight: a Canvas spins up its
// own WebGL context, so 8 simultaneous low-res canvases with full lighting +
// GLTF clones would burn way more VRAM than warranted for what is
// effectively a hover state. The per-token cards use the inline-SVG
// TokenIcon glyphs from Icons.tsx, which keeps the grid cheap and
// keyboard-friendly.

import { Suspense, useMemo, useRef, useState } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { useGLTF } from "@react-three/drei";
import * as THREE from "three";
import type { Group } from "three";
import type { PieceId } from "./tokens";
import {
  PIECE_ORDER,
  PIECE_COLOR,
  pieceModelName,
  pieceName,
} from "./tokens";
import { TokenIcon } from "./Icons";

interface TokenPickerProps {
  myPiece?: PieceId | null;
  takenByOthers: ReadonlyArray<PieceId>;
  busy?: boolean;
  onPick: (piece: PieceId) => void;
}

const PREVIEW_TARGET_SIZE = 1.2;

interface PreviewModelProps {
  piece: PieceId;
}

function PreviewModel({ piece }: PreviewModelProps) {
  const url = `/models/${pieceModelName(piece)}.glb`;
  const { scene } = useGLTF(url);
  const groupRef = useRef<Group>(null!);
  const tint = PIECE_COLOR[piece];

  // Rebuild the cloned + tinted scene whenever the chosen piece changes.
  // We mirror the in-game tint pass from Tokens.tsx so the preview matches
  // what the player will see on the board: a soft 55% lerp toward the piece
  // colour with a faint emissive lift.
  //
  // Phase 32 bugfix: anchor the model's BOTTOM at y=0 (same convention as
  // Tokens.tsx in-game) and target the camera at the model's mid-height in
  // the JSX below. The previous offset (-PREVIEW_TARGET_SIZE * 0.18) parked
  // the model's center near the world origin, which made the disc/podium
  // share screen-space with the model's feet under the chosen camera angle
  // and effectively hid the token in the preview.
  const cloned = useMemo(() => {
    const c = scene.clone(true);
    const box = new THREE.Box3().setFromObject(c);
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    const scale = PREVIEW_TARGET_SIZE / maxDim;
    c.scale.setScalar(scale);
    const box2 = new THREE.Box3().setFromObject(c);
    c.position.y = -box2.min.y;

    const tintColor = new THREE.Color(tint);
    c.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      mesh.material = mats.map((m) => {
        const cl = (m as THREE.Material).clone() as THREE.MeshStandardMaterial;
        if ((cl as { color?: THREE.Color }).color) {
          cl.color.lerp(tintColor, 0.55);
        }
        if ((cl as { emissive?: THREE.Color }).emissive) {
          cl.emissive.copy(tintColor).multiplyScalar(0.10);
        }
        if ("metalness" in cl) cl.metalness = Math.min(0.35, cl.metalness ?? 0);
        if ("roughness" in cl) cl.roughness = Math.max(0.42, cl.roughness ?? 0.6);
        // Phase 32 bugfix: a few of the GLBs ship with transparent or
        // alpha-tested materials whose flags survive material.clone() and
        // hide the model in the preview's minimal lighting. Force-opaque
        // here — the in-game Tokens.tsx scene gets away with the GLB flags
        // because it has IBL/shadows that the tiny picker canvas doesn't.
        cl.transparent = false;
        cl.opacity = 1;
        cl.alphaTest = 0;
        cl.depthWrite = true;
        cl.depthTest = true;
        cl.needsUpdate = true;
        return cl;
      });
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 1;
    });
    return c;
  }, [scene, tint]);

  useFrame((_, dt) => {
    if (groupRef.current) groupRef.current.rotation.y += dt * 0.6;
  });

  return (
    <group ref={groupRef}>
      <primitive object={cloned} />
      {/* Soft glowing pedestal disc beneath the token. Single transparent
       *  ring (no solid inner disc) with depthWrite:false + renderOrder:-1
       *  so it can never occlude the model, even when the GLB scene has
       *  geometry that dips slightly below y=0. */}
      <mesh position={[0, -0.02, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={-1}>
        <ringGeometry args={[0.55, 1.05, 64]} />
        <meshBasicMaterial
          color={tint}
          transparent
          opacity={0.32}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
    </group>
  );
}

// Pre-warm GLBs so first-hover doesn't pop.
for (const id of PIECE_ORDER) {
  useGLTF.preload(`/models/${pieceModelName(id)}.glb`);
}

export function TokenPicker({
  myPiece,
  takenByOthers,
  busy,
  onPick,
}: TokenPickerProps) {
  const [hover, setHover] = useState<PieceId | null>(null);
  const previewPiece: PieceId =
    hover ?? myPiece ?? PIECE_ORDER[0];
  const previewColor = PIECE_COLOR[previewPiece];
  const takenSet = useMemo(() => new Set(takenByOthers), [takenByOthers]);

  return (
    <div className="token-picker">
      <div
        className="token-picker-stage"
        style={{ ["--piece-color" as string]: previewColor }}
      >
        <div className="token-picker-stage-glow" aria-hidden />
        <Canvas
          dpr={[1, 1.5]}
          camera={{ position: [0, 0.85, 2.5], fov: 32 }}
          gl={{ antialias: true, alpha: true }}
          onCreated={({ camera }) => {
            // Phase 32 bugfix: aim the camera at the model's mid-height
            // (model bottom now sits at y=0). Without an explicit lookAt,
            // R3F leaves the camera staring at world origin which framed
            // the disc/podium and clipped the token out of view.
            camera.lookAt(0, PREVIEW_TARGET_SIZE * 0.5, 0);
            camera.updateProjectionMatrix();
          }}
          style={{ background: "transparent" }}
        >
          <ambientLight intensity={0.85} />
          <directionalLight position={[3, 5, 4]} intensity={1.4} castShadow={false} />
          <directionalLight position={[-3, 2, -2]} intensity={0.5} />
          <pointLight position={[0, 1.4, 1.6]} color={previewColor} intensity={1.2} distance={6} />
          <Suspense fallback={null}>
            <PreviewModel key={previewPiece} piece={previewPiece} />
          </Suspense>
        </Canvas>
        <div className="token-picker-stage-label">
          <span className="token-picker-stage-eyebrow">Your token</span>
          <span className="token-picker-stage-name cinzel">
            {pieceName(previewPiece)}
          </span>
        </div>
      </div>
      <div className="token-picker-grid" role="listbox" aria-label="Choose your token">
        {PIECE_ORDER.map((p) => {
          const taken = takenSet.has(p);
          const mine = myPiece === p;
          const isHover = hover === p;
          const color = PIECE_COLOR[p];
          const cls = [
            "token-card",
            mine ? "token-card--mine" : "",
            taken && !mine ? "token-card--taken" : "",
            isHover ? "token-card--hover" : "",
          ].filter(Boolean).join(" ");
          return (
            <button
              key={p}
              type="button"
              role="option"
              aria-selected={mine}
              aria-disabled={taken && !mine}
              className={cls}
              style={{ ["--piece-color" as string]: color }}
              disabled={busy || (taken && !mine)}
              onMouseEnter={() => setHover(p)}
              onMouseLeave={() => setHover((h) => (h === p ? null : h))}
              onFocus={() => setHover(p)}
              onBlur={() => setHover((h) => (h === p ? null : h))}
              onClick={() => { if (!mine && !taken) onPick(p); }}
              title={taken && !mine ? `${pieceName(p)} — taken` : pieceName(p)}
            >
              <span className="token-card-glow" aria-hidden />
              <span className="token-card-icon">
                <TokenIcon piece={p} size={36} />
              </span>
              <span className="token-card-name">{pieceName(p)}</span>
              {mine && <span className="token-card-tag token-card-tag--mine">Yours</span>}
              {taken && !mine && (
                <span className="token-card-tag token-card-tag--taken">Taken</span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
