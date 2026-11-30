/**
 * vptree.js — Vantage-Point Tree (Yianilos 1993)
 * Búsqueda exacta de k vecinos más cercanos en espacio métrico.
 *
 * Uso:
 *   import { build, knn, resetCounter, getCounter } from './vptree.js';
 *   const tree = build(ids, normalizedVectors, rng);
 *   const neighbors = knn(tree, normalizedVectors, queryVector, k);
 */

/** Contador global de evaluaciones de distancia (para medir eficiencia) */
let _cnt = 0;

export function resetCounter() { _cnt = 0; }
export function getCounter()   { return _cnt; }

/**
 * Distancia euclidiana entre dos vectores normalizados.
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number}
 */
export function dist(a, b) {
  _cnt++;
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    s += d * d;
  }
  return Math.sqrt(s);
}

/**
 * Construye un VP-tree sobre un conjunto de vectores normalizados.
 * @param {number[]} ids   - Índices de los puntos a indexar
 * @param {number[][]} X   - Todos los vectores (accedidos por índice)
 * @param {function} r     - Función generadora de números aleatorios [0,1)
 * @returns {object|null}  - Nodo raíz del árbol
 */
export function build(ids, X, r) {
  if (!ids.length) return null;
  const k    = Math.floor(r() * ids.length);
  const vp   = ids[k];
  const rest = ids.filter((_, i) => i !== k);

  if (!rest.length) return { vp, mu: 0, L: null, R: null };

  const ds = rest.map(i => [dist(X[vp], X[i]), i]).sort((a, b) => a[0] - b[0]);
  const m  = ds.length >> 1;

  return {
    vp,
    mu: ds[m][0],
    L:  build(ds.slice(0, m).map(x => x[1]), X, r),
    R:  build(ds.slice(m).map(x => x[1]), X, r)
  };
}

/**
 * K vecinos más cercanos con VP-tree (búsqueda exacta con poda).
 * @param {object}    t   - Árbol VP (resultado de build())
 * @param {number[][]} X  - Vectores completos
 * @param {number[]}  q   - Vector de consulta (normalizado)
 * @param {number}    k   - Número de vecinos deseados
 * @returns {Array}       - Array de [distancia, índice] ordenado ascendente
 */
export function knn(t, X, q, k) {
  let H = [], tau = Infinity;

  (function go(n) {
    if (!n) return;
    const d = dist(q, X[n.vp]);
    if (d < tau || H.length < k) {
      H.push([d, n.vp]);
      H.sort((a, b) => a[0] - b[0]);
      if (H.length > k) H.pop();
      if (H.length === k) tau = H[k - 1][0];
    }
    if (d < n.mu) {
      go(n.L);
      if (d + tau >= n.mu) go(n.R);
    } else {
      go(n.R);
      if (d - tau <= n.mu) go(n.L);
    }
  })(t);

  return H;
}
