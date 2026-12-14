/**
 * bkt.js — Burkhard-Keller Tree (1973) para distancias DISCRETAS.
 * Aquí cada campaña se resume como una cadena de décadas Baja/Normal/Alta
 * (0/1/2) y la distancia es Hamming: nº de décadas en que difieren.
 * Consulta por rango: todas las campañas a distancia <= r.
 */
let _c = 0;
export const resetBktCounter = () => { _c = 0; };
export const getBktCounter = () => _c;

export function hamming(a, b) {
  _c++;
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

/** Discretiza anomalías estandarizadas en terciles (±0.43 = terciles de N(0,1)). */
export const toTercile = vec => Uint8Array.from(vec, x => (x < -0.43 ? 0 : x > 0.43 ? 2 : 1));

export function build(ids, S) {
  if (!ids.length) return null;
  const root = { p: ids[0], ch: new Map() };
  for (let j = 1; j < ids.length; j++) {
    let n = root;
    for (;;) {
      const d = hamming(S[n.p], S[ids[j]]);
      const c = n.ch.get(d);
      if (!c) { n.ch.set(d, { p: ids[j], ch: new Map() }); break; }
      n = c;
    }
  }
  return root;
}

/** Rango: poda con la desigualdad triangular |d(q,p) - e| <= r. */
export function range(t, S, q, r) {
  const out = [], st = t ? [t] : [];
  while (st.length) {
    const n = st.pop(), d = hamming(q, S[n.p]);
    if (d <= r) out.push([d, n.p]);
    for (const [e, c] of n.ch) if (Math.abs(d - e) <= r) st.push(c);
  }
  return out;
}
