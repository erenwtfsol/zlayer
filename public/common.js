export const $ = (id) => document.getElementById(id);
export async function api(path, { body, token, headers } = {}) {
  let r;
  try {
    r = await fetch('/api/v1' + path, body === undefined ? {} : {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers },
    });
  } catch { throw new Error('Could not reach Mailslot. Check your connection and try again.'); }
  const j = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(j?.error?.message ?? 'Something went wrong. Try again.'), { status: r.status });
  return j;
}
export const money = (p) => (p.currency === 'USD'
  ? '$' + Number(p.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : p.amount + ' ZEC');
export const showError = (el, e) => { el.textContent = e ? e.message ?? e : ''; el.hidden = !e; };
export const when = (t) => new Date(t * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  e.preventDefault();
  try { await navigator.clipboard.writeText($(b.dataset.copy).textContent); b.textContent = 'Copied'; }
  catch { getSelection().selectAllChildren($(b.dataset.copy)); b.textContent = 'Selected'; }
  setTimeout(() => (b.textContent = 'Copy'), 1600);
});
export function rows(dl, list) {
  dl.replaceChildren(...list.filter(([, v]) => v).flatMap(([k, v]) => {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = k; dd.append(v);
    return [dt, dd];
  }));
}
export function txLink(t, testnet) {
  const base = t.chain === 'Zcash' ? `https://${testnet ? 'testnet.' : ''}zecblock.com/tx/` : t.chain === 'Base' ? 'https://basescan.org/tx/' : 'https://solscan.io/tx/';
  const a = document.createElement('a');
  a.href = base + encodeURIComponent(t.hash); a.target = '_blank'; a.rel = 'noopener noreferrer'; a.className = 'mono';
  a.textContent = t.hash.slice(0, 8) + '…' + t.hash.slice(-8);
  return a;
}
export const SETTLED = {
  viewing_key: 'Verified by Mailslot with the merchant’s incoming viewing key',
  near_intents: 'Reported settled by NEAR Intents',
  merchant: 'Confirmed by the merchant. Mailslot did not verify it.',
};
// status -> [dot, title, payer text, merchant text]
export const STATUS = {
  open: ['', 'Waiting for payment', '', 'Nothing received yet.'],
  processing: ['live', 'Payment received, converting', 'NEAR Intents is converting your payment to ZEC for the merchant. This usually takes a few minutes.', 'A swap to shielded ZEC is in progress.'],
  confirming: ['live', 'Payment detected, confirming', 'Waiting for 10 confirmations, about 4 minutes.', 'Waiting for 10 confirmations, about 4 minutes.'],
  underpaid: ['live', 'Part of the payment arrived', '', 'The customer can still send the rest. You can also accept what arrived.'],
  awaiting_merchant: ['live', 'Waiting for the merchant', 'The merchant will check their wallet and confirm.', 'The customer says they sent ZEC. Check your wallet for it before you mark this as paid.'],
  review: ['bad', 'Payment needs review', 'It arrived after the quote or the request expired. Contact the merchant.', 'Money arrived late, or a swap paid out too little. Check your wallet, then accept it here or refund the customer yourself.'],
  paid: ['ok', 'Paid', '', ''],
  expired: ['bad', 'This request has expired', 'Ask the merchant for a new link. Don’t send money to an old address.', 'It was not paid in time.'],
  cancelled: ['bad', 'This request was cancelled', 'Don’t send money. Ask the merchant for a new link.', 'You cancelled this payment.'],
};
// Code samples use whichever address the site is opened on.
document.querySelectorAll('[data-origin]').forEach((e) => (e.textContent = location.origin));
