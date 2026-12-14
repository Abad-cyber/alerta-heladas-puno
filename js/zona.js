/**
 * zona.js — "Tu zona en detalle" con imágenes satelitales reales.
 * Cada campaña gemela = un mini-mapa sobre imagen satelital (Esri) con la lluvia CHIRPS
 * (celdas de ~5 km, suavizadas) encima. Si la campaña es reciente, se puede cambiar a la
 * imagen NASA GIBS (VIIRS) de enero de ese año y compararla con la de hoy.
 * Es un escenario histórico análogo, no un pronóstico.
 */
import { nasaTpl } from './nasa.js';
const COL = ['#e0a030', '#d9e0d4', '#2d8fe0'];
const NAM = ['Menos lluvia', 'Normal', 'Más lluvia'];
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
let GEO = null, maps = [];

export async function renderZona(block, twins, cut, hayUtilidad, ring) {
  const el = document.getElementById('zona');
  if (!el) return;
  maps.forEach(m => m.remove()); maps = [];
  if (typeof L === 'undefined') { el.innerHTML = '<p class="note">El detalle satelital necesita conexión a internet.</p>'; return; }
  if (!GEO) {
    try { GEO = await (await fetch('data/vecinos_celdas.json')).json(); }
    catch { el.innerHTML = '<p class="note">El detalle por celdas necesita conexión la primera vez.</p>'; return; }
  }
  const g = GEO.d[block.id];
  if (!g || !twins.length) { el.innerHTML = '<p class="note">Sin campañas parecidas para dibujar.</p>'; return; }

  const own = new Set(g.own), nNb = block.n_vecinos_esp, nY = block.years.length, ci = cut - 3;
  const lat = g.nb.map(i => GEO.lat[i]), lon = g.nb.map(i => GEO.lon[i]);
  const bounds = [[Math.min(...lat) - 0.03, Math.min(...lon) - 0.03], [Math.max(...lat) + 0.03, Math.max(...lon) + 0.03]];
  const hoy = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);

  const cards = [{ hoy: true }, ...twins];
  el.innerHTML =
    `<p class="note">${hayUtilidad ? 'Así siguió la lluvia de los 2 meses siguientes en las 3 campañas más parecidas.'
      : 'Así siguió la lluvia de los 2 meses siguientes en las campañas más parecidas.'}
     Colores = lluvia satelital CHIRPS sobre imagen satelital real. Línea blanca = límite de ${block.n}.</p>
     <div class="zw">${cards.map((t, i) => `<figure class="zv"><div class="zm" id="zm${i}"></div>
       <figcaption>${t.hoy ? '<b>Hoy</b><br><span id="zs0">Buscando imagen NASA…</span>' : `<b>${t.year}–${String(t.year + 1).slice(-2)}</b><br><span id="zs${i}"></span>`}
       ${!t.hoy && t.year >= 2000 ? `<br><button type="button" class="zbtn" data-i="${i}">Ver imagen NASA de enero</button>` : ''}</figcaption></figure>`).join('')}</div>
     <p class="zl">${NAM.map((n, i) => `<span><i style="background:${COL[i]}"></i>${n}</span>`).join('')}</p>
     <p class="note">Las imágenes NASA existen desde el año 2000 aprox. (antes solo se muestra la lluvia CHIRPS). En temporada de lluvias las nubes pueden tapar el suelo.</p>`;

  cards.forEach((t, i) => {
    const m = L.map('zm' + i, { zoomControl: false, attributionControl: false, scrollWheelZoom: false }).fitBounds(bounds);
    maps.push(m);
    L.tileLayer(ESRI, { maxZoom: 14 }).addTo(m);
    if (t.hoy) nasaTpl(hoy, 6).then(r => {
      const c = document.getElementById('zs0');
      if (r) { L.tileLayer(r.url, { maxNativeZoom: 9, maxZoom: 12, opacity: 0.9 }).addTo(m); if (c) c.textContent = 'NASA ' + r.date; }
      else if (c) c.textContent = 'Imagen NASA no disponible ahora';
    });
    if (ring) L.polygon(ring, { color: '#fff', weight: 2, fill: false }).addTo(m);
    if (t.hoy) return;
    m.createPane('chirps').style.filter = 'blur(3px)';
    const share = [0, 0, 0], grp = L.layerGroup().addTo(m);
    g.nb.forEach((cell, c) => {
      const v = block.tercil_flat[ci * nY * nNb + t.yrIdx * nNb + c];
      if (own.has(cell)) share[v]++;
      L.rectangle([[lat[c] - 0.025, lon[c] - 0.025], [lat[c] + 0.025, lon[c] + 0.025]],
        { pane: 'chirps', stroke: false, fillColor: COL[v], fillOpacity: 0.55 }).bindTooltip(NAM[v]).addTo(grp);
    });
    const tot = share.reduce((a, b) => a + b, 0) || 1, top = share.indexOf(Math.max(...share));
    document.getElementById('zs' + i).textContent = `${Math.round(100 * share[top] / tot)}% del distrito: ${NAM[top].toLowerCase()}`;
    const btn = el.querySelector(`button.zbtn[data-i="${i}"]`);
    if (btn) {
      let nasa = null;
      btn.onclick = async () => {
        if (!nasa && !btn.dataset.fail) {
          btn.textContent = 'Buscando imagen…';
          const r = await nasaTpl(`${t.year + 1}-01-20`, 5);
          if (!r) { btn.dataset.fail = 1; btn.textContent = 'Sin imagen NASA de esa fecha'; return; }
          nasa = L.tileLayer(r.url, { maxNativeZoom: 9, maxZoom: 12 }); btn.dataset.url = r.date;
          nasa.addTo(m); m.removeLayer(grp); btn.textContent = 'Volver a la lluvia (' + r.date + ')'; return;
        }
        if (btn.dataset.fail) return;
        if (nasa) { m.removeLayer(nasa); nasa = null; m.addLayer(grp); btn.textContent = 'Ver imagen NASA de enero'; return; }
      };
    }
  });
  setTimeout(() => maps.forEach(m => m.invalidateSize()), 200);
}
