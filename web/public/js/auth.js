// Signed-out screens: passkey sign-in, username + code, create account.
import { post, registerPasskey, loginPasskey } from './api.js';
import { h, clear, toast } from './util.js';
import { BUILD } from './version.js';

export function showAuth(root, { needsSetup, version, onDone }) {
  const params = new URLSearchParams(location.search);
  let tab = needsSetup || params.get('invite') ? 'create' : 'passkey';
  const msg = h('p', { class: 'error' });
  const wrap = h('div', { class: 'auth' });
  clear(root).append(wrap);

  // iOS browsers other than Safari, and in-app browsers, are web views that often refuse passkeys
  // outright; the error is the same NotAllowedError as a real cancel, so say what to try instead.
  const ua = navigator.userAgent;
  const iOS = /iPhone|iPad|iPod/.test(ua);
  const inApp = /Snapchat|Instagram|FBAN|FBAV|Line\/|TikTok|musical_ly|GSA\/|; wv\)/i.test(ua);
  const iosOther = iOS && /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/.test(ua);
  const limited = inApp || iosOther;
  const fail = (e) => {
    if (e?.name === 'NotAllowedError') msg.textContent = limited ? 'This browser blocked the passkey request. Open this page in Safari (Share, Open in Safari) and try again.' : 'Cancelled, or the passkey request was blocked. Try again.';
    else msg.textContent = e?.message || 'Something went wrong';
  };
  // creating an account with an invite already joins the group, so drop the code from the address
  const run = (fn) => async () => { msg.textContent = ''; try { await fn(); history.replaceState(null, '', '/'); onDone(); } catch (e) { fail(e); } };

  function paint() {
    const tabs = h('div', { class: 'tabs' }, [['passkey', 'Passkey'], ['code', 'Username + code'], ['create', needsSetup ? 'First account' : 'Create account']].map(([k, l]) =>
      h('button', { class: 'chip' + (tab === k ? ' on' : ''), onclick: () => { tab = k; paint(); } }, l)));
    let form;
    if (tab === 'passkey') {
      form = h('div', {}, h('p', { class: 'muted' }, 'Use the passkey on this device, or your phone through a QR code.'), h('button', { class: 'btn big', onclick: run(loginPasskey) }, 'Sign in with a passkey'));
    } else if (tab === 'code') {
      const u = h('input', { type: 'text', placeholder: 'username', autocapitalize: 'none', autocomplete: 'username' });
      const c = h('input', { type: 'text', placeholder: '6-digit code', inputMode: 'numeric', maxLength: 6, autocomplete: 'one-time-code' });
      form = h('div', {}, u, c, h('button', { class: 'btn big', onclick: run(() => post('/auth/totp', { username: u.value, code: c.value })) }, 'Sign in'),
        h('p', { class: 'muted' }, 'Only works after you turned it on in settings.'));
    } else {
      const n = h('input', { type: 'text', placeholder: 'Your name', maxLength: 32, autocomplete: 'nickname' });
      const c = h('input', { type: 'text', placeholder: needsSetup ? 'Setup code from the server log' : 'Invite code', value: params.get('invite') || '', autocapitalize: 'none' });
      form = h('div', {}, h('p', { class: 'muted' }, needsSetup ? 'No accounts exist yet. The setup code is printed in the server log and saved in the data folder.' : 'Accounts are created with an invite code and a passkey.'),
        n, c, h('button', { class: 'btn big', onclick: run(() => registerPasskey(n.value, c.value)) }, 'Create account with a passkey'));
    }
    const note = limited ? h('p', { class: 'muted' }, 'Passkeys may not work in this browser. If sign-up or sign-in fails, open this page in Safari.') : null;
    clear(wrap).append(h('h1', { class: 'logo' }, 'turbo', h('span', {}, 'chat')), tabs, form, ...(note ? [note] : []), msg, ...(version ? [h('span', { class: 'ver' }, 'v' + version + (BUILD.startsWith('__') ? '' : ' · site ' + BUILD))] : []));
  }
  paint();
}
