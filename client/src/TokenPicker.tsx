// Phase 32: lobby + landing token picker.
//
// One shared 3D preview renders whichever token is currently hovered or
// selected; per-piece cards use the inline-SVG TokenIcon glyphs from
// Icons.tsx so the grid stays cheap and keyboard-friendly.
//
// Phase 32-fix-4: rewritten with a *vanilla* THREE renderer.
//
//  Earlier iterations leaned on @react-three/fiber's <Canvas> + Suspense
//  pipeline. In this app's bundle that pipeline never started its render
//  loop on landing — the canvas drawing buffer stayed at the WebGL default
//  300×150, every readPixels returned [0,0,0,0], and dropping the model
//  out of Suspense / forcing a window resize did nothing. Rather than
//  keep chasing the R3F mount-time bug, the picker now manages its own
//  `THREE.WebGLRenderer` from a `useEffect` and animates with a plain
//  `requestAnimationFrame` loop. Same visual result, half the moving
//  parts, fully diagnosable.
//
//  GLBs are cached at module scope so switching pieces is instant after
//  the first load. The cache is shared across all Picker instances.

import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { Group, Mesh } from "three";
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

const PREVIEW_TARGET_SIZE = 1.4;

// ---- GLB cache (module-scope, shared across all picker instances) -----------
const gltfLoader = new GLTFLoader();
const gltfCache = new Map<PieceId, Group>(); // raw scene; clone on use
const gltfPromises = new Map<PieceId, Promise<Group>>();

function loadGLB(id: PieceId): Promise<Group> {
  const cached = gltfCache.get(id);
  if (cached) return Promise.resolve(cached);
  const inflight = gltfPromises.get(id);
  if (inflight) return inflight;
  const url = `/models/${pieceModelName(id)}.glb`;
  const p = new Promise<Group>((resolve, reject) => {
    gltfLoader.load(
      url,
      (gltf) => {
        gltfCache.set(id, gltf.scene);
        gltfPromises.delete(id);
        resolve(gltf.scene);
      },
      undefined,
      (err) => {
        gltfPromises.delete(id);
        reject(err);
      },
    );
  });
  gltfPromises.set(id, p);
  return p;
}

// Pre-warm all 8 GLBs on first picker mount. Phase 46.1: this used to run at
// module scope, which fanned out eight GLB fetches the moment the (now lazy)
// chunk was parsed — before the picker was on screen.
let prewarmed = false;
function prewarmAllGLBs() {
  if (prewarmed) return;
  prewarmed = true;
  for (const id of PIECE_ORDER) {
    loadGLB(id).catch(() => { /* ignore — useEffect will retry */ });
  }
}

/** Build a tinted clone of a GLB scene. Mirrors the in-game Tokens.tsx
 *  material pass exactly so the preview matches what the player will see
 *  on the board. */
function buildTintedClone(srcScene: Group, tint: string): Group {
  const c = srcScene.clone(true);
  const box = new THREE.Box3().setFromObject(c);
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 0.001);
  const scale = PREVIEW_TARGET_SIZE / maxDim;
  c.scale.setScalar(scale);
  const box2 = new THREE.Box3().setFromObject(c);
  const centre = box2.getCenter(new THREE.Vector3());
  c.position.set(-centre.x, -centre.y, -centre.z);

  const tintColor = new THREE.Color(tint);
  c.traverse((node) => {
    const mesh = node as Mesh;
    if (!mesh.isMesh) return;
    const src = mesh.material as THREE.Material | THREE.Material[];
    const cloneOne = (m: THREE.Material): THREE.Material => {
      const cl = m.clone() as THREE.MeshStandardMaterial;
      if ((cl as { color?: THREE.Color }).color) {
        cl.color.lerp(tintColor, 0.55);
      }
      if ((cl as { emissive?: THREE.Color }).emissive) {
        cl.emissive.copy(tintColor).multiplyScalar(0.10);
      }
      if ("metalness" in cl) {
        cl.metalness = Math.min(0.35, cl.metalness ?? 0);
      }
      if ("roughness" in cl) {
        cl.roughness = Math.max(0.42, cl.roughness ?? 0.6);
      }
      return cl;
    };
    mesh.material = Array.isArray(src) ? src.map(cloneOne) : cloneOne(src);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
  });
  return c;
}

interface PreviewStageProps {
  piece: PieceId;
  tint: string;
}

/** Self-contained vanilla-THREE preview. Owns its own WebGLRenderer, scene,
 *  camera, lights, animation frame, and lifecycle. Re-uses the same canvas
 *  across piece changes — only the model node is swapped — so we don't
 *  burn a WebGL context on every hover. */
function PreviewStage({ piece, tint }: PreviewStageProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  // Long-lived refs so swap-on-piece-change is cheap.
  const stateRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    pedestal: THREE.Mesh;
    rim: THREE.PointLight;
    spinner: THREE.Group;        // wraps the model so we can rotate
    raf: number | null;
    ro: ResizeObserver | null;
    last: number;
    disposed: boolean;
  } | null>(null);

  // Mount + teardown. Runs once per stage instance.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: "default",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.position = "absolute";
    renderer.domElement.style.inset = "0";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.display = "block";
    wrap.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
    camera.position.set(0, 0.4, 3.0);
    camera.lookAt(0, 0, 0);

    scene.add(new THREE.AmbientLight(0xffffff, 0.85));
    const key = new THREE.DirectionalLight(0xffffff, 1.4);
    key.position.set(3, 5, 4);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.5);
    fill.position.set(-3, 2, -2);
    scene.add(fill);
    const rim = new THREE.PointLight(0xffffff, 1.2, 6);
    rim.position.set(0, 1.4, 1.6);
    scene.add(rim);

    const pedestalGeom = new THREE.RingGeometry(0.55, 1.05, 64);
    const pedestalMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.35,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const pedestal = new THREE.Mesh(pedestalGeom, pedestalMat);
    pedestal.rotation.x = -Math.PI / 2;
    pedestal.position.y = -PREVIEW_TARGET_SIZE * 0.55;
    pedestal.renderOrder = -1;
    scene.add(pedestal);

    const spinner = new THREE.Group();
    scene.add(spinner);

    const resize = () => {
      const r = wrap.getBoundingClientRect();
      const w = Math.max(1, Math.floor(r.width));
      const h = Math.max(1, Math.floor(r.height));
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);

    const state = {
      renderer, scene, camera, pedestal, rim, spinner,
      raf: null as number | null,
      ro,
      last: performance.now(),
      disposed: false,
    };
    stateRef.current = state;

    const tick = (now: number) => {
      if (state.disposed) return;
      const dt = Math.min(0.05, (now - state.last) / 1000);
      state.last = now;
      state.spinner.rotation.y += dt * 0.6;
      state.renderer.render(state.scene, state.camera);
      state.raf = requestAnimationFrame(tick);
    };
    state.raf = requestAnimationFrame(tick);

    return () => {
      state.disposed = true;
      if (state.raf != null) cancelAnimationFrame(state.raf);
      ro.disconnect();
      renderer.dispose();
      pedestalGeom.dispose();
      pedestalMat.dispose();
      // Empty scene; meshes' geometries/materials are owned by their model
      // refs and will be GC'd when the cache is dropped.
      scene.clear();
      try { wrap.removeChild(renderer.domElement); } catch { /* ignore */ }
      stateRef.current = null;
    };
  }, []);

  // Swap the model + retint pedestal + retint rim light whenever piece or
  // tint changes. No teardown of renderer.
  useEffect(() => {
    const state = stateRef.current;
    if (!state) return;
    const tintColor = new THREE.Color(tint);
    (state.pedestal.material as THREE.MeshBasicMaterial).color.copy(tintColor);
    state.rim.color.copy(tintColor);

    let cancelled = false;
    let mountedNode: Group | null = null;
    loadGLB(piece)
      .then((srcScene) => {
        if (cancelled || !state || state.disposed) return;
        const node = buildTintedClone(srcScene, tint);
        // Clear previous model children of spinner, keep the spinner itself.
        while (state.spinner.children.length) {
          state.spinner.remove(state.spinner.children[0]);
        }
        state.spinner.add(node);
        mountedNode = node;
      })
      .catch((err) => {
        // eslint-disable-next-line no-console
        console.warn("[token-picker] GLB load failed", piece, err);
      });

    return () => {
      cancelled = true;
      if (mountedNode && state && !state.disposed) {
        try { state.spinner.remove(mountedNode); } catch { /* ignore */ }
      }
    };
  }, [piece, tint]);

  return <div ref={wrapRef} className="token-picker-canvas-host" />;
}

export function TokenPicker({
  myPiece,
  takenByOthers,
  busy,
  onPick,
}: TokenPickerProps) {
  const [hover, setHover] = useState<PieceId | null>(null);
  useEffect(() => { prewarmAllGLBs(); }, []);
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
        <PreviewStage piece={previewPiece} tint={previewColor} />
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
