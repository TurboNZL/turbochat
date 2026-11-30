# turbochat: project handoff

Read this first, then `PROJECT_BRIEF.md`. This file is the running state and decision log: update it whenever a decision or the state changes.

## STANDING RULE: no personal context in the repo
This is a general-purpose small-group messenger. **Nothing in this repository may state or imply who it is for, why it was made, or any relationship between its users**: not in code, comments, docs, README, UI text, config, test data, commit messages, PR text or issue text. Describe features, never motives. Use neutral placeholder names (`alice`, `bob`). If the user shares personal context in a session, do not copy it into any file. Check every diff for this before committing.

## Engine
Loosely pinned to TurboNZL/turboengine (`.turboengine.json`). Reference, not dependency. Follow its server conventions (`docs/SERVER_APPS.md`, `docs/PORTS.md`) where they fit a Rust server; ignore the Node-specific parts.

## Decisions made (don't re-ask)
| Topic | Decision |
|---|---|
| Server | Rust (axum, rusqlite/SQLite WAL + FTS5), single binary, Raspberry Pi 5, Debian 13 aarch64 |
| Clients | Web first (plain TypeScript/ES modules, no framework, installable PWA, must work on iOS Safari/PWA). Later: native Android, Debian (systemd user service, memory-lean, instant notifications), iOS if feasible |
| Hosting | Client on Cloudflare Pages; `/api/*` and WebSocket proxied by a Pages Function to a `cloudflared` tunnel to the Pi. Server must reject requests lacking a secret header injected by that Function, plus per-IP rate limits, body limits, auth before work |
| Data | One folder chosen at setup (external drive, never the SD card); config pointer in `/etc/turbochat/config.toml` |
| Git flow | No pull requests and no auto-pr: commit and push straight to `main`. `prebuilt-release` stays (it is what gives vYYYY.M.N numbering and build reuse): `build.yml` builds on every push and a push to `main` reuses the earlier build of the same commit (`scripts/ci/reuse-build.mjs`, direct-push variant). GitHub Actions settings already done by the owner |
| Port | 47904, `TURBOCHAT_PORT`, listens on 127.0.0.1 by default |
| Encryption | No E2EE. Server-side plaintext with full-text search (FTS5). TLS to Cloudflare |
| Search | Server-side full-text with `from:`, `in:`, `has:`, `before:`, `after:` filters |
| Structure | Groups of up to 10 members; each group has multiple channels |
| Media | Quick-capture camera (double-tap an empty area), photo/video, filters, stickers. Saved and searchable by default; view-once and time-limited as options. Front camera uses screen flash; rear uses torch where supported (iOS 17.4+ torch constraint, feature-detected) |
| Deleting | Own message: delete for everyone. Others' messages: delete for me only. Full chat deletion available. Local file export of a chat |
| Auth | Account creation only with a passkey. Devices without one use QR (phone-as-authenticator). Settings can enable TOTP + username as an extra sign-in method. New-device linking by approval from a logged-in device so Linux isn't a login hassle |
| Calling | Not in v1 |
| Screenshot blocking | Not doing it |

## Repo layout
- `server/`: Rust server (`config.rs`, `db.rs` migrations, `setup.rs` interactive storage setup, `main.rs`)
- `web/public/`: placeholder dark-only PWA shell; `web/functions/api/[[path]].js`: the Pages Function that proxies `/api` with the secret header and the Access service token
- `server/src/cloudflare.rs`: provisioning through the Cloudflare API (tunnel, DNS, Access, Pages, deploy) following engine `docs/CLOUDFLARE.md`
- `.github/workflows/build.yml` (versioned builds + release), `pages.yml` (site deploy on push to main)
- `docs/screenshots/`: README images (regenerate with Playwright against a running server when the UI changes)
- Cloudflare provisioning: tested only against a local fake of the API (`TURBOCHAT_CF_API` overrides the base URL), never against real Cloudflare. Endpoint shapes were checked against Cloudflare's docs. Policy is an account-level `non_identity` policy with a `service_token` rule
- Workflows: YAML-valid, reuse script unit tested; never run on GitHub
- `scripts/install.sh`: one-line installer

## What exists and is tested
- `GET /api/health`, static client serving with index fallback, env overrides
- Schema v1 (users, groups, members, channels, messages, per-user hidden, FTS5 kept in sync by triggers): unit tested
- `turbochat-server setup [--lan]` (data folder, port, lan/cloudflare mode; warns if on the system disk; in cloudflare mode saves the tunnel token to `/etc/turbochat/tunnel-token` 0600 and generates `proxy_secret`)
- Secret-header gate: with `proxy_secret` set, requests without `x-turbochat-origin` get 404 (tested by hand)
- `scripts/install.sh` (`--lan` skips Cloudflare; installs cloudflared from the .deb and the tunnel service): syntax-checked only, not run on a Pi

## Not built yet
Passkey auth, TOTP, device linking, groups/channels/messages API, WebSocket, search API, media, stickers, delete/export, the real client, Pages Function proxy + secret-header check, rate limiting, release pipeline (the installer falls back to building from source until a release asset exists).

## Session log
- Session 1: skeleton, schema, setup CLI, installer, placeholder client.
- Session 2: Cloudflare mode in the installer, secret-header gate, Pages Function, dark client, README with screenshots.
