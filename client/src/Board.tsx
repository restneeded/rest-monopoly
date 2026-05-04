// Phase 11 board overhaul (preserved):
//   - Felt base wrapped in <RigidBody type="fixed" colliders="cuboid"> so dice
//     can never fall through. The visible felt is the SAME mesh used for the
//     collider — no more invisible-floor desync.
//   - Cream tile faces with prominent OUTER colored bands.
//   - Each property tile shows its name + price.
//   - Chance / Community Chest / corners get distinct visual treatments.
//   - Railroads/utilities/tax get their own decorations.
//   - Gold trim ring around the board for richer Monopoly feel.
//
// Phase 12 polish:
//   - PER-SIDE text orientation. Bottom side reads naturally from the default
//     camera. Top side rotated 180° so it isn't mirrored. Side text is
//     rotated ±90° so it reads when you tilt your head / orbit to the side.
//     Letter tops on every side point INWARD toward the board center, which
//     also matches the convention of placing the OUTER color band along the
//     outer edge.
//   - INNER-FACING decorations. Each tile's icon (chest lock, train, car
//     bonnet, etc.) is rotated so its "front" points toward the inner edge of
//     the board, instead of always facing +Z.
//   - Long property names use a tighter font + maxWidth so two-word names
//     wrap into two lines instead of overflowing.
//   - Building emergence overshoot bumped (1.3 from 1.1) and dust sparkle
//     count tripled for more visible "pop" on house/hotel placement.

import { Text, Sparkles, useTexture } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { RigidBody } from "@react-three/rapier";
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { easeOutBack, easeInCubic, clamp01 } from "./anim";
import {
  BOARD_SIZE,
  BOARD_THICKNESS,
  CORNER_SIZE,
  TILES,
  TILE_THICKNESS,
  COLOR_GROUP_HEX,
  type SideKind,
  type Tile,
  tileBandColor,
  tileTransform,
} from "./board";
import type { BuildingState, GamePlayer } from "./types";

const TILE_BG = "#f6ecd4";
const FELT = "#1a5e2f";
const TRIM_GOLD = "#d4af37";
const LABEL = "#1a1a1a";
const PRICE_LABEL = "#3a3a3a";

const CHANCE_BG = "#f7941d";
const CC_BG = "#0072bb";
const SYMBOL_GOLD = "#f3d765";

const TILE_Y = TILE_THICKNESS / 2;

const MARKER_RADIUS = 0.13;
const MARKER_HEIGHT = 0.045;
const MARKER_Y = TILE_THICKNESS + MARKER_HEIGHT / 2 + 0.001;

// Property names that are too long for the standard NAME_FONT — use a smaller
// font + 2-line wrap via maxWidth.
const LONG_NAMES = new Set<string>([
  "Mediterranean Ave",
  "Connecticut Ave",
  "St. Charles Place",
  "Pennsylvania RR",
  "St. James Place",
  "Tennessee Ave",
  "Kentucky Ave",
  "Indiana Ave",
  "Illinois Ave",
  "B&O Railroad",
  "Atlantic Ave",
  "Ventnor Ave",
  "Marvin Gardens",
  "Pacific Ave",
  "North Carolina Ave",
  "Pennsylvania Ave",
  "Reading Railroad",
  "Electric Company",
]);

interface BoardTileProps {
  tile: Tile;
  ownerColor?: string;
  building?: BuildingState;
}

function BoardTile({ tile, ownerColor, building }: BoardTileProps) {
  const { x, z, side, width, depth } = tileTransform(tile.index);
  const band = tileBandColor(tile);

  let faceColor = TILE_BG;
  if (tile.kind === "chance") faceColor = CHANCE_BG;
  else if (tile.kind === "community-chest") faceColor = CC_BG;

  const textRotY = textRotForSide(side);
  const innerRotY = innerFacingRotY(side);
  const innerShift = innerOffsetVec(side, width, depth);

  return (
    <group>
      <mesh position={[x, TILE_Y, z]} receiveShadow castShadow={false}>
        <boxGeometry args={[width, TILE_THICKNESS, depth]} />
        <meshStandardMaterial color={faceColor} roughness={0.6} />
      </mesh>

      {band && tile.kind === "property" && (
        <ColorBand x={x} z={z} side={side} width={width} depth={depth} color={band} />
      )}

      {tile.kind === "property" && (
        <PropertyDeco tile={tile} x={x} z={z} side={side} width={width} depth={depth} textRotY={textRotY} innerShift={innerShift} />
      )}
      {tile.kind === "railroad" && (
        <RailroadDeco x={x} z={z} side={side} width={width} depth={depth} textRotY={textRotY} innerRotY={innerRotY} name={tile.name} />
      )}
      {tile.kind === "utility" && (
        <UtilityDeco x={x} z={z} side={side} width={width} depth={depth} textRotY={textRotY} name={tile.name} />
      )}
      {tile.kind === "tax" && (
        <TaxDeco x={x} z={z} side={side} width={width} depth={depth} textRotY={textRotY} name={tile.name} />
      )}
      {tile.kind === "chance" && (
        <ChanceDeco x={x} z={z} side={side} width={width} depth={depth} textRotY={textRotY} />
      )}
      {tile.kind === "community-chest" && (
        <CCDeco x={x} z={z} side={side} width={width} depth={depth} textRotY={textRotY} innerRotY={innerRotY} />
      )}
      {tile.kind === "go" && <GoCorner x={x} z={z} width={width} depth={depth} />}
      {tile.kind === "jail" && <JailCorner x={x} z={z} width={width} depth={depth} />}
      {tile.kind === "free-parking" && <FreeParkingCorner x={x} z={z} width={width} depth={depth} />}
      {tile.kind === "go-to-jail" && <GoToJailCorner x={x} z={z} width={width} depth={depth} />}

      {ownerColor && (
        <OwnerMarker x={x} z={z} side={side} width={width} depth={depth} color={ownerColor} mortgaged={!!building?.mortgaged} />
      )}

      {building && building.houses > 0 && building.houses < 5 && (
        <Houses count={building.houses} side={side} cx={x} cz={z} width={width} depth={depth} />
      )}
      {building && building.houses === 5 && (
        <Hotel side={side} cx={x} cz={z} width={width} depth={depth} />
      )}

      {building?.mortgaged && (
        <Text
          position={[x + innerShift.x * 0.4, TILE_Y + TILE_THICKNESS / 2 + 0.02, z + innerShift.z * 0.4]}
          rotation={[-Math.PI / 2, textRotY, 0]}
          fontSize={0.085}
          color="#aa1111"
          anchorX="center"
          anchorY="middle"
          outlineWidth={0.005}
          outlineColor="#fff"
        >
          MORTGAGED
        </Text>
      )}
    </group>
  );
}

interface ColorBandProps {
  x: number; z: number; side: SideKind; width: number; depth: number; color: string;
}

function ColorBand({ x, z, side, width, depth, color }: ColorBandProps) {
  const bandPortion = 0.30;
  let bw = width;
  let bd = depth * bandPortion;
  let bx = x;
  let bz = z;
  switch (side) {
    case "bottom": bz = z + depth / 2 - bd / 2; break;
    case "top": bz = z - depth / 2 + bd / 2; break;
    case "left":
      bw = width * bandPortion; bd = depth;
      bx = x - width / 2 + bw / 2;
      break;
    case "right":
      bw = width * bandPortion; bd = depth;
      bx = x + width / 2 - bw / 2;
      break;
    case "corner": return null;
  }
  const bandY = TILE_THICKNESS + 0.014;
  return (
    <mesh position={[bx, bandY, bz]} receiveShadow>
      <boxGeometry args={[bw, 0.025, bd]} />
      <meshStandardMaterial color={color} roughness={0.45} metalness={0.05} emissive={color} emissiveIntensity={0.08} />
    </mesh>
  );
}

const NAME_FONT = 0.10;
const NAME_FONT_LONG = 0.082;
const PRICE_FONT = 0.075;
const CORNER_FONT = 0.22;
const TEXT_Y = TILE_THICKNESS + 0.025;

interface DecoCommon {
  x: number; z: number; side: SideKind; width: number; depth: number; textRotY: number;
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

function PropertyDeco({ tile, x, z, side, width, depth, textRotY, innerShift }: DecoCommon & { tile: Tile; innerShift: { x: number; z: number } }) {
  const nameOffset = scaleInner(innerShift, 0.18);
  const priceOffset = scaleInner(innerShift, 0.55);
  // Long names: smaller font + maxWidth tuned to wrap into 2 lines.
  const isLong = LONG_NAMES.has(tile.name);
  const fontSize = isLong ? NAME_FONT_LONG : NAME_FONT;
  // Side tiles are deeper than they are wide (or vice-versa). Use the tile's
  // INNER dimension along the direction of text so wrapping is sensible.
  // For top/bottom: text runs along width (X). For left/right: along depth (Z).
  const horizontal = side === "bottom" || side === "top";
  const innerDim = horizontal ? width : depth;
  const maxW = innerDim * 0.86;
  void side;
  return (
    <group>
      <Text
        position={[x + nameOffset.x, TEXT_Y, z + nameOffset.z]}
        rotation={[-Math.PI / 2, textRotY, 0]}
        fontSize={fontSize}
        color={LABEL}
        anchorX="center"
        anchorY="middle"
        maxWidth={maxW}
        textAlign="center"
        lineHeight={1.0}
      >
        {tile.name}
      </Text>
      {tile.price !== undefined && (
        <Text
          position={[x + priceOffset.x, TEXT_Y, z + priceOffset.z]}
          rotation={[-Math.PI / 2, textRotY, 0]}
          fontSize={PRICE_FONT}
          color={PRICE_LABEL}
          anchorX="center"
          anchorY="middle"
        >
          {`$${tile.price}`}
        </Text>
      )}
    </group>
  );
}

function RailroadDeco({ x, z, side, width, depth, textRotY, innerRotY, name }: DecoCommon & { innerRotY: number; name: string }) {
  const inner = innerOffsetVec(side, width, depth);
  const nameOffset = scaleInner(inner, 0.22);
  const iconOffset = scaleInner(inner, -0.45);
  const isLong = LONG_NAMES.has(name);
  const fontSize = (isLong ? NAME_FONT_LONG : NAME_FONT) * 0.95;
  const horizontal = side === "bottom" || side === "top";
  const innerDim = horizontal ? width : depth;
  const maxW = innerDim * 0.86;
  return (
    <group>
      <Text
        position={[x + nameOffset.x, TEXT_Y, z + nameOffset.z]}
        rotation={[-Math.PI / 2, textRotY, 0]}
        fontSize={fontSize}
        color={LABEL}
        anchorX="center"
        anchorY="middle"
        maxWidth={maxW}
        textAlign="center"
        lineHeight={1.0}
      >
        {name}
      </Text>
      <TrainIcon cx={x + iconOffset.x} cz={z + iconOffset.z} rotY={innerRotY} scale={Math.min(width, depth) * 0.55} />
    </group>
  );
}

function UtilityDeco({ x, z, side, width, depth, textRotY, name }: DecoCommon & { name: string }) {
  const inner = innerOffsetVec(side, width, depth);
  const nameOffset = scaleInner(inner, 0.22);
  const iconOffset = scaleInner(inner, -0.45);
  const isElectric = name.includes("Electric");
  const isLong = LONG_NAMES.has(name);
  const fontSize = isLong ? NAME_FONT_LONG : NAME_FONT;
  const horizontal = side === "bottom" || side === "top";
  const innerDim = horizontal ? width : depth;
  const maxW = innerDim * 0.86;
  return (
    <group>
      <Text
        position={[x + nameOffset.x, TEXT_Y, z + nameOffset.z]}
        rotation={[-Math.PI / 2, textRotY, 0]}
        fontSize={fontSize}
        color={LABEL}
        anchorX="center"
        anchorY="middle"
        maxWidth={maxW}
        textAlign="center"
        lineHeight={1.0}
      >
        {name}
      </Text>
      <UtilityIcon cx={x + iconOffset.x} cz={z + iconOffset.z} scale={Math.min(width, depth) * 0.45} isElectric={isElectric} />
    </group>
  );
}

function TaxDeco({ x, z, side, width, depth, textRotY, name }: DecoCommon & { name: string }) {
  const inner = innerOffsetVec(side, width, depth);
  const nameOffset = scaleInner(inner, 0.22);
  const iconOffset = scaleInner(inner, -0.45);
  return (
    <group>
      <Text
        position={[x + nameOffset.x, TEXT_Y, z + nameOffset.z]}
        rotation={[-Math.PI / 2, textRotY, 0]}
        fontSize={NAME_FONT}
        color={LABEL}
        anchorX="center"
        anchorY="middle"
        maxWidth={Math.max(width, depth) * 0.85}
        textAlign="center"
      >
        {name}
      </Text>
      <Text
        position={[x + iconOffset.x, TEXT_Y, z + iconOffset.z]}
        rotation={[-Math.PI / 2, textRotY, 0]}
        fontSize={NAME_FONT * 1.8}
        color="#1a6f1a"
        anchorX="center"
        anchorY="middle"
      >
        $
      </Text>
    </group>
  );
}

function ChanceDeco({ x, z, side, width, depth, textRotY }: DecoCommon) {
  const inner = innerOffsetVec(side, width, depth);
  const labelOffset = scaleInner(inner, 0.40);
  return (
    <group>
      <Text
        position={[x, TEXT_Y, z]}
        rotation={[-Math.PI / 2, textRotY, 0]}
        fontSize={NAME_FONT * 2.6}
        color={SYMBOL_GOLD}
        anchorX="center"
        anchorY="middle"
        outlineWidth={0.008}
        outlineColor="#5b3304"
      >
        ?
      </Text>
      <Text
        position={[x + labelOffset.x, TEXT_Y, z + labelOffset.z]}
        rotation={[-Math.PI / 2, textRotY, 0]}
        fontSize={NAME_FONT * 0.75}
        color="#fff8e0"
        anchorX="center"
        anchorY="middle"
        outlineWidth={0.004}
        outlineColor="#5b3304"
      >
        CHANCE
      </Text>
    </group>
  );
}

function CCDeco({ x, z, side, width, depth, textRotY, innerRotY }: DecoCommon & { innerRotY: number }) {
  const inner = innerOffsetVec(side, width, depth);
  const labelOffset = scaleInner(inner, 0.40);
  const iconOffset = scaleInner(inner, -0.05);
  return (
    <group>
      <ChestIcon cx={x + iconOffset.x} cz={z + iconOffset.z} rotY={innerRotY} scale={Math.min(width, depth) * 0.55} />
      <Text
        position={[x + labelOffset.x, TEXT_Y, z + labelOffset.z]}
        rotation={[-Math.PI / 2, textRotY, 0]}
        fontSize={NAME_FONT * 0.65}
        color="#fff"
        anchorX="center"
        anchorY="middle"
        outlineWidth={0.004}
        outlineColor="#062a4a"
      >
        COMM. CHEST
      </Text>
    </group>
  );
}

interface CornerProps { x: number; z: number; width: number; depth: number; }

function GoCorner({ x, z }: CornerProps) {
  return (
    <group>
      <Text
        position={[x, TEXT_Y, z + 0.05]}
        rotation={[-Math.PI / 2, Math.PI / 4, 0]}
        fontSize={CORNER_FONT}
        color="#cc2929"
        anchorX="center"
        anchorY="middle"
        outlineWidth={0.012}
        outlineColor="#5b0c0c"
      >
        GO
      </Text>
      <mesh position={[x - 0.25, TEXT_Y, z + 0.45]} rotation={[-Math.PI / 2, 0, Math.PI / 2]}>
        <coneGeometry args={[0.13, 0.32, 3]} />
        <meshStandardMaterial color="#cc2929" emissive="#cc2929" emissiveIntensity={0.15} />
      </mesh>
    </group>
  );
}

function JailCorner({ x, z }: CornerProps) {
  const cellSize = 0.7;
  const cellX = x + 0.30;
  const cellZ = z + 0.30;
  return (
    <group>
      <mesh position={[cellX, TILE_THICKNESS + 0.012, cellZ]} receiveShadow>
        <boxGeometry args={[cellSize, 0.025, cellSize]} />
        <meshStandardMaterial color="#f7941d" roughness={0.5} />
      </mesh>
      {[-0.22, 0, 0.22].map((off) => (
        <mesh key={off} position={[cellX + off, TILE_THICKNESS + 0.10, cellZ]} castShadow>
          <cylinderGeometry args={[0.018, 0.018, 0.20, 8]} />
          <meshStandardMaterial color="#222" metalness={0.7} roughness={0.4} />
        </mesh>
      ))}
      <Text
        position={[cellX, TEXT_Y, cellZ]}
        rotation={[-Math.PI / 2, -Math.PI / 4, 0]}
        fontSize={0.13}
        color="#fff"
        anchorX="center"
        anchorY="middle"
        outlineWidth={0.005}
        outlineColor="#5b3304"
      >
        JAIL
      </Text>
      <Text
        position={[x - 0.42, TEXT_Y, z - 0.42]}
        rotation={[-Math.PI / 2, -Math.PI * 3 / 4, 0]}
        fontSize={0.085}
        color={LABEL}
        anchorX="center"
        anchorY="middle"
      >
        JUST VISITING
      </Text>
    </group>
  );
}

function FreeParkingCorner({ x, z }: CornerProps) {
  return (
    <group>
      <Text
        position={[x, TEXT_Y, z - 0.42]}
        rotation={[-Math.PI / 2, -Math.PI * 3 / 4, 0]}
        fontSize={0.11}
        color="#cc2929"
        anchorX="center"
        anchorY="middle"
        outlineWidth={0.006}
        outlineColor="#3b0a0a"
      >
        FREE PARKING
      </Text>
      <CarIcon cx={x} cz={z + 0.05} rotY={Math.PI / 4} scale={1} />
    </group>
  );
}

function GoToJailCorner({ x, z }: CornerProps) {
  return (
    <group>
      <Text
        position={[x, TEXT_Y, z + 0.30]}
        rotation={[-Math.PI / 2, Math.PI * 3 / 4, 0]}
        fontSize={0.13}
        color="#cc2929"
        anchorX="center"
        anchorY="middle"
        outlineWidth={0.008}
        outlineColor="#3b0a0a"
        maxWidth={1.3}
        textAlign="center"
      >
        GO TO JAIL
      </Text>
      <mesh position={[x - 0.10, TEXT_Y, z - 0.30]} rotation={[-Math.PI / 2, 0, -Math.PI * 3 / 4]}>
        <coneGeometry args={[0.14, 0.34, 3]} />
        <meshStandardMaterial color="#cc2929" />
      </mesh>
    </group>
  );
}

function TrainIcon({ cx, cz, rotY, scale }: { cx: number; cz: number; rotY: number; scale: number }) {
  const s = scale;
  const y = TILE_THICKNESS + 0.05;
  return (
    <group position={[cx, y, cz]} rotation={[0, rotY, 0]}>
      <mesh castShadow>
        <boxGeometry args={[0.7 * s, 0.18 * s, 0.28 * s]} />
        <meshStandardMaterial color="#2c2c2c" roughness={0.5} />
      </mesh>
      <mesh position={[0.18 * s, 0.16 * s, 0]} castShadow>
        <boxGeometry args={[0.30 * s, 0.16 * s, 0.22 * s]} />
        <meshStandardMaterial color="#3a3a3a" roughness={0.5} />
      </mesh>
      <mesh position={[-0.22 * s, 0.18 * s, 0]} castShadow>
        <cylinderGeometry args={[0.05 * s, 0.05 * s, 0.18 * s, 12]} />
        <meshStandardMaterial color="#1a1a1a" />
      </mesh>
    </group>
  );
}

function UtilityIcon({ cx, cz, scale, isElectric }: { cx: number; cz: number; scale: number; isElectric: boolean }) {
  const s = scale;
  const y = TILE_THICKNESS + 0.06;
  if (isElectric) {
    return (
      <group position={[cx, y, cz]}>
        <mesh castShadow>
          <cylinderGeometry args={[0.07 * s, 0.07 * s, 0.06 * s, 12]} />
          <meshStandardMaterial color="#888" metalness={0.7} roughness={0.4} />
        </mesh>
        <mesh position={[0, 0.10 * s, 0]} castShadow>
          <sphereGeometry args={[0.13 * s, 16, 16]} />
          <meshStandardMaterial color="#ffe066" emissive="#ffd23a" emissiveIntensity={0.6} roughness={0.3} />
        </mesh>
      </group>
    );
  }
  return (
    <group position={[cx, y, cz]}>
      <mesh castShadow>
        <sphereGeometry args={[0.13 * s, 16, 16]} />
        <meshStandardMaterial color="#3aa9e0" roughness={0.3} metalness={0.2} />
      </mesh>
    </group>
  );
}

function ChestIcon({ cx, cz, rotY, scale }: { cx: number; cz: number; rotY: number; scale: number }) {
  const s = scale;
  const y = TILE_THICKNESS + 0.06;
  return (
    <group position={[cx, y, cz]} rotation={[0, rotY, 0]}>
      <mesh castShadow>
        <boxGeometry args={[0.40 * s, 0.18 * s, 0.26 * s]} />
        <meshStandardMaterial color="#8b5a2b" roughness={0.7} />
      </mesh>
      <mesh position={[0, 0.13 * s, 0]} castShadow>
        <boxGeometry args={[0.40 * s, 0.10 * s, 0.26 * s]} />
        <meshStandardMaterial color="#a86a35" roughness={0.7} />
      </mesh>
      <mesh position={[0, 0.10 * s, 0.135 * s]} castShadow>
        <boxGeometry args={[0.08 * s, 0.10 * s, 0.04 * s]} />
        <meshStandardMaterial color={TRIM_GOLD} metalness={0.85} roughness={0.25} />
      </mesh>
    </group>
  );
}

function CarIcon({ cx, cz, rotY, scale }: { cx: number; cz: number; rotY?: number; scale: number }) {
  const s = scale;
  const y = TILE_THICKNESS + 0.06;
  return (
    <group position={[cx, y, cz]} rotation={[0, rotY ?? 0, 0]}>
      <mesh castShadow>
        <boxGeometry args={[0.55 * s, 0.10 * s, 0.28 * s]} />
        <meshStandardMaterial color="#cc2929" roughness={0.4} metalness={0.1} />
      </mesh>
      <mesh position={[0, 0.10 * s, 0]} castShadow>
        <boxGeometry args={[0.32 * s, 0.10 * s, 0.24 * s]} />
        <meshStandardMaterial color="#cc2929" roughness={0.4} metalness={0.1} />
      </mesh>
      {[
        [-0.18, 0.14],
        [0.18, 0.14],
        [-0.18, -0.14],
        [0.18, -0.14],
      ].map(([dx, dz], i) => (
        <mesh key={i} position={[dx * s, -0.05 * s, dz * s]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.06 * s, 0.06 * s, 0.05 * s, 14]} />
          <meshStandardMaterial color="#222" />
        </mesh>
      ))}
    </group>
  );
}

interface OwnerMarkerProps {
  x: number; z: number; side: SideKind; width: number; depth: number; color: string; mortgaged: boolean;
}

function OwnerMarker({ x, z, side, width, depth, color, mortgaged }: OwnerMarkerProps) {
  const inner = innerOffsetVec(side, width, depth);
  const off = scaleInner(inner, 0.75);
  const mx = x + off.x;
  const mz = z + off.z;
  return (
    <mesh position={[mx, MARKER_Y, mz]} castShadow receiveShadow>
      <cylinderGeometry args={[MARKER_RADIUS, MARKER_RADIUS, MARKER_HEIGHT, 24]} />
      <meshStandardMaterial color={color} roughness={0.45} metalness={0.15} opacity={mortgaged ? 0.45 : 1.0} transparent={mortgaged} />
    </mesh>
  );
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

interface HotelProps { side: SideKind; cx: number; cz: number; width: number; depth: number; }

function Hotel({ side, cx, cz, width, depth }: HotelProps) {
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
// Phase 12: bigger overshoot than phase 9 (k=1.5 → k=3.0) so houses POP up
// to ~1.30 then settle to 1.0 instead of the meek 1.10 we had before.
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
          // Phase 12: tripled count + bigger spread so the dust is impossible to miss.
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

// PHASE 12: text on each side reads naturally for a viewer on that side.
// "Letter top" after [-π/2, textRotY, 0] points in the direction below.
//   bottom (+Z): textRotY=0   → letter top at -Z (toward inner). Reads from default cam.
//   top    (-Z): textRotY=π   → letter top at +Z (toward inner). Flipped vs bottom so it
//                                doesn't appear backwards from the default camera tilt.
//   left   (-X): textRotY=π/2 → letter top at +X (toward inner). Read by tilting head 90° CCW.
//   right  (+X): textRotY=-π/2 → letter top at -X (toward inner). Read by tilting head 90° CW.
function textRotForSide(side: SideKind): number {
  switch (side) {
    case "bottom": return 0;
    case "top": return Math.PI;
    case "left": return Math.PI / 2;
    case "right": return -Math.PI / 2;
    case "corner": return Math.PI / 4;
  }
}

// PHASE 12: rotation that makes a decoration's "front" (its +Z local axis
// before this rotation) point toward the INNER edge of the board. Used by
// chest lock, train cab direction, car bonnet, etc.
function innerFacingRotY(side: SideKind): number {
  switch (side) {
    case "bottom": return Math.PI;     // +Z → -Z (inner is -Z for bottom side)
    case "top":    return 0;            // +Z stays  (inner is +Z for top side)
    case "left":   return Math.PI / 2;  // +Z → +X (inner is +X for left side)
    case "right":  return -Math.PI / 2; // +Z → -X (inner is -X for right side)
    case "corner": return 0;
  }
}

function scaleInner(inner: { x: number; z: number }, factor: number): { x: number; z: number } {
  return { x: inner.x * factor, z: inner.z * factor };
}

interface BoardProps {
  ownership?: Record<number, string>;
  players?: GamePlayer[];
  building?: Record<number, BuildingState>;
}

const BASE_THICKNESS = 0.30;
const BASE_OUTER = BOARD_SIZE + 0.4;

export function Board({ ownership, players, building }: BoardProps = {}) {
  const colorBySocketId: Record<string, string> = {};
  if (players) for (const p of players) colorBySocketId[p.socketId] = p.color;

  return (
    <group>
      {/* PHYSICS-FIXED FELT BASE — visible mesh IS the collider. */}
      <RigidBody type="fixed" colliders="cuboid" friction={0.9} restitution={0.25}>
        <mesh position={[0, -BASE_THICKNESS / 2, 0]} receiveShadow castShadow={false}>
          <boxGeometry args={[BASE_OUTER, BASE_THICKNESS, BASE_OUTER]} />
          <meshStandardMaterial color={FELT} roughness={0.95} metalness={0.0} />
        </mesh>
      </RigidBody>

      {/* Top felt inside tile ring — Phase 16: real felt texture + sheen */}
      <FeltSurface />
      {/* Phase 16: faint inner glow to lift the centre of the felt */}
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
        const ownerSocketId = ownership?.[t.index];
        const ownerColor = ownerSocketId ? colorBySocketId[ownerSocketId] : undefined;
        const b = building?.[t.index];
        return <BoardTile key={t.index} tile={t} ownerColor={ownerColor} building={b} />;
      })}
    </group>
  );
}



function FeltSurface() {
  // Phase 16: load and tile the real pattern-felt.png so the centre reads as
  // physical cardstock instead of plastic.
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

void COLOR_GROUP_HEX;
void BOARD_THICKNESS;
