// The signed-in app: groups and channels, messages, search, composer, stickers, camera.
import { get, post, patch, del, upload, connect } from './api.js';
import { h, $, clear, timeOf, dayOf, left, modal, dialog, toast, contextMenu } from './util.js';
import { openInfo } from './info.js';
import { openCamera, MODES, modeLabel, modeToApi } from './camera.js';
import { openSettings } from './settings.js';
import { icon } from './icons.js';
import { EMOJI, CATEGORY_ICON, list as emojiList, recent as recentEmoji, remember as rememberEmoji } from './emoji.js';
import { applyBackground, openBackgroundPicker } from './background.js';

export function mountChat(root, me, onLogout) {
  const S = { groups: [], channel: null, group: null, msgs: [], unread: new Set(), mode: 'saved', reply: null, jumped: false, online: false, stickers: null, loadingOlder: false, atStart: false, reads: [], modes: {}, fresh: new Set(), tray: null, trayTab: 'emoji', gif: null };
  const el = {};
  const find = (id) => S.groups.flatMap((g) => g.channels.map((c) => ({ c, g }))).find((x) => x.c.id === id);

  // ---------- layout
  el.side = h('aside', { class: 'side' });
  el.title = h('div', { class: 'title', role: 'button', tabindex: '0', 'aria-label': 'Chat info', onclick: () => showInfo() });
  el.msgs = h('div', { class: 'msgs' });
  el.replyBar = h('div', { class: 'replybar', hidden: true });
  el.input = h('textarea', { rows: 1, placeholder: 'Message', maxLength: 4000, enterKeyHint: 'send' });
  el.modeBtn = h('button', { class: 'chip lifetime', title: 'Message lifetime for this chat', onclick: pickMode, hidden: true }, modeLabel(S.mode));
  el.stickerPanel = h('div', { class: 'tray', hidden: true });
  el.file = h('input', { type: 'file', accept: 'image/*,video/*', hidden: true, onchange: onFile });
  el.status = h('div', { class: 'offline', hidden: true }, 'Reconnecting…');
  const ib = (name, label, fn, cls = '') => h('button', { class: 'icon ' + cls, 'aria-label': label, title: label, onclick: fn }, icon(name));
  el.pane = h('main', { class: 'pane' },
    h('header', { class: 'bar' },
      ib('back', 'Back', () => app.dataset.view = 'list', 'back'), el.title, h('div', { class: 'grow' }),
      ib('search', 'Search this chat', () => openSearch(S.channel ? `in:${S.channel.name} ` : '')),
      ib('users', 'Chat info', showInfo)),
    el.status, el.msgs, el.replyBar, el.stickerPanel,
    h('div', { class: 'composer' },
      ib('camera', 'Camera', () => camera()),
      ib('plus', 'Attach a photo or video', () => el.file.click()),
      el.input, el.modeBtn,
      ib('smile', 'Emoji, stickers and GIFs', toggleTray, 'tray-btn'),
      h('button', { class: 'send', 'aria-label': 'Send', onclick: sendText }, icon('send', 20)), el.file));
  const app = h('div', { class: 'app', dataset: { view: 'list' } }, el.side, el.pane);
  clear(root).append(app);

  el.input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendText(); } });
  el.input.addEventListener('input', () => { el.input.style.height = 'auto'; el.input.style.height = Math.min(140, el.input.scrollHeight) + 'px'; });

  // double tap on empty space opens the camera
  let lastTap = { t: 0, x: 0, y: 0 };
  el.msgs.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target.closest('.bubble, button, a, img, video, input, textarea')) { lastTap.t = 0; return; }
    const now = Date.now();
    if (now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40) { lastTap.t = 0; camera(); }
    else lastTap = { t: now, x: e.clientX, y: e.clientY };
  });
  // Opening a chat lands on the newest message. Photos and videos change the height as they load, so keep the end in view until the person scrolls.
  const toEnd = () => { if (S.stick) el.msgs.scrollTop = el.msgs.scrollHeight; };
  for (const t of ['load', 'loadedmetadata']) el.msgs.addEventListener(t, toEnd, true);
  for (const t of ['wheel', 'touchstart', 'pointerdown', 'keydown']) el.msgs.addEventListener(t, () => { S.stick = false; }, { passive: true });
  el.msgs.addEventListener('scroll', () => { if (el.msgs.scrollTop < 80 && !S.loadingOlder && !S.atStart && S.msgs.length) loadOlder(); });

  // ---------- sidebar
  function renderSide() {
    clear(el.side).append(
      h('header', { class: 'bar side-bar' },
        h('button', { class: 'searchbox', 'aria-label': 'Search all chats', onclick: () => openSearch() }, icon('search', 18), h('span', {}, 'Search')),
        h('button', { class: 'icon', 'aria-label': 'Settings', title: 'Settings', onclick: () => openSettings({ me, onLogout, refresh: async () => { await loadGroups(); await loadReads(); renderMsgs('keep', el.msgs.scrollHeight); }}) }, icon('settings'))),
      h('div', { class: 'groups' }, S.groups.length ? S.groups.map(groupBlock) : h('p', { class: 'empty' }, 'No groups yet. Create one or join with an invite code.')),
      h('div', { class: 'row pad foot' }, h('button', { class: 'btn', onclick: newGroup }, 'New group'), h('button', { class: 'btn ghost', onclick: joinGroup }, 'Join with code')));
  }
  const groupBlock = (g) => h('section', { class: 'group' },
    h('div', { class: 'ghead' }, h('strong', {}, g.name), h('span', { class: 'muted count' }, `${g.members.length}/10`), h('div', { class: 'grow' }),
      h('button', { class: 'icon sm', title: 'Invite', 'aria-label': 'Invite', onclick: () => invite(g) }, icon('invite', 16)),
      h('button', { class: 'icon sm', title: 'New chat', 'aria-label': 'New chat', onclick: () => newChannel(g) }, icon('plus', 16)),
      h('button', { class: 'icon sm', title: 'Group options', 'aria-label': 'Group options', onclick: () => groupMenu(g) }, icon('more', 16))),
    g.channels.map((c) => h('button', { class: 'chan' + (S.channel?.id === c.id ? ' on' : '') + (S.unread.has(c.id) ? ' unread' : ''), onclick: () => openChannel(g, c), oncontextmenu: (e) => { e.preventDefault(); channelMenu(e.clientX, e.clientY, g, c); } }, h('span', { class: 'cname' }, c.name), S.unread.has(c.id) ? h('span', { class: 'badge' }) : null)));

  function channelMenu(x, y, g, c) {
    contextMenu(x, y, [
      ['Open', () => openChannel(g, c)],
      S.unread.has(c.id) ? ['Mark as read', () => { S.unread.delete(c.id); renderSide(); }] : null,
      ['Rename', async () => { const n = await modal({ title: 'Rename chat', input: { value: c.name }, ok: 'Save' }); if (n) await patch(`/channels/${c.id}`, { name: n }).catch((e) => toast(e.message)); }],
      ['Export as text', () => { const a = h('a', { href: `/api/channels/${c.id}/export?format=txt`, download: '' }); document.body.append(a); a.click(); a.remove(); }],
    ]);
  }
  async function loadGroups() {
    S.groups = await get('/groups');
    if (S.channel) { const f = find(S.channel.id); if (!f) { S.channel = S.group = null; S.msgs = []; renderMsgs(); } else { S.channel = f.c; S.group = f.g; } }
    renderSide(); renderTitle();
  }
  const renderTitle = () => { clear(el.title).append(S.channel ? h('div', {}, h('strong', {}, S.channel.name), h('div', { class: 'sub' }, S.group.name + ' · ' + S.group.members.map((m) => m.name).join(', '))) : null); };

  async function openChannel(g, c, aroundId) {
    S.group = g; S.channel = c; S.unread.delete(c.id); S.mode = S.modes[c.id] || 'saved'; paintMode(); applyBackground(el.msgs, c.id); S.reply = null; S.atStart = false; S.jumped = !!aroundId;
    app.dataset.view = 'chat'; renderSide(); renderTitle(); renderReply();
    S.msgs = [];                       // messages that arrive while the history loads land here
    const fetched = await get(`/channels/${c.id}/messages?limit=60` + (aroundId ? `&before=${aroundId + 1}` : ''));
    if (S.channel?.id !== c.id) return; // the user moved on
    const seen = new Set(fetched.map((m) => m.id));
    S.msgs = aroundId ? fetched : fetched.concat(S.msgs.filter((m) => !seen.has(m.id)));
    S.atStart = fetched.length < 60;
    await loadReads();
    renderMsgs(aroundId ? aroundId : 'end');
  }
  async function loadReads() {
    S.reads = [];
    if (!me.read_receipts || !S.channel) return;
    try { S.reads = await get(`/channels/${S.channel.id}/reads`); } catch { /* receipts are optional */ }
  }
  async function loadOlder() {
    S.loadingOlder = true;
    try {
      const older = await get(`/channels/${S.channel.id}/messages?limit=60&before=${S.msgs[0].id}`);
      if (older.length < 60) S.atStart = true;
      if (older.length) { const prev = el.msgs.scrollHeight; S.msgs = older.concat(S.msgs); renderMsgs('keep', prev); }
    } finally { S.loadingOlder = false; }
  }

  // ---------- messages
  function renderMsgs(scroll, prevHeight) {
    clear(el.msgs);
    if (!S.channel) { el.msgs.append(h('div', { class: 'blank' }, icon('chat', 44), h('p', {}, 'Pick a chat'))); return; }
    if (S.jumped) el.msgs.append(h('button', { class: 'chip jump', onclick: () => openChannel(S.group, S.channel) }, 'Back to latest'));
    let day = '';
    for (const m of S.msgs) {
      const d = dayOf(m.created_at);
      if (d !== day) { day = d; el.msgs.append(h('div', { class: 'day' }, d)); }
      el.msgs.append(bubble(m, S.msgs[S.msgs.indexOf(m) - 1]));
    }
    if (!S.msgs.length) el.msgs.append(h('p', { class: 'empty' }, 'Nothing here yet. Double tap empty space to open the camera.'));
    if (scroll === 'end') {
      el.msgs.scrollTop = el.msgs.scrollHeight; S.stick = true;
      requestAnimationFrame(toEnd); clearTimeout(S.stickT); S.stickT = setTimeout(() => { S.stick = false; }, 4000);
    }
    else if (scroll === 'keep') el.msgs.scrollTop = el.msgs.scrollHeight - prevHeight;
    else if (typeof scroll === 'number') { const t = $(`[data-id="${scroll}"]`, el.msgs); t?.scrollIntoView({ block: 'center' }); t?.classList.add('flash'); setTimeout(() => t?.classList.remove('flash'), 1700); }
  }

  function media(m) {
    const url = `/api/media/${m.media_id}`;
    if (m.expired) return h('div', { class: 'gone' }, [icon('clock', 16), ' Expired']);
    if (m.view_once) {
      if (m.author_id === me.id) return h('div', { class: 'gone' }, m.kind === 'video' ? 'Video · view once' : 'Photo · view once');
      if (m.viewed) return h('div', { class: 'gone' }, 'Opened');
      return h('button', { class: 'btn ghost', onclick: () => openOnce(m) }, [icon('eye', 18), m.kind === 'video' ? ' Tap to view video' : ' Tap to view photo']);
    }
    if (m.kind === 'image') return h('img', { class: 'photo', src: url, loading: 'lazy', alt: 'photo', onclick: () => lightbox(m) });
    if (m.kind === 'video') return h('video', { class: 'photo', src: url + '#t=0.1', controls: true, playsInline: true, preload: 'metadata' });
    if (m.kind === 'sticker') return h('img', { class: 'sticker', src: url, alt: 'sticker' });
    return h('a', { class: 'file', href: url, download: '' }, [icon('download', 16), ' File']);
  }
  async function openOnce(m) {
    try { await post(`/messages/${m.id}/open`); } catch (e) { toast(e.message); return; }
    m.viewed = true;
    const url = `/api/media/${m.media_id}`;
    const body = m.kind === 'video' ? h('video', { src: url, controls: true, autoplay: true, playsInline: true }) : h('img', { src: url });
    await modal({ title: 'View once', body: h('div', { class: 'once' }, body), ok: 'Close', cancel: null });
    renderMsgs('keep', el.msgs.scrollHeight);
  }
  function lightbox(m) {
    const url = `/api/media/${m.media_id}`;
    const close = () => { layer.classList.remove('in'); setTimeout(() => layer.remove(), 180); document.removeEventListener('keydown', esc); };
    const esc = (e) => { if (e.key === 'Escape') close(); };
    const layer = h('div', { class: 'lightbox', onclick: (e) => { if (e.target === layer || e.target.tagName === 'IMG') close(); } },
      h('div', { class: 'lb-top' }, h('div', { class: 'grow lb-title' }, m.author, h('span', { class: 'muted' }, ' · ' + dayOf(m.created_at) + ' ' + timeOf(m.created_at))),
        h('a', { class: 'icon', href: url, download: '', 'aria-label': 'Save' }, icon('download')), h('button', { class: 'icon', 'aria-label': 'Close', onclick: close }, icon('close'))),
      h('img', { src: url, alt: 'photo' }), m.body ? h('div', { class: 'lb-cap' }, m.body) : null);
    document.addEventListener('keydown', esc); document.body.append(layer); requestAnimationFrame(() => layer.classList.add('in'));
  }

  const hue = (name) => { let x = 0; for (const c of name) x = (x * 31 + c.charCodeAt(0)) % 360; return x; };
  const avatar = (name) => h('div', { class: 'avatar', style: `--h:${hue(name)}`, 'aria-hidden': 'true' }, [...name][0]?.toUpperCase() || '?');
  function bubble(m, prev) {
    const mine = m.author_id === me.id;
    const quoted = m.reply_to && S.msgs.find((x) => x.id === m.reply_to);
    const first = !prev || prev.author_id !== m.author_id || prev.created_at < m.created_at - 300;
    const multi = S.group && S.group.members.length > 2;
    const b = h('div', { class: 'bubble' + (mine ? ' mine' : '') + (m.kind === 'sticker' ? ' bare' : '') + (first ? ' first' : '') + (S.fresh.has(m.id) ? ' pop' : ''), dataset: { id: m.id } },
      !mine && first && multi ? h('div', { class: 'who' }, m.author) : null,
      m.reply_to ? h('div', { class: 'quote', onclick: (e) => { e.stopPropagation(); const t = $(`[data-id="${m.reply_to}"]`, el.msgs); if (t) { t.scrollIntoView({ block: 'center', behavior: 'smooth' }); t.classList.add('flash'); setTimeout(() => t.classList.remove('flash'), 1700); } } }, quoted ? `${quoted.author}: ${quoted.kind === 'text' ? quoted.body : '[' + quoted.kind + ']'}` : 'Earlier message') : null,
      m.kind !== 'text' ? media(m) : null,
      m.body ? h('div', { class: 'text' }, m.body) : null,
      h('div', { class: 'meta' }, m.expires_at ? [icon('clock', 12), ' ' + left(m.expires_at) + ' · '] : null, m.edited_at ? 'edited · ' : '', timeOf(m.created_at)));
    b.addEventListener('click', (e) => { if (e.pointerType === 'mouse' || e.target.closest('button, a, video, img, .quote')) return; toggleActions(b, m, mine); });
    b.addEventListener('contextmenu', (e) => { e.preventDefault(); messageMenu(e.clientX, e.clientY, m, mine); });
    swipeToReply(b, m);
    const seen = mine ? S.reads.filter((r) => r.user_id !== me.id && r.message_id >= m.id && !S.msgs.some((x) => x.author_id === me.id && x.id > m.id && x.id <= r.message_id)) : [];
    const wrap = h('div', { class: 'brow' + (mine ? ' mine' : '') }, !mine && multi ? (first ? avatar(m.author) : h('div', { class: 'avatar ghost' })) : null, h('div', { class: 'swipe-ic' }, icon('reply', 18)), b);
    if (seen.length) wrap.append(h('div', { class: 'seen' }, icon('checks', 14), ' Seen by ' + seen.map((r) => r.name).join(', ')));
    return wrap;
  }
  // Drag a message sideways to reply to it.
  function swipeToReply(b, m) {
    let x0 = 0, y0 = 0, dx = 0, on = false, dead = false;
    const row = () => b.parentElement;
    b.style.touchAction = 'pan-y';
    b.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse' || e.target.closest('video, input')) return; x0 = e.clientX; y0 = e.clientY; dx = 0; on = false; dead = false; });
    b.addEventListener('pointermove', (e) => {
      if (dead || !x0) return;
      const mx = e.clientX - x0, my = e.clientY - y0;
      if (!on) { if (Math.abs(my) > 12 && Math.abs(my) > Math.abs(mx)) { dead = true; return; } if (Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my)) { on = true; try { b.setPointerCapture(e.pointerId); } catch { /* ignore */ } } else return; }
      dx = Math.max(0, Math.min(90, mx)); b.style.transition = 'none'; b.style.transform = `translateX(${dx}px)`;
      row()?.style.setProperty('--sw', Math.min(1, dx / 64));
    });
    const end = () => {
      if (on && dx >= 64) { S.reply = m; renderReply(); el.input.focus(); try { navigator.vibrate?.(8); } catch { /* ignore */ } }
      b.style.transition = ''; b.style.transform = ''; row()?.style.setProperty('--sw', 0); x0 = 0; on = false;
    };
    b.addEventListener('pointerup', end); b.addEventListener('pointercancel', end);
    b.addEventListener('click', (e) => { if (dx > 6) { e.stopImmediatePropagation(); dx = 0; } }, true);
  }
  function messageMenu(x, y, m, mine) {
    const savable = m.media_id && (m.kind === 'image' || m.kind === 'sticker') && !m.view_once && !m.expired;
    contextMenu(x, y, [
      ['Reply', () => { S.reply = m; renderReply(); el.input.focus(); }, { icon: icon('reply', 16) }],
      m.body ? ['Copy text', () => navigator.clipboard?.writeText(m.body).then(() => toast('Copied'), () => toast('Could not copy'))] : null,
      savable ? ['Save to stickers', async () => { try { await post('/stickers/from-message', { message_id: m.id }); S.stickers = null; toast('Saved to your stickers'); } catch (e) { toast(e.message); } }, { icon: icon('sticker', 16) }] : null,
      mine && m.kind === 'text' ? ['Edit', () => editMsg(m), { icon: icon('edit', 16) }] : null,
      null,
      ['Delete for me', () => delMsg(m, 'me'), { icon: icon('trash', 16) }],
      mine ? ['Delete for everyone', () => delMsg(m, 'everyone'), { danger: true, icon: icon('trash', 16) }] : null,
    ]);
  }
  function toggleActions(b, m, mine) {
    const open = $('.actions', b); if (open) { open.remove(); return; }
    document.querySelectorAll('.actions').forEach((a) => a.remove());
    b.append(h('div', { class: 'actions' },
      h('button', { class: 'chip', onclick: () => { S.reply = m; renderReply(); el.input.focus(); } }, icon('reply', 14), ' Reply'),
      mine && m.kind === 'text' ? h('button', { class: 'chip', onclick: () => editMsg(m) }, 'Edit') : null,
      h('button', { class: 'chip', onclick: () => delMsg(m, 'me') }, 'Delete for me'),
      mine ? h('button', { class: 'chip danger', onclick: () => delMsg(m, 'everyone') }, 'Delete for everyone') : null));
  }
  async function editMsg(m) { const v = await modal({ title: 'Edit message', input: { value: m.body, max: 4000 }, ok: 'Save' }); if (v) try { await patch(`/messages/${m.id}`, { body: v }); } catch (e) { toast(e.message); } }
  async function delMsg(m, scope) {
    if (scope === 'everyone' && !(await modal({ title: 'Delete for everyone?', body: 'This removes it for everyone in the chat.', ok: 'Delete', danger: true }))) return;
    try { await del(`/messages/${m.id}?scope=${scope}`); } catch (e) { toast(e.message); }
  }
  function renderReply() {
    el.replyBar.hidden = !S.reply; clear(el.replyBar);
    if (S.reply) el.replyBar.append(h('span', {}, 'Replying to ', h('strong', {}, S.reply.author)), h('div', { class: 'grow' }), h('button', { class: 'icon sm', 'aria-label': 'Cancel reply', onclick: () => { S.reply = null; renderReply(); } }, icon('close', 16)));
  }

  // ---------- sending
  function paintMode() { el.modeBtn.textContent = modeLabel(S.mode); el.modeBtn.hidden = S.mode === 'saved'; }
  async function pickMode() {
    const sel = h('div', { class: 'modes' }, MODES.map(([k, label]) => h('label', {}, h('input', { type: 'radio', name: 'mode', value: k, checked: k === S.mode }), ' ' + label)));
    const ok = await modal({ title: 'How long should messages stay?', body: h('div', {}, h('p', { class: 'muted' }, 'View once applies to photos and videos only. Text sent in that mode is saved.'), sel), ok: 'Use' });
    if (ok) { S.mode = sel.querySelector('input:checked')?.value || 'saved'; if (S.channel) S.modes[S.channel.id] = S.mode; paintMode(); }
  }
  const textMode = () => { const a = modeToApi(S.mode); return a.mode === 'view_once' ? { mode: 'saved' } : a; };
  async function sendMessage(payload) {
    if (!S.channel) throw new Error('Pick a channel first');
    if (S.reply) { payload.reply_to = S.reply.id; S.reply = null; renderReply(); }
    return post(`/channels/${S.channel.id}/messages`, payload);
  }
  async function sendText() {
    const body = el.input.value.trim(); if (!body) return;
    try { await sendMessage({ body, kind: 'text', ...textMode() }); el.input.value = ''; el.input.style.height = 'auto'; }
    catch (e) { toast(e.message); }
  }
  async function sendMedia({ blob, kind, mode, caption }) {
    const id = await upload(kind, blob);
    await sendMessage({ body: caption || '', kind, media_id: id, ...modeToApi(mode) });
  }
  async function onFile() {
    const f = el.file.files[0]; el.file.value = ''; if (!f) return;
    const kind = f.type.startsWith('video/') ? 'video' : 'image';
    try { await sendMedia({ blob: f, kind, mode: S.mode }); } catch (e) { toast(e.message); }
  }
  async function camera() {
    if (!S.channel) { toast('Pick a channel first'); return; }
    await openCamera({ send: sendMedia, mode: S.mode });
  }

  // ---------- tray: emoji, stickers, GIFs
  async function toggleTray() {
    el.stickerPanel.hidden = !el.stickerPanel.hidden;
    if (!el.stickerPanel.hidden) { await trayInit(); if (S.trayTab === 'gif' && !S.gif) S.trayTab = 'emoji'; if (S.trayTab === 'stickers') S.stickers = await get('/stickers'); renderTray(); }
  }
  async function trayInit() { if (S.gif === null) S.gif = await get('/gifs/status').then((r) => r.enabled, () => false); }
  function renderTray() {
    const tab = (k, ic, label) => h('button', { class: 'tab' + (S.trayTab === k ? ' on' : ''), 'aria-label': label, title: label, onclick: async () => { S.trayTab = k; if (k === 'stickers' && !S.stickers) S.stickers = await get('/stickers').catch(() => []); renderTray(); } }, icon(ic, 20));
    clear(el.stickerPanel).append(h('div', { class: 'tray-tabs' }, tab('emoji', 'smile', 'Emoji'), tab('stickers', 'sticker', 'Stickers and saved GIFs'), S.gif ? tab('gif', 'gif', 'Search GIFs') : null), h('div', { class: 'tray-body' }, S.trayTab === 'emoji' ? emojiPane() : S.trayTab === 'gif' ? gifPane() : stickerPane()));
  }
  function insertAtCursor(t) {
    const i = el.input, a = i.selectionStart ?? i.value.length, z = i.selectionEnd ?? a;
    i.value = i.value.slice(0, a) + t + i.value.slice(z); i.selectionStart = i.selectionEnd = a + t.length; i.dispatchEvent(new Event('input'));
  }
  function emojiPane() {
    const wrap = h('div', { class: 'emoji' });
    const pick = (e) => { insertAtCursor(e); rememberEmoji(e); };
    const grid = (items) => h('div', { class: 'egrid' }, items.map((e) => h('button', { class: 'emo', onclick: () => pick(e) }, e)));
    const rec = recentEmoji();
    const bar = h('div', { class: 'ebar' }, rec.length ? rec.slice(0, 10).map((e) => h('button', { class: 'emo', onclick: () => pick(e) }, e)) : ['😂', '❤️', '👍', '😭', '🙏', '🔥', '😍', '🥹', '😊', '🎉'].map((e) => h('button', { class: 'emo', onclick: () => pick(e) }, e)));
    const sections = Object.keys(EMOJI).map((c) => { const sec = h('div', { class: 'esec', dataset: { c } }, h('div', { class: 'ehead' }, c), grid(emojiList(c))); return sec; });
    const scroller = h('div', { class: 'escroll' }, ...sections);
    const cats = h('div', { class: 'ecats' }, Object.keys(EMOJI).map((c) => h('button', { class: 'ecat', title: c, onclick: () => scroller.querySelector(`[data-c="${c}"]`)?.scrollIntoView({ block: 'start' }) }, CATEGORY_ICON[c])));
    wrap.append(bar, cats, scroller);
    return wrap;
  }
  function stickerPane() {
    const box = h('div', { class: 'stickers' },
      h('button', { class: 'tile add', 'aria-label': 'Add a sticker', onclick: addSticker }, icon('plus', 26)),
      ...(S.stickers || []).map((s) => h('button', { class: 'tile', title: s.name || 'sticker', onclick: () => sendSticker(s), oncontextmenu: (e) => { e.preventDefault(); rmSticker(s); } }, h('img', { src: `/api/media/${s.media_id}`, alt: s.name || 'sticker' }))),
      h('p', { class: 'muted hint' }, S.stickers?.length ? 'Tap to send. Press and hold, or right click, to remove. Right click a picture or GIF in a chat to save it here.' : 'Add pictures or GIFs here, or right click one in a chat and choose Save to stickers.'));
    box.querySelectorAll('.tile:not(.add)').forEach((t, i) => longPress(t, () => rmSticker(S.stickers[i])));
    return box;
  }
  function gifPane() {
    const grid = h('div', { class: 'gifs' }), q = h('input', { type: 'search', placeholder: 'Search GIFs' });
    const wrap = h('div', { class: 'gifpane' }, q, grid);
    let seq = 0, timer = 0;
    const load = async () => {
      const my = ++seq;
      try {
                const rows = await get('/gifs/search?q=' + encodeURIComponent(q.value.trim()));
        if (my !== seq) return;
        clear(grid).append(...(rows.length ? rows.map((g) => h('button', { class: 'gif', title: g.title, onclick: () => sendGif(g) }, h('img', { src: g.preview, alt: g.title || 'GIF', loading: 'lazy' }))) : [h('p', { class: 'muted hint' }, 'No GIFs found.')]));
      } catch (e) { clear(grid).append(h('p', { class: 'muted hint' }, e.message)); }
    };
    q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 350); });
    load();
    return wrap;
  }
  async function sendGif(g) {
    try { const { id } = await post('/gifs/import', { url: g.url }); await sendMessage({ kind: 'image', media_id: id, mode: 'saved' }); el.stickerPanel.hidden = true; } catch (e) { toast(e.message); }
  }
  function longPress(node, fn) {
    let timer; node.addEventListener('pointerdown', () => { timer = setTimeout(() => { timer = 0; node.dataset.lp = '1'; fn(); }, 600); });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) node.addEventListener(ev, () => clearTimeout(timer));
    node.addEventListener('click', (e) => { if (node.dataset.lp) { e.stopImmediatePropagation(); delete node.dataset.lp; } }, true);
  }
  async function sendSticker(s) {
    try { await sendMessage({ kind: 'sticker', media_id: s.media_id, mode: 'saved' }); el.stickerPanel.hidden = true; } catch (e) { toast(e.message); }
  }
  async function rmSticker(s) { if (await modal({ title: 'Remove sticker?', ok: 'Remove', danger: true })) { await del(`/stickers/${s.id}`); S.stickers = await get('/stickers'); renderTray(); } }
  async function addSticker() {
    const inp = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
      const f = inp.files[0]; inp.remove(); if (!f) return;
      try {
        if (f.type === 'image/gif' && f.size > 6 << 20) throw new Error('That GIF is over 6 MB');
        const blob = f.type === 'image/gif' ? f : await shrink(f, 512);
        const id = await upload('sticker', blob);
        await post('/stickers', { media_id: id, name: f.name.replace(/\.[^.]+$/, '').slice(0, 40) });
        S.stickers = await get('/stickers'); renderTray();
      } catch (e) { toast(e.message); }
    } });
    document.body.append(inp); inp.click();
  }
  async function shrink(file, max) {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = h('canvas', { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return new Promise((r) => c.toBlob(r, 'image/webp', 0.9));
  }

  // ---------- groups and channels
  async function newGroup() { const n = await modal({ title: 'New group', input: { placeholder: 'Group name', max: 40 }, ok: 'Create' }); if (n) try { await post('/groups', { name: n }); await loadGroups(); const g = S.groups.at(-1); if (g) openChannel(g, g.channels[0]); } catch (e) { toast(e.message); } }
  async function joinGroup() { const c = await modal({ title: 'Join a group', input: { placeholder: 'Invite code', max: 40 }, ok: 'Join' }); if (c) try { await post('/invites/join', { code: c }); await loadGroups(); } catch (e) { toast(e.message); } }
  async function newChannel(g) { const n = await modal({ title: 'New chat', input: { placeholder: 'for example: cat photos', max: 40 }, ok: 'Create' }); if (n) try { await post(`/groups/${g.id}/channels`, { name: n }); } catch (e) { toast(e.message); } }
  async function invite(g) {
    try {
      const { code } = await post(`/groups/${g.id}/invites`, { hours: 72, max_uses: 1 });
      const link = `${location.origin}/?invite=${code}`;
      await modal({ title: 'Invite to ' + g.name, body: h('div', {}, h('p', {}, 'Single use, valid for 3 days. The link opens sign-up with the code filled in.'), h('input', { readOnly: true, value: link, onfocus: (e) => e.target.select() }), h('p', { class: 'muted' }, 'Code: ' + code)), ok: 'Copy link', cancel: 'Close' }).then((ok) => ok && navigator.clipboard?.writeText(link));
    } catch (e) { toast(e.message); }
  }
  async function groupMenu(g) {
    const mineG = g.owner_id === me.id;
    const pick = await choose(g.name, [mineG ? ['delete', 'Delete group'] : ['leave', 'Leave group']]);
    if (pick === 'delete' && (await modal({ title: 'Delete ' + g.name + '?', body: 'All channels, messages and files in it are removed for everyone.', ok: 'Delete', danger: true }))) await del(`/groups/${g.id}`).catch((e) => toast(e.message));
    if (pick === 'leave' && (await modal({ title: 'Leave ' + g.name + '?', ok: 'Leave', danger: true }))) await post(`/groups/${g.id}/leave`).catch((e) => toast(e.message));
  }
  function choose(title, items) {
    return new Promise((resolve) => {
      let out = null;
      const d = dialog({ title, onClose: () => resolve(out),
        body: [...items.map(([k, label, danger]) => h('button', { class: 'btn ghost block' + (danger ? ' danger' : ''), onclick: () => { out = k; d.close(); } }, label))] });
    });
  }
  // The overview first; the chat's own settings sit inside it, the rarely used ones behind its menu.
  function showInfo() {
    if (!S.channel) return;
    const g = S.group, c = S.channel, own = g.owner_id === me.id;
    const exp = (fmt) => { const a = h('a', { href: `/api/channels/${c.id}/export?format=${fmt}`, download: '' }); document.body.append(a); a.click(); a.remove(); };
    openInfo({
      me, group: g, channel: c,
      modeText: () => modeLabel(S.mode),
      jump: (id) => openChannel(g, c, id),
      search: () => openSearch(`in:${c.name} `),
      invite: () => invite(g),
      lifetime: () => pickMode(),
      background: () => openBackgroundPicker(c.id, c.name, () => applyBackground(el.msgs, c.id)),
      more: [
        ['Rename chat', async () => { const n = await modal({ title: 'Rename chat', input: { value: c.name }, ok: 'Save' }); if (n) await patch(`/channels/${c.id}`, { name: n }).catch((e) => toast(e.message)); }],
        ['Export as text', () => exp('txt')],
        ['Export as JSON', () => exp('json')],
        null,
        ['Clear chat for me', async () => { if (await modal({ title: 'Clear this chat for you?', body: 'Other people keep their copy.', ok: 'Clear', danger: true })) await post(`/channels/${c.id}/clear`).catch((e) => toast(e.message)); }, { danger: true }],
        own ? ['Delete chat for everyone', async () => { if (await modal({ title: 'Delete ' + c.name + '?', body: 'Every message and file in it is removed for everyone.', ok: 'Delete', danger: true })) await del(`/channels/${c.id}`).catch((e) => toast(e.message)); }, { danger: true }] : null,
      ],
    });
  }

  // ---------- search
  function openSearch(prefill = '') {
    const results = h('div', { class: 'results' }, h('p', { class: 'muted pad' }, 'Type a word, or tap a filter above to narrow the search. Put quotes around an exact phrase.'));
    const input = h('input', { type: 'search', placeholder: 'Search messages', autofocus: true });
    const hints = h('div', { class: 'hints' });
    const layer = h('div', { class: 'searchlayer' }, h('header', { class: 'bar' }, h('button', { class: 'icon', 'aria-label': 'Close search', onclick: () => layer.remove() }, icon('back')), input), hints, results);
    let timer = 0, seq = 0;
    input.addEventListener('input', () => { suggest(); clearTimeout(timer); timer = setTimeout(run, 200); });
    // Buttons that follow what you type: filter names first, then values for the filter you started.
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const ago = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return iso(d); };
    const quote = (v) => (/\s/.test(v) ? `"${v}"` : v);
    function suggest() {
      const v = input.value, cut = v.search(/\S*$/), tok = v.slice(cut), at = tok.indexOf(':');
      const names = [...new Set(S.groups.flatMap((g) => g.members.map((m) => m.name)))];
      const chans = [...new Set(S.groups.flatMap((g) => g.channels.map((c) => c.name)))];
      let key = '', opts = [];
      if (at < 0) {
        const all = [['from:', 'who sent it'], ['in:', 'which chat'], ['has:', 'photo, video…'], ['before:', 'older than a date'], ['after:', 'newer than a date']];
        opts = all.filter(([k]) => k.startsWith(tok.toLowerCase())).map(([k, hint]) => ({ label: k, hint, text: k, keep: true }));
        if (tok && !opts.length) opts = [];
      } else {
        key = tok.slice(0, at).toLowerCase(); const val = tok.slice(at + 1).replace(/"/g, '').toLowerCase();
        const pick = (arr, f = (x) => x) => arr.filter((x) => f(x).toLowerCase().includes(val)).map((x) => ({ label: f(x), text: `${key}:${quote(f(x))} ` }));
        if (key === 'from') opts = pick(names);
        else if (key === 'in') opts = pick(chans);
        else if (key === 'has') opts = pick(['photo', 'video', 'sticker', 'file']);
        else if (key === 'before' || key === 'after') opts = [['Today', 0], ['Yesterday', 1], ['A week ago', 7], ['A month ago', 30], ['A year ago', 365]].map(([l, n]) => ({ label: l, hint: ago(n), text: `${key}:${ago(n)} ` }));
      }
      clear(hints).append(...opts.slice(0, 12).map((o) => h('button', { class: 'chip sug', onmousedown: (e) => e.preventDefault(), onclick: () => { input.value = v.slice(0, cut) + o.text; input.focus(); suggest(); if (!o.keep) { clearTimeout(timer); run(); } } }, o.label, o.hint ? h('span', { class: 'muted' }, ' ' + o.hint) : null)));
      hints.hidden = !hints.children.length;
    }
    input.addEventListener('focus', suggest);
    async function run() {
      const q = input.value.trim(); if (!q) return;
      const my = ++seq;
      try {
        const rows = await get('/search?q=' + encodeURIComponent(q));
        if (my !== seq) return;
        clear(results).append(...(rows.length ? rows.map((m) => h('button', { class: 'hit' + (thumb(m) ? ' withthumb' : ''), onclick: () => { layer.remove(); const f = find(m.channel_id); if (f) openChannel(f.g, f.c, m.id); } },
          thumb(m),
          h('div', { class: 'hitbody' }, h('div', { class: 'sub' }, `${m.group} › ${m.channel} · ${m.author} · ${dayOf(m.created_at)} ${timeOf(m.created_at)}`),
          h('div', { class: 'snip' }, snippet(m))))) : [h('p', { class: 'muted pad' }, 'No matches.')]));
      } catch (e) { clear(results).append(h('p', { class: 'muted pad' }, e.message)); }
    }
    document.body.append(layer); input.value = prefill; input.focus(); input.setSelectionRange(prefill.length, prefill.length);
    suggest();
    if (prefill.trim()) run();
  }
  // a small picture for photos, stickers and videos in search results (view-once and expired items show nothing)
  function thumb(m) {
    if (!m.media_id || m.expired || m.view_once) return null;
    if (m.kind === 'image' || m.kind === 'sticker') return h('img', { class: 'thumb' + (m.kind === 'sticker' ? ' contain' : ''), src: `/api/media/${m.media_id}`, loading: 'lazy', alt: '' });
    if (m.kind === 'video') return h('div', { class: 'thumb vid' }, icon('play', 22));
    return null;
  }
  function snippet(m) {
    if (m.kind !== 'text' && !m.body) return m.kind === 'image' ? 'Photo' : m.kind === 'sticker' ? 'Sticker' : m.kind === 'video' ? 'Video' : 'File';
    const frag = document.createDocumentFragment();
    String(m.snippet || m.body).split(/(\[[^\]]*\])/).forEach((p) => frag.append(p.startsWith('[') && p.endsWith(']') ? h('mark', {}, p.slice(1, -1)) : p));
    return frag;
  }

  // ---------- live events
  function onEvent(ev) {
    const d = ev.data;
    if (ev.type === 'resync') { reload(); return; }
    if (ev.type === 'read.update') {
      if (S.channel?.id === d.channel_id) { S.reads = S.reads.filter((r) => r.user_id !== d.user_id).concat(d); renderMsgs('keep', el.msgs.scrollHeight); }
      return;
    }
    if (ev.type === 'group.update' || ev.type === 'group.gone') { loadGroups().catch(() => {}); return; }
    if (ev.type === 'channel.cleared' && S.channel?.id === d.channel_id) { S.msgs = []; renderMsgs(); return; }
    const inView = S.channel && d.channel_id === S.channel.id || d.channel_id === undefined && S.channel && d.id === S.channel.id;
    if (ev.type === 'message.new') {
      if (S.channel && d.channel_id === S.channel.id && !S.jumped) {
        const nearEnd = el.msgs.scrollHeight - el.msgs.scrollTop - el.msgs.clientHeight < 160 || d.author_id === me.id;
        S.fresh.add(d.id); S.msgs.push({ ...d, viewed: false }); renderMsgs(nearEnd ? 'end' : 'keep', el.msgs.scrollHeight); S.fresh.delete(d.id);
      } else if (d.author_id !== me.id) { S.unread.add(d.channel_id); renderSide(); }
      if (d.author_id !== me.id && document.hidden) document.title = '• turbochat';
    } else if (inView) {
      const i = S.msgs.findIndex((m) => m.id === d.id);
      if (ev.type === 'message.edit' && i >= 0) S.msgs[i] = { ...d, viewed: S.msgs[i].viewed };
      if (ev.type === 'message.delete' && i >= 0) S.msgs.splice(i, 1);
      if (ev.type === 'message.expire' && i >= 0) Object.assign(S.msgs[i], { expired: true, media_id: null });
      if (ev.type === 'message.viewed' && i >= 0) S.msgs[i].viewed = true;
      renderMsgs('keep', el.msgs.scrollHeight);
    }
  }
  async function reload() {
    await loadGroups();
    if (!S.channel) return;
    const id = S.channel.id, live = S.msgs;
    const fetched = await get(`/channels/${id}/messages?limit=60`);
    if (S.channel?.id !== id) return;
    const seen = new Set(fetched.map((m) => m.id));
    S.msgs = fetched.concat(live.filter((m) => !seen.has(m.id) && m.id > (fetched.at(-1)?.id ?? 0)));
    renderMsgs('end');
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) document.title = 'turbochat'; });
  setInterval(() => { if (S.msgs.some((m) => m.expires_at)) { S.msgs = S.msgs.filter((m) => !m.expires_at || m.expires_at > Date.now() / 1000 - 5); } }, 15000);

  const stop = connect(onEvent, (on) => { S.online = on; el.status.hidden = on; if (on) reload().catch(() => {}); });
  const openById = (id) => { const f = find(Number(id)); if (f) openChannel(f.g, f.c); };
  navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.type === 'open') openById(new URL(e.data.url, location.origin).searchParams.get('channel')); });
  loadGroups().then(() => {
    const want = new URLSearchParams(location.search).get('channel');
    if (want) { history.replaceState(null, '', '/'); openById(want); return; }
    const g = S.groups[0]; if (g && matchMedia('(min-width: 800px)').matches) openChannel(g, g.channels[0]);
  }).catch((e) => toast(e.message));
  return stop;
}
