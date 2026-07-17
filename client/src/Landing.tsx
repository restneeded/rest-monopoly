// Landing view (Phase 32 revamp).
//
// The legacy colour-swatch row has been replaced with the same TokenPicker
// used in the lobby, so a player chooses their piece *before* they touch a
// room and that piece travels into create/join. The two surfaces share UX:
// 3D preview stage at the top, grid of token cards below.
//
// `onCreate` / `onJoin` pass the chosen PieceId up to App.tsx; App.tsx then
// derives the colour (PIECE_COLOR[piece]) and ships piece + colour to the
// server, which keeps them in lockstep.

import { lazy, Suspense, useState } from "react";
import type { PieceId } from "./tokens";
import { PIECE_ORDER, pieceName } from "./tokens";

// Phase 46.1: TokenPicker statically imports three + GLTFLoader; lazy-loading
// it keeps vendor-three off the landing entry (the Phase 27 split).
const TokenPicker = lazy(() =>
  import("./TokenPicker").then((m) => ({ default: m.TokenPicker })),
);

interface Props {
  initialName: string;
  initialPiece: PieceId;
  busy: boolean;
  error: string | null;
  onCreate: (name: string, piece: PieceId) => void;
  onJoin: (code: string, name: string, piece: PieceId) => void;
  /** Drop straight into a solo Rent Gulag duel vs a practice dummy (no lobby). */
  onTestDuel: () => void;
}

export function Landing({
  initialName,
  initialPiece,
  busy,
  error,
  onCreate,
  onJoin,
  onTestDuel,
}: Props) {
  const [name, setName] = useState(initialName);
  const [piece, setPiece] = useState<PieceId>(
    PIECE_ORDER.includes(initialPiece) ? initialPiece : PIECE_ORDER[0],
  );
  const [code, setCode] = useState("");

  const trimmedName = name.trim();
  const canSubmit = trimmedName.length > 0 && !busy;

  return (
    <div className="landing-shell-v2">
      <header className="landing-header-v2">
        <span className="landing-eyebrow">Atlantic City · Multiplayer 3D</span>
        <h1 className="landing-title cinzel">MONOPOLY</h1>
        <p className="landing-subtitle">
          Pick your token. Roll the dice. Build an empire.
        </p>
      </header>

      <div className="landing-grid-v2">
        <section className="landing-card-v2 landing-col-form">
          <label className="landing-field-label">Your name</label>
          <input
            className="input landing-input"
            type="text"
            maxLength={16}
            placeholder="e.g. Alice"
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={busy}
            // Phase 46: only autofocus with a real keyboard — on phones the
            // soft keyboard would cover half the landing page on load.
            ref={(el) => {
              if (el && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
                el.focus();
              }
            }}
          />

          <button
            className="btn btn-primary landing-cta"
            disabled={!canSubmit}
            onClick={() => onCreate(trimmedName, piece)}
          >
            Create new game
            <span className="landing-cta-meta">Play as {pieceName(piece)}</span>
          </button>

          <div className="landing-divider"><span>or join</span></div>

          <label className="landing-field-label">Room code</label>
          <div className="landing-join-row">
            <input
              className="input mono landing-input landing-input-code"
              type="text"
              maxLength={8}
              placeholder="ABC234"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              // Phase 46: mobile keyboard ergonomics — caps keyboard, no
              // autocorrect fighting the code, "go" key joins directly.
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
              onKeyDown={(e) => {
                if (e.key === "Enter" && canSubmit && code.trim().length >= 4) {
                  onJoin(code.trim(), trimmedName, piece);
                }
              }}
              disabled={busy}
              style={{ textTransform: "uppercase" }}
            />
            <button
              className="btn btn-secondary landing-join-btn"
              disabled={!canSubmit || code.trim().length < 4}
              onClick={() => onJoin(code.trim(), trimmedName, piece)}
            >
              Join
            </button>
          </div>

          {error && <div className="error landing-error">{error}</div>}

          {/* Solo practice: jump straight into the Rent Gulag arena vs a
              stationary dummy — no lobby, no second player. */}
          <div className="landing-divider"><span>or test</span></div>
          <button
            className="btn btn-secondary landing-test-duel"
            disabled={busy}
            onClick={onTestDuel}
            title="Drop solo into the Rent Gulag arena against a practice dummy"
          >
            ⚔ Test 1v1 — Rent Gulag
          </button>
        </section>

        <section className="landing-card-v2 landing-col-picker">
          <div className="lobby-card-head">
            <span className="lobby-card-eyebrow">Your token</span>
            <span className="lobby-card-meta">{pieceName(piece)}</span>
          </div>
          <Suspense
            fallback={
              <div className="token-picker" aria-hidden>
                <div className="token-picker-stage" />
              </div>
            }
          >
            <TokenPicker
              myPiece={piece}
              takenByOthers={[]}
              busy={busy}
              onPick={(p) => setPiece(p)}
            />
          </Suspense>
        </section>
      </div>
    </div>
  );
}
