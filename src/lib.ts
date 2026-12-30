export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  RL_WRITE: RateLimit;
  RL_READ: RateLimit;
  DATA_KEY: string;            // secret: 32 random bytes, base64
  ONECLICK_API_KEY?: string;   // optional secret: lowers the NEAR Intents fee
  ONECLICK_URL: string;
  COINBASE_URL: string;
  CHAIN_MAIN_URL: string;
  CHAIN_TEST_URL: string;
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export const fail = (status: number, code: string, message: string): never => { throw new ApiError(status, code, message); };
export const now = () => Math.floor(Date.now() / 1000);

// ---- money: integers only ----
export function parseUnits(v: string, decimals: number): bigint {
  const m = /^(\d{1,12})(?:\.(\d+))?$/.exec(v);
  if (!m || (m[2]?.length ?? 0) > decimals) return fail(400, 'invalid_amount', `Amount must be a positive number with at most ${decimals} decimals`);
  return BigInt(m[1] + (m[2] ?? '').padEnd(decimals, '0'));
}
export function formatUnits(v: bigint | string, decimals: number): string {
  const s = BigInt(v).toString().padStart(decimals + 1, '0');
  return (s.slice(0, -decimals) + '.' + s.slice(-decimals)).replace(/\.?0+$/, '');
}
/** Rounds up, so the merchant never receives less than the price. */
export function centsToZat(cents: bigint, usdPerZec: number): bigint {
  const micro = BigInt(Math.round(usdPerZec * 1e6));
  return (cents * 10n ** 12n + micro - 1n) / micro;
}

// ---- encoding and crypto ----
export const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
export const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const b64url = (b: Uint8Array) => b64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
export const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const utf8 = (s: string) => new TextEncoder().encode(s);

/** Separate subkeys for encryption and authentication, derived from DATA_KEY. */
async function subkey(env: Env, use: 'seal' | 'mac'): Promise<CryptoKey> {
  const raw = env.DATA_KEY ? unb64(env.DATA_KEY) : new Uint8Array();
  if (raw.length !== 32) throw new Error('DATA_KEY must be 32 bytes, base64 encoded');
  const base = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
  const kdf = { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: utf8('mailslot/' + use) };
  return use === 'seal'
    ? crypto.subtle.deriveKey(kdf, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    : crypto.subtle.deriveKey(kdf, base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign', 'verify']);
}
export async function seal(env: Env, id: string, value: unknown): Promise<string> {
  const iv = random(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(id) }, await subkey(env, 'seal'), utf8(JSON.stringify(value)));
  return b64(iv) + '.' + b64(new Uint8Array(ct));
}
export async function unseal<T>(env: Env, id: string, sealed: string): Promise<T> {
  const [iv, ct] = sealed.split('.').map(unb64);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: utf8(id) }, await subkey(env, 'seal'), ct);
  return JSON.parse(new TextDecoder().decode(pt));
}
export async function mac(env: Env, text: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', await subkey(env, 'mac'), utf8(text))));
}
export async function sameSecret(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest('SHA-256', utf8(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function isSolanaAddress(s: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return false;
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(B58.indexOf(c));
  const zeros = /^1*/.exec(s)![0].length;
  return zeros + (n === 0n ? 0 : Math.ceil(n.toString(16).length / 2)) === 32;
}
export const isEvmAddress = (s: string) => /^0x[0-9a-fA-F]{40}$/.test(s) && !/^0x0{40}$/.test(s);
