/**
 * app.js — Lógica principal de «Campañas Gemelas Puno»
 * Web estática sin servidor ni API en vivo:
 *   - Carga mapa de utilidad (data/utilidad_puno.json)
 *   - Carga diferida de bloques int8 por distrito (data/bloques/d_<id>.json)
 *   - Fallback sin conexión con js/offline_sample.js
 *   - Búsqueda con VP-Tree exacto y HNSW en JS (máximo 1 vecino por año)
 *   - Control de confianza de 3 condiciones ("Sin señal útil" si falla alguna)
 */

import { build, knn, dist, resetCounter, getCounter } from './vptree.js';
import { renderZona } from './zona.js';
import { nasaTpl } from './nasa.js';
import { renderHermanos } from './huellas.js';
import { build as buildMvpt, knn as knnMvpt } from './mvpt.js';
import { build as buildBkt, range as rangeBkt, toTercile, hamming, resetBktCounter, getBktCounter } from './bkt.js';
import { hnsw }                                       from './hnsw.js';
import { G }                                          from './mapa.js';
import { dekLabel, renderDecadalChart, renderProbBars } from './graficos.js';
import { OFFLINE_BLOCK }                              from './offline_sample.js';

/* ═══════════════════════════════════════════════════════════════
   1. CONFIGURACIÓN Y ESTADO
   ═══════════════════════════════════════════════════════════════ */

const TOP_M_YEARS = 15;
const MIN_ANALOGS = 10;
const TERCIL_NAMES = ['Menos lluvia', 'Normal', 'Más lluvia'];
const TERCIL_CLS   = ['bajo', 'normal', 'alto'];

function friendlyCutName(cut) {
  const mesMap = ['septiembre', 'octubre', 'noviembre', 'diciembre', 'enero', 'febrero', 'marzo'];
  const mIdx = Math.floor((cut - 1) / 3);
  const dIdx = (cut - 1) % 3;
  const parte = dIdx === 0 ? 'Inicios de' : (dIdx === 1 ? 'Mediados de' : 'Fines de');
  return `${parte} ${mesMap[mIdx] || 'campaña'}`;
}

function friendlyEnso(roni) {
  if (roni == null) return 'Sin dato';
  if (roni >= 1.5)  return 'El Niño fuerte';
  if (roni >= 0.5)  return 'El Niño';
  if (roni <= -1.5) return 'La Niña fuerte';
  if (roni <= -0.5) return 'La Niña';
  return 'Año normal';
}

function renderTodayBanner(latestDekCount = 9) {
  const now = new Date();
  const fechaHoy = now.toLocaleDateString('es-PE', { day: 'numeric', month: 'long', year: 'numeric' });
  const m = now.getMonth() + 1; // 1..12
  let epoca = '';
  if (m >= 9 && m <= 11) {
    epoca = 'Inicio de lluvias y siembra (sep–nov)';
  } else if (m === 12 || m <= 2) {
    epoca = 'Temporada principal de lluvias · crecimiento y floración (dic–feb)';
  } else if (m >= 3 && m <= 5) {
    epoca = 'Cierre de lluvias y cosecha (mar–may)';
  } else {
    epoca = 'Época seca y heladas (jun–ago · entre campañas)';
  }
  const el = $('today-banner');
  if (el) {
    el.innerHTML =
      `📅 <b>Hoy: ${fechaHoy}</b> · Época actual en Puno: <b>${epoca}</b>.<br>` +
      `<small style="color:var(--mut)">Último tramo completo disponible en la campaña 2026–27: <b>${friendlyCutName(latestDekCount)}</b> (${latestDekCount * 10} días desde el 1 de septiembre).</small>`;
  }
}

const $ = id => document.getElementById(id);

let UTIL_DATA   = null;      // data/utilidad_puno.json
let VAL_DATA = null, REG_DATA = null;   // validación honesta y registro prospectivo 2026-27
const ALPHA_GEMELAS = 0.25;           // probabilidad publicada = 25 % años parecidos + 75 % tasa base (ver scripts/07_validacion_honesta.py)
let PRELIM_DATA = null;      // data/prelim_vs_final.json
let BENCH_DATA  = null;      // data/benchmark_campanas.json
let curDist     = 0;         // id de distrito actual
let curYear     = 2026;      // año de campaña consultado (1981..2025 o 2026)
let curCut      = 9;         // dimensión/corte actual (3..21; en 2026 máx 9)
let mapMode     = '2026';    // 'util' | '2026'
let baseMode    = 'osm';     // 'osm' | 'sat' | 'svg'
let offlineMode = false;
let lMap        = null;
let lLayers     = [];
let lTiles      = {};

function cropStageGuide(cut) {
  if (cut <= 6) {
    return {
      etapa: 'Preparación del suelo e inicio de siembra (Sep–Oct)',
      foco: 'Verifica si las barras amarillas ya alcanzan el promedio normal (línea blanca) antes de sembrar temprano.',
      items: [
        'Si la tendencia de los próximos 2 meses marca <b>Menos lluvia</b>, conviene esperar humedad segura o priorizar parcelas con mejor retención.',
        'Revisa cuántos días seguidos duraron las <b>pausas secas</b> en los años parecidos.'
      ]
    };
  }
  if (cut <= 12) {
    return {
      etapa: 'Siembra tardía, emergencia y brotación (Nov–Dic)',
      foco: 'Etapa clave de nacimiento del cultivo: una pausa seca larga aquí frena el crecimiento inicial.',
      items: [
        'Mira la <b>pausa seca máxima</b> en los años parecidos: si supera 20–30 días, planifica riego de apoyo o cultivos tolerantes.',
        'Compara las barras del gráfico con el promedio normal para ver si llovió por encima o por debajo.'
      ]
    };
  }
  if (cut <= 18) {
    return {
      etapa: 'Floración, tuberización y llenado de grano (Ene–Feb)',
      foco: 'Momento más sensible del ciclo agrícola en Puno; el déficit aquí afecta directamente el rendimiento.',
      items: [
        'Compara el porcentaje de <b>Menos lluvia</b> frente a lo habitual en esta época.',
        'Si marca <b>Más lluvia</b>, vigila drenaje en zonas planas para evitar anegamiento.'
      ]
    };
  }
  return {
    etapa: 'Maduración y preparación de cosecha (Marzo)',
    foco: 'Define si conviene cosechar temprano o cuidar el secado del grano/tubérculo.',
    items: [
      'Si predominan años con <b>Más lluvia</b> hacia abril–mayo, anticipa el drenaje y secado.',
      'Usa los años gemelos conocidos (ej. 1982–83 o 2015–16) como referencia práctica de campo.'
    ]
  };
}

const BLOCK_CACHE = {};      // caché en memoria de bloques int8 descargados
const INDEX_CACHE = {};      // caché VP-Tree por (distId|cut|year)

function rng(s) {
  return () => {
    s |= 0;
    s = s + 0x6D2B79F5 | 0;
    let t = Math.imul(s ^ s >>> 15, 1 | s);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/* ═══════════════════════════════════════════════════════════════
   2. MAPA REAL (LEAFLET OPENSTREETMAP / SATÉLITE) + RESPALDO SVG
   ═══════════════════════════════════════════════════════════════ */

const svg = $('map');
let vb = { x: 0, y: 0, w: G.W, h: G.H };
const pj = (lon, lat) => [(lon - G.lon0) * G.K * G.S + G.M, (G.lat1 - lat) * G.S + G.M];
const invLatLng = (x, y) => [G.lat1 - (y - G.M) / G.S, G.lon0 + (x - G.M) / (G.K * G.S)];

function svgPathToRings(dStr) {
  if (!dStr) return [];
  return dStr.split('M').filter(p => p.trim()).map(part =>
    part.replace(/Z$/i, '').split('L').map(pt => {
      const [x, y] = pt.split(',').map(Number);
      return invLatLng(x, y);
    })
  );
}

function getDistrictColor(id) {
  if (!UTIL_DATA || !UTIL_DATA.distritos[id]) return { fill: '#2a221c', op: 0.45 };
  const ud = UTIL_DATA.distritos[id];
  const ci = Math.max(0, Math.min(18, curCut - 3));
  if (mapMode === 'util') {
    const r = ud.rpss_por_corte[ci];
    if (r <= 0)        return { fill: '#D9553F', op: 0.44 };
    if (r < 0.05)      return { fill: '#F2A541', op: 0.46 };
    if (r < 0.12)      return { fill: '#3FD0C9', op: 0.48 };
    return { fill: '#3FD0C9', op: 0.68 };
  }
  if (!ud.corte_9_en_rango_2026) return { fill: '#D9553F', op: 0.56 };
  if (!ud.corte_9_util)          return { fill: '#F2A541', op: 0.42 };
  return { fill: '#6fc77a', op: 0.58 };
}

function districtTooltipText(id) {
  const g = G.dist[id];
  let extra = '';
  if (UTIL_DATA && UTIL_DATA.distritos[id]) {
    const ud = UTIL_DATA.distritos[id];
    const ci = Math.max(0, Math.min(18, curCut - 3));
    const rpss = ud.rpss_por_corte[ci];
    extra = mapMode === 'util'
      ? (rpss > 0 ? ' · Señal histórica' : ' · Sin señal útil')
      : (ud.corte_9_en_rango_2026 ? (ud.corte_9_util ? ' · Señal histórica' : ' · Sin señal útil') : ' · Año fuera de lo común');
  }
  return `<b>${g.n}</b> · ${g.p}${extra}`;
}

function buildLeafletMap() {
  if (typeof L === 'undefined') {
    return false;
  }
  try {
    // Mostrar contenedor ANTES de instanciar L.map para que Leaflet mida el tamaño real
    $('lmap').style.display = 'block';
    $('map').style.display  = 'none';

    lMap = L.map('lmap', { zoomControl: true, attributionControl: true }).fitBounds([[-17.35, -71.35], [-13.05, -68.85]]);

    lTiles.osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '© OpenStreetMap'
    });
    lTiles.sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 18,
      attribution: '© Esri World Imagery'
    });
    // NASA GIBS (VIIRS, color real, ~250 m, gratuito, casi tiempo real). Fecha: hace 2 días.
    const f = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
    lTiles.nasa = L.layerGroup([L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 18 })]);
    nasaTpl(f, 6).then(r => { if (r) lTiles.nasa.addLayer(L.tileLayer(r.url, { maxNativeZoom: 9, maxZoom: 12, opacity: 0.9, attribution: 'NASA GIBS · ' + r.date })); });
    lTiles.osm.addTo(lMap);

    lLayers = G.dist.map((d, id) => {
      const rings = svgPathToRings(d.d);
      const layer = rings.length
        ? L.polygon(rings, { color: '#3d342c', weight: 1, fillColor: '#2a221c', fillOpacity: 0.45 })
        : L.circleMarker([d.lat, d.lon], { radius: 6, color: '#3d342c', weight: 1.5, fillColor: '#2a221c', fillOpacity: 0.65 });
      layer.bindTooltip(() => districtTooltipText(id), { sticky: true });
      layer.on('click', () => selectDistrict(id));
      layer.addTo(lMap);
      return layer;
    });
    setTimeout(() => { if (lMap) lMap.invalidateSize(); }, 150);
    return true;
  } catch (err) {
    console.warn('Leaflet fallback a SVG:', err);
    $('lmap').style.display = 'none';
    $('map').style.display  = 'block';
    lMap = null;
    lLayers = [];
    return false;
  }
}

function setBasemap(mode) {
  if (mode !== 'svg' && !lMap && !buildLeafletMap()) mode = 'svg';
  baseMode = mode;

  $('base-osm').classList.toggle('on', mode === 'osm');
  $('base-sat').classList.toggle('on', mode === 'sat');
  $('base-nasa').classList.toggle('on', mode === 'nasa');
  $('base-svg').classList.toggle('on', mode === 'svg');

  if (mode === 'svg') {
    $('lmap').style.display = 'none';
    $('map').style.display  = 'block';
    $('svg-zb').style.display = 'flex';
    view();
  } else {
    $('lmap').style.display = 'block';
    $('map').style.display  = 'none';
    $('svg-zb').style.display = 'none';
    if (lMap) {
      if (lMap.hasLayer(lTiles.osm)) lMap.removeLayer(lTiles.osm);
      if (lMap.hasLayer(lTiles.sat)) lMap.removeLayer(lTiles.sat);
      if (lMap.hasLayer(lTiles.nasa)) lMap.removeLayer(lTiles.nasa);
      lTiles[mode].addTo(lMap);
      lMap.invalidateSize();
    }
  }
}

function buildMap() {
  let h = `<g>${G.nb.map(n => `<path class="nb" d="${n.d}"/>`).join('')}</g>`;
  h += G.nb.map(n => `<text class="nl" x="${n.x}" y="${n.y}">${n.n.toUpperCase()}</text>`).join('');
  h += `<path class="lk" d="${G.lake}"/>`;
  h += `<g id="ds">${G.dist.map((d, i) =>
    d.d
      ? `<path class="d" data-i="${i}" d="${d.d}"/>`
      : `<circle class="d" data-i="${i}" cx="${d.x}" cy="${d.y}" r="5"/>`
  ).join('')}</g>`;
  h += `<path class="pv" d="${G.prov}"/><path class="dp" d="${G.dep}"/><g class="gl">`;
  for (let lo = -71.5; lo <= -68.5; lo += .5) {
    const x = pj(lo, 0)[0];
    h += `<line class="gr" x1="${x}" x2="${x}" y1="0" y2="${G.H}"/><text x="${x + 3}" y="14">${Math.abs(lo).toFixed(1)}°O</text>`;
  }
  for (let la = -17.5; la <= -12.5; la += .5) {
    const y = pj(0, la)[1];
    h += `<line class="gr" x1="0" x2="${G.W}" y1="${y}" y2="${y}"/><text x="4" y="${y - 4}">${Math.abs(la).toFixed(1)}°S</text>`;
  }
  h += '</g>';
  h += G.dist.map((d, i) => `<text class="dl" x="${d.x}" y="${d.y}">${d.n}</text>`).join('');
  h += G.plab.map(p => `<text class="pl" x="${p.x}" y="${p.y}">${p.n}</text>`).join('');

  const km = 50, kpx = km / 111 * G.S, bx = G.W - kpx - 30, by = G.H - 30;
  h += `<g class="gl" style="pointer-events:none"><path d="M${bx},${by}h${kpx}M${bx},${by - 5}v10M${bx + kpx},${by - 5}v10" stroke="#d8cbb9" stroke-width="1.5" fill="none"/><text x="${bx}" y="${by - 9}" style="fill:#d8cbb9">${km} km</text><path d="M${G.W - 34},${by - 60}l7,20h-14z" fill="#d8cbb9"/><text x="${G.W - 40}" y="${by - 66}" style="fill:#d8cbb9">N</text></g>`;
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
  const k = nw / vb.w;
  vb = { x: cx - (cx - vb.x) * k, y: cy - (cy - vb.y) * k, w: nw, h: vb.h * k };
  vb.x = Math.min(Math.max(vb.x, 0), G.W - vb.w);
  vb.y = Math.min(Math.max(vb.y, 0), G.H - vb.h);
  view();
}

function setupMapEvents() {
  const pt = e => {
    const r = svg.getBoundingClientRect();
    return [vb.x + (e.clientX - r.left) / r.width * vb.w, vb.y + (e.clientY - r.top) / r.height * vb.h];
  };
  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const [p, q] = pt(e);
    zoom(e.deltaY < 0 ? .8 : 1.25, p, q);
  }, { passive: false });
  $('zi').onclick = () => zoom(.7, vb.x + vb.w / 2, vb.y + vb.h / 2);
  $('zo').onclick = () => zoom(1.4, vb.x + vb.w / 2, vb.y + vb.h / 2);
  $('zr').onclick = () => { vb = { x: 0, y: 0, w: G.W, h: G.H }; view(); };

  let drag = null;
  svg.onpointerdown = e => { drag = { x: e.clientX, y: e.clientY, vx: vb.x, vy: vb.y, m: 0 }; };
  svg.onpointermove = e => {
    if (drag && e.buttons) {
      const r = svg.getBoundingClientRect(), dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.m = Math.max(drag.m, Math.abs(dx) + Math.abs(dy));
      if (drag.m > 4) {
        vb.x = Math.min(Math.max(drag.vx - dx / r.width * vb.w, 0), G.W - vb.w);
        vb.y = Math.min(Math.max(drag.vy - dy / r.height * vb.h, 0), G.H - vb.h);
        view();
      }
    }
    const d = e.target.closest && e.target.closest('.d'), tip = $('tip');
    if (d && !(drag && drag.m > 4)) {
      const id = +d.dataset.i, g = G.dist[id], r2 = svg.parentNode.getBoundingClientRect();
      let extra = '';
      if (UTIL_DATA && UTIL_DATA.distritos[id]) {
        const ud = UTIL_DATA.distritos[id];
        const ci = Math.max(0, Math.min(18, curCut - 3));
        const rpss = ud.rpss_por_corte[ci];
        extra = mapMode === 'util'
          ? (rpss > 0 ? ' · Señal histórica' : ' · Sin señal útil')
          : (ud.corte_9_en_rango_2026 ? (ud.corte_9_util ? ' · Señal histórica' : ' · Sin señal útil') : ' · Año fuera de lo común');
      }
      tip.innerHTML = `${g.n} <i>· ${g.p}${extra}</i>`;
      tip.style.display = 'block';
      tip.style.left = Math.min(e.clientX - r2.left + 12, r2.width - 190) + 'px';
      tip.style.top = (e.clientY - r2.top + 12) + 'px';
    } else {
      tip.style.display = 'none';
    }
  };
  svg.onpointerleave = () => $('tip').style.display = 'none';
  svg.onclick = e => {
    const d = e.target.closest('.d');
    if (d && !(drag && drag.m > 4)) { selectDistrict(+d.dataset.i); }
  };
  window.addEventListener('resize', view);
}

function paintMap() {
  G.dist.forEach((_, j) => {
    const col = getDistrictColor(j);
    const el = svg.querySelector(`.d[data-i="${j}"]`);
    if (el) { el.style.fill = col.fill; el.style.fillOpacity = col.op; }
    if (lLayers[j]) {
      const isSel = j === curDist;
      lLayers[j].setStyle({
        fillColor: col.fill,
        fillOpacity: col.op,
        color: isSel ? '#F2A541' : (baseMode === 'sat' ? '#d8cbb9' : '#2f2822'),
        weight: isSel ? 2.6 : 1
      });
    }
  });

  if (mapMode === 'util') {
    $('map-leg').innerHTML = `
      <span>En ${friendlyCutName(curCut).toLowerCase()}:</span>
      <i style="background:rgba(217,85,63,.50)"></i><span>Sin señal útil</span>
      <i style="background:rgba(242,165,65,.50)"></i><span>Algunas coincidencias</span>
      <i style="background:rgba(63,208,201,.75)"></i><span>Coincidencias claras</span>`;
  } else {
    $('map-leg').innerHTML = `
      <span>Campaña 2026 (hasta noviembre):</span>
      <i style="background:rgba(111,199,122,.72)"></i><span>Señal histórica</span>
      <i style="background:rgba(242,165,65,.45)"></i><span>Sin señal útil</span>
      <i style="background:rgba(217,85,63,.70)"></i><span>Año fuera de lo común</span>`;
  }
}

function markDistrict(id) {
  document.querySelectorAll('.d.on').forEach(n => n.classList.remove('on'));
  const el = svg.querySelector(`.d[data-i="${id}"]`);
  if (el) el.classList.add('on');
  const d = G.dist[id];
  const s = $('sel');
  s.querySelectorAll('circle').forEach(c => { c.setAttribute('cx', d.x); c.setAttribute('cy', d.y); });
  const t = s.querySelector('text');
  t.setAttribute('x', d.x + 10);
  t.setAttribute('y', d.y - 10);
  t.textContent = d.n;
  if (lLayers[id]) lLayers[id].bringToFront();
  $('mn').textContent = d.n;
  $('ms').textContent = `Provincia de ${d.p} · ${Math.abs(d.lat).toFixed(3)}° S, ${Math.abs(d.lon).toFixed(3)}° O`;
  $('sd').value = id;
}

/* ═══════════════════════════════════════════════════════════════
   3. CARGA DE BLOQUE int8 Y DESCUANTIZACIÓN
   ═══════════════════════════════════════════════════════════════ */

async function loadDistrictBlock(id) {
  if (BLOCK_CACHE[id]) return BLOCK_CACHE[id];
  try {
    const r = await fetch(`data/bloques/d_${id}.json`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const b = await r.json();
    offlineMode = false;
    return BLOCK_CACHE[id] = b;
  } catch {
    offlineMode = true;
    return OFFLINE_BLOCK;
  }
}

/**
 * Extrae vectores de búsqueda de dimensión `cut` para todas las (n_nb * 45) combinaciones,
 * excluyendo el año `exclYearIdx` (si curYear es histórico) para evaluación leave-one-year-out.
 */
function buildCutVectors(block, cut, exclYearIdx) {
  const key = `${block.id}|${cut}|${exclYearIdx}`;
  if (INDEX_CACHE[key]) return INDEX_CACHE[key];

  const nNb   = block.n_vecinos_esp;
  const nY    = block.years.length; // 45
  const maxC  = 21;
  const scale = block.scale_i8;
  const flat  = block.anom_i8_flat;
  const ci    = cut - 3;
  const tBase = ci * nY * nNb;

  const X = [];
  const meta = []; // { yrIdx, cellIdx, tercil, dry }

  for (let yi = 0; yi < nY; yi++) {
    if (yi === exclYearIdx) continue;
    for (let c = 0; c < nNb; c++) {
      const vec = new Array(cut);
      const off = (c * nY + yi) * maxC;
      for (let k = 0; k < cut; k++) vec[k] = flat[off + k] * scale;
      X.push(vec);
      const tPos = tBase + yi * nNb + c;
      meta.push({
        yrIdx: yi,
        cellIdx: c,
        tercil: block.tercil_flat[tPos],
        dry: block.dry_flat[tPos]
      });
    }
  }

  const ids = X.map((_, i) => i);
  const tree = build(ids, X, rng(7));
  return INDEX_CACHE[key] = { X, meta, tree };
}

/* ═══════════════════════════════════════════════════════════════
   4. BÚSQUEDA DE CAMPAÑAS GEMELAS + CONTROL DE CONFIANZA
   ═══════════════════════════════════════════════════════════════ */

function evaluateDistrict() {
  const block = BLOCK_CACHE[curDist] || OFFLINE_BLOCK;
  const is2026 = curYear === 2026;
  const maxAllowedCut = is2026 ? block.rain_2026.length : 21;
  if (curCut > maxAllowedCut) curCut = maxAllowedCut;

  $('sc').max = maxAllowedCut;
  $('sc').value = curCut;
  const fechaTxt = friendlyCutName(curCut);
  $('cut-lbl').textContent = `${fechaTxt} (${curCut * 10} días desde septiembre)`;

  const ci = curCut - 3;
  const exclIdx = is2026 ? -1 : block.years.indexOf(curYear);
  const idxObj = buildCutVectors(block, curCut, exclIdx);

  // Vector de consulta de la celda representativa (c = 0)
  const scale = block.scale_i8;
  const qVec = new Array(curCut);
  if (is2026) {
    for (let k = 0; k < curCut; k++) qVec[k] = block.anom_2026_i8[k] * scale;
  } else {
    const off = (0 * block.years.length + exclIdx) * 21;
    for (let k = 0; k < curCut; k++) qVec[k] = block.anom_i8_flat[off + k] * scale;
  }

  // Búsqueda VP-Tree pidiendo hasta 250 candidatos y conservando máximo 1 por año
  resetCounter();
  const t0 = performance.now();
  const rawHits = knn(idxObj.tree, idxObj.X, qVec, Math.min(250, idxObj.X.length));
  const ms = performance.now() - t0;
  const cnt = getCounter();

  const seenYears = new Set();
  const analogs = [];
  for (const [d, itemIdx] of rawHits) {
    const m = idxObj.meta[itemIdx];
    if (seenYears.has(m.yrIdx)) continue;
    seenYears.add(m.yrIdx);
    analogs.push({ d, ...m, year: block.years[m.yrIdx] });
    if (analogs.length >= TOP_M_YEARS) break;
  }

  // Pesos tipo AtmoSwing sobre las distancias
  const medD = analogs.length ? analogs[Math.floor(analogs.length / 2)].d + 1e-6 : 1;
  const weights = analogs.map(a => Math.exp(-((a.d / medD) ** 2)));
  const wSum = weights.reduce((s, w) => s + w, 0) || 1;
  const probs = [0, 0, 0];
  analogs.forEach((a, i) => { probs[a.tercil] += weights[i] / wSum; });

  const d5Mean = analogs.slice(0, 5).reduce((s, a) => s + a.d, 0) / Math.max(1, Math.min(5, analogs.length));
  const rpssVal = block.rpss[ci];
  const d5Thr = block.d5_p90[ci];

  // Las 3 reglas del Control de Confianza
  const r1Pass = rpssVal > 0;
  const r2Pass = analogs.length >= MIN_ANALOGS;
  const r3Pass = d5Mean <= d5Thr;
  const allPass = r1Pass && r2Pass && r3Pass;

  // Render Panel de Confianza en lenguaje amigable
  const box = $('conf-box');
  box.className = 'conf-box ' + (allPass ? 'ok' : 'nosig');
  const pill = $('conf-pill');

  const campTxt = is2026 ? '2026 (actual)' : `${curYear}–${String(curYear + 1).slice(-2)}`;
  if (allPass) {
    $('conf-head').textContent = `Hay campañas parecidas en ${block.n}`;
    pill.className = 'pill ok';
    pill.textContent = 'Señal histórica';
    $('conf-why').textContent = `Para la campaña ${campTxt} hasta ${fechaTxt.toLowerCase()}, encontramos ${analogs.length} años pasados comparables. Son contexto histórico para conversar y planificar, no un pronóstico confirmado.`;
    $('prob-wrap').style.display = 'block';
  } else {
    $('conf-head').textContent = `Pocas coincidencias en ${block.n}`;
    pill.className = 'pill no';
    pill.textContent = 'Sin señal útil';
    $('conf-why').textContent = `Hasta ${fechaTxt.toLowerCase()}, la campaña ${campTxt} no se parece con claridad a las pasadas en esta zona. Revisa las campañas de la tabla una por una y apóyate en tu criterio local. Puedes mover la fecha o tocar otro distrito del mapa.`;
    $('prob-wrap').style.display = 'none';
  }

  $('rules').innerHTML = `
    <div class="rule ${r1Pass ? 'pass' : 'fail'}">
      <b>1. ¿Sirvió en el pasado?</b>
      <span>${r1Pass ? '✅ Sí ayuda en esta fecha' : '⚠️ Muy pronto o ruidoso aquí'}</span>
    </div>
    <div class="rule ${r2Pass ? 'pass' : 'fail'}">
      <b>2. ¿Hay años comparables?</b>
      <span>${r2Pass ? '✅' : '⚠️'} ${analogs.length} años encontrados</span>
    </div>
    <div class="rule ${r3Pass ? 'pass' : 'fail'}">
      <b>3. ¿Está dentro de lo visto?</b>
      <span>${r3Pass ? '✅ Dentro de lo habitual (1981–2025)' : '⚠️ Fuera de lo común'}</span>
    </div>`;

  // Probabilidades vs tasa base + racha seca esperada en días
  const baseRate = block.base_rate[ci];
  const probsCal = probs.map((p, i) => ALPHA_GEMELAS * p + (1 - ALPHA_GEMELAS) * baseRate[i]);
  renderProbBars($('prob-bars'), probsCal, baseRate);
  $('prob-raw').textContent = `Años parecidos sin ajustar: ${probs.map(p => Math.round(p * 100) + '%').join(' · ')} (menos · normal · más lluvia). Se mezclan con lo habitual porque, probados con años anteriores, los años parecidos solos exageran.`;
  renderHonesto(block, is2026, probsCal, allPass);
  const avgDry = analogs.reduce((s, a, i) => s + a.dry * (weights[i] / wSum), 0);
  const maxDry = Math.max(...analogs.slice(0, 5).map(a => a.dry));
  $('dry-summary').textContent = `Pausas secas en los siguientes 2 meses: promedio ~${Math.round(avgDry * 10)} días seguidos (hasta ${maxDry * 10} días en los casos más parecidos).`;

  // Guía práctica según etapa del cultivo
  const ag = cropStageGuide(curCut);
  $('agro-guide').innerHTML = `
    <div><b>🌱 Referencia agrícola — ${ag.etapa}</b></div>
    <div style="margin-top:4px;color:var(--mut)">${ag.foco}</div>
    <ul>${ag.items.map(it => `<li>${it}</li>`).join('')}</ul>
  `;

  // Gráfico de barras por década
  const queryRain = is2026 ? block.rain_2026 : block.rain_rep[exclIdx];
  const twinsRain = analogs.slice(0, 3).map(a => ({
    year: a.year,
    rain: block.rain_rep[a.yrIdx]
  }));
  renderDecadalChart($('chart-dek'), {
    queryRain,
    meanRain: block.mean_rep,
    twinsRain,
    cutLen: curCut,
    queryLabel: is2026 ? '2026' : `${curYear}`
  });

  // Tabla de campañas gemelas en lenguaje claro
  $('tw').innerHTML = analogs.slice(0, 8).map(a => {
    const sim = Math.round(100 * Math.exp(-a.d / (Math.sqrt(curCut) * 1.4)));
    const roni = block.roni_son[a.yrIdx];
    return `<tr>
      <td><b>${a.year}–${String(a.year + 1).slice(-2)}</b></td>
      <td>${friendlyEnso(roni)}</td>
      <td><b>${sim}%</b></td>
      <td><span class="tag ${TERCIL_CLS[a.tercil]}">${TERCIL_NAMES[a.tercil]}</span></td>
      <td>~${a.dry * 10} días</td>
    </tr>`;
  }).join('');

  renderZona(block, analogs.slice(0, 3), curCut, allPass, (lLayers[block.id] && lLayers[block.id].getLatLngs) ? lLayers[block.id].getLatLngs() : null);
  renderHermanos(block, is2026 ? 2026 : curYear, curCut, { select: selectDistrict, layers: lLayers, map: lMap, dist: G.dist });

  $('base-note').textContent = `En un año cualquiera en ${block.n}, lo habitual para los próximos 2 meses es: ${Math.round(baseRate[0]*100)}% menos lluvia · ${Math.round(baseRate[1]*100)}% normal · ${Math.round(baseRate[2]*100)}% más lluvia.`;

  // Pestaña técnica (aquí sí van todos los datos científicos exactos)
  $('tech-rules-detail').innerHTML =
    `<b>Métricas de control:</b> corte = <code>${curCut}D</code> | <code>RPSS = ${rpssVal >= 0 ? '+' : ''}${rpssVal.toFixed(3)}</code> | ` +
    `<code>d₅ = ${d5Mean.toFixed(2)}</code> (umbral P90 = <code>${d5Thr.toFixed(2)}</code>) | ` +
    `RONI (SON 2026) = <code>+${block.roni_2026}</code>.`;
  $('mb').textContent = idxObj.X.length.toLocaleString('es');
  $('mv').textContent = cnt.toLocaleString('es');
  $('mt').textContent = ms.toFixed(2);
  $('tech-info').textContent =
    `Bloque int8 de ${block.n} (${block.n_celdas_distrito} celdas en el distrito, ${block.n_vecinos_esp} vecinas <=25 km). ` +
    `El VP-Tree evitó ${Math.round(100 * (1 - cnt / Math.max(1, idxObj.X.length)))}% de comparaciones exactas.`;

  // Chips activos
  document.querySelectorAll('#cases button').forEach(b => b.classList.toggle('on', +b.dataset.yr === curYear));
  $('sy').value = curYear;

  const srcBadge = $('src');
  if (offlineMode) {
    srcBadge.className = 'srcb off';
    srcBadge.textContent = `Modo sin conexión (${block.n})`;
  } else {
    srcBadge.className = 'srcb';
    srcBadge.textContent = `Historial real 1981–nov 2026 · ${block.n}`;
  }
}

/* ═══════════════════════════════════════════════════════════════
   4b. HONESTIDAD CIENTÍFICA: validación walk-forward, calibración y registro prospectivo
   ═══════════════════════════════════════════════════════════════ */

function fmtS(v) { return (v >= 0 ? '+' : '') + v.toFixed(3).replace('.', ','); }

function renderHonesto(block, is2026, probsCal, allPass) {
  const cw = VAL_DATA && VAL_DATA.control_walk_forward;
  const wf = cw ? `${fmtS(cw.control_walk_forward.rpss)} (IC 95 %: ${fmtS(cw.control_walk_forward.ic[0])} a ${fmtS(cw.control_walk_forward.ic[1])})` : 'cercano a 0';
  $('honest-note').innerHTML = `<b>Cómo leer esto:</b> son años reales parecidos, no una predicción. Al probar el método solo con años anteriores, no superó a la lluvia habitual de siempre (RPSS ${wf}). Por eso las barras mezclan lo observado en años parecidos con lo habitual.`;
  const reg = $('reg-note');
  const e = REG_DATA && REG_DATA.distritos && REG_DATA.distritos.find(d => d.id === block.id);
  if (is2026 && curCut === 9 && e) {
    const p = e.p_publicada.map(v => Math.round(v * 100) + '%').join(' · ');
    reg.style.display = 'block';
    reg.innerHTML = `📌 <b>Registro 2026-27 (${REG_DATA.creado})</b>, huella SHA-256 <code>${REG_DATA.sha256.slice(0, 12)}…</code>: ${p} (menos · normal · más lluvia). ${e.pasa_control ? '' : 'Este distrito no pasa el control: se registra igual para comprobar si el control acierta al callar. '}Se evaluará con CHIRPS de diciembre a enero, sin poder ajustarlo después.`;
  } else {
    reg.style.display = 'none';
  }
}

function renderValidacion() {
  const box = $('tech-val');
  if (!box || !VAL_DATA) return;
  const m = VAL_DATA.metricas, cw = VAL_DATA.control_walk_forward, rs = VAL_DATA.racha_seca_3dec;
  const rows = [['Control con todos los años (optimista)', cw.control_en_muestra.rpss], ['Control walk-forward (honesto)', cw.control_walk_forward.rpss],
    ['Euclidiana (actual)', m.euc.rpss], ['Correlación', m.correlacion.rpss], ['Mahalanobis', m.mahalanobis.rpss], ['Con peso reciente', m.recencia.rpss],
    ['Euclidiana + RONI', m['euc+RONI'].rpss], ['Persistencia', m.persistencia.rpss], ['Solo RONI', m['solo-RONI'].rpss], ['Mezcla 25 % años parecidos + 75 % habitual (publicada)', m['analogos25+clim75'].rpss]];
  const rel = VAL_DATA.confiabilidad_lluvia_baja.analogos_crudo.map(r => `${Math.round(r[0] * 100)}% → ${Math.round(r[1] * 100)}%`).join(' · ');
  box.innerHTML = `<h3 style="margin:14px 0 6px">Validación honesta (cortes 9–21, 109 distritos, 45 campañas)</h3>
    <table class="t"><tr><th>Método</th><th>RPSS vs climatología</th></tr>${rows.map(r => `<tr><td>${r[0]}</td><td><code>${fmtS(r[1])}</code></td></tr>`).join('')}</table>
    <p class="note">RPSS &gt; 0 = mejor que decir siempre «lo habitual». Ningún método supera a la climatología; la mezcla publicada nunca es peor. Probabilidad de lluvia baja, pronosticada → observada: ${rel}. Racha seca ≥ 3 décadas: BSS ${fmtS(rs.brier_skill)}.</p>`;
}

/* ═══════════════════════════════════════════════════════════════
   5. BENCHMARK EN NAVEGADOR (VP-TREE VS HNSW)
   ═══════════════════════════════════════════════════════════════ */

function runBrowserBench() {
  const block = BLOCK_CACHE[curDist] || OFFLINE_BLOCK;
  const idxObj = buildCutVectors(block, curCut, -1);
  const { X, tree } = idxObj;
  const n = X.length;
  const k = 10;
  const Q = Array.from({ length: 60 }, (_, i) => X[Math.floor(rng(i + 19)() * n)]);

  const brute = q => {
    const H = [];
    for (let i = 0; i < n; i++) {
      const d = dist(q, X[i]);
      if (H.length < k || d < H[H.length - 1][0]) {
        H.push([d, i]);
        H.sort((a, b) => a[0] - b[0]);
        if (H.length > k) H.pop();
      }
    }
    return H;
  };

  const measure = fn => {
    resetCounter();
    const t = performance.now();
    const out = Q.map(fn);
    return [(performance.now() - t) / Q.length, getCounter() / Q.length, out];
  };

  const b = measure(brute);
  const v = measure(q => knn(tree, X, q, k));

  const t0 = performance.now();
  const hn = hnsw(X, 12, 64);
  const hb = performance.now() - t0;
  const h = measure(q => hn.search(q, k, 40));

  // Unidad 2: MVPT (continuo) y BKT (discreto: cadenas B/N/A + Hamming)
  const mv = buildMvpt(X.map((_, i) => i), X, rng(7));
  const m = measure(q => knnMvpt(mv, X, q, k));
  const mvOk = m[2].every((res, j) => res.every((e, i) => Math.abs(e[0] - b[2][j][i][0]) < 1e-9));
  const S = X.map(toTercile), bk = buildBkt(S.map((_, i) => i), S);
  const QS = Q.map(q => toTercile(q)), R = 1;
  resetBktCounter();
  const tb = performance.now();
  const bo = QS.map(q => rangeBkt(bk, S, q, R));
  const bms = (performance.now() - tb) / QS.length, bd = getBktCounter() / QS.length;
  const bOk = QS.every((q, j) => bo[j].length === S.filter(x => hamming(q, x) <= R).length);

  const rec = h[2].reduce((s, res, j) =>
    s + res.filter(e => b[2][j].some(f => f[1] === e[1])).length, 0
  ) / (Q.length * k);

  let html = `<table>
    <thead><tr><th>Método (en ${curCut}D, N=${n})</th><th>ms/consulta</th><th>distancias</th><th>recall@10</th><th>construcción</th></tr></thead>
    <tbody>
      <tr><td>Fuerza bruta</td><td>${b[0].toFixed(3)}</td><td>${Math.round(b[1]).toLocaleString('es')}</td><td>100.0%</td><td>–</td></tr>
      <tr><td>VP-Tree propio</td><td>${v[0].toFixed(3)}</td><td>${Math.round(v[1]).toLocaleString('es')}</td><td>100.0%</td><td>rápido</td></tr>
      <tr><td>MVP-Tree propio (2 puntos de referencia)</td><td>${m[0].toFixed(3)}</td><td>${Math.round(m[1]).toLocaleString('es')}</td><td>${mvOk ? '100.0%' : 'revisar'}</td><td>rápido</td></tr>
      <tr><td>HNSW propio (ef=40)</td><td>${h[0].toFixed(3)}</td><td>${Math.round(h[1]).toLocaleString('es')}</td><td>${(rec * 100).toFixed(1)}%</td><td>${Math.round(hb)} ms</td></tr>
    </tbody>
  </table>`;

  html += `<p class="note" style="margin:8px 0 3px"><b>BKT sobre cadenas Baja/Normal/Alta</b> (distancia Hamming, consulta por rango: campañas que difieren en ≤ ${R} década). Distancias por consulta: <b>${Math.round(bd)}</b> de ${n.toLocaleString('es')} (${(100 * bd / n).toFixed(1)}%) · ${bms.toFixed(3)} ms · resultado ${bOk ? 'idéntico a fuerza bruta' : 'revisar'}.</p>`;

  if (BENCH_DATA && BENCH_DATA.experimentos) {
    html += `<h3>Benchmark real Python (Puno 3D→18D y Escala Andes 1,000,000 vectores)</h3>`;
    html += BENCH_DATA.experimentos.map(exp => `
      <p class="note" style="margin:6px 0 3px"><b>${exp.nombre}</b> (N=${exp.n.toLocaleString('es')}, ${exp.dim}D)</p>
      <table><thead><tr><th>Método</th><th>ms</th><th>QPS</th><th>Recall@10</th><th>Distancias</th></tr></thead>
      <tbody>${exp.resultados.map(r => `<tr>
        <td>${r.metodo}</td><td>${r.ms_consulta}</td><td>${r.qps}</td><td>${(r.recall_at_10 * 100).toFixed(1)}%</td>
        <td>${r.distancias_por_consulta == null ? 'internas' : `${Math.round(r.distancias_por_consulta).toLocaleString('es')} (${r.pct_escaneado}%)`}</td>
      </tr>`).join('')}</tbody></table>
    `).join('');
  }
  $('bo').innerHTML = html;
}

/* ═══════════════════════════════════════════════════════════════
   6. SELECCIÓN E INICIALIZACIÓN
   ═══════════════════════════════════════════════════════════════ */

async function selectDistrict(id) {
  curDist = id;
  markDistrict(id);
  const block = await loadDistrictBlock(id);
  if (offlineMode && id !== block.id) {
    // Si estamos offline, usamos el distrito embebido
    curDist = block.id;
    markDistrict(curDist);
  }
  paintMap();
  evaluateDistrict();
}

async function init() {
  renderTodayBanner(OFFLINE_BLOCK.rain_2026 ? OFFLINE_BLOCK.rain_2026.length : 9);
  buildMap();
  setupMapEvents();
  setBasemap('osm');

  // Poblar selector de distritos
  const pv = {};
  G.dist.forEach((d, i) => {
    d.id = i;
    (pv[d.p] = pv[d.p] || []).push(d);
  });
  $('sd').innerHTML = Object.keys(pv).sort().map(p =>
    `<optgroup label="${p}">${pv[p].sort((a, b) => a.n.localeCompare(b.n)).map(d =>
      `<option value="${d.id}">${d.n}</option>`
    ).join('')}</optgroup>`
  ).join('');

  // Poblar selector de campañas (2026 + 1981..2025)
  const yrOpts = ['<option value="2026">2026 (en curso · Sep–Nov)</option>'];
  for (let y = 2025; y >= 1981; y--) {
    yrOpts.push(`<option value="${y}">${y}–${String(y + 1).slice(-2)}</option>`);
  }
  $('sy').innerHTML = yrOpts.join('');

  // Cargar utilidad, prelim_vs_final y benchmark en paralelo (tolerante a offline)
  const safeFetch = async url => {
    try { const r = await fetch(url); return r.ok ? await r.json() : null; }
    catch { return null; }
  };
  [UTIL_DATA, PRELIM_DATA, BENCH_DATA, VAL_DATA, REG_DATA] = await Promise.all([
    safeFetch('data/utilidad_puno.json'),
    safeFetch('data/prelim_vs_final.json'),
    safeFetch('data/benchmark_campanas.json'),
    safeFetch('data/validacion_honesta.json'),
    safeFetch('data/registro_prospectivo_2026.json')
  ]);
  renderValidacion();

  if (PRELIM_DATA && PRELIM_DATA.comparacion_puno_2026) {
    $('prelim-info').innerHTML = PRELIM_DATA.comparacion_puno_2026.map(x =>
      `<code>${x.dek}</code>: MAE=${x.mae_mm} mm, sesgo=${x.bias_mm >= 0 ? '+' : ''}${x.bias_mm} mm, r=${x.corr}`
    ).join(' · ');
  } else {
    $('prelim-info').textContent = 'Disponible al ejecutar con servidor local o GitHub Pages.';
  }

  // Eventos UI
  $('sd').onchange = e => selectDistrict(+e.target.value);
  $('sy').onchange = e => { curYear = +e.target.value; evaluateDistrict(); };
  $('sc').oninput  = e => { curCut = +e.target.value; paintMap(); evaluateDistrict(); };
  document.querySelectorAll('#cases button').forEach(btn => {
    btn.onclick = () => {
      curYear = +btn.dataset.yr;
      if (curYear === 2026) {
        const blk = BLOCK_CACHE[curDist] || OFFLINE_BLOCK;
        curCut = blk.rain_2026 ? blk.rain_2026.length : 9;
        paintMap();
      }
      evaluateDistrict();
    };
  });

  $('mode-util').onclick = () => {
    mapMode = 'util';
    $('mode-util').classList.add('on');
    $('mode-2026').classList.remove('on');
    paintMap();
  };
  $('mode-2026').onclick = () => {
    mapMode = '2026';
    $('mode-2026').classList.add('on');
    $('mode-util').classList.remove('on');
    paintMap();
  };
  $('base-osm').onclick = () => setBasemap('osm');
  $('base-sat').onclick = () => setBasemap('sat');
  $('base-nasa').onclick = () => setBasemap('nasa');
  $('base-svg').onclick = () => setBasemap('svg');

  $('btn-bench').onclick = () => {
    $('bo').textContent = 'Midiendo VP-Tree vs HNSW en tu navegador…';
    setTimeout(runBrowserBench, 25);
  };
  $('btn-dl').onclick = () => {
    const b = BLOCK_CACHE[curDist] || OFFLINE_BLOCK;
    const blob = new Blob([JSON.stringify(b, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `campanas_gemelas_${b.n.toLowerCase().replace(/\s+/g, '_')}.json`;
    a.click();
  };

  // Arrancar con el distrito del ejemplo offline (con señal útil) o Puno
  const qd = parseInt(new URLSearchParams(location.search).get('d'), 10);
  await selectDistrict(Number.isInteger(qd) && qd >= 0 && qd < G.dist.length ? qd : OFFLINE_BLOCK.id);
}

document.addEventListener('DOMContentLoaded', init);
