import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bind } from '../public/zcore.js';

const f = JSON.parse(fs.readFileSync(new URL('./fixtures.json', import.meta.url)));
const z = bind(new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(new URL('../public/zcore.wasm', import.meta.url)))));
const rec = (...k) => Buffer.from(k.map((x) => f[x]).join(''), 'hex');

test('addresses: strips transparent receivers, rejects transparent and damaged ones', () => {
  const a = z.address(f.address);
  assert.equal(a.transparentRemoved, true);
  assert.equal(z.address(a.address).transparentRemoved, false);
  assert.equal(z.address(f.addressTest).network, 'test');
  assert.throws(() => z.address('t1VTjv7XF3hYqxQkxKmHHErvus3bDrbbkGg'), /transparent/);
  assert.throws(() => z.address(f.address.slice(0, -1) + (f.address.endsWith('q') ? 'p' : 'q')), /Not a valid/);
  // Published ZIP 173/321 Sapling testnet vector
  assert.equal(z.address('ztestsapling10yy2ex5dcqkclhc7z7yrnjq2z6feyjad56ptwlfgmy77dmaqqrl9gyhprdx59qgmsnyfska2kez').kind, 'sapling');
});
test('keys: reduces a full key to incoming-only and checks ownership', () => {
  const k = z.narrowKey(f.ufvk, f.address);
  assert.match(k.uivk, /^uivk1/);
  assert.equal(z.narrowKey(k.uivk, f.address).uivk, k.uivk);
  assert.throws(() => z.narrowKey(f.otherUfvk, f.address), /does not belong/);
  assert.throws(() => z.narrowKey(f.ufvkTest, f.address), /does not belong/);
  assert.equal(z.derive(k.uivk, f.index42).raw, f.raw42);
});
test('scan: finds only notes for the key, in both pools, with exact value and recipient', () => {
  const { uivk } = z.narrowKey(f.ufvk, f.address);
  const hits = z.scan([uivk], rec('wrongWallet', 'ironwood', 'orchard', 'sameWalletOtherAddress')).sort((a, b) => a.action - b.action);
  assert.deepEqual(hits.map((h) => [h.action, h.zat, h.to === f.raw42]), [[1, '123456789', true], [2, '1000', true], [3, '6', false]]);
});
test('scan: rejects tampered values, mislabelled pools and malformed data', () => {
  const { uivk } = z.narrowKey(f.ufvk, f.address);
  const cipher = rec('ironwood'); cipher[97 + 15] ^= 1; // flips a value bit inside the ciphertext
  assert.deepEqual(z.scan([uivk], cipher), []);
  const pool = rec('ironwood'); pool[0] = 1;
  assert.deepEqual(z.scan([uivk], pool), []);
  assert.throws(() => z.scan([uivk], rec('ironwood').subarray(1)), /Malformed/);
});
