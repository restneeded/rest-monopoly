// Phase 18: visible 3D card decks on the inner board, plus the live draw
// animation when the server emits `lastCardDrawn`.
//
// Layout (world coords; +X right, +Y up, +Z toward camera at [0, 11.5, 13]):
//   - The inner play area is the 8x8 square from (-4,-4) to (+4,+4).
//   - Chance deck: bottom-right diagonal area, centered at (1.8, _, 1.8).
//     Slight rotation so it reads as fanned.
//   - Community Chest deck: opposite diagonal at (-1.8, _, -1.8).
//
// Each deck visualizes 16 thin cards stacked vertically. Card size:
//   1.05 wide × 0.025 thick × 0.72 deep.
// Stack runs from y = 0.05 (bottom) to y = 0.45 (top). Slight Z-axis
// rotation per deck — Chance angles toward (-X, +Z) and CC opposite — so
// the player visually associates each deck with its corner.
//
// Discard pile: a smaller stack offset slightly outward from the draw pile.
// When a card returns to "the bottom of the deck", it visually lands on the
// discard pile. We draw a small placeholder discard at all times.
//
// DRAW ANIMATION (when gameState.lastCardDrawn changes):
//   phase 0  Pop up: the top card scales 1 -> 1.08 + lifts +0.10y over 200ms.
//   phase 1  Travel: positions lerps from deck-top to PRESENT_POS over 700ms,
//            simultaneously rotateY 0 -> π so the front face turns to camera.
//   phase 2  Hold: card sits at PRESENT_POS for HOLD_MS (until lastCardDrawn
//            clears OR a max safety timeout).
//   phase 3  Return: card travels back to discard pile (or deck top) over
//            700ms, rotating back to face-down.
//   phase 4  Idle: card hidden, deck stack rendered normally.
//
// TEXTURES:
//   - Front face: the existing /art/card-chance.webp or /art/card-cc.webp
//     (these contain the full card art). WebP-only: TextureLoader can't do
//     image-set() fallbacks, and every browser that runs this WebGL bundle
//     decodes WebP.
//   - Back face: a canvas-drawn back — orange field with big "?" for Chance,
//     blue field with chest icon for Community Chest. Cheap and consistent.

import { useFrame, useLoader } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { LastCardDrawn } from "./types";
import { clamp01, easeOutCubic, easeInOutCubic, lerp, easeOutBack } from "./anim";

const CARD_W = 1.05;
const CARD_H = 0.025;
const CARD_D = 0.72;
const STACK_COUNT = 16;
const STACK_BASE_Y = 0.05;
const STACK_PITCH = 0.024; // each card slightly above the previous

// Deck centers (XZ).
export const CHANCE_POS: [number, number] = [1.85, 1.85];
export const CC_POS: [number, number] = [-1.85, -1.85];

// Slight rotation around the Y axis so the decks face diagonally inward.
const CHANCE_ROT_Y = -Math.PI / 4 + 0.10;
const CC_ROT_Y = Math.PI / 4 - 0.10 + Math.PI;

// Slight Z rotation for visual interest — looks slightly fanned/imperfect.
const CHANCE_ROT_Z = THREE.MathUtils.degToRad(6);
const CC_ROT_Z = THREE.MathUtils.degToRad(-6);

// Discard pile offset (outward along the deck's X axis).
const DISCARD_OFFSET = 0.55;

// Where the drawn card flies to (above the board, facing camera).
// Camera lives at [0, 11.5, 13] looking at origin. Place the card slightly
// in front of GO and elevated so it dominates the view.
const PRESENT_POS = new THREE.Vector3(0, 3.0, 1.2);

// Animation timing (ms).
const POP_MS = 200;
const TRAVEL_MS = 700;
const RETURN_MS = 650;
// Safety: if lastCardDrawn lingers, eventually transition to idle anyway.
const MAX_HOLD_MS = 4500;

type DeckId = "chance" | "cc";

interface DeckSpec {
  id: DeckId;
  /** XZ center on the board surface. */
  pos: [number, number];
  /** Y rotation of the whole deck group. */
  rotY: number;
  /** Z rotation for the slight fan look. */
  rotZ: number;
  /** Path to the front-face image. */
  frontImg: string;
  /** Back styling. */
  backColor: string;
  backAccent: string;
  backSymbol: "?" | "chest";
  backLabel: string;
}

const DECKS: Record<DeckId, DeckSpec> = {
  chance: {
    id: "chance",
    pos: CHANCE_POS,
    rotY: CHANCE_ROT_Y,
    rotZ: CHANCE_ROT_Z,
    frontImg: "/art/card-chance.webp",
    backColor: "#ec6a1f",
    backAccent: "#fff7d8",
    backSymbol: "?",
    backLabel: "CHANCE",
  },
  cc: {
    id: "cc",
    pos: CC_POS,
    rotY: CC_ROT_Y,
    rotZ: CC_ROT_Z,
    frontImg: "/art/card-cc.webp",
    backColor: "#2a6dc6",
    backAccent: "#fff7d8",
    backSymbol: "chest",
    backLabel: "COMMUNITY CHEST",
  },
};

// ---------------------------------------------------------------------------
// Texture builders
// ---------------------------------------------------------------------------

function makeBackTexture(spec: DeckSpec): THREE.CanvasTexture {
  const SIZE = 512;
  const c = document.createElement("canvas");
  c.width = SIZE;
  c.height = Math.round(SIZE * (CARD_D / CARD_W));
  const W = c.width;
  const H = c.height;
  const ctx = c.getContext("2d")!;

  // Background field with subtle gradient.
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, spec.backColor);
  bg.addColorStop(1, shade(spec.backColor, -0.18));
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Decorative inner border.
  ctx.strokeStyle = spec.backAccent;
  ctx.lineWidth = 6;
  ctx.strokeRect(14, 14, W - 28, H - 28);
  ctx.strokeStyle = "rgba(0,0,0,0.25)";
  ctx.lineWidth = 2;
  ctx.strokeRect(20, 20, W - 40, H - 40);

  // Big symbol in center.
  ctx.fillStyle = spec.backAccent;
  if (spec.backSymbol === "?") {
    ctx.font = `bold ${Math.floor(H * 0.7)}px Georgia, serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("?", W / 2, H / 2 + H * 0.05);
  } else {
    // Chest icon — hand-drawn to keep it dependency-free.
    drawChest(ctx, W / 2, H / 2 + 6, H * 0.42, spec.backAccent);
  }

  // Top + bottom label.
  ctx.fillStyle = spec.backAccent;
  ctx.font = `bold ${Math.floor(H * 0.10)}px "Cinzel", "Georgia", serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillText(spec.backLabel, W / 2, 28);
  ctx.textBaseline = "bottom";
  ctx.fillText(spec.backLabel, W / 2, H - 28);

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

function shade(hex: string, amt: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  let r = (n >> 16) & 0xff, g = (n >> 8) & 0xff, b = n & 0xff;
  r = Math.max(0, Math.min(255, Math.round(r * (1 + amt))));
  g = Math.max(0, Math.min(255, Math.round(g * (1 + amt))));
  b = Math.max(0, Math.min(255, Math.round(b * (1 + amt))));
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

function drawChest(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) {
  const w = size * 1.4;
  const h = size;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = color;
  ctx.strokeStyle = "rgba(0,0,0,0.35)";
  ctx.lineWidth = 4;
  // body
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2 + h * 0.15, w, h * 0.85, 6);
  ctx.fill();
  ctx.stroke();
  // lid
  ctx.beginPath();
  ctx.moveTo(-w / 2, -h / 2 + h * 0.15);
  ctx.quadraticCurveTo(0, -h / 2 - h * 0.1, w / 2, -h / 2 + h * 0.15);
  ctx.lineTo(w / 2, -h / 2 + h * 0.30);
  ctx.lineTo(-w / 2, -h / 2 + h * 0.30);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // straps
  ctx.fillStyle = "rgba(0,0,0,0.30)";
  ctx.fillRect(-w * 0.40, -h / 2 + h * 0.05, w * 0.06, h * 0.78);
  ctx.fillRect(w * 0.34, -h / 2 + h * 0.05, w * 0.06, h * 0.78);
  // lock
  ctx.fillStyle = "rgba(0,0,0,0.45)";
  ctx.fillRect(-w * 0.05, -h * 0.08, w * 0.10, h * 0.18);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Card mesh (front + back textures via 6-material array on a thin box).
// ---------------------------------------------------------------------------

interface CardMaterials {
  front: THREE.MeshStandardMaterial;
  back: THREE.MeshStandardMaterial;
  edge: THREE.MeshStandardMaterial;
  /**
   * Returns the per-face material array required by boxGeometry.
   * Box face order is [+X, -X, +Y, -Y, +Z, -Z]. We rotate the card so its
   * +Y face is the front (face-up) and -Y is the back. Edges are sides.
   */
  array(): THREE.Material[];
}

function buildCardMaterials(deckId: DeckId, frontTex: THREE.Texture, backTex: THREE.Texture): CardMaterials {
  const front = new THREE.MeshStandardMaterial({
    map: frontTex,
    roughness: 0.62,
    metalness: 0.04,
    emissive: new THREE.Color(0, 0, 0),
    emissiveIntensity: 0,
  });
  const back = new THREE.MeshStandardMaterial({
    map: backTex,
    roughness: 0.62,
    metalness: 0.04,
  });
  const edgeColor = deckId === "chance" ? "#ce5e1c" : "#234f93";
  const edge = new THREE.MeshStandardMaterial({
    color: edgeColor,
    roughness: 0.7,
    metalness: 0.05,
  });
  const array = (): THREE.Material[] => [edge, edge, front, back, edge, edge];
  return { front, back, edge, array };
}

// ---------------------------------------------------------------------------
// Static deck stack — non-animated cards forming the visual stack.
// ---------------------------------------------------------------------------

interface DeckStackProps {
  spec: DeckSpec;
  /** Number of cards to render on the draw pile. Default STACK_COUNT. */
  count?: number;
  /** Number of cards on the discard pile. Default 3. */
  discardCount?: number;
  /** Front-face texture (loaded). */
  frontTex: THREE.Texture;
  /** Back-face texture. */
  backTex: THREE.Texture;
}

function DeckStack({ spec, count = STACK_COUNT, discardCount = 3, frontTex, backTex }: DeckStackProps) {
  const materials = useMemo(() => buildCardMaterials(spec.id, frontTex, backTex), [spec.id, frontTex, backTex]);
  const matArray = useMemo(() => materials.array(), [materials]);

  const [drawX, drawZ] = spec.pos;

  return (
    <group rotation={[0, spec.rotY, 0]} position={[drawX, 0, drawZ]}>
      {/* Draw pile: face-down (back facing up) so flip to face-up around X. */}
      <group rotation={[Math.PI, 0, spec.rotZ]}>
        {Array.from({ length: count }).map((_, i) => (
          <mesh
            key={`draw-${i}`}
            position={[0, -(STACK_BASE_Y + i * STACK_PITCH), 0]}
            castShadow
            receiveShadow
            material={matArray}
          >
            <boxGeometry args={[CARD_W, CARD_H, CARD_D]} />
          </mesh>
        ))}
      </group>
      {/* Discard pile: smaller, slightly fanned, also face-down. */}
      <group position={[DISCARD_OFFSET, 0, 0]} rotation={[Math.PI, 0, -spec.rotZ * 0.6]}>
        {Array.from({ length: discardCount }).map((_, i) => (
          <mesh
            key={`disc-${i}`}
            position={[0, -(STACK_BASE_Y + i * STACK_PITCH), 0]}
            castShadow
            receiveShadow
            material={matArray}
          >
            <boxGeometry args={[CARD_W, CARD_H, CARD_D]} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

// ---------------------------------------------------------------------------
// FlyingCard — the animated card that flies out of the deck on draw.
// ---------------------------------------------------------------------------

type FlyPhase = "idle" | "pop" | "travel" | "hold" | "return";

interface FlyingCardProps {
  card: LastCardDrawn | null;
  spec: DeckSpec;
  frontTex: THREE.Texture;
  backTex: THREE.Texture;
}

function FlyingCard({ card, spec, frontTex, backTex }: FlyingCardProps) {
  const groupRef = useRef<THREE.Group>(null);
  const materials = useMemo(() => buildCardMaterials(spec.id, frontTex, backTex), [spec.id, frontTex, backTex]);
  const matArray = useMemo(() => materials.array(), [materials]);

  const phaseRef = useRef<{
    phase: FlyPhase;
    startedAt: number;
    seq: number | null;
  }>({ phase: "idle", startedAt: 0, seq: null });

  // When card seq changes, kick a new draw cycle.
  useEffect(() => {
    if (card && card.seq !== phaseRef.current.seq) {
      phaseRef.current = { phase: "pop", startedAt: performance.now(), seq: card.seq };
    } else if (!card && phaseRef.current.phase === "hold") {
      // Card has been acked — start return.
      phaseRef.current = { phase: "return", startedAt: performance.now(), seq: phaseRef.current.seq };
    }
  }, [card]);

  // Deck-top world coordinates (where the card starts/returns to).
  const [drawX, drawZ] = spec.pos;
  const stackTopY = STACK_BASE_Y + (STACK_COUNT - 1) * STACK_PITCH + CARD_H;

  // The drawn card's "rest" position (face-down on the deck top).
  const startPos = useMemo(() => new THREE.Vector3(drawX, stackTopY, drawZ), [drawX, stackTopY, drawZ]);
  // Discard pile position (slightly offset from deck along the deck's local +X).
  const discardPos = useMemo(() => {
    const off = new THREE.Vector3(DISCARD_OFFSET, 0, 0);
    off.applyEuler(new THREE.Euler(0, spec.rotY, 0));
    return new THREE.Vector3(drawX + off.x, stackTopY, drawZ + off.z);
  }, [drawX, drawZ, stackTopY, spec.rotY]);

  // Initial face-down rotation (back up): rotateZ(π) flips Y, but keeps the
  // card label readable from the camera direction. We'll then animate
  // rotateZ from π -> 0 so the FRONT face becomes Y-up. Add the deck's Y
  // rotation to keep visual continuity.
  // NB: we also tilt face slightly toward the camera at presentation time
  // so the player can see the front clearly.

  useFrame(() => {
    const g = groupRef.current;
    if (!g) return;
    const ph = phaseRef.current;
    if (ph.phase === "idle") {
      g.visible = false;
      return;
    }
    g.visible = true;

    const now = performance.now();
    const elapsed = now - ph.startedAt;

    if (ph.phase === "pop") {
      const t = clamp01(elapsed / POP_MS);
      // Slight pop up + scale overshoot (1.0 -> 1.08).
      const e = easeOutBack(t, 2.5);
      const yOff = lerp(0, 0.18, e);
      const scale = lerp(1.0, 1.08, e);
      g.position.set(startPos.x, startPos.y + yOff, startPos.z);
      g.rotation.set(Math.PI, spec.rotY, spec.rotZ); // still face-down
      g.scale.setScalar(scale);
      if (t >= 1) {
        ph.phase = "travel";
        ph.startedAt = now;
      }
      return;
    }

    if (ph.phase === "travel") {
      const t = clamp01(elapsed / TRAVEL_MS);
      const e = easeInOutCubic(t);
      // Position lerp from start (with pop offset) to PRESENT_POS.
      const fromY = startPos.y + 0.18;
      g.position.set(
        lerp(startPos.x, PRESENT_POS.x, e),
        // Arc upward through the middle so the card "flies" rather than
        // sliding. Add a parabolic hump.
        lerp(fromY, PRESENT_POS.y, e) + Math.sin(t * Math.PI) * 0.6,
        lerp(startPos.z, PRESENT_POS.z, e),
      );
      // Rotate from face-down (Z=π) to face-up (Z=0). Also rotate Y from
      // deck.rotY to 0 so it ends square to the camera.
      const zRot = lerp(Math.PI, 0, e);
      const yRot = lerp(spec.rotY, 0, e);
      // Tilt slightly toward camera (camera at +Y +Z) so the front catches light.
      const xRot = lerp(0, -Math.PI / 9, e);
      g.rotation.set(xRot, yRot, zRot);
      g.scale.setScalar(lerp(1.08, 1.0, e));
      if (t >= 1) {
        ph.phase = "hold";
        ph.startedAt = now;
      }
      return;
    }

    if (ph.phase === "hold") {
      g.position.copy(PRESENT_POS);
      g.rotation.set(-Math.PI / 9, 0, 0);
      g.scale.setScalar(1.0);
      // Subtle bob during hold.
      const bob = Math.sin(elapsed / 320) * 0.025;
      g.position.y += bob;
      // Safety: if hold goes too long without ack, force return.
      if (elapsed > MAX_HOLD_MS) {
        ph.phase = "return";
        ph.startedAt = now;
      }
      return;
    }

    if (ph.phase === "return") {
      const t = clamp01(elapsed / RETURN_MS);
      const e = easeOutCubic(t);
      g.position.set(
        lerp(PRESENT_POS.x, discardPos.x, e),
        lerp(PRESENT_POS.y, discardPos.y, e) + Math.sin(t * Math.PI) * 0.4,
        lerp(PRESENT_POS.z, discardPos.z, e),
      );
      const zRot = lerp(0, Math.PI, e);
      const yRot = lerp(0, spec.rotY, e);
      const xRot = lerp(-Math.PI / 9, 0, e);
      g.rotation.set(xRot, yRot, zRot);
      if (t >= 1) {
        ph.phase = "idle";
      }
      return;
    }
  });

  // The mesh itself is just a thin box; the group handles all transforms.
  return (
    <group ref={groupRef} visible={false}>
      <mesh castShadow receiveShadow material={matArray}>
        <boxGeometry args={[CARD_W, CARD_H, CARD_D]} />
      </mesh>
    </group>
  );
}

// ---------------------------------------------------------------------------
// CardDecks — top-level component that renders both decks + flying cards.
// ---------------------------------------------------------------------------

interface CardDecksProps {
  lastCardDrawn: LastCardDrawn | null;
  /** True iff the showing-card phase is active in the gameState. */
  showingCard: boolean;
}

export function CardDecks({ lastCardDrawn, showingCard }: CardDecksProps) {
  // Load front textures (Three.js TextureLoader).
  const [chanceFront, ccFront] = useLoader(THREE.TextureLoader, [
    DECKS.chance.frontImg,
    DECKS.cc.frontImg,
  ]);

  // Configure both fronts for sRGB display.
  useEffect(() => {
    for (const t of [chanceFront, ccFront]) {
      if (t) {
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = 4;
        t.needsUpdate = true;
      }
    }
  }, [chanceFront, ccFront]);

  const chanceBack = useMemo(() => makeBackTexture(DECKS.chance), []);
  const ccBack = useMemo(() => makeBackTexture(DECKS.cc), []);

  // While a card is being drawn from a particular deck, hide its top card so
  // visually the deck "lost" one. After return phase finishes, the discard
  // pile grows by one — but to keep things simple and visually stable, we
  // just always render full stacks; the flying card is a separate animated
  // object on top.

  // The flying card's lifecycle is gated by `lastCardDrawn`:
  //   - non-null + showingCard -> animate (pop -> travel -> hold)
  //   - null OR turnPhase changes -> trigger return
  // We pass the relevant card to each deck's FlyingCard; only the matching
  // deck has a non-null card at any time.
  const chanceCard = lastCardDrawn?.deck === "chance" && showingCard ? lastCardDrawn : null;
  const ccCard = lastCardDrawn?.deck === "cc" && showingCard ? lastCardDrawn : null;

  return (
    <group>
      <DeckStack spec={DECKS.chance} frontTex={chanceFront} backTex={chanceBack} />
      <DeckStack spec={DECKS.cc} frontTex={ccFront} backTex={ccBack} />
      <FlyingCard card={chanceCard} spec={DECKS.chance} frontTex={chanceFront} backTex={chanceBack} />
      <FlyingCard card={ccCard} spec={DECKS.cc} frontTex={ccFront} backTex={ccBack} />
    </group>
  );
}

// Hook for any caller that wants to know the rough timing of one full card
// cycle (used to gate the 2D HUD overlay so it stays visible the whole time).
export const CARD_CYCLE_MS = POP_MS + TRAVEL_MS + 1800; // pop + travel + ~hold
