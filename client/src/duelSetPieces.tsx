// Phase 59: Rent Gulag — Soviet-industrial set dressing.
//
// Everything that makes the arena read as a prison yard rather than five grey
// boxes: the textured concrete shell (floor/walls/coping), corner guard-tower
// floodlights with volumetric amber beam cones, a chain-link + razor-wire
// perimeter, rusted oil-drum clusters + steel shipping crates on the cover
// blocks, a sandbagged central bunker, and scattered floor debris.
//
// CONTRACT: the floor plane, the perimeter bound, and the cover/platform AABBs
// come straight from `duelArena` (which derives them 1:1 from the sim), so the
// collision-relevant geometry is unchanged — props only DRESS those footprints.
// Materials are procedural (duelTextures) and built ONCE per tier. Tier-gated:
//   low    → flat unlit shell, no fence/cones/scatter (cheapest)
//   medium → textured shell + drums/crates + chain-link + amber cones
//   high   → + razor wire + ground scatter + puddles + denser cones
//
// Imports three/r3f + duelTextures — lives on the lazy duel chunk (via DuelScene).

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { ArenaSpec, AABB } from "./duel-sim";
import type { GfxTier } from "./perf";
import {
  ARENA_PALETTE,
  WALL_HEIGHT,
  floorBox,
  wallBoxes,
  wallCapBoxes,
  coverBox,
  coverKind,
  towerDescs,
  fenceRuns,
  type BoxDesc,
} from "./duelArena";
import { concreteMaps, groundMaps, rustedSteelMaps, withRepeat } from "./duelTextures";

// ─────────────────────────────────────────────────────────────────────────────
// SEEDED RNG (stable prop scatter — same yard every duel)
// ─────────────────────────────────────────────────────────────────────────────
function rngFrom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// CHAIN-LINK ALPHA — a tileable diamond-mesh alpha map (white wire, clear holes).
// Cached at module scope. Used as an alphaMap on the galvanised fence planes.
// ─────────────────────────────────────────────────────────────────────────────
let _chainLink: THREE.Texture | null = null;
function chainLinkAlpha(): THREE.Texture {
  if (_chainLink) return _chainLink;
  const size = 128;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#000"; // transparent (holes)
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = "#fff"; // opaque wire
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  const step = size / 4;
  // Diagonals both ways → diamond chain-link.
  for (let i = -size; i < size * 2; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + size, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(i + size, 0);
    ctx.lineTo(i, size);
    ctx.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.NoColorSpace;
  _chainLink = t;
  return t;
}

// ─────────────────────────────────────────────────────────────────────────────
// HAZARD STRIPES — diagonal yellow/black warning paint. The single cheapest
// "Soviet-industrial" read; painted onto worn floor strips at the spawn lines.
// ─────────────────────────────────────────────────────────────────────────────
let _hazard: THREE.Texture | null = null;
function hazardStripes(): THREE.Texture {
  if (_hazard) return _hazard;
  const w = 128;
  const h = 32;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#b8922f"; // faded industrial yellow
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#15140f"; // near-black
  const sw = 16;
  for (let x = -h; x < w + h; x += sw * 2) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + h, h);
    ctx.lineTo(x + h + sw, h);
    ctx.lineTo(x + sw, 0);
    ctx.closePath();
    ctx.fill();
  }
  // Scuff it so it reads as worn paint, not a sticker.
  ctx.globalAlpha = 0.22;
  for (let i = 0; i < 60; i++) {
    ctx.fillStyle = i % 2 ? "#000" : "#3a3320";
    const sx = Math.floor(((i * 53) % w));
    const sy = Math.floor(((i * 29) % h));
    ctx.fillRect(sx, sy, 3, 2);
  }
  ctx.globalAlpha = 1;
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  _hazard = t;
  return t;
}

// ─────────────────────────────────────────────────────────────────────────────
// MATERIALS — built once per tier, shared across every mesh.
// ─────────────────────────────────────────────────────────────────────────────
export interface DuelMats {
  floor: THREE.Material;
  wall: THREE.Material;
  coping: THREE.Material;
  drum: THREE.Material;
  crate: THREE.Material;
  steel: THREE.Material;
  lampHousing: THREE.Material;
  lamp: THREE.Material; // emissive bulb
  fence: THREE.Material | null; // null on low
  sandbag: THREE.Material;
  tier: GfxTier;
}

function basic(color: string): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ color });
}

export function useDuelMaterials(tier: GfxTier): DuelMats {
  const mats = useMemo<DuelMats>(() => {
    // Sodium-vapor lamps read hottest at the core: a near-white amber for the
    // bulb face/glow, while the cones + spotlights stay the deeper floodAmber.
    const lampMat = new THREE.MeshBasicMaterial({
      color: "#ffe6b0",
      toneMapped: false,
    });

    if (tier === "low") {
      return {
        floor: basic(ARENA_PALETTE.floorDark),
        wall: basic(ARENA_PALETTE.wallBase),
        coping: basic(ARENA_PALETTE.trim),
        drum: basic(ARENA_PALETTE.drumRust),
        crate: basic(ARENA_PALETTE.cratePaint),
        steel: basic(ARENA_PALETTE.steel),
        lampHousing: basic(ARENA_PALETTE.hazard),
        lamp: lampMat,
        fence: null,
        sandbag: basic("#6f6a55"),
        tier,
      };
    }

    // Procedural PBR (medium/high).
    const floorSrc = groundMaps({ base: ARENA_PALETTE.floorBase, dark: ARENA_PALETTE.floorDark, stain: ARENA_PALETTE.floorStain });
    const wallSrc = concreteMaps({ base: ARENA_PALETTE.wallBase, dark: ARENA_PALETTE.wallDark, stain: ARENA_PALETTE.wallStain });
    const drumSrc = rustedSteelMaps({ paint: ARENA_PALETTE.drumPaint, rust: ARENA_PALETTE.drumRust, rustDark: ARENA_PALETTE.drumRustDark });
    const crateSrc = rustedSteelMaps({ paint: ARENA_PALETTE.cratePaint, rust: ARENA_PALETTE.crateRust, rustDark: ARENA_PALETTE.crateRustDark });

    const floorM = withRepeat(floorSrc, 6, 6);
    const wallM = withRepeat(wallSrc, 5, 1.5);
    const drumM = withRepeat(drumSrc, 1, 1);
    const crateM = withRepeat(crateSrc, 1.5, 1.5);

    const floor = new THREE.MeshStandardMaterial({
      map: floorM.map,
      normalMap: floorM.normalMap,
      roughnessMap: floorM.roughnessMap,
      metalness: 0.05,
      roughness: 1,
      envMapIntensity: 0.35,
      normalScale: new THREE.Vector2(0.7, 0.7),
    });
    const wall = new THREE.MeshStandardMaterial({
      map: wallM.map,
      normalMap: wallM.normalMap,
      roughnessMap: wallM.roughnessMap,
      metalness: 0.02,
      roughness: 1,
      envMapIntensity: 0.3,
      normalScale: new THREE.Vector2(0.8, 0.8),
    });
    const coping = new THREE.MeshStandardMaterial({ color: ARENA_PALETTE.trim, metalness: 0.1, roughness: 0.8, envMapIntensity: 0.4 });
    const drum = new THREE.MeshStandardMaterial({
      map: drumM.map,
      normalMap: drumM.normalMap,
      roughnessMap: drumM.roughnessMap,
      // Rust dominates the surface, so keep metalness low (uniform high metalness
      // with no metalnessMap reads like solid steel under the floods); the bright
      // steel rims carry the metallic pop.
      metalness: 0.2,
      roughness: 1,
      envMapIntensity: 0.6,
      normalScale: new THREE.Vector2(0.6, 0.6),
    });
    const crate = new THREE.MeshStandardMaterial({
      map: crateM.map,
      normalMap: crateM.normalMap,
      roughnessMap: crateM.roughnessMap,
      metalness: 0.2,
      roughness: 1,
      envMapIntensity: 0.6,
      normalScale: new THREE.Vector2(0.6, 0.6),
    });
    const steel = new THREE.MeshStandardMaterial({ color: ARENA_PALETTE.steel, metalness: 0.7, roughness: 0.55, envMapIntensity: 1.0 });
    const lampHousing = new THREE.MeshStandardMaterial({ color: ARENA_PALETTE.hazard, metalness: 0.4, roughness: 0.6, envMapIntensity: 0.5 });
    const sandbag = new THREE.MeshStandardMaterial({ color: "#6f6a55", metalness: 0.0, roughness: 0.95, envMapIntensity: 0.15 });

    const fence = new THREE.MeshStandardMaterial({
      color: ARENA_PALETTE.fence,
      metalness: 0.8,
      roughness: 0.5,
      envMapIntensity: 1.2,
      alphaMap: chainLinkAlpha(),
      transparent: true,
      alphaTest: 0.35,
      side: THREE.DoubleSide,
    });

    return { floor, wall, coping, drum, crate, steel, lampHousing, lamp: lampMat, fence, sandbag, tier };
  }, [tier]);

  // PER-DUEL LEAK FIX: DuelScene fully unmounts when a duel ends, so without this
  // every duel orphans a fresh set of ~10 Materials + their per-mount texture
  // CLONES on the GPU. Dispose them on unmount / tier-change. We dispose each
  // material plus its map/normalMap/roughnessMap (those are withRepeat CLONES,
  // safe to free) — but NOT alphaMap (the fence base shares the module-cached
  // chain-link singleton; its per-segment clones are freed in FenceSegment), and
  // NOT the base SurfaceMaps sources (module-cached + shared across duels).
  useEffect(() => {
    return () => {
      const entries = Object.entries(mats) as Array<[string, unknown]>;
      for (const [key, val] of entries) {
        if (key === "tier" || !val) continue;
        const m = val as THREE.Material & {
          map?: THREE.Texture | null;
          normalMap?: THREE.Texture | null;
          roughnessMap?: THREE.Texture | null;
        };
        if (typeof m.dispose !== "function") continue;
        m.map?.dispose();
        m.normalMap?.dispose();
        m.roughnessMap?.dispose();
        m.dispose();
      }
    };
  }, [mats]);

  return mats;
}

// ─────────────────────────────────────────────────────────────────────────────
// SMALL HELPERS
// ─────────────────────────────────────────────────────────────────────────────
function MeshBox({ desc, material, cast = true, receive = true, tier }: { desc: BoxDesc; material: THREE.Material; cast?: boolean; receive?: boolean; tier: GfxTier }) {
  const shadows = tier !== "low";
  return (
    <mesh position={desc.pos} material={material} castShadow={shadows && cast} receiveShadow={shadows && receive}>
      <boxGeometry args={desc.size} />
    </mesh>
  );
}

/** A volumetric amber light beam from a lamp down to the arena floor — an
 *  open additive cone aligned lamp→target, widening at the floor. Fakes a god-ray
 *  with no postFX. */
function BeamCone({ from, to, radius, opacity }: { from: [number, number, number]; to: [number, number, number]; radius: number; opacity: number }) {
  const { position, quaternion, height } = useMemo(() => {
    const a = new THREE.Vector3(...from);
    const b = new THREE.Vector3(...to);
    const dir = new THREE.Vector3().subVectors(a, b); // base(floor)→apex(lamp) = +Y local
    const h = dir.length();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
    return { position: mid.toArray() as [number, number, number], quaternion: q, height: h };
  }, [from, to]);
  return (
    <mesh position={position} quaternion={quaternion}>
      <coneGeometry args={[radius, height, 24, 1, true]} />
      <meshBasicMaterial
        color={ARENA_PALETTE.floodAmber}
        transparent
        opacity={opacity}
        depthWrite={false}
        side={THREE.DoubleSide}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
      />
    </mesh>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// GUARD TOWER + FLOODLIGHT — pole, braced lattice, hazard housing, emissive lamp,
// and the volumetric beam. The actual SpotLight lives in duelLighting at the same
// towerDescs position, so light + geometry line up.
// ─────────────────────────────────────────────────────────────────────────────
function GuardTower({ x, z, height, mats, tier }: { x: number; z: number; height: number; mats: DuelMats; tier: GfxTier }) {
  // Lamp head sits at the top, nudged toward centre so the housing overhangs the
  // yard. Aim the housing at the centre.
  const headY = height;
  const aim = useMemo(() => Math.atan2(-x, -z), [x, z]); // yaw toward origin
  return (
    <group position={[x, 0, z]}>
      {/* Main steel post (thin — no shadow). */}
      <mesh position={[0, headY / 2, 0]} material={mats.steel}>
        <cylinderGeometry args={[0.16, 0.22, headY, 8]} />
      </mesh>
      {/* A couple of diagonal braces for a lattice read. */}
      <mesh position={[0.0, headY * 0.45, 0.0]} rotation={[0, aim, 0.5]} material={mats.steel}>
        <boxGeometry args={[0.07, headY * 0.7, 0.07]} />
      </mesh>
      <mesh position={[0.0, headY * 0.45, 0.0]} rotation={[0, aim, -0.5]} material={mats.steel}>
        <boxGeometry args={[0.07, headY * 0.7, 0.07]} />
      </mesh>
      {/* Lamp arm reaching toward centre. */}
      <group position={[0, headY, 0]} rotation={[0, aim, 0]}>
        <mesh position={[0, 0, -0.5]} material={mats.steel}>
          <boxGeometry args={[0.08, 0.08, 1.0]} />
        </mesh>
        {/* Housing (hazard) tilted down toward the yard. */}
        <group position={[0, -0.05, -1.0]} rotation={[0.7, 0, 0]}>
          <mesh material={mats.lampHousing}>
            <boxGeometry args={[0.7, 0.4, 0.3]} />
          </mesh>
          {/* Emissive lamp face. */}
          <mesh position={[0, 0, -0.16]} material={mats.lamp}>
            <boxGeometry args={[0.55, 0.28, 0.04]} />
          </mesh>
          {/* A tight hot glow sprite at the bulb. On med/high the composer's bloom
              defines the halo, so the baked sprite is dialed down to ~0.28 (it
              would otherwise double-glow); low has no composer so keeps 0.5. */}
          <mesh position={[0, 0, -0.2]}>
            <sphereGeometry args={[0.22, 10, 8]} />
            <meshBasicMaterial color="#ffe6b0" transparent opacity={tier === "low" ? 0.5 : 0.28} depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
          </mesh>
        </group>
      </group>
      {/* Volumetric beam to the TRUE arena centre so the four cones cross over
          the bunker as god-rays and agree with the spotlight (which targets the
          world origin). The tower group is at [x,0,z], so local [-x,-z] = world
          (0,0). (med/high only). */}
      {tier !== "low" && (
        <BeamCone
          from={[0, headY - 0.4, 0]}
          to={[-x, 0.15, -z]}
          radius={tier === "high" ? 3.4 : 2.9}
          opacity={tier === "high" ? 0.1 : 0.077}
        />
      )}
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// PERIMETER FENCE — chain-link plane on the coping + razor-wire coil (high).
// ─────────────────────────────────────────────────────────────────────────────
function FenceSegment({ run, mats, tier }: { run: ReturnType<typeof fenceRuns>[number]; mats: DuelMats; tier: GfxTier }) {
  const FENCE_H = 1.4;
  const rotY = run.horizontal ? 0 : Math.PI / 2;
  // Tile the chain-link: ~1 diamond per 0.5m.
  const repX = Math.max(2, Math.round(run.length / 1.2));
  // Hook called unconditionally (Rules of Hooks); returns null if no fence mat.
  const fenceMat = useMemo(() => {
    const base = mats.fence;
    if (!base) return null;
    const m = base.clone() as THREE.MeshStandardMaterial;
    if (m.alphaMap) {
      m.alphaMap = m.alphaMap.clone();
      m.alphaMap.wrapS = m.alphaMap.wrapT = THREE.RepeatWrapping;
      m.alphaMap.repeat.set(repX, 2);
      m.alphaMap.needsUpdate = true;
    }
    return m;
  }, [mats.fence, repX]);

  // Dispose this segment's cloned material + cloned alphaMap on unmount (the base
  // chain-link singleton stays; only the per-segment clones are freed).
  useEffect(() => {
    return () => {
      if (fenceMat) {
        const am = fenceMat.alphaMap as THREE.Texture | null;
        if (am) am.dispose();
        fenceMat.dispose();
      }
    };
  }, [fenceMat]);

  if (!fenceMat) return null;

  return (
    <group position={[run.pos[0], run.pos[1] + FENCE_H / 2, run.pos[2]]} rotation={[0, rotY, 0]}>
      <mesh material={fenceMat}>
        <planeGeometry args={[run.length, FENCE_H]} />
      </mesh>
      {/* Razor wire: a row of small galvanised rings along the top (high only). */}
      {tier === "high" && (
        <group position={[0, FENCE_H / 2 + 0.12, 0]}>
          {Array.from({ length: Math.max(3, Math.round(run.length / 2)) }).map((_, i, arr) => {
            const t = arr.length > 1 ? i / (arr.length - 1) : 0.5;
            const px = (t - 0.5) * run.length;
            return (
              <mesh key={i} position={[px, 0, 0]} rotation={[0, 0, Math.PI / 2]} material={mats.steel}>
                <torusGeometry args={[0.16, 0.03, 6, 10]} />
              </mesh>
            );
          })}
        </group>
      )}
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// COVER PROPS — drums / crate / bunker, each dressing one cover AABB footprint.
// ─────────────────────────────────────────────────────────────────────────────
function OilDrums({ box, mats, tier, seed }: { box: AABB; mats: DuelMats; tier: GfxTier; seed: number }) {
  const rng = useMemo(() => rngFrom(seed), [seed]);
  const drums = useMemo(() => {
    const n = tier === "low" ? 3 : 4;
    const r = 0.34;
    const h = 1.12;
    const out: Array<{ pos: [number, number, number]; rot: number; tipped: boolean }> = [];
    for (let i = 0; i < n; i++) {
      const ox = (rng() - 0.5) * (box.hx * 1.1);
      const oz = (rng() - 0.5) * (box.hz * 1.1);
      const tipped = i === n - 1 && rng() > 0.5;
      out.push({ pos: [box.cx + ox, tipped ? r : h / 2, box.cz + oz], rot: rng() * Math.PI, tipped });
    }
    return { out, r, h };
  }, [box, tier, rng]);
  const shadows = tier !== "low";
  return (
    <group>
      {drums.out.map((d, i) => (
        <group key={i} position={d.pos} rotation={d.tipped ? [Math.PI / 2, d.rot, 0] : [0, d.rot, 0]}>
          <mesh material={mats.drum} castShadow={shadows} receiveShadow={shadows}>
            <cylinderGeometry args={[drums.r, drums.r, drums.h, 14]} />
          </mesh>
          {/* Top + bottom rim rings. */}
          {tier !== "low" && (
            <>
              <mesh position={[0, drums.h / 2 - 0.04, 0]} material={mats.steel}>
                <torusGeometry args={[drums.r, 0.035, 6, 16]} />
              </mesh>
              <mesh position={[0, -drums.h / 2 + 0.04, 0]} material={mats.steel}>
                <torusGeometry args={[drums.r, 0.035, 6, 16]} />
              </mesh>
            </>
          )}
        </group>
      ))}
    </group>
  );
}

function CentralBunker({ box, mats, tier }: { box: AABB; mats: DuelMats; tier: GfxTier }) {
  const desc = coverBox(box); // real platform height (top = 1.1)
  const shadows = tier !== "low";
  const top = box.top;
  // Sandbag ring around the platform top edge.
  const bags = useMemo(() => {
    if (tier === "low") return [];
    const out: Array<[number, number]> = [];
    const ex = box.hx;
    const ez = box.hz;
    const per = 4;
    for (let i = 0; i <= per; i++) {
      const tx = -ex + (2 * ex * i) / per;
      out.push([tx, ez], [tx, -ez]);
      out.push([ex, -ez + (2 * ez * i) / per], [-ex, -ez + (2 * ez * i) / per]);
    }
    return out;
  }, [box, tier]);
  return (
    <group position={[box.cx, 0, box.cz]}>
      {/* Concrete platform block. */}
      <mesh position={[0, desc.size[1] / 2, 0]} material={mats.coping} castShadow={shadows} receiveShadow={shadows}>
        <boxGeometry args={desc.size} />
      </mesh>
      {/* Sandbags ringing the top edge. */}
      {bags.map(([bx, bz], i) => (
        <mesh key={i} position={[bx, top + 0.12, bz]} rotation={[0, (i % 3) * 0.3, 0]} material={mats.sandbag}>
          <capsuleGeometry args={[0.16, 0.3, 3, 6]} />
        </mesh>
      ))}
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// GROUND SCATTER — debris, a tire, rubble, puddles. Cosmetic, kept clear of the
// spawns + centre. Medium = light; high = full. Seeded so it's stable.
// ─────────────────────────────────────────────────────────────────────────────
function GroundScatter({ arena, mats, tier }: { arena: ArenaSpec; mats: DuelMats; tier: GfxTier }) {
  const items = useMemo(() => {
    const rng = rngFrom(0xbada55);
    const half = arena.half;
    const n = tier === "high" ? 14 : 8;
    const out: Array<{ kind: "rubble" | "tire" | "puddle"; pos: [number, number, number]; s: number; rot: number }> = [];
    let tries = 0;
    while (out.length < n && tries < 200) {
      tries++;
      const x = (rng() - 0.5) * (half * 1.7);
      const z = (rng() - 0.5) * (half * 1.7);
      // Keep clear of spawns (0, ±10.5), centre, and the cover blocks.
      if (Math.hypot(x, z) < 2.2) continue;
      if (Math.abs(x) < 1.6 && Math.abs(Math.abs(z) - (half - 1.5)) < 2.0) continue;
      let nearCover = false;
      for (const c of arena.cover) if (Math.abs(x - c.cx) < c.hx + 1 && Math.abs(z - c.cz) < c.hz + 1) nearCover = true;
      if (nearCover) continue;
      const roll = rng();
      const kind = roll < 0.45 ? "rubble" : roll < 0.7 ? "tire" : "puddle";
      out.push({ kind, pos: [x, 0, z], s: 0.6 + rng() * 0.8, rot: rng() * Math.PI });
    }
    return out;
  }, [arena, tier]);

  return (
    <group>
      {items.map((it, i) => {
        if (it.kind === "puddle") {
          return (
            <mesh key={i} position={[it.pos[0], 0.04, it.pos[2]]} rotation={[-Math.PI / 2, 0, it.rot]} renderOrder={2}>
              <circleGeometry args={[it.s * 0.9, 18]} />
              {/* depthWrite off + lifted off the floor + renderOrder so the wet
                  glossy disc sorts over the concrete instead of z-fighting it. */}
              <meshStandardMaterial color="#0c1014" metalness={0.0} roughness={0.08} transparent opacity={0.92} depthWrite={false} />
            </mesh>
          );
        }
        if (it.kind === "tire") {
          return (
            <mesh key={i} position={[it.pos[0], 0.18, it.pos[2]]} rotation={[Math.PI / 2, 0, it.rot]} material={mats.steel}>
              <torusGeometry args={[0.32 * it.s, 0.13 * it.s, 8, 16]} />
            </mesh>
          );
        }
        // rubble: a low cluster of angular chunks (decorative — never casts a shadow).
        return (
          <group key={i} position={it.pos} rotation={[0, it.rot, 0]}>
            <mesh position={[0, 0.12 * it.s, 0]} material={mats.coping}>
              <icosahedronGeometry args={[0.28 * it.s, 0]} />
            </mesh>
            <mesh position={[0.25 * it.s, 0.07 * it.s, 0.1 * it.s]} material={mats.coping}>
              <icosahedronGeometry args={[0.16 * it.s, 0]} />
            </mesh>
          </group>
        );
      })}
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// HAZARD LINES — worn yellow/black warning strips painted on the floor across
// each spawn line. Thin raised boxes (not coplanar decals) so they never z-fight.
// ─────────────────────────────────────────────────────────────────────────────
function HazardLines({ arena, tier }: { arena: ArenaSpec; tier: GfxTier }) {
  const w = arena.half;
  const mat = useMemo(() => {
    const tex = hazardStripes().clone();
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(Math.max(4, Math.round(w / 1.2)), 1);
    tex.needsUpdate = true;
    return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85, metalness: 0.0 });
  }, [w]);
  useEffect(() => {
    return () => {
      const m = mat.map as THREE.Texture | null;
      if (m) m.dispose();
      mat.dispose();
    };
  }, [mat]);
  const z = arena.half - 3;
  return (
    <>
      {[z, -z].map((zz, i) => (
        <mesh key={i} position={[0, 0.025, zz]} material={mat} receiveShadow={tier !== "low"}>
          <boxGeometry args={[w, 0.05, 0.7]} />
        </mesh>
      ))}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// COVER WALL — a concrete wall you hide behind, rendered 1:1 with its collision
// AABB (taller than a fighter), with a steel coping cap + a worn rust band.
// ─────────────────────────────────────────────────────────────────────────────
function CoverWall({ box, mats, tier }: { box: AABB; mats: DuelMats; tier: GfxTier }) {
  const desc = coverBox(box);
  const shadows = tier !== "low";
  const h = desc.size[1];
  return (
    <group position={[box.cx, 0, box.cz]}>
      <mesh position={[0, h / 2, 0]} material={mats.wall} castShadow={shadows} receiveShadow={shadows}>
        <boxGeometry args={desc.size} />
      </mesh>
      {/* steel coping cap along the top */}
      {tier !== "low" && (
        <mesh position={[0, h + 0.08, 0]} material={mats.steel} castShadow={shadows}>
          <boxGeometry args={[desc.size[0] + 0.12, 0.16, desc.size[2] + 0.12]} />
        </mesh>
      )}
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// PRISON STRUCTURES — what turns the bare yard into a gulag: concrete pilasters
// ribbing the walls, a heavy barred GATE, and a guard CATWALK around the top.
// All cosmetic (above the ~1.1m jump apex), so no collision change.
// ─────────────────────────────────────────────────────────────────────────────
function PrisonStructures({ arena, mats, tier }: { arena: ArenaSpec; mats: DuelMats; tier: GfxTier }) {
  const half = arena.half;
  const shadows = tier !== "low";
  const high = tier === "high";
  const ribZ = [-half * 0.66, -half * 0.22, half * 0.22, half * 0.66];

  return (
    <group>
      {/* Concrete pilasters on the +X / -X / +Z walls (the -Z wall carries the gate). */}
      {ribZ.map((z, i) => (
        <group key={`pil-${i}`}>
          <mesh position={[half - 0.3, WALL_HEIGHT / 2, z]} material={mats.wall} castShadow={shadows}>
            <boxGeometry args={[0.5, WALL_HEIGHT, 1.3]} />
          </mesh>
          <mesh position={[-half + 0.3, WALL_HEIGHT / 2, z]} material={mats.wall} castShadow={shadows}>
            <boxGeometry args={[0.5, WALL_HEIGHT, 1.3]} />
          </mesh>
          <mesh position={[z, WALL_HEIGHT / 2, half - 0.3]} material={mats.wall} castShadow={shadows}>
            <boxGeometry args={[1.3, WALL_HEIGHT, 0.5]} />
          </mesh>
        </group>
      ))}

      {/* Heavy barred gate on the -Z wall. */}
      <group position={[0, 1.9, -half + 0.06]}>
        <mesh position={[0, 0, -0.18]}>
          <boxGeometry args={[5.4, 4.2, 0.12]} />
          <meshStandardMaterial color="#05070a" roughness={1} metalness={0} />
        </mesh>
        <mesh position={[0, 2.15, 0]} material={mats.steel}>
          <boxGeometry args={[5.8, 0.35, 0.5]} />
        </mesh>
        <mesh position={[-2.85, 0, 0]} material={mats.steel} castShadow={shadows}>
          <boxGeometry args={[0.35, 4.4, 0.5]} />
        </mesh>
        <mesh position={[2.85, 0, 0]} material={mats.steel} castShadow={shadows}>
          <boxGeometry args={[0.35, 4.4, 0.5]} />
        </mesh>
        {Array.from({ length: 7 }).map((_, i) => (
          <mesh key={i} position={[(i / 6 - 0.5) * 5, 0, 0]} material={mats.steel}>
            <boxGeometry args={[0.12, 3.9, 0.12]} />
          </mesh>
        ))}
        <mesh position={[0, 1.2, 0]} material={mats.steel}>
          <boxGeometry args={[5, 0.1, 0.1]} />
        </mesh>
        <mesh position={[0, -1.2, 0]} material={mats.steel}>
          <boxGeometry args={[5, 0.1, 0.1]} />
        </mesh>
      </group>

      {/* Guard catwalk ringing the inner top of the walls (high only). */}
      {high &&
        (() => {
          const y = WALL_HEIGHT - 0.7;
          const inset = 0.85;
          const w = 1.0;
          const len = half * 2;
          const planks: BoxDesc[] = [
            { pos: [half - inset, y, 0], size: [w, 0.12, len] },
            { pos: [-half + inset, y, 0], size: [w, 0.12, len] },
            { pos: [0, y, half - inset], size: [len, 0.12, w] },
            { pos: [0, y, -half + inset], size: [len, 0.12, w] },
          ];
          const rails: BoxDesc[] = [
            { pos: [half - inset - w / 2, y + 0.85, 0], size: [0.06, 0.06, len] },
            { pos: [-half + inset + w / 2, y + 0.85, 0], size: [0.06, 0.06, len] },
            { pos: [0, y + 0.85, half - inset - w / 2], size: [len, 0.06, 0.06] },
            { pos: [0, y + 0.85, -half + inset + w / 2], size: [len, 0.06, 0.06] },
          ];
          return (
            <group>
              {planks.map((p, i) => (
                <mesh key={`cw-${i}`} position={p.pos} material={mats.steel} receiveShadow>
                  <boxGeometry args={p.size} />
                </mesh>
              ))}
              {rails.map((r, i) => (
                <mesh key={`cr-${i}`} position={r.pos} material={mats.steel}>
                  <boxGeometry args={r.size} />
                </mesh>
              ))}
            </group>
          );
        })()}
    </group>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// THE WHOLE ARENA — shell + every set piece. This is what DuelScene renders.
// ─────────────────────────────────────────────────────────────────────────────
export function GulagArena({ arena, tier }: { arena: ArenaSpec; tier: GfxTier }): JSX.Element {
  const mats = useDuelMaterials(tier);
  const geom = useMemo(
    () => ({
      floor: floorBox(arena),
      walls: wallBoxes(arena),
      caps: wallCapBoxes(arena),
      towers: towerDescs(arena),
      fence: fenceRuns(arena),
    }),
    [arena],
  );
  const shadows = tier !== "low";

  return (
    <group>
      {/* Floor slab. */}
      <MeshBox desc={geom.floor} material={mats.floor} cast={false} receive tier={tier} />

      {/* Perimeter walls + concrete coping. */}
      {geom.walls.map((w, i) => (
        <MeshBox key={`wall-${i}`} desc={w} material={mats.wall} tier={tier} />
      ))}
      {geom.caps.map((c, i) => (
        <MeshBox key={`cap-${i}`} desc={c} material={mats.coping} cast={false} tier={tier} />
      ))}

      {/* Prison structures — pilasters, gate, catwalk (med/high). */}
      {tier !== "low" && <PrisonStructures arena={arena} mats={mats} tier={tier} />}

      {/* Chain-link + razor-wire perimeter (med/high). */}
      {tier !== "low" && geom.fence.map((run, i) => <FenceSegment key={`fence-${i}`} run={run} mats={mats} tier={tier} />)}

      {/* Guard towers w/ floodlight housings + volumetric cones. */}
      {geom.towers.map((t, i) => (
        <GuardTower key={`tower-${i}`} x={t.pos[0]} z={t.pos[2]} height={t.height} mats={mats} tier={tier} />
      ))}

      {/* Cover on each collision AABB: the central jump-on platform + the walls. */}
      {arena.cover.map((box, i) => {
        if (coverKind(box) === "platform") return <CentralBunker key={`cover-${i}`} box={box} mats={mats} tier={tier} />;
        return <CoverWall key={`cover-${i}`} box={box} mats={mats} tier={tier} />;
      })}

      {/* A few rusted oil drums as decoration (not cover) by the spawn walls. */}
      {tier !== "low" &&
        [
          [4.2, 12],
          [-4.2, -12],
        ].map(([x, z], i) => (
          <OilDrums key={`drum-${i}`} box={{ cx: x, cz: z, hx: 0.9, hz: 0.9, top: 100 }} mats={mats} tier={tier} seed={2000 + i * 53} />
        ))}

      {/* Ground scatter + hazard spawn lines (med/high). */}
      {shadows && <GroundScatter arena={arena} mats={mats} tier={tier} />}
      {shadows && <HazardLines arena={arena} tier={tier} />}
    </group>
  );
}
