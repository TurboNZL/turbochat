import { checkForUpdate } from './update.js';
import { get, post } from './api.js';
import { $, toast } from './util.js';
import { showAuth } from './auth.js';
import { startPlugins } from './plugins.js';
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
// plugins (the feedback toolbar is one) start once the app has drawn
setTimeout(() => { void startPlugins(); }, 0);

// A new deploy installs a new worker that takes over at once (skipWaiting + claim); reload once when that happens so the open page is never stale. Also look for one whenever the app comes back to the foreground.
checkForUpdate();
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForUpdate(); });
if ('serviceWorker' in navigator) {
  const had = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !reloaded) { reloaded = true; location.reload(); } });
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((reg) => {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch(() => {});
}
