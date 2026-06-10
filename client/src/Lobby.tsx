// Phase 32: lobby revamp.
//
// The lobby now:
//   - Hides the legacy colour-swatch grid and instead exposes the token
//     picker as the primary UX. Picking a token also pulls colour into
//     lockstep server-side (PIECE_COLOR map), so the lobby chip and the
//     in-game model are guaranteed to match.
//   - Adopts a richer gold/navy glassmorphism shell (.lobby-shell-v2) with
//     two columns on wide viewports: room/players on the left, picker on
//     the right.
//   - Surfaces "waiting for host" state inline; the host gets a clear
//     "Start game" CTA gated on player count.

import { lazy, Suspense, useState } from "react";
import type { Room } from "./types";
import { TokenChip } from "./PlayerIdentity";
import { pieceName, type PieceId } from "./tokens";

// Phase 46.1: TokenPicker statically imports three + GLTFLoader; lazy-loading
// it keeps vendor-three off the landing/lobby entry (the Phase 27 split).
const TokenPicker = lazy(() =>
  import("./TokenPicker").then((m) => ({ default: m.TokenPicker })),
);

interface Props {
  room: Room;
  selfId: string;
  busy: boolean;
  error: string | null;
  onPickPiece: (piece: PieceId) => void;
  onStart: () => void;
  onLeave: () => void;
}

export function Lobby({
  room,
  selfId,
  busy,
  error,
  onPickPiece,
  onStart,
  onLeave,
}: Props) {
  const [copied, setCopied] = useState(false);
  const me = room.players.find((p) => p.socketId === selfId);
  const isHost = !!me?.isHost;

  const takenByOthers: PieceId[] = [];
  for (const p of room.players) {
    if (p.socketId !== selfId && p.piece) takenByOthers.push(p.piece);
  }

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
    <div className="lobby-shell-v2">
      <header className="lobby-header-v2">
        <div className="lobby-header-titles">
          <span className="lobby-header-eyebrow">Lobby</span>
          <h1 className="lobby-header-title cinzel">Choose your token</h1>
        </div>
        <button className="btn btn-ghost lobby-leave-btn" onClick={onLeave} disabled={busy}>
          Leave
        </button>
      </header>

      <div className="lobby-grid-v2">
        <section className="lobby-col-v2 lobby-col-rooms">
          <div className="lobby-card-v2">
            <span className="lobby-card-eyebrow">Invite code</span>
            <div className="code-box code-box-v2">
              <span className="code-text mono">{room.code}</span>
              <button className="btn btn-secondary" onClick={onCopy} disabled={busy}>
                {copied ? "Copied!" : "Copy"}
              </button>
            </div>
            <p className="lobby-card-hint">Share with friends to fill the table.</p>
          </div>

          <div className="lobby-card-v2">
            <div className="lobby-card-head">
              <span className="lobby-card-eyebrow">
                Players · {room.players.length}/8
              </span>
            </div>
            <ul className="player-list player-list-v2">
              {room.players.map((p) => {
                const isSelf = p.socketId === selfId;
                return (
                  <li
                    key={p.socketId}
                    className={`player-row player-row-v2${isSelf ? " player-row-v2--self" : ""}`}
                    style={{ ["--row-color" as string]: p.color }}
                  >
                    <span className="player-row-rail" aria-hidden />
                    <TokenChip piece={p.piece} color={p.color} size={14} />
                    <span className="player-name player-name-v2">
                      {p.name}
                      {isSelf && <span className="tag tag-self">you</span>}
                    </span>
                    {p.piece && (
                      <span className="player-row-piece">
                        {pieceName(p.piece)}
                      </span>
                    )}
                    {p.isHost && <span className="tag tag-host">host</span>}
                  </li>
                );
              })}
              {Array.from({ length: Math.max(0, 2 - room.players.length) }).map((_, i) => (
                <li key={`ghost-${i}`} className="player-row-ghost-v2">
                  <span className="player-row-ghost-dot" aria-hidden />
                  <span>Waiting for player…</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="lobby-card-v2 lobby-card-cta-v2">
            <button
              className="btn btn-primary lobby-start-btn-v2"
              disabled={!isHost || busy || !!startBlockedReason}
              onClick={onStart}
              title={!isHost ? "Only the host can start" : startBlockedReason ?? ""}
            >
              <span className="lobby-start-btn-glyph" aria-hidden />
              {isHost ? "Start game" : "Waiting for host…"}
            </button>
            {isHost && startBlockedReason && (
              <p className="lobby-cta-hint">{startBlockedReason}</p>
            )}
            {!isHost && (
              <p className="lobby-cta-hint">The host will start when everyone is ready.</p>
            )}
            {error && <div className="error">{error}</div>}
          </div>
        </section>

        <section className="lobby-col-v2 lobby-col-picker">
          <div className="lobby-card-v2 lobby-card-picker-v2">
            <div className="lobby-card-head">
              <span className="lobby-card-eyebrow">Your token</span>
              <span className="lobby-card-meta">
                {me?.piece ? pieceName(me.piece) : "Pick one"}
              </span>
            </div>
            <Suspense
              fallback={
                <div className="token-picker" aria-hidden>
                  <div className="token-picker-stage" />
                </div>
              }
            >
              <TokenPicker
                myPiece={me?.piece}
                takenByOthers={takenByOthers}
                busy={busy}
                onPick={onPickPiece}
              />
            </Suspense>
          </div>
        </section>
      </div>
    </div>
  );
}
