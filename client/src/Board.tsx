// Phase 17 board rewrite: textured-tile rendering pipeline.
//
// What changed vs. phase 16:
//   - The drei <Text> per-tile rendering is gone. Each tile is now a single
//     box mesh with a high-resolution canvas-rendered texture on the +Y face
//     (see tileTextures.ts). Property names are razor-sharp regardless of
//     viewing angle.
//   - Per-side text orientation is a SINGLE `rotation.y` on the box mesh
//     (no inner-facing rotations, no separate text/icon layers).
//   - When a player completes a color group, every tile in that group
//     emits a soft pulse glow in the group color.
//   - All gameplay overlays preserved: owner markers, houses, hotel,
//     mortgage badge, building emergence + dust, felt surface, gold trim.
//
// Geometry recap (from board.ts):
//   World axes: +X right, +Y up, +Z toward the default camera (which sits
//   at [0, 11.5, 13]).
//   GO is at (+X, +Z); travel goes counter-clockwise.
//   Side tile dims after rotation: bottom/top use (sideW × sideD), left/right
//   use (sideD × sideW). Local box geometry is always (sideW, T, sideD) and
//   the rotation.y per side puts world dimensions in the right place.

import { Sparkles, Text, useTexture } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { RigidBody } from "@react-three/rapier";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { easeOutBack, easeInCubic, clamp01 } from "./anim";
import {
  BOARD_SIZE,
  CORNER_SIZE,
  TILES,
  SIDE_TILE_WIDTH,
  SIDE_DEPTH,
  TILE_THICKNESS,
  COLOR_GROUP_HEX,
  type ColorGroup,
  type SideKind,
  type Tile,
  tileTransform,
  colorGroupTiles,
} from "./board";
import { makeTileTexture } from "./tileTextures";
import type { BuildingState, GamePlayer, LastMove } from "./types";

const FELT = "#1a5e2f";
const TRIM_GOLD = "#d4af37";
const LABEL = "#1a1a1a";

const TILE_Y = TILE_THICKNESS / 2;

// Phase 20: amber color used for the GO tile pulse when a player passes GO.
const GO_PULSE_COLOR = new THREE.Color("#ffb840");

const MARKER_RADIUS = 0.13;
const MARKER_HEIGHT = 0.045;
const MARKER_Y = TILE_THICKNESS + MARKER_HEIGHT / 2 + 0.001;

// Y-rotation per side, derived in tileTextures.ts comments. Canvas top
// (default Three UV +Z direction) ends up pointing toward the OUTER edge of
// the tile, which matches the color-band side.
function sideRotationY(side: SideKind): number {
  switch (side) {
    case "bottom": return 0;
    case "top": return Math.PI;
    case "left": return -Math.PI / 2;
    case "right": return Math.PI / 2;
    case "corner": return 0; // overridden per-tile for corners
  }
}

// Corner orientation: each corner reads naturally from the side it begins.
function cornerRotationY(idx: number): number {
  switch (idx) {
    case 0: return 0;          // GO -> bottom row
    case 10: return -Math.PI / 2; // Jail -> left side begins here
    case 20: return Math.PI;    // Free Parking -> top row
    case 30: return Math.PI / 2; // Go to Jail -> right side begins here
    default: return 0;
  }
}

// What we pass to each tile face — pre-derived per-tile state.
interface TileFaceProps {
  tile: Tile;
  glowColor: string | null;
  pulseRef: React.MutableRefObject<number>;
}

interface TileFacePropsExt extends TileFaceProps {
  /** Ref to a goPulse 0..1 value, applied iff tile.index === 0. */
  goPulseRef?: React.MutableRefObject<number>;
}

function TileFace({ tile, glowColor, pulseRef, goPulseRef }: TileFacePropsExt) {
  const { x, z, side } = tileTransform(tile.index);
  const matRef = useRef<THREE.MeshStandardMaterial>(null!);

  // Generate (and cache) the canvas texture for this tile.
  const texture = useMemo(() => makeTileTexture(tile), [tile]);

  // Local geometry: side tiles use (sideW, T, sideD); corners are square.
  const isCorner = side === "corner";
  const geomW = isCorner ? CORNER_SIZE : SIDE_TILE_WIDTH;
  const geomD = isCorner ? CORNER_SIZE : SIDE_DEPTH;

  const rotY = isCorner ? cornerRotationY(tile.index) : sideRotationY(side);

  // Pulse the emissive intensity each frame for tiles that are part of a
  // completed monopoly. Only updates when glowColor is non-null — otherwise
  // the material stays at emissiveIntensity = 0.
  // Phase 20: also drive a separate amber pulse on tile.index === 0 (GO)
  // when goPulseRef > 0. The GO pulse takes priority over the group glow.
  useFrame(() => {
    if (!matRef.current) return;
    const goPulse = (tile.index === 0 && goPulseRef) ? goPulseRef.current : 0;
    if (goPulse > 0) {
      // Amber emissive pulse for GO arrow.
      matRef.current.emissive = GO_PULSE_COLOR;
      matRef.current.emissiveIntensity = 0.20 + goPulse * 0.95;
    } else if (glowColor) {
      const pulse = 0.10 + 0.10 * pulseRef.current;
      if (matRef.current.emissiveIntensity !== pulse) {
        matRef.current.emissiveIntensity = pulse;
      }
    } else if (matRef.current.emissiveIntensity > 0) {
      matRef.current.emissiveIntensity = 0;
    }
  });

  // When glowColor changes, set the material's emissive color synchronously.
  useEffect(() => {
    if (!matRef.current) return;
    if (glowColor) matRef.current.emissive = new THREE.Color(glowColor);
    else if (tile.index !== 0) matRef.current.emissive = new THREE.Color("#000000");
  }, [glowColor, tile.index]);

  return (
    <mesh
      position={[x, TILE_Y, z]}
      rotation={[0, rotY, 0]}
      castShadow={false}
      receiveShadow
    >
      <boxGeometry args={[geomW, TILE_THICKNESS, geomD]} />
      <meshStandardMaterial
        ref={matRef}
        map={texture}
        roughness={0.62}
        metalness={0.02}
      />
    </mesh>
  );
}

// ---------- gameplay overlays (unchanged behavior, simplified) ----------

interface OwnerMarkerProps {
  x: number; z: number; side: SideKind; width: number; depth: number; color: string; mortgaged: boolean;
}

function OwnerMarker({ x, z, side, width, depth, color, mortgaged }: OwnerMarkerProps) {
  const inner = innerOffsetVec(side, width, depth);
  const off = scaleInner(inner, 0.78);
  return (
    <mesh position={[x + off.x, MARKER_Y, z + off.z]} castShadow receiveShadow>
      <cylinderGeometry args={[MARKER_RADIUS, MARKER_RADIUS, MARKER_HEIGHT, 24]} />
      <meshStandardMaterial
        color={color}
        roughness={0.45}
        metalness={0.15}
        opacity={mortgaged ? 0.45 : 1.0}
        transparent={mortgaged}
      />
    </mesh>
  );
}

function innerOffsetVec(side: SideKind, width: number, depth: number): { x: number; z: number } {
  switch (side) {
    case "bottom": return { x: 0, z: -depth * 0.5 };
    case "top": return { x: 0, z: depth * 0.5 };
    case "left": return { x: width * 0.5, z: 0 };
    case "right": return { x: -width * 0.5, z: 0 };
    case "corner": return { x: 0, z: 0 };
  }
}

function scaleInner(inner: { x: number; z: number }, factor: number): { x: number; z: number } {
  return { x: inner.x * factor, z: inner.z * factor };
}

interface HousesProps {
  count: number; side: SideKind; cx: number; cz: number; width: number; depth: number;
}

const HOUSE_W = 0.15;
const HOUSE_H = 0.18;
const HOUSE_D = 0.15;
const HOTEL_W = 0.3;
const HOTEL_H = 0.3;
const HOTEL_D = 0.25;

function Houses({ count, side, cx, cz, width, depth }: HousesProps) {
  const houseY = TILE_THICKNESS + HOUSE_H / 2 + 0.001;
  const inner = innerOffsetVec(side, width, depth);
  const off = scaleInner(inner, 0.45);
  const baseX = cx + off.x;
  const baseZ = cz + off.z;
  const horizontal = side === "bottom" || side === "top";
  const span = horizontal ? width * 0.7 : depth * 0.7;
  const step = count > 1 ? span / (count - 1) : 0;
  const half = span / 2;
  const offsets: number[] = [];
  for (let i = 0; i < count; i++) {
    offsets.push(count === 1 ? 0 : -half + i * step);
  }
  return (
    <group>
      {offsets.map((o, i) => {
        const px = horizontal ? baseX + o : baseX;
        const pz = horizontal ? baseZ : baseZ + o;
        return (
          <EmergingBuilding key={`h-${i}-${count}`} position={[px, houseY, pz]} geomArgs={[HOUSE_W, HOUSE_H, HOUSE_D]} color="#1fb25a" roughness={0.6} />
        );
      })}
    </group>
  );
}

function Hotel({ side, cx, cz, width, depth }: { side: SideKind; cx: number; cz: number; width: number; depth: number }) {
  const hotelY = TILE_THICKNESS + HOTEL_H / 2 + 0.001;
  const inner = innerOffsetVec(side, width, depth);
  const off = scaleInner(inner, 0.45);
  const px = cx + off.x;
  const pz = cz + off.z;
  return (
    <EmergingBuilding position={[px, hotelY, pz]} geomArgs={[HOTEL_W, HOTEL_H, HOTEL_D]} color="#cc2929" roughness={0.5} />
  );
}

interface EmergingBuildingProps { position: [number, number, number]; geomArgs: [number, number, number]; color: string; roughness: number; }

const EMERGE_MS = 460;
const EMERGE_OVERSHOOT_K = 3.0;

function EmergingBuilding({ position, geomArgs, color, roughness }: EmergingBuildingProps) {
  const groupRef = useRef<THREE.Group>(null!);
  const mountedAt = useRef<number>(performance.now());
  const [showDust, setShowDust] = useState(true);

  useEffect(() => {
    mountedAt.current = performance.now();
    setShowDust(true);
    const t = window.setTimeout(() => setShowDust(false), EMERGE_MS + 360);
    return () => window.clearTimeout(t);
  }, []);

  useFrame(() => {
    if (!groupRef.current) return;
    const t = clamp01((performance.now() - mountedAt.current) / EMERGE_MS);
    const s = t < 1 ? easeOutBack(t, EMERGE_OVERSHOOT_K) : 1;
    groupRef.current.scale.setScalar(s);
    const yOff = (1 - easeInCubic(t)) * 0.20;
    groupRef.current.position.y = position[1] + yOff;
  });

  return (
    <group ref={groupRef} position={position}>
      <mesh castShadow receiveShadow>
        <boxGeometry args={geomArgs} />
        <meshStandardMaterial color={color} roughness={roughness} />
      </mesh>
      {showDust && (
        <Sparkles
          count={30}
          scale={[geomArgs[0] * 4.2, geomArgs[1] * 0.9, geomArgs[2] * 4.2]}
          size={3}
          speed={0.55}
          color="#dccaa8"
          opacity={0.85}
          position={[0, -geomArgs[1] / 2, 0]}
        />
      )}
    </group>
  );
}

// Mortgaged badge — inexpensive drei Text. Only renders when a property is
// mortgaged, which is rare and transient. Sits above the tile face.
function MortgagedBadge({ x, z, side, width, depth }: { x: number; z: number; side: SideKind; width: number; depth: number }) {
  const inner = innerOffsetVec(side, width, depth);
  const off = scaleInner(inner, 0.45);
  // Keep the text upright relative to the same per-side rotation we use for
  // the tile face. Drei Text needs the [-π/2, y, 0] form to lay flat.
  const rotY = side === "corner" ? 0 : (side === "top" ? 0 : side === "bottom" ? Math.PI : side === "left" ? Math.PI / 2 : -Math.PI / 2);
  return (
    <Text
      position={[x + off.x, TILE_THICKNESS + 0.03, z + off.z]}
      rotation={[-Math.PI / 2, rotY, 0]}
      fontSize={0.085}
      color="#aa1111"
      anchorX="center"
      anchorY="middle"
      outlineWidth={0.005}
      outlineColor="#fff"
    >
      MORTGAGED
    </Text>
  );
}

// ---------- monopoly group glow logic ----------

/**
 * For each color group, returns the group's hex color iff a single player
 * owns every property in the group. Returns null otherwise. Result keyed by
 * tile index so TileFace can look up its glow color in O(1).
 */
function computeGroupGlow(ownership: Record<number, string> | undefined): Map<number, string> {
  const map = new Map<number, string>();
  if (!ownership) return map;
  const groups: ColorGroup[] = ["brown", "light-blue", "pink", "orange", "red", "yellow", "green", "blue"];
  for (const g of groups) {
    const idxs = colorGroupTiles(g);
    if (idxs.length === 0) continue;
    const owners = idxs.map((i) => ownership[i]);
    const first = owners[0];
    if (!first) continue;
    if (owners.every((o) => o === first)) {
      const hex = COLOR_GROUP_HEX[g];
      for (const i of idxs) map.set(i, hex);
    }
  }
  return map;
}

// ---------- top-level Board component ----------

interface BoardProps {
  ownership?: Record<number, string>;
  players?: GamePlayer[];
  building?: Record<number, BuildingState>;
  /** Phase 20: latest move; we trigger a GO pulse on lastMove.passedGo. */
  lastMove?: LastMove | null;
}

const BASE_THICKNESS = 0.30;
const BASE_OUTER = BOARD_SIZE + 0.4;

export function Board({ ownership, players, building, lastMove }: BoardProps = {}) {
  const colorBySocketId: Record<string, string> = {};
  if (players) for (const p of players) colorBySocketId[p.socketId] = p.color;

  const glowByTile = useMemo(() => computeGroupGlow(ownership), [ownership]);

  // Shared pulse value updated once per frame by GlowPulse.
  const pulseRef = useRef(0);

  // Phase 20: GO tile pulse. Watches lastMove.seq + passedGo and fires a
  // 1.0s decaying amber emissive pulse on the GO tile.
  const goPulseRef = useRef(0);
  const lastSeenSeq = useRef<number>(-1);
  const goPulseStartedAt = useRef<number>(0);
  useEffect(() => {
    if (!lastMove) return;
    if (lastMove.seq === lastSeenSeq.current) return;
    lastSeenSeq.current = lastMove.seq;
    if (lastMove.passedGo) {
      goPulseStartedAt.current = performance.now();
    }
  }, [lastMove]);

  return (
    <group>
      {/* Pulse driver — single useFrame at the Board level. */}
      <GlowPulse pulseRef={pulseRef} />

      {/* Phase 20: GO tile pulse driver. */}
      <GoPulseDriver pulseRef={goPulseRef} startedAtRef={goPulseStartedAt} />

      {/* PHYSICS-FIXED FELT BASE — visible mesh IS the collider. */}
      <RigidBody type="fixed" colliders="cuboid" friction={0.9} restitution={0.25}>
        <mesh position={[0, -BASE_THICKNESS / 2, 0]} receiveShadow castShadow={false}>
          <boxGeometry args={[BASE_OUTER, BASE_THICKNESS, BASE_OUTER]} />
          <meshStandardMaterial color={FELT} roughness={0.95} metalness={0.0} />
        </mesh>
      </RigidBody>

      {/* Top felt inside the tile ring. */}
      <FeltSurface />
      <mesh position={[0, 0.0015, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[(BOARD_SIZE - CORNER_SIZE * 2) * 0.42, 48]} />
        <meshBasicMaterial color="#2d8348" transparent opacity={0.10} />
      </mesh>

      {/* Gold trim ring */}
      <mesh position={[0, 0.0008, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[BASE_OUTER / 2, BASE_OUTER / 2 + 0.18, 64]} />
        <meshStandardMaterial color={TRIM_GOLD} metalness={0.7} roughness={0.35} side={THREE.DoubleSide} />
      </mesh>

      {TILES.map((t) => {
        const xform = tileTransform(t.index);
        const glow = glowByTile.get(t.index) ?? null;
        const ownerSocketId = ownership?.[t.index];
        const ownerColor = ownerSocketId ? colorBySocketId[ownerSocketId] : undefined;
        const b = building?.[t.index];
        return (
          <group key={t.index}>
            <TileFace tile={t} glowColor={glow} pulseRef={pulseRef} goPulseRef={goPulseRef} />

            {ownerColor && (
              <OwnerMarker
                x={xform.x} z={xform.z} side={xform.side} width={xform.width} depth={xform.depth}
                color={ownerColor} mortgaged={!!b?.mortgaged}
              />
            )}
            {b && b.houses > 0 && b.houses < 5 && (
              <Houses count={b.houses} side={xform.side} cx={xform.x} cz={xform.z} width={xform.width} depth={xform.depth} />
            )}
            {b && b.houses === 5 && (
              <Hotel side={xform.side} cx={xform.x} cz={xform.z} width={xform.width} depth={xform.depth} />
            )}
            {b?.mortgaged && (
              <MortgagedBadge x={xform.x} z={xform.z} side={xform.side} width={xform.width} depth={xform.depth} />
            )}
          </group>
        );
      })}
    </group>
  );
}

function GlowPulse({ pulseRef }: { pulseRef: React.MutableRefObject<number> }) {
  useFrame(() => {
    pulseRef.current = 0.5 + 0.5 * Math.sin(performance.now() * 0.0028);
  });
  return null;
}

// Phase 20: drives the GO tile pulse — 1.0s decay envelope.
const GO_PULSE_MS = 1000;
function GoPulseDriver({
  pulseRef,
  startedAtRef,
}: {
  pulseRef: React.MutableRefObject<number>;
  startedAtRef: React.MutableRefObject<number>;
}) {
  useFrame(() => {
    const startedAt = startedAtRef.current;
    if (startedAt <= 0) {
      pulseRef.current = 0;
      return;
    }
    const elapsed = performance.now() - startedAt;
    if (elapsed >= GO_PULSE_MS) {
      pulseRef.current = 0;
      startedAtRef.current = 0;
      return;
    }
    // Pulse shape: rapid rise + slow fall, with a high-frequency wobble.
    const k = 1 - elapsed / GO_PULSE_MS;
    const wob = 0.85 + 0.15 * Math.sin(elapsed * 0.04);
    pulseRef.current = Math.max(0, Math.min(1, k * wob));
  });
  return null;
}

function FeltSurface() {
  const tex = useTexture("/art/pattern-felt.png");
  if (tex && tex.wrapS !== undefined) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(2, 2);
    tex.anisotropy = 4;
  }
  return (
    <mesh position={[0, 0.001, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
      <planeGeometry args={[BOARD_SIZE - CORNER_SIZE * 2, BOARD_SIZE - CORNER_SIZE * 2]} />
      <meshStandardMaterial
        map={tex}
        color={FELT}
        roughness={0.85}
        metalness={0.02}
        emissive="#0a3a1c"
        emissiveIntensity={0.03}
      />
    </mesh>
  );
}

void LABEL;
