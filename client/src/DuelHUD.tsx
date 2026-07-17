// Phase 55b: Rent Gulag — CLIENT heads-up display (Agent C).
//
// ───────────────────────────────────────────────────────────────────────────
// WHAT THIS COMPONENT IS
// ───────────────────────────────────────────────────────────────────────────
// DuelHUD is the fixed 2D overlay that paints ON TOP of Agent B's 3D scene. It
// renders, all from the DuelClientState the parent passes in:
//   • both fighters' HP bars — name + hp/maxHp. The TRACK WIDTH scales with each
//     fighter's maxHp relative to the widest combatant, so a developed
//     property's higher-HP owner gets a visibly longer bar (design §6). Each bar
//     carries a delayed "chip damage" ghost that trails the real hp by ~300ms so
//     a chunk of damage reads as a satisfying drop (Phase 57 juice).
//   • a center crosshair — combatants only (spectators have no aim). It is a
//     dynamic SPREAD crosshair: the four ticks kick outward briefly on fire
//     (approximated from the self fighter's `firing` flag) and recenter (P57).
//   • the current weapon + ammo readout for the local combatant.
//   • the round timer (roundMsLeft as mm:ss) and the pre-round COUNTDOWN
//     (countdownMsLeft → big 3 / 2 / 1 / FIGHT).
//   • a "DUEL!" intro card naming the property + stakes (win = no rent / lose =
//     pay $N), and an OUTCOME card on resolve, both before the layer tears down.
//
// Phase 57 (FEEL/juice) adds, all DOM/CSS only:
//   • a top-right KILL FEED driven by duel.feed (newest first), entries fading
//     out by age off the .at timestamp; kills styled distinctly from hits, and
//     the self player's name bolded.
//   • a center HITMARKER that flashes when a NEW feed entry has the self player
//     as attacker (louder on a kill), combatants only.
//   • floating DAMAGE NUMBERS ("-18") near the crosshair on self-landed hits.
//   • a low-HP red screen-edge VIGNETTE that intensifies as the self combatant's
//     hp drops, combatants only.
//
// DATA SCOPE: the shared DuelClientState contract (Agent A) carries fighter
// poses/hp, names, phase, clocks, outcome, and now the recent hit/kill `feed` —
// but NOT the contested property or the rent figure. Those live on the
// room-level 'duel:start' wire message (tileIdx). We subscribe to that SAME
// reliable message here (read-only; we emit nothing) and resolve the property
// name + a rent estimate from the pure-data `board.TILES` catalog. board.ts
// imports no three, so this stays on the lazy duel chunk and never drags
// rendering into a non-render chunk. We touch no other file and add no field to
// the hook contract.
//
// NO three / r3f import. prefers-reduced-motion is handled in duelControls.css
// (imported by DuelControls, the sibling in this same lazy chunk); the few
// JS-driven animations here (crosshair decay, feed/hitmarker fade) also short-
// circuit when the user prefers reduced motion so nothing churns rAF needlessly.
// ───────────────────────────────────────────────────────────────────────────

import { useEffect, useRef, useState } from "react";
import type { DuelChildProps } from "./DuelLayer";
import type { RenderFighter, DuelFeedEvent } from "./useDuel";
import { type DuelRole, type WeaponKind } from "./duel-sim";
import { duelSocket, type DuelStartMsg } from "./duelSocket";
import { isDuelAds } from "./duelAds";
import { TILES } from "./board";

// ─────────────────────────────────────────────────────────────────────────────
// PROPS (the shared child contract — Agent A's DuelChildProps)
// ─────────────────────────────────────────────────────────────────────────────
export type DuelHUDProps = DuelChildProps;

// ─────────────────────────────────────────────────────────────────────────────
// JUICE CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

/** A feed entry is fully gone (visually pruned) past this age. */
const FEED_TTL_MS = 3500;
/** Last ~700ms of a feed entry's life is spent fading out. */
const FEED_FADE_MS = 700;
/** How long a hitmarker flash stays on screen. */
const HITMARK_MS = 360;
/** How long a floating damage number lives. */
const DMG_NUM_MS = 750;
/** Crosshair spread (px) injected on a fresh fire edge; decays toward 0. */
const FIRE_KICK_PX = 11;
/** Per-frame multiplicative decay applied to the crosshair spread (~60fps). */
const SPREAD_DECAY = 0.86;

// ─────────────────────────────────────────────────────────────────────────────
// FORMATTING HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/** ms → "m:ss". Clamped at 0; minutes are unbounded (rounds are short anyway). */
function fmtClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/** Pretty label for a weapon kind. */
function weaponLabel(w: WeaponKind): string {
  return w === "rifle" ? "Rifle" : w === "launcher" ? "Launcher" : "Bat";
}


/** The best rent figure to put "at stake" for a tile, given only the static
 *  catalog (live house count isn't on the duel contract). Prefer the monopoly
 *  rent, then base rent, then price as a last resort; 0 for non-rentables. */
function rentStakeForTile(tileIdx: number): { name: string; rent: number } {
  const t = TILES[tileIdx];
  if (!t) return { name: "this property", rent: 0 };
  const rent = t.rentWithMonopoly ?? t.baseRent ?? t.price ?? 0;
  return { name: t.name, rent };
}

// HP-bar color band by remaining fraction.
function hpClass(frac: number): string {
  if (frac <= 0) return "is-dead";
  if (frac <= 0.25) return "is-low";
  if (frac <= 0.55) return "is-mid";
  return "";
}

/** Does the platform prefer reduced motion? Read once (cheap, synchronous). The
 *  CSS already disables keyframe animations; this lets the JS loops bail too so
 *  we don't spin rAF for effects that won't move. */
function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// COMPONENT
// ─────────────────────────────────────────────────────────────────────────────
export function DuelHUD(props: DuelHUDProps): JSX.Element | null {
  const { duel } = props;
  const isCombatant = duel.role === "lander" || duel.role === "owner";

  // The contested property comes off the room-level 'duel:start' (read-only). We
  // mirror just the tileIdx so we can name the property + show the stakes.
  const [tileIdx, setTileIdx] = useState<number | null>(null);
  useEffect(() => {
    const socket = duelSocket();
    const onStart = (msg: DuelStartMsg) => setTileIdx(msg.tileIdx);
    socket.on("duel:start", onStart);
    return () => {
      socket.off("duel:start", onStart);
    };
  }, []);

  if (!duel.active) return null;

  const lander = duel.fighters.lander;
  const owner = duel.fighters.owner;
  // The widest bar is sized to the larger maxHp so the developed owner's bar is
  // visibly longer (the two bars share a scale). Guard against a zero divisor.
  const maxScale = Math.max(1, lander.maxHp, owner.maxHp);

  const stake = tileIdx != null ? rentStakeForTile(tileIdx) : { name: "this property", rent: 0 };

  const selfRole = isCombatant ? (duel.role as DuelRole) : null;
  const selfFighter = selfRole ? duel.fighters[selfRole] : null;
  const selfWeapon: WeaponKind = selfFighter ? selfFighter.weapon : "rifle";
  const selfHpFrac =
    selfFighter && selfFighter.maxHp > 0
      ? Math.max(0, selfFighter.hp) / selfFighter.maxHp
      : 1;

  return (
    <div className="duel-hud" aria-live="polite">
      {/* ── Low-HP vignette (combatants only; intensifies as self hp drops) ── */}
      {isCombatant && selfFighter && selfFighter.alive && (
        <LowHpVignette hpFrac={selfHpFrac} />
      )}

      {/* ── Damage feedback: red hurt-pulse + directional indicator (combatants) ── */}
      {isCombatant && selfRole && selfFighter && selfFighter.alive && (
        <DamageFeedback duel={duel} selfRole={selfRole} />
      )}

      {/* ── Kill feed (top-right; newest first; fades by age) ─────────────── */}
      <KillFeed feed={duel.feed} names={duel.names} selfRole={selfRole} />

      {/* ── HP bars + round timer ─────────────────────────────────────────── */}
      <div className="duel-hud-top">
        <HpBar
          fighter={lander}
          name={duel.names.lander}
          isSelf={duel.role === "lander"}
          maxScale={maxScale}
          side="lander"
        />

        <div className="duel-timer" aria-label="Round time remaining">
          <span
            className={`duel-timer-val ${duel.roundMsLeft <= 10_000 && duel.phase === "live" ? "is-urgent" : ""}`}
          >
            {fmtClock(duel.roundMsLeft)}
          </span>
          <span className="duel-timer-label">Round</span>
        </div>

        <HpBar
          fighter={owner}
          name={duel.names.owner}
          isSelf={duel.role === "owner"}
          maxScale={maxScale}
          side="owner"
        />
      </div>

      {/* ── Crosshair (combatants only) — dynamic spread, kicks on fire ───── */}
      {isCombatant && duel.phase === "live" && selfFighter && (
        <DynamicCrosshair firing={selfFighter.firing} />
      )}

      {/* ── Hitmarker + floating damage numbers (combatants only) ─────────── */}
      {isCombatant && selfRole && (
        <HitFeedback feed={duel.feed} selfRole={selfRole} />
      )}

      {/* ── Weapon + ammo (combatants only) ───────────────────────────────── */}
      {isCombatant && (
        <div className="duel-weapon" aria-label="Current weapon">
          <span className="duel-weapon-name">{weaponLabel(selfWeapon)}</span>
          <span
            className={`duel-weapon-ammo ${selfWeapon === "melee" ? "is-inf" : ""} ${duel.selfReloading ? "is-reloading" : ""}`}
          >
            {selfWeapon === "melee"
              ? "∞"
              : duel.selfReloading
                ? "RELOADING"
                : `${duel.selfAmmo} / ${duel.selfMagSize}`}
          </span>
        </div>
      )}

      {/* ── Pre-round countdown (3 / 2 / 1 / FIGHT) ───────────────────────── */}
      {duel.phase === "countdown" && (
        <Countdown ms={duel.countdownMsLeft} />
      )}

      {/* ── Intro "DUEL!" card (only during the countdown freeze) ─────────── */}
      {duel.phase === "countdown" && (
        <div className="duel-card-wrap">
          <div className="duel-card" role="dialog" aria-label="Duel starting">
            <div className="duel-card-kicker">Rent Gulag</div>
            <h2 className="duel-card-title">DUEL!</h2>
            <div className="duel-card-prop">{stake.name}</div>
            <div className="duel-card-stakes">
              <span className="duel-stake-win">Win — no rent owed</span>
              <span className="duel-stake-lose">
                Lose — pay <span className="mono">${stake.rent}</span> rent
              </span>
            </div>
          </div>
        </div>
      )}

      {/* ── Outcome card (on resolve, before teardown) ────────────────────── */}
      {duel.phase === "ending" && duel.outcome && (
        <OutcomeCard
          role={duel.role}
          outcome={duel.outcome}
          names={duel.names}
          rent={stake.rent}
          propName={stake.name}
        />
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SUB-COMPONENTS
// ─────────────────────────────────────────────────────────────────────────────

/** One fighter's HP bar. The track width is the fighter's maxHp as a fraction of
 *  the shared `maxScale`, so a higher-maxHp owner gets a longer track; the fill
 *  within that track is the current hp fraction.
 *
 *  Phase 57 juice: behind the real fill sits a "chip damage" GHOST fill that
 *  snaps to whatever the real hp was, then eases down to catch up over ~300ms
 *  (CSS transition with a delay). On a hit you see the real fill drop instantly
 *  and a bright trailing chunk drain a beat later — the classic fighting-game
 *  read of "that hurt". For the self bar at low hp we add a pulsing red glow. */
function HpBar(props: {
  fighter: RenderFighter;
  name: string;
  isSelf: boolean;
  maxScale: number;
  side: "lander" | "owner";
}): JSX.Element {
  const { fighter, name, isSelf, maxScale, side } = props;
  const trackPct = Math.round((fighter.maxHp / maxScale) * 100);
  const hpFrac = fighter.maxHp > 0 ? Math.max(0, fighter.hp) / fighter.maxHp : 0;
  const fillPct = Math.round(hpFrac * 100);

  // Ghost (chip) fill: the highest hp% we've shown recently. It only ever drops
  // toward the real fill (catch-up); it jumps UP instantly on heal/new round so
  // it never lingers above a refilled bar. The lag is purely visual — a CSS
  // transition with a short delay does the easing (see .duel-bar-ghost).
  const [ghostPct, setGhostPct] = useState(fillPct);
  useEffect(() => {
    setGhostPct((prev) => {
      if (fillPct >= prev) return fillPct; // healed / reset → snap up, no trail
      return prev; // keep the higher value; CSS transition eases it down to fill
    });
    // After the bar has settled, pull the ghost down to the real fill so the
    // trailing chunk drains. The transition-delay on .duel-bar-ghost makes this
    // read as a delayed catch-up rather than an instant match.
    if (fillPct < ghostPct) {
      const id = window.setTimeout(() => setGhostPct(fillPct), 16);
      return () => window.clearTimeout(id);
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillPct]);

  const lowSelf = isSelf && hpFrac > 0 && hpFrac <= 0.25;

  return (
    <div className={`duel-bar ${side === "owner" ? "is-owner" : ""}`}>
      <div className="duel-bar-head">
        <span className="duel-bar-name">
          {name}
          {isSelf && <span className="duel-you"> (you)</span>}
        </span>
        <span className="duel-bar-hp">
          {Math.max(0, Math.round(fighter.hp))}/{fighter.maxHp}
        </span>
      </div>
      {/* Track width scales with maxHp; min 28% so a tiny-HP fighter is readable. */}
      <div
        className={`duel-bar-track ${lowSelf ? "is-low-self" : ""}`}
        style={{ width: `${Math.max(28, trackPct)}%` }}
      >
        {/* Chip-damage ghost sits behind the real fill. */}
        <div
          className="duel-bar-ghost"
          style={{ width: `${ghostPct}%` }}
          aria-hidden
        />
        <div
          className={`duel-bar-fill ${hpClass(hpFrac)}`}
          style={{ width: `${fillPct}%` }}
        />
      </div>
    </div>
  );
}

/** Phase 60 (AAA): damage feedback. On a feed `hit` where the self is the target,
 *  flash a red hurt-pulse over the whole screen and pop a directional indicator
 *  pointing at the attacker (bearing computed from the two fighters' XZ positions
 *  relative to the self's facing). Pure DOM/CSS — zero render cost. Combatants
 *  only; auto-prunes. */
function DamageFeedback({ duel, selfRole }: { duel: DuelHUDProps["duel"]; selfRole: DuelRole }): JSX.Element {
  const [hurts, setHurts] = useState<{ id: number; angle: number }[]>([]);
  const [flashKey, setFlashKey] = useState(0);
  const lastId = useRef(0);

  useEffect(() => {
    const feed = duel.feed;
    if (feed.length === 0) return;
    const newest = feed[feed.length - 1].id;
    if (newest === lastId.current) return;
    const adds: { id: number; angle: number }[] = [];
    for (const ev of feed) {
      if (ev.id <= lastId.current) continue;
      if (ev.kind === "hit" && ev.target === selfRole) {
        const self = duel.fighters[selfRole];
        const atk = duel.fighters[ev.attacker];
        // 0 rad = +Z (the way yaw 0 faces); CSS rotate is clockwise from "up".
        const worldAng = Math.atan2(atk.x - self.x, atk.z - self.z);
        adds.push({ id: ev.id, angle: ((worldAng - self.yaw) * 180) / Math.PI });
      }
    }
    lastId.current = newest;
    if (adds.length > 0) {
      setHurts((h) => [...h, ...adds].slice(-4));
      setFlashKey((k) => k + 1);
    }
  });

  // Prune the oldest indicator ~1s after it appears.
  useEffect(() => {
    if (hurts.length === 0) return;
    const t = window.setTimeout(() => setHurts((h) => h.slice(1)), 1000);
    return () => window.clearTimeout(t);
  }, [hurts]);

  return (
    <>
      {flashKey > 0 && <div key={flashKey} className="duel-hurt" aria-hidden />}
      {hurts.map((h) => (
        <div key={h.id} className="duel-dmg-dir" style={{ transform: `rotate(${h.angle}deg)` }} aria-hidden>
          <div className="duel-dmg-arc" />
        </div>
      ))}
    </>
  );
}

/** A red screen-edge vignette that intensifies as the self combatant's hp drops.
 *  Below ~55% it begins to bite; at death's door it pulses. Pure CSS radial via
 *  a custom property; combatants only (the parent gates that). */
function LowHpVignette({ hpFrac }: { hpFrac: number }): JSX.Element | null {
  // Map hp fraction → vignette opacity. Nothing until 55%, ramping to ~0.6 at 0.
  const danger = Math.max(0, Math.min(1, (0.55 - hpFrac) / 0.55));
  if (danger <= 0.001) return null;
  const intensity = (danger * danger * 0.6).toFixed(3); // ease-in, cap ~0.6
  const critical = hpFrac <= 0.2;
  return (
    <div
      className={`duel-vignette ${critical ? "is-critical" : ""}`}
      style={{ ["--vig" as string]: intensity }}
      aria-hidden
    />
  );
}

/** Top-right kill feed. Renders duel.feed newest-first, fading each entry out by
 *  age (off its perf.now `.at`). Kills get a distinct, bolder style than hits and
 *  read "Attacker ▸ Target"; the self player's name is bolded. A local rAF clock
 *  drives the fade so entries dim smoothly even when the feed array is stable. */
function KillFeed(props: {
  feed: DuelFeedEvent[];
  names: Record<DuelRole, string>;
  selfRole: DuelRole | null;
}): JSX.Element | null {
  const { feed, names, selfRole } = props;
  const now = useAnimationClock(feed.length > 0);

  if (feed.length === 0) return null;

  // Newest first; drop anything fully aged out so the DOM stays small.
  const visible = feed
    .filter((e) => now - e.at < FEED_TTL_MS)
    .slice()
    .reverse();
  if (visible.length === 0) return null;

  return (
    <div className="duel-feed" aria-hidden>
      {visible.map((e) => {
        const age = now - e.at;
        // Full opacity until the last FEED_FADE_MS, then linear fade to 0.
        const fade =
          age > FEED_TTL_MS - FEED_FADE_MS
            ? Math.max(0, (FEED_TTL_MS - age) / FEED_FADE_MS)
            : 1;
        const attSelf = e.attacker === selfRole;
        const tgtSelf = e.target === selfRole;
        return (
          <div
            key={e.id}
            className={`duel-feed-row ${e.kind === "kill" ? "is-kill" : "is-hit"}`}
            style={{ opacity: fade }}
          >
            <span className={`duel-feed-name ${attSelf ? "is-self" : ""}`}>
              {names[e.attacker]}
            </span>
            <span className="duel-feed-verb">
              {e.kind === "kill" ? "▸" : `−${e.damage}`}
            </span>
            <span className={`duel-feed-name ${tgtSelf ? "is-self" : ""}`}>
              {names[e.target]}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** Center hitmarker + floating damage numbers, both fired off NEW feed entries
 *  where the self player is the attacker. We track the last-seen feed id so a
 *  re-render from an unrelated state change doesn't re-trigger; only genuinely
 *  new entries flash. Hits get a small X; kills get a louder, longer flash. */
function HitFeedback(props: {
  feed: DuelFeedEvent[];
  selfRole: DuelRole;
}): JSX.Element {
  const { feed, selfRole } = props;
  const reduced = prefersReducedMotion();

  // Last feed id we've already reacted to (so we only flash on the edge).
  const lastSeenId = useRef<number>(-1);
  // The active hitmarker (null = none) and a small set of floating damage nums.
  const [marker, setMarker] = useState<{ id: number; kind: "hit" | "kill"; at: number } | null>(null);
  const [dmgNums, setDmgNums] = useState<{ id: number; dmg: number; at: number; dx: number }[]>([]);

  useEffect(() => {
    if (feed.length === 0) return;
    const newest = feed[feed.length - 1];
    if (newest.id <= lastSeenId.current) return;

    // Catch up over any entries we haven't processed (attacker === self only).
    const fresh = feed.filter(
      (e) => e.id > lastSeenId.current && e.attacker === selfRole,
    );
    lastSeenId.current = newest.id;
    if (fresh.length === 0) return;

    const last = fresh[fresh.length - 1];
    const at = typeof performance !== "undefined" ? performance.now() : Date.now();
    setMarker({ id: last.id, kind: last.kind, at });

    if (!reduced) {
      // One floating "-N" per fresh HIT (kills carry no damage figure). Spread
      // them horizontally so a burst doesn't stack into one blob.
      const nums = fresh
        .filter((e) => e.kind === "hit" && e.damage > 0)
        .map((e, i) => ({
          id: e.id,
          dmg: e.damage,
          at,
          dx: (i % 2 === 0 ? 1 : -1) * (8 + (i >> 1) * 14),
        }));
      if (nums.length > 0) {
        setDmgNums((prev) => [...prev, ...nums].slice(-6));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed]);

  // Expire the marker after its flash window.
  useEffect(() => {
    if (!marker) return;
    const id = window.setTimeout(() => setMarker(null), HITMARK_MS);
    return () => window.clearTimeout(id);
  }, [marker]);

  // Expire floating damage numbers after their life.
  useEffect(() => {
    if (dmgNums.length === 0) return;
    const id = window.setTimeout(() => {
      const cut = (typeof performance !== "undefined" ? performance.now() : Date.now()) - DMG_NUM_MS;
      setDmgNums((prev) => prev.filter((n) => n.at > cut));
    }, DMG_NUM_MS);
    return () => window.clearTimeout(id);
  }, [dmgNums]);

  return (
    <>
      {marker && (
        <div
          key={marker.id}
          className={`duel-hitmark ${marker.kind === "kill" ? "is-kill" : ""}`}
          aria-hidden
        >
          <span className="duel-hitmark-tick t-tl" />
          <span className="duel-hitmark-tick t-tr" />
          <span className="duel-hitmark-tick t-bl" />
          <span className="duel-hitmark-tick t-br" />
        </div>
      )}
      {dmgNums.length > 0 && (
        <div className="duel-dmg-wrap" aria-hidden>
          {dmgNums.map((n) => (
            <span
              key={n.id}
              className="duel-dmg-num"
              style={{ ["--dx" as string]: `${n.dx}px` }}
            >
              −{n.dmg}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

/** A spread crosshair: four ticks whose distance from center grows on a fire
 *  edge and eases back. We approximate "fired this frame" from the self
 *  fighter's `firing` flag (true on a tick it fired) and inject a kick whenever
 *  it rises; a small rAF decay loop recenters it. Falls back to a static spread
 *  under reduced motion (no rAF churn). */
function DynamicCrosshair({ firing }: { firing: boolean }): JSX.Element {
  const reduced = prefersReducedMotion();
  const [spread, setSpread] = useState(0);
  const [aiming, setAiming] = useState(false);
  const spreadRef = useRef(0);
  const prevFiring = useRef(false);
  const rafRef = useRef<number>(0);

  // Poll the client-local ADS signal and toggle the sighted reticle. Cheap
  // bool compare each frame; setState only fires on an actual aim transition.
  useEffect(() => {
    let raf = 0;
    let prev = false;
    const poll = () => {
      const on = isDuelAds();
      if (on !== prev) {
        prev = on;
        setAiming(on);
      }
      raf = requestAnimationFrame(poll);
    };
    raf = requestAnimationFrame(poll);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Inject a kick on the rising edge of `firing`. Under reduced motion we keep a
  // static reticle (no bloom/decay churn) — the crosshair stays centered.
  useEffect(() => {
    if (reduced) {
      prevFiring.current = firing;
      return;
    }
    if (firing && !prevFiring.current) {
      spreadRef.current = Math.min(FIRE_KICK_PX * 1.6, spreadRef.current + FIRE_KICK_PX);
      if (rafRef.current === 0) {
        const tick = () => {
          spreadRef.current *= SPREAD_DECAY;
          if (spreadRef.current < 0.4) {
            spreadRef.current = 0;
            setSpread(0);
            rafRef.current = 0;
            return;
          }
          setSpread(spreadRef.current);
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      }
    }
    prevFiring.current = firing;
  }, [firing, reduced]);

  // Cleanup any in-flight decay loop on unmount.
  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  return (
    <div
      className={`duel-crosshair${aiming ? " is-ads" : ""}`}
      style={{ ["--spread" as string]: `${spread.toFixed(1)}px` }}
      aria-hidden
    >
      <span className="duel-crosshair-dot" />
      <span className="duel-ch-tick ch-up" />
      <span className="duel-ch-tick ch-down" />
      <span className="duel-ch-tick ch-left" />
      <span className="duel-ch-tick ch-right" />
    </div>
  );
}

/** The big 3 / 2 / 1 / FIGHT countdown. Below ~250 ms left we show "FIGHT". */
function Countdown({ ms }: { ms: number }): JSX.Element | null {
  if (ms <= 0) return null;
  const secs = Math.ceil(ms / 1000);
  const go = secs <= 0;
  return (
    <div className="duel-countdown" aria-hidden>
      {/* `key` resets the pop animation each tick. */}
      <div key={secs} className={`duel-countdown-num ${go ? "is-go" : ""}`}>
        {go ? "FIGHT" : secs}
      </div>
    </div>
  );
}

/** The post-duel outcome card. Phrasing depends on whether the local viewer won,
 *  lost, or is a spectator. */
function OutcomeCard(props: {
  role: "lander" | "owner" | "spectator";
  outcome: DuelRole;
  names: Record<DuelRole, string>;
  rent: number;
  propName: string;
}): JSX.Element {
  const { role, outcome, names, rent, propName } = props;
  const won = role !== "spectator" && role === outcome;
  const lost = role !== "spectator" && role !== outcome;

  let kicker = "Duel over";
  let title = `${names[outcome]} wins`;
  let titleClass = "";
  let line: JSX.Element;

  if (won) {
    title = "You won!";
    titleClass = "is-win";
    line = (
      <span className="duel-stake-win">
        Rent waived — you keep your <span className="mono">${rent}</span>.
      </span>
    );
  } else if (lost) {
    title = "You lost";
    titleClass = "is-lose";
    line = (
      <span className="duel-stake-lose">
        Pay <span className="mono">${rent}</span> rent on {propName}.
      </span>
    );
  } else {
    // Spectator phrasing.
    line = (
      <span className="duel-card-prop">
        {names[outcome]} takes {propName}.
      </span>
    );
  }

  return (
    <div className="duel-card-wrap">
      <div className="duel-card" role="dialog" aria-label="Duel result">
        <div className="duel-card-kicker">{kicker}</div>
        <h2 className={`duel-card-title ${titleClass}`}>{title}</h2>
        <div className="duel-card-stakes">{line}</div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// HOOKS
// ─────────────────────────────────────────────────────────────────────────────

/** A lightweight rAF clock that re-renders the caller at frame cadence while
 *  `active`, returning the current perf.now() each frame. Used to drive age-based
 *  fades (kill feed) without coupling them to feed mutations. Idle (no rAF) when
 *  inactive, and under reduced motion it ticks far slower (every ~250ms) so fades
 *  still progress without animating per-frame. */
function useAnimationClock(active: boolean): number {
  const [now, setNow] = useState(() =>
    typeof performance !== "undefined" ? performance.now() : Date.now(),
  );
  useEffect(() => {
    if (!active) return;
    const reduced = prefersReducedMotion();
    let raf = 0;
    let timer = 0;
    let cancelled = false;
    const read = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

    if (reduced) {
      const tick = () => {
        if (cancelled) return;
        setNow(read());
        timer = window.setTimeout(tick, 250);
      };
      tick();
      return () => {
        cancelled = true;
        window.clearTimeout(timer);
      };
    }

    const frame = () => {
      if (cancelled) return;
      setNow(read());
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [active]);
  return now;
}
