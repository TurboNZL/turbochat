// Plugins (turboengine `plugins` module): Settings > Plugins lists them, each with a switch and its own page. The module and React
// live in vendor/plugins.js (built from web/plugins, see docs/PLUGINS.md) and are only loaded after the app has drawn.
// The feedback toolbar is a plugin (TurboNZL/turboengine-extras/Plugins/feedback-toolbar), downloaded and updated from here.
import { h, clear, modal, toast, switchRow } from './util.js';
import { icon } from './icons.js';

const TOKEN_KEY = 'turbo.plugins.token';
const FEEDBACK_SOURCE = 'TurboNZL/turboengine-extras/Plugins/feedback-toolbar';
const read = (k) => { try { return localStorage.getItem(k) ?? ''; } catch { return ''; } };
// Element.append(array) would write the array as text, so lists are spread
const put = (el, x) => clear(el).append(...[x].flat().filter((k) => k != null));
const write = (k, v) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* storage blocked */ } };

let mod = null;
export const plugins = () => (mod ??= import('./vendor/plugins.js').catch((e) => { console.warn('[plugins] not loaded:', e); mod = null; return null; }));

// The app has no address per screen, so the screen showing is put in the address (?screen=…); the feedback plugin keeps its
// marks per address and hears a change through popstate.
export function screenKey() {
  if (document.querySelector('.cam')) return 'camera';
  if (document.querySelector('.lightbox')) return 'viewer';
  const layer = [...document.querySelectorAll('.searchlayer')].pop();
  if (layer) return (layer.querySelector('.bar strong')?.textContent?.trim() || 'search').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  if (document.querySelector('.auth')) return 'sign-in';
  const app = document.querySelector('.app');
  if (app) return document.querySelector('.pane .title strong') && (app.dataset.view === 'chat' || matchMedia('(min-width: 800px)').matches) ? 'chat' : 'chats';
  return '';
}
function followScreen(p) {
  let last = null, t = 0;
  const check = () => {
    const k = screenKey(); p.setScreen('/' + k);
    if (k === last) return;
    last = k;
    const q = new URLSearchParams(location.search);
    // an address that carries something for the app (an invite, a chat to open) is left alone until the app has read it
    if ([...q.keys()].some((x) => x !== 'screen')) return;
    history.replaceState(history.state, '', k ? `/?screen=${k}` : '/');
    dispatchEvent(new PopStateEvent('popstate'));
  };
  new MutationObserver(() => { clearTimeout(t); t = setTimeout(check, 80); }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-view'] });
  check();
}

/**
 * Starts every plugin that is switched on. The feedback toolbar used to be part of the app (keys feedback.on/repo/token): someone
 * who had set it up gets the plugin downloaded once, with the same repository, token and switch.
 */
export async function startPlugins() {
  const p = await plugins(); if (!p) return;
  followScreen(p);
  p.startPlugins();
  try {
    if (read('feedback.migrated')) return;
    const on = read('feedback.on') === '1', repo = read('feedback.repo'), token = read('feedback.token');
    if (!on && !repo && !token) { write('feedback.migrated', '1'); return; }
    localStorage.setItem('turbo.plugin.feedback.on', JSON.stringify(on));
    if (repo) localStorage.setItem('turbo.plugin.feedback.repo', JSON.stringify(repo));
    if (token) localStorage.setItem('turbo.plugin.feedback.token', JSON.stringify(token));
    if (!p.usePlugins.getState().installed.some((i) => i.manifest.id === 'feedback')) {
      const r = await p.installPlugin(FEEDBACK_SOURCE, { trusted: true });
      if (!r.ok) return; // offline: next start
    }
    if (on) await p.setPluginOn('feedback', true);
    ['feedback.on', 'feedback.repo', 'feedback.token'].forEach((k) => write(k, ''));
    write('feedback.migrated', '1');
  } catch { /* next start */ }
}

/** Settings > Plugins: the downloader, the featured list and every plugin with its switch. */
export function pluginsCard() {
  const card = h('section', { class: 'card' }, h('h2', { class: 'bt-panel-title' }, 'Plugins'), h('p', { class: 'muted' }, 'Loading…'));
  let unsub = null;
  plugins().then((p) => {
    if (!p) { clear(card).append(h('h2', { class: 'bt-panel-title' }, 'Plugins'), h('p', { class: 'muted' }, 'Plugins could not be loaded.')); return; }
    let store = null, msg = '', busy = false, askTrust = null;
    const featured = h('div'), rows = h('div'), note = h('p', { class: 'muted', 'aria-live': 'polite' }), trust = h('div');
    const input = h('input', { type: 'text', placeholder: 'Author/Repo/Folder', autocapitalize: 'none', autocomplete: 'off', spellcheck: false, 'aria-label': 'Plugin, as Author/Repo/Folder', oninput: () => { if (askTrust) { askTrust = null; paintTrust(); } } });
    const token = h('input', { type: 'password', value: read(TOKEN_KEY), placeholder: 'fine-grained token, Contents: read', autocomplete: 'off', onchange: (e) => { write(TOKEN_KEY, e.target.value.trim()); readStore(); } });

    async function install(src, trusted = false) {
      const s = p.parseSource(src);
      if (!s) { msg = `Write it as ${p.SOURCE_EXAMPLE}.`; paintMsg(); return; }
      if (!trusted && !p.trustedSource(s)) { askTrust = src; msg = ''; paintTrust(); paintMsg(); return; }
      askTrust = null; busy = true; msg = 'Downloading…'; paintTrust(); paintMsg();
      try { const r = await p.installPlugin(src, { token: read(TOKEN_KEY), trusted: true }); msg = r.message; if (r.ok) input.value = ''; }
      finally { busy = false; paintMsg(); paintRows(); }
    }
    const paintMsg = () => { note.textContent = msg; };
    function paintTrust() {
      clear(trust);
      if (!askTrust) return;
      trust.append(h('div', { class: 'notice', role: 'alert' },
        h('p', {}, `${askTrust} is not from TurboNZL. A plugin runs code inside ${p.APP.name} with the same access as the app (your chats on this device, your settings and tokens). Only download it if you trust whoever wrote it.`),
        h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => install(askTrust, true) }, 'Download anyway'), h('button', { class: 'btn ghost', onclick: () => { askTrust = null; paintTrust(); } }, 'Cancel'))));
    }
    function paintRows() {
      const list = p.pluginRows();
      put(rows, list.length ? list.map((r) => h('div', { class: 'urow plugin' },
        h('div', { class: 'grow' }, h('div', {}, h('b', {}, r.name), h('span', { class: 'muted' }, `  ${r.version}${r.source ? ' · ' + r.source : ''}`)),
          h('div', { class: 'muted small' }, r.description), r.blocked || r.error ? h('div', { class: 'error small' }, r.error ?? r.blocked) : null),
        switchRow(r.on && !r.blocked, '', (v) => p.setPluginOn(r.id, v)),
        h('button', { class: 'btn ghost', 'aria-label': `Remove ${r.name}`, onclick: async () => { if (await modal({ title: `Remove ${r.name}?`, body: 'Its code and its switch are removed from this device.', ok: 'Remove', danger: true })) p.removePlugin(r.id); } }, 'Remove'),
        r.hasPage ? h('button', { class: 'btn', 'aria-label': `Open the ${r.name} page`, onclick: () => openPluginPage(p, r.id) }, 'Open') : null))
        : h('p', { class: 'muted' }, 'No plugins yet.'));
      rows.querySelectorAll('.switch input').forEach((box, i) => { if (list[i].blocked) box.disabled = true; box.setAttribute('aria-label', `${list[i].name} on or off`); });
      const have = new Set(list.map((r) => r.id));
      put(featured, store === null ? h('p', { class: 'muted' }, 'Reading the list…') : typeof store === 'string' ? h('p', { class: 'muted' }, store)
        : !store.length ? h('p', { class: 'muted' }, 'No featured plugins yet.')
        : store.map((e) => h('div', { class: 'urow' }, h('div', { class: 'grow' }, h('div', {}, e.name), h('div', { class: 'muted small' }, e.description)),
          have.has(e.id) ? h('span', { class: 'muted' }, 'Installed') : h('button', { class: 'btn', disabled: busy, onclick: () => install(e.source) }, 'Download'))));
    }
    function readStore() { p.readStore(read(TOKEN_KEY)).then((s) => { store = s; paintRows(); }).catch((e) => { store = `Could not read the featured list: ${e.message}`; paintRows(); }); }

    clear(card).append(h('h2', { class: 'bt-panel-title' }, 'Plugins'),
      h('p', { class: 'muted' }, 'Paste a plugin as Author/Repo/Folder. Downloaded plugins start switched off.'),
      h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); if (input.value.trim()) install(input.value.trim()); } }, input, h('button', { class: 'btn', type: 'submit' }, 'Download')),
      trust, note,
      h('details', {}, h('summary', { class: 'muted' }, 'GitHub token for private plugin repositories'), h('label', { class: 'field' }, token, h('span', { class: 'muted' }, 'Only used to download plugins and the featured list. It stays on this device.'))),
      h('h3', {}, 'Featured'), featured, h('h3', {}, 'Your plugins'), rows);
    paintRows(); readStore();
    unsub = p.usePlugins.subscribe(paintRows);
    // stop listening once Settings has closed
    const gone = new MutationObserver(() => { if (!card.isConnected) { unsub?.(); gone.disconnect(); } });
    gone.observe(document.body, { childList: true, subtree: true });
  });
  return card;
}

/** A plugin's own page, as a screen over Settings. */
function openPluginPage(p, id) {
  const row = p.pluginRows().find((r) => r.id === id);
  if (!row) return;
  const box = h('div');
  let undo = () => undefined, unsub = null;
  const sw = switchRow(row.on && !row.blocked, 'On', (v) => p.setPluginOn(id, v));
  const close = () => { undo(); unsub?.(); layer.remove(); };
  const layer = h('div', { class: 'searchlayer' }, h('header', { class: 'bar' }, h('button', { class: 'icon', 'aria-label': 'Back', onclick: close }, icon('back')), h('strong', {}, row.name), h('span', { class: 'grow' }), sw),
    h('div', { class: 'settings-body' }, box));
  unsub = p.usePlugins.subscribe(() => { const r = p.pluginRows().find((x) => x.id === id); const b = sw.querySelector('input'); if (r && b) b.checked = r.on && !r.blocked; });
  document.body.append(layer);
  const say = (t, bad) => clear(box).append(h('section', { class: 'card' }, h('p', { class: bad ? 'error' : 'muted' }, t)));
  if (row.blocked || row.error) { say(row.error ?? row.blocked, true); return; }
  say('Loading…');
  p.renderPage(box, id, say).then((u) => { if (layer.isConnected) undo = u; else u(); }).catch((e) => { toast(e.message); });
}
