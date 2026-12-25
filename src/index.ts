import { type Env, ApiError, fail, sameSecret } from './lib';
import { act, checkAddress, createPayment, createQuote, load, manageToken, tick, view, CONFIRMATIONS } from './core';
import { chainTip, zecUsd } from './providers';

const API_HEADERS = {
  'cache-control': 'no-store', 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, idempotency-key', 'access-control-max-age': '86400',
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'strict-transport-security': 'max-age=31536000; includeSubDomains',
};
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: API_HEADERS });

async function readBody(req: Request): Promise<any> {
  if (!req.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return fail(415, 'unsupported_media_type', 'Send application/json');
  if (Number(req.headers.get('content-length') ?? 0) > 8192) return fail(413, 'too_large', 'Request body is too large');
  const raw = await req.text();
  if (raw.length > 8192) return fail(413, 'too_large', 'Request body is too large');
  let body: unknown;
  try { body = JSON.parse(raw || '{}'); } catch { return fail(400, 'invalid_json', 'Request body is not valid JSON'); }
  return body && typeof body === 'object' && !Array.isArray(body) ? body : fail(400, 'invalid_json', 'Request body must be a JSON object');
}

async function api(req: Request, env: Env, url: URL): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: API_HEADERS });
  // The address is used as an in-memory rate limit key only. It is never stored or logged.
  const ip = req.headers.get('cf-connecting-ip') ?? 'local';
  const { success } = await (req.method === 'POST' ? env.RL_WRITE : env.RL_READ).limit({ key: ip });
  if (!success) return fail(429, 'rate_limited', 'Too many requests. Wait a minute and try again.');

  const path = url.pathname.replace(/^\/api\/v1/, '');
  const route = `${req.method} ${path}`;
  if (route === 'POST /payments') {
    const { id, created } = await createPayment(env, await readBody(req), req.headers.get('idempotency-key'));
    const token = await manageToken(env, id);
    return json({ ...(await view(env, id)), url: `${url.origin}/pay/${id}`, manage_url: `${url.origin}/manage/${id}#${token}`, manage_token: token }, created ? 201 : 200);
  }
  if (route === 'POST /addresses/validate') {
    const { address, ...rest } = checkAddress((await readBody(req)).address);
    return json({ valid: true, network: rest.network === 'main' ? 'mainnet' : 'testnet', kind: rest.kind, swaps: rest.orchard && rest.network === 'main', transparent_receiver_removed: rest.transparentRemoved, shielded_address: address });
  }
  if (route === 'GET /health') {
    const [rate, main, test] = await Promise.allSettled([zecUsd(env), chainTip(env, 'main'), chainTip(env, 'test')]);
    const ok = (r: PromiseSettledResult<number>) => (r.status === 'fulfilled' ? r.value : null);
    return json({ ok: ok(rate) !== null && ok(main) !== null, usd_per_zec: ok(rate), mainnet_height: ok(main), testnet_height: ok(test), confirmations: CONFIRMATIONS });
  }
  const m = /^\/payments\/([\w-]{22})(?:\/(quotes|sent|confirm|cancel))?$/.exec(path);
  if (!m) return fail(404, 'not_found', 'No such endpoint');
  const [, id, sub] = m;
  if (req.method === 'GET' && !sub) return json(await view(env, id, { refresh: true, quote: url.searchParams.get('quote') ?? undefined }));
  if (req.method !== 'POST' || !sub) return fail(405, 'method_not_allowed', 'Method not allowed');
  const p = await load(env, id);
  if (sub === 'quotes') return json(await view(env, id, { quote: await createQuote(env, p, await readBody(req)) }), 201);
  if (sub === 'confirm' || sub === 'cancel') {
    const given = /^Bearer ([\w-]{43})$/.exec(req.headers.get('authorization') ?? '')?.[1] ?? '';
    if (!(await sameSecret(given, await manageToken(env, id)))) return fail(401, 'unauthorized', 'A valid manage token is required');
  }
  await act(env, p, sub as 'sent' | 'confirm' | 'cancel');
  return json(await view(env, id));
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        if (!url.pathname.startsWith('/api/v1/')) fail(404, 'not_found', 'No such endpoint');
        return await api(req, env, url);
      } catch (e) {
        if (e instanceof ApiError) return json({ error: { code: e.code, message: e.message } }, e.status);
        console.error('unhandled', (e as Error).message);
        return json({ error: { code: 'internal', message: 'Something went wrong on our side' } }, 500);
      }
    }
    // /pay/:id and /manage/:id share one static page each.
    const page = /^\/(pay|manage)\/[\w-]{22}$/.exec(url.pathname)?.[1];
    if (page) {
      const r = await env.ASSETS.fetch(new Request(new URL('/' + page, url)));
      const h = new Headers(r.headers);
      h.set('x-robots-tag', 'noindex');
      return new Response(r.body, { status: r.status, headers: h });
    }
    return env.ASSETS.fetch(req);
  },
  async scheduled(_c, env) { await tick(env); },
} satisfies ExportedHandler<Env>;
