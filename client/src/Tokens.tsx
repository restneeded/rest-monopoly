// Player tokens — GLB models loaded via useGLTF, scaled to ~tile width, with
// a flat colored disc underneath as a foolproof color key.
//
// Phase 13 (deferred from phase 12 — landed):
//   - HOP_MS exported (was already exported, now treated as the canonical
//     value across the app — App.tsx imports from here so end-turn timer
//     stays in sync).
//   - <TokenLandingFX> sibling component: dust puff + motion-trail ghost
//     rendered as a separate <group> from <Tokens>, so the FX no longer
//     destabilises the main token group when added.
//
// Phase 12: tokens scaled up, hop taller/slower, active-player ring + emissive.

import { useGLTF } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { Group, Mesh } from "three";
import { TILE_THICKNESS, tileTransform } from "./board";
import { DICE_PHASE_MS } from "./DiceArena";
import { easeInOutCubic, easeOutCubic, tokenHopEase, clamp01 } from "./anim";
import type { GamePlayer, LastMove } from "./types";

export const HOP_MS = 220;
const HOP_HEIGHT = 0.70;
const HOP_TILT_RAD = 0.32;
const SQUASH_MS = 140;
const HOVER_AMP = 0.08;
const HOVER_PERIOD_MS = 1500;
const IDLE_DRIFT_DEG = 2;
const ACTIVE_RING_PULSE_MS = 1500;

const TOKEN_BASE_Y = TILE_THICKNESS + 0.02;
const DISC_RADIUS = 0.30;
const DISC_HEIGHT = 0.04;
const TOKEN_TARGET_SIZE = 0.56;
const ACTIVE_RING_INNER = DISC_RADIUS * 1.35;
const ACTIVE_RING_OUTER = DISC_RADIUS * 1.95;

const COLOR_TO_TOKEN: Record<string, string> = {
  "#e74c3c": "top_hat",
  "#3498db": "race_car",
  "#2ecc71": "dog",
  "#f1c40f": "thimble",
  "#e67e22": "iron",
  "#9b59b6": "wheelbarrow",
  "#1abc9c": "boot",
  "#fd79a8": "battleship",
};

for (const name of Object.values(COLOR_TO_TOKEN)) {
  useGLTF.preload(`/models/${name}.glb`);
}

interface TokensProps {
  players: GamePlayer[];
  lastMove: LastMove | null;
  onMoveComplete: (seq: number) => void;
  currentTurnIdx: number;
  spotlightWinnerId?: string | null;
}

function clusterOffset(idx: number, count: number): { x: number; z: number } {
  if (count <= 1) return { x: 0, z: 0 };
  const r = 0.26;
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
  spotlightLevel: 1 | 0.4 | 1.0;
  isSpotlightWinner: boolean;
}

function PlayerToken({ player, slot, slotCount, animPath, teleportLast, isActiveTurn, spotlightLevel, isSpotlightWinner }: TokenProps) {
  const ref = useRef<Group>(null!);
  const innerRef = useRef<Group>(null!);
  const ringRef = useRef<Mesh>(null!);
  const lastVisibleIdxRef = useRef<number>(player.position);

  const animRef = useRef<{
    steps: { tileIdx: number; isTeleport: boolean }[];
    stepStart: number;
    stepIdx: number;
    fromIdx: number;
    done: boolean;
    landedAt: number;
  } | null>(null);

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

    innerRef.current.scale.set(1, 1, 1);
    innerRef.current.rotation.set(0, 0, 0);

    if (!a || a.done) {
      const { x, z } = tokenAnchor(player.position, slot, slotCount);
      let y = TOKEN_BASE_Y;

      if (isActiveTurn) {
        y += Math.sin((now / HOVER_PERIOD_MS) * Math.PI * 2) * HOVER_AMP;
      }
      ref.current.position.set(x, y, z);

      if (a && a.done && a.landedAt > 0) {
        const since = now - a.landedAt;
        if (since < SQUASH_MS) {
          const sq = since / SQUASH_MS;
          const compress = 1 - 0.06 * Math.sin(sq * Math.PI);
          const stretch = 1 / Math.sqrt(compress);
          innerRef.current.scale.set(stretch, compress, stretch);
        }
      }

      if (!isActiveTurn) {
        const driftRad = (IDLE_DRIFT_DEG * Math.PI) / 180;
        const seedOff = (player.socketId.charCodeAt(0) || 0) * 7.13;
        innerRef.current.rotation.y = Math.sin((now + seedOff) / 2200) * driftRad;
      }

      if (isSpotlightWinner) {
        innerRef.current.rotation.y = (now / 1400) % (Math.PI * 2);
        ref.current.position.y += 0.08 + Math.sin(now / 500) * 0.04;
      }

      lastVisibleIdxRef.current = player.position;
    } else {
      if (a.stepIdx === 0 && now < a.stepStart) {
        const { x, z } = tokenAnchor(a.fromIdx, slot, slotCount);
        ref.current.position.set(x, TOKEN_BASE_Y, z);
      } else {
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

          const dx = to.x - from.x;
          const dz = to.z - from.z;
          const len = Math.hypot(dx, dz);
          if (len > 0.001) {
            const tiltMag = Math.sin(tRaw * Math.PI) * HOP_TILT_RAD;
            const dirX = dx / len;
            const dirZ = dz / len;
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
      }
    }

    if (ringRef.current && isActiveTurn) {
      const pulse = 0.5 + 0.5 * Math.sin((now / ACTIVE_RING_PULSE_MS) * Math.PI * 2);
      const mat = ringRef.current.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.40 + 0.45 * pulse;
    }
  });

  const opacity = (player.disconnected ? 0.4 : 1) * spotlightLevel;
  const tokenName = COLOR_TO_TOKEN[player.color] ?? "top_hat";
  const emissiveIntensity = isSpotlightWinner ? 0.85 : (isActiveTurn ? 0.45 : 0.18);

  return (
    <group ref={ref}>
      <group ref={innerRef}>
        <mesh receiveShadow castShadow={false}>
          <cylinderGeometry args={[DISC_RADIUS, DISC_RADIUS, DISC_HEIGHT, 32]} />
          <meshStandardMaterial
            color={player.color}
            roughness={0.55}
            metalness={0.15}
            emissive={player.color}
            emissiveIntensity={emissiveIntensity}
            transparent={opacity < 1}
            opacity={opacity}
          />
        </mesh>
        <group position={[0, DISC_HEIGHT / 2, 0]}>
          <TokenModel tokenName={tokenName} tintColor={player.color} opacity={opacity} />
        </group>
        {isActiveTurn && !isSpotlightWinner && (
          <mesh ref={ringRef} position={[0, -DISC_HEIGHT / 2 - 0.0008, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[ACTIVE_RING_INNER, ACTIVE_RING_OUTER, 48]} />
            <meshBasicMaterial color={player.color} transparent opacity={0.65} side={THREE.DoubleSide} />
          </mesh>
        )}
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
      : DICE_PHASE_MS + lastMove.path.length * HOP_MS + 80;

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

// ---------------------------------------------------------------------------
// TokenLandingFX (phase 13): dust puff at the tile a token just landed on.
// Rendered as a separate <group> from <Tokens> in Scene.tsx so it doesn't
// destabilise the main token group (the bug from phase 12 deferred work).
// Motion-trail was attempted but properly tracking the in-flight token
// position would require coupling to PlayerToken's internal anim ref; left
// out and noted in PR.
// ---------------------------------------------------------------------------
const DUST_PARTICLE_COUNT = 10;
const DUST_LIFETIME_MS = 720;

interface FXProps {
  players: GamePlayer[];
  lastMove: LastMove | null;
}

interface DustState {
  seq: number;
  startedAt: number;
  centerX: number;
  centerZ: number;
  color: string;
}

export function TokenLandingFX({ players, lastMove }: FXProps) {
  const dustRef = useRef<DustState | null>(null);
  const groupRef = useRef<Group>(null!);
  const particleRefs = useRef<Mesh[]>([]);

  useEffect(() => {
    if (!lastMove || lastMove.path.length === 0) return;
    const mover = players.find((p) => p.socketId === lastMove.playerSocketId);
    if (!mover || mover.disconnected) return;

    const finalIdx = lastMove.path[lastMove.path.length - 1];
    const slotInfo = (() => {
      const at = players.filter((p) => p.position === finalIdx).map((p) => p.socketId);
      const i = at.indexOf(mover.socketId);
      return { slot: i < 0 ? 0 : i, slotCount: Math.max(1, at.length) };
    })();
    const { x, z } = tokenAnchor(finalIdx, slotInfo.slot, slotInfo.slotCount);

    const delay = DICE_PHASE_MS + lastMove.path.length * HOP_MS;
    const tDust = window.setTimeout(() => {
      dustRef.current = {
        seq: lastMove.seq,
        startedAt: performance.now(),
        centerX: x,
        centerZ: z,
        color: mover.color,
      };
    }, delay);
    return () => window.clearTimeout(tDust);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastMove?.seq]);

  useFrame(() => {
    const now = performance.now();
    const dust = dustRef.current;
    for (let i = 0; i < particleRefs.current.length; i++) {
      const m = particleRefs.current[i];
      if (!m) continue;
      if (!dust) { m.visible = false; continue; }
      const age = now - dust.startedAt;
      if (age >= DUST_LIFETIME_MS) { m.visible = false; continue; }
      m.visible = true;
      const t = age / DUST_LIFETIME_MS;
      const angle = (i / DUST_PARTICLE_COUNT) * Math.PI * 2;
      const radius = 0.10 + t * 0.55;
      const px = dust.centerX + Math.cos(angle) * radius;
      const pz = dust.centerZ + Math.sin(angle) * radius;
      const py = TOKEN_BASE_Y + 0.05 + t * 0.22;
      m.position.set(px, py, pz);
      const s = 0.075 * (1 - t * 0.55);
      m.scale.set(s, s, s);
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.75 * (1 - t);
    }
  });

  return (
    <group ref={groupRef}>
      {Array.from({ length: DUST_PARTICLE_COUNT }).map((_, i) => (
        <mesh
          key={`dust-${i}`}
          ref={(el) => { if (el) particleRefs.current[i] = el; }}
          visible={false}
        >
          <sphereGeometry args={[1, 8, 8]} />
          <meshBasicMaterial color="#fff2cf" transparent opacity={0} />
        </mesh>
      ))}
    </group>
  );
}

void easeOutCubic; void easeInOutCubic;
