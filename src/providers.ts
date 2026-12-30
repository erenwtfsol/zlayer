// External services: exchange rate, NEAR Intents 1Click, Zcash compact blocks.
import wasm from '../public/zcore.wasm';
import { bind } from '../public/zcore.js';
import { type Env, fail, unb64, hex } from './lib';

let core: ReturnType<typeof bind> | undefined;
export const zcore = () => (core ??= bind(new WebAssembly.Instance(wasm as WebAssembly.Module)));

async function getJson(url: string, init: RequestInit = {}): Promise<any> {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) {
    const body = await r.text();
    throw Object.assign(new Error(`${new URL(url).host} returned ${r.status}`), { status: r.status, body: body.slice(0, 500) });
  }
  return r.json();
}

// ---- exchange rate ----
let rate: { usd: number; at: number } | undefined;
/** Two independent sources must agree within 3%, or no USD quote is issued. */
export async function zecUsd(env: Env): Promise<number> {
  if (rate && Date.now() - rate.at < 30_000) return rate.usd;
  const [a, b] = await Promise.allSettled([
    getJson(`${env.COINBASE_URL}/v2/prices/ZEC-USD/spot`).then((j) => Number(j.data.amount)),
    getJson(`${env.ONECLICK_URL}/v0/tokens`).then((j) => Number(j.find((t: any) => t.assetId === ZEC_ASSET).price)),
  ]);
  const ok = [a, b].flatMap((r) => (r.status === 'fulfilled' && r.value > 0 && Number.isFinite(r.value) ? [r.value] : []));
  if (ok.length < 2 || Math.abs(ok[0] - ok[1]) / ok[0] > 0.03) {
    return fail(503, 'rate_unavailable', 'A reliable ZEC/USD rate is not available right now. Try again in a minute.');
  }
  rate = { usd: ok[0], at: Date.now() };
  return rate.usd;
}

// ---- NEAR Intents 1Click ----
const ZEC_ASSET = 'nep141:zec.omft.near';
export const SWAPS = {
  sol: { asset: 'nep141:sol.omft.near', symbol: 'SOL', chain: 'Solana', decimals: 9 },
  'usdc-sol': { asset: 'nep141:sol-5ce3bf3a31af18be40ba30f721101b4341690186.omft.near', symbol: 'USDC', chain: 'Solana', decimals: 6 },
  'usdc-base': { asset: 'nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near', symbol: 'USDC', chain: 'Base', decimals: 6 },
} as const;
export type SwapMethod = keyof typeof SWAPS;

const oneClick = (env: Env, path: string, init: RequestInit = {}) =>
  getJson(env.ONECLICK_URL + path, {
    ...init,
    headers: { 'content-type': 'application/json', ...(env.ONECLICK_API_KEY ? { 'x-api-key': env.ONECLICK_API_KEY } : {}) },
  });

export async function swapQuote(env: Env, method: SwapMethod, zat: bigint, recipient: string, refundTo: string) {
  const s = SWAPS[method];
  let j: any;
  try {
    j = await oneClick(env, '/v0/quote', {
      method: 'POST',
      body: JSON.stringify({
        dry: false, swapType: 'EXACT_OUTPUT', depositMode: 'SIMPLE', slippageTolerance: 100,
        originAsset: s.asset, depositType: 'ORIGIN_CHAIN', destinationAsset: ZEC_ASSET, amount: zat.toString(),
        refundTo, refundType: 'ORIGIN_CHAIN', recipient, recipientType: 'DESTINATION_CHAIN',
        deadline: new Date(Date.now() + 30 * 60_000).toISOString(), referral: 'mailslot',
      }),
    });
  } catch (e: any) {
    if (e.status === 400) {
      let m = ''; try { m = String(JSON.parse(e.body).message ?? ''); } catch {}
      console.warn('1click rejected a quote:', m.slice(0, 200));
      if (/refundTo/.test(m)) return fail(400, 'invalid_refund_address', `NEAR Intents does not accept that refund address. Enter your own ${s.chain} address.`);
      return fail(422, 'swap_unavailable', /low|small|minimum/i.test(m)
        ? 'This amount is too small for a cross-chain payment. Pay in ZEC instead.'
        : 'No cross-chain quote is available for this payment right now. Try another method or pay in ZEC.');
    }
    return fail(503, 'swap_unavailable', 'The cross-chain settlement service is not responding. Try again shortly.');
  }
  const q = j.quote, r = j.quoteRequest;
  // Never show a deposit address for terms we did not ask for.
  if (!q?.depositAddress || q.depositMemo || r?.recipient !== recipient || r?.refundTo !== refundTo ||
      r?.destinationAsset !== ZEC_ASSET || BigInt(q.minAmountOut ?? q.amountOut) < zat) {
    console.error('1click returned unexpected terms');
    return fail(502, 'swap_mismatch', 'The settlement service returned unexpected terms, so the quote was discarded.');
  }
  const deadline = Math.floor(Date.parse(q.deadline ?? r.deadline) / 1000);
  return { payTo: q.depositAddress as string, amountIn: BigInt(q.amountIn), deadline };
}

export interface SwapStatus { state: string; out: bigint; origin?: string; settle?: string }
export async function swapStatus(env: Env, depositAddress: string): Promise<SwapStatus | null> {
  try {
    const j = await oneClick(env, `/v0/status?depositAddress=${encodeURIComponent(depositAddress)}`);
    const d = j.swapDetails ?? {};
    return { state: j.status, out: BigInt(d.amountOut ?? 0), origin: d.originChainTxHashes?.[0]?.hash, settle: d.destinationChainTxHashes?.[0]?.hash };
  } catch (e: any) {
    if (e.status === 404) return null;
    throw e;
  }
}

// ---- Zcash compact blocks ----
export interface Block { height: number; time: number; txs: { txid: string; records: Uint8Array }[] }
const chainUrl = (env: Env, network: string) => (network === 'test' ? env.CHAIN_TEST_URL : env.CHAIN_MAIN_URL);

export async function chainTip(env: Env, network: string): Promise<number> {
  const j = await getJson(`${chainUrl(env, network)}/v1/network/info`);
  const h = Number(j.data?.height);
  if (!Number.isSafeInteger(h) || h < 1) throw new Error('Bad chain tip');
  return h;
}
export async function compactBlocks(env: Env, network: string, from: number, to: number): Promise<Block[]> {
  const j = await getJson(`${chainUrl(env, network)}/v1/scan/lightwalletd`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ startHeight: from, endHeight: to, format: 'inbox-v1' }),
  });
  const blocks: any[] = j.data?.blocks;
  // A gap would silently skip a payment, so anything but the exact range is an error.
  if (!Array.isArray(blocks) || blocks.length !== to - from + 1 || blocks.some((b, i) => Number(b.height) !== from + i)) {
    throw new Error('Incomplete block range');
  }
  return blocks.map((b) => ({
    height: Number(b.height), time: Number(b.time),
    // Compact blocks carry txids in internal byte order. Explorers show them reversed.
    txs: b.vtx.map((t: any) => ({ txid: hex(Uint8Array.from((t.hash as string).match(/../g)!, (x) => parseInt(x, 16)).reverse()), records: unb64(t.records) })),
  }));
}
