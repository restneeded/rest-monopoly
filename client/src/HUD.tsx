// In-game HUD: top bar of player cards, bottom-right roll panel, log strip.
// Pure HTML/CSS overlay on top of the persistent <Canvas>.
//
// Phase 4: the dice are rendered as physics objects in the 3D scene now, so
// the HUD's old big-numeric DiceFace boxes are gone. We keep a small
// "= sum" readout next to the roll button as a textual confirmation that
// matches what the dice show after they settle.

import type { GamePlayer, GameState, Player } from "./types";

interface PlayerStripProps {
  players: GamePlayer[];
  lobbyPlayers: Player[];
  currentTurnIdx: number;
  selfId: string;
}

export function PlayerStrip({ players, lobbyPlayers, currentTurnIdx, selfId }: PlayerStripProps) {
  return (
    <div className="player-strip">
      {players.map((p, i) => {
        const isActive = i === currentTurnIdx;
        const isSelf = p.socketId === selfId;
        const isHost = lobbyPlayers.find((lp) => lp.socketId === p.socketId)?.isHost;
        return (
          <div
            key={p.socketId}
            className={`pcard ${isActive ? "pcard-active" : ""} ${p.disconnected ? "pcard-off" : ""}`}
            style={{ borderTopColor: p.color }}
          >
            <div className="pcard-row">
              <span className="dot" style={{ background: p.color }} />
              <span className="pcard-name">{p.name}</span>
              {isSelf && <span className="tag">you</span>}
              {isHost && <span className="tag tag-host">host</span>}
              {p.disconnected && <span className="tag tag-off">offline</span>}
            </div>
            <div className="pcard-money">${p.money.toLocaleString()}</div>
            <div className="pcard-bot">
              {p.inJail ? (
                <span className="pcard-jail">in jail · {p.jailTurns}/3</span>
              ) : (
                <span className="pcard-tile">tile {p.position}</span>
              )}
              {isActive && <span className="pcard-turn">TURN</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface DicePanelProps {
  gameState: GameState;
  selfId: string;
  onRoll: () => void;
  rolling: boolean;
}

export function DicePanel({ gameState, selfId, onRoll, rolling }: DicePanelProps) {
  const me = gameState.players.find((p) => p.socketId === selfId);
  const active = gameState.players[gameState.currentTurnIdx];
  const isMyTurn = active && active.socketId === selfId;
  const canRoll = isMyTurn && gameState.turnPhase === "awaiting-roll" && !rolling && me && !me.disconnected;
  const [d1, d2] = gameState.lastRoll ?? [null, null];

  return (
    <div className="dice-panel">
      {gameState.lastRoll && d1 != null && d2 != null && (
        <div className="dice-row" style={{ justifyContent: "center" }}>
          <span className="dice-eq">last roll: {d1} + {d2} = {d1 + d2}</span>
          {gameState.lastMove?.isDoubles && <span className="dice-doubles">DOUBLES!</span>}
        </div>
      )}

      {isMyTurn ? (
        <button className="btn btn-primary dice-btn" onClick={onRoll} disabled={!canRoll}>
          {rolling ? "Rolling…" : gameState.turnPhase === "awaiting-roll" ? "🎲 Roll Dice" : "Animating…"}
        </button>
      ) : (
        <div className="dice-wait">Waiting for {active?.name ?? "…"}</div>
      )}
    </div>
  );
}

interface EventLogProps {
  events: string[];
}

export function EventLog({ events }: EventLogProps) {
  if (!events.length) return null;
  return (
    <div className="event-log">
      {events.slice(-4).map((e, i) => (
        <div key={i} className="event-row">{e}</div>
      ))}
    </div>
  );
}
