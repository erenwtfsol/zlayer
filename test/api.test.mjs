// Runs the real Worker in workerd against local stand-ins for the external services.
// The Zcash notes are really encrypted, and the Worker really decrypts them. Needs cargo.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { bind } from '../public/zcore.js';

const root = new URL('..', import.meta.url).pathname, state = fs.mkdtempSync(path.join(os.tmpdir(), 'zlayer-'));
const f = JSON.parse(fs.readFileSync(root + 'test/fixtures.json'));
const z = bind(new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(root + 'public/zcore.wasm'))));
const uivk = z.narrowKey(f.ufvk, f.address).uivk;
const BASE = 'http://127.0.0.1:8799';
const chain = { tip: 1000, blocks: new Map() }, swaps = new Map();
let price2 = 500, seed = 10, worker, mock, quoteEdit = (q) => q, logs = '';

const raw = (ua) => { // recover the raw receiver through the key: scan needs it only for the note tool
  const dec = execFileSync('cargo', ['run', '-q', '--example', 'raw', '--', ua], { cwd: root + 'zcore', env: process.env });
  return dec.toString().trim();
};
const pay = (ua, zat, { pool = 2, time = Math.floor(Date.now() / 1000) } = {}) => {
  const rec = execFileSync('cargo', ['run', '-q', '--example', 'note', '--', raw(ua), String(zat), String(pool), String(seed++)], { cwd: root + 'zcore', env: process.env }).toString().trim();
  chain.tip++;
  chain.blocks.set(chain.tip, { time, vtx: [{ hash: seed.toString(16).padStart(64, '0'), records: Buffer.from(f.wrongWallet + rec, 'hex').toString('base64') }] });
};
const tick = async () => { const r = await fetch(BASE + '/cdn-cgi/handler/scheduled'); assert.equal(r.status, 200, await r.text()); };
const call = async (p, body, headers = {}) => {
  const r = await fetch(BASE + '/api/v1' + p, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const create = async (o = {}, h) => (await call('/payments', { amount: '25.00', currency: 'USD', address: f.address, ...o }, h)).body;
const SOL = 'So11111111111111111111111111111111111111112';

before(async () => {
  mock = http.createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c;
    const u = new URL(req.url, 'http://x'), send = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/v2/prices/ZEC-USD/spot') return send({ data: { amount: '500.00' } });
    if (u.pathname === '/v0/tokens') return send([{ assetId: 'nep141:zec.omft.near', price: price2 }]);
    if (u.pathname === '/v1/network/info') return send({ data: { height: chain.tip } });
    if (u.pathname === '/v1/scan/lightwalletd') {
      const { startHeight: s, endHeight: e } = JSON.parse(b), blocks = [];
      for (let h = s; h <= e; h++) blocks.push({ height: h, time: 1, vtx: [], ...chain.blocks.get(h) });
      return send({ data: { blocks } });
    }
    if (u.pathname === '/v0/quote') {
      const q = JSON.parse(b), depositAddress = 'dep' + (swaps.size + 1);
      swaps.set(depositAddress, { status: 'PENDING_DEPOSIT', swapDetails: {} });
      return send(quoteEdit({ quoteRequest: q, quote: { depositAddress, amountIn: '26000000', amountOut: q.amount, minAmountOut: q.amount, deadline: q.deadline } }));
    }
    if (u.pathname === '/v0/status') { const s = swaps.get(u.searchParams.get('depositAddress')); return s ? send(s) : send({}, 404); }
    send({}, 404);
  }).listen(8798);
  const M = 'http://127.0.0.1:8798', w = root + 'node_modules/.bin/wrangler', env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' };
  execFileSync(w, ['d1', 'migrations', 'apply', 'zlayer', '--local', '--persist-to', state], { cwd: root, env });
  const vars = { ONECLICK_URL: M, COINBASE_URL: M, CHAIN_MAIN_URL: M, CHAIN_TEST_URL: M, DATA_KEY: Buffer.alloc(32, 1).toString('base64') };
  // Raise the per-IP limits: every test request comes from one address.
  const cfg = fs.readFileSync(root + 'wrangler.jsonc', 'utf8').replace('"limit": 20', '"limit": 500').replace('"limit": 120', '"limit": 500').replace(/"(src|public|migrations)/g, `"${root}$1`).replace('"node_modules', `"${root}node_modules`);
  fs.writeFileSync(state + '/wrangler.jsonc', cfg);
  worker = spawn(w, ['dev', '-c', state + '/wrangler.jsonc', '--port', '8799', '--persist-to', state, ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])], { cwd: root, env, detached: true });
  worker.stdout.on('data', (d) => (logs += d)); worker.stderr.on('data', (d) => (logs += d));
  for (let i = 0; ; i++) { try { await fetch(BASE + '/robots.txt'); break; } catch { if (i > 120) throw new Error('worker did not start\n' + logs); await new Promise((r) => setTimeout(r, 250)); } }
});
after(() => { try { process.kill(-worker.pid); } catch {} mock.close(); if (process.env.SHOW_LOGS) console.log(logs); });

test('input validation', async () => {
  const bad = async (o, code) => { const r = await call('/payments', { amount: '1', currency: 'USD', address: f.address, ...o }); assert.equal(r.status, 400); assert.equal(r.body.error.code, code); };
  for (const a of ['0', '-1', '1.001', '1e3', '', '100000.01', 5, null]) await bad({ amount: a }, 'invalid_amount');
  await bad({ currency: 'EUR' }, 'invalid_currency');
  await bad({ address: 't1VTjv7XF3hYqxQkxKmHHErvus3bDrbbkGg' }, 'invalid_address');
  await bad({ viewing_key: f.ufvk }, 'full_viewing_key');
  await bad({ viewing_key: z.narrowKey(f.otherUfvk, z.derive(f.otherUfvk, '00'.repeat(11)).address).uivk }, 'invalid_viewing_key');
  await bad({ expires_in: 5 }, 'invalid_expires_in');
  assert.equal((await call('/payments', '{')).status, 400);
  assert.equal((await call('/payments', 'x'.repeat(9000))).status, 413);
  assert.equal((await call('/payments/' + 'a'.repeat(22))).status, 404);
});
test('idempotency: a retry returns the same payment, a changed body does not', async () => {
  const h = { 'idempotency-key': 'order-1042-3f9c1b7e' };
  const [a, b, c] = [await create({}, h), await create({}, h), await create({ amount: '26' }, h)];
  assert.equal(a.id, b.id); assert.equal(a.manage_token, b.manage_token); assert.notEqual(a.id, c.id);
});
test('ZEC with a viewing key: underpaid, topped up, confirmed, then key erased', async () => {
  const p = await create({ viewing_key: uivk });
  const q = (await call(`/payments/${p.id}/quotes`, { method: 'zec' })).body;
  assert.equal(q.quote.send_amount, '0.05'); assert.equal(q.verification, 'viewing_key');
  assert.notEqual(q.quote.pay_to, z.address(f.address).address, 'one-time address');
  assert.equal((await call(`/payments/${p.id}/quotes`, { method: 'zec' })).body.quote.id, q.quote.id, 'rate stays locked');
  pay(q.quote.pay_to, 2_000_000); await tick();
  let s = (await call(`/payments/${p.id}?quote=${q.quote.id}`)).body;
  assert.equal(s.status, 'underpaid'); assert.equal(s.remaining_zec, '0.03'); assert.equal(s.quote.send_amount, '0.03');
  pay(q.quote.pay_to, 3_000_000); await tick();
  s = (await call(`/payments/${p.id}`)).body;
  assert.equal(s.status, 'confirming'); assert.equal(s.pending_zec, '0.05');
  assert.equal((await call(`/payments/${p.id}/quotes`, { method: 'zec' })).status, 409, 'no second payment while confirming');
  chain.tip += 9; await tick(); await tick();
  s = (await call(`/payments/${p.id}`)).body;
  assert.equal(s.status, 'paid'); assert.equal(s.settled_by, 'viewing_key'); assert.equal(s.received_zec, '0.05'); assert.equal(s.overpaid, false);
  assert.equal(s.transactions.length, 2);
  const db = JSON.parse(execFileSync(root + 'node_modules/.bin/wrangler', ['d1', 'execute', 'zlayer', '--local', '--persist-to', state, '--json', '--command', `SELECT sealed, scan_until FROM payments WHERE id = '${p.id}'`], { cwd: root }));
  assert.deepEqual(db[0].results[0], { sealed: null, scan_until: null });
});
test('ZEC: overpayment, reorg and late payment', async () => {
  const mk = async () => { const p = await create({ viewing_key: uivk }); return [p.id, (await call(`/payments/${p.id}/quotes`, { method: 'zec' })).body.quote.pay_to]; };
  const [over, a1] = await mk(), [reorg, a2] = await mk(), [late, a3] = await mk();
  pay(a1, 6_000_000); pay(a2, 5_000_000);
  const orphan = chain.tip;
  pay(a3, 5_000_000, { time: Math.floor(Date.now() / 1000) + 3600 });
  await tick();
  const st = async (id) => (await call(`/payments/${id}`)).body;
  assert.equal((await st(reorg)).status, 'confirming');
  chain.blocks.delete(orphan); chain.tip += 9; await tick();
  assert.equal((await st(reorg)).status, 'open', 'orphaned payment is not credited');
  const o = await st(over); assert.equal(o.status, 'paid'); assert.equal(o.overpaid, true);
  assert.equal((await st(late)).status, 'review');
});
test('ZEC without a key: only the merchant can confirm', async () => {
  const p = await create({ currency: 'ZEC', amount: '1.5' });
  const q = (await call(`/payments/${p.id}/quotes`, { method: 'zec' })).body.quote;
  assert.equal(q.pay_to, z.address(f.address).address, 'transparent receiver removed'); assert.equal(q.send_amount, '1.5');
  await call(`/payments/${p.id}/sent`, {});
  assert.equal((await call(`/payments/${p.id}`)).body.status, 'awaiting_merchant');
  assert.equal((await call(`/payments/${p.id}/confirm`, {})).status, 401);
  assert.equal((await call(`/payments/${p.id}/confirm`, {}, { authorization: 'Bearer ' + 'A'.repeat(43) })).status, 401);
  const r = await call(`/payments/${p.id}/confirm`, {}, { authorization: 'Bearer ' + p.manage_token });
  assert.equal(r.body.status, 'paid'); assert.equal(r.body.settled_by, 'merchant');
  assert.equal((await call(`/payments/${p.id}/cancel`, {}, { authorization: 'Bearer ' + p.manage_token })).status, 409);
});
test('swaps: settle, refund, reuse and mismatch', async () => {
  const p = await create({ viewing_key: uivk });
  const Q = (o) => call(`/payments/${p.id}/quotes`, { method: 'usdc-sol', refund_address: SOL, ...o });
  assert.equal((await Q({ refund_address: '0xabc' })).body.error.code, 'invalid_refund_address');
  assert.equal((await Q({ method: 'usdc-base' })).body.error.code, 'invalid_refund_address');
  quoteEdit = (q) => ({ ...q, quoteRequest: { ...q.quoteRequest, recipient: 'attacker' } });
  assert.equal((await Q()).body.error.code, 'swap_mismatch');
  quoteEdit = (q) => q;
  const q = (await Q()).body.quote;
  assert.equal(q.send_amount, '26'); assert.equal(q.merchant_receives_zec, '0.05');
  assert.equal((await Q()).body.quote.id, q.id, 'same open quote is reused');
  swaps.get(q.pay_to).status = 'REFUNDED'; await tick();
  assert.equal((await call(`/payments/${p.id}`)).body.status, 'open');
  const q2 = (await Q()).body.quote;
  swaps.get(q2.pay_to).status = 'PROCESSING'; await call(`/payments/${p.id}`);
  assert.equal((await call(`/payments/${p.id}`)).body.status, 'processing');
  assert.equal((await Q()).status, 409, 'no second quote during a swap');
  swaps.set(q2.pay_to, { status: 'SUCCESS', swapDetails: { amountOut: '5000000', originChainTxHashes: [{ hash: 'o1' }], destinationChainTxHashes: [{ hash: 'd1' }] } });
  await new Promise((r) => setTimeout(r, 9000)); await tick();
  const s = (await call(`/payments/${p.id}`)).body;
  assert.equal(s.status, 'paid'); assert.equal(s.settled_by, 'near_intents'); assert.equal(s.received_zec, '0.05');
});
test('testnet: ZEC only, labelled', async () => {
  const p = await create({ address: f.addressTest });
  assert.equal(p.network, 'testnet'); assert.deepEqual(p.methods, ['zec']);
  assert.equal((await call(`/payments/${p.id}/quotes`, { method: 'sol', refund_address: SOL })).status, 400);
});
test('pages carry security headers', async () => {
  for (const u of ['/', '/create', '/docs', '/pay/' + 'a'.repeat(22), '/manage/' + 'a'.repeat(22)]) {
    const r = await fetch(BASE + u); assert.equal(r.status, 200, u);
    assert.match(r.headers.get('content-security-policy') ?? '', /default-src 'none'/, u);
  }
});
