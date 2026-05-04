// Phase 3 procedural Monopoly board: dark-green felt base + 40 thin tile
// boxes with property color bands and name labels. No textures, no GLTFs.
//
// Phase 4: tweaked shadows — the board only RECEIVES shadows (so tokens and
// dice cast crisp shadows onto it). Tiles themselves don't cast.

import { Text } from "@react-three/drei";
import {
  BOARD_SIZE,
  BOARD_THICKNESS,
  CORNER_SIZE,
  TILES,
  TILE_THICKNESS,
  type SideKind,
  type Tile,
  tileBandColor,
  tileTransform,
} from "./board";

const TILE_BG = "#f5e8d0";
const FELT = "#0d3a1f";
const LABEL = "#222222";

// Tiles sit on top of the felt board base. Board base spans
// y ∈ [-BOARD_THICKNESS, 0]; tiles sit just above 0.
const TILE_Y = TILE_THICKNESS / 2;

interface BoardTileProps {
  tile: Tile;
}

function BoardTile({ tile }: BoardTileProps) {
  const { x, z, side, width, depth } = tileTransform(tile.index);
  const band = tileBandColor(tile);

  // The color band lives along the OUTER edge of the tile and is a thin
  // colored sliver, ~25% of the tile's depth.
  const bandPortion = 0.28;
  const bandH = TILE_THICKNESS + 0.005; // sit just above the tile to avoid z-fight

  let bandWidth = width;
  let bandDepth = depth * bandPortion;
  let bandX = x;
  let bandZ = z;
  switch (side) {
    case "bottom":
      bandX = x;
      bandZ = z + depth / 2 - bandDepth / 2; // outer = +Z
      break;
    case "top":
      bandX = x;
      bandZ = z - depth / 2 + bandDepth / 2; // outer = -Z
      break;
    case "left":
      // For left tiles the long axis is along Z; band is on the -X side.
      bandWidth = width * bandPortion;
      bandDepth = depth;
      bandX = x - width / 2 + bandWidth / 2;
      bandZ = z;
      break;
    case "right":
      bandWidth = width * bandPortion;
      bandDepth = depth;
      bandX = x + width / 2 - bandWidth / 2;
      bandZ = z;
      break;
    case "corner":
      // Corner tiles get no band.
      break;
  }

  // Text rotation: lay the text flat (-π/2 around X), then rotate around Y
  // so it reads from the side it's on. Convention: text is upright when
  // looking at the board from THAT side (matches a real tabletop board).
  const textRotY = textRotForSide(side);
  // Slight offset toward the inner edge so the property name doesn't overlap the band.
  const textInner = innerOffset(side, width, depth, bandPortion);

  // For corner tiles we just lay text flat with a generic orientation.
  const labelText = tile.name;
  const labelSize = labelFontSize(side, tile);

  return (
    <group>
      {/* Tile body — receives shadows from tokens/dice but doesn't cast its own. */}
      <mesh position={[x, TILE_Y, z]} receiveShadow castShadow={false}>
        <boxGeometry args={[width, TILE_THICKNESS, depth]} />
        <meshStandardMaterial color={TILE_BG} roughness={0.85} />
      </mesh>

      {/* Color band (property/railroad) */}
      {band && (
        <mesh position={[bandX, bandH / 2 + TILE_Y - 0.01, bandZ]} receiveShadow>
          <boxGeometry args={[bandWidth, 0.012, bandDepth]} />
          <meshStandardMaterial color={band} roughness={0.6} />
        </mesh>
      )}

      {/* Label */}
      <Text
        position={[x + textInner.x, TILE_Y + TILE_THICKNESS / 2 + 0.012, z + textInner.z]}
        rotation={[-Math.PI / 2, textRotY, 0]}
        fontSize={labelSize}
        color={LABEL}
        anchorX="center"
        anchorY="middle"
        maxWidth={Math.max(width, depth) * 0.85}
        textAlign="center"
      >
        {labelText}
      </Text>
    </group>
  );
}

function textRotForSide(side: SideKind): number {
  // After rotation.x = -π/2, the text "up" is along world -Z and reading
  // direction is world +X. Rotating around Y aligns it for each side.
  switch (side) {
    case "bottom":
      return Math.PI; // reads from south
    case "top":
      return 0; // reads from north
    case "left":
      return -Math.PI / 2; // reads from west
    case "right":
      return Math.PI / 2; // reads from east
    case "corner":
      return Math.PI / 4; // diagonal-ish; cosmetic
  }
}

function innerOffset(side: SideKind, width: number, depth: number, bandPortion: number) {
  // Push text from center toward the inner edge by a fraction of the depth
  // so it doesn't overlap the band (which is on the outer edge).
  const shift = (Math.min(width, depth) * bandPortion) / 2;
  switch (side) {
    case "bottom":
      return { x: 0, z: -shift };
    case "top":
      return { x: 0, z: shift };
    case "left":
      return { x: shift, z: 0 };
    case "right":
      return { x: -shift, z: 0 };
    case "corner":
      return { x: 0, z: 0 };
  }
}

function labelFontSize(side: SideKind, tile: Tile): number {
  if (side === "corner") return 0.18;
  // Long names get smaller text. We could measure, but a simple length cap is fine.
  if (tile.name.length > 14) return 0.1;
  return 0.115;
}

export function Board() {
  return (
    <group>
      {/* Felt base — receives shadows from tokens/dice, doesn't cast its own. */}
      <mesh position={[0, -BOARD_THICKNESS / 2, 0]} receiveShadow castShadow={false}>
        <boxGeometry args={[BOARD_SIZE + 0.4, BOARD_THICKNESS, BOARD_SIZE + 0.4]} />
        <meshStandardMaterial color={FELT} roughness={0.95} />
      </mesh>

      {/* Optional inner "floor" inside the tile ring — slightly recessed felt. */}
      <mesh position={[0, 0.001, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[BOARD_SIZE - CORNER_SIZE * 2, BOARD_SIZE - CORNER_SIZE * 2]} />
        <meshStandardMaterial color={FELT} roughness={0.95} />
      </mesh>

      {TILES.map((t) => (
        <BoardTile key={t.index} tile={t} />
      ))}
    </group>
  );
}
