import { $, api, money, showError } from './common.js?v=5';
import { bind } from './zcore.js?v=5';

let core;
const zcore = () => (core ??= WebAssembly.instantiateStreaming(fetch('/zcore.wasm')).then((r) => bind(r.instance)));
const hint = (id, text, cls = '') => { $(id).textContent = text; $(id).className = 'hint ' + cls; };
const currency = () => document.querySelector('[name=currency]:checked').value;
const defaults = Object.fromEntries(['address-hint', 'key-hint'].map((i) => [i, $(i).textContent]));

document.querySelectorAll('[name=currency]').forEach((r) => r.addEventListener('change', () => {
  $('amount').placeholder = currency() === 'USD' ? '25.00' : '0.05';
  $('amount-hint').textContent = currency() === 'USD' ? 'Converted to ZEC at the live rate when the customer pays.' : 'You receive exactly this much ZEC.';
}));
async function checkAddress() {
  const v = $('address').value.trim();
  if (!v) return hint('address-hint', defaults['address-hint']);
  try {
    const a = (await zcore()).address(v);
    hint('address-hint', [a.network === 'test' ? 'Valid testnet address. ZEC only.' : a.orchard ? 'Valid. Accepts ZEC, SOL and USDC.' : 'Valid. Accepts ZEC only.',
      a.transparentRemoved ? 'Its transparent receiver will be removed.' : ''].join(' ').trim(), 'good');
  } catch (e) { hint('address-hint', e.message, 'bad'); }
}
async function narrow() {
  const v = $('key').value.trim();
  if (!v) { hint('key-hint', defaults['key-hint']); return undefined; }
  if (/^\s*\w+(\s+\w+){11,}\s*$/.test(v)) { $('key').value = ''; hint('key-hint', 'That looked like a seed phrase, so it was cleared. It was not sent. Never share it.', 'bad'); throw new Error('Enter a viewing key, not a seed phrase.'); }
  try { const k = (await zcore()).narrowKey(v, $('address').value.trim()); hint('key-hint', 'This key matches your address. Only its incoming part will be sent.', 'good'); return k.uivk; }
  catch (e) { hint('key-hint', e.message, 'bad'); throw e; }
}
$('address').addEventListener('input', checkAddress);
$('key').addEventListener('input', () => narrow().catch(() => {}));

let attempt; // one idempotency key per distinct request, so a retry never creates a second payment
$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  showError($('error'));
  $('submit').disabled = true;
  try {
    const body = { amount: $('amount').value.trim().replace(/^\$|,(?=\d{3}(\D|$))/g, ''), currency: currency(), address: $('address').value.trim(), expires_in: Number($('expires').value) };
    if (!body.amount) throw new Error('Enter an amount.');
    if (!body.address) throw new Error('Enter your shielded Zcash address.');
    if ($('description').value.trim()) body.description = $('description').value.trim();
    const key = await narrow();
    if (key) body.viewing_key = key;
    const sig = JSON.stringify(body);
    if (attempt?.sig !== sig) attempt = { sig, id: crypto.randomUUID() };
    const p = await api('/payments', { body, headers: { 'idempotency-key': attempt.id } });
    $('form').hidden = true; $('done').hidden = false;
    $('title').textContent = 'Payment link ready'; $('sub').textContent = p.description ?? 'Send this link to your customer.';
    $('done-amount').textContent = money(p); $('done-net').hidden = p.network === 'mainnet';
    $('link').textContent = p.url; $('manage').textContent = p.manage_url; $('open').href = p.url;
    $('share').hidden = !navigator.share;
    $('share').onclick = () => navigator.share({ title: 'Payment request for ' + money(p), url: p.url }).catch(() => {});
    $('key').value = ''; scrollTo(0, 0);
  } catch (err) { showError($('error'), err); }
  $('submit').disabled = false;
});
