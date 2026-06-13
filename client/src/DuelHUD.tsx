// Phase 55b: Rent Gulag — CLIENT heads-up display (Agent C).
//
// ───────────────────────────────────────────────────────────────────────────
// WHAT THIS COMPONENT IS
// ───────────────────────────────────────────────────────────────────────────
// DuelHUD is the fixed 2D overlay that paints ON TOP of Agent B's 3D scene. It
// renders, all from the DuelClientState the parent passes in:
//   • both fighters' HP bars — name + hp/maxHp. The TRACK WIDTH scales with each
//     fighter's maxHp relative to the widest combatant, so a developed
//     property's higher-HP owner gets a visibly longer bar (design §6).
//   • a center crosshair — combatants only (spectators have no aim).
//   • the current weapon + ammo readout for the local combatant.
//   • the round timer (roundMsLeft as mm:ss) and the pre-round COUNTDOWN
//     (countdownMsLeft → big 3 / 2 / 1 / FIGHT).
//   • a "DUEL!" intro card naming the property + stakes (win = no rent / lose =
//     pay $N), and an OUTCOME card on resolve, both before the layer tears down.
//
// DATA SCOPE: the shared DuelClientState contract (Agent A) carries fighter
// poses/hp, names, phase, clocks, and outcome — but NOT the contested property
// or the rent figure. Those live on the room-level 'duel:start' wire message
// (tileIdx). We subscribe to that SAME reliable message here (read-only; we emit
// nothing) and resolve the property name + a rent estimate from the pure-data
// `board.TILES` catalog. board.ts imports no three, so this stays on the lazy
// duel chunk and never drags rendering into a non-render chunk. We touch no
// other file and add no field to the hook contract.
//
// NO three / r3f import. prefers-reduced-motion is handled in duelControls.css
// (imported by DuelControls, the sibling in this same lazy chunk).
// ───────────────────────────────────────────────────────────────────────────

import { useEffect, useState } from "react";
import type { DuelChildProps } from "./DuelLayer";
import type { RenderFighter } from "./useDuel";
import { WEAPONS, type DuelRole, type WeaponKind } from "./duel-sim";
import { duelSocket, type DuelStartMsg } from "./duelSocket";
import { TILES } from "./board";

// ─────────────────────────────────────────────────────────────────────────────
// PROPS (the shared child contract — Agent A's DuelChildProps)
// ─────────────────────────────────────────────────────────────────────────────
export type DuelHUDProps = DuelChildProps;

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

/** Display ammo for the local weapon. The hook does not surface live ammo on the
 *  render fighter (the wire omits it — it's prediction bookkeeping), so we show
 *  the weapon's magazine capacity as the canonical figure; melee is unlimited. */
function weaponAmmo(w: WeaponKind): number {
  return WEAPONS[w].ammo;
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

  const selfWeapon: WeaponKind = isCombatant
    ? duel.fighters[duel.role as DuelRole].weapon
    : "rifle";

  return (
    <div className="duel-hud" aria-live="polite">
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

      {/* ── Crosshair (combatants only) ───────────────────────────────────── */}
      {isCombatant && duel.phase === "live" && (
        <div className="duel-crosshair" aria-hidden>
          <span className="duel-crosshair-dot" />
        </div>
      )}

      {/* ── Weapon + ammo (combatants only) ───────────────────────────────── */}
      {isCombatant && (
        <div className="duel-weapon" aria-label="Current weapon">
          <span className="duel-weapon-name">{weaponLabel(selfWeapon)}</span>
          <span
            className={`duel-weapon-ammo ${selfWeapon === "melee" ? "is-inf" : ""}`}
          >
            {selfWeapon === "melee" ? "∞" : weaponAmmo(selfWeapon)}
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
 *  within that track is the current hp fraction. */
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
        className="duel-bar-track"
        style={{ width: `${Math.max(28, trackPct)}%` }}
      >
        <div
          className={`duel-bar-fill ${hpClass(hpFrac)}`}
          style={{ width: `${fillPct}%` }}
        />
      </div>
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
