// Cloudflare Pages Function: forwards /api/* (including WebSocket upgrades) to the tunnel hostname.
// Adds the secret the server requires, and the Cloudflare Access service token when the origin is behind Access.
// Variables on the Pages project: ORIGIN_URL, ORIGIN_SECRET, and optionally ORIGIN_ACCESS_ID / ORIGIN_ACCESS_SECRET.
export async function onRequest({ request, env }) {
  if (!env.ORIGIN_URL || !env.ORIGIN_SECRET) return new Response('not configured', { status: 500 });
  const url = new URL(request.url);
  const target = new URL(url.pathname + url.search, env.ORIGIN_URL);
  const headers = new Headers(request.headers);
  headers.set('x-turbochat-origin', env.ORIGIN_SECRET); // overrides anything the client sent
  if (env.ORIGIN_ACCESS_ID && env.ORIGIN_ACCESS_SECRET) {
    headers.set('CF-Access-Client-Id', env.ORIGIN_ACCESS_ID);
    headers.set('CF-Access-Client-Secret', env.ORIGIN_ACCESS_SECRET);
  }
  return fetch(new Request(target, new Request(request, { headers })));
}
