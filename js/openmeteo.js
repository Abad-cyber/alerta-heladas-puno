/**
 * openmeteo.js — Cliente Open-Meteo para consulta climática en tiempo real
 * API gratuita, sin clave, con CORS habilitado.
 * Documentación: https://open-meteo.com/en/docs
 */

const BASE_URL = 'https://api.open-meteo.com/v1/forecast';

/**
 * Consulta el clima de hoy (y ayer) para un punto geográfico usando Open-Meteo.
 * Convierte unidades para coincidir exactamente con el dataset histórico:
 *  - wind_speed_unit=ms  -> m/s
 *  - shortwave_radiation_sum (MJ/m²) / 3.6 -> kWh/m²
 *
 * Variables: [Tmin (°C), Tmax (°C), Humedad (%), Viento (m/s), Radiación (kWh/m²), Lluvia (mm)]
 *
 * @param {number} lat - Latitud decimal
 * @param {number} lon - Longitud decimal
 * @returns {Promise<{ hoy: number[], ayer: number[], fecha: string, fuente: string }>}
 */
export async function consultarClimaHoy(lat, lon) {
  const params = new URLSearchParams({
    latitude:  lat.toFixed(4),
    longitude: lon.toFixed(4),
    daily: [
      'temperature_2m_min',
      'temperature_2m_max',
      'relative_humidity_2m_mean',
      'wind_speed_10m_max',
      'shortwave_radiation_sum',
      'precipitation_sum'
    ].join(','),
    wind_speed_unit: 'ms',
    timezone:        'America/Lima',
    past_days:       '2',
    forecast_days:   '1'
  });

  const resp = await fetch(`${BASE_URL}?${params}`);
  if (!resp.ok) throw new Error(`Open-Meteo HTTP ${resp.status}`);

  const json = await resp.json();
  const d    = json.daily;
  if (!d || !d.time || !d.time.length) {
    throw new Error('Respuesta sin serie diaria');
  }

  // Con past_days=2 y forecast_days=1, el último elemento es HOY y el penúltimo AYER
  const hoyIdx  = d.time.length - 1;
  const ayerIdx = Math.max(0, hoyIdx - 1);

  const extract = (idx) => {
    const sw = d.shortwave_radiation_sum[idx];
    return [
      d.temperature_2m_min[idx]        ?? null,
      d.temperature_2m_max[idx]        ?? null,
      d.relative_humidity_2m_mean[idx] ?? null,
      d.wind_speed_10m_max[idx]        ?? null,
      sw !== null && sw !== undefined ? +(sw / 3.6).toFixed(2) : null, // MJ/m² -> kWh/m²
      d.precipitation_sum[idx]         ?? null
    ];
  };

  return {
    hoy:    extract(hoyIdx),
    ayer:   extract(ayerIdx),
    fecha:  d.time[hoyIdx],
    fuente: `Open-Meteo Forecast en vivo · ${Math.abs(lat).toFixed(3)}° S, ${Math.abs(lon).toFixed(3)}° O`
  };
}

/**
 * Genera HTML de resumen del clima en vivo para mostrar en #live-panel.
 * @param {{ hoy: number[], fecha: string, fuente: string }} result
 * @param {string[]} varNames - Nombres de las 6 variables climáticas
 * @returns {string} HTML
 */
export function resumenHTML(result, varNames) {
  const { hoy, fecha, fuente } = result;
  const fmtFecha = fecha.split('-').reverse().join('/');
  const filas = varNames.slice(0, 6).map((n, i) => {
    const v = hoy[i];
    return `<tr>
      <td>${n}</td>
      <td style="color:var(--tq);font-weight:700">${v !== null ? v.toFixed(1) : '–'}</td>
    </tr>`;
  }).join('');

  return `
    <p style="margin:0 0 8px;font-weight:700">
      ⚡ Clima de <span style="color:var(--tq)">${fmtFecha}</span> en tiempo real
    </p>
    <table style="font-size:12px;margin-bottom:6px">
      <thead><tr><th>Variable</th><th>Valor hoy</th></tr></thead>
      <tbody>${filas}</tbody>
    </table>
    <p style="font-size:11px;color:var(--mut);margin:0">${fuente}</p>
  `;
}
