// The signed-in app: groups and channels, messages, search, composer, stickers, camera.
import { get, post, patch, del, upload, connect } from './api.js';
import { h, $, clear, timeOf, dayOf, left, modal, toast } from './util.js';
import { openCamera, MODES, modeLabel, modeToApi } from './camera.js';
import { openSettings } from './settings.js';

export function mountChat(root, me, onLogout) {
  const S = { groups: [], channel: null, group: null, msgs: [], unread: new Set(), mode: 'saved', reply: null, jumped: false, online: false, stickers: null, loadingOlder: false, atStart: false };
  const el = {};
  const find = (id) => S.groups.flatMap((g) => g.channels.map((c) => ({ c, g }))).find((x) => x.c.id === id);

  // ---------- layout
  el.side = h('aside', { class: 'side' });
  el.title = h('div', { class: 'title' });
  el.msgs = h('div', { class: 'msgs' });
  el.replyBar = h('div', { class: 'replybar', hidden: true });
  el.input = h('textarea', { rows: 1, placeholder: 'Message', maxLength: 4000, enterKeyHint: 'send' });
  el.modeBtn = h('button', { class: 'chip', title: 'How long messages are kept', onclick: pickMode }, modeLabel(S.mode));
  el.stickerPanel = h('div', { class: 'stickers', hidden: true });
  el.file = h('input', { type: 'file', accept: 'image/*,video/*', hidden: true, onchange: onFile });
  el.status = h('span', { class: 'dot' });
  el.pane = h('main', { class: 'pane' },
    h('header', { class: 'bar' },
      h('button', { class: 'icon back', 'aria-label': 'Back', onclick: () => app.dataset.view = 'list' }, '‹'), el.title, h('div', { class: 'grow' }),
      h('button', { class: 'icon', 'aria-label': 'Search', onclick: openSearch }, '⌕'),
      h('button', { class: 'icon', 'aria-label': 'Chat options', onclick: chatMenu }, '⋯')),
    el.msgs, el.replyBar, el.stickerPanel,
    h('div', { class: 'composer' },
      h('button', { class: 'icon', 'aria-label': 'Camera', onclick: () => camera() }, '◉'),
      h('button', { class: 'icon', 'aria-label': 'Attach', onclick: () => el.file.click() }, '＋'),
      h('button', { class: 'icon', 'aria-label': 'Stickers', onclick: toggleStickers }, '☺'),
      el.input, el.modeBtn, h('button', { class: 'send', 'aria-label': 'Send', onclick: sendText }, '➤'), el.file));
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
  el.msgs.addEventListener('scroll', () => { if (el.msgs.scrollTop < 80 && !S.loadingOlder && !S.atStart && S.msgs.length) loadOlder(); });

  // ---------- sidebar
  function renderSide() {
    clear(el.side).append(
      h('header', { class: 'bar' }, h('div', { class: 'brand' }, 'turbo', h('span', {}, 'chat'), el.status), h('div', { class: 'grow' }),
        h('button', { class: 'icon', 'aria-label': 'Search all chats', onclick: openSearch }, '⌕'),
        h('button', { class: 'icon', 'aria-label': 'Settings', onclick: () => openSettings({ me, onLogout, refresh: loadGroups }) }, '⚙')),
      h('div', { class: 'groups' }, S.groups.length ? S.groups.map(groupBlock) : h('p', { class: 'empty' }, 'No groups yet. Create one or join with an invite code.')),
      h('div', { class: 'row pad' }, h('button', { class: 'btn', onclick: newGroup }, 'New group'), h('button', { class: 'btn ghost', onclick: joinGroup }, 'Join with code')));
  }
  const groupBlock = (g) => h('section', { class: 'group' },
    h('div', { class: 'ghead' }, h('strong', {}, g.name), h('span', { class: 'muted' }, `${g.members.length}/10`), h('div', { class: 'grow' }),
      h('button', { class: 'icon sm', title: 'Invite', onclick: () => invite(g) }, '✉'),
      h('button', { class: 'icon sm', title: 'New channel', onclick: () => newChannel(g) }, '＋'),
      h('button', { class: 'icon sm', title: 'Group options', onclick: () => groupMenu(g) }, '⋯')),
    g.channels.map((c) => h('button', { class: 'chan' + (S.channel?.id === c.id ? ' on' : '') + (S.unread.has(c.id) ? ' unread' : ''), onclick: () => openChannel(g, c) }, '# ', c.name)));

  async function loadGroups() {
    S.groups = await get('/groups');
    if (S.channel) { const f = find(S.channel.id); if (!f) { S.channel = S.group = null; S.msgs = []; renderMsgs(); } else { S.channel = f.c; S.group = f.g; } }
    renderSide(); renderTitle();
  }
  const renderTitle = () => { clear(el.title).append(S.channel ? h('div', {}, h('strong', {}, '# ' + S.channel.name), h('div', { class: 'sub' }, S.group.name + ' · ' + S.group.members.map((m) => m.name).join(', '))) : h('strong', {}, 'turbochat')); };

  async function openChannel(g, c, aroundId) {
    S.group = g; S.channel = c; S.unread.delete(c.id); S.reply = null; S.atStart = false; S.jumped = !!aroundId;
    app.dataset.view = 'chat'; renderSide(); renderTitle(); renderReply();
    S.msgs = [];                       // messages that arrive while the history loads land here
    const fetched = await get(`/channels/${c.id}/messages?limit=60` + (aroundId ? `&before=${aroundId + 1}` : ''));
    if (S.channel?.id !== c.id) return; // the user moved on
    const seen = new Set(fetched.map((m) => m.id));
    S.msgs = aroundId ? fetched : fetched.concat(S.msgs.filter((m) => !seen.has(m.id)));
    S.atStart = fetched.length < 60;
    renderMsgs(aroundId ? aroundId : 'end');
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
    if (!S.channel) { el.msgs.append(h('p', { class: 'empty' }, 'Pick a channel.')); return; }
    if (S.jumped) el.msgs.append(h('button', { class: 'chip jump', onclick: () => openChannel(S.group, S.channel) }, 'Back to latest'));
    let day = '';
    for (const m of S.msgs) {
      const d = dayOf(m.created_at);
      if (d !== day) { day = d; el.msgs.append(h('div', { class: 'day' }, d)); }
      el.msgs.append(bubble(m));
    }
    if (!S.msgs.length) el.msgs.append(h('p', { class: 'empty' }, 'Nothing here yet. Double tap empty space to open the camera.'));
    if (scroll === 'end') el.msgs.scrollTop = el.msgs.scrollHeight;
    else if (scroll === 'keep') el.msgs.scrollTop = el.msgs.scrollHeight - prevHeight;
    else if (typeof scroll === 'number') { const t = $(`[data-id="${scroll}"]`, el.msgs); t?.scrollIntoView({ block: 'center' }); t?.classList.add('flash'); }
  }

  function media(m) {
    const url = `/api/media/${m.media_id}`;
    if (m.expired) return h('div', { class: 'gone' }, '⌛ Expired');
    if (m.view_once) {
      if (m.author_id === me.id) return h('div', { class: 'gone' }, m.kind === 'video' ? '▶ Video · view once' : '▣ Photo · view once');
      if (m.viewed) return h('div', { class: 'gone' }, '○ Opened');
      return h('button', { class: 'btn ghost', onclick: () => openOnce(m) }, m.kind === 'video' ? '▶ Tap to view video' : '▣ Tap to view photo');
    }
    if (m.kind === 'image') return h('img', { class: 'photo', src: url, loading: 'lazy', alt: 'photo', onclick: () => lightbox(m) });
    if (m.kind === 'video') return h('video', { class: 'photo', src: url + '#t=0.1', controls: true, playsInline: true, preload: 'metadata' });
    if (m.kind === 'sticker') return h('img', { class: 'sticker', src: url, alt: 'sticker' });
    return h('a', { class: 'file', href: url, download: '' }, '⬇ File');
  }
  async function openOnce(m) {
    try { await post(`/messages/${m.id}/open`); } catch (e) { toast(e.message); return; }
    m.viewed = true;
    const url = `/api/media/${m.media_id}`;
    const body = m.kind === 'video' ? h('video', { src: url, controls: true, autoplay: true, playsInline: true }) : h('img', { src: url });
    await modal({ title: 'View once', body: h('div', { class: 'once' }, body), ok: 'Close', cancel: null });
    renderMsgs('keep', el.msgs.scrollHeight);
  }
  const lightbox = (m) => modal({ title: m.author, body: h('div', { class: 'once' }, h('img', { src: `/api/media/${m.media_id}` })), ok: 'Close', cancel: null });

  function bubble(m) {
    const mine = m.author_id === me.id;
    const quoted = m.reply_to && S.msgs.find((x) => x.id === m.reply_to);
    const b = h('div', { class: 'bubble' + (mine ? ' mine' : '') + (m.kind === 'sticker' ? ' bare' : ''), dataset: { id: m.id } },
      mine ? null : h('div', { class: 'who' }, m.author),
      m.reply_to ? h('div', { class: 'quote' }, quoted ? `${quoted.author}: ${quoted.kind === 'text' ? quoted.body : '[' + quoted.kind + ']'}` : 'Earlier message') : null,
      m.kind !== 'text' ? media(m) : null,
      m.body ? h('div', { class: 'text' }, m.body) : null,
      h('div', { class: 'meta' }, m.expires_at ? '⏱ ' + left(m.expires_at) + ' · ' : '', m.edited_at ? 'edited · ' : '', timeOf(m.created_at)));
    b.addEventListener('click', (e) => { if (e.target.closest('button, a, video, img')) return; toggleActions(b, m, mine); });
    return b;
  }
  function toggleActions(b, m, mine) {
    const open = $('.actions', b); if (open) { open.remove(); return; }
    document.querySelectorAll('.actions').forEach((a) => a.remove());
    b.append(h('div', { class: 'actions' },
      h('button', { class: 'chip', onclick: () => { S.reply = m; renderReply(); el.input.focus(); } }, 'Reply'),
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
    if (S.reply) el.replyBar.append(h('span', {}, 'Replying to ', h('strong', {}, S.reply.author)), h('div', { class: 'grow' }), h('button', { class: 'icon sm', onclick: () => { S.reply = null; renderReply(); } }, '✕'));
  }

  // ---------- sending
  async function pickMode() {
    const sel = h('div', { class: 'modes' }, MODES.map(([k, label]) => h('label', {}, h('input', { type: 'radio', name: 'mode', value: k, checked: k === S.mode }), ' ' + label)));
    const ok = await modal({ title: 'How long should messages stay?', body: h('div', {}, h('p', { class: 'muted' }, 'View once applies to photos and videos only. Text sent in that mode is saved.'), sel), ok: 'Use' });
    if (ok) { S.mode = sel.querySelector('input:checked')?.value || 'saved'; el.modeBtn.textContent = modeLabel(S.mode); }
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

  // ---------- stickers
  async function toggleStickers() {
    el.stickerPanel.hidden = !el.stickerPanel.hidden;
    if (!el.stickerPanel.hidden) { S.stickers = await get('/stickers'); renderStickers(); }
  }
  function renderStickers() {
    clear(el.stickerPanel).append(
      h('button', { class: 'tile add', onclick: addSticker }, '＋'),
      ...(S.stickers || []).map((s) => h('button', { class: 'tile', title: s.name || 'sticker', onclick: () => sendSticker(s), oncontextmenu: (e) => { e.preventDefault(); rmSticker(s); } }, h('img', { src: `/api/media/${s.media_id}`, alt: s.name || 'sticker' }))),
      S.stickers?.length ? h('p', { class: 'muted hint' }, 'Tap to send. Press and hold, or right click, to remove.') : h('p', { class: 'muted hint' }, 'Add pictures to use as stickers.'));
    el.stickerPanel.querySelectorAll('.tile:not(.add)').forEach((t, i) => longPress(t, () => rmSticker(S.stickers[i])));
  }
  function longPress(node, fn) {
    let timer; node.addEventListener('pointerdown', () => { timer = setTimeout(() => { timer = 0; node.dataset.lp = '1'; fn(); }, 600); });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) node.addEventListener(ev, () => clearTimeout(timer));
    node.addEventListener('click', (e) => { if (node.dataset.lp) { e.stopImmediatePropagation(); delete node.dataset.lp; } }, true);
  }
  async function sendSticker(s) {
    try { await sendMessage({ kind: 'sticker', media_id: s.media_id, mode: 'saved' }); el.stickerPanel.hidden = true; } catch (e) { toast(e.message); }
  }
  async function rmSticker(s) { if (await modal({ title: 'Remove sticker?', ok: 'Remove', danger: true })) { await del(`/stickers/${s.id}`); S.stickers = await get('/stickers'); renderStickers(); } }
  async function addSticker() {
    const inp = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
      const f = inp.files[0]; inp.remove(); if (!f) return;
      try {
        const blob = await shrink(f, 512);
        const id = await upload('sticker', blob);
        await post('/stickers', { media_id: id, name: f.name.replace(/\.[^.]+$/, '').slice(0, 40) });
        S.stickers = await get('/stickers'); renderStickers();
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
  async function newChannel(g) { const n = await modal({ title: 'New channel', input: { placeholder: 'for example: cat photos', max: 40 }, ok: 'Create' }); if (n) try { await post(`/groups/${g.id}/channels`, { name: n }); } catch (e) { toast(e.message); } }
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
      const dlg = h('dialog', { class: 'modal' }, h('h3', {}, title), items.map(([k, label, danger]) => h('button', { class: 'btn ghost block' + (danger ? ' danger' : ''), onclick: () => { dlg.close(); dlg.remove(); resolve(k); } }, label)), h('button', { class: 'btn ghost block', onclick: () => { dlg.close(); dlg.remove(); resolve(null); } }, 'Cancel'));
      dlg.addEventListener('cancel', () => { dlg.remove(); resolve(null); });
      document.body.append(dlg); dlg.showModal();
    });
  }
  async function chatMenu() {
    if (!S.channel) return;
    const own = S.group.owner_id === me.id;
    const pick = await choose('# ' + S.channel.name, [['txt', 'Export chat as text'], ['json', 'Export chat as JSON'], ['rename', 'Rename channel'], ['clear', 'Clear chat for me', true], own ? ['delete', 'Delete channel for everyone', true] : null].filter(Boolean));
    if (pick === 'txt' || pick === 'json') { const a = h('a', { href: `/api/channels/${S.channel.id}/export?format=${pick}`, download: '' }); document.body.append(a); a.click(); a.remove(); }
    if (pick === 'rename') { const n = await modal({ title: 'Rename channel', input: { value: S.channel.name }, ok: 'Save' }); if (n) await patch(`/channels/${S.channel.id}`, { name: n }).catch((e) => toast(e.message)); }
    if (pick === 'clear' && (await modal({ title: 'Clear this chat for you?', body: 'Other people keep their copy.', ok: 'Clear', danger: true }))) await post(`/channels/${S.channel.id}/clear`).catch((e) => toast(e.message));
    if (pick === 'delete' && (await modal({ title: 'Delete #' + S.channel.name + '?', body: 'Every message and file in it is removed for everyone.', ok: 'Delete', danger: true }))) await del(`/channels/${S.channel.id}`).catch((e) => toast(e.message));
  }

  // ---------- search
  function openSearch() {
    const results = h('div', { class: 'results' }, h('p', { class: 'muted pad' }, 'Filters: from:name  in:channel  has:photo|video|sticker|file  before:2026-11-30  after:2026-01-01  "exact phrase"'));
    const input = h('input', { type: 'search', placeholder: 'Search messages', autofocus: true });
    const layer = h('div', { class: 'searchlayer' }, h('header', { class: 'bar' }, h('button', { class: 'icon', onclick: () => layer.remove() }, '‹'), input), results);
    let timer = 0, seq = 0;
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 200); });
    async function run() {
      const q = input.value.trim(); if (!q) return;
      const my = ++seq;
      try {
        const rows = await get('/search?q=' + encodeURIComponent(q));
        if (my !== seq) return;
        clear(results).append(...(rows.length ? rows.map((m) => h('button', { class: 'hit', onclick: () => { layer.remove(); const f = find(m.channel_id); if (f) openChannel(f.g, f.c, m.id); } },
          h('div', { class: 'sub' }, `${m.group} › #${m.channel} · ${m.author} · ${dayOf(m.created_at)} ${timeOf(m.created_at)}`),
          h('div', { class: 'snip' }, snippet(m)))) : [h('p', { class: 'muted pad' }, 'No matches.')]));
      } catch (e) { clear(results).append(h('p', { class: 'muted pad' }, e.message)); }
    }
    document.body.append(layer); input.focus();
  }
  function snippet(m) {
    if (m.kind !== 'text' && !m.body) return `[${m.kind}]`;
    const frag = document.createDocumentFragment();
    String(m.snippet || m.body).split(/(\[[^\]]*\])/).forEach((p) => frag.append(p.startsWith('[') && p.endsWith(']') ? h('mark', {}, p.slice(1, -1)) : p));
    return frag;
  }

  // ---------- live events
  function onEvent(ev) {
    const d = ev.data;
    if (ev.type === 'resync') { reload(); return; }
    if (ev.type === 'group.update' || ev.type === 'group.gone') { loadGroups().catch(() => {}); return; }
    if (ev.type === 'channel.cleared' && S.channel?.id === d.channel_id) { S.msgs = []; renderMsgs(); return; }
    const inView = S.channel && d.channel_id === S.channel.id || d.channel_id === undefined && S.channel && d.id === S.channel.id;
    if (ev.type === 'message.new') {
      if (S.channel && d.channel_id === S.channel.id && !S.jumped) {
        const nearEnd = el.msgs.scrollHeight - el.msgs.scrollTop - el.msgs.clientHeight < 160 || d.author_id === me.id;
        S.msgs.push({ ...d, viewed: false }); renderMsgs(nearEnd ? 'end' : 'keep', el.msgs.scrollHeight);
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

  const stop = connect(onEvent, (on) => { S.online = on; el.status.className = 'dot ' + (on ? 'ok' : 'bad'); if (on) reload().catch(() => {}); });
  const openById = (id) => { const f = find(Number(id)); if (f) openChannel(f.g, f.c); };
  navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.type === 'open') openById(new URL(e.data.url, location.origin).searchParams.get('channel')); });
  loadGroups().then(() => {
    const want = new URLSearchParams(location.search).get('channel');
    if (want) { history.replaceState(null, '', '/'); openById(want); return; }
    const g = S.groups[0]; if (g && matchMedia('(min-width: 800px)').matches) openChannel(g, g.channels[0]);
  }).catch((e) => toast(e.message));
  return stop;
}
