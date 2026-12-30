import { $, api, money, rows, showError, SETTLED, STATUS, txLink, when } from './common.js?v=5';

const id = location.pathname.split('/')[2] ?? '';
const NAMES = {
  zec: ['ZEC', 'From a Zcash wallet, straight to the merchant'], sol: ['SOL', 'On Solana'],
  'usdc-sol': ['USDC', 'On Solana'], 'usdc-base': ['USDC', 'On Base'],
};
const chainOf = (m) => (m === 'usdc-base' ? 'Base' : 'Solana');
let p, quoteId = /^#q=([\w-]{22})$/.exec(location.hash)?.[1] ?? null, changing = false, timer;
const picked = () => document.querySelector('[name=method]:checked')?.value;
const setQuote = (q) => { quoteId = q; history.replaceState(null, '', location.pathname + (q ? '#q=' + q : '')); };

function pick() {
  const m = picked(), swap = m && m !== 'zec';
  $('refund-field').hidden = !swap;
  if (swap) $('refund-chain').textContent = chainOf(m);
  $('privacy').textContent = swap
    ? `This payment will be public on ${chainOf(m)}, and the swap will be public on NEAR. The fee and swap cost are included in the amount you’ll see.`
    : 'Private from end to end if you pay from a shielded balance. Your wallet must support unified addresses.';
}
function render() {
  $('view').hidden = false;
  document.title = `${money(p)} | Mailslot`;
  $('amount').textContent = money(p); $('net').hidden = p.network === 'mainnet';
  $('description').textContent = p.description ?? '';
  let [dot, title, text] = STATUS[p.status];
  const failed = p.attempts.find((a) => ['refunded', 'failed', 'incomplete'].includes(a.state));
  if (p.status === 'open') text = failed?.state === 'refunded' ? 'The last attempt was refunded to your address. You can try again.'
    : failed?.state === 'failed' ? 'The last swap failed. Check your refund address before you try again.'
    : failed ? 'You sent less than the quoted amount. NEAR Intents will refund it to your address, which can take about 3 days.'
    : `Pay before ${when(p.expires_at)}.`;
  if (p.status === 'underpaid') text = p.remaining_zec ? `Send ${p.remaining_zec} ZEC more to the same address.` : 'The rest is confirming.';
  if (p.status === 'paid') text = SETTLED[p.settled_by];
  $('dot').className = 'dot ' + dot; $('state').textContent = title; $('detail').textContent = text;

  const payable = ['open', 'underpaid', 'awaiting_merchant'].includes(p.status);
  const q = payable && !changing ? p.quote : null;
  const stale = q && q.expires_at <= Date.now() / 1000;
  $('quote').hidden = !q || stale;
  $('choose').hidden = !(p.status === 'open' || p.status === 'underpaid') || (q && !stale);
  if (stale && !$('choose').hidden && p.status === 'open' && !failed) $('detail').textContent = 'The quoted rate expired. If you already sent the payment, wait here. Otherwise get new details.';
  if (!$('methods').childElementCount) {
    $('methods').replaceChildren(...p.methods.map((m, i) => {
      const l = document.createElement('label'); l.className = 'choice';
      const r = Object.assign(document.createElement('input'), { type: 'radio', name: 'method', value: m, checked: i === 0 });
      const b = document.createElement('b'), s = document.createElement('small');
      [b.textContent, s.textContent] = NAMES[m];
      l.append(r, b, s); return l;
    }));
    pick();
  }
  if (q && !stale) {
    if ($('qr').dataset.uri !== q.payment_uri) { $('qr').innerHTML = q.qr_svg; $('qr').dataset.uri = q.payment_uri; }
    $('q-unit').textContent = q.symbol; $('q-amount').textContent = q.send_amount;
    $('q-chain').textContent = q.chain; $('q-address').textContent = q.pay_to; $('wallet').href = q.payment_uri;
    const s = q.expires_at - Date.now() / 1000;
    const left = s > 5400 ? when(q.expires_at) : `${Math.max(1, Math.ceil(s / 60))} min`;
    $('q-info').textContent = q.method === 'zec'
      ? `${q.usd_per_zec && p.status === 'open' ? `Rate: 1 ZEC = $${Number(q.usd_per_zec).toFixed(2)}. ` : ''}${s > 5400 ? 'Valid until' : 'Valid for'} ${left}.${p.verification === 'viewing_key' ? ' This page updates by itself after the payment is on chain, usually within 2 minutes.' : ' The merchant confirms receipt.'}`
      : `Send ${q.symbol} on ${q.chain} only. Other tokens or networks may be lost. The merchant receives ${q.merchant_receives_zec} ZEC. Valid for ${left}.`;
    $('sent').hidden = !(q.method === 'zec' && p.verification === 'merchant' && p.status === 'open');
    $('change').hidden = p.status !== 'open' || p.methods.length < 2;
  }
  $('receipt').hidden = p.status !== 'paid';
  if (p.status === 'paid') {
    rows($('receipt-rows'), [
      ['Payment', p.id], ['Amount', money(p)], ['For', p.description], ['Reference', p.reference],
      ['ZEC received', p.settled_by === 'merchant' ? null : p.received_zec + ' ZEC'], ['Paid', when(p.paid_at)], ['Verification', SETTLED[p.settled_by]],
      ...p.transactions.map((t) => [`${t.chain} ${t.kind}`, txLink(t, p.network !== 'mainnet')]),
    ]);
    $('mark-date').textContent = new Date(p.paid_at * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    $('receipt-note').textContent = (p.overpaid ? 'More than the requested amount was sent. Ask the merchant to return the difference. ' : '')
      + (p.network !== 'mainnet' ? 'Testnet payment with no real value. ' : '') + 'Save this receipt. Mailslot deletes the payment record after 30 days.';
  }
}
async function poll() {
  clearTimeout(timer);
  let wait = 5000;
  try { p = await api(`/payments/${id}${quoteId ? '?quote=' + quoteId : ''}`); showError($('fatal')); render(); }
  catch (e) { showError($('fatal'), e); if (e.status === 404) return; wait = 15000; }
  if (p && ['paid', 'cancelled'].includes(p.status)) return;
  if (document.hidden) wait = 20000;
  timer = setTimeout(poll, wait);
}
$('methods').addEventListener('change', pick);
$('choose').addEventListener('submit', async (e) => {
  e.preventDefault();
  showError($('error')); $('continue').disabled = true;
  try {
    const method = picked();
    p = await api(`/payments/${id}/quotes`, { body: { method, ...(method === 'zec' ? {} : { refund_address: $('refund').value.trim() }) } });
    changing = false; setQuote(p.quote.id); render();
  } catch (err) { showError($('error'), err); }
  $('continue').disabled = false;
});
$('change').addEventListener('click', () => { changing = true; setQuote(null); render(); });
$('sent').addEventListener('click', async () => { try { await api(`/payments/${id}/sent`, { body: {} }); } catch (e) { showError($('fatal'), e); } poll(); });
$('print').addEventListener('click', () => print());
document.addEventListener('visibilitychange', () => { if (!document.hidden && p) poll(); });
poll();
