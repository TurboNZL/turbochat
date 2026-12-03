// Account settings: passkeys, TOTP sign-in, sign out.
import { get, post, del, addPasskey } from './api.js';
import { h, clear, modal, toast, b64u } from './util.js';
import { api, patch } from './api.js';
import { icon } from './icons.js';
import { PRESETS, getBg, setBg, pictureToData } from './background.js';
import { openAdmin } from './admin.js';

export function openSettings({ me, onLogout, refresh, background }) {
  const body = h('div', { class: 'settings-body' });
  const layer = h('div', { class: 'searchlayer' }, h('header', { class: 'bar' }, h('button', { class: 'icon', 'aria-label': 'Close', onclick: () => layer.remove() }, icon('back')), h('strong', {}, 'Settings')), body);
  document.body.append(layer);

  async function paint() {
    const [info, keys] = await Promise.all([get('/me'), get('/me/passkeys')]);
    const u = info.user;
    clear(body).append(
      h('section', { class: 'card' }, h('h3', {}, 'Account'), h('p', {}, u.name, u.username ? h('span', { class: 'muted' }, '  @' + u.username) : null)),
      h('section', { class: 'card' }, h('h3', {}, 'Passkeys'),
        keys.map((k) => h('div', { class: 'row' }, h('span', { class: 'grow' }, `${k.label} · added ${new Date(k.created_at * 1000).toLocaleDateString()}`),
          keys.length > 1 ? h('button', { class: 'btn ghost danger', onclick: async () => { if (await modal({ title: 'Remove this passkey?', ok: 'Remove', danger: true })) { await del('/me/passkeys/' + k.id).catch((e) => toast(e.message)); paint(); } } }, 'Remove') : null)),
        h('button', { class: 'btn', onclick: async () => { try { await addPasskey(); toast('Passkey added'); paint(); } catch (e) { toast(e.message || 'Cancelled'); } } }, 'Add a passkey'),
        h('p', { class: 'muted' }, 'Add one on every device that has no synced passkey. On a computer, the browser can offer to use your phone by scanning a QR code.')),
      appearanceCard(),
      privacyCard(u),
      await notifCard(),
      totpCard(u),
      u.admin ? h('section', { class: 'card' }, h('h3', {}, 'Admin'), h('p', { class: 'muted' }, 'Manage accounts and the GIF key.'), h('button', { class: 'btn', onclick: () => openAdmin({ me: u }) }, [icon('shield', 18), ' Admin panel'])) : null,
      h('section', { class: 'card' }, h('button', { class: 'btn ghost', onclick: async () => { await post('/auth/logout'); layer.remove(); onLogout(); } }, 'Sign out')));
  }

  // Notifications: a Web Push subscription for this device.
  async function notifCard() {
    const card = h('section', { class: 'card' }, h('h3', {}, 'Notifications'));
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent);
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      card.append(h('p', { class: 'muted' }, ios ? 'On iPhone, notifications work once the app is added to the Home Screen (Share, then Add to Home Screen) and opened from there.' : 'This browser does not support notifications.'));
      return card;
    }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub && Notification.permission === 'granted') {
      card.append(h('p', {}, 'On for this device.'), h('button', { class: 'btn ghost', onclick: async () => {
        await api('DELETE', '/push/subscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); paint();
      } }, 'Turn off'));
    } else {
      card.append(h('p', { class: 'muted' }, 'Get a notification when someone writes while the app is closed. Not sent while the app is open.'),
        h('button', { class: 'btn', onclick: async () => {
          try {
            if ((await Notification.requestPermission()) !== 'granted') { toast('Notifications are blocked for this site'); return; }
            const { key } = await get('/push/key');
            const s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u.dec(key) });
            const j = s.toJSON();
            await post('/push/subscribe', { endpoint: j.endpoint, keys: j.keys });
            toast('Notifications are on'); paint();
          } catch (e) { toast(e.name === 'AbortError' ? 'This browser could not reach its push service. Chrome needs to be able to reach Google, and Brave needs "Use Google Services for Push Messaging" turned on in its settings.' : e.message || 'Could not turn notifications on'); }
        } }, 'Turn on notifications'));
    }
    return card;
  }

  function appearanceCard() {
    const card = h('section', { class: 'card' }, h('h3', {}, 'Chat background'), h('p', { class: 'muted' }, 'Only on this device.'));
    const cur = getBg();
    const sw = h('div', { class: 'swatches' }, PRESETS.map(([name, css]) => h('button', {
      class: 'swatch' + ((cur.type === 'preset' && cur.value === name) || (!cur.type && name === 'Default') ? ' on' : ''), title: name, 'aria-label': name,
      style: css ? `background:${css}` : '', onclick: () => { setBg(name === 'Default' ? {} : { type: 'preset', value: name }); background?.(); paint(); } }, name === 'Default' ? 'Aa' : '')));
    const color = h('input', { type: 'color', value: cur.type === 'color' ? cur.value : '#101520', 'aria-label': 'Pick a colour', oninput: (e) => { setBg({ type: 'color', value: e.target.value }); background?.(); } });
    const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => { const f = file.files[0]; file.value = ''; if (!f) return; try { setBg({ type: 'image', value: await pictureToData(f), dim: getBg().dim ?? 0.35 }); background?.(); paint(); } catch (e) { toast('Could not use that picture'); } } });
    const dim = h('input', { type: 'range', min: 0, max: 85, value: Math.round((cur.dim ?? 0.35) * 100), 'aria-label': 'Dim picture', oninput: (e) => { const b = getBg(); if (b.type === 'image') { setBg({ ...b, dim: e.target.value / 100 }); background?.(); } } });
    card.append(sw, h('div', { class: 'row wrap' }, h('label', { class: 'colorpick' }, color, ' Colour'), h('button', { class: 'btn ghost', onclick: () => file.click() }, [icon('image', 18), ' Your picture']), file),
      cur.type === 'image' ? h('label', { class: 'dimrow' }, 'Dim ', dim) : null);
    return card;
  }

  function privacyCard(u) {
    const card = h('section', { class: 'card' }, h('h3', {}, 'Read receipts'),
      h('p', { class: 'muted' }, 'Off by default. When on, people who also have it on can see how far you have read, and you can see them. Reading alone never shows: your marker moves when you send a message or open a view-once photo, and it counts everything up to that point.'));
    const on = !!u.read_receipts;
    card.append(h('button', { class: 'switch' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on), onclick: async () => {
      try { await patch('/me/settings', { read_receipts: !on }); me.read_receipts = !on; await refresh?.(); paint(); } catch (e) { toast(e.message); }
    } }, h('span', { class: 'knob' }), on ? 'On' : 'Off'));
    return card;
  }

  function totpCard(u) {
    const card = h('section', { class: 'card' }, h('h3', {}, 'Username and authenticator code'),
      h('p', { class: 'muted' }, 'An extra way to sign in where passkeys are awkward. Choose a username and add the secret to an authenticator app.'));
    if (u.totp) {
      card.append(h('p', {}, 'Enabled for @' + u.username + '.'), h('button', { class: 'btn ghost danger', onclick: async () => { if (await modal({ title: 'Turn off code sign-in?', ok: 'Turn off', danger: true })) { await post('/me/totp/disable'); paint(); } } }, 'Turn off'));
      return card;
    }
    const name = h('input', { type: 'text', placeholder: 'username', value: u.username || '', maxLength: 24, autocapitalize: 'none' });
    const step2 = h('div', { hidden: true });
    card.append(h('div', { class: 'row' }, name, h('button', { class: 'btn', onclick: async () => {
      try {
        const r = await post('/me/totp/start', { username: name.value });
        const code = h('input', { type: 'text', inputMode: 'numeric', placeholder: '6-digit code', maxLength: 6, autocomplete: 'one-time-code' });
        clear(step2).append(
          h('p', {}, 'Add this secret to your authenticator app, then enter a code to confirm.'),
          h('code', { class: 'secret' }, r.secret), h('a', { href: r.uri, class: 'btn ghost' }, 'Open in authenticator app'),
          h('div', { class: 'row' }, code, h('button', { class: 'btn', onclick: async () => { try { await post('/me/totp/finish', { code: code.value }); toast('Code sign-in is on'); paint(); } catch (e) { toast(e.message); } } }, 'Confirm')));
        step2.hidden = false;
      } catch (e) { toast(e.message); }
    } }, 'Set up')), step2);
    return card;
  }
  paint().catch((e) => toast(e.message));
}
