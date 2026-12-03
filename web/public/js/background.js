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
const KEY = 'chat-bg';
export const getBg = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
export const setBg = (v) => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* storage may be blocked */ } };

export function applyBackground(el) {
  const b = getBg();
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
