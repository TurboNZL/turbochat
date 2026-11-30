// Account settings: passkeys, TOTP sign-in, sign out.
import { get, post, del, addPasskey } from './api.js';
import { h, clear, modal, toast, b64u } from './util.js';
import { api } from './api.js';

export function openSettings({ me, onLogout, refresh }) {
  const body = h('div', { class: 'settings-body' });
  const layer = h('div', { class: 'searchlayer' }, h('header', { class: 'bar' }, h('button', { class: 'icon', onclick: () => layer.remove() }, '‹'), h('strong', {}, 'Settings')), body);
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
      await notifCard(),
      totpCard(u),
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
          } catch (e) { toast(e.message || 'Could not turn notifications on'); }
        } }, 'Turn on notifications'));
    }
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
