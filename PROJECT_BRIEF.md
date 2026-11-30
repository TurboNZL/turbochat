# turbochat: project brief

## Goal
A lightweight self-hosted group messenger: persistent channels with strong search, plus fast photo and video capture.

## Rules that must not be broken
- No personal context anywhere in the repo (see `CLAUDE.md`).
- All data under one folder on the external drive.
- The client must stay fast to start: no framework, no large bundles.

## Architecture
Rust server (axum + SQLite) on a Pi behind a Cloudflare tunnel; static web client on Cloudflare Pages with `/api` proxied through a Pages Function. Native clients later speak the same HTTP/WebSocket API.

## Roadmap
1. Auth (passkeys, device linking, TOTP) 2. Groups, channels, messages, WebSocket, search 3. Camera capture, filters, stickers, view-once/timed media 4. Deletion and export 5. Push notifications 6. Native clients
