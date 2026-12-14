/**
 * app.js — Lógica principal de «Campañas Gemelas Puno»
 * Soporta dos fuentes con el mismo motor VP-Tree / MVP-Tree / BKT / HNSW en el navegador:
 *   1. Bloques int8 precalculados por distrito (CHIRPS v3.0, 109 distritos) + fallback offline
 *   2. Consulta puntual exacta (lat, lon) en vivo vía Open-Meteo Archive (ERA5-Land 1981–hoy) + Forecast 7 días
 */

import { build, knn, dist, resetCounter, getCounter } from './vptree.js';
import { build as buildMvpt, knn as knnMvpt }           from './mvpt.js';
import { build as buildBkt, range as rangeBkt, toTercile, hamming, resetBktCounter, getBktCounter } from './bkt.js';
import { hnsw }                                       from './hnsw.js';
import { G }                                          from './mapa.js';
import { dekLabel, renderDecadalChart, renderProbBars } from './graficos.js';
import { OFFLINE_BLOCK }                              from './offline_sample.js';
import { renderZona }                                 from './zona.js';
import { nasaTpl }                                    from './nasa.js';
import { renderHermanos }                             from './huellas.js';
import { consultarPuntoExacto }                       from './punto_api.js';

/* ═══════════════════════════════════════════════════════════════
   1. CONFIGURACIÓN, CULTIVOS Y ESTADO
   ═══════════════════════════════════════════════════════════════ */

const TOP_M_YEARS  = 15;
const MIN_ANALOGS  = 10;
const ALPHA_GEMELAS = 0.25; // mezcla publicada: 25% años parecidos + 75% climatología habitual
const TERCIL_NAMES = ['Menos lluvia', 'Normal', 'Más lluvia'];
const TERCIL_CLS   = ['bajo', 'normal', 'alto'];

const CROPS = {
  papa: {
    label: 'Papa',
    frostThr: 2,
    frostNote: 'La papa sufre daño desde +2 °C en hojas o 0 °C en brotes.',
    tips: {
      early: 'Antes o al inicio de la siembra de papa: verifica humedad suficiente para evitar brotes débiles.',
      sprout: 'En emergencia/aporque de papa: una pausa seca larga retrasa el estolón y aumenta riesgo de gorgojo.',
      bloom: 'En floración y tuberización: etapa crítica; déficit de lluvia reduce calibre de tubérculo.',
      harvest: 'Hacia madurez y cosecha de papa: lluvia excesiva al final dificulta escarbe y favorece pudrición.'
    }
  },
  quinua: {
    label: 'Quinua',
    frostThr: 0,
    frostNote: 'La quinua tolera heladas leves en etapa vegetativa, pero sufre bajo 0 °C en floración.',
    tips: {
      early: 'En siembra de quinua: aprovecha las primeras lluvias parejas; evita encharcamiento inicial.',
      sprout: 'En ramificación de quinua: resiste pausas moderadas mejor que la papa, pero vigila plagas.',
      bloom: 'En panojamiento y floración de quinua: heladas bajo 0 °C o sequía severa reducen el llenado de grano.',
      harvest: 'En maduración y trilla de quinua: lluvias tardías en marzo–abril manchan el grano y complican secado.'
    }
  },
  avena: {
    label: 'Avena / Cebada',
    frostThr: -2,
    frostNote: 'La avena y cebada resisten hasta -2 °C en macollaje; la floración es más sensible.',
    tips: {
      early: 'En siembra de forraje: si el inicio viene seco, prioriza parcelas con mayor retención.',
      sprout: 'En macollaje de avena/cebada: lluvias continuas aseguran buena altura de planta para forraje.',
      bloom: 'En espigado y llenado: una racha seca prolongada baja el peso de heno y grano.',
      harvest: 'En corte y henificado: revisa el pronóstico para elegir días secos antes de cortar.'
    }
  },
  pastos: {
    label: 'Pastos / Alpacas',
    frostThr: -4,
    frostNote: 'Los pastos altoandinos soportan frío fuerte, pero pausas secas prolongadas reducen rebrote.',
    tips: {
      early: 'Inicio de rebrote en bofedales y praderas: clave para recuperar peso tras la época seca.',
      sprout: 'Crecimiento de pasturas: vigila si la tendencia marca menos lluvia para reservar heno a tiempo.',
      bloom: 'Pico de pasto verde y empadre: aprovecha la humedad máxima para ensilaje o reserva.',
      harvest: 'Cierre de lluvias: planifica rotación de canchas y reserva de agua/forraje para invierno.'
    }
  }
};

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

const $ = id => document.getElementById(id);

let UTIL_DATA    = null;
let PRELIM_DATA  = null;
let BENCH_DATA   = null;
let VAL_DATA     = null;
let REG_DATA     = null;
let curDist      = 0;
let curYear      = 2026;
let curCut       = 9;
let mapMode      = 'util';   // 'util' | '2026'
let baseMode     = 'osm';    // 'osm' | 'sat' | 'nasa' | 'svg'
let sourceMode   = 'dist';   // 'dist' | 'point'
let curCrop      = 'papa';
let curPointData = null;
let offlineMode  = false;
let lMap         = null;
let lLayers      = [];
let lTiles       = {};
let lPointMarker = null;

function renderTodayBanner(latestDekCount = 9) {
  const now = new Date();
  const fechaHoy = now.toLocaleDateString('es-PE', { day: 'numeric', month: 'long', year: 'numeric' });
  const m = now.getMonth() + 1;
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
    const modoTag = sourceMode === 'point' ? 'consulta puntual en vivo' : 'datos distritales';
    el.innerHTML =
      `📅 <b>Hoy: ${fechaHoy}</b> · Época en Puno: <b>${epoca}</b>.<br>` +
      `<small style="color:var(--mut)">Último tramo disponible en 2026–27 (${modoTag}): <b>${friendlyCutName(latestDekCount)}</b> (${latestDekCount * 10} días desde el 1 de septiembre).</small>`;
  }
}

function cropStageGuide(cut, cropKey = curCrop) {
  const crop = CROPS[cropKey] || CROPS.papa;
  if (cut <= 6) {
    return {
      etapa: `Siembra (${crop.label} · Sep–Oct)`,
      foco: crop.tips.early,
      items: [
        'Compara si las barras amarillas ya alcanzan la línea blanca normal antes de arriesgar semilla.',
        'Revisa cuántos días seguidos duraron las <b>pausas secas</b> en las campañas gemelas.'
      ]
    };
  }
  if (cut <= 12) {
    return {
      etapa: `Brotación y crecimiento (${crop.label} · Nov–Dic)`,
      foco: crop.tips.sprout,
      items: [
        'Si la pausa seca esperada supera 20–30 días, prioriza aporque oportuno o riego de auxilio.',
        crop.frostNote
      ]
    };
  }
  if (cut <= 18) {
    return {
      etapa: `Floración y llenado (${crop.label} · Ene–Feb)`,
      foco: crop.tips.bloom,
      items: [
        'Revisa el riesgo de <b>Menos lluvia</b> frente a lo normal: es el momento más sensible de la campaña.',
        'Si marca <b>Más lluvia</b>, cuida los surcos de drenaje en pampa para evitar pudriciones.'
      ]
    };
  }
  return {
    etapa: `Maduración y cosecha (${crop.label} · Marzo+)`,
    foco: crop.tips.harvest,
    items: [
      'Anticipa si habrá lluvias tardías hacia abril–mayo para proteger secado y almacenamiento.',
      crop.frostNote
    ]
  };
}

const BLOCK_CACHE = {};
const INDEX_CACHE = {};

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
   2. MAPA REAL (LEAFLET OSM / SATÉLITE / NASA NUBES) + RESPALDO SVG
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
    if (r <= 0)   return { fill: '#D9553F', op: 0.44 };
    if (r < 0.05) return { fill: '#F2A541', op: 0.46 };
    if (r < 0.12) return { fill: '#3FD0C9', op: 0.48 };
    return { fill: '#3FD0C9', op: 0.68 };
  }
  if (!ud.corte_9_en_rango_2026) return { fill: '#D9553F', op: 0.56 };
  if (!ud.corte_9_util)          return { fill: '#F2A541', op: 0.42 };
  return { fill: '#6fc77a', op: 0.58 };
}

function districtTooltipText(id) {
  const g = G.dist[id];
  if (sourceMode === 'point') {
    return `<b>${g.n}</b> · Toca aquí para consultar este punto exacto vía API`;
  }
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
  if (typeof L === 'undefined') return false;
  try {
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
    const f = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
    lTiles.nasa = L.layerGroup([
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 18 })
    ]);
    nasaTpl(f, 6).then(r => {
      if (r) lTiles.nasa.addLayer(L.tileLayer(r.url, { maxNativeZoom: 9, maxZoom: 12, opacity: 0.9, attribution: 'NASA GIBS · ' + r.date }));
    });
    lTiles.osm.addTo(lMap);

    lLayers = G.dist.map((d, id) => {
      const rings = svgPathToRings(d.d);
      const layer = rings.length
        ? L.polygon(rings, { color: '#3d342c', weight: 1, fillColor: '#2a221c', fillOpacity: 0.45 })
        : L.circleMarker([d.lat, d.lon], { radius: 6, color: '#3d342c', weight: 1.5, fillColor: '#2a221c', fillOpacity: 0.65 });
      layer.bindTooltip(() => districtTooltipText(id), { sticky: true });
      layer.on('click', e => {
        if (sourceMode === 'point') {
          if (e && e.originalEvent) L.DomEvent.stopPropagation(e.originalEvent);
          selectExactPoint(e.latlng.lat, e.latlng.lng, `Zona ${G.dist[id].n}`);
        } else {
          selectDistrict(id);
        }
      });
      layer.addTo(lMap);
      return layer;
    });

    lMap.on('click', e => {
      if (sourceMode === 'point' && e && e.latlng) {
        selectExactPoint(e.latlng.lat, e.latlng.lng);
      }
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
  paintMap();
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
  h += G.dist.map(d => `<text class="dl" x="${d.x}" y="${d.y}">${d.n}</text>`).join('');
  h += G.plab.map(p => `<text class="pl" x="${p.x}" y="${p.y}">${p.n}</text>`).join('');

  const km = 50, kpx = km / 111 * G.S, bx = G.W - kpx - 30, by = G.H - 30;
  h += `<g class="gl" style="pointer-events:none"><path d="M${bx},${by}h${kpx}M${bx},${by - 5}v10M${bx + kpx},${by - 5}v10" stroke="#d8cbb9" stroke-width="1.5" fill="none"/><text x="${bx}" y="${by - 9}" style="fill:#d8cbb9">${km} km</text><path d="M${G.W - 34},${by - 60}l7,20h-14z" fill="#d8cbb9"/><text x="${G.W - 40}" y="${by - 66}" style="fill:#d8cbb9">N</text></g>`;
  h += '<g class="sel" id="sel"><circle class="ring"/><circle class="pt" r="5"/><text></text></g>';
  svg.innerHTML = h;
}

function view() {
  svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
  svg.style.setProperty('--fs', (12 * vb.w / Math.max(1, svg.clientWidth)).toFixed(2));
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
      const id = +d.dataset.i, r2 = svg.parentNode.getBoundingClientRect();
      tip.innerHTML = districtTooltipText(id);
      tip.style.display = 'block';
      tip.style.left = Math.min(e.clientX - r2.left + 12, r2.width - 190) + 'px';
      tip.style.top = (e.clientY - r2.top + 12) + 'px';
    } else {
      tip.style.display = 'none';
    }
  };
  svg.onpointerleave = () => { $('tip').style.display = 'none'; };
  svg.onclick = e => {
    if (drag && drag.m > 4) return;
    if (sourceMode === 'point') {
      const [px, py] = pt(e);
      const [lat, lon] = invLatLng(px, py);
      const dEl = e.target.closest('.d');
      const hint = dEl ? `Zona ${G.dist[+dEl.dataset.i].n}` : '';
      selectExactPoint(lat, lon, hint);
      return;
    }
    const d = e.target.closest('.d');
    if (d) selectDistrict(+d.dataset.i);
  };
  window.addEventListener('resize', view);
}

function paintMap() {
  G.dist.forEach((_, j) => {
    const col = getDistrictColor(j);
    const el = svg.querySelector(`.d[data-i="${j}"]`);
    const op = sourceMode === 'point' ? Math.min(0.24, col.op) : col.op;
    if (el) { el.style.fill = col.fill; el.style.fillOpacity = op; }
    if (lLayers[j]) {
      const isSel = sourceMode === 'dist' && j === curDist;
      lLayers[j].setStyle({
        fillColor: col.fill,
        fillOpacity: op,
        color: isSel ? '#F2A541' : (baseMode === 'sat' || baseMode === 'nasa' ? '#d8cbb9' : '#2f2822'),
        weight: isSel ? 2.6 : 1
      });
    }
  });

  if (mapMode === 'util') {
    $('map-leg').innerHTML = `
      <span>En ${friendlyCutName(curCut).toLowerCase()}:</span>
      <i style="background:rgba(217,85,63,.50)"></i><span>Aún sin señal clara</span>
      <i style="background:rgba(242,165,65,.50)"></i><span>Ayuda leve</span>
      <i style="background:rgba(63,208,201,.75)"></i><span>Sí ayuda a decidir</span>`;
  } else {
    $('map-leg').innerHTML = `
      <span>Campaña 2026 (hasta noviembre):</span>
      <i style="background:rgba(111,199,122,.72)"></i><span>Con señal útil</span>
      <i style="background:rgba(242,165,65,.45)"></i><span>Sin señal clara aún</span>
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
  if (lPointMarker && lMap && lMap.hasLayer(lPointMarker)) {
    lMap.removeLayer(lPointMarker);
  }
  if (lLayers[id]) lLayers[id].bringToFront();
  $('mn').textContent = d.n;
  $('ms').textContent = `Provincia de ${d.p} · ${Math.abs(d.lat).toFixed(3)}° S, ${Math.abs(d.lon).toFixed(3)}° O`;
  $('sd').value = id;
}

function markExactPoint(lat, lon, label) {
  const [px, py] = pj(lon, lat);
  const s = $('sel');
  s.querySelectorAll('circle').forEach(c => { c.setAttribute('cx', px); c.setAttribute('cy', py); });
  const t = s.querySelector('text');
  t.setAttribute('x', px + 10);
  t.setAttribute('y', py - 10);
  t.textContent = label || 'Tu punto';

  if (lMap && typeof L !== 'undefined') {
    if (lPointMarker && lMap.hasLayer(lPointMarker)) {
      lMap.removeLayer(lPointMarker);
    }
    lPointMarker = L.circleMarker([lat, lon], {
      radius: 8,
      color: '#ffffff',
      weight: 2.5,
      fillColor: '#6fc77a',
      fillOpacity: 0.95
    }).bindTooltip(`<b>${label || 'Punto consultado'}</b><br>${Math.abs(lat).toFixed(4)}° S, ${Math.abs(lon).toFixed(4)}° O`).addTo(lMap);
    lPointMarker.bringToFront();
  }
  $('mn').textContent = label || `Punto (${Math.abs(lat).toFixed(3)}° S, ${Math.abs(lon).toFixed(3)}° O)`;
  $('ms').textContent = `Coordenada exacta · ${Math.abs(lat).toFixed(4)}° S, ${Math.abs(lon).toFixed(4)}° O`;
}

/* ═══════════════════════════════════════════════════════════════
   3. BLOQUES int8 Y CONSULTA PUNTUAL EN VIVO -> VP-TREE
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

function activeDataObj() {
  if (sourceMode === 'point' && curPointData) return curPointData;
  return BLOCK_CACHE[curDist] || OFFLINE_BLOCK;
}

function buildCutVectors(dataObj, cut, exclYearIdx) {
  const key = `${dataObj.id}|${cut}|${exclYearIdx}`;
  if (INDEX_CACHE[key]) return INDEX_CACHE[key];

  const X = [];
  const meta = [];
  const ci = cut - 3;

  if (dataObj.isPointMode) {
    const nY = dataObj.years.length;
    const tercilY = dataObj.tercil_by_cut[ci];
    const dryY    = dataObj.dry_by_cut[ci];
    for (let yi = 0; yi < nY; yi++) {
      if (yi === exclYearIdx) continue;
      X.push(dataObj.anom_loyo[yi].slice(0, cut));
      meta.push({
        yrIdx: yi,
        cellIdx: 0,
        tercil: tercilY[yi],
        dry: dryY[yi]
      });
    }
  } else {
    const nNb   = dataObj.n_vecinos_esp;
    const nY    = dataObj.years.length;
    const maxC  = 21;
    const scale = dataObj.scale_i8;
    const flat  = dataObj.anom_i8_flat;
    const tBase = ci * nY * nNb;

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
          tercil: dataObj.tercil_flat[tPos],
          dry: dataObj.dry_flat[tPos]
        });
      }
    }
  }

  const ids = X.map((_, i) => i);
  const tree = build(ids, X, rng(7));
  return INDEX_CACHE[key] = { X, meta, tree };
}

/* ═══════════════════════════════════════════════════════════════
   4. KPIs VISUALES, PRONÓSTICO 7D, CONTROL Y HONESTIDAD CIENTÍFICA
   ═══════════════════════════════════════════════════════════════ */

function renderCropCards({ dataObj, queryRain, meanRain, curCutVal, allPass, probsCal, avgDry }) {
  const crop = CROPS[curCrop] || CROPS.papa;

  const sumQ = queryRain.slice(0, curCutVal).reduce((s, v) => s + v, 0);
  const sumM = meanRain.slice(0, curCutVal).reduce((s, v) => s + v, 0);
  const diffPct = sumM > 0 ? Math.round((sumQ / sumM - 1) * 100) : 0;
  const rainCls = diffPct < -25 ? 'alert' : (diffPct < -10 ? 'warn' : 'good');
  const rainTxt = `${diffPct >= 0 ? '+' : ''}${diffPct}% vs normal (${Math.round(sumM)} mm)`;

  let soilVal = '–', soilSub = '', soilCls = '';
  if (dataObj.isPointMode && dataObj.soilMoisturePct != null) {
    const sm = dataObj.soilMoisturePct;
    soilVal = `${sm}%`;
    if (sm < 18) { soilSub = 'Suelo seco · vigila siembra'; soilCls = 'alert'; }
    else if (sm < 30) { soilSub = 'Humedad media disponible'; soilCls = 'warn'; }
    else { soilSub = 'Buena reserva superficial'; soilCls = 'good'; }
  } else {
    const lastQ = queryRain[curCutVal - 1] ?? 0;
    const lastM = meanRain[curCutVal - 1] ?? 0;
    soilVal = `${Math.round(lastQ)} mm`;
    soilSub = `Últimos 10 días (normal ${Math.round(lastM)} mm)`;
    soilCls = lastQ < lastM * 0.6 ? 'warn' : 'good';
  }

  let frostVal = 'Modo distrito', frostSub = 'Activa «📍 Tocar punto exacto» para ver °C mínimos', frostCls = '';
  if (dataObj.isPointMode && dataObj.forecast7 && dataObj.forecast7.length) {
    const minT = Math.min(...dataObj.forecast7.map(d => d.tmin));
    const coldDays = dataObj.forecast7.filter(d => d.tmin <= crop.frostThr).length;
    frostVal = `${minT.toFixed(1)} °C`;
    if (coldDays > 0) {
      frostSub = `Alerta ${crop.label}: ${coldDays} día(s) ≤ ${crop.frostThr}°C`;
      frostCls = 'alert';
    } else if (minT <= crop.frostThr + 2) {
      frostSub = `Noches frías para ${crop.label} (vigilar)`;
      frostCls = 'warn';
    } else {
      frostSub = `Sin helada crítica para ${crop.label}`;
      frostCls = 'good';
    }
  }

  let tendVal = 'Pocas coincidencias', tendSub = 'Revisa la tabla inferior', tendCls = 'warn';
  if (allPass) {
    let bestI = 0;
    if (probsCal[1] > probsCal[bestI]) bestI = 1;
    if (probsCal[2] > probsCal[bestI]) bestI = 2;
    tendVal = `${Math.round(probsCal[bestI] * 100)}% ${TERCIL_NAMES[bestI]}`;
    tendSub = `Pausa seca media: ~${Math.round(avgDry * 10)} días`;
    tendCls = bestI === 0 ? 'alert' : (bestI === 1 ? 'good' : 'warn');
  }

  $('kpi-grid').innerHTML = `
    <div class="kpi-card ${rainCls}">
      <span class="k-lbl">🌧️ Lluvia acumulada</span>
      <b class="k-val">${Math.round(sumQ)} mm</b>
      <span class="k-sub">${rainTxt}</span>
    </div>
    <div class="kpi-card ${soilCls}">
      <span class="k-lbl">💧 ${dataObj.isPointMode ? 'Humedad suelo hoy' : 'Últimos 10 días'}</span>
      <b class="k-val">${soilVal}</b>
      <span class="k-sub">${soilSub}</span>
    </div>
    <div class="kpi-card ${frostCls}">
      <span class="k-lbl">❄️ Mínima próx. 7 días</span>
      <b class="k-val">${frostVal}</b>
      <span class="k-sub">${frostSub}</span>
    </div>
    <div class="kpi-card ${tendCls}">
      <span class="k-lbl">🎯 Próximos 2 meses</span>
      <b class="k-val">${tendVal}</b>
      <span class="k-sub">${tendSub}</span>
    </div>`;
}

function renderForecast7(fc7) {
  const wrap = $('fc7-wrap');
  const grid = $('fc7-grid');
  if (!fc7 || !fc7.length) {
    wrap.style.display = 'none';
    grid.innerHTML = '';
    return;
  }
  const crop = CROPS[curCrop] || CROPS.papa;
  const dias = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
  wrap.style.display = 'block';
  grid.innerHTML = fc7.slice(0, 7).map(d => {
    const dt = new Date(d.date + 'T12:00:00');
    const lbl = `${dias[dt.getDay()]} ${dt.getDate()}`;
    const isFrost = d.tmin <= crop.frostThr;
    const ico = isFrost ? '❄️' : (d.rain >= 5 ? '🌧️' : (d.rain >= 1 ? '🌦️' : '☀️'));
    return `
      <div class="fc-day ${isFrost ? 'frost' : ''}">
        <b>${lbl}</b>
        <div style="font-size:17px;margin:2px 0">${ico}</div>
        <span style="color:var(--tq)">${d.rain.toFixed(1)} mm</span>
        <span>${Math.round(d.tmin)}° / ${Math.round(d.tmax)}°</span>
      </div>`;
  }).join('');
}

function syncStageButtons() {
  const target = curCut <= 6 ? 6 : (curCut <= 12 ? 9 : (curCut <= 18 ? 15 : 21));
  document.querySelectorAll('#stages .stage-btn').forEach(b => {
    b.classList.toggle('on', +b.dataset.cut === target);
  });
}

function fmtS(v) { return (v >= 0 ? '+' : '') + v.toFixed(3).replace('.', ','); }

function renderHonesto(blockForReg, isCurrentCamp) {
  const cw = VAL_DATA && VAL_DATA.control_walk_forward;
  const wf = cw ? `${fmtS(cw.control_walk_forward.rpss)} (IC 95 %: ${fmtS(cw.control_walk_forward.ic[0])} a ${fmtS(cw.control_walk_forward.ic[1])})` : 'cercano a 0';
  $('honest-note').innerHTML = `<b>Cómo leer esto:</b> son años reales parecidos, no una predicción. Al probar el método solo con años anteriores, no superó a la lluvia habitual de siempre (RPSS ${wf}). Por eso las barras mezclan lo observado en años parecidos con lo habitual.`;
  const reg = $('reg-note');
  const e = REG_DATA && REG_DATA.distritos && blockForReg && REG_DATA.distritos.find(d => d.id === blockForReg.id);
  if (isCurrentCamp && curCut === 9 && e && sourceMode === 'dist') {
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
  const rows = [
    ['Control con todos los años (optimista)', cw.control_en_muestra.rpss],
    ['Control walk-forward (honesto)', cw.control_walk_forward.rpss],
    ['Euclidiana (actual)', m.euc.rpss],
    ['Correlación', m.correlacion.rpss],
    ['Mahalanobis', m.mahalanobis.rpss],
    ['Con peso reciente', m.recencia.rpss],
    ['Euclidiana + RONI', m['euc+RONI'].rpss],
    ['Persistencia', m.persistencia.rpss],
    ['Solo RONI', m['solo-RONI'].rpss],
    ['Mezcla 25 % años parecidos + 75 % habitual (publicada)', m['analogos25+clim75'].rpss]
  ];
  const rel = VAL_DATA.confiabilidad_lluvia_baja.analogos_crudo.map(r => `${Math.round(r[0] * 100)}% → ${Math.round(r[1] * 100)}%`).join(' · ');
  box.innerHTML = `<h3 style="margin:14px 0 6px">Validación honesta (cortes 9–21, 109 distritos, 45 campañas)</h3>
    <table class="t"><tr><th>Método</th><th>RPSS vs climatología</th></tr>${rows.map(r => `<tr><td>${r[0]}</td><td><code>${fmtS(r[1])}</code></td></tr>`).join('')}</table>
    <p class="note">RPSS &gt; 0 = mejor que decir siempre «lo habitual». Ningún método supera a la climatología; la mezcla publicada nunca es peor. Probabilidad de lluvia baja, pronosticada → observada: ${rel}. Racha seca ≥ 3 décadas: BSS ${fmtS(rs.brier_skill)}.</p>`;
}

function evaluateActive() {
  const dataObj = activeDataObj();
  const refBlock = BLOCK_CACHE[curDist] || OFFLINE_BLOCK;
  const isCurrentCamp = curYear === 2026;
  const curRainSeries = dataObj.isPointMode ? dataObj.rain_cur : dataObj.rain_2026;
  const maxAllowedCut = isCurrentCamp ? Math.max(3, curRainSeries.length) : 21;
  if (curCut > maxAllowedCut) curCut = maxAllowedCut;
  if (curCut < 3) curCut = 3;

  $('sc').max = maxAllowedCut;
  $('sc').value = curCut;
  const fechaTxt = friendlyCutName(curCut);
  $('cut-lbl').textContent = `${fechaTxt} (${curCut * 10} días desde septiembre)`;
  syncStageButtons();
  renderTodayBanner(Math.max(3, curRainSeries.length));

  const ci = curCut - 3;
  let exclIdx = isCurrentCamp ? -1 : dataObj.years.indexOf(curYear);
  if (!isCurrentCamp && exclIdx < 0) exclIdx = dataObj.years.length - 1;

  const idxObj = buildCutVectors(dataObj, curCut, exclIdx);

  const qVec = new Array(curCut);
  if (dataObj.isPointMode) {
    const srcAnom = isCurrentCamp ? dataObj.anom_cur : dataObj.anom_loyo[exclIdx];
    for (let k = 0; k < curCut; k++) qVec[k] = srcAnom[k];
  } else {
    const scale = dataObj.scale_i8;
    if (isCurrentCamp) {
      for (let k = 0; k < curCut; k++) qVec[k] = dataObj.anom_2026_i8[k] * scale;
    } else {
      const off = (0 * dataObj.years.length + exclIdx) * 21;
      for (let k = 0; k < curCut; k++) qVec[k] = dataObj.anom_i8_flat[off + k] * scale;
    }
  }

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
    analogs.push({ d, ...m, year: dataObj.years[m.yrIdx] });
    if (analogs.length >= TOP_M_YEARS) break;
  }

  const medD = analogs.length ? analogs[Math.floor(analogs.length / 2)].d + 1e-6 : 1;
  const weights = analogs.map(a => Math.exp(-((a.d / medD) ** 2)));
  const wSum = weights.reduce((s, w) => s + w, 0) || 1;
  const probs = [0, 0, 0];
  analogs.forEach((a, i) => { probs[a.tercil] += weights[i] / wSum; });

  const d5Count = Math.max(1, Math.min(5, analogs.length));
  const d5Mean = analogs.slice(0, 5).reduce((s, a) => s + a.d, 0) / d5Count;
  const rpssVal = dataObj.rpss[ci];
  const d5Thr = dataObj.d5_p90[ci];

  const r1Pass = rpssVal > 0;
  const r2Pass = analogs.length >= MIN_ANALOGS;
  const r3Pass = d5Mean <= d5Thr;
  const allPass = r1Pass && r2Pass && r3Pass;

  const baseRate = dataObj.base_rate[ci];
  const probsCal = probs.map((p, i) => ALPHA_GEMELAS * p + (1 - ALPHA_GEMELAS) * baseRate[i]);
  const queryRain = isCurrentCamp ? curRainSeries : dataObj.rain_rep[exclIdx];
  const avgDry = analogs.reduce((s, a, i) => s + a.dry * (weights[i] / wSum), 0);
  const maxDry = analogs.length ? Math.max(...analogs.slice(0, 5).map(a => a.dry)) : 0;

  renderCropCards({
    dataObj,
    queryRain,
    meanRain: dataObj.mean_rep,
    curCutVal: curCut,
    allPass,
    probsCal,
    avgDry
  });
  renderForecast7(dataObj.isPointMode ? dataObj.forecast7 : null);

  const box = $('conf-box');
  box.className = 'conf-box ' + (allPass ? 'ok' : 'nosig');
  const pill = $('conf-pill');

  const campTxt = isCurrentCamp ? '2026 (actual)' : `${curYear}–${String(curYear + 1).slice(-2)}`;
  if (allPass) {
    $('conf-head').textContent = `Sí hay años parecidos en ${dataObj.n}`;
    pill.className = 'pill ok';
    pill.textContent = 'Evidencia útil';
    $('conf-why').textContent = `Para la campaña ${campTxt} hasta ${fechaTxt.toLowerCase()}, encontramos ${analogs.length} años pasados comparables. Son contexto histórico para conversar y planificar, no un pronóstico confirmado.`;
    $('prob-wrap').style.display = 'block';
  } else {
    $('conf-head').textContent = `Pocas coincidencias en ${dataObj.n}`;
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

  renderProbBars($('prob-bars'), probsCal, baseRate);
  $('prob-raw').textContent = `Años parecidos sin ajustar: ${probs.map(p => Math.round(p * 100) + '%').join(' · ')} (menos · normal · más lluvia). Se mezclan con lo habitual porque, probados con años anteriores, los años parecidos solos exageran.`;
  renderHonesto(refBlock, isCurrentCamp);
  $('dry-summary').textContent = `Pausas secas en los siguientes 2 meses: promedio ~${Math.round(avgDry * 10)} días seguidos (hasta ${maxDry * 10} días en los casos más parecidos).`;

  const ag = cropStageGuide(curCut, curCrop);
  $('agro-guide').innerHTML = `
    <div><b>🌱 Referencia agrícola — ${ag.etapa}</b></div>
    <div style="margin-top:4px;color:var(--mut)">${ag.foco}</div>
    <ul>${ag.items.map(it => `<li>${it}</li>`).join('')}</ul>`;

  const twinsRain = analogs.slice(0, 3).map(a => ({
    year: a.year,
    rain: dataObj.rain_rep[a.yrIdx]
  }));
  renderDecadalChart($('chart-dek'), {
    queryRain,
    meanRain: dataObj.mean_rep,
    twinsRain,
    cutLen: curCut,
    queryLabel: isCurrentCamp ? '2026' : `${curYear}`
  });

  $('tw').innerHTML = analogs.slice(0, 8).map(a => {
    const sim = Math.round(100 * Math.exp(-a.d / (Math.sqrt(curCut) * 1.4)));
    const rIdx = refBlock.years ? refBlock.years.indexOf(a.year) : -1;
    const roni = dataObj.roni_son ? dataObj.roni_son[a.yrIdx] : (rIdx >= 0 && refBlock.roni_son ? refBlock.roni_son[rIdx] : null);
    return `<tr>
      <td><b>${a.year}–${String(a.year + 1).slice(-2)}</b></td>
      <td>${friendlyEnso(roni)}</td>
      <td><b>${sim}%</b></td>
      <td><span class="tag ${TERCIL_CLS[a.tercil]}">${TERCIL_NAMES[a.tercil]}</span></td>
      <td>~${a.dry * 10} días</td>
    </tr>`;
  }).join('');

  if (!dataObj.isPointMode) {
    renderZona(dataObj, analogs.slice(0, 3), curCut, allPass, (lLayers[dataObj.id] && lLayers[dataObj.id].getLatLngs) ? lLayers[dataObj.id].getLatLngs() : null);
    renderHermanos(dataObj, isCurrentCamp ? 2026 : curYear, curCut, { select: selectDistrict, layers: lLayers, map: lMap, dist: G.dist });
  } else {
    renderZona(refBlock, analogs.slice(0, 3), curCut, allPass, (lLayers[refBlock.id] && lLayers[refBlock.id].getLatLngs) ? lLayers[refBlock.id].getLatLngs() : null);
    renderHermanos(refBlock, isCurrentCamp ? 2026 : curYear, curCut, { select: selectDistrict, layers: lLayers, map: lMap, dist: G.dist });
  }

  $('base-note').textContent = `En un año cualquiera en ${dataObj.n}, lo habitual para los próximos 2 meses es: ${Math.round(baseRate[0]*100)}% menos lluvia · ${Math.round(baseRate[1]*100)}% normal · ${Math.round(baseRate[2]*100)}% más lluvia.`;

  const roni26 = dataObj.roni_2026 ?? refBlock.roni_2026 ?? '–';
  $('tech-rules-detail').innerHTML =
    `<b>Métricas de control:</b> corte = <code>${curCut}D</code> | <code>RPSS = ${rpssVal >= 0 ? '+' : ''}${rpssVal.toFixed(3)}</code> | ` +
    `<code>d₅ = ${d5Mean.toFixed(2)}</code> (umbral P90 = <code>${d5Thr.toFixed(2)}</code>) | ` +
    `RONI (SON 2026) = <code>+${roni26}</code>.`;
  $('mb').textContent = idxObj.X.length.toLocaleString('es');
  $('mv').textContent = cnt.toLocaleString('es');
  $('mt').textContent = ms.toFixed(2);
  $('tech-info').textContent = dataObj.isPointMode
    ? `Consulta puntual vía API Open-Meteo (${dataObj.n}, ${dataObj.years.length} campañas anuales completas indexadas en VP-Tree en ${ms.toFixed(2)} ms; ${cnt} distancias calculadas).`
    : `Bloque int8 de ${dataObj.n} (${dataObj.n_celdas_distrito} celdas en el distrito, ${dataObj.n_vecinos_esp} vecinas <=25 km). El VP-Tree evitó ${Math.round(100 * (1 - cnt / Math.max(1, idxObj.X.length)))}% de comparaciones exactas.`;

  document.querySelectorAll('#cases button').forEach(b => b.classList.toggle('on', +b.dataset.yr === curYear));
  $('sy').value = curYear;

  const srcBadge = $('src');
  if (dataObj.isPointMode) {
    srcBadge.className = 'srcb';
    srcBadge.textContent = `API en vivo (1981–${dataObj.latestDate}) · ${dataObj.n}`;
  } else if (offlineMode) {
    srcBadge.className = 'srcb off';
    srcBadge.textContent = `Modo sin conexión (${dataObj.n})`;
  } else {
    srcBadge.className = 'srcb';
    srcBadge.textContent = `Historial distrital 1981–nov 2026 · ${dataObj.n}`;
  }
}

/* ═══════════════════════════════════════════════════════════════
   5. BENCHMARK EN NAVEGADOR (VP-TREE, MVP-TREE, BKT, HNSW)
   ═══════════════════════════════════════════════════════════════ */

function runBrowserBench() {
  const dataObj = activeDataObj();
  const idxObj = buildCutVectors(dataObj, curCut, -1);
  const { X, tree } = idxObj;
  const n = X.length;
  const k = Math.min(10, n);
  const qCount = Math.min(60, n);
  const Q = Array.from({ length: qCount }, (_, i) => X[Math.floor(rng(i + 19)() * n)]);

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
  ) / Math.max(1, Q.length * k);

  let html = `<table>
    <thead><tr><th>Método (en ${curCut}D, N=${n})</th><th>ms/consulta</th><th>distancias</th><th>recall@${k}</th><th>construcción</th></tr></thead>
    <tbody>
      <tr><td>Fuerza bruta</td><td>${b[0].toFixed(3)}</td><td>${Math.round(b[1]).toLocaleString('es')}</td><td>100.0%</td><td>–</td></tr>
      <tr><td>VP-Tree propio</td><td>${v[0].toFixed(3)}</td><td>${Math.round(v[1]).toLocaleString('es')}</td><td>100.0%</td><td>rápido</td></tr>
      <tr><td>MVP-Tree propio (2 pivotes)</td><td>${m[0].toFixed(3)}</td><td>${Math.round(m[1]).toLocaleString('es')}</td><td>${mvOk ? '100.0%' : 'revisar'}</td><td>rápido</td></tr>
      <tr><td>HNSW propio (ef=40)</td><td>${h[0].toFixed(3)}</td><td>${Math.round(h[1]).toLocaleString('es')}</td><td>${(rec * 100).toFixed(1)}%</td><td>${Math.round(hb)} ms</td></tr>
    </tbody>
  </table>`;

  html += `<p class="note" style="margin:8px 0 3px"><b>BKT sobre cadenas Baja/Normal/Alta</b> (distancia Hamming, rango ≤ ${R} década). Distancias: <b>${Math.round(bd)}</b> de ${n.toLocaleString('es')} (${(100 * bd / Math.max(1, n)).toFixed(1)}%) · ${bms.toFixed(3)} ms · ${bOk ? 'idéntico a fuerza bruta' : 'revisar'}.</p>`;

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
   6. SELECCIÓN (DISTRITO / PUNTO EXACTO / GPS / CULTIVO) E INIT
   ═══════════════════════════════════════════════════════════════ */

function setSourceMode(mode) {
  sourceMode = mode;
  $('src-dist').classList.toggle('on', mode === 'dist');
  $('src-point').classList.toggle('on', mode === 'point');
  const ps = $('point-status');
  if (mode === 'dist') {
    ps.style.display = 'none';
    ps.className = 'point-banner';
    curPointData = null;
    if (lPointMarker && lMap && lMap.hasLayer(lPointMarker)) {
      lMap.removeLayer(lPointMarker);
    }
  } else {
    ps.style.display = 'block';
    ps.className = 'point-banner';
    ps.innerHTML = '📍 <b>Modo punto exacto activo:</b> haz clic sobre tu comunidad o chacra en el mapa real/satelital (o presiona «📡 Usar mi GPS»).';
  }
  paintMap();
}

function setCrop(cropKey) {
  if (!CROPS[cropKey]) return;
  curCrop = cropKey;
  document.querySelectorAll('#crops .crop-btn').forEach(b => {
    b.classList.toggle('on', b.dataset.crop === cropKey);
  });
  evaluateActive();
}

async function selectDistrict(id) {
  setSourceMode('dist');
  curDist = id;
  markDistrict(id);
  const block = await loadDistrictBlock(id);
  if (offlineMode && id !== block.id) {
    curDist = block.id;
    markDistrict(curDist);
  }
  paintMap();
  evaluateActive();
}

async function selectExactPoint(lat, lon, label = '') {
  sourceMode = 'point';
  $('src-dist').classList.remove('on');
  $('src-point').classList.add('on');
  markExactPoint(lat, lon, label);

  const ps = $('point-status');
  ps.style.display = 'block';
  ps.className = 'point-banner loading';
  ps.innerHTML = '📡 Consultando 45 años de historia diaria (ERA5-Land) y pronóstico de 7 días en Open-Meteo…';

  try {
    const pt = await consultarPuntoExacto(lat, lon, label);
    curPointData = pt;
    markExactPoint(pt.lat, pt.lon, pt.n);
    ps.className = 'point-banner';
    ps.innerHTML = `✅ <b>${pt.n}</b> listo · Datos reales hasta <b>${pt.latestDate}</b> + pronóstico 7 días indexado en VP-Tree.`;
    if (curYear === 2026) {
      curCut = Math.min(curCut, pt.rain_cur.length);
    }
    paintMap();
    evaluateActive();
  } catch (err) {
    ps.className = 'point-banner err';
    ps.innerHTML = `❌ No se pudo consultar este punto (${err.message}). Revisa tu conexión o usa un distrito.`;
  }
}

function useGpsLocation() {
  if (!navigator.geolocation) {
    const ps = $('point-status');
    ps.style.display = 'block';
    ps.className = 'point-banner err';
    ps.textContent = 'Tu navegador o dispositivo no soporta geolocalización GPS.';
    return;
  }
  setSourceMode('point');
  const ps = $('point-status');
  ps.style.display = 'block';
  ps.className = 'point-banner loading';
  ps.textContent = '📡 Obteniendo tu ubicación GPS…';

  navigator.geolocation.getCurrentPosition(
    pos => {
      const { latitude, longitude } = pos.coords;
      if (lMap) lMap.setView([latitude, longitude], 12);
      selectExactPoint(latitude, longitude, 'Mi parcela (GPS)');
    },
    err => {
      ps.className = 'point-banner err';
      ps.textContent = `No se pudo leer tu GPS (${err.message}). Toca tu chacra directamente en el mapa.`;
    },
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

async function init() {
  renderTodayBanner(OFFLINE_BLOCK.rain_2026 ? OFFLINE_BLOCK.rain_2026.length : 9);
  buildMap();
  setupMapEvents();
  setBasemap('osm');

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

  const yrOpts = ['<option value="2026">2026 (en curso)</option>'];
  for (let y = 2025; y >= 1981; y--) {
    yrOpts.push(`<option value="${y}">${y}–${String(y + 1).slice(-2)}</option>`);
  }
  $('sy').innerHTML = yrOpts.join('');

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

  document.querySelectorAll('#crops .crop-btn').forEach(btn => {
    btn.onclick = () => setCrop(btn.dataset.crop);
  });
  $('src-dist').onclick = () => selectDistrict(curDist);
  $('src-point').onclick = () => setSourceMode('point');
  $('btn-gps').onclick = useGpsLocation;

  $('sd').onchange = e => selectDistrict(+e.target.value);
  $('sy').onchange = e => { curYear = +e.target.value; evaluateActive(); };
  $('sc').oninput  = e => { curCut = +e.target.value; paintMap(); evaluateActive(); };

  document.querySelectorAll('#stages .stage-btn').forEach(btn => {
    btn.onclick = () => {
      const targetCut = +btn.dataset.cut;
      const dataObj = activeDataObj();
      const max2026 = Math.max(3, (dataObj.isPointMode ? dataObj.rain_cur : dataObj.rain_2026).length);
      if (curYear === 2026 && targetCut > max2026) {
        curYear = dataObj.years[dataObj.years.length - 1] || 2025;
      }
      curCut = targetCut;
      paintMap();
      evaluateActive();
    };
  });

  document.querySelectorAll('#cases button').forEach(btn => {
    btn.onclick = () => {
      curYear = +btn.dataset.yr;
      if (curYear === 2026) {
        const dataObj = activeDataObj();
        const curArr = dataObj.isPointMode ? dataObj.rain_cur : dataObj.rain_2026;
        curCut = curArr ? Math.max(3, curArr.length) : 9;
        paintMap();
      }
      evaluateActive();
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
    $('bo').textContent = 'Midiendo VP-Tree, MVP-Tree, BKT y HNSW en tu navegador…';
    setTimeout(runBrowserBench, 25);
  };
  $('btn-dl').onclick = () => {
    const dObj = activeDataObj();
    const blob = new Blob([JSON.stringify(dObj, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `campanas_gemelas_${dObj.n.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.json`;
    a.click();
  };

  const params = new URLSearchParams(location.search);
  const qd = parseInt(params.get('d'), 10);
  await selectDistrict(Number.isInteger(qd) && qd >= 0 && qd < G.dist.length ? qd : OFFLINE_BLOCK.id);
  if (params.get('modo') === 'punto') {
    setSourceMode('point');
  }
}

document.addEventListener('DOMContentLoaded', init);
