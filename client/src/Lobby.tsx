// Lobby view: room code, player list, color picker (re-pickable), start (host), leave.
//
// Phase 29: each player row now also shows their auto-assigned token piece
// (top hat, race car, dog, …). The piece is read-only here — the full picker
// UI lands in Phase 32.

import { useState } from "react";
import type { Room } from "./types";
import { TOKEN_COLORS } from "./types";
import { TokenChip } from "./PlayerIdentity";
import { pieceName } from "./tokens";

interface Props {
  room: Room;
  selfId: string;
  busy: boolean;
  error: string | null;
  onChangeColor: (color: string) => void;
  onStart: () => void;
  onLeave: () => void;
}

export function Lobby({ room, selfId, busy, error, onChangeColor, onStart, onLeave }: Props) {
  const [copied, setCopied] = useState(false);
  const me = room.players.find((p) => p.socketId === selfId);
  const isHost = !!me?.isHost;
  const usedColors = new Set(room.players.filter((p) => p.socketId !== selfId).map((p) => p.color));

  const startBlockedReason =
    room.players.length < 2 ? "Need at least 2 players to start" : null;

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(room.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      /* clipboard may be blocked; ignore */
    }
  };

  return (
    <div className="card">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
        <h1 style={{ margin: 0, fontSize: 22 }}>Lobby</h1>
        <button className="btn btn-ghost" onClick={onLeave} disabled={busy}>Leave</button>
      </div>
      <p style={{ margin: "0 0 20px", color: "#8a9ab0" }}>Share the code with friends.</p>

      <div className="code-box">
        <span className="code-text mono">{room.code}</span>
        <button className="btn btn-secondary" onClick={onCopy} disabled={busy}>
          {copied ? "Copied!" : "Copy"}
        </button>
      </div>

      <h2 style={{ margin: "24px 0 8px", fontSize: 16, color: "#8a9ab0", fontWeight: 500 }}>
        Players ({room.players.length})
      </h2>
      <ul className="player-list">
        {room.players.map((p) => (
          <li key={p.socketId} className="player-row">
            <span className="dot" style={{ background: p.color }} />
            <span className="player-name">
              {p.name}
              {p.socketId === selfId && <span className="tag">you</span>}
            </span>
            {p.piece && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, marginLeft: 8, color: p.color, opacity: 0.85 }} title={pieceName(p.piece)}>
                <TokenChip piece={p.piece} color={p.color} size={12} />
                <span style={{ fontSize: 11, letterSpacing: "0.08em", textTransform: "uppercase", color: "rgba(255,255,255,0.55)" }}>
                  {pieceName(p.piece)}
                </span>
              </span>
            )}
            {p.isHost && <span className="tag tag-host">host</span>}
          </li>
        ))}
      </ul>

      <h2 style={{ margin: "24px 0 8px", fontSize: 16, color: "#8a9ab0", fontWeight: 500 }}>
        Change color
      </h2>
      <div className="swatches">
        {TOKEN_COLORS.map((c) => {
          const taken = usedColors.has(c);
          const active = me?.color === c;
          return (
            <button
              key={c}
              className={`swatch ${active ? "swatch-on" : ""} ${taken ? "swatch-disabled" : ""}`}
              style={{ background: c }}
              aria-label={`Pick ${c}`}
              disabled={taken || busy || active}
              onClick={() => onChangeColor(c)}
            />
          );
        })}
      </div>

      <div className="row" style={{ marginTop: 24 }}>
        <button
          className="btn btn-primary"
          disabled={!isHost || busy || !!startBlockedReason}
          onClick={onStart}
          title={!isHost ? "Only the host can start" : startBlockedReason ?? ""}
        >
          {isHost ? "Start game" : "Waiting for host…"}
        </button>
      </div>

      {isHost && startBlockedReason && (
        <p style={{ margin: "10px 0 0", color: "#8a9ab0", fontSize: 13 }}>{startBlockedReason}</p>
      )}
      {error && <div className="error">{error}</div>}
    </div>
  );
}
