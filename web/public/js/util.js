// Tiny DOM and formatting helpers.
// The app's own class names, mapped onto the hooks the themes style (see vendor/turbothemes docs: .btn .btn-accent .btn-ghost .input .card .bt-*).
// Colours, corners and fonts of those come from the chosen look, never from this app.
function hooks(tag, cls = '', type) {
  const t = String(cls).split(/\s+/).filter(Boolean);
  if (t.includes('btn')) { const g = t.indexOf('ghost'); if (g >= 0) t[g] = 'btn-ghost'; else if (!t.includes('plain')) t.push('btn-accent'); }
  if (t.includes('bar')) t.push('bt-top');
  if (t.includes('side')) t.push('bt-side');
  if (tag === 'section' && t.includes('card')) t.push('bt-panel');
  if ((tag === 'textarea' || (tag === 'input' && !/^(checkbox|radio|range|color|file|hidden)$/.test(type || 'text'))) && !t.includes('input')) t.push('input');
  return t.join(' ');
}
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  props = props || {};
  if (tag === 'input' || tag === 'textarea' || 'class' in props) props = { ...props, class: hooks(tag, props.class, props.type) };
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') { if (v) el.className = v; }
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const clear = (el) => { while (el.firstChild) el.firstChild.remove(); return el; };

const pad = (n) => String(n).padStart(2, '0');
export const timeOf = (t) => { const d = new Date(t * 1000); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const dayOf = (t) => {
  const d = new Date(t * 1000), n = new Date();
  const same = (a, b) => a.toDateString() === b.toDateString();
  if (same(d, n)) return 'Today';
  const y = new Date(n); y.setDate(n.getDate() - 1);
  return same(d, y) ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === n.getFullYear() ? undefined : 'numeric' });
};
export const left = (t) => {
  const s = t - Math.floor(Date.now() / 1000);
  if (s <= 0) return 'expiring';
  return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : s < 172800 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
};

// WebAuthn JSON <-> ArrayBuffer
export const b64u = {
  dec(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); s += '='.repeat((4 - (s.length % 4)) % 4); return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer; },
  enc(buf) { let s = ''; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); },
};

// A dialog in the shape every look assumes: backdrop > window > titlebar (h2 + close), body, footer. Resolves when it closes.
export function dialog({ title, body, footer, onClose }) {
  const close = () => { back.remove(); document.removeEventListener('keydown', key, true); onClose?.(); };
  const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const win = h('div', { class: 'bt-window', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'bt-titlebar' }, h('h2', {}, title), h('button', { class: 'bt-close', type: 'button', 'aria-label': 'Close', onclick: close }, '×')),
    h('div', { class: 'bt-body' }, body || null),
    footer ? h('div', { class: 'bt-footer' }, footer) : null);
  const back = h('div', { class: 'bt-backdrop', onpointerdown: (e) => { if (e.target === back) close(); } }, win);
  document.addEventListener('keydown', key, true);
  document.body.append(back);
  return { close, win, back };
}

// A small modal: prompt (text), confirm, or a custom body.
export function modal({ title, body, ok = 'OK', cancel = 'Cancel', input, danger }) {
  return new Promise((resolve) => {
    const field = input != null ? h('input', { type: 'text', value: input.value || '', placeholder: input.placeholder || '', maxLength: input.max || 80 }) : null;
    let settled = false;
    const done = (v) => { if (settled) return; settled = true; d.close(); resolve(v); };
    const d = dialog({
      title, onClose: () => done(null),
      body: [body ? (typeof body === 'string' ? h('p', {}, body) : body) : null, field],
      footer: [cancel ? h('button', { class: 'btn ghost', onclick: () => done(null) }, cancel) : null,
        h('button', { class: 'btn' + (danger ? ' danger' : ''), onclick: () => done(field ? field.value.trim() : true) }, ok)],
    });
    d.win.addEventListener('keydown', (e) => { if (e.key === 'Enter' && field) done(field.value.trim()); });
    (field || d.win.querySelector('.bt-footer .btn:last-child'))?.focus();
  });
}
export function toast(msg) {
  const t = h('div', { class: 'toast' }, msg);
  document.body.append(t); setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 3200);
}

// A custom menu at a point (right click). items: [label, fn, { danger, icon }] or null for a divider. Closes on any outside action.
export function contextMenu(x, y, items) {
  document.querySelectorAll('.ctx').forEach((m) => m.remove());
  const menu = h('div', { class: 'ctx bt-menu', role: 'menu' });
  const close = () => { menu.remove(); for (const [t, f] of off) document.removeEventListener(t, f, true); };
  const off = [];
  for (const it of items.filter(Boolean)) {
    const [label, fn, opt = {}] = it;
    menu.append(h('button', { class: 'ctx-item' + (opt.danger ? ' danger' : ''), role: 'menuitem', onclick: () => { close(); fn(); } }, opt.icon || null, label));
  }
  if (!menu.children.length) return;
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
  const on = (t, f) => { off.push([t, f]); document.addEventListener(t, f, true); };
  on('pointerdown', (e) => { if (!menu.contains(e.target)) close(); });
  on('keydown', (e) => { if (e.key === 'Escape') close(); });
  on('scroll', close); on('contextmenu', (e) => { if (!menu.contains(e.target)) close(); });
  window.addEventListener('blur', close, { once: true });
}

// A real checkbox drawn as a switch by the look (role=switch), with a label. onChange gets the new state.
export function switchRow(on, label, onChange) {
  const box = h('input', { type: 'checkbox', role: 'switch', checked: !!on, onchange: () => onChange(box.checked) });
  return h('label', { class: 'switch' }, box, h('span', {}, label));
}
