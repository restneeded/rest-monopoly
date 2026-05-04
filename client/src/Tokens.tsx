// Player tokens — GLB models loaded via useGLTF, scaled to ~tile width, with
// a flat colored disc underneath as a foolproof color key.
//
// Phase 9 polish (over phase 4 hop):
//   - Cubic ease-in-out per-hop position lerp (instead of linear).
//   - Slightly higher hop arc (HOP_HEIGHT 0.4 vs 0.3) and a forward Z-tilt
//     during the hop (peaks mid-air, settles to upright on landing).
//   - First-hop ease-out (anticipation→fast launch), last-hop ease-in-out
//     (soft settle).
//   - Squash-stretch on landing: brief vertical compression to ~0.95 then
//     snap back to 1.0 over ~120ms, makes the piece feel weighted.
//   - Active player's token has a subtle hover-bob (sine ±0.05u, period 1.5s)
//     and idle non-active tokens drift ±2° around Y.
//
// Animation completion (the signal that drives turn advancement) is timer-
// driven, NOT useFrame-driven. This keeps the game state machine progressing
// even when the tab is in the background and requestAnimationFrame is
// throttled.

import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { Group } from "three";
import { TILE_THICKNESS, tileTransform } from "./board";
import { DICE_PHASE_MS } from "./DiceArena";
import { easeInOutCubic, easeOutCubic, tokenHopEase, clamp01 } from "./anim";
import type { GamePlayer, LastMove } from "./types";

const HOP_MS = 150;
const HOP_HEIGHT = 0.4;
const HOP_TILT_RAD = 0.32; // ~18° forward tilt at peak
const SQUASH_MS = 120;
const HOVER_AMP = 0.05;
const HOVER_PERIOD_MS = 1500;
const IDLE_DRIFT_DEG = 2; // ±2° around Y for non-active tokens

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
  /** Phase 9: the index of the player whose turn it is. Used for hover-bob. */
  currentTurnIdx: number;
  /** Phase 9: dim/spotlight modifier for the win-celebration sequence. */
  spotlightWinnerId?: string | null;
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
    const box = new THREE.Box3().setFromObject(c);
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    const scale = TOKEN_TARGET_SIZE / maxDim;
    c.scale.setScalar(scale);
    const box2 = new THREE.Box3().setFromObject(c);
    c.position.y = -box2.min.y;

    const tint = new THREE.Color(tintColor);
    c.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh) return;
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
  isActiveTurn: boolean;
  spotlightLevel: 1 | 0.4 | 1.0; // 1=normal, 0.4=dim, 1.0=spotlight winner
  isSpotlightWinner: boolean;
}

function PlayerToken({ player, slot, slotCount, animPath, teleportLast, isActiveTurn, spotlightLevel, isSpotlightWinner }: TokenProps) {
  const ref = useRef<Group>(null!);
  const innerRef = useRef<Group>(null!);
  const lastVisibleIdxRef = useRef<number>(player.position);

  const animRef = useRef<{
    steps: { tileIdx: number; isTeleport: boolean }[];
    stepStart: number;
    stepIdx: number;
    fromIdx: number;
    done: boolean;
    landedAt: number; // perf.now() when last step ended; drives squash window
  } | null>(null);

  // Re-arm animation when a fresh path arrives.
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
      landedAt: 0,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animPath]);

  useFrame(() => {
    if (!ref.current || !innerRef.current) return;
    const a = animRef.current;
    const now = performance.now();

    // Reset inner transform each frame (squash + tilt are computed fresh).
    innerRef.current.scale.set(1, 1, 1);
    innerRef.current.rotation.set(0, 0, 0);

    if (!a || a.done) {
      // Static placement (with optional hover-bob if active).
      const { x, z } = tokenAnchor(player.position, slot, slotCount);
      let y = TOKEN_BASE_Y;

      if (isActiveTurn) {
        // Sine-wave hover-bob for the active player's token.
        y += Math.sin((now / HOVER_PERIOD_MS) * Math.PI * 2) * HOVER_AMP;
      }
      ref.current.position.set(x, y, z);

      // Squash-stretch in the SQUASH_MS window after a fresh landing.
      if (a && a.done && a.landedAt > 0) {
        const since = now - a.landedAt;
        if (since < SQUASH_MS) {
          const sq = since / SQUASH_MS; // 0→1
          // squashFactor: 1 → 0.95 → 1, sinusoidal pulse.
          const compress = 1 - 0.05 * Math.sin(sq * Math.PI);
          const stretch = 1 / Math.sqrt(compress);
          innerRef.current.scale.set(stretch, compress, stretch);
        }
      }

      // Idle drift rotation for non-active tokens.
      if (!isActiveTurn) {
        const driftRad = (IDLE_DRIFT_DEG * Math.PI) / 180;
        const seedOff = (player.socketId.charCodeAt(0) || 0) * 7.13;
        innerRef.current.rotation.y = Math.sin((now + seedOff) / 2200) * driftRad;
      }

      // Spotlight winner: subtle continuous Y-rotation on the disc base.
      if (isSpotlightWinner) {
        innerRef.current.rotation.y = (now / 1400) % (Math.PI * 2);
        // Float slightly higher with a gentle bob during celebration.
        ref.current.position.y += 0.08 + Math.sin(now / 500) * 0.04;
      }

      lastVisibleIdxRef.current = player.position;
      return;
    }

    // During the dice-phase delay, pin the token to its from-position.
    if (a.stepIdx === 0 && now < a.stepStart) {
      const { x, z } = tokenAnchor(a.fromIdx, slot, slotCount);
      ref.current.position.set(x, TOKEN_BASE_Y, z);
      return;
    }

    const step = a.steps[a.stepIdx];
    const tRaw = clamp01((now - a.stepStart) / HOP_MS);
    const t = tokenHopEase(tRaw, a.stepIdx, a.steps.length);

    const fromIdx = a.stepIdx === 0 ? a.fromIdx : a.steps[a.stepIdx - 1].tileIdx;
    const from = tokenAnchor(fromIdx, slot, slotCount);
    const to = tokenAnchor(step.tileIdx, slot, slotCount);

    if (step.isTeleport) {
      const lifted = Math.sin(tRaw * Math.PI) * (HOP_HEIGHT * 1.5);
      if (tRaw < 0.5) {
        ref.current.position.set(from.x, TOKEN_BASE_Y + lifted, from.z);
      } else {
        ref.current.position.set(to.x, TOKEN_BASE_Y + lifted, to.z);
      }
    } else {
      const x = from.x + (to.x - from.x) * t;
      const z = from.z + (to.z - from.z) * t;
      const y = TOKEN_BASE_Y + Math.sin(tRaw * Math.PI) * HOP_HEIGHT;
      ref.current.position.set(x, y, z);

      // Forward Z-tilt during the hop. We tilt around the cross product of
      // direction and up, so the token leans into the direction of motion.
      // Tilt magnitude follows sin(πt) — peaks mid-hop, returns to 0 on landing.
      const dx = to.x - from.x;
      const dz = to.z - from.z;
      const len = Math.hypot(dx, dz);
      if (len > 0.001) {
        const tiltMag = Math.sin(tRaw * Math.PI) * HOP_TILT_RAD;
        // Direction of travel in XZ plane.
        const dirX = dx / len;
        const dirZ = dz / len;
        // Pitch axis is perpendicular: rotate (-dirZ, 0, dirX).
        // This applies a tilt via rotation.x and rotation.z components.
        innerRef.current.rotation.x = dirZ * tiltMag;
        innerRef.current.rotation.z = -dirX * tiltMag;
      }
    }

    if (tRaw >= 1) {
      lastVisibleIdxRef.current = step.tileIdx;
      a.stepIdx += 1;
      a.stepStart = now;
      if (a.stepIdx >= a.steps.length) {
        a.done = true;
        a.landedAt = now;
        const final = tokenAnchor(step.tileIdx, slot, slotCount);
        ref.current.position.set(final.x, TOKEN_BASE_Y, final.z);
      }
    }
  });

  // Spotlight glow ring (drei Sphere-ish; we use a simple ring mesh for cheap).
  const opacity = (player.disconnected ? 0.4 : 1) * spotlightLevel;
  const tokenName = COLOR_TO_TOKEN[player.color] ?? "top_hat";

  return (
    <group ref={ref}>
      <group ref={innerRef}>
        {/* Color base disc — the foolproof "who's who" identifier. */}
        <mesh receiveShadow castShadow={false}>
          <cylinderGeometry args={[DISC_RADIUS, DISC_RADIUS, DISC_HEIGHT, 32]} />
          <meshStandardMaterial
            color={player.color}
            roughness={0.55}
            metalness={0.15}
            emissive={player.color}
            emissiveIntensity={isSpotlightWinner ? 0.85 : 0.22}
            transparent={opacity < 1}
            opacity={opacity}
          />
        </mesh>
        {/* GLB token sits on top of the disc. */}
        <group position={[0, DISC_HEIGHT / 2, 0]}>
          <TokenModel tokenName={tokenName} tintColor={player.color} opacity={opacity} />
        </group>
        {/* Phase 9: spotlight ring under winner during celebration. */}
        {isSpotlightWinner && (
          <mesh position={[0, -DISC_HEIGHT / 2 - 0.001, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[DISC_RADIUS * 1.4, DISC_RADIUS * 2.1, 48]} />
            <meshBasicMaterial color={player.color} transparent opacity={0.55} side={THREE.DoubleSide} />
          </mesh>
        )}
      </group>
    </group>
  );
}

export function Tokens({ players, lastMove, onMoveComplete, currentTurnIdx, spotlightWinnerId }: TokensProps) {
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

  const onMoveCompleteRef = useRef(onMoveComplete);
  const playersRef = useRef(players);
  useEffect(() => { onMoveCompleteRef.current = onMoveComplete; });
  useEffect(() => { playersRef.current = players; });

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
      {players.map((p, i) => {
        const slotData = slotInfo.get(p.socketId) ?? { slot: 0, slotCount: 1 };
        const isMover = lastMove?.playerSocketId === p.socketId;
        const path = isMover && lastMove ? lastMove.path : null;
        const isActiveTurn = i === currentTurnIdx && !p.bankrupt && !p.disconnected;

        // Phase 9: during win celebration, dim non-winners and spotlight winner.
        let spotlightLevel: 1 | 0.4 | 1.0 = 1;
        let isSpotlightWinner = false;
        if (spotlightWinnerId) {
          if (p.socketId === spotlightWinnerId) {
            spotlightLevel = 1.0;
            isSpotlightWinner = true;
          } else {
            spotlightLevel = 0.4;
          }
        }

        return (
          <PlayerToken
            key={p.socketId}
            player={p}
            slot={slotData.slot}
            slotCount={slotData.slotCount}
            animPath={path}
            teleportLast={!!lastMove?.teleportLast && isMover}
            isActiveTurn={isActiveTurn}
            spotlightLevel={spotlightLevel}
            isSpotlightWinner={isSpotlightWinner}
          />
        );
      })}
    </group>
  );
}

// keep easeOutCubic / easeInOutCubic referenced so unused-import warnings stay quiet
void easeOutCubic; void easeInOutCubic;
