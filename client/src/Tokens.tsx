// Player tokens — procedural primitives (cylinder + sphere = "pawn") and a
// hop-by-hop animation along the board perimeter. The active player's token
// animates through `lastMove.path`.
//
// Animation completion (the signal that drives turn advancement) is timer-
// driven, NOT useFrame-driven. This keeps the game state machine progressing
// even when the tab is in the background and requestAnimationFrame is
// throttled. The visual hops still come from useFrame; they just stop
// playing smoothly when the tab is hidden — which doesn't matter because
// nobody's looking at it.

import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Group } from "three";
import { TILE_THICKNESS, tileTransform } from "./board";
import type { GamePlayer, LastMove } from "./types";

const HOP_MS = 150;
const HOP_HEIGHT = 0.3;
const TOKEN_BASE_Y = TILE_THICKNESS + 0.18;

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
  // clobber it with the new (final) player.position.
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
      stepStart: performance.now(),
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

  return (
    <group ref={ref}>
      <mesh castShadow>
        <cylinderGeometry args={[0.18, 0.18, 0.35, 24]} />
        <meshStandardMaterial
          color={player.color}
          roughness={0.4}
          metalness={0.1}
          emissive={player.color}
          emissiveIntensity={0.18}
          transparent={opacity < 1}
          opacity={opacity}
        />
      </mesh>
      <mesh position={[0, 0.27, 0]} castShadow>
        <sphereGeometry args={[0.13, 24, 16]} />
        <meshStandardMaterial
          color={player.color}
          roughness={0.4}
          metalness={0.1}
          emissive={player.color}
          emissiveIntensity={0.18}
          transparent={opacity < 1}
          opacity={opacity}
        />
      </mesh>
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
  // (where useFrame would silently stop and stall the turn).
  const lastMoveSeq = lastMove?.seq ?? null;
  useEffect(() => {
    if (!lastMove) return;
    if (announcedSeq === lastMove.seq) return;

    const moverPresent = playersRef.current.some(
      (p) => p.socketId === lastMove.playerSocketId && !p.disconnected,
    );
    const fireImmediately = lastMove.path.length === 0 || !moverPresent;
    const delayMs = fireImmediately ? 0 : lastMove.path.length * HOP_MS + 60;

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
