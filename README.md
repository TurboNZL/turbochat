<h1 align="center">turbochat</h1>

<p align="center">
A small, fast, self-hosted group messenger.<br>
Rust server, SQLite full-text search, installable dark-mode web client.
</p>

<p align="center">
  <img src="docs/screenshots/phone.png" alt="Phone view of the web client" width="240">
  &nbsp;&nbsp;
  <img src="docs/screenshots/desktop.png" alt="Desktop view of the web client" width="520">
</p>

<p align="center"><sub>Current state: the server and a status page. Sign-in and chat features are in progress.</sub></p>

---

## Overview

| | |
|---|---|
| Server | Rust (axum), a single static binary, SQLite in WAL mode with FTS5 search |
| Client | Plain TypeScript and ES modules, no framework, installable PWA, dark only |
| Hosting | Raspberry Pi 5, Debian 13; client on Cloudflare Pages, API through a Cloudflare Tunnel |
| Storage | Everything in one folder you choose, intended for an external drive |

### Planned features

- Groups of up to 10 members, each with multiple channels
- Fast search across all messages with `from:`, `in:`, `has:`, `before:` and `after:` filters
- Quick camera capture, filters, stickers, and photos or videos that can be saved, view-once or time-limited
- Passkey sign-in, optional TOTP, and device linking by approval
- Delete your own messages for everyone, delete others' for yourself, export any chat to a file

## Install the server

On a Raspberry Pi or any Debian machine:

```bash
curl -fsSL https://raw.githubusercontent.com/TurboNZL/turbochat/main/scripts/install.sh | sudo bash
```

For a home-network-only install, skipping every Cloudflare question:

```bash
curl -fsSL https://raw.githubusercontent.com/TurboNZL/turbochat/main/scripts/install.sh | sudo bash -s -- --lan
```

The installer asks where to store data (use the external drive), whether to use Cloudflare or stay on the LAN, and then installs and starts a systemd service. Running it again updates the program and keeps your data.

### Access modes

| Mode | What it does |
|---|---|
| `lan` | Serves the client and API on `0.0.0.0:47904`. Do not forward this port from your router. |
| `cloudflare` | Listens on `127.0.0.1` only. The client is served by Cloudflare Pages and a Pages Function forwards `/api` to a hidden tunnel hostname. The server answers 404 to every request without a secret header, and Cloudflare Access (a service token) sits in front of the tunnel hostname as a second lock. |

#### Cloudflare, automated

Choose `cloudflare` in the installer and paste a Cloudflare API token. The token is used for that run only and is never saved. It needs these permissions:

- Account: Cloudflare Tunnel (Edit), Access: Apps and Policies (Edit), Access: Service Tokens (Edit), Cloudflare Pages (Edit)
- Zone: DNS (Edit), Zone (Read)

The installer then does everything in the engine's `docs/CLOUDFLARE.md` that applies:

1. Creates the tunnel, routes the hidden hostname to the server and creates its DNS record.
2. Creates an Access service token, a Service Auth policy that selects it, and the Access application on the hidden hostname.
3. Creates the Pages project with `ORIGIN_URL`, `ORIGIN_SECRET` and the service token as variables, attaches your domain and creates its DNS record.
4. Uploads the site with `wrangler` (installs Node if needed) and installs the tunnel service on the Pi.

Running it again updates what exists and rotates the service token secret. Leaving the token blank walks you through the same steps by hand.

To have every push to `main` update the site, set the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` and the repository variable `PAGES_PROJECT`.

Port numbers must be unique on a machine. Change the port in `/etc/turbochat/config.toml` or with `TURBOCHAT_PORT`.

## Configuration

| Setting | Environment variable | Default |
|---|---|---|
| Data folder | `TURBOCHAT_DATA` | chosen at setup |
| Port | `TURBOCHAT_PORT` | `47904` |
| Listen address | `TURBOCHAT_HOST` | `127.0.0.1` (`0.0.0.0` in LAN mode) |
| Client folder | `TURBOCHAT_WEB` | set in LAN mode |

Health check: `GET /api/health`.

## Develop

```bash
cargo test
node --test test/reuse-build.test.mjs
TURBOCHAT_DATA=/tmp/turbochat TURBOCHAT_WEB=$PWD/web/public cargo run -p turbochat-server
```

## Releases

Versions are `vYYYY.M.N`. Every push builds; a push to `main` publishes a release, reusing the build of the same commit when an earlier push already made it.

## License

MIT
