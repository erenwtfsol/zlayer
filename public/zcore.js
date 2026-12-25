// JS side of the zcore WASM ABI. Shared by the Worker and the browser.
const enc = new TextEncoder(), dec = new TextDecoder();
export function bind(instance) {
  const x = instance.exports;
  const put = (v) => {
    const b = typeof v === 'string' ? enc.encode(v) : v;
    const p = x.alloc(b.length);
    new Uint8Array(x.memory.buffer, p, b.length).set(b);
    return [p, b.length];
  };
  const run = (op, a, b = '') => {
    const [pa, la] = put(a), [pb, lb] = put(b);
    const r = x.call(op, pa, la, pb, lb);
    x.dealloc(pa, la); x.dealloc(pb, lb);
    const n = new DataView(x.memory.buffer).getUint32(r, true);
    const tag = new Uint8Array(x.memory.buffer)[r + 4];
    const s = dec.decode(new Uint8Array(x.memory.buffer, r + 5, n));
    x.dealloc(r, n + 5);
    if (tag) throw new Error(s);
    return JSON.parse(s);
  };
  return {
    address: (a) => run(0, a),
    narrowKey: (key, address) => run(1, key, address),
    derive: (uivk, indexHex) => run(2, uivk, indexHex),
    scan: (uivks, records) => run(3, uivks.join('\n'), records),
  };
}
