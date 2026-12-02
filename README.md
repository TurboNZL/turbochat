<h1 align="center">turbochat</h1>

<p align="center">
A small, fast, self-hosted group messenger.<br>
Rust server, SQLite full-text search, installable dark-mode web client.
</p>

<p align="center">
  <img src="docs/screenshots/chat-desktop.png" alt="Desktop chat view" width="560">
  &nbsp;
  <img src="docs/screenshots/chat-phone.png" alt="Phone chat view" width="220">
</p>

<p align="center">
  <img src="docs/screenshots/search.png" alt="Search with a from: filter" width="400">
  &nbsp;
  <img src="docs/screenshots/camera.png" alt="Camera with filters and flash" width="200">
</p>

<p align="center"><sub>Screenshots are taken by the end-to-end test against the real app. The camera shows the browser's built-in test pattern instead of a real camera.</sub></p>

---

## Overview

| | |
|---|---|
| Server | Rust (axum), one binary, SQLite in WAL mode with FTS5 search, WebAuthn passkeys |
| Client | Plain ES modules, no framework and no build step, installable PWA, dark only |
| Hosting | Raspberry Pi 5, Debian 13; client on Cloudflare Pages, API through a Cloudflare Tunnel |
| Storage | Everything in one folder you choose, intended for an external drive |

### Features

- Groups of up to 10 members, each with multiple channels; groups are joined by single-use invite links
- Live messages over a WebSocket, replies, edit, and unread markers
- Search across everything you can see, with `from:`, `in:`, `has:`, `before:` and `after:` filters, quoted phrases and prefix matching
- Camera: double tap empty space, tap for a photo, hold for a video, eight live filters, flash (torch on the back camera where the browser allows it, screen flash otherwise), front and back switch
- Photos and videos are saved by default; each message can instead be view-once or disappear after 10 seconds, an hour or a day
- Stickers: add your own pictures and send them
- Delete your own messages for everyone, delete anyone's for yourself, clear a chat for yourself, delete a channel or group, export a chat as text or JSON
- Sign-in with passkeys only for new accounts; optional username and authenticator code (TOTP) from settings; extra passkeys for other devices
- Push notifications (standard Web Push, encrypted end to the device) when a message arrives while the app is closed; not sent while the app is open
- Installable dark-mode PWA with an offline shell and home-screen icons

### Not built yet

Calling, native clients, notifications for individual channels or quiet hours, key backup of messages (there is no end-to-end encryption: the server stores plain text so it can search it), QR code image for TOTP setup (the secret and an `otpauth://` link are shown), rate limiting beyond the auth and send endpoints.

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
3. Creates the Pages project with `ORIGIN_URL`, `ORIGIN_SECRET` and the service token as variables, attaches your domain and creates its DNS record, and connects it to this repository so every push to `main` rebuilds the site (root `web`, output `public`, no build command). Cloudflare only allows that after its GitHub app has been authorised for the repository once; if it is not, setup prints the steps and carries on.
4. Uploads the site once with `wrangler` (installs Node if needed) and installs the tunnel service on the Pi.

Running it again updates what exists and rotates the service token secret. Leaving the token blank walks you through the same steps by hand.

Port numbers must be unique on a machine. Change the port in `/etc/turbochat/config.toml` or with `TURBOCHAT_PORT`.

## Configuration

| Setting | Environment variable | Default |
|---|---|---|
| Data folder | `TURBOCHAT_DATA` | chosen at setup |
| Port | `TURBOCHAT_PORT` | `47904` |
| Listen address | `TURBOCHAT_HOST` | `127.0.0.1` (`0.0.0.0` in LAN mode) |
| Client folder | `TURBOCHAT_WEB` | set in LAN mode |

Health check: `GET /api/health`.

## Notifications

Turn them on per device in Settings. Browsers only send pushes to installed apps on some platforms: on iPhone (iOS 16.4 or newer) add the app to the Home Screen first and open it from there. The server signs pushes with a key pair kept in the data folder (`vapid.key`), and only talks to the real push services (Google, Mozilla, Apple, Microsoft). Message text passes through those services encrypted, so they cannot read it.

## Passkeys need https

Browsers only allow passkeys, the camera and installing the app on a secure address. `https://` addresses qualify, and so does `http://localhost` on the machine itself. A plain `http://192.168.x.x` address on your network does not. The easy way to get https is Cloudflare mode. In LAN mode, setup asks for the address people will use and you put your own https reverse proxy in front.

## Develop

```bash
cargo test
node --test test/reuse-build.test.mjs
NODE_PATH=$(npm root -g) node test/e2e.mjs   # real browser, virtual passkeys, fake camera (needs Playwright)
TURBOCHAT_DATA=/tmp/turbochat TURBOCHAT_WEB=$PWD/web/public cargo run -p turbochat-server
```

## Releases

Versions are `vYYYY.M.N`. Every push builds; a push to `main` publishes a release, reusing the build of the same commit when an earlier push already made it.

## License

MIT
