/**
 * hnsw.js — Hierarchical Navigable Small World (Malkov & Yashunin 2018)
 * Búsqueda aproximada de k vecinos más cercanos (ANN) en espacio métrico.
 *
 * Uso:
 *   import { hnsw } from './hnsw.js';
 *   const index = hnsw(normalizedVectors);
 *   const neighbors = index.search(queryVector, k, efSearch);
 */

import { dist } from './vptree.js';

/**
 * Construye un índice HNSW sobre un array de vectores.
 * @param {number[][]} X     - Vectores normalizados
 * @param {number}     M     - Número máximo de conexiones por nodo y capa (default 12)
 * @param {number}     efc   - Tamaño de la lista de candidatos en construcción (default 64)
 * @returns {{ search: function }}
 */
export function hnsw(X, M = 12, efc = 64) {
  const r  = rng(3);
  const mL = 1 / Math.log(M);
  const nb = [];   // nb[i][layer] = lista de vecinos del nodo i en esa capa
  let ep0 = -1;    // punto de entrada global
  let L0  = -1;    // capa máxima del punto de entrada

  /** Inserta en lista ordenada por distancia */
  const ins = (a, e) => {
    let i = a.length;
    while (i > 0 && a[i - 1][0] > e[0]) i--;
    a.splice(i, 0, e);
  };

  /**
   * Búsqueda greedy en una sola capa.
   * @param {number[]} q   - Vector consulta
   * @param {number[]} ep  - Puntos de entrada (array de índices)
   * @param {number}   ef  - Número de candidatos a mantener
   * @param {number}   l   - Capa actual
   */
  function sl(q, ep, ef, l) {
    const vis = new Set(ep);
    const C   = ep.map(e => [dist(q, X[e]), e]).sort((a, b) => a[0] - b[0]);
    const R   = C.slice();

    while (C.length) {
      const c = C.shift();
      if (R.length >= ef && c[0] > R[R.length - 1][0]) break;
      for (const e of (nb[c[1]][l] || [])) {
        if (vis.has(e)) continue;
        vis.add(e);
        const de = dist(q, X[e]);
        if (R.length < ef || de < R[R.length - 1][0]) {
          ins(C, [de, e]);
          ins(R, [de, e]);
          if (R.length > ef) R.pop();
        }
      }
    }
    return R;
  }

  /* Inserción de todos los vectores */
  X.forEach((x, i) => {
    const l = Math.floor(-Math.log(r() + 1e-12) * mL);
    nb[i] = [];
    for (let j = 0; j <= l; j++) nb[i][j] = [];

    if (ep0 < 0) { ep0 = i; L0 = l; return; }

    let ep = [ep0];
    for (let lc = L0; lc > l; lc--) ep = [sl(x, ep, 1, lc)[0][1]];

    for (let lc = Math.min(l, L0); lc >= 0; lc--) {
      const R   = sl(x, ep, efc, lc);
      const sel = R.slice(0, M).map(e => e[1]);
      nb[i][lc] = sel;
      sel.forEach(e => {
        const a = nb[e][lc];
        a.push(i);
        if (a.length > (lc ? M : 2 * M)) {
          a.sort((u, v) => dist(X[e], X[u]) - dist(X[e], X[v]));
          a.length = lc ? M : 2 * M;
        }
      });
      ep = R.map(e => e[1]);
    }

    if (l > L0) { ep0 = i; L0 = l; }
  });

  return {
    /**
     * Busca los k vecinos más cercanos aproximados.
     * @param {number[]} q    - Vector consulta (normalizado)
     * @param {number}   k    - Vecinos a retornar
     * @param {number}   ef   - Parámetro de búsqueda (mayor = más preciso, más lento)
     * @returns {Array}       - [[distancia, índice], …] ordenado ascendente
     */
    search(q, k, ef = 40) {
      let ep = [ep0];
      for (let lc = L0; lc > 0; lc--) ep = [sl(q, ep, 1, lc)[0][1]];
      return sl(q, ep, Math.max(ef, k), 0).slice(0, k);
    }
  };
}

/* ── LCG / xorshift32 (misma semilla que en el monolito original) ── */
function rng(s) {
  return () => {
    s |= 0;
    s = s + 0x6D2B79F5 | 0;
    let t = Math.imul(s ^ s >>> 15, 1 | s);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
