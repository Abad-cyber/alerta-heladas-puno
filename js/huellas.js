/** huellas.js — "distritos hermanos": distritos cuya lluvia de esta campaña se parece (búsqueda con el VP-Tree del curso). */
import { build, knn, dist } from './vptree.js';
let H = null, grp = null;
const $ = id => document.getElementById(id);
export const huellas = async () => H || (H = await (await fetch('data/huellas.json')).json());
export const maxCut = (h, y) => y === 2026 ? h.n26 : 21;
export const vec = (h, d, y, cut) => h.d[d][h.y.indexOf(y)].slice(0, cut).map(v => v / 20);
const rng = s => () => (s = (s * 16807) % 2147483647) / 2147483647;
const N = h => Object.keys(h.d).length;

/** Todos los distritos ordenados por parecido con d en la campaña y (hasta el tramo cut). */
export function ranking(h, d, y, cut) {
  cut = Math.min(cut, maxCut(h, y));
  const ids = [...Array(N(h)).keys()], X = ids.map(i => vec(h, i, y, cut));
  const far = Math.max(...X.map(x => dist(x, X[d]))) || 1;
  return { cut, list: ids.filter(i => i !== d).map(i => ({ id: i, d: dist(X[i], X[d]), sim: 0 })).sort((a, b) => a.d - b.d).map(e => ({ ...e, sim: Math.round(100 * (1 - e.d / far)) })) };
}
export function hermanos(h, d, y, cut, k = 5) {                 // misma búsqueda, pero con el VP-Tree
  cut = Math.min(cut, maxCut(h, y));
  const ids = [...Array(N(h)).keys()], X = ids.map(i => vec(h, i, y, cut)), far = Math.max(...X.map(x => dist(x, X[d]))) || 1;
  return knn(build(ids, X, rng(7)), X, X[d], k + 1).filter(e => e[1] !== d).slice(0, k).map(e => ({ id: e[1], sim: Math.round(100 * (1 - e[0] / far)) }));
}
export function aniosParecidos(h, d, y, cut, k = 3) {            // campañas gemelas del propio distrito
  cut = Math.min(cut, maxCut(h, y)); const q = vec(h, d, y, cut), far = [];
  const L = h.y.filter(a => a !== y && (a !== 2026 || cut <= h.n26)).map(a => ({ year: a, d: dist(vec(h, d, a, cut), q) })).sort((a, b) => a.d - b.d);
  const m = L[L.length - 1].d || 1; return L.slice(0, k).map(e => ({ year: e.year, sim: Math.round(100 * (1 - e.d / m)) }));
}
export function bars(v) {
  const w = 7, s = v.map((z, i) => { const t = Math.min(Math.abs(z), 2.5) / 2.5 * 12, up = z >= 0;
    return `<rect x="${i * w}" y="${up ? 13 - t : 13}" width="${w - 1}" height="${Math.max(t, .6)}" fill="${up ? '#2d8fe0' : '#e0a030'}"/>`; }).join('');
  return `<svg class="sp" viewBox="0 0 ${v.length * w} 26" width="${v.length * w}" height="26" aria-hidden="true">${s}<line x1="0" x2="${v.length * w}" y1="13" y2="13" stroke="#8886" /></svg>`;
}
export async function renderHermanos(block, year, cut, ctx) {
  const el = $('herm'); if (!el) return; const h = await huellas(), c = Math.min(cut, maxCut(h, year));
  const sib = hermanos(h, block.id, year, c), nm = i => ctx.dist[i];
  const row = (rk, i, sim, v) => `<div class="hr${rk === '★' ? ' me' : ''}"><b>${rk}</b><span class="hn">${nm(i).n}<small>${nm(i).p}</small></span>${bars(v)}<span class="hs">${sim == null ? 'Tu distrito' : sim + '%'}</span>${sim == null ? '' : `<button type="button" class="zbtn" data-id="${i}">Ver</button>`}</div>`;
  el.innerHTML = `<p class="note">Distritos donde la lluvia de esta campaña (${year === 2026 ? '2026' : year + '–' + String(year + 1).slice(-2)}) se ha parecido más a la de ${block.n}. Barras: azul = más lluvia de lo normal, naranja = menos.</p>` +
    row('★', block.id, null, vec(h, block.id, year, c)) + sib.map((s, k) => row(k + 1, s.id, s.sim, vec(h, s.id, year, c))).join('');
  el.querySelectorAll('button[data-id]').forEach(b => b.onclick = () => ctx.select(+b.dataset.id));
  if (grp) { grp.remove(); grp = null; }
  if (window.L && ctx.map) grp = L.layerGroup(sib.map(s => ctx.layers[s.id] && ctx.layers[s.id].getLatLngs ? L.polygon(ctx.layers[s.id].getLatLngs(), { color: '#3FD0C9', weight: 3, dashArray: '5 4', fill: false, interactive: false }) : null).filter(Boolean)).addTo(ctx.map);
}
