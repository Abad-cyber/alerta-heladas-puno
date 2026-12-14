/**
 * nasa.js — encuentra una imagen NASA GIBS que SÍ exista (prueba capas y fechas cercanas).
 * Sin esto, una fecha aún no publicada o una capa retirada deja el mapa en negro.
 */
const L4 = ['VIIRS_SNPP_CorrectedReflectance_TrueColor', 'VIIRS_NOAA20_CorrectedReflectance_TrueColor',
  'MODIS_Aqua_CorrectedReflectance_TrueColor', 'MODIS_Terra_CorrectedReflectance_TrueColor'];
const url = (l, d) => `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${l}/default/${d}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`;
const cache = {};
const probe = u => new Promise(res => {                       // tile z5 sobre Puno
  const i = new Image(), t = setTimeout(() => res(false), 7000);
  i.onload = () => { clearTimeout(t); res(true); };
  i.onerror = () => { clearTimeout(t); res(false); };
  i.src = u.replace('{z}', 5).replace('{y}', 17).replace('{x}', 9);
});
const back = (iso, k) => new Date(Date.parse(iso) - k * 864e5).toISOString().slice(0, 10);

/** @returns {Promise<{url:string,date:string,layer:string}|null>} */
export async function nasaTpl(iso, days = 4) {
  const key = iso + days;
  if (cache[key] !== undefined) return cache[key];
  for (const layer of L4) {
    const ds = Array.from({ length: days + 1 }, (_, k) => back(iso, k));
    const ok = await Promise.all(ds.map(d => probe(url(layer, d))));
    const k = ok.indexOf(true);
    if (k >= 0) return (cache[key] = { url: url(layer, ds[k]), date: ds[k], layer });
  }
  return (cache[key] = null);
}
