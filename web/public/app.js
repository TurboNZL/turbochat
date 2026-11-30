// Placeholder client shell: shows whether the server is reachable. The real client replaces this.
const $ = id => document.getElementById(id);
fetch('/api/health').then(r => r.json()).then(h => {
  $('dot').className = 'dot ok'; $('status').textContent = 'Connected';
  $('version').textContent = h.version; $('mode').textContent = h.mode || 'unknown';
}).catch(() => { $('dot').className = 'dot bad'; $('status').textContent = 'Server unreachable'; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
