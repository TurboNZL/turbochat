# Handoff

State at the end of session 7. Read `CLAUDE.md` first; this file lists what is not done or not verified, so the next session can start from it. Update it as items are finished.

## Checked against a real deployment
A live instance (Cloudflare mode, server 2026.12.2) was exercised from a headless browser with a virtual passkey: invite sign-up, open channel, send, reply, edit, sticker upload and send, prefix search. No "null" or "undefined" text and no script errors. This was one phone-sized viewport only.

## Not done
- **Remove a member from a group.** There is no API or UI for it, and an owner cannot remove an account that is no longer usable. Needed: owner-only remove (and leave), with the live `group.update` event. Test accounts created during testing currently stay in the member list.
- **Tweaks from the owner.** A list is coming from them; start from it.
- **Flash on the Android rear camera** reported not working (the front flash is the app's white screen). Ideas: keep the torch on while the camera is open, and show a toast when no torch is available. Needs a real device to confirm.
- QR image for TOTP set-up.
- Per-channel mute.
- Native clients (Android, Debian), later.
- Engine `docs/CLOUDFLARE.md`: add a note never to replace a shared `cloudflared` service.

## Not verified (never run for real)
- Push delivery to Apple, Google or Mozilla. Only tested against a stand-in service; the service worker `push` and `notificationclick` handlers and the Settings card were never exercised in a browser.
- Real camera and torch, MediaRecorder output on phones, iOS permission prompts, iOS PWA install.
- Installer on a clean machine, and the dedicated `turbochat-tunnel` unit on a machine that already runs another `cloudflared` service (restore steps are in the session notes, not here).
- Cloudflare provisioning against the real API (only a local fake).
- GitHub workflows (`build.yml`, `pages.yml`) on GitHub.
- View-once finalisation after the 5 minute window.
- Live updates through Cloudflare's WebSocket path from a second device.

## Known test flake
About one e2e run in four failed once at a `waitForSelector` and passed on rerun; probably the 200 ms search debounce.

## Notes for testing against a live instance
- Sign-up needs a setup code (first account) or a single-use invite; a closed browser loses its virtual passkey and session, so do the whole test in one script.
- Display names are unique; a taken name returns 400 "that name is taken".
