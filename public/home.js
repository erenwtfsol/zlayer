import './common.js'; // copy buttons
const FLOW = {
  zec: [['Customer’s Zcash wallet', 'Pays from a shielded balance. Sender and amount are encrypted.'], ['No swap', 'ZEC goes straight to the merchant.'], ['Merchant’s shielded wallet', 'Recipient and amount are encrypted.']],
  sol: [['Solana', 'Public: the customer’s address, the amount and the time.'], ['NEAR Intents', 'Public: the swap from SOL to ZEC and the payout address.'], ['Merchant’s shielded wallet', 'Encrypted from here on. The balance and later spending are private.']],
  usdc: [['Solana or Base', 'Public: the customer’s address, the amount and the time.'], ['NEAR Intents', 'Public: the swap from USDC to ZEC and the payout address.'], ['Merchant’s shielded wallet', 'Encrypted from here on. The balance and later spending are private.']],
};
const el = (id) => document.getElementById(id);
function show(k) {
  document.querySelectorAll('[data-flow]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.flow === k)));
  FLOW[k].forEach(([t, d], i) => { const li = el('s' + (i + 1)); li.children[0].textContent = t; li.children[1].textContent = d; });
  const direct = k === 'zec';
  el('p1').classList.toggle('enc', direct);
  el('p2').classList.toggle('off', direct); el('s2').classList.toggle('off', direct);
  const c = el('coin');
  c.classList.remove('go'); c.getBoundingClientRect();
  c.classList.toggle('direct', direct); c.classList.add('go');
}
document.querySelectorAll('[data-flow]').forEach((b) => b.addEventListener('click', () => show(b.dataset.flow)));
show('usdc');
