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
- `.github/workflows/build.yml` (versioned builds + release); the site is built by Cloudflare Pages itself from this repo (root `web`, output `public`), connected by `setup` or in the dashboard
- `docs/screenshots/`: README images (regenerate with Playwright against a running server when the UI changes)
- Cloudflare provisioning: tested only against a local fake of the API (`TURBOCHAT_CF_API` overrides the base URL), never against real Cloudflare. Endpoint shapes were checked against Cloudflare's docs. Policy is an account-level `non_identity` policy with a `service_token` rule
- Workflows: YAML-valid, reuse script unit tested; never run on GitHub
- `scripts/install.sh`: one-line installer

## What exists and is tested
`test/e2e.mjs` drives a real Chromium with virtual passkeys and a fake camera through two users: passkey sign-up with a setup code, sign-out and discoverable sign-in, invite sign-up (single use), group and channel creation, live messages, reply, edit, prefix/`from:` search and result jump, double-tap camera, WebGL filter (checked by pixel), flash button, photo and held-shutter video capture, Range requests, timed expiry swept after 10s, view-once (locked, opens once, second open 409), stickers, delete rules (others' for me only, own for everyone, index cleaned), export, clear-for-me, 401 when signed out, TOTP enable and sign-in (a code works once), push (disallowed endpoints refused, skipped while the user is online, delivered encrypted, decrypted by an independent Node implementation, VAPID signature verified, 410 prunes the subscription). One run in four failed once at a `waitForSelector` and passed on rerun; cause not found (probably the 200ms search debounce).
Unit tests: RFC 8291 Appendix A push encryption vector, endpoint allowlist, TOTP against the RFC 6238 vector, base32, query parser, FTS quoting, dates, schema/index sync. Cloudflare provisioning: only against a local fake. Installer: syntax-checked only.

## Not built yet or not verified
QR image for TOTP; per-channel mute; real push delivery (only tested against a stand-in service, never against Apple/Google/Mozilla; the service worker `push` and `notificationclick` handlers and the Settings card were not exercised in a browser); view-once finalisation by the sweeper (5 minute window, not waited for in tests); the real iPhone/Android experience (torch, MediaRecorder mp4, iOS permission prompts, PWA install) is untested; the installer and workflows have never run for real; no end-to-end encryption (decision: server-side plaintext search).

## Gotchas learned
- webauthn-rs registers non-discoverable credentials by default: the client forces `residentKey: required`, and drops `mediation: conditional` from the login options, or username-less sign-in cannot find the passkey.
- The user handle given at registration must be stored (`users.uuid`) or login finds nothing.
- `Element.append(array)` stringifies the array: spread it. (Bit us twice.)
- `.append` of an invite-joined account: registration already consumes the invite, so the client must not join again.
- iOS drops push subscriptions whose pushes do not show a notification, so the service worker always shows one; the server skips users with a live socket instead.
- `http://<lan ip>` is not a secure context: no passkeys, camera or PWA install. Cloudflare mode (https) or an https proxy is needed.

- Re-running `turbochat-server setup` used to flip a Cloudflare install to LAN mode (default answer was `lan`, `proxy_secret` dropped); it now defaults to the current data folder, port, mode and address.
- Cloudflare Pages caches static files in browsers for 4 hours by default: `web/public/_headers` sets `no-cache`.
- `modal()` used native `Element.append` with null children, which prints the word "null". Only real nodes go to `append`; `h()` skips nulls itself. `test/e2e.mjs` now checks dialogs for it.
- A message that arrives while a channel's history is still loading was overwritten by the history reply (race, found by e2e). `openChannel` and `reload` merge live messages in.
- Cloudflare setup: dashboard menu names differ between Cloudflare's own doc versions, and account-owned tokens verify at a different endpoint than user tokens, so `/user/tokens/verify` failing is not fatal. Setup runs a read-only permission preflight that names missing permissions. The by-hand path cites Cloudflare's guides.
- **Never touch the machine's existing `cloudflared` service.** The installer once ran `cloudflared service uninstall` then `install` with this app's token, which replaced the tunnel the owner's other apps (same Pi) were using and took them down. This app's tunnel is its own unit, `turbochat-tunnel`, with the token in `/etc/turbochat/tunnel.env` (0600). Any step that would stop, replace or edit shared system services must be avoided or confirmed first.

## Session log
- 2026-12-14: the built-in feedback toolbar is replaced by the turboengine `plugins` module and the feedback plugin. See docs/PLUGINS.md. `web/plugins/` holds the module sources (copied from the engine through TurboViewer, plus this app's `host.ts` and `boot.ts`) and builds `web/public/js/vendor/plugins.js` (committed; the client still has no build step). `js/plugins.js` is the app side: Settings > Plugins card, a plugin's page as its own screen, starting plugins after the app draws, moving the old `feedback.*` keys once, and putting the screen in the address (`?screen=`) so the plugin keeps marks per screen. Removed: `js/feedback*.js`, `vendor/html-to-image.js` (the plugin brings its own), `test/feedbackPure.test.mjs`.
- Session 10: first feedback pass handled. Looks now come from the engine's themes (vendored in `web/public/vendor/turbothemes`, picker in Settings > Appearance; built-in styles Liquid Glass, Play, Jam, Groove, Wired, Expressive; no extras pack is named or installed by the app, per the engine's rule: users can only add one by typing a repository, which this app does not offer yet). App CSS uses the engine tokens; `h()` in `util.js` maps `.btn`/`.ghost`/inputs/cards onto the hook classes. Chat info screen (`js/info.js`), real switch inputs, confirmations on sign out / notifications off / admin changes, chats open at the bottom.
- Session 9: feedback toolbar ported from the engine module (`web/public/js/feedback*.js`, Settings > Feedback toolbar; html-to-image 1.11.13 vendored in `js/vendor/`, loaded only when a screenshot is taken). Debug recorder not ported (it is specific to another app's cards).
- Session 8: owner's tweak list (see HANDOFF.md): admin panel and `admin` command, read receipts, GIF proxy, emoji tray, swipe to reply, backgrounds, icon set and theme.
- Session 1: skeleton, schema, setup CLI, installer, placeholder client.
- Session 7 (see HANDOFF.md for open items): installer no longer replaces the shared cloudflared service (it did, and took down other apps' tunnels).
- Session 6: fixed "null" in dialogs and the history-load race; Cloudflare walkthrough rewritten around Cloudflare's own guides with a permission preflight (still only tested against a fake).
- Session 5: first real deployment checked from outside (turbochat.prismalite.org via Pages and tunnel): works; setup re-run keeps its mode; `_headers` added.
- Session 4: Web Push (VAPID + RFC 8291 in Rust, curl delivery, allowlisted endpoints, online users skipped), Settings card, service worker handlers, PNG icons.
- Session 3: accounts (passkeys, TOTP), groups/channels/messages API, WebSocket, search, media + Range, stickers, view-once/timed, export/clear, full web client with camera, e2e test.
- Session 2: Cloudflare mode in the installer, secret-header gate, Pages Function, dark client, README with screenshots.
