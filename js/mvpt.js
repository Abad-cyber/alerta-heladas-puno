/**
 * mvpt.js — Multi-Vantage-Point Tree (Bozkaya & Özsoyoglu 1997).
 * Dos puntos de referencia por nodo -> 4 hijos; hojas con cubetas pequeñas.
 * Comparte el contador de distancias con vptree.js para comparar justo.
 */
import { dist } from './vptree.js';

const LEAF = 8;

export function build(ids, X, r) {
  if (ids.length <= LEAF) return { leaf: ids };
  const v1 = ids[Math.floor(r() * ids.length)];
  let rest = ids.filter(i => i !== v1);
  const d1 = new Map(rest.map(i => [i, dist(X[v1], X[i])]));
  rest.sort((a, b) => d1.get(a) - d1.get(b));
  const v2 = rest.pop();                              // el más lejano de v1
  const mid = rest.length >> 1, m1 = d1.get(rest[mid]);
  const m2 = [0, 0], kids = [];
  [rest.slice(0, mid), rest.slice(mid)].forEach((half, s) => {
    const d2 = new Map(half.map(i => [i, dist(X[v2], X[i])]));
    half.sort((a, b) => d2.get(a) - d2.get(b));
    const h = half.length >> 1;
    m2[s] = half.length ? d2.get(half[h]) : 0;
    kids.push(build(half.slice(0, h), X, r), build(half.slice(h), X, r));
  });
  return { v1, v2, m1, m2, kids };
}

export function knn(t, X, q, k) {
  const H = []; let tau = Infinity;
  const add = (d, i) => {
    if (H.length < k || d < tau) {
      H.push([d, i]); H.sort((a, b) => a[0] - b[0]);
      if (H.length > k) H.pop();
      if (H.length === k) tau = H[k - 1][0];
    }
  };
  (function go(n) {
    if (n.leaf) { for (const i of n.leaf) add(dist(q, X[i]), i); return; }
    const d1 = dist(q, X[n.v1]), d2 = dist(q, X[n.v2]);
    add(d1, n.v1); add(d2, n.v2);
    const order = [0, 1, 2, 3].sort((a, b) => cost(a) - cost(b));
    function cost(c) { return (c >> 1) !== (d1 < n.m1 ? 0 : 1) ? 2 : (c & 1) !== (d2 < n.m2[c >> 1] ? 0 : 1) ? 1 : 0; }
    for (const c of order) {
      const s = c >> 1, u = c & 1, m = n.m2[s];
      const ok1 = s === 0 ? d1 - tau <= n.m1 : d1 + tau >= n.m1;
      const ok2 = u === 0 ? d2 - tau <= m : d2 + tau >= m;
      if (ok1 && ok2 && n.kids[c]) go(n.kids[c]);
    }
  })(t);
  return H;
}
