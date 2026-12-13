// Chat info: the overview you see before any settings. Who is in it, what was shared in it, then the chat's own settings.
import { h, clear, contextMenu, dayOf, toast } from './util.js';
import { get } from './api.js';
import { icon } from './icons.js';

const URL_RE = /https?:\/\/[^\s<>"']+/g;
const hue = (s) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);

// ctx: { me, group, channel, modeText(), jump(messageId), search(), invite(), lifetime(), background(), more: [[label, fn, { danger }]], onClose }
export function openInfo(ctx) {
  const { me, group, channel } = ctx;
  const own = group.owner_id === me.id;
  const body = h('div', { class: 'settings-body info' });
  const moreBtn = h('button', { class: 'icon', 'aria-label': 'More options', title: 'More options', onclick: () => { const r = moreBtn.getBoundingClientRect(); contextMenu(r.right - 190, r.bottom + 4, ctx.more); } }, icon('more'));
  const layer = h('div', { class: 'searchlayer' },
    h('header', { class: 'bar' }, h('button', { class: 'icon', 'aria-label': 'Back', onclick: close }, icon('back')), h('strong', { class: 'grow' }, 'Chat info'), moreBtn),
    body);
  function close() { layer.remove(); ctx.onClose?.(); }
  document.body.append(layer);
  layer.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

  const act = (name, label, fn) => h('button', { class: 'btn plain info-act', onclick: fn }, icon(name, 22), h('span', {}, label));
  const lifetime = h('span', { class: 'muted' }, ctx.modeText());
  const row = (name, label, right, fn) => h('button', { class: 'info-row bt-row', onclick: async () => { await fn(); lifetime.textContent = ctx.modeText(); } }, icon(name, 20), h('span', { class: 'grow' }, label), right);

  // shared things, from the latest messages of this chat
  const shared = h('div', { class: 'shared' }, h('p', { class: 'muted pad' }, 'Loading…'));
  const tabs = { media: [], links: [], files: [] };
  let tab = 'media';
  const names = { media: 'Media', links: 'Links', files: 'Files' };
  const tabbar = h('div', { class: 'tabs', role: 'tablist' });
  function paintTabs() {
    clear(tabbar).append(...Object.keys(tabs).map((k) => h('button', { class: 'tab', role: 'tab', 'aria-selected': String(k === tab), onclick: () => { tab = k; paintTabs(); paintShared(); } }, `${names[k]} ${tabs[k].length}`)));
  }
  const jumpTo = (m) => { close(); ctx.jump(m.id); };
  function paintShared() {
    const items = tabs[tab];
    if (!items.length) { clear(shared).append(h('p', { class: 'muted pad' }, tab === 'media' ? 'No photos or videos yet.' : tab === 'links' ? 'No links yet.' : 'No files yet.')); return; }
    if (tab === 'media') {
      clear(shared).append(h('div', { class: 'mgrid' }, items.map((m) => h('button', { class: 'mcell', 'aria-label': (m.kind === 'video' ? 'Video' : m.kind === 'sticker' ? 'Sticker' : 'Photo') + ' from ' + m.author + ', ' + dayOf(m.created_at), onclick: () => jumpTo(m) },
        m.kind === 'video' ? h('span', { class: 'mplay' }, icon('play', 24)) : h('img', { src: `/api/media/${m.media_id}`, loading: 'lazy', alt: '' })))));
    } else {
      clear(shared).append(...items.map((m) => h('button', { class: 'hit', onclick: () => jumpTo(m) }, icon(tab === 'links' ? 'send' : 'download', 18),
        h('div', { class: 'hitbody' }, h('div', { class: 'snip' }, tab === 'links' ? m.url : (m.body || 'File')), h('div', { class: 'sub' }, `${m.author} · ${dayOf(m.created_at)}`)))));
    }
  }
  (async () => {
    try {
      let all = [], before = '';
      for (let i = 0; i < 3; i++) {
        const page = await get(`/channels/${channel.id}/messages?limit=200${before}`);
        all = page.concat(all);
        if (page.length < 200) break;
        before = `&before=${page[0].id}`;
      }
      for (const m of all.slice().reverse()) {
        if (m.expired || m.view_once || m.deleted) continue;
        if (m.media_id && (m.kind === 'image' || m.kind === 'video')) tabs.media.push(m);
        else if (m.media_id && m.kind === 'file') tabs.files.push(m);
        for (const u of (m.body || '').match(URL_RE) || []) tabs.links.push({ ...m, url: u });
      }
      paintTabs(); paintShared();
    } catch (e) { clear(shared).append(h('p', { class: 'muted pad' }, e.message)); }
  })();

  body.append(
    h('section', { class: 'info-hero' },
      h('div', { class: 'info-icon', style: `--h:${hue(channel.name)}` }, icon('chat', 40)),
      h('h1', {}, channel.name),
      h('p', { class: 'muted' }, `${group.name} · ${group.members.length} member${group.members.length === 1 ? '' : 's'}`),
      h('div', { class: 'info-acts' }, act('search', 'Search', () => { close(); ctx.search(); }), act('invite', 'Invite', ctx.invite))),
    h('section', { class: 'card bt-panel' }, h('h2', { class: 'bt-panel-title' }, 'Media, links and files'), tabbar, shared),
    h('section', { class: 'card bt-panel' }, h('h2', { class: 'bt-panel-title' }, `Members · ${group.members.length}/10`),
      group.members.map((m) => h('div', { class: 'urow' },
        h('div', { class: 'avatar', style: `--h:${hue(m.name)}`, 'aria-hidden': 'true' }, [...m.name][0]?.toUpperCase() || '?'),
        h('div', { class: 'grow' }, h('strong', {}, m.name), m.id === me.id ? h('span', { class: 'tag' }, 'you') : null, m.id === group.owner_id ? h('span', { class: 'tag' }, 'owner') : null)))),
    h('section', { class: 'card bt-panel' }, h('h2', { class: 'bt-panel-title' }, 'This chat'),
      row('clock', 'Message lifetime', lifetime, ctx.lifetime),
      row('image', 'Chat background', icon('back', 16), ctx.background)));
  paintTabs();
  return { close };
}
