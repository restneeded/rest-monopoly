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
import { getDicePhaseMs } from "./anim";
import { easeInOutCubic, easeOutCubic, tokenHopEase, clamp01 } from "./anim";
import { triggerShake } from "./shake";
import type { GamePlayer, LastMove } from "./types";

// Phase 27: HOP_MS moved to anim.ts; import locally and re-export so existing
// imports of HOP_MS from "./Tokens" keep working.
import { HOP_MS } from "./anim";
export { HOP_MS };
const HOP_HEIGHT = 0.70;
const HOP_TILT_RAD = 0.32;
const SQUASH_MS = 140;
const HOVER_AMP = 0.08;
const HOVER_PERIOD_MS = 1500;
const IDLE_DRIFT_DEG = 2;
const ACTIVE_RING_PULSE_MS = 1500;

// Phase 25: idle animation personality per token. Each token gets a tiny
// signature motion when not actively hopping — top hats tip, race cars rock
// forward, dogs wag, battleships ride waves. Amplitudes are deliberately
// modest so the board still feels composed; the goal is "alive, not jittery".
//
// Returned offsets are applied AFTER any active-turn hover, in the inner
// group (so they translate with the disc + emissive ring). Y offsets layer
// on top of TOKEN_BASE_Y; rotations replace the (pre-existing) idle drift
// on rotation.y.
interface IdleOffsets {
  y: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
}

const ZERO_IDLE: IdleOffsets = {
  y: 0, rotX: 0, rotY: 0, rotZ: 0, scaleX: 1, scaleY: 1, scaleZ: 1,
};

/**
 * Subtle ambient idle: every token gets a slow breathing scale + tiny float
 * so even mid-pack pieces feel alive. Layered under per-token personality.
 * Amplitudes intentionally tiny.
 */
function ambientBreath(tMs: number, seed: number): { y: number; s: number } {
  const tBreath = (tMs * 0.001) + seed;
  const breath = Math.sin(tBreath * 1.05);
  return {
    y: breath * 0.008,            // ~8mm float
    s: 1 + breath * 0.012,        // ±1.2% scale
  };
}

/**
 * Per-token idle. `tMs` is performance.now(); `seed` is a per-player phase
 * offset (so two top hats on the same tile don't tip in lockstep).
 *
 * `activeFactor` ∈ [0,1] lets the active-turn token keep more of its idle
 * personality (1) and lets the spotlight winner suppress idle entirely (0).
 */
function tokenIdle(tokenName: string, tMs: number, seed: number, activeFactor: number): IdleOffsets {
  if (activeFactor <= 0) return ZERO_IDLE;
  const t = tMs * 0.001 + seed;
  const ab = ambientBreath(tMs, seed);
  const out: IdleOffsets = {
    y: ab.y, rotX: 0, rotY: 0, rotZ: 0,
    scaleX: ab.s, scaleY: ab.s, scaleZ: ab.s,
  };
  switch (tokenName) {
    case "top_hat": {
      // Tipping forward + tiny levitate. Hats are theatrical.
      out.rotZ = Math.sin(t * 0.85) * 0.045;
      out.rotX = Math.cos(t * 0.7) * 0.025;
      out.y += Math.sin(t * 1.4) * 0.012;
      break;
    }
    case "race_car": {
      // Idle engine: tiny vertical jitter + nose-bob, wheels imply rocking.
      const rev = Math.sin(t * 6.2);
      out.y += rev * 0.004;
      out.rotX = Math.sin(t * 1.6) * 0.030;     // nose bob
      out.rotZ = Math.sin(t * 0.9 + 1.7) * 0.015;
      break;
    }
    case "dog": {
      // Tail wag → fast rot.y wiggle, plus a happy whole-body bob.
      out.rotY = Math.sin(t * 5.8) * 0.08;
      out.y += Math.abs(Math.sin(t * 2.1)) * 0.018;
      out.rotZ = Math.sin(t * 1.6) * 0.025;
      break;
    }
    case "thimble": {
      // Pure breathing — uniform pulse + a gentle pendulum sway.
      const pulse = 0.025 * Math.sin(t * 1.7);
      out.scaleX = ab.s * (1 + pulse);
      out.scaleY = ab.s * (1 + pulse * 0.8);
      out.scaleZ = ab.s * (1 + pulse);
      out.rotZ = Math.sin(t * 0.8) * 0.020;
      break;
    }
    case "iron": {
      // Heavy rocker — slow forward/back tilt, very little vertical.
      out.rotX = Math.sin(t * 1.1) * 0.055;
      out.y += Math.sin(t * 0.9) * 0.006;
      break;
    }
    case "wheelbarrow": {
      // Front-end nod — tilts as if loaded, cycles back.
      out.rotX = (Math.sin(t * 1.3) * 0.5 - 0.5) * 0.035; // mostly forward
      out.rotZ = Math.sin(t * 1.1 + 0.6) * 0.018;
      out.y += Math.sin(t * 1.5) * 0.008;
      break;
    }
    case "boot": {
      // Shifting weight ankle-style: rotZ + small tap.
      out.rotZ = Math.sin(t * 1.25) * 0.045;
      out.y += Math.max(0, Math.sin(t * 2.4)) * 0.014; // single-ended bounce
      break;
    }
    case "battleship": {
      // Ocean swell — bigger Y arc, gentle roll on Z.
      out.y += Math.sin(t * 0.9) * 0.030;
      out.rotZ = Math.sin(t * 0.9 + 0.4) * 0.04;
      out.rotX = Math.cos(t * 0.45) * 0.018;
      break;
    }
    // Phase 37 additions — same "alive, not jittery" aesthetic as the
    // classic 8 (amplitudes ≤ ~0.05 rad / ~0.02 m).
    case "cat": {
      // Aloof tail-twitch + slow head bob.
      out.rotY = Math.sin(t * 4.6) * 0.045;
      out.rotZ = Math.sin(t * 0.9 + 0.6) * 0.020;
      out.y += Math.sin(t * 1.3) * 0.010;
      break;
    }
    case "penguin": {
      // Waddle — alternating Z roll + tiny step bounce.
      out.rotZ = Math.sin(t * 2.4) * 0.050;
      out.y += Math.abs(Math.sin(t * 2.4)) * 0.012;
      break;
    }
    case "t_rex": {
      // Predator stomp — slow forward lean + occasional weight shift.
      out.rotX = Math.sin(t * 1.0) * 0.035;
      out.rotZ = Math.sin(t * 0.5 + 1.1) * 0.025;
      out.y += Math.sin(t * 1.0) * 0.008;
      break;
    }
    case "crown": {
      // Regal float — uniform breathing pulse + slow rotation.
      const pulse = 0.020 * Math.sin(t * 1.4);
      out.scaleX = ab.s * (1 + pulse);
      out.scaleY = ab.s * (1 + pulse);
      out.scaleZ = ab.s * (1 + pulse);
      out.rotY = Math.sin(t * 0.6) * 0.030;
      out.y += Math.sin(t * 1.1) * 0.012;
      break;
    }
    default: {
      // Unknown token — keep just the breath.
      break;
    }
  }
  // Scale by activeFactor so we can soften the personality on the active
  // player (whose hover is already strong) or kill it on the winner spotlight.
  if (activeFactor < 1) {
    out.y *= activeFactor;
    out.rotX *= activeFactor;
    out.rotY *= activeFactor;
    out.rotZ *= activeFactor;
    out.scaleX = 1 + (out.scaleX - 1) * activeFactor;
    out.scaleY = 1 + (out.scaleY - 1) * activeFactor;
    out.scaleZ = 1 + (out.scaleZ - 1) * activeFactor;
  }
  return out;
}

const TOKEN_BASE_Y = TILE_THICKNESS + 0.02;
// Phase 47: live audit said tokens were "tiny and nearly invisible" — pieces
// scaled up 25%, discs widened to match, and every token now carries a
// soft colored under-glow (see TOKEN_GLOW_* below) so yours is findable at
// a glance from the default camera.
const DISC_RADIUS = 0.34;
const DISC_HEIGHT = 0.04;
const TOKEN_TARGET_SIZE = 0.70;
const ACTIVE_RING_INNER = DISC_RADIUS * 1.35;
const ACTIVE_RING_OUTER = DISC_RADIUS * 1.95;
const TOKEN_GLOW_INNER = DISC_RADIUS * 1.02;
const TOKEN_GLOW_OUTER = DISC_RADIUS * 1.45;

// Phase 37: 4 new pieces appended (cat / penguin / t-rex / crown). Keys
// must mirror PIECE_COLOR in tokens.ts; values are the underscored GLB
// filename in client/public/models/.
const COLOR_TO_TOKEN: Record<string, string> = {
  "#e74c3c": "top_hat",
  "#3498db": "race_car",
  "#2ecc71": "dog",
  "#f1c40f": "thimble",
  "#e67e22": "iron",
  "#9b59b6": "wheelbarrow",
  "#1abc9c": "boot",
  "#fd79a8": "battleship",
  "#a0522d": "cat",
  "#34495e": "penguin",
  "#badc58": "t_rex",
  "#d4af37": "crown",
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
  // Phase 47: widened with the larger tokens so clustered pieces stay apart.
  const r = 0.31;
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
          // Phase 47: doubled — at 0.06 the tint washed out against the felt.
          cl.emissive.copy(tint).multiplyScalar(0.12);
        }
        if (opacity < 1) {
          cl.transparent = true;
          cl.opacity = opacity;
        }
        // Phase 44: with a real environment map the old conservative caps
        // (metalness ≤0.3, roughness ≥0.45) read as plastic. Push toward a
        // die-cast game-piece finish; the env sheen keeps color legible.
        if ("metalness" in cl) cl.metalness = Math.min(0.55, Math.max(0.2, cl.metalness ?? 0.2));
        if ("roughness" in cl) cl.roughness = Math.min(0.6, Math.max(0.32, cl.roughness ?? 0.5));
        if ("envMapIntensity" in cl) cl.envMapIntensity = 1.15;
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
  /** Phase 38: ms to wait after the move arrives before stepping along the path. */
  rollDelayMs: number;
}

function PlayerToken({ player, slot, slotCount, animPath, teleportLast, isActiveTurn, spotlightLevel, isSpotlightWinner, rollDelayMs }: TokenProps) {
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
      stepStart: performance.now() + rollDelayMs,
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

      // Phase 25: per-token idle personality (bobs, tail wags, ocean swell…).
      // Disconnected players are frozen — they're already faded out.
      // Spotlight winner gets the existing celebration spin and disables idle.
      // Active-player gets a softer idle (0.5×) so it composes with hover.
      const tokenName = COLOR_TO_TOKEN[player.color] ?? "top_hat";
      const seed = ((player.socketId.charCodeAt(0) || 0) * 0.713)
                 + ((player.socketId.charCodeAt(1) || 0) * 0.091);

      const justLanded = a && a.done && a.landedAt > 0 && (now - a.landedAt) < SQUASH_MS;

      let activeFactor = 1.0;
      if (player.disconnected) activeFactor = 0;
      else if (isSpotlightWinner) activeFactor = 0;
      else if (justLanded) activeFactor = 0; // squash gets priority
      else if (isActiveTurn) activeFactor = 0.55;

      const idle = tokenIdle(tokenName, now, seed, activeFactor);

      // Squash on landing — overrides idle scale for that brief window.
      if (justLanded) {
        const since = now - a!.landedAt;
        const sq = since / SQUASH_MS;
        const compress = 1 - 0.06 * Math.sin(sq * Math.PI);
        const stretch = 1 / Math.sqrt(compress);
        innerRef.current.scale.set(stretch, compress, stretch);
      } else {
        innerRef.current.scale.set(idle.scaleX, idle.scaleY, idle.scaleZ);
      }

      // Compose rotation: legacy idle drift around Y is now part of
      // tokenIdle for tokens that opt-in (dog wag overrides this); for
      // tokens that don't, keep the gentle Y drift so we never look static.
      const driftRad = (IDLE_DRIFT_DEG * Math.PI) / 180;
      const yDrift = Math.sin((now + seed * 1000) / 2200) * driftRad * activeFactor;
      innerRef.current.rotation.x = idle.rotX;
      innerRef.current.rotation.y = idle.rotY !== 0 ? idle.rotY : yDrift;
      innerRef.current.rotation.z = idle.rotZ;

      // Apply Y/scale to position+inner.
      ref.current.position.y = y + idle.y;

      if (isSpotlightWinner) {
        innerRef.current.rotation.set(0, (now / 1400) % (Math.PI * 2), 0);
        innerRef.current.scale.set(1, 1, 1);
        ref.current.position.y = TOKEN_BASE_Y + 0.08 + Math.sin(now / 500) * 0.04;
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
          {/* Phase 44: enamel base disc to match the owner markers. */}
          <meshStandardMaterial
            color={player.color}
            roughness={0.3}
            metalness={0.45}
            envMapIntensity={1.1}
            emissive={player.color}
            emissiveIntensity={emissiveIntensity}
            transparent={opacity < 1}
            opacity={opacity}
          />
        </mesh>
        <group position={[0, DISC_HEIGHT / 2, 0]}>
          <TokenModel tokenName={tokenName} tintColor={player.color} opacity={opacity} />
        </group>
        {/* Phase 47: always-on soft under-glow in the player color — makes
            every piece findable at a glance (the brighter pulsing ring below
            still marks whose turn it is). */}
        <mesh position={[0, -DISC_HEIGHT / 2 - 0.0005, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[TOKEN_GLOW_INNER, TOKEN_GLOW_OUTER, 40]} />
          <meshBasicMaterial
            color={player.color}
            transparent
            opacity={0.28 * spotlightLevel}
            side={THREE.DoubleSide}
            toneMapped={false}
            depthWrite={false}
          />
        </mesh>
        {isActiveTurn && !isSpotlightWinner && (
          <mesh ref={ringRef} position={[0, -DISC_HEIGHT / 2 - 0.0008, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[ACTIVE_RING_INNER, ACTIVE_RING_OUTER, 48]} />
            {/* Phase 44: toneMapped=false lets the pulse peak cross the bloom
                threshold — the whose-turn ring now reads from any distance. */}
            <meshBasicMaterial color={player.color} transparent opacity={0.65} side={THREE.DoubleSide} toneMapped={false} />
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
      : getDicePhaseMs(lastMove.trajectory) + lastMove.path.length * HOP_MS + 80;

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
            rollDelayMs={getDicePhaseMs(lastMove?.trajectory)}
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
// Phase 44: expanding shockwave ring under the landing token. Lifetime is
// shorter than the dust so the ring leads and the dust trails.
const SHOCK_LIFETIME_MS = 520;
const SHOCK_MAX_RADIUS = 1.05;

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

    const delay = getDicePhaseMs(lastMove.trajectory) + lastMove.path.length * HOP_MS;
    const tDust = window.setTimeout(() => {
      dustRef.current = {
        seq: lastMove.seq,
        startedAt: performance.now(),
        centerX: x,
        centerZ: z,
        color: mover.color,
      };
      // Phase 44: soft landing thump — about a third of a dice impact.
      triggerShake(0.3, 220);
    }, delay);
    return () => window.clearTimeout(tDust);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastMove?.seq]);

  const shockRef = useRef<Mesh>(null);

  useFrame(() => {
    const now = performance.now();
    const dust = dustRef.current;

    // Phase 44: shockwave ring — scales out fast, fades with a squared falloff.
    const shock = shockRef.current;
    if (shock) {
      const age = dust ? now - dust.startedAt : Infinity;
      if (!dust || age >= SHOCK_LIFETIME_MS) {
        shock.visible = false;
      } else {
        shock.visible = true;
        const t = age / SHOCK_LIFETIME_MS;
        const eased = 1 - (1 - t) * (1 - t); // easeOutQuad
        const r = 0.18 + eased * SHOCK_MAX_RADIUS;
        shock.position.set(dust.centerX, TILE_THICKNESS + 0.012, dust.centerZ);
        shock.scale.set(r, r, 1);
        const mat = shock.material as THREE.MeshBasicMaterial;
        mat.color.set(dust.color);
        mat.opacity = 0.8 * (1 - t) * (1 - t);
      }
    }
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
      {/* Phase 44: shockwave ring (one reused mesh, unit radius, scaled). */}
      <mesh ref={shockRef} rotation={[-Math.PI / 2, 0, 0]} visible={false} renderOrder={3}>
        <ringGeometry args={[0.82, 1.0, 48]} />
        <meshBasicMaterial transparent opacity={0} side={THREE.DoubleSide} toneMapped={false} depthWrite={false} />
      </mesh>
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
