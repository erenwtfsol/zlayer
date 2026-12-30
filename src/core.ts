import { renderSVG } from 'uqr';
import { type Env, fail, now, parseUnits, formatUnits, centsToZat, random, hex, b64url, seal, unseal, mac, isSolanaAddress, isEvmAddress } from './lib';
import { zcore, zecUsd, swapQuote, swapStatus, chainTip, compactBlocks, SWAPS, type SwapMethod } from './providers';

export const CONFIRMATIONS = 10;     // about 4 minutes at 25-second blocks
const QUOTE_TTL = 15 * 60;        // seconds a converted rate is held
const GRACE = 15 * 60;            // block time allowed past a deadline
const SCAN_TAIL = 60 * 60;        // keep looking this long after expiry
const MAX_BLOCKS = 200;           // per scan
const MAX_ACTIONS = 8000;         // per scan, bounds CPU
const KEEP_CLOSED = 30 * 86400;
const KEEP_UNPAID = 7 * 86400;
const DEFAULT_EXPIRY = 86400;

interface Sealed { address: string; uivk?: string; oneTime?: { address: string; raw: string } }
export interface Payment {
  id: string; network: string; currency: 'USD' | 'ZEC'; amount: string; description: string | null; reference: string | null;
  mode: 'key' | 'merchant'; swaps: number; sealed: string | null; status: string; due_zat: string | null; received_zat: string;
  pending_zat: string; settled_by: string | null; scanned_to: number | null; scan_until: number | null;
  created_at: number; expires_at: number; closed_at: number | null;
}
interface Quote {
  id: string; payment_id: string; method: string; zat: string; amount_in: string; pay_to: string; rate: string | null; state: string;
  origin_tx: string | null; settle_tx: string | null; refund_tag: string | null; created_at: number; expires_at: number; deadline: number; checked_at: number;
}
const newId = () => b64url(random(16));
export const manageToken = (env: Env, id: string) => mac(env, 'manage:' + id);
const unitDecimals = (c: string) => (c === 'USD' ? 2 : 8);

export async function load(env: Env, id: string): Promise<Payment> {
  const p = /^[\w-]{22}$/.test(id) ? await env.DB.prepare('SELECT * FROM payments WHERE id = ?').bind(id).first<Payment>() : null;
  return p ?? fail(404, 'not_found', 'Payment not found. It may have been deleted after its retention period.');
}
const quotesOf = async (env: Env, id: string) =>
  (await env.DB.prepare('SELECT * FROM quotes WHERE payment_id = ? ORDER BY created_at DESC, rowid DESC').bind(id).all<Quote>()).results;

// ---- create ----
const text = (v: unknown, field: string, max: number): string | null => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > max) return fail(400, 'invalid_' + field, `${field} must be text of at most ${max} characters`);
  return v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim() || null;
};

export function checkAddress(input: unknown) {
  if (typeof input !== 'string' || input.length > 1000) return fail(400, 'invalid_address', 'Enter a shielded Zcash address');
  try { return zcore().address(input) as { network: string; kind: string; orchard: boolean; transparentRemoved: boolean; address: string }; }
  catch (e) { return fail(400, 'invalid_address', (e as Error).message); }
}

export async function createPayment(env: Env, body: any, idemKey: string | null) {
  const currency = body.currency;
  if (currency !== 'USD' && currency !== 'ZEC') return fail(400, 'invalid_currency', 'currency must be "USD" or "ZEC"');
  if (typeof body.amount !== 'string') return fail(400, 'invalid_amount', 'amount must be a decimal string, for example "25.00"');
  const units = parseUnits(body.amount, unitDecimals(currency));
  const [min, max] = currency === 'USD' ? [1n, 100_000_00n] : [1_000n, 1_000n * 10n ** 8n];
  if (units < min || units > max) return fail(400, 'invalid_amount', currency === 'USD' ? 'Amount must be between $0.01 and $100,000' : 'Amount must be between 0.00001 and 1,000 ZEC');

  const addr = checkAddress(body.address);
  const sealed: Sealed = { address: addr.address };
  if (body.viewing_key) {
    if (typeof body.viewing_key !== 'string' || body.viewing_key.length > 2000) return fail(400, 'invalid_viewing_key', 'viewing_key must be a unified incoming viewing key');
    if (/^uview/i.test(body.viewing_key.trim())) {
      return fail(400, 'full_viewing_key', 'Do not send a full viewing key. Convert it to an incoming key (uivk1…) first; the create page does this in your browser.');
    }
    try {
      const k = zcore().narrowKey(body.viewing_key, addr.address);
      const d = zcore().derive(k.uivk, hex(random(11)));
      sealed.uivk = k.uivk;
      sealed.oneTime = { address: d.address, raw: d.raw };
    } catch (e) { return fail(400, 'invalid_viewing_key', (e as Error).message); }
  }
  const ttl = body.expires_in ?? DEFAULT_EXPIRY;
  if (!Number.isInteger(ttl) || ttl < 900 || ttl > 7 * 86400) return fail(400, 'invalid_expires_in', 'expires_in must be 900 to 604800 seconds');
  const description = text(body.description, 'description', 140), reference = text(body.reference, 'reference', 64);

  let idem: string | null = null;
  if (idemKey !== null) {
    if (!/^[\x21-\x7e]{16,128}$/.test(idemKey)) return fail(400, 'invalid_idempotency_key', 'Idempotency-Key must be 16 to 128 printable characters');
    // Bound to the whole request: guessing a key alone never returns someone else's payment.
    idem = await mac(env, 'idem:' + JSON.stringify([idemKey, currency, body.amount, addr.address, sealed.uivk ?? '', description, reference, ttl]));
  }
  const id = newId(), t = now();
  const ins = await env.DB.prepare(
    `INSERT INTO payments (id, network, currency, amount, description, reference, mode, swaps, sealed, idem, created_at, expires_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (idem) DO NOTHING`,
  ).bind(id, addr.network, currency, formatUnits(units, unitDecimals(currency)), description, reference, sealed.uivk ? 'key' : 'merchant',
    addr.network === 'main' && addr.orchard ? 1 : 0, await seal(env, id, sealed), idem, t, t + ttl).run();
  if (ins.meta.changes === 1) return { id, created: true };
  const prior = await env.DB.prepare('SELECT id FROM payments WHERE idem = ?').bind(idem).first<{ id: string }>();
  return { id: prior!.id, created: false };
}

// ---- quotes ----
const LIVE = ['pending', 'processing', 'incomplete'];
const canPay = (p: Payment) => ['open', 'awaiting_merchant', 'underpaid'].includes(p.status);

export async function createQuote(env: Env, p: Payment, body: any): Promise<string> {
  const t = now(), method = body.method as string;
  if (!canPay(p)) return fail(409, 'not_payable', p.status === 'processing' || p.status === 'confirming' ? 'A payment is already in progress' : `This payment is ${p.status}`);
  if (t >= p.expires_at) return fail(410, 'expired', 'This payment request has expired');
  if (!p.sealed) return fail(409, 'not_payable', 'This payment is closed');
  if (method !== 'zec' && !(method in SWAPS)) return fail(400, 'invalid_method', 'Unknown payment method');
  const all = await quotesOf(env, p.id);
  if (all.length >= 20) return fail(429, 'too_many_quotes', 'Too many quotes for this payment. Ask the merchant for a new link.');
  const s = await unseal<Sealed>(env, p.id, p.sealed);

  if (method === 'zec') {
    // Once money has arrived the original terms stand: only the remainder is due.
    const last = all.find((q) => q.method === 'zec' && (q.expires_at > t || p.due_zat));
    if (last) return last.id;
    const units = parseUnits(p.amount, unitDecimals(p.currency));
    const usd = p.currency === 'USD' ? await zecUsd(env) : null;
    const zat = usd ? centsToZat(units, usd) : units;
    if (p.mode === 'key' && p.scanned_to === null) {
      const tip = await chainTip(env, p.network).catch(() => fail(503, 'chain_unavailable', 'Zcash network data is not available right now. Try again shortly.'));
      await env.DB.prepare('UPDATE payments SET scanned_to = ?, scan_until = ? WHERE id = ? AND scanned_to IS NULL').bind(tip - 1, p.expires_at + SCAN_TAIL, p.id).run();
    }
    const exp = usd ? Math.min(t + QUOTE_TTL, p.expires_at) : p.expires_at;
    return insertQuote(env, p, { method, zat, amount_in: formatUnits(zat, 8), pay_to: s.oneTime?.address ?? s.address, rate: usd ? String(usd) : null, refund_tag: null, expires_at: exp, deadline: exp });
  }

  if (!p.swaps) return fail(400, 'invalid_method', 'This payment only accepts ZEC');
  if (BigInt(p.received_zat) + BigInt(p.pending_zat) > 0n) return fail(409, 'not_payable', 'Part of this payment has arrived in ZEC. Send the remainder in ZEC.');
  const m = method as SwapMethod, refund = typeof body.refund_address === 'string' ? body.refund_address.trim() : '';
  if (SWAPS[m].chain === 'Solana' ? !isSolanaAddress(refund) : !isEvmAddress(refund)) {
    return fail(400, 'invalid_refund_address', `Enter your own ${SWAPS[m].chain} address. It is used only if the payment has to be refunded.`);
  }
  const tag = await mac(env, `refund:${p.id}:${refund}`);
  const reuse = all.find((q) => q.method === method && q.state === 'pending' && q.expires_at > t + 60 && q.refund_tag === tag);
  if (reuse) return reuse.id;
  const units = parseUnits(p.amount, unitDecimals(p.currency));
  const usd = p.currency === 'USD' ? await zecUsd(env) : null;
  const zat = usd ? centsToZat(units, usd) : units;
  // With a viewing key every swap settles to its own fresh address, because the recipient is public on NEAR.
  const to = s.uivk ? (zcore().derive(s.uivk, hex(random(11))).address as string) : s.address;
  const q = await swapQuote(env, m, zat, to, refund);
  return insertQuote(env, p, { method, zat, amount_in: formatUnits(q.amountIn, SWAPS[m].decimals), pay_to: q.payTo, rate: usd ? String(usd) : null, refund_tag: tag, expires_at: Math.min(t + QUOTE_TTL, q.deadline - 300), deadline: q.deadline });
}
async function insertQuote(env: Env, p: Payment, q: Pick<Quote, 'method' | 'amount_in' | 'pay_to' | 'rate' | 'refund_tag' | 'expires_at' | 'deadline'> & { zat: bigint }) {
  const id = newId();
  await env.DB.prepare('INSERT INTO quotes (id, payment_id, method, zat, amount_in, pay_to, rate, state, refund_tag, created_at, expires_at, deadline) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, p.id, q.method, q.zat.toString(), q.amount_in, q.pay_to, q.rate, 'pending', q.refund_tag, now(), q.expires_at, q.deadline).run();
  return id;
}

// ---- NEAR Intents settlement ----
const SWAP_STATE: Record<string, string> = {
  PENDING_DEPOSIT: 'pending', KNOWN_DEPOSIT_TX: 'processing', PROCESSING: 'processing', INCOMPLETE_DEPOSIT: 'incomplete',
  SUCCESS: 'success', REFUNDED: 'refunded', FAILED: 'failed',
};
async function refreshSwap(env: Env, q: Quote): Promise<void> {
  const t = now();
  // Claim the check, so parallel requests do not all call the provider.
  const claim = await env.DB.prepare('UPDATE quotes SET checked_at = ? WHERE id = ? AND checked_at < ?').bind(t, q.id, t - 8).run();
  if (claim.meta.changes !== 1) return;
  const s = await swapStatus(env, q.pay_to);
  let state = s ? SWAP_STATE[s.state] : 'pending';
  if (!state) { console.warn('unknown swap state', s?.state); return; }
  if (state === 'pending' && t > q.deadline + 2 * 3600) state = 'expired';
  if (state === 'incomplete' && t > q.deadline + 7 * 86400) state = 'expired';
  const moved = await env.DB.prepare('UPDATE quotes SET state = ?, origin_tx = COALESCE(?, origin_tx), settle_tx = COALESCE(?, settle_tx) WHERE id = ? AND state IN (\'pending\',\'processing\',\'incomplete\')')
    .bind(state, s?.origin ?? null, s?.settle ?? null, q.id).run();
  if (moved.meta.changes !== 1) return;
  if (state === 'processing') {
    await env.DB.prepare("UPDATE payments SET status = 'processing' WHERE id = ? AND status IN ('open','awaiting_merchant','expired')").bind(q.payment_id).run();
  } else if (state === 'success') {
    const p = await load(env, q.payment_id);
    const received = (BigInt(p.received_zat) + s!.out).toString();
    if (s!.out >= BigInt(q.zat)) await close(env, p.id, 'near_intents', q.zat, received);
    else await env.DB.prepare("UPDATE payments SET status = 'review', due_zat = ?, received_zat = ?, sealed = NULL, scan_until = NULL, closed_at = ? WHERE id = ? AND status != 'paid'").bind(q.zat, received, t, p.id).run();
  } else if (state === 'refunded' || state === 'failed') {
    await env.DB.prepare("UPDATE payments SET status = 'open' WHERE id = ? AND status = 'processing'").bind(q.payment_id).run();
  }
}
/** Marks paid and erases the address and viewing key. */
async function close(env: Env, id: string, by: string, due: string | null, received: string) {
  const t = now();
  await env.DB.prepare("UPDATE payments SET status = 'paid', settled_by = COALESCE(settled_by, ?), due_zat = COALESCE(?, due_zat), received_zat = ?, pending_zat = '0', sealed = NULL, scan_until = NULL, closed_at = COALESCE(closed_at, ?) WHERE id = ?")
    .bind(by, due, received, t, id).run();
}

// ---- native ZEC detection ----
async function scanNetwork(env: Env, network: string): Promise<void> {
  const rows = (await env.DB.prepare('SELECT * FROM payments WHERE network = ? AND scan_until IS NOT NULL AND sealed IS NOT NULL ORDER BY scanned_to LIMIT 200').bind(network).all<Payment>()).results;
  if (!rows.length) return;
  const tip = await chainTip(env, network);
  const from = Math.min(...rows.map((r) => r.scanned_to!)) + 1;
  if (from > tip) return;
  let blocks = await compactBlocks(env, network, from, Math.min(tip, from + MAX_BLOCKS - 1));
  let count = 0;
  const cut = blocks.findIndex((b) => (count += b.txs.reduce((n, x) => n + x.records.length / 149, 0)) > MAX_ACTIONS);
  if (cut > 0) blocks = blocks.slice(0, cut);
  const to = blocks[blocks.length - 1].height;
  const final = Math.min(to, tip - CONFIRMATIONS + 1);

  const keys: string[] = [];
  const wanted = new Map<string, { p: Payment; pending: bigint }>();
  for (const p of rows) {
    const s = await unseal<Sealed>(env, p.id, p.sealed!);
    if (!s.uivk || !s.oneTime || p.scanned_to! >= to) continue;
    if (!keys.includes(s.uivk)) keys.push(s.uivk);
    wanted.set(s.oneTime.raw, { p, pending: 0n });
  }
  const index: { txid: string; action: number; height: number; time: number }[] = [];
  const parts: Uint8Array[] = [];
  for (const b of blocks) for (const x of b.txs) {
    parts.push(x.records);
    for (let i = 0; i < x.records.length / 149; i++) index.push({ txid: x.txid, action: i, height: b.height, time: b.time });
  }
  const buf = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  parts.reduce((o, x) => (buf.set(x, o), o + x.length), 0);
  const hits: { action: number; zat: string; to: string }[] = buf.length ? zcore().scan(keys, buf) : [];

  const writes: D1PreparedStatement[] = [];
  for (const h of hits) {
    const w = wanted.get(h.to), at = index[h.action];
    if (!w || at.height <= w.p.scanned_to!) continue;
    if (at.height <= final) {
      writes.push(env.DB.prepare('INSERT INTO deposits (payment_id, txid, action, zat, height, time) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING').bind(w.p.id, at.txid, at.action, h.zat, at.height, at.time));
    } else w.pending += BigInt(h.zat);
  }
  for (const { p, pending } of wanted.values()) {
    // Unfinalised blocks are scanned again next time, which also makes this safe across reorgs.
    writes.push(env.DB.prepare('UPDATE payments SET scanned_to = MAX(scanned_to, ?), pending_zat = ? WHERE id = ? AND scan_until IS NOT NULL').bind(final, pending.toString(), p.id));
  }
  if (writes.length) await env.DB.batch(writes);
  for (const { p } of wanted.values()) await settleZec(env, p.id, tip - final < CONFIRMATIONS);
}

export async function settleZec(env: Env, id: string, atTip: boolean) {
  const p = await load(env, id), t = now();
  if (p.status === 'paid' || p.status === 'cancelled') return;
  const dep = (await env.DB.prepare('SELECT zat, time FROM deposits WHERE payment_id = ? ORDER BY height').bind(id).all<{ zat: string; time: number }>()).results;
  const received = dep.reduce((n, d) => n + BigInt(d.zat), 0n), pending = BigInt(p.pending_zat);
  if (received + pending === 0n) {
    // A pending note that vanished in a reorg must not leave the payment stuck.
    if (['confirming', 'underpaid', 'review'].includes(p.status)) await env.DB.prepare("UPDATE payments SET status = 'open', due_zat = NULL WHERE id = ?").bind(id).run();
    if (atTip && t > p.scan_until!) await env.DB.prepare("UPDATE payments SET status = 'expired', sealed = NULL, scan_until = NULL, closed_at = ? WHERE id = ? AND status IN ('open','expired','awaiting_merchant')").bind(t, id).run();
    return;
  }
  // The payer owes the lowest amount they were quoted that was still valid when the money arrived.
  const first = dep[0]?.time ?? t;
  const quotes = (await quotesOf(env, id)).filter((q) => q.method === 'zec');
  const valid = quotes.filter((q) => q.created_at - 300 <= first && first <= q.expires_at + GRACE).map((q) => BigInt(q.zat));
  const due = valid.length ? valid.reduce((a, b) => (a < b ? a : b)) : BigInt(quotes[0].zat);
  const status = !valid.length ? 'review' : received >= due ? 'paid' : received + pending >= due ? 'confirming' : 'underpaid';
  if (status === 'paid') return close(env, id, 'viewing_key', due.toString(), received.toString());
  const stop = atTip && t > p.scan_until!;
  await env.DB.prepare(`UPDATE payments SET status = ?, due_zat = ?, received_zat = ?${stop ? ', sealed = NULL, scan_until = NULL, closed_at = ?' : ''} WHERE id = ? AND status NOT IN ('paid','cancelled','processing')`)
    .bind(...[status, due.toString(), received.toString(), ...(stop ? [t] : []), id]).run();
}

// ---- merchant and payer actions ----
export async function act(env: Env, p: Payment, action: 'sent' | 'confirm' | 'cancel') {
  const t = now();
  let r: D1Result;
  if (action === 'sent') {
    if (p.mode !== 'merchant') return;
    r = await env.DB.prepare("UPDATE payments SET status = 'awaiting_merchant' WHERE id = ? AND status IN ('open','awaiting_merchant') AND EXISTS (SELECT 1 FROM quotes WHERE payment_id = ? AND method = 'zec')").bind(p.id, p.id).run();
  } else if (action === 'confirm') {
    r = await env.DB.prepare("UPDATE payments SET status = 'paid', settled_by = 'merchant', sealed = NULL, scan_until = NULL, closed_at = ? WHERE id = ? AND status IN ('open','awaiting_merchant','underpaid','review','expired')").bind(t, p.id).run();
  } else {
    const live = (await quotesOf(env, p.id)).some((q) => q.method !== 'zec' && (q.state === 'processing' || (LIVE.includes(q.state) && q.expires_at + 30 * 60 > t)));
    if (live) return fail(409, 'quote_live', 'A cross-chain quote is still open for this payment. Cancel 30 minutes after it expires.');
    r = await env.DB.prepare("UPDATE payments SET status = 'cancelled', sealed = NULL, scan_until = NULL, closed_at = ? WHERE id = ? AND status IN ('open','awaiting_merchant','expired')").bind(t, p.id).run();
  }
  if (r.meta.changes !== 1) return fail(409, 'invalid_state', `This is not possible while the payment is ${p.status}`);
}

// ---- views ----
const qrText = (p: Payment, q: Quote, amount: string): string => {
  if (q.method === 'zec') return `zcash:${q.pay_to}?amount=${amount}&memo=${b64url(new TextEncoder().encode('mailslot ' + p.id))}`;
  if (q.method === 'sol') return `solana:${q.pay_to}?amount=${amount}`;
  if (q.method === 'usdc-sol') return `solana:${q.pay_to}?amount=${amount}&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`;
  return `ethereum:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913@8453/transfer?address=${q.pay_to}&uint256=${parseUnits(amount, 6)}`;
};
export async function view(env: Env, id: string, opts: { refresh?: boolean; quote?: string } = {}) {
  const t = now();
  if (opts.refresh) {
    const live = (await quotesOf(env, id)).filter((q) => q.method !== 'zec' && LIVE.includes(q.state)).slice(0, 5);
    await Promise.all(live.map((q) => refreshSwap(env, q).catch((e) => console.warn('swap status failed:', e.message))));
  }
  const p = await load(env, id), quotes = await quotesOf(env, id);
  const deposits = (await env.DB.prepare('SELECT txid, zat, height, time FROM deposits WHERE payment_id = ? ORDER BY height').bind(id).all<{ txid: string; zat: string; height: number; time: number }>()).results;
  const status = ['open', 'awaiting_merchant'].includes(p.status) && t >= p.expires_at ? (p.status === 'open' ? 'expired' : p.status) : p.status;
  const received = BigInt(p.received_zat), due = p.due_zat ? BigInt(p.due_zat) : null;
  const current = opts.quote ? quotes.find((q) => q.id === opts.quote) : undefined;
  const remaining = due !== null && received + BigInt(p.pending_zat) > 0n && due > received + BigInt(p.pending_zat) ? due - received - BigInt(p.pending_zat) : null;
  const sym = (m: string) => (m === 'zec' ? { symbol: 'ZEC', chain: 'Zcash' } : { symbol: SWAPS[m as SwapMethod].symbol, chain: SWAPS[m as SwapMethod].chain });
  const showQuote = (q: Quote) => {
    const amount = q.method === 'zec' && remaining !== null ? formatUnits(remaining, 8) : q.amount_in;
    const uri = qrText(p, q, amount);
    return {
      id: q.id, method: q.method, ...sym(q.method), send_amount: amount, pay_to: q.pay_to, payment_uri: uri,
      merchant_receives_zec: formatUnits(q.zat, 8), usd_per_zec: q.rate, state: q.state,
      expires_at: q.method === 'zec' && p.due_zat ? p.expires_at : q.expires_at, qr_svg: renderSVG(uri, { border: 2, ecc: 'M' }),
    };
  };
  return {
    id: p.id, object: 'payment', network: p.network === 'main' ? 'mainnet' : 'testnet', status,
    amount: p.amount, currency: p.currency, description: p.description, reference: p.reference,
    verification: p.mode === 'key' ? 'viewing_key' : 'merchant',
    methods: ['zec', ...(p.swaps ? Object.keys(SWAPS) : [])],
    due_zec: due === null ? null : formatUnits(due, 8),
    received_zec: formatUnits(received, 8), pending_zec: formatUnits(p.pending_zat, 8),
    remaining_zec: remaining === null ? null : formatUnits(remaining, 8),
    overpaid: status === 'paid' && due !== null && received > due && p.settled_by === 'viewing_key',
    settled_by: p.settled_by,
    transactions: [
      ...deposits.map((d) => ({ chain: 'Zcash', kind: 'payment', hash: d.txid, amount: formatUnits(d.zat, 8), height: d.height })),
      ...quotes.flatMap((q) => [
        ...(q.origin_tx ? [{ chain: sym(q.method).chain, kind: 'payment', hash: q.origin_tx, state: q.state }] : []),
        ...(q.settle_tx ? [{ chain: 'Zcash', kind: 'settlement', hash: q.settle_tx, state: q.state }] : []),
      ]),
    ],
    attempts: quotes.filter((q) => q.method !== 'zec' && q.state !== 'pending').map((q) => ({ method: q.method, state: q.state })),
    quote: current ? showQuote(current) : null,
    created_at: p.created_at, expires_at: p.expires_at, paid_at: status === 'paid' ? p.closed_at : null,
  };
}

// ---- every minute ----
export async function tick(env: Env) {
  const t = now();
  const run = async (name: string, f: () => Promise<unknown>) => { try { await f(); } catch (e) { console.error(name, (e as Error).message); } };
  await run('scan main', () => scanNetwork(env, 'main'));
  await run('scan test', () => scanNetwork(env, 'test'));
  // 1Click keeps deposit addresses open for days, so old unused quotes are checked every 10 minutes.
  await run('swaps', async () => {
    const live = (await env.DB.prepare("SELECT * FROM quotes WHERE method != 'zec' AND state IN ('pending','processing','incomplete') AND (expires_at > ? OR state = 'processing' OR checked_at < ?) ORDER BY checked_at LIMIT 40").bind(t - 3600, t - 600).all<Quote>()).results;
    for (let i = 0; i < live.length; i += 5) await Promise.all(live.slice(i, i + 5).map((q) => refreshSwap(env, q).catch((e) => console.warn('swap status failed:', e.message))));
  });
  await run('retention', () => env.DB.batch([
    // Unpaid requests: erase the address and key. Swaps settle without them, and are still tracked if money arrives late.
    env.DB.prepare("UPDATE payments SET status = 'expired', sealed = NULL, closed_at = ? WHERE status = 'open' AND expires_at < ? AND scan_until IS NULL").bind(t, t),
    env.DB.prepare("DELETE FROM payments WHERE (closed_at < ? AND status IN ('paid','review','underpaid')) OR (closed_at < ? AND status IN ('expired','cancelled')) OR (status = 'awaiting_merchant' AND expires_at < ?)").bind(t - KEEP_CLOSED, t - KEEP_UNPAID, t - KEEP_CLOSED),
    env.DB.prepare('DELETE FROM quotes WHERE payment_id NOT IN (SELECT id FROM payments)'),
    env.DB.prepare('DELETE FROM deposits WHERE payment_id NOT IN (SELECT id FROM payments)'),
  ]));
}
