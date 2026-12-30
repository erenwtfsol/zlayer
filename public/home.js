import './common.js?v=5'; // copy buttons and code samples
const $ = (id) => document.getElementById(id);
const WAY = {
  zec: ['On the way: a sealed letter', 'Nobody can read it, as long as the customer pays from a shielded balance.'],
  sol: ['On the way: a postcard', 'Anyone can read the customer’s address, the amount, and the swap to ZEC.', '0.42 SOL', 'On Solana'],
  usdc: ['On the way: a postcard', 'Anyone can read the customer’s address, the amount, and the swap to ZEC.', '25.00 USDC', 'On Solana or Base'],
};
function show(k) {
  document.querySelectorAll('[data-flow]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.flow === k)));
  const [t, d, amount, net] = WAY[k];
  $('way-t').textContent = t; $('way-d').textContent = d;
  $('sealed').toggleAttribute('hidden', !!amount); $('open').toggleAttribute('hidden', !amount);
  if (amount) { $('p-amt').textContent = amount; $('p-net').textContent = net; }
  const c = $('item').classList;
  c.remove('post'); $('item').getBoundingClientRect(); c.add('post');
}
document.querySelectorAll('[data-flow]').forEach((b) => b.addEventListener('click', () => show(b.dataset.flow)));
show('zec');
