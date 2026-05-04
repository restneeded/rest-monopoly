// Phase 3 procedural Monopoly board: dark-green felt base + 40 thin tile
// boxes with property color bands and name labels. No textures, no GLTFs.
//
// Phase 4: tweaked shadows — the board only RECEIVES shadows (so tokens and
// dice cast crisp shadows onto it). Tiles themselves don't cast.
//
// Phase 5: optional ownership markers — a small flat colored disc on each
// owned tile, in the owner's player color, sitting on the inner edge of the
// tile (inside the band). Distinguishable from player tokens because:
//   - it's flat (a thin cylinder), not a 3D figurine,
//   - it's centered on the inner edge, not stacked at the tile center.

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
import type { BuildingState, GamePlayer } from "./types";

const TILE_BG = "#f5e8d0";
const FELT = "#0d3a1f";
const LABEL = "#222222";

// Tiles sit on top of the felt board base. Board base spans
// y ∈ [-BOARD_THICKNESS, 0]; tiles sit just above 0.
const TILE_Y = TILE_THICKNESS / 2;

const MARKER_RADIUS = 0.13;
const MARKER_HEIGHT = 0.04;
const MARKER_Y = TILE_THICKNESS + MARKER_HEIGHT / 2 + 0.001;

interface BoardTileProps {
  tile: Tile;
  ownerColor?: string;
  building?: BuildingState;
}

function BoardTile({ tile, ownerColor, building }: BoardTileProps) {
  const { x, z, side, width, depth } = tileTransform(tile.index);
  const band = tileBandColor(tile);

  // The color band lives along the OUTER edge of the tile and is a thin
  // colored sliver, ~25% of the tile's depth.
  const bandPortion = 0.28;
  const bandH = TILE_THICKNESS + 0.005;

  let bandWidth = width;
  let bandDepth = depth * bandPortion;
  let bandX = x;
  let bandZ = z;
  switch (side) {
    case "bottom":
      bandX = x;
      bandZ = z + depth / 2 - bandDepth / 2;
      break;
    case "top":
      bandX = x;
      bandZ = z - depth / 2 + bandDepth / 2;
      break;
    case "left":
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
      break;
  }

  const textRotY = textRotForSide(side);
  const textInner = innerOffset(side, width, depth, bandPortion);

  // Marker position: inner edge of the tile (toward board center).
  const markerOff = innerOffset(side, width, depth, 0.55);
  const markerX = x + markerOff.x;
  const markerZ = z + markerOff.z;

  const labelText = tile.name;
  const labelSize = labelFontSize(side, tile);

  return (
    <group>
      {/* Tile body */}
      <mesh position={[x, TILE_Y, z]} receiveShadow castShadow={false}>
        <boxGeometry args={[width, TILE_THICKNESS, depth]} />
        <meshStandardMaterial color={TILE_BG} roughness={0.85} />
      </mesh>

      {/* Color band */}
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

      {/* Phase 5: ownership marker — a flat colored disc on the inner edge */}
      {ownerColor && (
        <group>
          <mesh position={[markerX, MARKER_Y, markerZ]} castShadow receiveShadow>
            <cylinderGeometry args={[MARKER_RADIUS, MARKER_RADIUS, MARKER_HEIGHT, 24]} />
            <meshStandardMaterial
              color={ownerColor}
              roughness={0.45}
              metalness={0.15}
              opacity={building?.mortgaged ? 0.45 : 1.0}
              transparent={!!building?.mortgaged}
            />
          </mesh>
          {/* Subtle dark inner ring for contrast */}
          <mesh position={[markerX, MARKER_Y + MARKER_HEIGHT / 2 + 0.001, markerZ]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[MARKER_RADIUS * 0.55, MARKER_RADIUS * 0.7, 24]} />
            <meshBasicMaterial color="#000" opacity={0.45} transparent />
          </mesh>
        </group>
      )}

      {/* Phase 7: houses (1-4) or hotel (5). */}
      {building && building.houses > 0 && building.houses < 5 && (
        <Houses count={building.houses} side={side} cx={x} cz={z} width={width} depth={depth} />
      )}
      {building && building.houses === 5 && (
        <Hotel side={side} cx={x} cz={z} width={width} depth={depth} />
      )}

      {/* Phase 7: mortgaged label — a small "MORTGAGED" tag on the tile. */}
      {building?.mortgaged && (
        <Text
          position={[x + textInner.x * 0.4, TILE_Y + TILE_THICKNESS / 2 + 0.02, z + textInner.z * 0.4]}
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

interface HousesProps {
  count: number;
  side: SideKind;
  cx: number;
  cz: number;
  width: number;
  depth: number;
}

const HOUSE_W = 0.15;
const HOUSE_H = 0.18;
const HOUSE_D = 0.15;
const HOTEL_W = 0.3;
const HOTEL_H = 0.3;
const HOTEL_D = 0.25;

/**
 * Houses sit on the inner edge of the tile (toward board center), lined up
 * along the tile's long axis. Side determines which axis is "long".
 */
function Houses({ count, side, cx, cz, width, depth }: HousesProps) {
  const houseY = TILE_THICKNESS + HOUSE_H / 2 + 0.001;
  const inner = innerOffset(side, width, depth, 0.32);
  const baseX = cx + inner.x;
  const baseZ = cz + inner.z;
  // Long axis = the axis perpendicular to the inward direction.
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
          <mesh key={i} position={[px, houseY, pz]} castShadow receiveShadow>
            <boxGeometry args={[HOUSE_W, HOUSE_H, HOUSE_D]} />
            <meshStandardMaterial color="#1fb25a" roughness={0.6} />
          </mesh>
        );
      })}
    </group>
  );
}

interface HotelProps {
  side: SideKind;
  cx: number;
  cz: number;
  width: number;
  depth: number;
}

function Hotel({ side, cx, cz, width, depth }: HotelProps) {
  const hotelY = TILE_THICKNESS + HOTEL_H / 2 + 0.001;
  const inner = innerOffset(side, width, depth, 0.32);
  const px = cx + inner.x;
  const pz = cz + inner.z;
  return (
    <mesh position={[px, hotelY, pz]} castShadow receiveShadow>
      <boxGeometry args={[HOTEL_W, HOTEL_H, HOTEL_D]} />
      <meshStandardMaterial color="#cc2929" roughness={0.5} />
    </mesh>
  );
}

function textRotForSide(side: SideKind): number {
  switch (side) {
    case "bottom":
      return Math.PI;
    case "top":
      return 0;
    case "left":
      return -Math.PI / 2;
    case "right":
      return Math.PI / 2;
    case "corner":
      return Math.PI / 4;
  }
}

function innerOffset(side: SideKind, width: number, depth: number, factor: number) {
  const shift = (Math.min(width, depth) * factor) / 2;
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
  if (tile.name.length > 14) return 0.1;
  return 0.115;
}

interface BoardProps {
  ownership?: Record<number, string>;
  players?: GamePlayer[];
  building?: Record<number, BuildingState>;
}

export function Board({ ownership, players, building }: BoardProps = {}) {
  // Build a quick socketId -> color map so each tile lookup is O(1).
  const colorBySocketId: Record<string, string> = {};
  if (players) for (const p of players) colorBySocketId[p.socketId] = p.color;

  return (
    <group>
      {/* Felt base */}
      <mesh position={[0, -BOARD_THICKNESS / 2, 0]} receiveShadow castShadow={false}>
        <boxGeometry args={[BOARD_SIZE + 0.4, BOARD_THICKNESS, BOARD_SIZE + 0.4]} />
        <meshStandardMaterial color={FELT} roughness={0.95} />
      </mesh>

      {/* Inner felt floor */}
      <mesh position={[0, 0.001, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[BOARD_SIZE - CORNER_SIZE * 2, BOARD_SIZE - CORNER_SIZE * 2]} />
        <meshStandardMaterial color={FELT} roughness={0.95} />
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
