import { $, api, money, rows, showError, SETTLED, STATUS, txLink, when } from './common.js?v=3';

const id = location.pathname.split('/')[2] ?? '', token = location.hash.slice(1);
let p, pending;
function render() {
  $('view').hidden = false;
  $('amount').textContent = money(p); $('description').textContent = p.description ?? '';
  const [dot, title, , text] = STATUS[p.status];
  $('dot').className = 'dot ' + dot; $('state').textContent = title;
  $('detail').textContent = p.status === 'paid' ? SETTLED[p.settled_by] + (p.overpaid ? ' The customer sent more than requested.' : '') : text;
  const some = p.received_zec !== '0' || p.pending_zec !== '0';
  rows($('rows'), [
    ['Network', p.network === 'testnet' ? 'Testnet' : null], ['Expires', p.status === 'open' ? when(p.expires_at) : null], ['Due', p.due_zec && p.due_zec + ' ZEC'],
    ['Received', some ? p.received_zec + ' ZEC' : null], ['Confirming', p.pending_zec !== '0' ? p.pending_zec + ' ZEC' : null],
    ['ZEC detection', p.verification === 'viewing_key' ? 'Automatic' : 'You confirm'],
    ...p.transactions.map((t) => [`${t.chain} ${t.kind}`, txLink(t, p.network !== 'mainnet')]),
  ]);
  $('link').textContent = `${location.origin}/pay/${id}`;
  $('confirm').hidden = !['open', 'awaiting_merchant', 'underpaid', 'review', 'expired'].includes(p.status);
  $('cancel').hidden = !['open', 'awaiting_merchant'].includes(p.status);
}
async function poll() {
  let again = true;
  try { p = await api('/payments/' + id); showError($('fatal')); render(); again = !['paid', 'cancelled'].includes(p.status); }
  catch (e) { showError($('fatal'), e); again = e.status !== 404; }
  if (again) setTimeout(poll, 10000);
}
const ask = (action, text, label) => () => { pending = action; $('ask-text').textContent = text; $('yes').textContent = label; $('ask').hidden = false; $('actions').hidden = true; $('yes').focus(); };
const back = () => { $('ask').hidden = true; $('actions').hidden = false; };
$('confirm').onclick = ask('confirm', 'Have you seen this payment in your wallet? The customer will get a receipt, and this can’t be undone.', 'Yes, mark as paid');
$('cancel').onclick = ask('cancel', 'The payment link will stop working. This can’t be undone.', 'Yes, cancel payment');
$('no').onclick = back;
$('yes').onclick = async () => {
  showError($('error')); $('yes').disabled = true;
  try { p = await api(`/payments/${id}/${pending}`, { body: {}, token }); render(); } catch (e) { showError($('error'), e.status === 401 ? 'This manage link is incomplete. Open the full link that you saved.' : e); }
  $('yes').disabled = false; back();
};
if (!token) showError($('fatal'), 'This manage link is incomplete. Open the full link that you saved.');
poll();
