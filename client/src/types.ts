// Types shared between client and server.
// KEEP IN SYNC with server/src/index.ts (Player + Room).

export type Phase = "lobby" | "in-game";

export interface Player {
  socketId: string;
  name: string;
  color: string;
  isHost: boolean;
}

export interface Room {
  code: string;
  players: Player[];
  phase: Phase;
  createdAt: number;
}

export const TOKEN_COLORS = [
  "#e74c3c", // red
  "#3498db", // blue
  "#2ecc71", // green
  "#f1c40f", // yellow
  "#e67e22", // orange
  "#9b59b6", // purple
  "#1abc9c", // cyan
  "#fd79a8", // pink
] as const;

export type AckOk<T = unknown> = { ok: true } & T;
export type AckErr = { ok: false; error: string };
export type Ack<T = unknown> = AckOk<T> | AckErr;
