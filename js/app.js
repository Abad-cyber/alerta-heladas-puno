/**
 * app.js — Lógica principal del demo «Días Gemelos»
 * Alerta local de heladas en Puno mediante búsqueda por similitud en 8D.
 *
 * Vector 8D unificado:
 *   [Tmin, Tmax, RH, WS, SW, P, sin(2π·doy/365.25), cos(2π·doy/365.25)]
 *
 * Importa: vptree.js, hnsw.js, openmeteo.js, mapa.js
 * Carga datos: data/clima_puno.json (fetch)
 */

import { build, knn, dist, resetCounter, getCounter } from './vptree.js';
import { hnsw }                                 from './hnsw.js';
import { consultarClimaHoy, resumenHTML }        from './openmeteo.js';
import { G }                                     from './mapa.js';

/* ═══════════════════════════════════════════════════════════════
   1. CONSTANTES Y ESTADO GLOBAL
   ═══════════════════════════════════════════════════════════════ */

/** Espacio métrico 8D unificado: 6 variables climáticas + 2 componentes estacionales (sin/cos doy) */
export const V = [
  { n: 'Mín. (°C)',          min: -15, max: 15,  st: .1, w: 4 },
  { n: 'Máx. (°C)',          min: 0,   max: 30,  st: .1, w: 1 },
  { n: 'Humedad (%)',        min: 0,   max: 100, st: 1,  w: 2 },
  { n: 'Viento (m/s)',       min: 0,   max: 14,  st: .1, w: 1 },
  { n: 'Radiación (MJ/m²)',  min: 0,   max: 35,  st: .1, w: 1 },
  { n: 'Lluvia (mm)',        min: 0,   max: 40,  st: .1, w: 0 },
  { n: 'Estación (sen)',     min: -1,  max: 1,   st: .05, w: 2, ro: true },
  { n: 'Estación (cos)',     min: -1,  max: 1,   st: .05, w: 1, ro: true }
];

const FEAT = [
  ['Puno',       'Puno',       'Puno',      3],
  ['Juliaca',    'San Román',  'Juliaca',   1],
  ['Azángaro',   'Azángaro',   'Azángaro', -1],
  ['Ayaviri',    'Melgar',     'Ayaviri',  -2],
  ['Macusani',   'Carabaya',   'Macusani', -5],
  ['Santa Rosa', 'El Collao',  'Mazocruz', -6]
];

/** Colores del semáforo de riesgo (0=bajo … 5=alto) */
const RC = [
  'rgba(111,199,122,.38)',
  'rgba(111,199,122,.55)',
  'rgba(242,165,65,.55)',
  'rgba(242,165,65,.75)',
  'rgba(217,85,63,.8)',
  'rgba(217,85,63,1)'
];

/* Estado mutable */
let REAL        = null;                 // JSON climático cargado
let T0          = 0;                    // timestamp del primer día (UTC ms)
let W           = V.map(v => v.w);      // pesos actuales (mutables)
let q           = [];                   // vector de consulta actual (8D)
let idx         = 0;                    // índice del día actual en la serie
let cur         = 0;                    // índice del distrito actual
let fi          = [];                   // índices de distritos destacados
let liveDate    = null;                 // fecha ISO si la consulta actual viene de Open-Meteo

/* Cachés para evitar recalcular */
const SC = {};   // series 8D por celda
const IX = {};   // índices VP-tree por clave de celda
const RK = {};   // riesgo calculado por (clave|idx)
const VL = {};   // validación retrospectiva por clave

/* ═══════════════════════════════════════════════════════════════
   2. UTILIDADES Y CODIFICACIÓN ESTACIONAL 8D
   ═══════════════════════════════════════════════════════════════ */

const $ = id => document.getElementById(id);

/** LCG / xorshift32 (semilla determinista para reproducibilidad) */
function rng(s) {
  return () => {
    s |= 0;
    s = s + 0x6D2B79F5 | 0;
    let t = Math.imul(s ^ s >>> 15, 1 | s);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/** Clave de celda climática para un distrito */
const key = id => REAL.dc[id];

/** Fecha ISO del día i */
const dt = i => new Date(T0 + i * 864e5).toISOString().slice(0, 10);

/** Formato dd/mm/aaaa */
const fmtISO = iso => iso.split('-').reverse().join('/');
const dfmt   = i   => fmtISO(dt(i));

/** Día del año (1..366) y codificación cíclica [sin, cos] para una fecha ISO o timestamp */
function seasonalEncoding(ms) {
  const d   = new Date(ms);
  const jan1 = Date.UTC(d.getUTCFullYear(), 0, 1);
  const doy  = Math.floor((ms - jan1) / 864e5) + 1;
  const ang  = 2 * Math.PI * doy / 365.25;
  return [Math.sin(ang), Math.cos(ang)];
}

/** Regla de helada: T_min del día SIGUIENTE ≤ 0 °C */
const fr = (A, i) => A[i + 1].v[0] <= 0;

/** Normaliza vector 8D con media, desviación estándar y pesos */
const nm = (v, m, s) => v.map((x, i) => (x - m[i]) / s[i] * Math.sqrt(W[i]));

/**
 * Serializa la serie de una celda a vectores 8D.
 * Si el JSON trae 6 variables climáticas, calcula automáticamente sin(doy) y cos(doy).
 */
function ser(k) {
  if (SC[k]) return SC[k];
  const raw = REAL.cells[k].v;
  const n   = raw[0].length;
  const has8 = raw.length >= 8;

  return SC[k] = Array.from({ length: n }, (_, i) => {
    const base = raw.slice(0, 6).map(a => a[i]);
    if (has8) {
      return { v: [...base, raw[6][i], raw[7][i]] };
    }
    const [sn, cs] = seasonalEncoding(T0 + i * 864e5);
    return { v: [...base, sn, cs] };
  });
}

/* ═══════════════════════════════════════════════════════════════
   3. ÍNDICE POR CELDA (VP-TREE 8D)
   ═══════════════════════════════════════════════════════════════ */

function ix(k) {
  if (IX[k]) return IX[k];
  const A    = ser(k);
  const n    = A.length;
  const mean = V.map((_, i) => A.reduce((s, a) => s + a.v[i], 0) / n);
  const sd   = V.map((_, i) =>
    Math.sqrt(A.reduce((s, a) => s + (a.v[i] - mean[i]) ** 2, 0) / n) || 1
  );
  const N    = A.map(a => nm(a.v, mean, sd));
  return IX[k] = { A, n, mean, sd, N, tree: build(A.map((_, i) => i), N, rng(7)) };
}

/* ═══════════════════════════════════════════════════════════════
   4. BÚSQUEDA DE GEMELOS Y RIESGO
   ═══════════════════════════════════════════════════════════════ */

/**
 * Top 5 gemelos en el pasado.
 * Si exclIdx >= 0, excluye la ventana ±7 días alrededor de exclIdx (evita autocorrelación temporal).
 * Si la consulta es en tiempo real (exclIdx < 0), evalúa todo el histórico con día siguiente.
 */
const gem = (x, qn, exclIdx) =>
  knn(x.tree, x.N, qn, 22)
    .filter(h => h[1] < x.n - 1 && (exclIdx < 0 || Math.abs(h[1] - exclIdx) > 7))
    .slice(0, 5);

/** Número de gemelos que terminaron en helada (para mapa de riesgo) */
function risk(k) {
  const c = k + '|' + idx;
  if (RK[c] == null) {
    const x = ix(k);
    RK[c] = gem(x, x.N[idx], idx).filter(h => fr(x.A, h[1])).length;
  }
  return RK[c];
}

/** Recalcula riesgo para todos los distritos y colorea el mapa */
function riskAll() {
  G.dist.forEach((_, j) => {
    const el = svg.querySelector(`.d[data-i="${j}"]`);
    if (el) el.style.fill = RC[risk(key(j))];
  });
}

/** Invalida cachés y recalcula todo */
function reindex() {
  Object.keys(IX).forEach(k => delete IX[k]);
  Object.keys(RK).forEach(k => delete RK[k]);
  Object.keys(VL).forEach(k => delete VL[k]);
  riskAll();
  validar();
}

/* ═══════════════════════════════════════════════════════════════
   5. MAPA SVG
   ═══════════════════════════════════════════════════════════════ */

const svg = $('map');
let vb    = { x: 0, y: 0, w: G.W, h: G.H };

const pj = (lon, lat) => [
  (lon - G.lon0) * G.K * G.S + G.M,
  (G.lat1 - lat) * G.S + G.M
];

function buildMap() {
  let h = `<g>${G.nb.map(n => `<path class="nb" d="${n.d}"/>`).join('')}</g>`;
  h += G.nb.map(n => `<text class="nl" x="${n.x}" y="${n.y}">${n.n.toUpperCase()}</text>`).join('');
  h += `<path class="lk" d="${G.lake}"/>`;
  h += `<g id="ds">${G.dist.map(d =>
    d.d
      ? `<path class="d" data-i="${d.id}" d="${d.d}"/>`
      : `<circle class="d" data-i="${d.id}" cx="${d.x}" cy="${d.y}" r="5"/>`
  ).join('')}</g>`;
  h += `<path class="pv" d="${G.prov}"/><path class="dp" d="${G.dep}"/><g class="gl">`;

  for (let lo = -71.5; lo <= -68.5; lo += .5) {
    const x = pj(lo, 0)[0];
    h += `<line class="gr" x1="${x}" x2="${x}" y1="0" y2="${G.H}"/>` +
         `<text x="${x + 3}" y="14">${Math.abs(lo).toFixed(1)}°O</text>`;
  }
  for (let la = -17.5; la <= -12.5; la += .5) {
    const y = pj(0, la)[1];
    h += `<line class="gr" x1="0" x2="${G.W}" y1="${y}" y2="${y}"/>` +
         `<text x="4" y="${y - 4}">${Math.abs(la).toFixed(1)}°S</text>`;
  }
  h += '</g>';
  h += G.dist.map(d => `<text class="dl" x="${d.x}" y="${d.y}">${d.n}</text>`).join('');
  h += G.plab.map(p => `<text class="pl" x="${p.x}" y="${p.y}">${p.n}</text>`).join('');

  const km = 50, kpx = km / 111 * G.S, bx = G.W - kpx - 30, by = G.H - 30;
  h += `<g class="gl" style="pointer-events:none">` +
       `<path d="M${bx},${by}h${kpx}M${bx},${by - 5}v10M${bx + kpx},${by - 5}v10" stroke="#d8cbb9" stroke-width="1.5" fill="none"/>` +
       `<text x="${bx}" y="${by - 9}" style="fill:#d8cbb9">${km} km</text>` +
       `<path d="M${G.W - 34},${by - 60}l7,20h-14z" fill="#d8cbb9"/>` +
       `<text x="${G.W - 40}" y="${by - 66}" style="fill:#d8cbb9">N</text></g>`;
  h += '<g class="sel" id="sel"><circle class="ring"/><circle class="pt" r="5"/><text></text></g>';

  svg.innerHTML = h;
}

function view() {
  svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
  svg.style.setProperty('--fs', (12 * vb.w / svg.clientWidth).toFixed(2));
  svg.classList.toggle('z', vb.w < G.W / 2.2);
}

function zoom(f, cx, cy) {
  const nw = Math.min(G.W, Math.max(G.W / 12, vb.w * f));
  const k  = nw / vb.w;
  const nh = vb.h * k;
  vb = { x: cx - (cx - vb.x) * k, y: cy - (cy - vb.y) * k, w: nw, h: nh };
  clamp();
  view();
}

function clamp() {
  vb.x = Math.min(Math.max(vb.x, 0), G.W - vb.w);
  vb.y = Math.min(Math.max(vb.y, 0), G.H - vb.h);
}

const pt = e => {
  const r = svg.getBoundingClientRect();
  return [vb.x + (e.clientX - r.left) / r.width * vb.w,
          vb.y + (e.clientY - r.top)  / r.height * vb.h];
};

function setupMapEvents() {
  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const [p, q2] = pt(e);
    zoom(e.deltaY < 0 ? .8 : 1.25, p, q2);
  }, { passive: false });

  $('zi').onclick = () => zoom(.7,  vb.x + vb.w / 2, vb.y + vb.h / 2);
  $('zo').onclick = () => zoom(1.4, vb.x + vb.w / 2, vb.y + vb.h / 2);
  $('zr').onclick = () => { vb = { x: 0, y: 0, w: G.W, h: G.H }; view(); };

  let drag = null;
  svg.onpointerdown = e => { drag = { x: e.clientX, y: e.clientY, vx: vb.x, vy: vb.y, m: 0 }; };
  svg.onpointermove = e => {
    if (drag && e.buttons) {
      const r  = svg.getBoundingClientRect();
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.m   = Math.max(drag.m, Math.abs(dx) + Math.abs(dy));
      if (drag.m > 4) { vb.x = drag.vx - dx / r.width * vb.w; vb.y = drag.vy - dy / r.height * vb.h; clamp(); view(); }
    }
    const d   = e.target.closest && e.target.closest('.d');
    const tip = $('tip');
    if (d && !(drag && drag.m > 4)) {
      const g = G.dist[+d.dataset.i], r2 = svg.parentNode.getBoundingClientRect();
      tip.innerHTML     = `${g.n} <i>· ${g.p}</i>`;
      tip.style.display = 'block';
      tip.style.left    = Math.min(e.clientX - r2.left + 12, r2.width - 150) + 'px';
      tip.style.top     = (e.clientY - r2.top + 12) + 'px';
    } else { tip.style.display = 'none'; }
  };
  svg.onpointerleave = () => $('tip').style.display = 'none';
  svg.onclick = e => {
    const d = e.target.closest('.d');
    if (d && !(drag && drag.m > 4)) { cur = +d.dataset.i; load(); }
  };
  window.addEventListener('resize', view);
}

/* ═══════════════════════════════════════════════════════════════
   6. INTERFAZ DE USUARIO
   ═══════════════════════════════════════════════════════════════ */

function mark() {
  document.querySelectorAll('.d.on').forEach(n => n.classList.remove('on'));
  const d  = G.dist[cur];
  const el = svg.querySelector(`.d[data-i="${cur}"]`);
  if (el) el.classList.add('on');
  const s = $('sel');
  s.querySelectorAll('circle').forEach(c => { c.setAttribute('cx', d.x); c.setAttribute('cy', d.y); });
  const t = s.querySelector('text');
  t.setAttribute('x', d.x + 10);
  t.setAttribute('y', d.y - 10);
  t.textContent = d.n;
  $('mn').textContent = d.n;
  $('ms').textContent = `Provincia de ${d.p} · ${Math.abs(d.lat).toFixed(3)}° S, ${Math.abs(d.lon).toFixed(3)}° O`;
  $('sd').value = cur;
  const ref = REAL && REAL.ref && REAL.ref[cur];
  if (ref) $('ms').textContent += ` · clima de ${ref}`;
  document.querySelectorAll('#chips button').forEach((b, i) => b.classList.toggle('on', fi[i] === cur));
}

function setSrc() {
  const n  = ix(key(cur)).n;
  const el = $('src');
  el.className   = 'srcb ok';
  el.textContent = `Datos reales · ${REAL.fuente} · ${dfmt(0)} a ${dfmt(n - 1)} · ${REAL.cells.length} celdas → ${G.dist.length} distritos · Vector 8D`;
}

function ctl() {
  $('ctl').innerHTML = V.map((v, i) =>
    `<div class="row">
      <span>${v.n}</span>
      <span>
        ${v.ro
          ? `<small>auto por fecha</small> <output id="o${i}">${(+q[i]).toFixed(2)}</output>`
          : `<input type="range" aria-label="${v.n}" min="${v.min}" max="${v.max}" step="${v.st}" value="${q[i]}" data-q="${i}"><output id="o${i}">${(+q[i]).toFixed(1)}</output>`
        }
      </span>
      <span>
        <input type="range" aria-label="Peso ${v.n}" min="0" max="5" step=".5" value="${W[i]}" data-w="${i}">
        <output id="p${i}">${W[i]}</output>
      </span>
    </div>`
  ).join('');

  document.querySelectorAll('[data-q]').forEach(e =>
    e.oninput = () => {
      liveDate = null;
      q[e.dataset.q] = +e.value;
      $('o' + e.dataset.q).textContent = (+e.value).toFixed(1);
      search();
    }
  );
  document.querySelectorAll('[data-w]').forEach(e =>
    e.oninput = () => {
      W[e.dataset.w] = +e.value;
      $('p' + e.dataset.w).textContent = e.value;
      reindex();
      search();
    }
  );
}

function setIdx(i) {
  const x  = ix(key(cur));
  idx      = Math.max(0, Math.min(x.n - 1, i));
  liveDate = null;
  $('dd').value = dt(idx);
  q = x.A[idx].v.slice();
  ctl();
  search();
  riskAll();
}

function load() {
  const x = ix(key(cur));
  $('dd').min = dt(0);
  $('dd').max = dt(x.n - 1);
  if (idx >= x.n) idx = x.n - 1;
  liveDate = null;
  q = x.A[idx].v.slice();
  $('dd').value = dt(idx);
  const lp = $('live-panel');
  if (lp) lp.style.display = 'none';
  mark();
  setSrc();
  ctl();
  search();
  riskAll();
  validar();
}

/* ═══════════════════════════════════════════════════════════════
   7. BÚSQUEDA Y SEMÁFORO
   ═══════════════════════════════════════════════════════════════ */

function search() {
  const x   = ix(key(cur));
  const { A, n, mean, sd } = x;
  const qn  = nm(q, mean, sd);
  const ex  = liveDate ? -1 : idx;

  resetCounter();
  const t0  = performance.now();
  const H   = gem(x, qn, ex);
  const ms  = performance.now() - t0;
  const cv  = getCounter();

  $('tw').innerHTML = H.map(([d, i]) => {
    const f = fr(A, i);
    return `<tr>
      <td>${dfmt(i)}</td>
      <td>${Math.round(100 * Math.exp(-d / Math.sqrt(W.reduce((a, b) => a + b, 0) || 1)))}%</td>
      <td>${A[i + 1].v[0].toFixed(1)} °C</td>
      <td><span class="tag${f ? '' : ' no'}">${f ? 'helada' : 'sin helada'}</span></td>
    </tr>`;
  }).join('');

  const k = H.filter(([d, i]) => fr(A, i)).length;
  $('lamp').className  = 'lamp' + (k >= 4 ? ' r' : k >= 2 ? ' a' : '');
  $('stt').textContent = (k >= 4 ? 'Riesgo alto' : k >= 2 ? 'Riesgo medio' : 'Riesgo bajo') + ' · ' + G.dist[cur].n;
  const fechaLabel     = liveDate ? `${fmtISO(liveDate)} (en vivo Open-Meteo)` : dfmt(idx);
  $('why').textContent = `${k} de ${H.length} días parecidos (de otras fechas) terminaron en helada. Día consultado: ${fechaLabel}.`;

  $('mv').textContent = cv.toLocaleString('es');
  $('mb').textContent = n.toLocaleString('es');
  $('mt').textContent = ms.toFixed(2);
  $('ns').textContent = `Serie de ${n.toLocaleString('es')} días reales en 8D. El VP-tree evitó ${Math.round(100 * (1 - cv / n))}% de las comparaciones.`;
}

/* ═══════════════════════════════════════════════════════════════
   8. VALIDACIÓN METEOROLÓGICA (POD / FAR / CSI / HSS)
   ═══════════════════════════════════════════════════════════════ */

function validar() {
  const k = key(cur);
  if (VL[k]) { showV(VL[k]); return; }
  $('vo').textContent = 'Calculando validación retrospectiva…';
  setTimeout(() => {
    const x        = ix(k);
    const { A, n } = x;
    const c        = { g: [0, 0, 0, 0], p: [0, 0, 0, 0] };

    for (let i = 0; i < n - 1; i++) {
      const act = A[i + 1].v[0] <= 0;
      const pg  = gem(x, x.N[i], i).filter(h => fr(A, h[1])).length >= 3;
      const pp  = A[i].v[0] <= 0;

      for (const [m, p] of [['g', pg], ['p', pp]]) {
        c[m][act ? (p ? 0 : 1) : (p ? 2 : 3)]++; // [TP, FN, FP, TN]
      }
    }

    VL[k] = { c, pos: (c.g[0] + c.g[1]) / (n - 1), n: n - 1 };
    showV(VL[k]);
  }, 20);
}

function showV(r) {
  if (r.pos === 0) {
    $('vo').innerHTML = `<p class="note">En este distrito no hubo noches con mínima ≤ 0 °C en la serie de NASA POWER
      (la malla promedia ~50 km y suaviza extremos). Usa <code>scripts/descargar_era5_land.py</code> (ERA5-Land 0.1°) o estaciones SENAMHI.</p>`;
    return;
  }

  function metricas([TP, FN, FP, TN]) {
    const N   = TP + FN + FP + TN;
    const POD = (TP + FN) ? TP / (TP + FN) : null;
    const FAR = (TP + FP) ? FP / (TP + FP) : null;
    const CSI = (TP + FP + FN) ? TP / (TP + FP + FN) : null;
    const PRE = (TP + FP) ? TP / (TP + FP) : null;
    const ACC = (TP + TN) / N;
    const ch  = ((TP + FN) * (TP + FP) + (TN + FN) * (TN + FP)) / (N * N);
    const HSS = ch < 1 ? (ACC - ch) / (1 - ch) : null;
    return { TP, FN, FP, TN, POD, FAR, CSI, PRE, ACC, HSS };
  }

  const mg  = metricas(r.c.g);
  const mp  = metricas(r.c.p);
  const pct = v => v === null ? '–' : (v * 100).toFixed(1) + '%';

  const mejora = mg.CSI !== null && mp.CSI !== null
    ? (mg.CSI >= mp.CSI
        ? `✅ Días Gemelos supera a Persistencia en CSI: <b>${pct(mg.CSI)}</b> vs ${pct(mp.CSI)}`
        : `ℹ️ Persistencia obtiene CSI ${pct(mp.CSI)} vs ${pct(mg.CSI)} en este período`)
    : '';

  $('vo').innerHTML = `
    <p class="note" style="margin:0 0 8px">
      ${(r.pos * 100).toFixed(1)}% de las ${r.n} noches terminaron en helada.
      Validación retrospectiva (ventana de exclusión ±7 días contra fuga temporal).
    </p>

    <div class="valmet">
      <div>
        <b class="${(mg.POD ?? 0) >= .6 ? 'good' : 'bad'}">${pct(mg.POD)}</b>
        <span>POD (detecta heladas)</span>
      </div>
      <div>
        <b class="${(mg.FAR ?? 1) <= .3 ? 'good' : 'bad'}">${pct(mg.FAR)}</b>
        <span>FAR (falsas alarmas)</span>
      </div>
      <div>
        <b class="${(mg.CSI ?? 0) >= .4 ? 'good' : 'bad'}">${pct(mg.CSI)}</b>
        <span>CSI (Threat Score)</span>
      </div>
      <div>
        <b>${pct(mg.HSS)}</b>
        <span>HSS (Heidke Skill)</span>
      </div>
    </div>

    <table>
      <thead>
        <tr><th>Método</th><th>POD ↑</th><th>FAR ↓</th><th>CSI ↑</th><th>Precisión</th><th>Exactitud</th></tr>
      </thead>
      <tbody>
        <tr>
          <td><b>Días Gemelos</b> (≥3/5)</td>
          <td>${pct(mg.POD)}</td>
          <td>${pct(mg.FAR)}</td>
          <td style="color:var(--tq);font-weight:700">${pct(mg.CSI)}</td>
          <td>${pct(mg.PRE)}</td>
          <td>${pct(mg.ACC)}</td>
        </tr>
        <tr>
          <td>Persistencia (hoy ≤0 °C)</td>
          <td>${pct(mp.POD)}</td>
          <td>${pct(mp.FAR)}</td>
          <td>${pct(mp.CSI)}</td>
          <td>${pct(mp.PRE)}</td>
          <td>${pct(mp.ACC)}</td>
        </tr>
      </tbody>
    </table>

    <p class="note" style="margin-top:8px">
      Matriz de confusión (Días Gemelos): TP=${mg.TP}, FN=${mg.FN}, FP=${mg.FP}, TN=${mg.TN}.
    </p>
    ${mejora ? `<p class="note" style="margin-top:4px">${mejora}</p>` : ''}
    <p class="note" style="margin-top:4px">
      <b>POD</b> = TP/(TP+FN) · <b>FAR</b> = FP/(TP+FP) · <b>CSI</b> = TP/(TP+FP+FN) · <b>HSS</b> = Skill vs azar.
    </p>
  `;
}

/* ═══════════════════════════════════════════════════════════════
   9. BENCHMARK EN NAVEGADOR
   ═══════════════════════════════════════════════════════════════ */

function topk(N, qv, k) {
  const H = [];
  for (let i = 0; i < N.length; i++) {
    const d = dist(qv, N[i]);
    if (H.length < k || d < H[H.length - 1][0]) {
      H.push([d, i]);
      H.sort((a, b) => a[0] - b[0]);
      if (H.length > k) H.pop();
    }
  }
  return H;
}

function bench() {
  const x = ix(key(cur));
  const { N, n, A, mean, sd } = x;
  const Q = Array.from({ length: 150 }, (_, i) => Math.floor(rng(i + 11)() * n));

  const tm = f => {
    resetCounter();
    const t = performance.now();
    const o = Q.map(f);
    return [(performance.now() - t) / Q.length, getCounter() / Q.length, o];
  };

  const b = tm(i => topk(N, N[i], 6));
  const v = tm(i => knn(x.tree, N, N[i], 6));

  let t = performance.now();
  build(N.map((_, i) => i), N, rng(7));
  const vb2 = performance.now() - t;

  t = performance.now();
  const hn = hnsw(N);
  const hb = performance.now() - t;
  const h  = tm(i => hn.search(N[i], 6, 40));

  const rec = h[2].reduce((s, H, j) =>
    s + H.filter(e => b[2][j].some(f => f[1] === e[1])).length, 0
  ) / (Q.length * 6);

  const rows = [
    ['Fuerza bruta', b, 1,   0],
    ['VP-tree',      v, 1,   vb2],
    ['HNSW propio',  h, rec, hb]
  ];

  let o = `<table>
    <thead><tr><th>Método</th><th>ms/consulta</th><th>distancias</th><th>recall@6</th><th>construcción</th></tr></thead>
    <tbody>${rows.map(r =>
      `<tr><td>${r[0]}</td><td>${r[1][0].toFixed(3)}</td><td>${Math.round(r[1][1]).toLocaleString('es')}</td><td>${(r[2] * 100).toFixed(1)}%</td><td>${r[3] ? Math.round(r[3]) + ' ms' : '–'}</td></tr>`
    ).join('')}</tbody></table>`;

  o += '<h2 style="margin-top:14px">Maldición de la dimensionalidad (VP-tree)</h2>';
  for (let d = 1; d <= V.length; d++) {
    const Z = A.map(a => a.v.slice(0, d).map((y, j) => (y - mean[j]) / sd[j]));
    const T = build(Z.map((_, i) => i), Z, rng(7));
    resetCounter();
    for (let j = 0; j < 60; j++) knn(T, Z, Z[Q[j]], 6);
    const p = 100 * getCounter() / 60 / n;
    o += `<div class="dm"><span>${d} dim${d > 1 ? 's' : ''}</span>` +
         `<i style="width:${Math.max(2, p)}%"></i><b>${p.toFixed(1)}% de los días examinados</b></div>`;
  }

  $('bo').innerHTML = o;
}

/* ═══════════════════════════════════════════════════════════════
   10. OPEN-METEO — CONSULTA EN TIEMPO REAL
   ═══════════════════════════════════════════════════════════════ */

async function queryLiveClimate() {
  const d     = G.dist[cur];
  const panel = $('live-panel');
  panel.style.display = 'block';
  panel.className     = '';
  panel.textContent   = '⚡ Consultando Open-Meteo para ' + d.n + '…';

  try {
    const result = await consultarClimaHoy(d.lat, d.lon);
    panel.innerHTML = resumenHTML(result, V.map(v => v.n));

    const vals = result.hoy;
    if (vals.some(v => v === null)) {
      const warn = document.createElement('p');
      warn.className = 'note';
      warn.textContent = 'Algunos campos aún no tienen lectura final para hoy.';
      panel.appendChild(warn);
      return;
    }

    // Aplicar automáticamente el vector 8D de HOY como consulta
    const [sn, cs] = seasonalEncoding(Date.parse(result.fecha));
    liveDate = result.fecha;
    q        = [...vals, sn, cs];
    ctl();
    search();

    const ok = document.createElement('p');
    ok.className   = 'note';
    ok.style.color = 'var(--tq)';
    ok.textContent = '✅ Semáforo actualizado con el clima real de hoy.';
    panel.appendChild(ok);
  } catch (err) {
    panel.className   = 'error';
    panel.textContent = `Error al consultar Open-Meteo: ${err.message}`;
  }
}

/* ═══════════════════════════════════════════════════════════════
   11. INICIALIZACIÓN
   ═══════════════════════════════════════════════════════════════ */

async function init() {
  G.dist.forEach((d, i) => { d.tb = -5 + 7 * rng(i * 31 + 1)(); d.id = i; });
  fi = FEAT.map(f => {
    const d = G.dist.find(x => x.n === f[0] && x.p === f[1]);
    d.tb = f[3];
    return d.id;
  });

  // Chips rápidos de ciudades clave
  const chipsEl = $('chips');
  if (chipsEl) {
    chipsEl.innerHTML = FEAT.map((f, i) =>
      `<button type="button" data-fi="${fi[i]}">${f[2]}</button>`
    ).join('');
    chipsEl.querySelectorAll('button').forEach(btn => {
      btn.onclick = () => { cur = +btn.dataset.fi; load(); };
    });
  }

  buildMap();
  setupMapEvents();
  view();

  const pv = {};
  G.dist.forEach(d => (pv[d.p] = pv[d.p] || []).push(d));
  $('sd').innerHTML = Object.keys(pv).sort().map(p =>
    `<optgroup label="${p}">${pv[p].sort((a, b) => a.n.localeCompare(b.n)).map(d =>
      `<option value="${d.id}">${d.n}</option>`
    ).join('')}</optgroup>`
  ).join('');

  try {
    const r = await fetch('data/clima_puno.json');
    if (!r.ok) throw new Error('fetch failed');
    REAL = await r.json();
  } catch {
    try {
      const r = await fetch('clima_puno.json');
      if (!r.ok) throw new Error('fetch failed');
      REAL = await r.json();
    } catch {
      $('src').className   = 'srcb sim';
      $('src').textContent = '⚠️ No se pudo cargar data/clima_puno.json. Abre con servidor local (python -m http.server) o GitHub Pages.';
      return;
    }
  }

  T0  = Date.parse(REAL.start);
  cur = fi[0];
  idx = ix(key(cur)).n - 1;

  $('sd').onchange = e => { cur = +e.target.value; load(); };
  $('dd').onchange = e => {
    const ms = Date.parse(e.target.value);
    if (!Number.isFinite(ms)) return;
    setIdx(Math.round((ms - T0) / 864e5));
  };
  $('b1').onclick  = () => setIdx(ix(key(cur)).n - 1);
  $('b2').onclick  = () => {
    const { A, n } = ix(key(cur));
    let b = 0;
    for (let i = 1; i < n - 1; i++) if (A[i].v[0] < A[b].v[0]) b = i;
    setIdx(b);
  };
  $('rst').onclick      = () => { const x = ix(key(cur)); liveDate = null; q = x.A[idx].v.slice(); ctl(); search(); };
  $('bb').onclick       = () => { $('bo').textContent = 'Midiendo…'; setTimeout(bench, 30); };
  $('live-btn').onclick = queryLiveClimate;

  $('fl').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      if (!j.cells || !j.dc || j.dc.length !== G.dist.length || j.cells[0].v.length < 6) throw 0;
      REAL = j;
      T0   = Date.parse(j.start);
      Object.keys(SC).forEach(k => delete SC[k]);
      Object.keys(IX).forEach(k => delete IX[k]);
      Object.keys(RK).forEach(k => delete RK[k]);
      Object.keys(VL).forEach(k => delete VL[k]);
      $('bo').innerHTML = '';
      idx = ix(key(cur)).n - 1;
      load();
    } catch {
      alert(`Archivo inválido: se esperan ${G.dist.length} distritos y al menos 6 variables climáticas.`);
    }
  };

  load();
}

document.addEventListener('DOMContentLoaded', init);
