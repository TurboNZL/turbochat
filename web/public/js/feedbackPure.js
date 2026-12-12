// Pure parts of the feedback toolbar: session shape, folder names, the notes file, the GitHub upload plan. No DOM.
// Ported from the engine's feedback-toolbar module.
// Mark: { kind: 'pen'|'pin'|'element', page, points?, x?, y?, rect?, note?, element? }   Session: { app, startedAt, marks, pages: [{page, png}], general, context? }

export const emptySession = (app, now = new Date()) => ({ app, startedAt: now.toISOString(), marks: [], pages: [], general: '' });

const p2 = (n) => String(n).padStart(2, '0');
/** `2026-12-08-0930`, in the device's local time. */
export const folderName = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;

/** A file name that is safe in a repo path. */
export const slug = (s) => (s.replace(/^\/+|\/+$/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'home').slice(0, 60);

export function notesMarkdown(s) {
  const out = [`# Feedback for ${s.app}`, '', `Started ${s.startedAt}`, ''];
  if (s.general.trim()) out.push(s.general.trim(), '');
  const fmt = (c) => (c ? Object.entries(c).filter(([, v]) => v !== '').map(([k, v]) => `${k}: ${v}`).join(' · ') : '');
  const pages = [...new Set(s.marks.map((m) => m.page))];
  for (const page of pages) {
    out.push(`## ${page}`, '');
    const ctx = fmt(s.context?.[page]); if (ctx) out.push(`_${ctx}_`, '');
    if (s.pages.find((p) => p.page === page)) out.push(`![${page}](${slug(page)}.png)`, '');
    s.marks.filter((m) => m.page === page).forEach((m, i) => {
      if (m.kind === 'pin' || m.kind === 'element') out.push(`${i + 1}. ${m.note?.trim() || (m.kind === 'element' ? '(element, no text)' : '(pin, no text)')}${m.element ? ` (on ${m.element})` : ''}`);
      else out.push(`${i + 1}. Drawn mark`);
    });
    out.push('');
  }
  return out.join('\n');
}

/** Every file of a session as { path, content, base64 }. Screenshots are base64 without the data-URL prefix. */
export function uploadPlan(s, when) {
  const dir = `${slug(s.app)}/${folderName(when)}`;
  const files = [
    { path: `${dir}/notes.md`, content: notesMarkdown(s), base64: false },
    { path: `${dir}/annotations.json`, content: JSON.stringify({ app: s.app, startedAt: s.startedAt, general: s.general, context: s.context, marks: s.marks }, null, 2), base64: false },
  ];
  for (const p of s.pages) files.push({ path: `${dir}/${slug(p.page)}.png`, content: p.png.replace(/^data:image\/png;base64,/, ''), base64: true });
  return files;
}

/** utf-8 text to base64 for the GitHub contents API. */
export const toBase64 = (text) => { let bin = ''; for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b); return btoa(bin); };

export const parseRepo = (v) => {
  const m = /^\s*([\w.-]+)\/([\w.-]+)\s*$/.exec(v.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, ''));
  return m ? { owner: m[1], repo: m[2] } : null;
};
