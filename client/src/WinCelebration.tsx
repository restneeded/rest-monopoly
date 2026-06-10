// Phase 26: epic win celebration overlay.
//
// Replaces the Phase 9/15 GameOverOverlay invocation with a multi-act sequence
// composed on top of the live 3D scene (camera flyover + fireworks render in
// the canvas; this component owns the HTML overlay layer):
//
//   Act 0 (0.0s)     : letterbox bars slide in, vignette darkens corners.
//   Act 1 (0.6s)     : winner name TYPE-IN headline, gold + Cinzel.
//   Act 2 (2.5s)     : "WINS!" big-text + sub-headline, scoreboard begins.
//   Act 3 (4.5s)     : scoreboard slides up from below, stats reveal in stagger.
//   Act 4 (6.5s)     : achievement medal row reveals.
//   Act 5 (8.5s)     : "Back to lobby" button reveals.
//
// All animations are CSS-driven (delays + transforms). Sourced playerStats
// drives the scoreboard rich data column. The scoreboard ranks by net worth
// (matching the existing GameOverOverlay logic).
//
// Reuses:
//   - CameraDirector (Phase 22) — orchestrates camera flyover via 'win' shot
//   - Fireworks layer is rendered inside <Scene/> when phase==='finished'
//   - Sfx.play("winFanfare") fired by App.tsx on phase change (already in place)
//
// Preserves: existing class names where reasonable so the Phase 24 glass and
// Phase 15 typography continue to apply, with new .winx-* classes layered on.

import { useEffect, useState } from "react";
import { TILES } from "./board";
import { Money } from "./HUD";
import { IconCrown, IconTrophy } from "./Icons";
import {
  ACHIEVEMENT_ICONS, ACHIEVEMENT_META,
  type PlayerStats,
} from "./Phase15Panels";
import type { BuildingState, GamePlayer } from "./types";
import { Sfx } from "./Sfx";
import { TokenChip } from "./PlayerIdentity";
import { pieceName } from "./tokens";

interface WinCelebrationProps {
  winnerId: string | null;
  players: GamePlayer[];
  ownership: Record<number, string>;
  building: Record<number, BuildingState>;
  stats: Record<string, PlayerStats>;
  achievementsByPlayer: Record<string, string[]>;
  onBackToLobby: () => void;
}

/** Net worth: cash + property book value + half-value mortgaged + half-value buildings. */
function netWorth(p: GamePlayer, ownership: Record<number, string>, building: Record<number, BuildingState>): number {
  if (p.bankrupt) return 0;
  let net = p.money;
  for (const [tileIdxStr, ownerId] of Object.entries(ownership)) {
    if (ownerId !== p.socketId) continue;
    const idx = Number(tileIdxStr);
    const tile = TILES[idx];
    const price = tile?.price ?? 0;
    const b = building[idx];
    if (b?.mortgaged) net += Math.floor(price / 2);
    else net += price;
    if (b && b.houses > 0 && tile?.kind === "property") {
      const houseCost = tile.houseCost ?? 0;
      net += Math.floor((b.houses * houseCost) / 2);
    }
  }
  return net;
}

export function WinCelebration({
  winnerId, players, ownership, building, stats, achievementsByPlayer, onBackToLobby,
}: WinCelebrationProps) {
  const winner = players.find((p) => p.socketId === winnerId) ?? null;
  const ranked = [...players].sort(
    (a, b) => netWorth(b, ownership, building) - netWorth(a, ownership, building),
  );

  // Act gating
  const [act, setAct] = useState(0);
  useEffect(() => {
    const timers = [
      window.setTimeout(() => setAct(1), 600),
      window.setTimeout(() => setAct(2), 2500),
      window.setTimeout(() => setAct(3), 4500),
      window.setTimeout(() => setAct(4), 6500),
      window.setTimeout(() => setAct(5), 8500),
    ];
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, []);

  // Soft moneyChime cue when scoreboard slides in (Act 3).
  useEffect(() => {
    if (act === 3) Sfx.play("moneyChime");
    if (act === 4) Sfx.play("achievement");
  }, [act]);

  // Phase 26: dim/hide playing HUD layers while the celebration is active.
  useEffect(() => {
    document.body.classList.add("winx-active");
    return () => { document.body.classList.remove("winx-active"); };
  }, []);

  const winnerColor = winner?.color ?? "#d4af37";
  const winnerAch = winner ? (achievementsByPlayer[winner.socketId] ?? []) : [];

  return (
    <div className="winx-root" aria-live="polite" role="dialog" aria-label="Game over — celebration">
      {/* Cinematic letterbox bars + vignette. */}
      <div className="winx-letterbox winx-letterbox-top" />
      <div className="winx-letterbox winx-letterbox-bottom" />
      <div className="winx-vignette" />

      {/* Winner headline */}
      {winner && (
        <div className={`winx-headline ${act >= 1 ? "winx-headline-in" : ""}`}>
          <div
            className="winx-name"
            style={{
              color: winnerColor,
              textShadow:
                `0 0 60px ${winnerColor}AA, 0 4px 16px rgba(0,0,0,0.85), 0 0 120px ${winnerColor}66`,
            }}
          >
            {winner.name.toUpperCase()}
          </div>
          <div className={`winx-wins ${act >= 2 ? "winx-wins-in" : ""}`}>
            <span className="winx-wins-leader" />
            <span className="winx-wins-text">WINS!</span>
            <span className="winx-wins-leader" />
          </div>
        </div>
      )}

{/* Scoreboard (Acts 3+) */}
      <div className={`winx-scoreboard glass-v2 ${act >= 3 ? "winx-scoreboard-in" : ""}`}>
        <div className="winx-band" style={{ background: winnerColor }}>
          <IconTrophy size={18} />
          <span>Final Standings</span>
        </div>
        {winner && winnerAch.length > 0 && (
          <div className={`winx-medals-inline ${act >= 4 ? "winx-medals-inline-in" : ""}`}>
            {winnerAch.map((key, i) => {
              const meta = ACHIEVEMENT_META[key] ?? { name: key, desc: "" };
              const icon = ACHIEVEMENT_ICONS[key] ?? "/art/achievement-tycoon.webp";
              return (
                <div
                  key={key}
                  className="winx-medal"
                  style={{ animationDelay: `${i * 110}ms` }}
                  title={`${meta.name} — ${meta.desc}`}
                >
                  <img src={icon} alt="" className="winx-medal-icon" />
                  <span className="winx-medal-name">{meta.name}</span>
                </div>
              );
            })}
          </div>
        )}
        <div className="winx-scoreboard-body">
          <table className="winx-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Player</th>
                <th>Net&nbsp;Worth</th>
                <th>Cash</th>
                <th>Props</th>
                <th>Builds</th>
                <th>Rolls</th>
                <th>Earned</th>
                <th>Spent</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {ranked.map((p, i) => {
                const s = stats[p.socketId] ?? null;
                const isWinner = p.socketId === winnerId;
                return (
                  <tr
                    key={p.socketId}
                    className={`${isWinner ? "winx-row-winner" : ""} winx-row-stagger`}
                    style={{ animationDelay: `${i * 130}ms` }}
                  >
                    <td className="winx-rank">{i + 1}</td>
                    <td className="winx-name-cell">
                      <TokenChip piece={p.piece} color={p.color} size={12} title={p.piece ? `${p.name} · ${pieceName(p.piece)}` : p.name} />
                      <span>{p.name}</span>
                      {p.piece && (
                        <span style={{ marginLeft: 4, fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "rgba(255,255,255,0.45)" }}>
                          {pieceName(p.piece)}
                        </span>
                      )}
                      {isWinner && <IconCrown size={14} />}
                    </td>
                    <td><Money value={netWorth(p, ownership, building)} size={12} bare /></td>
                    <td><Money value={p.bankrupt ? 0 : p.money} size={11} bare /></td>
                    <td>{s?.propertiesOwned ?? 0}</td>
                    <td>{s?.buildingsBuilt ?? 0}</td>
                    <td>{s?.rolls ?? 0}</td>
                    <td><Money value={s?.moneyEarned ?? 0} size={11} bare /></td>
                    <td><Money value={s?.moneySpent ?? 0} size={11} bare /></td>
                    <td className="winx-status">
                      {p.bankrupt ? "BANKRUPT" : isWinner ? "WINNER" : "Survived"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {act >= 5 ? (
            <button className="btn btn-primary winx-back-btn" onClick={onBackToLobby}>
              Back to lobby
            </button>
          ) : (
            <div className="winx-back-pending">Celebrating…</div>
          )}
        </div>
      </div>
    </div>
  );
}
