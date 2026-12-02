import { get, post } from './api.js';
import { $, toast } from './util.js';
import { showAuth } from './auth.js';
import { mountChat } from './chat.js';

const root = $('#root');
let stop = null;

async function boot() {
  stop?.(); stop = null;
  let info;
  try { info = await get('/me'); } catch { root.textContent = 'Server unreachable. Retrying…'; setTimeout(boot, 3000); return; }
  if (!info.user) { showAuth(root, { needsSetup: info.needs_setup, version: info.version, onDone: boot }); return; }
  const code = new URLSearchParams(location.search).get('invite');
  if (code) { try { await post('/invites/join', { code }); toast('Joined the group'); } catch (e) { toast(e.message); } history.replaceState(null, '', '/'); }
  stop = mountChat(root, info.user, boot);
}
boot();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
