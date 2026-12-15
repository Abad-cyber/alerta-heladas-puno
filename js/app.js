/**
 * app.js — Lógica principal de «Campañas Gemelas Puno» (Explorar mapa-primero)
 * Integra:
 *   1. Pronóstico 0–7 días + humedad del suelo y nubosidad (Open-Meteo Forecast)
 *   2. Historial 1981–hoy por punto exacto (ERA5-Land) o por distrito (CHIRPS v3 int8) indexado con VP-Tree
 *   3. Motor de síntesis y recomendaciones generales por actividad (js/recomendaciones.js)
 */

import { build, knn }                        from './vptree.js';
import { G }                                 from './mapa.js';
import { renderDecadalChart }                from './graficos.js';
import { OFFLINE_BLOCK }                     from './offline_sample.js';
import { renderZona }                        from './zona.js';
import { nasaTpl }                           from './nasa.js';
import { consultarPuntoExacto, consultarPronostico7d } from './punto_api.js';
import { ICO, weatherIcon }                  from './iconos.js';
import { ACTIVITIES, generarSintesis }       from './recomendaciones.js';

/* ═══════════════════════════════════════════════════════════════
   1. CONFIGURACIÓN Y ESTADO
   ═══════════════════════════════════════════════════════════════ */

const TOP_M_YEARS   = 15;
const MIN_ANALOGS   = 10;
const FROST_THR_C   = 0;
const ALPHA_GEMELAS = 0.25;
const TERCIL_NAMES  = ['Menos lluvia', 'Normal', 'Más lluvia'];
const TERCIL_CLS    = ['bajo', 'normal', 'alto'];
const LAST_KEY      = 'cg_last_place_v1';

const $ = id => document.getElementById(id);

let UTIL_DATA    = null;
let curDist      = 0;
let curYear      = 2026;
let curCut       = 9;
let baseMode     = 'sat';    // 'sat' | 'osm' | 'nasa' | 'svg'
let sourceMode   = 'dist';   // 'dist' | 'point'
let curAct       = 'general';
let curPointData = null;
let curDistrictFc = null;
let curSynthesis = null;
let offlineMode  = false;
let hasSelection = false;
let activeReqId  = 0;

let lMap          = null;
let lLayers       = [];
let lTiles        = {};
let lPointMarker  = null;
let lRangeCircle  = null;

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

function friendlyEnso(roni) {
  if (roni == null) return 'Año normal';
  if (roni >= 1.5)  return 'El Niño fuerte';
  if (roni >= 0.5)  return 'El Niño';
  if (roni <= -1.5) return 'La Niña fuerte';
  if (roni <= -0.5) return 'La Niña';
  return 'Año normal';
}

function nearestDistrictId(lat, lon) {
  let bestId = 0, bestD = Infinity;
  for (let i = 0; i < G.dist.length; i++) {
    const d = (lat - G.dist[i].lat) ** 2 + (lon - G.dist[i].lon) ** 2;
    if (d < bestD) { bestD = d; bestId = i; }
  }
  return bestId;
}

function setStatus(type, msg) {
  const el = $('point-status');
  if (!el) return;
  if (!msg) {
    el.className = 'status-msg';
    el.textContent = '';
    return;
  }
  el.className = `status-msg ${type}`;
  el.textContent = msg;
}

function saveLastPlace(obj) {
  try { localStorage.setItem(LAST_KEY, JSON.stringify(obj)); } catch {}
}

function loadLastPlace() {
  try {
    const raw = localStorage.getItem(LAST_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/* ═══════════════════════════════════════════════════════════════
   2. MAPA PROTAGONISTA (LEAFLET + RESPALDO SVG)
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

function buildLeafletMap() {
  if (typeof L === 'undefined') return false;
  try {
    $('lmap').style.display = 'block';
    $('map').style.display  = 'none';

    lMap = L.map('lmap', { zoomControl: true, attributionControl: true }).fitBounds([[-17.25, -71.25], [-13.15, -68.95]]);

    lTiles.sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 18,
      attribution: '© Esri World Imagery'
    });
    lTiles.osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '© OpenStreetMap'
    });
    const f = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
    lTiles.nasa = L.layerGroup([
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 18 })
    ]);
    nasaTpl(f, 6).then(r => {
      if (r) lTiles.nasa.addLayer(L.tileLayer(r.url, { maxNativeZoom: 9, maxZoom: 12, opacity: 0.85, attribution: 'NASA GIBS · ' + r.date }));
    });
    lTiles.sat.addTo(lMap);

    lLayers = G.dist.map((d, id) => {
      const rings = svgPathToRings(d.d);
      const layer = rings.length
        ? L.polygon(rings, { color: '#F4EDE4', weight: 0.9, opacity: 0.35, fillColor: '#E09F3E', fillOpacity: 0.06 })
        : L.circleMarker([d.lat, d.lon], { radius: 5, color: '#F4EDE4', weight: 1, fillColor: '#E09F3E', fillOpacity: 0.25 });
      layer.bindTooltip(`<b>${d.n}</b> · Toca aquí para ver el clima`, { sticky: true });
      layer.on('click', e => {
        if (e && e.originalEvent) L.DomEvent.stopPropagation(e.originalEvent);
        if (e && e.latlng) {
          selectExactPoint(e.latlng.lat, e.latlng.lng, `Zona ${d.n}`);
        } else {
          selectDistrict(id);
        }
      });
      layer.addTo(lMap);
      return layer;
    });

    lMap.on('click', e => {
      if (e && e.latlng) selectExactPoint(e.latlng.lat, e.latlng.lng);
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

  $('base-sat').classList.toggle('on', mode === 'sat');
  $('base-osm').classList.toggle('on', mode === 'osm');
  $('base-nasa').classList.toggle('on', mode === 'nasa');
  $('base-svg').classList.toggle('on', mode === 'svg');
  $('nasa-cap').style.display = mode === 'nasa' ? 'inline' : 'none';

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
      ['sat', 'osm', 'nasa'].forEach(k => {
        if (lTiles[k] && lMap.hasLayer(lTiles[k])) lMap.removeLayer(lTiles[k]);
      });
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
  h += `<path class="pv" d="${G.prov}"/><path class="dp" d="${G.dep}"/>`;
  h += G.plab.map(p => `<text class="pl" x="${p.x}" y="${p.y}">${p.n}</text>`).join('');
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
      tip.innerHTML = `<b>${G.dist[id].n}</b> · ${G.dist[id].p}`;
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
    const [px, py] = pt(e);
    const [lat, lon] = invLatLng(px, py);
    const dEl = e.target.closest('.d');
    if (dEl && offlineMode) {
      selectDistrict(+dEl.dataset.i);
      return;
    }
    const hint = dEl ? `Zona ${G.dist[+dEl.dataset.i].n}` : '';
    selectExactPoint(lat, lon, hint);
  };
  window.addEventListener('resize', view);
}

function paintMap() {
  const isLightMap = baseMode === 'osm';
  lLayers.forEach((layer, j) => {
    const isSel = sourceMode === 'dist' && hasSelection && j === curDist;
    layer.setStyle({
      color: isSel ? '#E09F3E' : (isLightMap ? '#5a4e42' : '#F4EDE4'),
      opacity: isSel ? 0.95 : 0.35,
      weight: isSel ? 2.4 : 0.9,
      fillColor: '#E09F3E',
      fillOpacity: isSel ? 0.16 : 0.04
    });
  });
}

function markSpotOnMap(lat, lon, label) {
  const [px, py] = pj(lon, lat);
  const s = $('sel');
  s.querySelectorAll('circle').forEach(c => { c.setAttribute('cx', px); c.setAttribute('cy', py); });
  const t = s.querySelector('text');
  t.setAttribute('x', px + 10);
  t.setAttribute('y', py - 10);
  t.textContent = label || '';

  if (lMap && typeof L !== 'undefined') {
    if (lPointMarker && lMap.hasLayer(lPointMarker)) lMap.removeLayer(lPointMarker);
    if (lRangeCircle && lMap.hasLayer(lRangeCircle)) lMap.removeLayer(lRangeCircle);

    lRangeCircle = L.circle([lat, lon], {
      radius: 5500,
      color: '#4EA8A3',
      weight: 1.5,
      dashArray: '5 5',
      fillColor: '#4EA8A3',
      fillOpacity: 0.08
    }).addTo(lMap);

    lPointMarker = L.circleMarker([lat, lon], {
      radius: 7,
      color: '#FFFFFF',
      weight: 2.5,
      fillColor: '#E09F3E',
      fillOpacity: 1
    }).bindTooltip(`<b>${label}</b><br>Entorno aproximado (~5–11 km)`).addTo(lMap);
    lPointMarker.bringToFront();
  }
}

/* ═══════════════════════════════════════════════════════════════
   3. CARGA DE DATOS Y BÚSQUEDA VP-TREE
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
      meta.push({ yrIdx: yi, cellIdx: 0, tercil: tercilY[yi], dry: dryY[yi] });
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
        meta.push({ yrIdx: yi, cellIdx: c, tercil: dataObj.tercil_flat[tPos], dry: dataObj.dry_flat[tPos] });
      }
    }
  }

  const ids = X.map((_, i) => i);
  const tree = build(ids, X, rng(7));
  return INDEX_CACHE[key] = { X, meta, tree };
}

/* ═══════════════════════════════════════════════════════════════
   4. RENDERIZADO DE RESULTADOS CLAROS PARA EL AGRICULTOR
   ═══════════════════════════════════════════════════════════════ */

function renderForecastUI(fc7) {
  const wrap = $('fc7-wrap');
  const hero = $('fc7-hero');
  const rest = $('fc7-rest');
  if (!fc7 || !fc7.length) {
    wrap.style.display = 'none';
    hero.innerHTML = '';
    rest.innerHTML = '';
    return;
  }

  wrap.style.display = 'block';
  const diasCortos = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
  const relNames = ['Hoy', 'Mañana', 'Pasado mañana'];

  hero.innerHTML = fc7.slice(0, 3).map((d, idx) => {
    const dt = new Date(d.date + 'T12:00:00');
    const isFrost = d.tmin <= FROST_THR_C;
    const rainLabel = d.rain < 0.3
      ? 'Sin lluvia (0 mm)'
      : `${d.rain >= 6 ? 'Lluvia fuerte' : 'Lluvia ligera'} · ${d.rain.toFixed(1)} mm`;
    const probTxt = (d.prob != null && d.prob >= 25) ? ` (${Math.round(d.prob)}% chance)` : '';
    const subMeta = isFrost
      ? `<span style="color:var(--alert);font-weight:600">Posible helada</span>`
      : `<span>${d.wind != null && d.wind >= 25 ? `Viento ${Math.round(d.wind)} km/h` : ''}</span>`;
    return `
      <div class="fc-big ${isFrost ? 'frost' : ''}">
        <div class="fc-big-head">
          <b>${relNames[idx]} · ${diasCortos[dt.getDay()]} ${dt.getDate()}</b>
          ${weatherIcon(d, FROST_THR_C, 24)}
        </div>
        <div class="fc-big-rain">${rainLabel}${probTxt ? `<small style="font-weight:500;color:var(--mut)">${probTxt}</small>` : ''}</div>
        <div class="fc-big-meta">
          <span>Noche ${Math.round(d.tmin)} °C · Día ${Math.round(d.tmax)} °C</span>
          ${subMeta}
        </div>
      </div>`;
  }).join('');

  rest.innerHTML = fc7.slice(3, 7).map(d => {
    const dt = new Date(d.date + 'T12:00:00');
    const isFrost = d.tmin <= FROST_THR_C;
    return `
      <div class="fc-small ${isFrost ? 'frost' : ''}">
        <b>${diasCortos[dt.getDay()]} ${dt.getDate()}</b>
        <div style="margin:4px 0">${weatherIcon(d, FROST_THR_C, 20)}</div>
        <span class="rain-sm">${d.rain < 0.3 ? '0 mm' : `${d.rain.toFixed(1)} mm`}${d.prob != null && d.prob >= 30 ? ` · ${Math.round(d.prob)}%` : ''}</span>
        <span>${Math.round(d.tmin)}° / ${Math.round(d.tmax)}°</span>
      </div>`;
  }).join('');
}

function renderActivityTabs() {
  const tabs = $('act-tabs');
  tabs.innerHTML = ACTIVITIES.map(a =>
    `<button type="button" class="ui-btn ${a.id === curAct ? 'on' : ''}" data-act="${a.id}">${a.label}</button>`
  ).join('');
  tabs.querySelectorAll('button').forEach(btn => {
    btn.onclick = () => {
      curAct = btn.dataset.act;
      renderActivityTabs();
      if (curSynthesis && curSynthesis.activities) {
        $('act-body').textContent = curSynthesis.activities[curAct] || curSynthesis.activities.general;
      }
    };
  });
  if (curSynthesis && curSynthesis.activities) {
    $('act-body').textContent = curSynthesis.activities[curAct] || curSynthesis.activities.general;
  }
}

function evaluateActive() {
  if (!hasSelection) return;

  const dataObj = activeDataObj();
  const refBlock = BLOCK_CACHE[curDist] || OFFLINE_BLOCK;
  const curRainSeries = dataObj.isPointMode ? dataObj.rain_cur : dataObj.rain_2026;
  curCut = Math.max(3, curRainSeries ? curRainSeries.length : 9);

  const ci = curCut - 3;
  const idxObj = buildCutVectors(dataObj, curCut, -1);

  const qVec = new Array(curCut);
  if (dataObj.isPointMode) {
    for (let k = 0; k < curCut; k++) qVec[k] = dataObj.anom_cur[k];
  } else {
    const scale = dataObj.scale_i8;
    for (let k = 0; k < curCut; k++) qVec[k] = dataObj.anom_2026_i8[k] * scale;
  }

  const rawHits = knn(idxObj.tree, idxObj.X, qVec, Math.min(250, idxObj.X.length));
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
  const allPass = (dataObj.rpss[ci] > 0) && (analogs.length >= MIN_ANALOGS) && (d5Mean <= dataObj.d5_p90[ci]);

  const baseRate = dataObj.base_rate[ci];
  const probsCal = probs.map((p, i) => ALPHA_GEMELAS * p + (1 - ALPHA_GEMELAS) * baseRate[i]);
  const avgDry = analogs.reduce((s, a, i) => s + a.dry * (weights[i] / wSum), 0);
  const maxDry = analogs.length ? Math.max(...analogs.slice(0, 5).map(a => a.dry)) : 0;

  const forecast7 = dataObj.isPointMode ? dataObj.forecast7 : (curDistrictFc ? curDistrictFc.forecast7 : []);
  const soilMoisturePct = dataObj.isPointMode ? dataObj.soilMoisturePct : (curDistrictFc ? curDistrictFc.soilMoisturePct : null);
  const todayWeather = dataObj.isPointMode ? dataObj.todayWeather : (curDistrictFc ? curDistrictFc.todayWeather : null);

  curSynthesis = generarSintesis({
    queryRain: curRainSeries,
    meanRain: dataObj.mean_rep,
    curCutVal: curCut,
    soilMoisturePct,
    forecast7,
    allPass,
    probsCal,
    avgDry
  });

  // Mostrar resultados
  $('empty-state').style.display = 'none';
  $('results-wrap').style.display = 'block';

  const vBox = $('verdict-box');
  vBox.className = `verdict ${curSynthesis.level}`;
  const vPill = $('verdict-pill');
  vPill.className = `v-badge ${curSynthesis.level}`;
  vPill.innerHTML = (curSynthesis.level === 'ok' ? ICO.check(14) : ICO.alert(14)) + `<span>${curSynthesis.statusLabel}</span>`;
  $('verdict-title').textContent = curSynthesis.verdictTitle;
  $('verdict-sub').textContent = curSynthesis.verdictSub;
  $('verdict-tags').innerHTML = curSynthesis.signals.map(sg => `<span class="v-tag">${sg}</span>`).join('');

  // 3 KPIs clave
  const rainCls = curSynthesis.diffPct < -25 ? 'alert' : (curSynthesis.diffPct < -10 ? 'warn' : 'good');
  const rainSub = curSynthesis.diffPct < -10
    ? `${Math.abs(curSynthesis.diffPct)}% menos de lo normal (${Math.round(curSynthesis.sumM)} mm)`
    : (curSynthesis.diffPct > 10
      ? `${curSynthesis.diffPct}% más que otros años (${Math.round(curSynthesis.sumM)} mm)`
      : `Parecido a lo normal (${Math.round(curSynthesis.sumM)} mm)`);

  let soilVal = 'Sin dato', soilSub = 'Requiere conexión para ver hoy', soilCls = '';
  if (soilMoisturePct != null) {
    soilVal = `${soilMoisturePct}%`;
    if (soilMoisturePct < 18) { soilSub = 'Tierra seca hoy'; soilCls = 'alert'; }
    else if (soilMoisturePct < 30) { soilSub = 'Humedad media hoy'; soilCls = 'warn'; }
    else { soilSub = 'Tierra con buena humedad'; soilCls = 'good'; }
  }

  let frostVal = 'Sin dato', frostSub = 'Sin conexión al pronóstico', frostCls = '';
  if (forecast7 && forecast7.length) {
    frostVal = `${curSynthesis.minT7.toFixed(1)} °C`;
    if (curSynthesis.coldDays > 0) {
      frostSub = `${curSynthesis.coldDays} madrugada(s) con posible helada`;
      frostCls = 'alert';
    } else if (curSynthesis.minT7 <= 2) {
      frostSub = `Noches frías${todayWeather && todayWeather.cloud != null ? ` (nubes ${Math.round(todayWeather.cloud)}%)` : ''}`;
      frostCls = 'warn';
    } else {
      frostSub = 'Sin riesgo de helada estos días';
      frostCls = 'good';
    }
  }

  $('kpi-grid').innerHTML = `
    <div class="kpi-card ${rainCls}">
      <span class="k-top">${ICO.rain(16, 'i-rain')} Lluvia de la temporada</span>
      <b class="k-val">${Math.round(curSynthesis.sumQ)} mm</b>
      <span class="k-sub">${rainSub}</span>
    </div>
    <div class="kpi-card ${soilCls}">
      <span class="k-top">${ICO.droplet(16, 'i-rain')} Humedad de la tierra hoy</span>
      <b class="k-val">${soilVal}</b>
      <span class="k-sub">${soilSub}</span>
    </div>
    <div class="kpi-card ${frostCls}">
      <span class="k-top">${ICO.frost(16, curSynthesis.coldDays > 0 ? 'i-frost' : 'i-mut')} Frío más fuerte (7 días)</span>
      <b class="k-val">${frostVal}</b>
      <span class="k-sub">${frostSub}</span>
    </div>`;

  renderForecastUI(forecast7);
  renderActivityTabs();

  // Referencia histórica simplificada (barra de 3 tramos + 4 años cortos)
  const pct = probsCal.map(p => Math.round(p * 100));
  const fixSum = 100 - (pct[0] + pct[1] + pct[2]);
  pct[1] += fixSum;

  $('hist-conf').textContent = allPass
    ? `De los ${analogs.length} años pasados que empezaron como este, así siguieron los próximos 2 meses:`
    : 'En años anteriores esta zona no siguió un patrón único; guíate principalmente por el pronóstico de los próximos 7 días:';

  $('hist-bar').innerHTML = `
    <div class="h-seg bajo" style="width:${pct[0]}%" title="Menos lluvia: ${pct[0]}%">${pct[0] >= 12 ? `${pct[0]}%` : ''}</div>
    <div class="h-seg normal" style="width:${pct[1]}%" title="Normal: ${pct[1]}%">${pct[1] >= 12 ? `${pct[1]}%` : ''}</div>
    <div class="h-seg alto" style="width:${pct[2]}%" title="Más lluvia: ${pct[2]}%">${pct[2] >= 12 ? `${pct[2]}%` : ''}</div>`;

  $('hist-leg').innerHTML = `
    <span><i style="background:var(--alert)"></i>Menos lluvia: <b>${pct[0]}%</b></span>
    <span><i style="background:var(--warn)"></i>Normal: <b>${pct[1]}%</b></span>
    <span><i style="background:var(--water)"></i>Más lluvia: <b>${pct[2]}%</b></span>`;

  $('dry-summary').textContent = `En esos años parecidos, las pausas sin buena lluvia duraron unos ~${Math.round(avgDry * 10)} días seguidos (hasta ~${maxDry * 10} días en los más secos).`;

  $('tw-short').innerHTML = analogs.slice(0, 4).map(a => {
    const rIdx = refBlock.years ? refBlock.years.indexOf(a.year) : -1;
    const roni = dataObj.roni_son ? dataObj.roni_son[a.yrIdx] : (rIdx >= 0 && refBlock.roni_son ? refBlock.roni_son[rIdx] : null);
    return `
      <div class="tw-card">
        <b>${a.year}–${String(a.year + 1).slice(-2)} (${friendlyEnso(roni)})</b>
        <span>${TERCIL_NAMES[a.tercil]} · ~${a.dry * 10} días sin lluvia</span>
      </div>`;
  }).join('');

  // Sección "Tu zona en detalle"
  try {
    const zonaBlock = dataObj.isPointMode ? refBlock : dataObj;
    renderZona(zonaBlock, analogs.slice(0, 3), curCut, allPass, (lLayers[zonaBlock.id] && lLayers[zonaBlock.id].getLatLngs) ? lLayers[zonaBlock.id].getLatLngs() : null);
  } catch (err) {
    console.warn('renderZona omitido:', err);
  }

  // Acordeón detallado opcional
  const twinsRain = analogs.slice(0, 3).map(a => ({ year: a.year, rain: dataObj.rain_rep[a.yrIdx] }));
  renderDecadalChart($('chart-dek'), {
    queryRain: curRainSeries,
    meanRain: dataObj.mean_rep,
    twinsRain,
    cutLen: curCut,
    queryLabel: 'Actual'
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

  $('base-note').textContent = `Comportamiento habitual en esta zona para las siguientes 8 semanas: ${Math.round(baseRate[0]*100)}% menos lluvia · ${Math.round(baseRate[1]*100)}% normal · ${Math.round(baseRate[2]*100)}% más lluvia.`;
}

/* ═══════════════════════════════════════════════════════════════
   5. SELECCIÓN DE UBICACIÓN Y ARRANQUE
   ═══════════════════════════════════════════════════════════════ */

async function selectDistrict(id) {
  const reqId = ++activeReqId;
  sourceMode = 'dist';
  curPointData = null;
  hasSelection = true;
  curDist = id;
  $('sd').value = id;

  const d = G.dist[id];
  $('mn').textContent = `${d.n}, ${d.p}`;
  $('ms').textContent = `Distrito seleccionado · Entorno aproximado (~5–11 km)`;
  markSpotOnMap(d.lat, d.lon, d.n);
  if (lMap) lMap.panTo([d.lat, d.lon]);
  paintMap();

  setStatus('loading', `Cargando historial y pronóstico de los próximos 7 días para ${d.n}…`);
  const [block, fcRes] = await Promise.all([
    loadDistrictBlock(id),
    consultarPronostico7d(d.lat, d.lon).catch(() => null)
  ]);
  if (reqId !== activeReqId) return;

  if (offlineMode && id !== block.id) {
    curDist = block.id;
  }
  curDistrictFc = fcRes;
  saveLastPlace({ type: 'dist', id: curDist, label: d.n });
  setStatus(fcRes ? 'ready' : '', fcRes ? `Pronóstico en vivo y referencia histórica listos para ${d.n}.` : '');
  evaluateActive();
}

async function selectExactPoint(lat, lon, label = '') {
  const reqId = ++activeReqId;
  sourceMode = 'dist';
  curPointData = null;
  hasSelection = true;
  const nearId = nearestDistrictId(lat, lon);
  curDist = nearId;
  $('sd').value = '';

  const showLabel = label || `Zona elegida (${Math.abs(lat).toFixed(2)}° S, ${Math.abs(lon).toFixed(2)}° O)`;
  $('mn').textContent = showLabel;
  $('ms').textContent = `Datos del clima para tu zona (unos 5 a 10 km alrededor)`;
  markSpotOnMap(lat, lon, showLabel);
  if (lMap) lMap.panTo([lat, lon]);
  paintMap();

  setStatus('loading', 'Buscando el clima de los próximos 7 días y la humedad de la tierra…');
  const [fcRes] = await Promise.all([
    consultarPronostico7d(lat, lon).catch(() => null),
    loadDistrictBlock(nearId)
  ]);
  if (reqId !== activeReqId) return;

  // Mostrar de inmediato (< 1s): pronóstico 7d exacto + historial zonal (~5 km)
  curDistrictFc = fcRes;
  saveLastPlace({ type: 'point', lat: +lat.toFixed(4), lon: +lon.toFixed(4), label: showLabel });
  evaluateActive();

  if (fcRes) {
    setStatus('ready', `Clima actualizado hasta el ${fcRes.latestDate} para esta zona.`);
  } else {
    setStatus('err', `Sin conexión al pronóstico en vivo; mostrando historia de ${G.dist[nearId].n}.`);
  }

  // En segundo plano (no bloquea la pantalla): intentar serie ERA5 1981-hoy específica de la coordenada
  consultarPuntoExacto(lat, lon, showLabel, fcRes)
    .then(pt => {
      if (reqId !== activeReqId) return;
      curPointData = pt;
      sourceMode = 'point';
      setStatus('ready', `Clima e historia completa de este lugar actualizados hasta el ${pt.latestDate}.`);
      evaluateActive();
    })
    .catch(() => {
      // Silencioso si Archive supera 8.5s o devuelve 429: ya se muestra pronóstico exacto + CHIRPS ~5 km
    });
}

function useGpsLocation() {
  if (!navigator.geolocation) {
    setStatus('err', 'Tu navegador no permite usar GPS. Toca directamente tu zona en el mapa.');
    return;
  }
  setStatus('loading', 'Obteniendo tu ubicación actual…');
  navigator.geolocation.getCurrentPosition(
    pos => {
      const { latitude, longitude } = pos.coords;
      if (lMap) lMap.setView([latitude, longitude], 11);
      selectExactPoint(latitude, longitude, 'Mi ubicación actual');
    },
    err => {
      setStatus('err', `No se pudo obtener tu ubicación (${err.message}). Toca directamente un lugar en el mapa.`);
    },
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

async function init() {
  // Insertar iconos SVG en botones fijos
  $('btn-gps').innerHTML = `${ICO.gps(16)}<span>Usar mi ubicación</span>`;
  $('btn-change').innerHTML = `${ICO.refresh(15)}<span>Cambiar ubicación</span>`;
  $('btn-pdf').innerHTML = `${ICO.pdf(16)}<span>Guardar ficha en PDF</span>`;

  $('btn-pdf').onclick = () => window.print();
  $('btn-change').onclick = () => {
    $('mp').scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  buildMap();
  setupMapEvents();
  setBasemap('sat');

  // Poblar selector de distritos
  const pv = {};
  G.dist.forEach((d, i) => {
    d.id = i;
    (pv[d.p] = pv[d.p] || []).push(d);
  });
  $('sd').innerHTML = '<option value="">Busca tu distrito o toca el mapa…</option>' +
    Object.keys(pv).sort().map(p =>
      `<optgroup label="${p}">${pv[p].sort((a, b) => a.n.localeCompare(b.n)).map(d =>
        `<option value="${d.id}">${d.n}</option>`
      ).join('')}</optgroup>`
    ).join('');

  $('sd').onchange = e => {
    if (e.target.value !== '') selectDistrict(+e.target.value);
  };
  $('btn-gps').onclick = useGpsLocation;
  $('base-sat').onclick  = () => setBasemap('sat');
  $('base-osm').onclick  = () => setBasemap('osm');
  $('base-nasa').onclick = () => setBasemap('nasa');
  $('base-svg').onclick  = () => setBasemap('svg');

  try {
    const r = await fetch('data/utilidad_puno.json');
    if (r.ok) UTIL_DATA = await r.json();
  } catch {}

  const params = new URLSearchParams(location.search);
  const qd = parseInt(params.get('d'), 10);
  if (Number.isInteger(qd) && qd >= 0 && qd < G.dist.length) {
    await selectDistrict(qd);
    return;
  }

  // Si hubo una consulta previa en este dispositivo, ofrecer acceso rápido en 1 toque
  const last = loadLastPlace();
  if (last) {
    const empty = $('empty-state');
    const lbl = last.label || 'Último lugar consultado';
    empty.insertAdjacentHTML('beforeend',
      `<div style="margin-top:12px"><button type="button" id="btn-last" class="ui-btn primary">${ICO.pin(15)}<span>Volver a consultar: ${lbl}</span></button></div>`
    );
    $('btn-last').onclick = () => {
      if (last.type === 'point' && last.lat != null && last.lon != null) {
        if (lMap) lMap.setView([last.lat, last.lon], 11);
        selectExactPoint(last.lat, last.lon, last.label || '');
      } else if (last.id != null) {
        selectDistrict(last.id);
      }
    };
  }
}

document.addEventListener('DOMContentLoaded', init);
