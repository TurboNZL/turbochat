// All server calls. Same origin, so the session cookie rides along.
import { b64u } from './util.js';

export class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

export async function api(method, path, body) {
  const init = { method, credentials: 'same-origin', headers: {} };
  if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await fetch('/api' + path, init);
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error || res.statusText);
  return data;
}
export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const patch = (p, b) => api('PATCH', p, b);
export const del = (p) => api('DELETE', p);

export async function upload(kind, blob) {
  const res = await fetch(`/api/media?kind=${kind}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': blob.type || 'application/octet-stream' }, body: blob });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error || 'upload failed');
  return data.id;
}

// ---- passkeys
const toCreate = (o) => {
  const k = o.publicKey;
  // sign-in has no username step, so the passkey must be discoverable
  k.authenticatorSelection = { ...k.authenticatorSelection, residentKey: 'required', requireResidentKey: true };
  k.challenge = b64u.dec(k.challenge); k.user.id = b64u.dec(k.user.id);
  (k.excludeCredentials || []).forEach((c) => (c.id = b64u.dec(c.id)));
  return o;
};
const regJSON = (c) => ({ id: c.id, rawId: b64u.enc(c.rawId), type: c.type, extensions: c.getClientExtensionResults?.() || {},
  response: { attestationObject: b64u.enc(c.response.attestationObject), clientDataJSON: b64u.enc(c.response.clientDataJSON), transports: c.response.getTransports?.() || null } });
const authJSON = (c) => ({ id: c.id, rawId: b64u.enc(c.rawId), type: c.type, extensions: c.getClientExtensionResults?.() || {},
  response: { authenticatorData: b64u.enc(c.response.authenticatorData), clientDataJSON: b64u.enc(c.response.clientDataJSON), signature: b64u.enc(c.response.signature), userHandle: c.response.userHandle ? b64u.enc(c.response.userHandle) : null } });

async function create(start) {
  if (!window.PublicKeyCredential) throw new Error('This browser does not support passkeys');
  const cred = await navigator.credentials.create(toCreate(start.options));
  return { id: start.id, credential: regJSON(cred) };
}
export async function registerPasskey(name, code) {
  const start = await post('/auth/register/start', { name, code });
  return post('/auth/register/finish', await create(start));
}
export async function addPasskey() {
  const start = await post('/me/passkeys/start');
  return post('/me/passkeys/finish', await create(start));
}
export async function loginPasskey() {
  if (!window.PublicKeyCredential) throw new Error('This browser does not support passkeys');
  const start = await post('/auth/login/start');
  const k = start.options.publicKey;
  k.challenge = b64u.dec(k.challenge);
  (k.allowCredentials || []).forEach((c) => (c.id = b64u.dec(c.id)));
  delete start.options.mediation; // the server marks it conditional-UI; we want the normal passkey sheet
  const cred = await navigator.credentials.get(start.options);
  return post('/auth/login/finish', { id: start.id, credential: authJSON(cred) });
}

// ---- live events
export function connect(onEvent, onState) {
  let ws, tries = 0, closed = false;
  const open = () => {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`);
    ws.onopen = () => { tries = 0; onState(true); };
    ws.onmessage = (e) => { try { onEvent(JSON.parse(e.data)); } catch { /* ignore */ } };
    ws.onclose = () => { onState(false); if (!closed) setTimeout(open, Math.min(15000, 500 * 2 ** tries++)); };
  };
  open();
  return () => { closed = true; ws?.close(); };
}
