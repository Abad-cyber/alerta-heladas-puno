/** motor.js — cómo busca el motor: demo 2D del VP-Tree + medición real con los módulos del proyecto. */
import { build, knn, resetCounter, getCounter } from './vptree.js';
import * as MV from './mvpt.js';
import * as BK from './bkt.js';
import { huellas, vec } from './huellas.js';
const $ = id => document.getElementById(id), K = 3;
const rnd = s => () => (s = (s * 16807) % 2147483647) / 2147483647;

/* ---------- Demo 2D: VP-Tree con seguimiento de cada distancia calculada ---------- */
const cv = $('cv'), c = cv.getContext('2d'); let P = [], tree = null, q = { x: 300, y: 170 };
const d2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function bt(S) {
  if (!S.length) return null;
  const v = S[Math.floor(Math.random() * S.length)], R = S.filter(p => p !== v);
  if (!R.length) return { v };
  const mu = R.map(p => d2(v, p)).sort((a, b) => a - b)[R.length >> 1];
  return { v, mu, i: bt(R.filter(p => d2(v, p) < mu)), o: bt(R.filter(p => d2(v, p) >= mu)) };
}
function search(n, H, seen, skip) {
  if (!n) return;
  const dq = d2(q, n.v); seen.add(n.v); H.push([dq, n.v]); H.sort((a, b) => a[0] - b[0]); if (H.length > K) H.pop();
  if (n.mu === undefined) return;
  const tau = () => H.length < K ? Infinity : H[K - 1][0];
  const [a, b, near] = dq < n.mu ? [n.i, n.o, true] : [n.o, n.i, false];
  search(a, H, seen, skip);
  if (near ? dq + tau() >= n.mu : dq - tau() <= n.mu) search(b, H, seen, skip); else skip.n += 1;
}
function draw() {
  const H = [], seen = new Set(), skip = { n: 0 }; search(tree, H, seen, skip);
  c.clearRect(0, 0, 600, 340); c.fillStyle = '#15120f'; c.fillRect(0, 0, 600, 340);
  const tau = H[K - 1][0]; c.strokeStyle = '#3FD0C9aa'; c.setLineDash([6, 5]); c.beginPath(); c.arc(q.x, q.y, tau, 0, 7); c.stroke(); c.setLineDash([]);
  P.forEach(p => { const hit = H.some(e => e[1] === p), s = seen.has(p); c.fillStyle = hit ? '#3FD0C9' : s ? '#F2A541' : '#5b5249'; c.beginPath(); c.arc(p.x, p.y, hit ? 6 : s ? 4.5 : 3, 0, 7); c.fill(); });
  H.forEach(e => { c.strokeStyle = '#3FD0C9'; c.beginPath(); c.moveTo(q.x, q.y); c.lineTo(e[1].x, e[1].y); c.stroke(); });
  c.strokeStyle = '#fff'; c.lineWidth = 2; c.beginPath(); c.arc(q.x, q.y, 8, 0, 7); c.stroke(); c.lineWidth = 1;
  $('demoTxt').innerHTML = `Fuerza bruta: <b>${P.length}</b> distancias · VP-Tree: <b>${seen.size}</b> distancias (${Math.round(100 * seen.size / P.length)}%) · ramas completas descartadas: <b>${skip.n}</b>`;
}
function newPts() { const r = rnd(Date.now() % 9973 + 1), n = +$('np').value; P = [];
  for (let i = 0; i < n; i++) { const g = Math.floor(r() * 4), cx = [150, 420, 250, 480][g], cy = [90, 100, 250, 250][g]; P.push({ x: Math.max(8, Math.min(592, cx + (r() - .5) * 190)), y: Math.max(8, Math.min(332, cy + (r() - .5) * 150)) }); }
  tree = bt(P); draw(); }
cv.onmousemove = cv.onclick = e => { const b = cv.getBoundingClientRect(); q = { x: (e.clientX - b.left) * 600 / b.width, y: (e.clientY - b.top) * 340 / b.height }; draw(); };
cv.ontouchmove = e => { e.preventDefault(); cv.onmousemove(e.touches[0]); };
$('np').oninput = newPts; $('re').onclick = newPts; newPts();

/* ---------- Medición real: los módulos del proyecto sobre las huellas de lluvia ---------- */
async function bench() {
  const cut = +$('bc').value; $('bout').innerHTML = '<p class="note">Midiendo…</p>'; await new Promise(r => setTimeout(r, 30));
  const h = await huellas(), X = [];
  for (let d = 0; d < 109; d++) for (const y of h.y) if (!(y === 2026 && cut > h.n26)) X.push(vec(h, d, y, cut));
  const n = X.length, ids = X.map((_, i) => i), Q = Array.from({ length: 60 }, (_, i) => (i * 79) % n), r = rnd(7);
  const ed = (a, b) => Math.hypot(...a.map((v, t) => v - b[t]));
  const ref = Q.map(i => X.map(x => ed(x, X[i])).sort((a, b) => a - b).slice(0, 10));
  const same = (res, j) => res.length === 10 && res.every((e, t) => Math.abs(e[0] - ref[j][t]) < 1e-9);
  const rows = [['Fuerza bruta', n, 100, true, null]];
  const run = (name, tb, fn, getC, rst) => { const t0 = performance.now(); rst(); let ok = true; Q.forEach((i, j) => { if (!same(fn(i), j)) ok = false; });
    const ms = (performance.now() - t0) / Q.length, dc = getC() / Q.length; rows.push([name, dc, 100 * dc / n, ok, ms, tb]); };
  let t0 = performance.now(); const vt = build(ids, X, r), tv = performance.now() - t0;
  run('VP-Tree', tv, i => knn(vt, X, X[i], 10), getCounter, resetCounter);
  t0 = performance.now(); const mt = MV.build(ids, X, r), tm = performance.now() - t0;
  run('MVP-Tree', tm, i => MV.knn(mt, X, X[i], 10), getCounter, resetCounter);
  const S = X.map(BK.toTercile), bk = BK.build(ids, S); BK.resetBktCounter(); let bok = true;
  Q.forEach(i => { const o = BK.range(bk, S, S[i], 1).length, ex = S.filter(s => BK.hamming(S[i], s) <= 1).length; if (o !== ex) bok = false; });
  const bdc = (BK.getBktCounter() - Q.length * n) / Q.length;      // se descuenta la verificación por fuerza bruta
  rows.push(['BKT · otra consulta: campañas que difieren en ≤ 1 tramo', bdc, 100 * bdc / n, bok, null]);
  $('bout').innerHTML = `<p class="note">${n.toLocaleString('es')} campañas-distrito de ${cut} dimensiones · 60 consultas · 10 vecinos</p><table class="t"><tr><th>Estructura</th><th>Distancias por consulta</th><th>% de fuerza bruta</th><th>Resultado exacto</th></tr>` +
    rows.map(w => `<tr><td>${w[0]}</td><td>${Math.round(w[1]).toLocaleString('es')}</td><td><div class="pb"><u style="width:${Math.min(100, w[2])}%"></u></div> ${w[2].toFixed(1)}%</td><td>${w[3] ? '✅ sí' : '⚠️ revisar'}</td></tr>`).join('') + '</table><p class="fine">El BKT responde otra pregunta (consulta por rango sobre cadenas Baja/Normal/Alta), por eso su porcentaje no es directamente comparable con el de los árboles de vecinos más cercanos.</p>';
}
$('go').onclick = bench; bench();
