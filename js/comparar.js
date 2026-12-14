/** comparar.js — dos distritos lado a lado con la misma campaña. */
import { huellas, ranking, aniosParecidos, maxCut } from './huellas.js';
const $ = id => document.getElementById(id), lab = y => y === 2026 ? '2026 (en curso)' : `${y}–${String(y + 1).slice(-2)}`;
const BC = {}; let D = [], h = null;
const blk = async id => BC[id] || (BC[id] = await (await fetch(`data/bloques/d_${id}.json`)).json());
const rainOf = (b, y) => y === 2026 ? b.rain_2026 : b.rain_rep[b.years.indexOf(y)];

function chart(r, mean, n, top) {
  const W = 460, H = 210, L = 34, B = 24, bw = (W - L) / 27;
  const y = v => H - B - (v / top) * (H - B - 10);
  let s = [0, .5, 1].map(f => `<line x1="${L}" x2="${W}" y1="${y(top * f)}" y2="${y(top * f)}" stroke="#3a322b"/><text x="${L - 4}" y="${y(top * f) + 4}" fill="#b9ab99" font-size="10" text-anchor="end">${Math.round(top * f)}</text>`).join('');
  s += r.slice(0, n).map((v, i) => `<rect x="${L + i * bw + 1}" y="${y(v)}" width="${bw - 2}" height="${H - B - y(v)}" fill="#F2A541" rx="1"/>`).join('');
  s += `<polyline fill="none" stroke="#3FD0C9" stroke-width="2" points="${mean.map((v, i) => `${L + i * bw + bw / 2},${y(v)}`).join(' ')}"/>`;
  ['Set', 'Oct', 'Nov', 'Dic', 'Ene', 'Feb', 'Mar', 'Abr', 'May'].forEach((m, i) => s += `<text x="${L + i * 3 * bw + 1.5 * bw}" y="${H - 6}" fill="#b9ab99" font-size="10" text-anchor="middle">${m}</text>`);
  if (n < 27) s += `<rect x="${L + n * bw}" y="8" width="${(27 - n) * bw}" height="${H - B - 8}" fill="#0004"/>`;
  return `<svg class="ch" viewBox="0 0 ${W} ${H}" role="img" aria-label="Lluvia por tramos de 10 días">${s}</svg>`;
}
async function run() {
  const [a, b] = [+$('da').value, +$('db').value], y = +$('yy').value, cut = Math.min(+$('ct').value, maxCut(h, y));
  const [A, B] = await Promise.all([blk(a), blk(b)]);
  const ra = rainOf(A, y), rb = rainOf(B, y), n = Math.min(ra.length, 27), top = Math.ceil(Math.max(...ra, ...rb, ...A.mean_rep, ...B.mean_rep) / 10) * 10;
  const col = (X, r, id) => {
    const tot = r.slice(0, cut).reduce((p, q) => p + q, 0), nor = X.mean_rep.slice(0, cut).reduce((p, q) => p + q, 0), pc = Math.round(100 * (tot - nor) / nor);
    return `<div class="card"><h3>${X.n}</h3><p class="sum">${X.p}</p>${chart(r, X.mean_rep, n, top)}
      <p class="sum">Hasta ${$('ct').selectedOptions[0].text.toLowerCase()}: <b>${Math.round(tot)} mm</b> (normal ${Math.round(nor)} mm, <b>${pc >= 0 ? '+' : ''}${pc}%</b>)</p>
      <h3 style="font-size:1rem;margin:14px 0 6px">Campañas más parecidas en ${X.n}</h3>${aniosParecidos(h, id, y, cut).map(e => `<div class="yl"><span>${lab(e.year)}</span><b>${e.sim}%</b></div>`).join('')}</div>`; };
  const rk = ranking(h, a, y, cut), pos = rk.list.findIndex(e => e.id === b) + 1, sim = rk.list[pos - 1].sim;
  $('out').innerHTML = `<p class="cmpsum">En ${lab(y)}, ${B.n} es el distrito n.º <b>${pos}</b> más parecido a ${A.n} de los ${rk.list.length} (parecido <b>${sim}%</b>).</p><div class="cmpgrid">${col(A, ra, a)}${col(B, rb, b)}</div>
    <p class="fine">Barras naranjas = lluvia de la campaña por tramo de 10 días · línea turquesa = lo normal en ese distrito. ${y === 2026 ? 'La zona oscurecida es lo que aún no ocurre.' : ''}</p>`;
}
(async () => {
  h = await huellas(); D = await (await fetch('distritos_puno.json')).json();
  const o = D.slice().sort((p, q) => p.n.localeCompare(q.n, 'es')).map(d => `<option value="${d.id}">${d.n} · ${d.p}</option>`).join('');
  $('da').innerHTML = o; $('db').innerHTML = o;
  const q = new URLSearchParams(location.search), id = n => D.find(d => d.n === n).id;
  $('da').value = q.get('a') ?? id('Puno'); $('db').value = q.get('b') ?? id('Juliaca');
  $('yy').innerHTML = h.y.slice().reverse().map(y => `<option value="${y}">${lab(y)}</option>`).join('');
  ['da', 'db', 'yy', 'ct'].forEach(i => $(i).onchange = run); run();
})();
