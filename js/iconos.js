/**
 * iconos.js — Iconografía SVG monocroma lineal (estilo Lucide, trazo 1.75)
 * Reemplaza emojis genéricos para dar claridad visual y legibilidad en campo.
 */

const base = (body, size = 18, cls = '') =>
  `<svg class="ico ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const ICO = {
  pin: (s = 18, cls = '') => base(
    '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
    s, cls
  ),
  gps: (s = 18, cls = '') => base(
    '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/><circle cx="12" cy="12" r="8"/>',
    s, cls
  ),
  sun: (s = 18, cls = '') => base(
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2m-7.07-15.07 1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
    s, cls
  ),
  cloud: (s = 18, cls = '') => base(
    '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
    s, cls
  ),
  drizzle: (s = 18, cls = '') => base(
    '<path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/><path d="M8 19v1m0-5v1m8 3v1m0-5v1m-4 4v1m0-5v1"/>',
    s, cls
  ),
  rain: (s = 18, cls = '') => base(
    '<path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/><path d="m8 19 2-3m4 3 2-3m-6 5 2-3"/>',
    s, cls
  ),
  frost: (s = 18, cls = '') => base(
    '<path d="M12 2v20M2 12h20m-4.93-7.07-10.14 10.14m0-10.14 10.14 10.14"/>',
    s, cls
  ),
  droplet: (s = 18, cls = '') => base(
    '<path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/>',
    s, cls
  ),
  wind: (s = 18, cls = '') => base(
    '<path d="M17.7 7.7a2.5 2.5 0 1 1 1.8 4.3H2M9.6 4.6A2 2 0 1 1 11 8H2m10.6 11.4A2 2 0 1 0 14 16H2"/>',
    s, cls
  ),
  alert: (s = 18, cls = '') => base(
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4m0 4h.01"/>',
    s, cls
  ),
  check: (s = 18, cls = '') => base(
    '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    s, cls
  ),
  pdf: (s = 18, cls = '') => base(
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M12 18v-6m-3 3 3 3 3-3"/>',
    s, cls
  ),
  moon: (s = 18, cls = '') => base(
    '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    s, cls
  ),
  refresh: (s = 18, cls = '') => base(
    '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    s, cls
  )
};

export function weatherIcon(day, frostThr = 0, size = 22) {
  if (day.tmin != null && day.tmin <= frostThr) return ICO.frost(size, 'i-frost');
  if (day.rain >= 6 || (day.prob ?? 0) >= 70) return ICO.rain(size, 'i-rain');
  if (day.rain >= 1 || (day.prob ?? 0) >= 40) return ICO.drizzle(size, 'i-rain');
  if ((day.cloud ?? 0) >= 65) return ICO.cloud(size, 'i-mut');
  return ICO.sun(size, 'i-sun');
}
