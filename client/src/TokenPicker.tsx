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
import { Environment, useGLTF } from "@react-three/drei";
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
  const cloned = useMemo(() => {
    const c = scene.clone(true);
    const box = new THREE.Box3().setFromObject(c);
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    const scale = PREVIEW_TARGET_SIZE / maxDim;
    c.scale.setScalar(scale);
    const box2 = new THREE.Box3().setFromObject(c);
    c.position.y = -box2.min.y - PREVIEW_TARGET_SIZE * 0.18;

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
        return cl;
      });
      mesh.castShadow = false;
      mesh.receiveShadow = false;
    });
    return c;
  }, [scene, tint]);

  useFrame((_, dt) => {
    if (groupRef.current) groupRef.current.rotation.y += dt * 0.6;
  });

  return (
    <group ref={groupRef}>
      <primitive object={cloned} />
      {/* Soft glowing disc under the piece, tinted to the piece's colour. */}
      <mesh position={[0, -PREVIEW_TARGET_SIZE * 0.22, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.55, 0.92, 64]} />
        <meshBasicMaterial color={tint} transparent opacity={0.32} side={THREE.DoubleSide} />
      </mesh>
      <mesh position={[0, -PREVIEW_TARGET_SIZE * 0.22 + 0.001, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[0.5, 48]} />
        <meshStandardMaterial
          color={tint}
          emissive={tint}
          emissiveIntensity={0.45}
          roughness={0.3}
          metalness={0.55}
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
          camera={{ position: [0, 0.95, 2.4], fov: 32 }}
          gl={{ antialias: true, alpha: true }}
          style={{ background: "transparent" }}
        >
          <ambientLight intensity={0.55} />
          <directionalLight position={[3, 5, 4]} intensity={1.05} castShadow={false} />
          <directionalLight position={[-3, 2, -2]} intensity={0.35} />
          <pointLight position={[0, 1.2, 1.6]} color={previewColor} intensity={0.9} distance={5} />
          <Suspense fallback={null}>
            <PreviewModel key={previewPiece} piece={previewPiece} />
            <Environment preset="city" />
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
