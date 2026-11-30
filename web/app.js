// Placeholder client shell: proves the server is reachable. The real client replaces this.
const app = document.getElementById('app');
fetch('/api/health').then(r => r.json())
  .then(h => { app.textContent = `Server ${h.version} is up`; })
  .catch(() => { app.textContent = 'Server unreachable'; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
