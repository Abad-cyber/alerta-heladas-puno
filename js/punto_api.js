/**
 * punto_api.js — Consulta climática en vivo por coordenada (lat, lon)
 * Usa Open-Meteo Archive (ERA5-Land 1981..hace ~5 días) + Forecast (últimos 14 días + 7 días futuros).
 * Incluye lluvia, probabilidad de lluvia, temperaturas mín/máx, nubosidad, viento, evaporación y humedad del suelo.
 */

const ARCHIVE_URL  = 'https://archive-api.open-meteo.com/v1/archive';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';

const POINT_CACHE = new Map();
const FC_CACHE    = new Map();

function fmtDate(d) {
  return d.toISOString().slice(0, 10);
}

/** Convierte fecha YYYY-MM-DD a índice de década dentro de campaña (sep 1 = 0 .. may 31 = 26) */
function dateToCampaignSlot(iso) {
  const yr = +iso.slice(0, 4);
  const mo = +iso.slice(5, 7);
  const dy = +iso.slice(8, 10);
  const dk = dy <= 10 ? 0 : (dy <= 20 ? 1 : 2);
  if (mo >= 9) return { campYear: yr, slot: (mo - 9) * 3 + dk };
  if (mo <= 5) return { campYear: yr - 1, slot: (mo + 3) * 3 + dk };
  return null;
}

function percentile(sortedArr, pct) {
  if (!sortedArr.length) return 0;
  const pos = (pct / 100) * (sortedArr.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sortedArr[lo];
  return sortedArr[lo] + (sortedArr[hi] - sortedArr[lo]) * (pos - lo);
}

function rpsScore(probs, obs) {
  const p1 = probs[0];
  const p2 = probs[0] + probs[1];
  const o1 = obs <= 0 ? 1 : 0;
  const o2 = obs <= 1 ? 1 : 0;
  return 0.5 * ((p1 - o1) ** 2 + (p2 - o2) ** 2);
}

function parseForecastJson(jFc) {
  const df = jFc.daily;
  const hoyIso = fmtDate(new Date());

  const smByDay = new Map();
  if (jFc.hourly && jFc.hourly.time) {
    const ht = jFc.hourly.time;
    const hv = jFc.hourly.soil_moisture_0_to_7cm || [];
    const acc = new Map();
    for (let i = 0; i < ht.length; i++) {
      const v = hv[i];
      if (v == null) continue;
      const day = ht[i].slice(0, 10);
      const cur = acc.get(day) || [0, 0];
      cur[0] += v;
      cur[1] += 1;
      acc.set(day, cur);
    }
    for (const [day, [s, c]] of acc.entries()) {
      smByDay.set(day, s / c);
    }
  }

  const forecast7 = [];
  for (let i = 0; i < df.time.length; i++) {
    if (df.time[i] >= hoyIso) {
      forecast7.push({
        date:  df.time[i],
        rain:  df.precipitation_sum[i] ?? 0,
        prob:  df.precipitation_probability_max ? (df.precipitation_probability_max[i] ?? null) : null,
        tmin:  df.temperature_2m_min[i],
        tmax:  df.temperature_2m_max[i],
        cloud: df.cloud_cover_mean ? (df.cloud_cover_mean[i] ?? null) : null,
        wind:  df.wind_speed_10m_max ? (df.wind_speed_10m_max[i] ?? null) : null,
        et0:   df.et0_fao_evapotranspiration ? (df.et0_fao_evapotranspiration[i] ?? null) : null
      });
    }
  }

  let latestSm = null;
  for (let i = df.time.length - 1; i >= 0; i--) {
    if (df.time[i] <= hoyIso && smByDay.has(df.time[i])) {
      latestSm = smByDay.get(df.time[i]);
      break;
    }
  }

  return {
    forecast7,
    todayWeather: forecast7[0] || null,
    soilMoisturePct: latestSm != null ? Math.round(latestSm * 100) : null,
    latestDate: df.time[df.time.length - 1],
    smByDay,
    hoyIso
  };
}

function buildForecastUrl(lat, lon, pastDays = 14) {
  const fcParams = new URLSearchParams({
    latitude:      lat.toFixed(4),
    longitude:     lon.toFixed(4),
    daily:         'precipitation_sum,precipitation_probability_max,temperature_2m_min,temperature_2m_max,cloud_cover_mean,wind_speed_10m_max,et0_fao_evapotranspiration',
    hourly:        'soil_moisture_0_to_7cm',
    past_days:     String(pastDays),
    forecast_days: '7',
    timezone:      'America/Lima'
  });
  return `${FORECAST_URL}?${fcParams}`;
}

/**
 * Consulta ligera de pronóstico 7 días + estado actual del suelo/cielo (usada también en modo distrito).
 */
export async function consultarPronostico7d(lat, lon) {
  const key = `${lat.toFixed(2)}_${lon.toFixed(2)}`;
  if (FC_CACHE.has(key)) return FC_CACHE.get(key);

  const rFc = await fetch(buildForecastUrl(lat, lon, 2));
  if (!rFc.ok) throw new Error(`Open-Meteo Forecast HTTP ${rFc.status}`);
  const jFc = await rFc.json();
  const parsed = parseForecastJson(jFc);
  const res = {
    forecast7: parsed.forecast7,
    todayWeather: parsed.todayWeather,
    soilMoisturePct: parsed.soilMoisturePct,
    latestDate: parsed.latestDate
  };
  FC_CACHE.set(key, res);
  return res;
}

/**
 * Descarga historia 1981-hoy + pronóstico 7 días para un punto (lat, lon) exacto.
 */
export async function consultarPuntoExacto(lat, lon, label = '') {
  const key = `${lat.toFixed(2)}_${lon.toFixed(2)}`;
  if (POINT_CACHE.has(key)) return POINT_CACHE.get(key);

  const hoy = new Date();
  const endArch = new Date(hoy.getTime() - 5 * 864e5);

  const archParams = new URLSearchParams({
    latitude:   lat.toFixed(4),
    longitude:  lon.toFixed(4),
    start_date: '1981-09-01',
    end_date:   fmtDate(endArch),
    daily:      'precipitation_sum,temperature_2m_min,temperature_2m_max,soil_moisture_0_to_7cm_mean',
    timezone:   'America/Lima'
  });

  const [rArch, rFc] = await Promise.all([
    fetch(`${ARCHIVE_URL}?${archParams}`),
    fetch(buildForecastUrl(lat, lon, 14))
  ]);

  if (!rArch.ok) throw new Error(`Open-Meteo Archive HTTP ${rArch.status}`);
  if (!rFc.ok)   throw new Error(`Open-Meteo Forecast HTTP ${rFc.status}`);

  const [jArch, jFc] = await Promise.all([rArch.json(), rFc.json()]);
  const da = jArch.daily;
  const df = jFc.daily;
  const fcParsed = parseForecastJson(jFc);
  const { smByDay, hoyIso } = fcParsed;

  const dailyMap = new Map();
  for (let i = 0; i < da.time.length; i++) {
    const rain = da.precipitation_sum[i];
    if (rain == null) continue;
    dailyMap.set(da.time[i], {
      rain,
      tmin: da.temperature_2m_min[i],
      tmax: da.temperature_2m_max[i],
      sm:   da.soil_moisture_0_to_7cm_mean ? da.soil_moisture_0_to_7cm_mean[i] : null
    });
  }
  for (let i = 0; i < df.time.length; i++) {
    const iso = df.time[i];
    if (iso > hoyIso) continue;
    const rain = df.precipitation_sum[i];
    if (rain == null) continue;
    if (!dailyMap.has(iso)) {
      dailyMap.set(iso, {
        rain,
        tmin: df.temperature_2m_min[i],
        tmax: df.temperature_2m_max[i],
        sm:   smByDay.get(iso) ?? null
      });
    }
  }

  const campRain = new Map();
  const campCount = new Map();
  for (const [iso, vals] of dailyMap.entries()) {
    const sc = dateToCampaignSlot(iso);
    if (!sc) continue;
    if (!campRain.has(sc.campYear)) {
      campRain.set(sc.campYear, new Array(27).fill(0));
      campCount.set(sc.campYear, new Array(27).fill(0));
    }
    campRain.get(sc.campYear)[sc.slot] += vals.rain;
    campCount.get(sc.campYear)[sc.slot] += 1;
  }

  const curCampInfo = dateToCampaignSlot(hoyIso) || { campYear: hoy.getFullYear(), slot: 0 };
  const curCampYear = curCampInfo.campYear;

  const years = [];
  for (const [yr, cnts] of [...campCount.entries()].sort((a, b) => a[0] - b[0])) {
    if (yr < curCampYear && cnts.every(c => c >= 7)) {
      years.push(yr);
    }
  }

  const nY = years.length;
  const rainRep = years.map(y => campRain.get(y).map(v => +v.toFixed(1)));

  const rawCur = campRain.get(curCampYear) || new Array(27).fill(0);
  const cntCur = campCount.get(curCampYear) || new Array(27).fill(0);
  let latestSlot = 0;
  for (let s = 0; s < 27; s++) {
    if (cntCur[s] > 0) latestSlot = s;
  }
  const curLen = Math.max(3, Math.min(21, latestSlot + 1));
  const rainCur = rawCur.slice(0, curLen).map(v => +v.toFixed(1));

  const meanRep = new Array(27).fill(0);
  const stdRep  = new Array(27).fill(1);
  for (let s = 0; s < 27; s++) {
    const col = rainRep.map(r => r[s]);
    const mu = col.reduce((a, b) => a + b, 0) / nY;
    const sd = Math.max(1.0, Math.sqrt(col.reduce((a, b) => a + (b - mu) ** 2, 0) / nY));
    meanRep[s] = +mu.toFixed(1);
    stdRep[s]  = sd;
  }

  const anomLoyo = rainRep.map((row, yi) => row.map((val, s) => {
    let sum = 0, sum2 = 0;
    for (let o = 0; o < nY; o++) {
      if (o === yi) continue;
      sum += rainRep[o][s];
      sum2 += rainRep[o][s] ** 2;
    }
    const mu = sum / (nY - 1);
    const sd = Math.max(1.0, Math.sqrt(Math.max(0, sum2 / (nY - 1) - mu * mu)));
    return (val - mu) / sd;
  }));

  const anomCur = rainCur.map((val, s) => (val - meanRep[s]) / stdRep[s]);

  const cuts = Array.from({ length: 19 }, (_, i) => i + 3);
  const tercilByCut = [];
  const dryByCut = [];
  const rpssByCut = [];
  const d5P90ByCut = [];
  const baseRateByCut = [];

  const dryThrSlot = Array.from({ length: 27 }, (_, s) => {
    const sorted = rainRep.map(r => r[s]).sort((a, b) => a - b);
    return Math.max(2.0, percentile(sorted, 33.333));
  });

  for (const c of cuts) {
    const futSum = rainRep.map(r => r.slice(c, c + 6).reduce((a, b) => a + b, 0));
    const tercilY = new Array(nY);
    const dryY = new Array(nY);

    for (let yi = 0; yi < nY; yi++) {
      const others = futSum.filter((_, o) => o !== yi).sort((a, b) => a - b);
      const q33 = percentile(others, 33.333);
      const q67 = percentile(others, 66.667);
      tercilY[yi] = futSum[yi] <= q33 ? 0 : (futSum[yi] > q67 ? 2 : 1);

      let run = 0, best = 0;
      for (let s = c; s < c + 6; s++) {
        if (rainRep[yi][s] < dryThrSlot[s]) { run++; if (run > best) best = run; }
        else run = 0;
      }
      dryY[yi] = best;
    }

    const cnts = [0, 0, 0];
    tercilY.forEach(t => cnts[t]++);
    baseRateByCut.push(cnts.map(v => +(v / nY).toFixed(3)));

    let rpsAnSum = 0, rpsClSum = 0;
    const d5List = [];
    for (let yi = 0; yi < nY; yi++) {
      const dists = [];
      for (let o = 0; o < nY; o++) {
        if (o === yi) continue;
        let sq = 0;
        for (let k = 0; k < c; k++) {
          const dfv = anomLoyo[yi][k] - anomLoyo[o][k];
          sq += dfv * dfv;
        }
        dists.push([Math.sqrt(sq), tercilY[o]]);
      }
      dists.sort((a, b) => a[0] - b[0]);
      const top = dists.slice(0, 15);
      d5List.push(top.slice(0, 5).reduce((s, x) => s + x[0], 0) / 5);

      const med = top[Math.floor(top.length / 2)][0] + 1e-6;
      const ws = top.map(x => Math.exp(-((x[0] / med) ** 2)));
      const wSum = ws.reduce((a, b) => a + b, 0) || 1;
      const pAn = [0, 0, 0];
      top.forEach((x, idx) => { pAn[x[1]] += ws[idx] / wSum; });
      const pAnSmooth = pAn.map(p => (p * 15 + 0.5) / 16.5);

      const trCnt = [0, 0, 0];
      for (let o = 0; o < nY; o++) if (o !== yi) trCnt[tercilY[o]]++;
      const pCl = trCnt.map(v => v / (nY - 1));

      rpsAnSum += rpsScore(pAnSmooth, tercilY[yi]);
      rpsClSum += rpsScore(pCl, tercilY[yi]);
    }

    d5List.sort((a, b) => a - b);
    const rpss = 1 - rpsAnSum / Math.max(rpsClSum, 1e-6);
    rpssByCut.push(+rpss.toFixed(4));
    d5P90ByCut.push(+percentile(d5List, 90).toFixed(3));
    tercilByCut.push(tercilY);
    dryByCut.push(dryY);
  }

  const payload = {
    isPointMode: true,
    id: `pt_${key}`,
    n: label || `Zona (${Math.abs(lat).toFixed(3)}° S, ${Math.abs(lon).toFixed(3)}° O)`,
    p: 'Entorno aproximado (~5–11 km)',
    lat: +lat.toFixed(4),
    lon: +lon.toFixed(4),
    years,
    curCampYear,
    cuts,
    mean_rep: meanRep,
    rain_rep: rainRep,
    anom_loyo: anomLoyo,
    rain_cur: rainCur,
    anom_cur: anomCur,
    rpss: rpssByCut,
    d5_p90: d5P90ByCut,
    base_rate: baseRateByCut,
    tercil_by_cut: tercilByCut,
    dry_by_cut: dryByCut,
    soilMoisturePct: fcParsed.soilMoisturePct,
    forecast7: fcParsed.forecast7,
    todayWeather: fcParsed.todayWeather,
    latestDate: fcParsed.latestDate
  };

  POINT_CACHE.set(key, payload);
  FC_CACHE.set(key, {
    forecast7: fcParsed.forecast7,
    todayWeather: fcParsed.todayWeather,
    soilMoisturePct: fcParsed.soilMoisturePct,
    latestDate: fcParsed.latestDate
  });
  return payload;
}
