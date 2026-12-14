# Handoff

State at the end of session 7. Read `CLAUDE.md` first; this file lists what is not done or not verified, so the next session can start from it. Update it as items are finished.

## Checked against a real deployment
A live instance (Cloudflare mode, server 2026.12.2) was exercised from a headless browser with a virtual passkey: invite sign-up, open channel, send, reply, edit, sticker upload and send, prefix search. No "null" or "undefined" text and no script errors. This was one phone-sized viewport only.

## Not done
- **Remove a member from a group.** There is no API or UI for it, and an owner cannot remove an account that is no longer usable. Needed: owner-only remove (and leave), with the live `group.update` event. Test accounts created during testing currently stay in the member list.
- **Owner's tweak list, session 8.** Done (tested in headless Chromium only, never on a phone): swipe to reply, larger photos plus a full-screen viewer, emoji picker (also stickers and GIF tabs), photo/sticker thumbnails in search, chat backgrounds (per chat, per device, set from the chat menu), opt-in read receipts, ring light option, chat names without `#`, one search per scope, no brand or status dot, admin panel and `turbochat-server admin <name>`, a clearer push-registration error. **Not done:** camera AR filters (needs a face-landmark model plus a WebGL overlay system; a project of its own), GIFs: no keyless GIF search exists, so the Stickers tab takes uploaded GIFs and any picture or GIF in a chat can be saved with right click, Save to stickers; online GIF search appears only if an admin adds a Giphy key (untested against real Giphy), and push registration still fails where the browser cannot reach its push service (Brave without the Google push toggle).
- **Feedback toolbar (now a plugin, 2026-12-14).** Settings > Plugins downloads it from `TurboNZL/turboengine-extras/Plugins/feedback-toolbar`; a device that had the old built-in toolbar set up gets it downloaded and switched on once, with the same repository and token. Marks are per screen (`?screen=chats`, `chat`, `settings`...). Checked in a DOM emulator (migration, download, Plugins card); the e2e step (`FEEDBACK_PLUGIN=<folder>`) was written but not run (no Chromium where it was made); never run on a phone or against real GitHub.
- **Admin.** `is_admin` on users; the first account and the existing owner are admins after the migration. Admins can promote, demote and delete accounts (messages and files go with them; groups they created pass to another member).
- **Read receipts.** Opt-in per user. The marker moves only when the user sends a message or opens a view-once item (everything before it counts as read). Only users who opted in see markers.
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
- GitHub workflows (`build.yml`) on GitHub.
- View-once finalisation after the 5 minute window.
- Live updates through Cloudflare's WebSocket path from a second device.

## Known test flake
About one e2e run in four failed once at a `waitForSelector` and passed on rerun; probably the 200 ms search debounce.

## Notes for testing against a live instance
- Sign-up needs a setup code (first account) or a single-use invite; a closed browser loses its virtual passkey and session, so do the whole test in one script.
- Display names are unique; a taken name returns 400 "that name is taken".
