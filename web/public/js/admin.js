// Admin panel: list accounts, grant or remove admin, delete an account, set the GIF key.
import { get, post, del, api } from './api.js';
import { h, clear, modal, toast, dayOf } from './util.js';
import { icon } from './icons.js';

export function openAdmin({ me }) {
  const body = h('div', { class: 'settings-body' });
  const layer = h('div', { class: 'searchlayer' }, h('header', { class: 'bar' }, h('button', { class: 'icon', 'aria-label': 'Close', onclick: () => layer.remove() }, icon('back')), h('strong', {}, 'Admin panel')), body);
  document.body.append(layer);

  async function paint() {
    const [users, gif] = await Promise.all([get('/admin/users'), get('/gifs/status')]);
    const key = h('input', { type: 'password', placeholder: gif.enabled ? 'Key is set. Paste a new one to replace it' : 'Giphy API key', autocomplete: 'off', autocapitalize: 'none' });
    clear(body).append(
      h('section', { class: 'card' }, h('h2', { class: 'bt-panel-title' }, `Accounts (${users.length})`),
        users.map((u) => h('div', { class: 'urow' },
          h('div', { class: 'grow' }, h('strong', {}, u.name), u.admin ? h('span', { class: 'tag' }, 'admin') : null, u.id === me.id ? h('span', { class: 'tag' }, 'you') : null,
            h('div', { class: 'sub' }, `${u.username ? '@' + u.username + ' · ' : ''}${u.groups} group${u.groups === 1 ? '' : 's'} · ${u.messages} message${u.messages === 1 ? '' : 's'} · joined ${dayOf(u.created_at)}${u.last_seen ? ' · seen ' + dayOf(u.last_seen) : ''}`)),
          h('button', { class: 'btn ghost', onclick: async () => {
            if (!(await modal({ title: (u.admin ? 'Remove admin from ' : 'Make admin: ') + u.name + '?', body: u.admin ? 'They lose access to the admin panel.' : 'They can see and delete every account and change the GIF key.', ok: u.admin ? 'Remove admin' : 'Make admin', danger: true }))) return;
            try { await post(`/admin/users/${u.id}/admin`, { admin: !u.admin }); paint(); } catch (e) { toast(e.message); }
          } }, u.admin ? 'Remove admin' : 'Make admin'),
          u.id === me.id ? null : h('button', { class: 'icon danger', 'aria-label': 'Delete ' + u.name, title: 'Delete account', onclick: async () => {
            if (!(await modal({ title: 'Delete ' + u.name + '?', body: 'Their account, messages, photos and stickers are removed for everyone. Groups they created pass to another member, or are deleted if nobody else is in them. This cannot be undone.', ok: 'Delete account', danger: true }))) return;
            try { await del('/admin/users/' + u.id); toast('Deleted ' + u.name); paint(); } catch (e) { toast(e.message); }
          } }, icon('trash'))))),
      h('section', { class: 'card' }, h('h2', { class: 'bt-panel-title' }, 'GIFs'),
        h('p', { class: 'muted' }, 'GIF search uses a free Giphy API key (developers.giphy.com). Searches go through this server, so people’s browsers never contact Giphy. Leave empty and save to turn GIFs off.'),
        key, h('div', { class: 'row' }, h('button', { class: 'btn', onclick: async () => { try { await api('PUT', '/admin/gif-key', { key: key.value }); toast('Saved'); paint(); } catch (e) { toast(e.message); } } }, 'Save key'))));
  }
  paint().catch((e) => toast(e.message));
}
