// Account settings: passkeys, TOTP sign-in, sign out.
import { get, post, del, addPasskey } from './api.js';
import { h, clear, modal, toast, b64u, switchRow } from './util.js';
import { api, patch } from './api.js';
import { icon } from './icons.js';
import { openAdmin } from './admin.js';
import { feedbackSettings, setFeedbackSettings } from './feedback-start.js';

export function openSettings({ me, onLogout, refresh }) {
  const body = h('div', { class: 'settings-body' });
  const layer = h('div', { class: 'searchlayer' }, h('header', { class: 'bar' }, h('button', { class: 'icon', 'aria-label': 'Close', onclick: () => layer.remove() }, icon('back')), h('strong', {}, 'Settings')), body);
  document.body.append(layer);

  async function paint() {
    const [info, keys] = await Promise.all([get('/me'), get('/me/passkeys')]);
    const u = info.user;
    clear(body).append(
      h('section', { class: 'card' }, h('h2', { class: 'bt-panel-title' }, 'Account'), h('p', {}, u.name, u.username ? h('span', { class: 'muted' }, '  @' + u.username) : null)),
      h('section', { class: 'card' }, h('h2', { class: 'bt-panel-title' }, 'Passkeys'),
        keys.map((k) => h('div', { class: 'row' }, h('span', { class: 'grow' }, `${k.label} · added ${new Date(k.created_at * 1000).toLocaleDateString()}`),
          keys.length > 1 ? h('button', { class: 'btn ghost danger', onclick: async () => { if (await modal({ title: 'Remove this passkey?', ok: 'Remove', danger: true })) { await del('/me/passkeys/' + k.id).catch((e) => toast(e.message)); paint(); } } }, 'Remove') : null)),
        h('button', { class: 'btn', onclick: async () => { try { await addPasskey(); toast('Passkey added'); paint(); } catch (e) { toast(e.message || 'Cancelled'); } } }, 'Add a passkey'),
        h('p', { class: 'muted' }, 'Add one on every device that has no synced passkey. On a computer, the browser can offer to use your phone by scanning a QR code.')),
      appearanceCard(),
      privacyCard(u),
      feedbackCard(),
      await notifCard(),
      totpCard(u),
      u.admin ? h('section', { class: 'card' }, h('h2', { class: 'bt-panel-title' }, 'Admin'), h('p', { class: 'muted' }, 'Manage accounts and the GIF key.'), h('button', { class: 'btn', onclick: () => openAdmin({ me: u }) }, [icon('shield', 18), ' Admin panel'])) : null,
      h('section', { class: 'card' }, h('button', { class: 'btn ghost', onclick: async () => { if (!(await modal({ title: 'Sign out of this device?', ok: 'Sign out' }))) return; await post('/auth/logout'); layer.remove(); onLogout(); } }, 'Sign out')));
  }

  // Notifications: a Web Push subscription for this device.
  async function notifCard() {
    const card = h('section', { class: 'card' }, h('h2', { class: 'bt-panel-title' }, 'Notifications'));
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent);
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      card.append(h('p', { class: 'muted' }, ios ? 'On iPhone, notifications work once the app is added to the Home Screen (Share, then Add to Home Screen) and opened from there.' : 'This browser does not support notifications.'));
      return card;
    }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub && Notification.permission === 'granted') {
      card.append(h('p', {}, 'On for this device.'), h('button', { class: 'btn ghost', onclick: async () => {
        if (!(await modal({ title: 'Turn off notifications on this device?', ok: 'Turn off', danger: true }))) return;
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

  // The look is the engine's picker: styles, colours, wallpaper and the check for newer themes.
  function appearanceCard() {
    return h('section', { class: 'card bt-panel' }, h('h2', { class: 'bt-panel-title' }, 'Appearance'), h('turbo-themes-picker', {}), packsBox());
  }

  // Extra looks are installed by the person, by typing a repository (Author/Repo/Folder). Nothing is named or installed for them.
  function packsBox() {
    const box = h('div', { class: 'packs' });
    const input = h('input', { type: 'text', placeholder: 'Author/Repo/Folder', 'aria-label': 'Theme pack, as Author/Repo/Folder', autocapitalize: 'none', autocomplete: 'off', spellcheck: false });
    const paint = () => {
      const list = window.themes?.packs.list() || [];
      clear(box).append(h('h3', {}, 'Extra looks'), h('p', { class: 'muted' }, 'Paste a theme pack as Author/Repo/Folder. Its looks and colours then show up in the lists above.'),
        h('div', { class: 'row' }, input, h('button', { class: 'btn', onclick: async () => {
          if (!input.value.trim()) return;
          const r = await window.themes.packs.add(input.value.trim()).catch((e) => ({ ok: false, message: e.message }));
          toast(r.message || (r.ok ? 'Installed' : 'Could not install')); if (r.ok) { input.value = ''; paint(); }
        } }, 'Install')),
        list.map((p) => h('div', { class: 'urow' }, h('span', { class: 'grow' }, `${p.repo}${p.dir ? '/' + p.dir : ''}`), h('button', { class: 'btn ghost', onclick: async () => {
          if (!(await modal({ title: 'Remove ' + p.repo + '?', body: 'Its looks and colours are removed from this device.', ok: 'Remove', danger: true }))) return;
          window.themes.packs.remove(p.repo); paint();
        } }, 'Remove'))));
    };
    paint();
    return box;
  }

  function feedbackCard() {
    const f = feedbackSettings();
    const card = h('section', { class: 'card' }, h('h2', { class: 'bt-panel-title' }, 'Feedback toolbar'),
      h('p', { class: 'muted' }, 'Draw on any screen, drop numbered notes or pick an element, then Send. The session is kept as a draft on this device until you send it.'));
    card.append(switchRow(f.enabled, f.enabled ? 'On' : 'Off', async (v) => { await setFeedbackSettings({ enabled: v }); paint(); }));
    if (f.enabled) {
      const repo = h('input', { type: 'text', value: f.repo, placeholder: 'owner/feedback-repository', autocapitalize: 'none', autocomplete: 'off', onchange: (e) => setFeedbackSettings({ repo: e.target.value }) });
      const token = h('input', { type: 'password', value: f.token, placeholder: 'GitHub token', autocomplete: 'off', onchange: (e) => setFeedbackSettings({ token: e.target.value }) });
      card.append(h('label', { class: 'field' }, h('span', { class: 'muted' }, 'Repository'), repo), h('label', { class: 'field' }, h('span', { class: 'muted' }, 'GitHub token'), token),
        h('p', { class: 'muted' }, 'Use a fine-grained token that can only read and write contents of that one repository. It stays on this device. Screenshots include whatever is on screen, so messages may be visible in them.'));
    }
    return card;
  }

  function privacyCard(u) {
    const card = h('section', { class: 'card' }, h('h2', { class: 'bt-panel-title' }, 'Read receipts'),
      h('p', { class: 'muted' }, 'Off by default. When on, people who also have it on can see how far you have read, and you can see them. Reading alone never shows: your marker moves when you send a message or open a view-once photo, and it counts everything up to that point.'));
    const on = !!u.read_receipts;
    card.append(switchRow(on, on ? 'On' : 'Off', async (v) => {
      try { await patch('/me/settings', { read_receipts: v }); me.read_receipts = v; await refresh?.(); } catch (e) { toast(e.message); }
      paint();
    }));
    return card;
  }

  function totpCard(u) {
    const card = h('section', { class: 'card' }, h('h2', { class: 'bt-panel-title' }, 'Username and authenticator code'),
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
