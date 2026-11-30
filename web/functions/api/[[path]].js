// Cloudflare Pages Function: forwards /api/* (including WebSocket upgrades) to the tunnel hostname,
// adding the secret the server requires. Set ORIGIN_URL and ORIGIN_SECRET in the Pages project.
export async function onRequest({ request, env }) {
  if (!env.ORIGIN_URL || !env.ORIGIN_SECRET) return new Response('not configured', { status: 500 });
  const url = new URL(request.url);
  const target = new URL(url.pathname + url.search, env.ORIGIN_URL);
  const headers = new Headers(request.headers);
  headers.set('x-turbochat-origin', env.ORIGIN_SECRET); // overrides anything the client sent
  return fetch(new Request(target, new Request(request, { headers })));
}
