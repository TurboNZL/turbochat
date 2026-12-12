// Wires the feedback toolbar into the app. The toolbar code is only loaded once it has been switched on.
import { BUILD } from './version.js';

const K = { on: 'feedback.on', repo: 'feedback.repo', token: 'feedback.token' };
const read = (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
export const feedbackSettings = () => ({ enabled: read(K.on) === '1', repo: read(K.repo), token: read(K.token) });
export function setFeedbackSettings(p) {
  try {
    if ('enabled' in p) localStorage.setItem(K.on, p.enabled ? '1' : '0');
    if ('repo' in p) localStorage.setItem(K.repo, p.repo.trim());
    if ('token' in p) localStorage.setItem(K.token, p.token.trim());
  } catch { /* storage blocked */ }
  return refreshFeedback();
}

// The app has no address per screen, so a mark's "page" is the screen that is showing.
export function screenKey() {
  if (document.querySelector('.cam')) return '/camera';
  if (document.querySelector('.lightbox')) return '/viewer';
  const layer = [...document.querySelectorAll('.searchlayer')].pop();
  if (layer) return '/' + (layer.querySelector('.bar strong')?.textContent?.trim() || 'search');
  if (document.querySelector('.auth')) return '/sign-in';
  const app = document.querySelector('.app');
  if (app) return document.querySelector('.pane .title strong') && (app.dataset.view === 'chat' || matchMedia('(min-width: 800px)').matches) ? '/chat' : '/chats';
  return '/';
}

const loadShot = () => (window.htmlToImage ? Promise.resolve() : new Promise((res, rej) => {
  const s = document.createElement('script'); s.src = '/js/vendor/html-to-image.js'; s.onload = res; s.onerror = rej; document.head.append(s);
}));

let fb = null, loading = null;
export async function refreshFeedback() {
  if (!fb) {
    if (!feedbackSettings().enabled) return;
    loading ??= import('./feedback.js').then(({ createFeedback }) => {
      fb = createFeedback({
        app: 'turbochat', settings: feedbackSettings, page: screenKey,
        context: () => ({ site: BUILD.startsWith('__') ? 'dev' : BUILD, screen: screenKey(), 'touch': matchMedia('(pointer: coarse)').matches ? 'yes' : 'no', browser: navigator.userAgent.replace(/^Mozilla\/5\.0 /, '').slice(0, 90) }),
        capture: async (el) => { await loadShot(); return window.htmlToImage.toPng(el, { pixelRatio: 1, cacheBust: false }); },
      });
      // marks belong to a screen, so notice when the screen changes
      let last = screenKey(), t = 0;
      new MutationObserver(() => { clearTimeout(t); t = setTimeout(() => { const k = screenKey(); if (k !== last) { last = k; fb.pageChanged(); } }, 80); }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-view'] });
    });
    await loading;
  }
  fb.refresh();
}
