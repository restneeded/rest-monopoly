# Multiplayer 3D Monopoly

Phase 1: hello-world deploy. Stub backend (Express + Socket.IO ping/pong), stub
frontend (Vite + React + R3F placeholder scene), deployed end-to-end through
nginx + Let's Encrypt at https://monopoly.rest.dedyn.io/.

## Layout

```
server/   Node + Express + Socket.IO (TypeScript -> dist/)
client/   Vite + React + TS + R3F (-> dist/, served static by nginx)
ecosystem.config.cjs   PM2 config (server only)
```

## Live infra (VPS 1, 187.77.207.25)

- Subdomain: `monopoly.rest.dedyn.io` (deSEC A record, ttl 3600)
- Backend: PM2 app `monopoly-server`, loopback `127.0.0.1:4101`
- nginx vhost: `/etc/nginx/sites-available/monopoly.rest.dedyn.io.conf`
- Cert: Let's Encrypt via `acme.sh` + `dns_desec` DNS-01

## Build

```sh
cd server && npm ci && npm run build
cd ../client && npm ci && npm run build
```

## Run (production, on VPS 1)

```sh
pm2 start ecosystem.config.cjs
pm2 save
```

## v0.1 protocol

- HTTP `GET /healthz` -> `{"ok":true}` (loopback only; not proxied through nginx)
- Socket.IO: client emits `ping`, server replies `pong` with `{ t: <ms> }`
