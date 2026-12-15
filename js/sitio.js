const P = [
  ['index.html', 'Inicio'],
  ['explorar.html', 'Explorar'],
  ['comparar.html', 'Comparar'],
  ['simulador.html', 'Simulador']
];
const cur = location.pathname.split('/').pop() || 'index.html';

const THEME_KEY = 'cg_theme';
function getTheme() {
  try {
    return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}
function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  try { localStorage.setItem(THEME_KEY, t); } catch {}
  const btn = document.getElementById('theme-toggle');
  if (btn) {
    const isLight = t === 'light';
    btn.innerHTML = (isLight
      ? '<svg class="ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg><span>Oscuro</span>'
      : '<svg class="ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2m-7.07-15.07 1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg><span>Claro</span>');
    btn.setAttribute('aria-label', isLight ? 'Cambiar a tema oscuro' : 'Cambiar a tema claro');
  }
}

applyTheme(getTheme());

document.body.insertAdjacentHTML(
  'afterbegin',
  `<nav class="topnav no-print"><div class="cont"><a class="brand" href="index.html">Campañas Gemelas <i>Puno</i></a><div class="nav-r"><div class="links">${P.map(([h, t]) => `<a href="${h}" class="${h === cur ? 'on' : ''}">${t}</a>`).join('')}</div><button type="button" id="theme-toggle" class="theme-btn"></button></div></div></nav>`
);

applyTheme(getTheme());
const tBtn = document.getElementById('theme-toggle');
if (tBtn) {
  tBtn.onclick = () => applyTheme(getTheme() === 'light' ? 'dark' : 'light');
}

document.body.insertAdjacentHTML(
  'beforeend',
  `<footer class="foot"><div class="cont"><b>Campañas Gemelas Puno</b> · Consulta climática histórica y pronóstico a 7 días para Puno.<br>Fuentes: Open-Meteo (ERA5-Land y pronóstico), lluvia satelital CHIRPS v3, índices NOAA, mapas OpenStreetMap / Esri e imágenes NASA GIBS.<br><b>Aviso:</b> guía de apoyo basada en datos abiertos; no es pronóstico oficial y no reemplaza a SENAMHI. <a href="explorar.html">Ir a explorar</a></div></footer>`
);

const m = document.getElementById('heromap');
if (m && window.L) {
  const map = L.map(m, {
    zoomControl: false, attributionControl: false, dragging: false,
    scrollWheelZoom: false, doubleClickZoom: false, touchZoom: false, keyboard: false
  }).setView([-15.2, -70.1], 7);
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 10 }).addTo(map);
}

const favSvg = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#E09F3E" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/><path d="M8 19v2m4-2v2m4-2v2"/></svg>');
document.head.insertAdjacentHTML('beforeend', `<link rel="icon" href="data:image/svg+xml,${favSvg}">`);

const q = document.getElementById('qd');
if (q) {
  fetch('distritos_puno.json').then(r => r.json()).then(D => {
    q.innerHTML = '<option value="">Elige un distrito…</option>' +
      D.slice().sort((a, b) => a.n.localeCompare(b.n, 'es')).map(d => `<option value="${d.id}">${d.n} · ${d.p}</option>`).join('');
    q.onchange = () => { if (q.value) location.href = 'explorar.html?d=' + q.value; };
  });
}
