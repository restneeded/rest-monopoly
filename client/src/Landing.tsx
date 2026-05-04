// Landing view: name input + color picker + create/join controls.

import { useState } from "react";
import { TOKEN_COLORS } from "./types";

interface Props {
  initialName: string;
  initialColor: string;
  busy: boolean;
  error: string | null;
  onCreate: (name: string, color: string) => void;
  onJoin: (code: string, name: string, color: string) => void;
}

export function Landing({ initialName, initialColor, busy, error, onCreate, onJoin }: Props) {
  const [name, setName] = useState(initialName);
  const [color, setColor] = useState(initialColor);
  const [code, setCode] = useState("");

  const trimmedName = name.trim();
  const canSubmit = trimmedName.length > 0 && !busy;

  return (
    <div className="card">
      <h1 style={{ margin: "0 0 8px" }}>MONOPOLY</h1>
      <p style={{ margin: "0 0 24px", color: "#b8c4d6", letterSpacing: "0.05em", textAlign: "center", fontSize: 13 }}>
        Atlantic City &middot; Multiplayer 3D
      </p>

      <label className="lbl">Your name</label>
      <input
        className="input"
        type="text"
        maxLength={16}
        placeholder="e.g. Alice"
        value={name}
        onChange={(e) => setName(e.target.value)}
        disabled={busy}
      />

      <label className="lbl" style={{ marginTop: 16 }}>Token color</label>
      <div className="swatches">
        {TOKEN_COLORS.map((c) => (
          <button
            key={c}
            className={`swatch ${color === c ? "swatch-on" : ""}`}
            style={{ background: c }}
            aria-label={`Pick ${c}`}
            disabled={busy}
            onClick={() => setColor(c)}
          />
        ))}
      </div>

      <div className="row" style={{ marginTop: 24 }}>
        <button
          className="btn btn-primary"
          disabled={!canSubmit}
          onClick={() => onCreate(trimmedName, color)}
        >
          Create new game
        </button>
      </div>

      <div className="divider"><span>or</span></div>

      <label className="lbl">Room code</label>
      <div className="row">
        <input
          className="input mono"
          type="text"
          maxLength={8}
          placeholder="ABC234"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          disabled={busy}
          style={{ flex: 1, textTransform: "uppercase" }}
        />
        <button
          className="btn btn-secondary"
          disabled={!canSubmit || code.trim().length < 4}
          onClick={() => onJoin(code.trim(), trimmedName, color)}
        >
          Join
        </button>
      </div>

      {error && <div className="error">{error}</div>}
    </div>
  );
}
