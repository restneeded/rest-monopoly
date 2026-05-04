// Player tokens — GLB models loaded via useGLTF, scaled to ~tile width, with
// a flat colored disc underneath as a foolproof color key. Hop-by-hop
// animation along the board perimeter from `lastMove.path`.
//
// Animation completion (the signal that drives turn advancement) is timer-
// driven, NOT useFrame-driven. This keeps the game state machine progressing
// even when the tab is in the background and requestAnimationFrame is
// throttled. The visual hops still come from useFrame; they just stop
// playing smoothly when the tab is hidden — which doesn't matter because
// nobody's looking at it.
//
// Phase 4: also delays the visual hop start by DICE_PHASE_MS so the dice
// physics finish before the token starts moving. The end-turn timer in
// App.tsx applies the same offset so the turn engine stays in lockstep.

import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { Group } from "three";
import { TILE_THICKNESS, tileTransform } from "./board";
import { DICE_PHASE_MS } from "./DiceArena";
import type { GamePlayer, LastMove } from "./types";

const HOP_MS = 150;
const HOP_HEIGHT = 0.3;
// Disc bottom sits on the tile top; disc is 0.04 tall so disc center = TILE_THICKNESS + 0.02.
const TOKEN_BASE_Y = TILE_THICKNESS + 0.02;
const DISC_RADIUS = 0.22;
const DISC_HEIGHT = 0.04;
const TOKEN_TARGET_SIZE = 0.4;

// Color → token model name. Order matches TOKEN_COLORS in types.ts.
const COLOR_TO_TOKEN: Record<string, string> = {
  "#e74c3c": "top_hat",     // red
  "#3498db": "race_car",    // blue
  "#2ecc71": "dog",         // green
  "#f1c40f": "thimble",     // yellow
  "#e67e22": "iron",        // orange
  "#9b59b6": "wheelbarrow", // purple
  "#1abc9c": "boot",        // cyan
  "#fd79a8": "battleship",  // pink
};

// Preload all 8 GLBs at module load so first-frame doesn't hitch.
for (const name of Object.values(COLOR_TO_TOKEN)) {
  useGLTF.preload(`/models/${name}.glb`);
}

interface TokensProps {
  players: GamePlayer[];
  lastMove: LastMove | null;
  /** Called once per move seq when the active-player animation finishes. */
  onMoveComplete: (seq: number) => void;
}

function clusterOffset(idx: number, count: number): { x: number; z: number } {
  if (count <= 1) return { x: 0, z: 0 };
  const r = 0.22;
  const angle = (idx / count) * Math.PI * 2;
  return { x: Math.cos(angle) * r, z: Math.sin(angle) * r };
}

function tokenAnchor(tileIdx: number, slot: number, slotCount: number) {
  const t = tileTransform(tileIdx);
  const off = clusterOffset(slot, slotCount);
  return { x: t.x + off.x, z: t.z + off.z };
}

interface TokenModelProps {
  tokenName: string;
  tintColor: string;
  opacity: number;
}

function TokenModel({ tokenName, tintColor, opacity }: TokenModelProps) {
  const url = `/models/${tokenName}.glb`;
  const { scene } = useGLTF(url);

  // Clone-and-tint each render-keyed combination so different players sharing
  // the same model file don't fight over the cached scene's materials.
  const cloned = useMemo(() => {
    const c = scene.clone(true);
    // Compute bbox to derive a uniform scale that fits TOKEN_TARGET_SIZE.
    const box = new THREE.Box3().setFromObject(c);
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    const scale = TOKEN_TARGET_SIZE / maxDim;
    c.scale.setScalar(scale);
    // Re-measure after scale and shift so the model's bottom sits at y=0.
    const box2 = new THREE.Box3().setFromObject(c);
    c.position.y = -box2.min.y;

    const tint = new THREE.Color(tintColor);
    c.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh) return;
      // clone material so this token's tint doesn't leak to other tokens
      const src = mesh.material as THREE.Material | THREE.Material[];
      const cloneOne = (m: THREE.Material) => {
        const cl = m.clone() as THREE.MeshStandardMaterial;
        if ((cl as { color?: THREE.Color }).color) {
          cl.color.lerp(tint, 0.55);
        }
        if ((cl as { emissive?: THREE.Color }).emissive) {
          cl.emissive.copy(tint).multiplyScalar(0.06);
        }
        if (opacity < 1) {
          cl.transparent = true;
          cl.opacity = opacity;
        }
        // Tone metalness/roughness so the tint reads
        if ("metalness" in cl) cl.metalness = Math.min(0.3, (cl.metalness ?? 0));
        if ("roughness" in cl) cl.roughness = Math.max(0.45, (cl.roughness ?? 0.6));
        return cl;
      };
      mesh.material = Array.isArray(src) ? src.map(cloneOne) : cloneOne(src);
      mesh.castShadow = true;
      mesh.receiveShadow = false;
    });
    return c;
  }, [scene, tintColor, opacity]);

  return <primitive object={cloned} />;
}

interface TokenProps {
  player: GamePlayer;
  slot: number;
  slotCount: number;
  animPath: number[] | null;
  teleportLast: boolean;
}

function PlayerToken({ player, slot, slotCount, animPath, teleportLast }: TokenProps) {
  const ref = useRef<Group>(null!);
  const lastVisibleIdxRef = useRef<number>(player.position);

  const animRef = useRef<{
    steps: { tileIdx: number; isTeleport: boolean }[];
    stepStart: number;
    stepIdx: number;
    fromIdx: number;
    done: boolean;
  } | null>(null);

  // Re-arm animation when a fresh path arrives.
  // Capture the visual-from index BEFORE the static-placement branch can
  // clobber it with the new (final) player.position. Delay stepStart by
  // DICE_PHASE_MS so the dice physics get to run first.
  useEffect(() => {
    if (!animPath || animPath.length === 0) {
      animRef.current = null;
      return;
    }
    animRef.current = {
      fromIdx: lastVisibleIdxRef.current,
      steps: animPath.map((tileIdx, i) => ({
        tileIdx,
        isTeleport: teleportLast && i === animPath.length - 1,
      })),
      stepStart: performance.now() + DICE_PHASE_MS,
      stepIdx: 0,
      done: false,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animPath]);

  useFrame(() => {
    if (!ref.current) return;
    const a = animRef.current;
    if (!a || a.done) {
      const { x, z } = tokenAnchor(player.position, slot, slotCount);
      ref.current.position.set(x, TOKEN_BASE_Y, z);
      lastVisibleIdxRef.current = player.position;
      return;
    }

    const now = performance.now();

    // During the dice-phase delay, pin the token to its from-position so it
    // doesn't visually pop forward before the dice resolve.
    if (a.stepIdx === 0 && now < a.stepStart) {
      const { x, z } = tokenAnchor(a.fromIdx, slot, slotCount);
      ref.current.position.set(x, TOKEN_BASE_Y, z);
      return;
    }

    const step = a.steps[a.stepIdx];
    const t = Math.min(1, (now - a.stepStart) / HOP_MS);

    const fromIdx = a.stepIdx === 0 ? a.fromIdx : a.steps[a.stepIdx - 1].tileIdx;
    const from = tokenAnchor(fromIdx, slot, slotCount);
    const to = tokenAnchor(step.tileIdx, slot, slotCount);

    if (step.isTeleport) {
      const lifted = Math.sin(t * Math.PI) * (HOP_HEIGHT * 1.5);
      if (t < 0.5) {
        ref.current.position.set(from.x, TOKEN_BASE_Y + lifted, from.z);
      } else {
        ref.current.position.set(to.x, TOKEN_BASE_Y + lifted, to.z);
      }
    } else {
      const x = from.x + (to.x - from.x) * t;
      const z = from.z + (to.z - from.z) * t;
      const y = TOKEN_BASE_Y + Math.sin(t * Math.PI) * HOP_HEIGHT;
      ref.current.position.set(x, y, z);
    }

    if (t >= 1) {
      lastVisibleIdxRef.current = step.tileIdx;
      a.stepIdx += 1;
      a.stepStart = now;
      if (a.stepIdx >= a.steps.length) {
        a.done = true;
        const final = tokenAnchor(step.tileIdx, slot, slotCount);
        ref.current.position.set(final.x, TOKEN_BASE_Y, final.z);
      }
    }
  });

  const opacity = player.disconnected ? 0.4 : 1;
  const tokenName = COLOR_TO_TOKEN[player.color] ?? "top_hat";

  return (
    <group ref={ref}>
      {/* Color base disc — the foolproof "who's who" identifier. */}
      <mesh receiveShadow castShadow={false}>
        <cylinderGeometry args={[DISC_RADIUS, DISC_RADIUS, DISC_HEIGHT, 32]} />
        <meshStandardMaterial
          color={player.color}
          roughness={0.55}
          metalness={0.15}
          emissive={player.color}
          emissiveIntensity={0.22}
          transparent={opacity < 1}
          opacity={opacity}
        />
      </mesh>
      {/* GLB token sits on top of the disc. */}
      <group position={[0, DISC_HEIGHT / 2, 0]}>
        <TokenModel tokenName={tokenName} tintColor={player.color} opacity={opacity} />
      </group>
    </group>
  );
}

export function Tokens({ players, lastMove, onMoveComplete }: TokensProps) {
  const slotInfo = useMemo(() => {
    const groups = new Map<number, string[]>();
    for (const p of players) {
      const arr = groups.get(p.position) ?? [];
      arr.push(p.socketId);
      groups.set(p.position, arr);
    }
    const out = new Map<string, { slot: number; slotCount: number }>();
    for (const [, ids] of groups) {
      ids.forEach((id, i) => {
        out.set(id, { slot: i, slotCount: ids.length });
      });
    }
    return out;
  }, [players]);

  const [announcedSeq, setAnnouncedSeq] = useState<number | null>(null);

  // Stash latest props in refs so the timer-effect below can depend ONLY on
  // `lastMove?.seq` and not the parent's per-render object/function identities.
  // (Without this, every parent re-render cancels & restarts the setTimeout
  //  and onMoveComplete never fires.)
  const onMoveCompleteRef = useRef(onMoveComplete);
  const playersRef = useRef(players);
  useEffect(() => { onMoveCompleteRef.current = onMoveComplete; });
  useEffect(() => { playersRef.current = players; });

  // Timer-driven move-completion. Stays robust to hidden/throttled tabs
  // (where useFrame would silently stop and stall the turn). Includes the
  // dice-phase delay so the callback fires after the visual sequence ends.
  const lastMoveSeq = lastMove?.seq ?? null;
  useEffect(() => {
    if (!lastMove) return;
    if (announcedSeq === lastMove.seq) return;

    const moverPresent = playersRef.current.some(
      (p) => p.socketId === lastMove.playerSocketId && !p.disconnected,
    );
    const delayMs = !moverPresent
      ? 0
      : DICE_PHASE_MS + lastMove.path.length * HOP_MS + 60;

    const seq = lastMove.seq;
    const t = window.setTimeout(() => {
      setAnnouncedSeq(seq);
      onMoveCompleteRef.current(seq);
    }, delayMs);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastMoveSeq]);

  return (
    <group>
      {players.map((p) => {
        const slotData = slotInfo.get(p.socketId) ?? { slot: 0, slotCount: 1 };
        const isMover = lastMove?.playerSocketId === p.socketId;
        const path = isMover && lastMove ? lastMove.path : null;
        return (
          <PlayerToken
            key={p.socketId}
            player={p}
            slot={slotData.slot}
            slotCount={slotData.slotCount}
            animPath={path}
            teleportLast={!!lastMove?.teleportLast && isMover}
          />
        );
      })}
    </group>
  );
}
