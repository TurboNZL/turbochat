import { h, clear, toast } from './util.js';
import { icon } from './icons.js';
// Chat background: kept on this device. A preset, a plain colour or one of your own pictures, with an adjustable dim.
export const PRESETS = [
  ['Default', ''],
  ['Midnight', 'linear-gradient(160deg,#0b1020,#16213f 60%,#1d2b57)'],
  ['Aurora', 'linear-gradient(160deg,#0d1b2a,#1b4332 55%,#2a6f5a)'],
  ['Dusk', 'linear-gradient(160deg,#1a1033,#3b1f5c 55%,#7a335e)'],
  ['Ember', 'linear-gradient(160deg,#1c0f0f,#4a1d1d 55%,#8a3b1c)'],
  ['Ocean', 'linear-gradient(160deg,#06141f,#0b3a53 55%,#127c8a)'],
  ['Dots', 'radial-gradient(#ffffff14 1.2px, transparent 1.4px) 0 0/22px 22px, #0f1115'],
  ['Grid', 'linear-gradient(#ffffff0d 1px, transparent 1px) 0 0/28px 28px, linear-gradient(90deg,#ffffff0d 1px, transparent 1px) 0 0/28px 28px, #0f1115'],
];
const KEY = (chat) => 'chat-bg:' + chat;
export const getBg = (chat) => { try { return JSON.parse(localStorage.getItem(KEY(chat)) || '{}'); } catch { return {}; } };
export const setBg = (chat, v) => { try { if (v && v.type) localStorage.setItem(KEY(chat), JSON.stringify(v)); else localStorage.removeItem(KEY(chat)); } catch { /* storage may be blocked or full */ } };

export function applyBackground(el, chat) {
  const b = chat == null ? {} : getBg(chat);
  let css = '';
  if (b.type === 'preset') css = PRESETS.find((p) => p[0] === b.value)?.[1] || '';
  else if (b.type === 'color') css = b.value;
  else if (b.type === 'image' && b.value) {
    const dim = Math.min(0.85, Math.max(0, b.dim ?? 0.35));
    css = `linear-gradient(rgba(10,12,16,${dim}), rgba(10,12,16,${dim})), center / cover no-repeat url("${b.value}")`;
  }
  el.style.setProperty('--chat-bg', css || 'transparent');
  el.classList.toggle('has-bg', !!css);
}

/** Shrinks a picked picture so it fits in local storage. */
export async function pictureToData(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.8);
}

/** The picker for one chat. Calls onChange() after every change so the chat can repaint behind it. */
export function openBackgroundPicker(chat, chatName, onChange) {
  const body = h('div', { class: 'settings-body' });
  const layer = h('div', { class: 'searchlayer' }, h('header', { class: 'bar' }, h('button', { class: 'icon', 'aria-label': 'Close', onclick: () => layer.remove() }, icon('back')), h('strong', {}, 'Background · ' + chatName)), body);
  document.body.append(layer);
  function paint() {
    const cur = getBg(chat);
    const sw = h('div', { class: 'swatches' }, PRESETS.map(([name, css]) => h('button', {
      class: 'swatch' + ((cur.type === 'preset' && cur.value === name) || (!cur.type && name === 'Default') ? ' on' : ''), title: name, 'aria-label': name, style: css ? `background:${css}` : '',
      onclick: () => { setBg(chat, name === 'Default' ? {} : { type: 'preset', value: name }); onChange(); paint(); } }, name === 'Default' ? 'Aa' : '')));
    const color = h('input', { type: 'color', value: cur.type === 'color' ? cur.value : '#101520', 'aria-label': 'Pick a colour', oninput: (e) => { setBg(chat, { type: 'color', value: e.target.value }); onChange(); } });
    const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
      const f = file.files[0]; file.value = ''; if (!f) return;
      try { setBg(chat, { type: 'image', value: await pictureToData(f), dim: getBg(chat).dim ?? 0.35 }); onChange(); paint(); } catch { toast('Could not use that picture'); } } });
    const dim = h('input', { type: 'range', min: 0, max: 85, value: Math.round((cur.dim ?? 0.35) * 100), 'aria-label': 'Dim picture', oninput: (e) => { const g = getBg(chat); if (g.type === 'image') { setBg(chat, { ...g, dim: e.target.value / 100 }); onChange(); } } });
    clear(body).append(h('section', { class: 'card' }, h('p', { class: 'muted' }, 'Only for this chat, and only on this device.'), sw,
      h('div', { class: 'row wrap' }, h('label', { class: 'colorpick' }, color, ' Colour'), h('button', { class: 'btn ghost', onclick: () => file.click() }, [icon('image', 18), ' Your picture']), file),
      cur.type === 'image' ? h('label', { class: 'dimrow' }, 'Dim ', dim) : null));
  }
  paint();
}
