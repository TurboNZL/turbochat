// End-to-end check with a real browser: virtual passkeys, a fake camera, two users, search, deletes, media, stickers.
// Run: NODE_PATH=$(npm root -g) node test/e2e.mjs   (needs a built server: cargo build)
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright'); // resolved through NODE_PATH
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';

const PORT = 47971, BASE = `http://localhost:${PORT}`, DATA = '/tmp/turbochat-e2e', SHOTS = process.env.SHOTS;
rmSync(DATA, { recursive: true, force: true }); mkdirSync(DATA, { recursive: true });
const server = spawn('./target/debug/turbochat-server', ['run'], {
  env: { ...process.env, TURBOCHAT_CONFIG: '/nonexistent', TURBOCHAT_DATA: DATA, TURBOCHAT_PORT: String(PORT), TURBOCHAT_PUBLIC_URL: BASE, TURBOCHAT_WEB: 'web/public', TURBOCHAT_PUSH_ALLOW_INSECURE: '1' }, stdio: ['ignore', 'inherit', 'inherit'] });
await new Promise((r) => setTimeout(r, 1500));

const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const pages = [];
const step = (m) => console.log('  ok -', m);
async function user(name, mobile) {
  const ctx = await browser.newContext({ viewport: mobile ? { width: 390, height: 780 } : { width: 1100, height: 700 }, deviceScaleFactor: 2, permissions: ['camera', 'microphone'], acceptDownloads: true });
  const page = await ctx.newPage(); pages.push([name, page]);
  page.on('pageerror', (e) => console.log(`[${name}] pageerror`, e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log(`[${name}] console`, m.text()); });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  return { name, ctx, page };
}
const api = (page, method, path, body) => page.evaluate(async ([m, p, b]) => { const r = await fetch('/api' + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; }, [method, path, body]);

try {
  // ---- first account with the setup code
  const alice = await user('alice', false);
  await alice.page.goto(BASE);
  await alice.page.waitForSelector('text=First account');
  const code = readFileSync(`${DATA}/setup-code`, 'utf8').trim();
  await alice.page.fill('input[placeholder="Your name"]', 'Alice');
  await alice.page.fill('input[placeholder^="Setup code"]', 'wrong');
  await alice.page.click('text=Create account with a passkey');
  await alice.page.waitForSelector('text=wrong setup code');
  step('wrong setup code is refused');
  await alice.page.fill('input[placeholder^="Setup code"]', code);
  await alice.page.click('text=Create account with a passkey');
  await alice.page.waitForSelector('text=New group');
  step('first account created with a passkey, signed in');

  // sign out, then in again with the passkey (discoverable)
  await alice.page.click('button[aria-label="Settings"]');
  await alice.page.click('section.card >> text=Sign out'); await alice.page.click('.bt-window >> button:has-text("Sign out")');
  await alice.page.waitForSelector('text=Sign in with a passkey');
  await alice.page.click('text=Sign in with a passkey');
  await alice.page.waitForSelector('text=New group');
  step('signed out and back in with the passkey');

  // ---- group, channels, invite
  await alice.page.click('text=New group');
  await alice.page.fill('.bt-window input', 'Home'); await alice.page.click('.bt-window >> text=Create');
  await alice.page.waitForSelector('.chan.on:has-text("general")');
  await alice.page.click('button[title="New chat"]');
  await alice.page.fill('.bt-window input', 'cat photos'); await alice.page.click('.bt-window >> text=Create');
  await alice.page.waitForSelector('.chan:has-text("cat-photos")');
  step('group and a second channel created');
  // dialogs must not print the word "null" (Element.append stringifies null)
  await alice.page.click('button[title="Invite"]'); await alice.page.waitForSelector('.bt-window');
  assert.ok(!/null/.test(await alice.page.innerText('.bt-window')), 'invite dialog has no "null"');
  await alice.page.click('.bt-window >> text=Close');
  const groups = (await api(alice.page, 'GET', '/groups')).body;
  const gid = groups[0].id;
  const inv = (await api(alice.page, 'POST', `/groups/${gid}/invites`, { hours: 1, max_uses: 1 })).body.code;

  // ---- second user joins by invite, on a phone-sized screen
  const bob = await user('bob', true);
  await bob.page.goto(`${BASE}/?invite=${inv}`);
  await bob.page.fill('input[placeholder="Your name"]', 'Bob');
  await bob.page.click('text=Create account with a passkey');
  await bob.page.waitForSelector('.chan:has-text("general")');
  step('second account created through an invite and joined the group');
  assert.equal((await api(bob.page, 'POST', '/auth/register/start', { name: 'Eve', code: inv })).status, 403);
  step('the invite cannot be used twice');
  await alice.page.waitForSelector('.ghead:has-text("2/10")');
  step('live update: group shows 2 members');

  // ---- chat live both ways
  await alice.page.click('.chan:has-text("general")');
  await bob.page.click('.chan:has-text("general")');
  await alice.page.fill('textarea', 'who wants tuna tonight?'); await alice.page.keyboard.press('Enter');
  await bob.page.waitForSelector('.bubble:has-text("who wants tuna tonight?")');
  await bob.page.fill('textarea', 'me! tuna pasta please'); await bob.page.keyboard.press('Enter');
  await alice.page.waitForSelector('.bubble:has-text("tuna pasta please")');
  step('messages arrive live in both directions');

  // reply and edit
  await bob.page.click('.bubble:has-text("who wants tuna") .text', { button: 'right' }); await bob.page.click('.ctx >> text=Reply');
  await bob.page.fill('textarea', 'also pickles'); await bob.page.keyboard.press('Enter');
  await alice.page.waitForSelector('.quote:has-text("who wants tuna")');
  await alice.page.click('.bubble.mine:has-text("who wants tuna") .text', { button: 'right' }); await alice.page.click('.ctx >> text=Edit');
  await alice.page.fill('.bt-window input', 'who wants salmon tonight?'); await alice.page.click('.bt-window >> text=Save');
  await bob.page.waitForSelector('.bubble:has-text("salmon"):has-text("edited")');
  step('reply quoting and live edit');

  // ---- search
  await alice.page.click('.pane button[aria-label="Search this chat"]');
  await alice.page.fill('.searchlayer input', 'salm');
  await alice.page.waitForSelector('.hit:has-text("Bob") >> nth=0', { timeout: 1 }).catch(() => {});
  await alice.page.waitForSelector('.hit mark:has-text("salm")');
  await alice.page.fill('.searchlayer input', 'from:bob tuna');
  await alice.page.waitForSelector('.hit:has-text("Bob")');
  if (SHOTS) await alice.page.screenshot({ path: `${SHOTS}/search.png` });
  assert.equal(await alice.page.locator('.hit').count(), 1);
  await alice.page.fill('.searchlayer input', 'from:alice pasta');
  await alice.page.waitForSelector('text=No matches');
  step('search: prefix match, from: filter, and filters exclude correctly');
  await alice.page.fill('.searchlayer input', 'from:bob tuna');
  await alice.page.click('.hit >> nth=0');
  await alice.page.waitForSelector('.bubble.flash');
  step('clicking a result jumps to the message');

  // ---- camera: double tap, filter, flash, photo, send as saved
  await bob.page.click('.chan:has-text("general")').catch(() => {});
  const box = await bob.page.locator('.msgs').boundingBox();
  await bob.page.mouse.click(box.x + box.width / 2, box.y + 10); await bob.page.mouse.click(box.x + box.width / 2, box.y + 10);
  await bob.page.waitForSelector('.cam .cam-view');
  step('double tap on empty space opens the camera');
  await bob.page.click('.filters >> text=Noir');
  await bob.page.click('.cam-top >> text=Off'); // flash on
  await bob.page.waitForTimeout(1200);
  const px = await bob.page.evaluate(() => { const c = document.querySelector('.cam-view'); const g = document.createElement('canvas'); g.width = 4; g.height = 4; const x = g.getContext('2d'); x.drawImage(c, 0, 0, 4, 4); const d = x.getImageData(0, 0, 4, 4).data; return [c.width, c.height, d[0], d[1], d[2]]; });
  assert.ok(px[0] > 100, 'canvas has video size');
  assert.ok(Math.abs(px[2] - px[3]) < 6 && Math.abs(px[3] - px[4]) < 6, `Noir filter is greyscale (${px.slice(2)})`);
  step(`live preview renders ${px[0]}x${px[1]} through the filter (grey)`);
  if (SHOTS) await bob.page.screenshot({ path: `${SHOTS}/camera.png` });
  await bob.page.locator('.shutter').dispatchEvent('pointerdown'); await bob.page.locator('.shutter').dispatchEvent('pointerup');
  await bob.page.waitForSelector('.cam-review img');
  await bob.page.fill('.cam-review input', 'fresh catch');
  await bob.page.click('.cam-review >> text=Send');
  await alice.page.click('.chan:has-text("general")').catch(() => {});
  await alice.page.waitForSelector('img.photo');
  await alice.page.waitForSelector('.bubble:has-text("fresh catch")');
  const loaded = await alice.page.evaluate(() => { const i = document.querySelector('img.photo'); return i.complete && i.naturalWidth; });
  assert.ok(loaded > 100); step(`photo sent from the camera and shown to the other user (${loaded}px wide)`);

  // video: hold the shutter
  await bob.page.mouse.click(box.x + box.width / 2, box.y + 10); await bob.page.mouse.click(box.x + box.width / 2, box.y + 10);
  await bob.page.waitForSelector('.cam .cam-view');
  await bob.page.waitForTimeout(800);
  await bob.page.locator('.shutter').dispatchEvent('pointerdown');
  await bob.page.waitForTimeout(1800);
  await bob.page.locator('.shutter').dispatchEvent('pointerup');
  await bob.page.waitForSelector('.cam-review video');
  await bob.page.click('.cam-review .chip'); // saved -> 10 seconds
  await bob.page.click('.cam-review >> text=Send');
  await alice.page.waitForSelector('video.photo');
  const vr = await api(alice.page, 'GET', '/channels/' + (await api(alice.page, 'GET', '/groups')).body[0].channels[0].id + '/messages');
  const vm = vr.body.find((m) => m.kind === 'video');
  assert.ok(vm.expires_at, 'timed video has an expiry');
  const range = await alice.page.evaluate(async (id) => { const r = await fetch('/api/media/' + id, { headers: { Range: 'bytes=0-99' } }); return [r.status, r.headers.get('content-range')]; }, vm.media_id);
  assert.equal(range[0], 206); step(`video recorded by holding the shutter, sent as timed; Range requests work (${range[1]})`);

  // ---- view once
  const ch = (await api(alice.page, 'GET', '/groups')).body[0].channels[0].id;
  const blob = await bob.page.evaluate(async () => { const c = document.createElement('canvas'); c.width = 64; c.height = 64; c.getContext('2d').fillRect(0, 0, 64, 64); const b = await new Promise((r) => c.toBlob(r, 'image/png')); const r = await fetch('/api/media?kind=image', { method: 'POST', headers: { 'content-type': 'image/png' }, body: b }); return (await r.json()).id; });
  await api(bob.page, 'POST', `/channels/${ch}/messages`, { kind: 'image', media_id: blob, mode: 'view_once', body: 'secret' });
  await alice.page.waitForSelector('text=Tap to view photo');
  const mid = (await api(alice.page, 'GET', `/channels/${ch}/messages`)).body.find((m) => m.view_once).id;
  assert.equal((await api(alice.page, 'GET', '/media/' + blob)).status, 404, 'view-once media is not fetchable before opening');
  await alice.page.click('text=Tap to view photo');
  await alice.page.waitForSelector('.bt-window .once img');
  assert.ok(!/null/.test(await alice.page.innerText('.bt-window')), 'view-once dialog has no "null"');
  await alice.page.click('.bt-window >> text=Close');
  await alice.page.waitForSelector('text=Opened');
  assert.equal((await api(alice.page, 'POST', `/messages/${mid}/open`)).status, 409);
  step('view-once: locked until opened, opens once, second open refused');

  // ---- stickers
  await alice.page.click('button[aria-label="Emoji, stickers and GIFs"]'); await alice.page.click('.tab[aria-label="Stickers and saved GIFs"]');
  const [chooser] = await Promise.all([alice.page.waitForEvent('filechooser'), alice.page.click('.tile.add')]);
  await chooser.setFiles({ name: 'blob.png', mimeType: 'image/png', buffer: Buffer.from(await alice.page.evaluate(() => { const c = document.createElement('canvas'); c.width = 80; c.height = 60; const x = c.getContext('2d'); x.fillStyle = '#f90'; x.fillRect(0, 0, 80, 60); return c.toDataURL('image/png').split(',')[1]; }), 'base64') });
  await alice.page.waitForSelector('.stickers .tile:not(.add) img', { timeout: 4000 }).catch(async (e) => { throw new Error('sticker not added; toast: ' + (await alice.page.locator('.toast').allInnerTexts()).join('|')); });
  await alice.page.click('.stickers .tile:not(.add)');
  await bob.page.waitForSelector('img.sticker');
  step('sticker added to the library and sent');

  // ---- screenshots for the README (before the deletes below)
  if (SHOTS) {
    await alice.page.waitForTimeout(500);
    await alice.page.screenshot({ path: `${SHOTS}/chat-desktop.png` });
    await bob.page.screenshot({ path: `${SHOTS}/chat-phone.png` });
  }

  // ---- delete rules
  const aliceMsg = (await api(alice.page, 'GET', `/channels/${ch}/messages`)).body.find((m) => m.author === 'Alice' && m.kind === 'text');
  const bobMsg = (await api(alice.page, 'GET', `/channels/${ch}/messages`)).body.find((m) => m.author === 'Bob' && m.kind === 'text');
  assert.equal((await api(alice.page, 'DELETE', `/messages/${bobMsg.id}?scope=everyone`)).status, 403);
  assert.equal((await api(alice.page, 'DELETE', `/messages/${bobMsg.id}?scope=me`)).status, 200);
  assert.ok(!(await api(alice.page, 'GET', `/channels/${ch}/messages`)).body.some((m) => m.id === bobMsg.id));
  assert.ok((await api(bob.page, 'GET', `/channels/${ch}/messages`)).body.some((m) => m.id === bobMsg.id));
  assert.equal((await api(alice.page, 'DELETE', `/messages/${aliceMsg.id}?scope=everyone`)).status, 200);
  assert.ok(!(await api(bob.page, 'GET', `/channels/${ch}/messages`)).body.some((m) => m.id === aliceMsg.id));
  step("delete rules: others' messages only for me, yours for everyone");
  const hits = (await api(alice.page, 'GET', '/search?q=salmon')).body;
  assert.equal(hits.length, 0); step('deleted messages leave the search index');

  // ---- export and clear
  const exp = await api(alice.page, 'GET', `/channels/${ch}/export?format=txt`).then(() => alice.page.evaluate(async (c) => (await fetch(`/api/channels/${c}/export?format=txt`)).text(), ch));
  assert.match(exp, /Bob: /); step('export as text');
  await api(alice.page, 'POST', `/channels/${ch}/clear`);
  assert.equal((await api(alice.page, 'GET', `/channels/${ch}/messages`)).body.length, 0);
  assert.ok((await api(bob.page, 'GET', `/channels/${ch}/messages`)).body.length > 0);
  step('clear chat affects only the person who cleared it');

  // ---- timed messages are swept (the video was sent with a 10 second life)
  const gone = async () => !(await api(bob.page, 'GET', `/channels/${ch}/messages`)).body.some((m) => m.kind === 'video');
  for (let i = 0; i < 45 && !(await gone()); i++) await bob.page.waitForTimeout(1000);
  assert.ok(await gone(), 'timed video was removed');
  assert.equal((await api(bob.page, 'GET', '/media/' + vm.media_id)).status, 404);
  step('timed message and its file are removed by the sweeper');

  // ---- authorisation
  const eve = await user('eve', false); await eve.page.goto(BASE);
  assert.equal((await api(eve.page, 'GET', `/channels/${ch}/messages`)).status, 401);
  assert.equal((await api(eve.page, 'GET', '/media/' + blob)).status, 401);
  step('signed-out callers get 401');

  // ---- TOTP
  await bob.page.click('button[aria-label="Settings"]').catch(async () => { await bob.page.click('.back'); await bob.page.click('button[aria-label="Settings"]'); });
  const t = await api(bob.page, 'POST', '/me/totp/start', { username: 'bobby' });
  assert.equal(t.status, 200);
  const { createHmac } = await import('node:crypto');
  const unb32 = (s) => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, v = 0; const out = []; for (const c of s) { v = (v << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); };
  const totp = (secret, step) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(step)); const d = createHmac('sha1', unb32(secret)).update(b).digest(); const o = d[19] & 15; return String(((d.readUInt32BE(o) & 0x7fffffff) % 1000000)).padStart(6, '0'); };
  const step0 = Math.floor(Date.now() / 30000);
  assert.equal((await api(bob.page, 'POST', '/me/totp/finish', { code: '000000' })).status, 400);
  assert.equal((await api(bob.page, 'POST', '/me/totp/finish', { code: totp(t.body.secret, step0) })).status, 200);
  const e2 = await user('bobby-laptop', false); await e2.page.goto(BASE);
  assert.equal((await api(e2.page, 'POST', '/auth/totp', { username: 'bobby', code: totp(t.body.secret, step0) })).status, 401, 'a code cannot be used twice');
  assert.equal((await api(e2.page, 'POST', '/auth/totp', { username: 'bobby', code: totp(t.body.secret, step0 + 1) })).status, 200);
  assert.equal((await api(e2.page, 'GET', '/me')).body.user.name, 'Bob');
  step('TOTP: enabled with a code, sign-in by username + code works once per code');


  // ---- admin panel API
  assert.equal((await api(alice.page, 'GET', '/me')).body.user.admin, true, 'the first account is an admin');
  assert.equal((await api(bob.page, 'GET', '/me')).body.user.admin, false);
  assert.equal((await api(bob.page, 'GET', '/admin/users')).status, 403);
  const bobId = (await api(bob.page, 'GET', '/me')).body.user.id, aliceId = (await api(alice.page, 'GET', '/me')).body.user.id;
  assert.equal((await api(alice.page, 'GET', '/admin/users')).body.length >= 2, true);
  assert.equal((await api(alice.page, 'POST', `/admin/users/${bobId}/admin`, { admin: true })).status, 200);
  assert.equal((await api(bob.page, 'GET', '/admin/users')).status, 200);
  assert.equal((await api(alice.page, 'POST', `/admin/users/${bobId}/admin`, { admin: false })).status, 200);
  assert.equal((await api(alice.page, 'DELETE', `/admin/users/${aliceId}`)).status, 400, 'cannot delete yourself');
  assert.equal((await api(bob.page, 'DELETE', `/admin/users/${aliceId}`)).status, 403);
  // a throwaway account: delete it and check its messages and sessions go
  const invD = (await api(alice.page, 'POST', `/groups/${gid}/invites`, { hours: 1, max_uses: 1 })).body.code;
  const dave = await user('dave', true); await dave.page.goto(`${BASE}/?invite=${invD}`);
  await dave.page.fill('input[placeholder="Your name"]', 'Dave'); await dave.page.click('text=Create account with a passkey');
  await dave.page.waitForSelector('.chan:has-text("general")');
  await api(dave.page, 'POST', `/channels/${ch}/messages`, { body: 'dave was here', kind: 'text' });
  const daveId = (await api(dave.page, 'GET', '/me')).body.user.id;
  assert.equal((await api(alice.page, 'DELETE', `/admin/users/${daveId}`)).status, 200);
  assert.equal((await api(dave.page, 'GET', '/me')).body.user, null, 'deleted account is signed out');
  assert.ok(!(await api(alice.page, 'GET', `/channels/${ch}/messages`)).body.some((m) => m.body === 'dave was here'), 'their messages are gone');
  assert.equal((await api(alice.page, 'GET', '/search?q=dave')).body.length, 0);
  await dave.ctx.close();
  step('admin: only admins reach the panel, promote and demote, delete an account with its messages');

  // ---- read receipts: opt-in on both sides, moved only by sending
  assert.deepEqual((await api(bob.page, 'GET', `/channels/${ch}/reads`)).body, []);
  await api(alice.page, 'PATCH', '/me/settings', { read_receipts: true });
  const m1 = (await api(alice.page, 'POST', `/channels/${ch}/messages`, { body: 'receipt probe 1', kind: 'text' })).body;
  assert.deepEqual((await api(alice.page, 'GET', `/channels/${ch}/reads`)).body.map((r) => r.user_id), [aliceId], 'alone, only your own marker');
  assert.deepEqual((await api(bob.page, 'GET', `/channels/${ch}/reads`)).body, [], 'bob has not opted in, so he sees nothing');
  await api(bob.page, 'PATCH', '/me/settings', { read_receipts: true });
  const m2 = (await api(bob.page, 'POST', `/channels/${ch}/messages`, { body: 'receipt probe 2', kind: 'text' })).body;
  const rr = (await api(alice.page, 'GET', `/channels/${ch}/reads`)).body.find((r) => r.name === 'Bob');
  assert.equal(rr.message_id, m2.id, 'sending moves the marker to the new message');
  assert.ok(m2.id > m1.id);
  await api(bob.page, 'PATCH', '/me/settings', { read_receipts: false });
  assert.ok(!(await api(alice.page, 'GET', `/channels/${ch}/reads`)).body.some((r) => r.name === 'Bob'), 'turning it off removes the marker');
  await api(alice.page, 'PATCH', '/me/settings', { read_receipts: false });
  step('read receipts: opt-in only, moved by sending, removed when switched off');

  // ---- UI: emoji tray, swipe to reply, lightbox, search thumbnails, background, ring light
  await alice.page.reload(); await alice.page.waitForSelector('.chan:has-text("general")');
  await alice.page.click('.chan:has-text("general")');
  await alice.page.click('button[aria-label="Emoji, stickers and GIFs"]');
  await alice.page.click('.emo >> nth=0');
  assert.notEqual(await alice.page.inputValue('.composer textarea'), '', 'an emoji lands in the message box');
  await alice.page.fill('.composer textarea', ''); await alice.page.click('button[aria-label="Emoji, stickers and GIFs"]');
  await alice.page.evaluate(() => {
    const b = document.querySelector('.bubble:not(.mine)'); const r = b.getBoundingClientRect();
    const ev = (t, x) => b.dispatchEvent(new PointerEvent(t, { pointerType: 'touch', pointerId: 7, clientX: x, clientY: r.top + 10, bubbles: true }));
    ev('pointerdown', r.left + 10); ev('pointermove', r.left + 40); ev('pointermove', r.left + 90); ev('pointerup', r.left + 90);
  });
  await alice.page.waitForSelector('.replybar:not([hidden])');
  step('emoji tray inserts at the cursor; swiping a message starts a reply');
  await alice.page.click('.replybar button'); 
  await alice.page.evaluate(async (c) => {
    const cv = document.createElement('canvas'); cv.width = 640; cv.height = 480; const x = cv.getContext('2d'); x.fillStyle = '#c33'; x.fillRect(0, 0, 640, 480);
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg'));
    const up = await (await fetch('/api/media?kind=image', { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: blob })).json();
    await fetch(`/api/channels/${c}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'image', media_id: up.id, body: 'lightbox probe' }) });
  }, ch);
  await alice.page.waitForSelector('img.photo');
  await alice.page.click('img.photo >> nth=0'); await alice.page.waitForSelector('.lightbox img');
  const lb = await alice.page.locator('.lightbox img').boundingBox(); assert.ok(lb.width > 300, 'lightbox shows the picture large');
  await alice.page.keyboard.press('Escape'); await alice.page.waitForSelector('.lightbox', { state: 'detached' });
  await alice.page.click('.side button[aria-label="Search all chats"]'); await alice.page.fill('.searchlayer input', 'has:photo');
  await alice.page.waitForSelector('.hit .thumb'); await alice.page.click('.searchlayer .bar button');
  step('lightbox opens large; photo results in search show thumbnails');
  await alice.page.evaluate((c) => localStorage.setItem('chat-bg:' + c, JSON.stringify({ type: 'preset', value: 'Aurora' })), ch);
  await alice.page.reload(); await alice.page.waitForSelector('.msgs.has-bg').catch(() => {}); await alice.page.click('.chan:has-text("general")');
  assert.ok(await alice.page.locator('.msgs.has-bg').count(), 'chat background applies');
  assert.equal((await api(alice.page, 'GET', '/gifs/status')).body.enabled, false, 'GIFs are off until an admin adds a key');
  assert.equal((await api(bob.page, 'PUT', '/admin/gif-key', { key: 'abc' })).status, 403);
  assert.equal((await api(alice.page, 'PUT', '/admin/gif-key', { key: 'abc123' })).body.enabled, true);
  assert.equal((await api(alice.page, 'POST', '/gifs/import', { url: 'https://evil.example.org/x.gif' })).status, 400, 'only Giphy addresses are fetched');
  await api(alice.page, 'PUT', '/admin/gif-key', { key: '' });
  step('background preset applies (per chat); GIF key is admin-only and imports are limited to Giphy');
  // search prompts, context menu, saving a picture to stickers, no lifetime chip by default
  await alice.page.click('.side button[aria-label="Search all chats"]');
  await alice.page.waitForSelector('.hints .sug:has-text("from:")');
  await alice.page.click('.hints .sug:has-text("from:")'); await alice.page.waitForSelector('.hints .sug:has-text("Bob")');
  await alice.page.click('.hints .sug:has-text("Bob")');
  assert.match(await alice.page.inputValue('.searchlayer input'), /^from:Bob $/);
  await alice.page.click('.searchlayer .bar button');
  assert.equal(await alice.page.locator('.lifetime:visible').count(), 0, 'the lifetime chip only shows when it is not Saved');
  await alice.page.click('img.photo >> nth=0'); await alice.page.keyboard.press('Escape');
  await alice.page.click('.bubble:has(img.photo)', { button: 'right', position: { x: 6, y: 6 } });
  await alice.page.click('.ctx >> text=Save to stickers'); await alice.page.waitForSelector('.toast:has-text("Saved to your stickers")');
  assert.ok((await api(alice.page, 'GET', '/stickers')).body.length >= 2, 'a picture from a chat joins the stickers');
  step('search shows filter buttons as you type; right click menu saves a picture to stickers');

  // ---- feedback toolbar as a plugin: someone who had the old built-in toolbar set up gets the plugin downloaded and switched on,
  // with the same repository and token. GitHub is stubbed: reads of the plugin folder answer with the plugin files from
  // FEEDBACK_PLUGIN (a turboengine-extras/Plugins/feedback-toolbar folder; the step is skipped without it), writes are recorded.
  const pluginDir = process.env.FEEDBACK_PLUGIN;
  if (pluginDir) {
    assert.equal(await alice.page.locator('.fb-bar').count(), 0, 'no toolbar without the plugin');
    const puts = [];
    const files = { 'plugin.json': readFileSync(pluginDir + '/plugin.json', 'utf8'), 'index.js': readFileSync(pluginDir + '/index.js', 'utf8') };
    await alice.ctx.route('https://api.github.com/**', (route) => {
      const u = new URL(route.request().url()), name = u.pathname.split('/').pop();
      if (route.request().method() === 'PUT') { puts.push({ url: u.href, body: route.request().postDataJSON() }); return route.fulfill({ status: 201, contentType: 'application/json', body: '{}' }); }
      if (u.pathname.includes('/turboengine-extras/contents/Plugins/feedback-toolbar/') && files[name]) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ encoding: 'base64', content: Buffer.from(files[name]).toString('base64'), sha: 'x' }) });
      return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
    });
    await alice.page.evaluate(() => { localStorage.setItem('feedback.on', '1'); localStorage.setItem('feedback.repo', 'octo/feedback'); localStorage.setItem('feedback.token', 'tok'); });
    await alice.page.reload(); await alice.page.waitForSelector('.fb-bar', { timeout: 15000 });
    assert.equal(await alice.page.evaluate(() => localStorage.getItem('feedback.on')), null, 'the old keys are gone once moved');
    assert.match(await alice.page.evaluate(() => location.search), /screen=/, 'the screen is in the address, so marks keep to their screen');
    await alice.page.click('.fb-bar button:has-text("Note")'); await alice.page.mouse.click(600, 300);
    await alice.page.fill('.fb-note textarea', 'cover is cut off'); await alice.page.click('.fb-note button:has-text("Save")');
    await alice.page.waitForSelector('.fb-pin');
    await alice.page.waitForTimeout(2500); // the screenshot is taken a moment after a mark
    await alice.page.click('.fb-bar button:has-text("Send")');
    for (let i = 0; i < 50 && puts.length < 2; i++) await alice.page.waitForTimeout(200);
    assert.ok(puts.length >= 2 && puts.every((p) => p.url.includes('/repos/octo/feedback/contents/')), 'notes went to the repository from the old settings');
    await alice.page.evaluate(() => { const on = JSON.parse(localStorage.getItem('turbo.plugins.on') || '{}'); on.feedback = false; localStorage.setItem('turbo.plugins.on', JSON.stringify(on)); });
    await alice.page.reload(); await alice.page.waitForSelector('.chan');
    assert.equal(await alice.page.locator('.fb-bar').count(), 0);
    step('feedback toolbar plugin: moved from the old settings, a note is sent to the chosen repository');
  }

  // ---- push notifications: a stand-in push service receives, we decrypt with an independent implementation
  const received = [];
  const pushSrv = http.createServer((req, res) => { const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => { received.push({ headers: req.headers, body: Buffer.concat(chunks), url: req.url }); res.writeHead(201); res.end(); }); });
  await new Promise((r) => pushSrv.listen(47981, '127.0.0.1', r));
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const authSecret = crypto.randomBytes(16);
  const b64 = (b) => Buffer.from(b).toString('base64url');
  const sub = { endpoint: 'http://127.0.0.1:47981/push/bob-device', keys: { p256dh: b64(ecdh.getPublicKey()), auth: b64(authSecret) } };
  assert.equal((await api(bob.page, 'POST', '/push/subscribe', { endpoint: 'https://evil.example.org/x', keys: sub.keys })).status, 400);
  assert.equal((await api(bob.page, 'POST', '/push/subscribe', sub)).status, 200);
  const vkey = (await api(alice.page, 'GET', '/push/key')).body.key;
  const decrypt = (body) => {
    const salt = body.subarray(0, 16), idlen = body[20], asPub = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
    const secret = ecdh.computeSecret(asPub);
    const ikm = Buffer.from(crypto.hkdfSync('sha256', secret, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), asPub]), 32));
    const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
    const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
    const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(ct.subarray(-16));
    const pt = Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]);
    assert.equal(pt.at(-1), 2); return JSON.parse(pt.subarray(0, -1).toString());
  };
  // Bob is online (live socket): no push
  await api(alice.page, 'POST', `/channels/${ch}/messages`, { body: 'ping while online', kind: 'text' });
  await alice.page.waitForTimeout(1500);
  assert.equal(received.length, 0, 'no push while the user has a live connection');
  // Bob goes offline: push arrives
  await bob.page.goto('about:blank'); await alice.page.waitForTimeout(800);
  await api(alice.page, 'POST', `/channels/${ch}/messages`, { body: 'dinner at seven?', kind: 'text' });
  for (let i = 0; i < 30 && !received.length; i++) await alice.page.waitForTimeout(200);
  assert.equal(received.length, 1, 'one push arrived');
  const r = received[0];
  assert.equal(r.headers['content-encoding'], 'aes128gcm'); assert.equal(r.url, '/push/bob-device');
  const note = decrypt(r.body);
  assert.equal(note.title, 'Alice · general'); assert.equal(note.body, 'dinner at seven?'); assert.match(note.url, /^\/\?channel=\d+$/);
  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(r.headers.authorization);
  assert.equal(k, vkey);
  const [h64, c64, s64] = jwt.split('.'); const pub = Buffer.from(vkey, 'base64url');
  const jwk = { kty: 'EC', crv: 'P-256', x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)) };
  assert.ok(crypto.verify('sha256', Buffer.from(`${h64}.${c64}`), { key: crypto.createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(s64, 'base64url')), 'VAPID signature verifies with the published key');
  assert.equal(JSON.parse(Buffer.from(c64, 'base64url')).aud, 'http://127.0.0.1:47981');
  step('push: stored only for allowed services, skipped while online, delivered encrypted (decrypted independently) with a valid VAPID signature');
  // a calls410 subscription is removed: the push service answers 410 once and is never called again
  let calls410 = 0;
  pushSrv.removeAllListeners('request'); pushSrv.on('request', (req, res) => { calls410++; req.resume(); res.writeHead(410); res.end(); });
  await api(alice.page, 'POST', `/channels/${ch}/messages`, { body: 'one more', kind: 'text' });
  for (let i = 0; i < 30 && !calls410; i++) await alice.page.waitForTimeout(200);
  assert.equal(calls410, 1); await alice.page.waitForTimeout(500);
  await api(alice.page, 'POST', `/channels/${ch}/messages`, { body: 'and another', kind: 'text' });
  await alice.page.waitForTimeout(1500);
  assert.equal(calls410, 1, 'no second call after the 410');
  step('a 410 from the push service prunes the subscription');
  pushSrv.close();

  console.log('\nALL CHECKS PASSED');
} catch (e) {
  console.error('\nFAILED:', e.message.split('\n')[0]); process.exitCode = 1;
  for (const [n, p] of pages) console.error(`[${n}] page says:`, (await p.innerText('body').catch(() => '?')).replace(/\s+/g, ' ').slice(0, 300));
} finally {
  await browser.close(); server.kill();
}
