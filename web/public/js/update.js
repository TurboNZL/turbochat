// Stale-copy guard: ask the server which build is current; if this page is older, wipe the workers and caches and reload.
import { BUILD } from './version.js';

async function reset() {
  try { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); } catch { /* none */ }
  try { for (const k of await caches.keys()) await caches.delete(k); } catch { /* none */ }
  location.reload();
}

export async function checkForUpdate() {
  if (BUILD.startsWith('__')) return; // not stamped (local or non-Pages), nothing to compare
  try {
    const t = await (await fetch('/js/version.js', { cache: 'no-store' })).text();
    const live = /BUILD\s*=\s*'([^']+)'/.exec(t)?.[1];
    if (!live || live.startsWith('__') || live === BUILD) { sessionStorage.removeItem('reset-for'); return; }
    if (sessionStorage.getItem('reset-for') === live) return; // already tried for this build; avoid a loop
    sessionStorage.setItem('reset-for', live);
    await reset();
  } catch { /* offline or storage blocked: leave it */ }
}
