import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
// Phase 15: design-system + UI polish layer (loaded after the inline base CSS).
import "./design-system.css";
import "./phase24.css";
import "./phase26.css";
// Phase 29: draggable HUD panels + token identity.
import "./phase29.css";
// Phase 30: dice readout banner.
import "./phase30.css";
// Phase 32: lobby revamp — token picker + gold/navy glassmorphism.
import "./phase32.css";
// Phase 33: settle-debts modal must not block sell/mortgage/trade.
import "./phase33.css";
// Phase 34: per-property income on My Properties + payment-received toast.
import "./phase34.css";
// Phase 35: payment FX boost — bigger pill, screen flash, outbound "you paid" toast.
import "./phase35.css";
// Phase 41: Free Parking pot HUD pill.
import "./phase41.css";
// Phase 42: AFK auto-action countdown (subtle pill + prominent self banner).
import "./phase42.css";
// Phase 43: visual trade UI — property cards, color bands, current rent, mortgage overlay.
import "./phase43.css";
// Phase 44: interaction-feel polish — tactile buttons, panel depth, spring entrances.
import "./phase44.css";
// Phase 45: depth + glow micro-animations — panel elevation, turn halo, money ticks.
import "./phase45.css";
// Phase 46: mobile layer — portrait/landscape layout surgery, touch ergonomics,
// safe areas, blur removal on coarse pointers. Loaded last so it wins ties.
import "./phase46.css";
// Phase 47: desktop/tablet overlap + z-order repair (audited ladder).
import "./phase47.css";
// Phase 48: measured mobile fixes — dock vs toolbar overlap, chat/action-bar
// clearance, unconditional compact dock cards on phones.
import "./phase48.css";
// Phase 49: mobile dock readability — vertical toolbar column, flexing
// cards with name ellipsis.
import "./phase49.css";
// Phase 50: graphics quality control popover.
import "./phase50.css";
// Phase 50b: dedicated mobile HUD shell.
import "./mobileShell.css";
// Phase 55b: Rent Gulag duel controls + HUD.
import "./duelControls.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
