# Rest Monopoly

A multiplayer 3D property board game with a twist.

Built by [restneeded](https://github.com/restneeded).

When you land on someone else's place, you do not just pay. You fight. **Rent Gulag** drops both players into a real time 1v1 arena. Win the fight and the rent is gone. Lose and you pay what you owed. Everyone else in the room watches.

This repo is the full stack: Node server, Vite React client, shared deterministic duel sim, and the board game engine that freezes while the Gulag runs.

---

## What you get

**The board**
Server authoritative multiplayer Monopoly style loop. Lobbies, rejoin, trades, bankruptcy, Free Parking pot, Chance and Community Chest, physics dice, and a polished 3D table with day night atmosphere.

**The Gulag**
Landing on an owned, unmortgaged property can start a duel instead of an instant charge. Owner HP scales with houses and hotels. Lander win waives rent. Owner win runs the same rent charge path as normal (including "cannot afford" and bankruptcy). Disconnect and idle rules are built so rage quit cannot dodge payment.

**The tech angle**
One shared `duel-sim` runs on server and client. Server owns truth at 30 Hz. Clients predict and reconcile so it still feels snappy. Spectators get the same authoritative stream.

---

## Stack

| Layer | Tech |
| --- | --- |
| Server | Node, Express, Socket.IO, TypeScript |
| Client | Vite, React 18, Three.js / R3F, Socket.IO client |
| Process | PM2 (`ecosystem.config.cjs`) |
| Deploy shape | nginx static client + loopback API (port 4101) |

---

## Repo layout

```
server/     game engine, duel runtime, tests
client/     3D board + Rent Gulag UI
docs/       Rent Gulag architecture notes
ecosystem.config.cjs
```

---

## Quick start

### Requirements
Node 20+ recommended. Two terminals.

### Server

```sh
cd server
npm ci
npm run build
npm start
```

Listens on `127.0.0.1:4101` by default (`PORT` env overrides).

### Client

```sh
cd client
npm ci
npm run dev
```

Open the Vite URL. Point the client at your server host if you are not on the default local setup.

### Production style

```sh
cd server && npm ci && npm run build
cd ../client && npm ci && npm run build
pm2 start ecosystem.config.cjs
```

Serve `client/dist` with nginx (or any static host) and proxy Socket.IO / API to the Node process. Set `MONOPOLY_DEBUG=1` only if you want debug socket hooks (already on in the sample PM2 env).

---

## How Rent Gulag fits the turn loop

1. Player lands on owned property with rent greater than zero.
2. Server checks `shouldDuel` (owner present, not bankrupt, not mortgaged, under concurrent duel cap).
3. If eligible, `beginDuel` parks the room at turn phase `dueling` and starts a 30 Hz `DuelRuntime`.
4. Clients mount the lazy duel layer on `duel:start`. Combatants send `duel:input`. Others spectate.
5. On resolve: lander win waives rent; owner win calls the same `tryDeductOrPend` path as a normal landing.
6. Board AFK and game actions stay frozen for the whole room until the duel ends.

There is also a solo **Test 1v1** practice path (training dummy, no rent) for gun feel without a full lobby.

---

## Config knobs (env)

All optional. Defaults live in `server/src/duel.ts`.

| Variable | Role |
| --- | --- |
| `MONOPOLY_DUEL_LANDER_HP` | Attacker spawn HP |
| `MONOPOLY_DUEL_BASE_HP` | Owner bare lot HP |
| `MONOPOLY_DUEL_HP_PER_HOUSE` | Extra owner HP per house |
| `MONOPOLY_DUEL_HOTEL_BONUS` | Extra owner HP for hotel |
| `MONOPOLY_DUEL_TICK_HZ` | Sim rate |
| `MONOPOLY_DUEL_MAX_CONCURRENT` | Cap across rooms |
| `MONOPOLY_DUEL_MAX_MS` | Hard duel wall clock |
| `MONOPOLY_DUEL_ROUND_MS` | Round length before pressure |
| `MONOPOLY_DEBUG` | Debug socket helpers |

---

## Tests

Server suites cover rent, buildings, cards, bankruptcy, rejoin, AFK, and duel rent / disconnect / determinism. From `server/`:

```sh
node --test dist/**/*.test.js
```

(or your local pattern after `npm run build`; several suites are plain Node scripts next to the sources depending on how you wire them)

Keep `server/src/duel-sim.ts` and `client/src/duel-sim.ts` in lockstep. The sim sync test exists so prediction does not drift from authority.

---

## Status

This project went deep on presentation and netcode (phases well into the 60s). The board game and Gulag wiring are real. Live hosting was retired from the original VPS path; this public tree is the recovery + continue point.

Still worth finishing in play: gun feel balance, map readability, two browser end to end rent duel smoke, and a clean public deploy.

---

## License and credit

Personal / portfolio project by **restneeded**. Monopoly is a trademark of its owners. This is an independent fan style multiplayer engine, not affiliated with Hasbro.

If you fork it, keep the duel sim honest: server decides money. Clients only send intent.
