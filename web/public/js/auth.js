// Signed-out screens: passkey sign-in, username + code, create account.
import { post, registerPasskey, loginPasskey } from './api.js';
import { h, clear, toast } from './util.js';

export function showAuth(root, { needsSetup, onDone }) {
  const params = new URLSearchParams(location.search);
  let tab = needsSetup || params.get('invite') ? 'create' : 'passkey';
  const msg = h('p', { class: 'error' });
  const wrap = h('div', { class: 'auth' });
  clear(root).append(wrap);

  const fail = (e) => { msg.textContent = e?.name === 'NotAllowedError' ? 'Cancelled.' : e?.message || 'Something went wrong'; };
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
    clear(wrap).append(h('h1', { class: 'logo' }, 'turbo', h('span', {}, 'chat')), tabs, form, msg);
  }
  paint();
}
