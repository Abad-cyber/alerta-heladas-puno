/** simulador.js — chacra animada con la lluvia REAL de dos campañas (CHIRPS). Ilustrativo: no calcula cosechas. */
const $ = id => document.getElementById(id), MES = ['Set', 'Oct', 'Nov', 'Dic', 'Ene', 'Feb', 'Mar', 'Abr', 'May'];
const lerp = (a, b, t) => a + (b - a) * t, clamp = (x, a, b) => Math.max(a, Math.min(b, x)), mix = (A, B, t) => A.map((a, i) => Math.round(lerp(a, B[i], t)));
const rgb = c => `rgb(${c[0]},${c[1]},${c[2]})`;
let blk = null, T = 0, playing = false, prev = 0;
const sc = [], RM = matchMedia('(prefers-reduced-motion: reduce)').matches;

function model(rain, start = 6) {                       // cubeta de agua simple: S = humedad del suelo (mm), G = vigor del cultivo (0-1)
  let S = 20, G = 0;
  return rain.map((r, d) => {
    S = clamp(S + r - 25, 0, 100);
    if (d >= start) G = clamp(G + 0.05 * clamp(S / 50, 0, 1) - (S < 10 ? 0.03 : 0), 0, 1);   // siembra en nov
    return { r, S, G };
  });
}
class Scene {
  constructor(cv, k) { this.cv = cv; this.c = cv.getContext('2d'); this.k = k; this.m = []; this.w = 0; this.cl = 0;
    this.drops = Array.from({ length: 320 }, () => ({ x: Math.random(), y: Math.random(), v: .6 + Math.random() * .8 })); cv.width = 900; cv.height = 420; }
  set(rain) { this.m = model(rain, +$('sw').value); }
  at(t) { const n = this.m.length - 1, i = Math.min(Math.floor(t), n), j = Math.min(i + 1, n), f = t - i, a = this.m[i], b = this.m[j];
    return { r: lerp(a.r, b.r, f), S: lerp(a.S, b.S, f), G: lerp(a.G, b.G, f) }; }
  draw(t, dt) {
    const c = this.c, W = 900, H = 420, s = this.at(t), wet = clamp(s.r / 30, 0, 1);
    this.w += (wet - this.w) * Math.min(1, dt * 3); const w = this.w; this.cl += RM ? 0 : dt * 8;
    const g = c.createLinearGradient(0, 0, 0, 230); g.addColorStop(0, rgb(mix([96, 165, 225], [96, 108, 120], w))); g.addColorStop(1, rgb(mix([200, 230, 250], [170, 180, 188], w)));
    c.fillStyle = g; c.fillRect(0, 0, W, 240);
    if (w < .7) { c.fillStyle = `rgba(255,214,102,${1 - w * 1.3})`; c.beginPath(); c.arc(790, 70, 34, 0, 7); c.fill(); }
    c.fillStyle = rgb(mix([120, 140, 150], [92, 104, 112], w)); c.beginPath(); c.moveTo(0, 230); [[110, 130], [210, 190], [330, 110], [470, 200], [610, 120], [760, 190], [900, 140], [900, 230]].forEach(p => c.lineTo(...p)); c.fill();
    c.fillStyle = rgb(mix([150, 168, 140], [110, 130, 110], w)); c.beginPath(); c.moveTo(0, 240); [[160, 190], [300, 225], [520, 180], [700, 225], [900, 195], [900, 240]].forEach(p => c.lineTo(...p)); c.fill();
    for (let i = 0; i < 5; i++) { const x = ((i * 230 + this.cl) % 1100) - 100; c.fillStyle = `rgba(${mix([255, 255, 255], [90, 98, 108], w).join(',')},${.4 + .55 * w})`;
      [[0, 0, 60], [45, 8, 48], [-45, 10, 44]].forEach(([dx, dy, r]) => { c.beginPath(); c.ellipse(x + dx, 52 + (i % 2) * 36 + dy, r * (.8 + .5 * w), r * .5 * (.8 + .5 * w), 0, 0, 7); c.fill(); }); }
    const wetS = s.S / 100, gr = c.createLinearGradient(0, 230, 0, H); gr.addColorStop(0, rgb(mix([205, 170, 120], [112, 80, 52], wetS))); gr.addColorStop(1, rgb(mix([178, 140, 92], [76, 52, 34], wetS)));
    c.fillStyle = gr; c.fillRect(0, 230, W, H - 230);
    if (s.S < 15) { c.strokeStyle = `rgba(70,45,25,${(15 - s.S) / 15 * .6})`; c.lineWidth = 1.5; for (let i = 0; i < 26; i++) { const x = (i * 97) % W, y = 250 + (i * 53) % 160; c.beginPath(); c.moveTo(x, y); c.lineTo(x + 18, y + 6); c.lineTo(x + 30, y + 2); c.stroke(); } }
    if (s.S > 85) { c.fillStyle = 'rgba(150,200,235,.45)'; [[200, 380], [520, 330], [760, 395], [380, 285]].forEach(([x, y]) => { c.beginPath(); c.ellipse(x, y, 44, 9, 0, 0, 7); c.fill(); }); }
    const stress = clamp(1 - s.S / 40, 0, 1), leaf = rgb(mix([58, 150, 64], [176, 148, 62], stress));
    for (let row = 0; row < 5; row++) { const y = 262 + row * 32, k = .62 + row * .2;
      c.strokeStyle = 'rgba(60,40,25,.35)'; c.lineWidth = 2 * k; c.beginPath(); c.moveTo(0, y + 6 * k); c.lineTo(W, y + 6 * k); c.stroke();
      for (let p = 0; p < 11; p++) { const x = 40 + p * 80 + (row % 2) * 38, h = 4 + s.G * 44 * k;
        c.fillStyle = 'rgba(70,48,30,.5)'; c.beginPath(); c.ellipse(x, y + 8 * k, 14 * k, 4 * k, 0, 0, 7); c.fill();
        if (s.G < .02) continue;
        c.strokeStyle = leaf; c.lineWidth = 2.2 * k; c.beginPath(); c.moveTo(x, y + 6 * k); c.lineTo(x, y - h); c.stroke();
        c.fillStyle = leaf; for (let l = 0; l < 5; l++) { const a = -2.6 + l * .55, ln = (10 + s.G * 14) * k * (1 - stress * .35); c.beginPath(); c.ellipse(x + Math.cos(a) * ln * .6, y - h * .6 + Math.sin(a) * ln * .5, ln * .6, ln * .28, a, 0, 7); c.fill(); }
        if (s.G > .75 && stress < .4) { c.fillStyle = '#a66bd6'; c.beginPath(); c.arc(x, y - h - 3 * k, 3.2 * k, 0, 7); c.fill(); } } }
    const n = RM ? 0 : Math.floor(w * 320); c.strokeStyle = 'rgba(210,230,250,.75)'; c.lineWidth = 1.4;
    for (let i = 0; i < n; i++) { const d = this.drops[i]; d.y += d.v * dt * .9; if (d.y > 1) { d.y = 0; d.x = Math.random(); } c.beginPath(); c.moveTo(d.x * W, d.y * H); c.lineTo(d.x * W - 4, d.y * H + 14); c.stroke(); }
    const mean = blk.mean_rep[Math.min(Math.round(t), 26)] || 0;
    $('st' + this.k).innerHTML = `<span>🌧️ <b>${s.r.toFixed(0)} mm</b> en este tramo (normal: ${mean.toFixed(0)} mm)</span><span>💧 Humedad del suelo: <b>${Math.round(s.S)}%</b><i class="mbar"><u style="width:${s.S}%"></u></i></span><span>🥔 Vigor del cultivo: <b>${Math.round(s.G * 100)}%</b><i class="mbar g"><u style="width:${s.G * 100}%"></u></i></span>`;
  }
}
const label = y => y === 2026 ? '2026 (en curso)' : `${y}–${String(y + 1).slice(-2)}`;
const rainOf = y => y === 2026 ? blk.rain_2026 : blk.rain_rep[blk.years.indexOf(y)];
const total = y => rainOf(y).reduce((a, b) => a + b, 0);
function apply() { sc.forEach((s, k) => { const y = +$('y' + k).value; s.set(rainOf(y)); $('tt' + k).textContent = 'Campaña ' + label(y);
    const r = rainOf(y), tot = r.reduce((a, b) => a + b, 0), nor = blk.mean_rep.slice(0, r.length).reduce((a, b) => a + b, 0), pc = Math.round(100 * (tot - nor) / nor);
    $('sm' + k).innerHTML = `Lluvia ${y === 2026 ? 'hasta noviembre' : 'setiembre–mayo'}: <b>${Math.round(tot)} mm</b> (normal: ${Math.round(nor)} mm, <b>${pc >= 0 ? '+' : ''}${pc}%</b>)`; }); $('tl').max = Math.max(...sc.map(s => s.m.length)) - 1; T = 0; }
async function load(id) { blk = await (await fetch(`data/bloques/d_${id}.json`)).json();
  const ys = [...blk.years, 2026], opts = ys.map(y => `<option value="${y}">${label(y)}</option>`).join(''); ['y0', 'y1'].forEach(i => $(i).innerHTML = opts); preset('seca'); }
function preset(p) {
  const yrs = blk.years, byT = [...yrs].sort((a, b) => total(a) - total(b));
  const pairs = { seca: [byT[0], byT[byT.length - 1]], nino: [2015, 1991], hoy: [2026, byT[byT.length - 1]] }[p];
  $('y0').value = pairs[0]; $('y1').value = pairs[1]; apply(); }
function frame(ts) { const dt = Math.min(.05, (ts - prev) / 1000 || 0); prev = ts, N = +$('tl').max;
  if (playing) { T += dt * 1.6; if (T >= N) { T = N; playing = false; $('pl').textContent = '▶ Reproducir'; } }
  $('tl').value = T; $('mes').textContent = `${MES[Math.min(8, Math.floor(T / 3))]} · tramo ${Math.floor(T) % 3 + 1} de 3`;
  sc.forEach(s => s.draw(T, dt)); requestAnimationFrame(frame); }
let N = 26;
(async () => {
  const D = await (await fetch('distritos_puno.json')).json();
  $('sd').innerHTML = D.map(d => `<option value="${d.id}">${d.n} · ${d.p}</option>`).sort().join('');
  $('sd').value = D.find(d => d.n === 'Puno').id;
  sc.push(new Scene($('c0'), 0), new Scene($('c1'), 1));
  await load($('sd').value);
  $('sd').onchange = () => load($('sd').value);
  ['y0', 'y1'].forEach(i => $(i).onchange = apply);
  $('sw').onchange = () => sc.forEach((s, k) => s.set(rainOf(+$('y' + k).value)));
  document.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { preset(b.dataset.p); playing = true; $('pl').textContent = '⏸ Pausa'; });
  $('pl').onclick = () => { if (T >= N) T = 0; playing = !playing; $('pl').textContent = playing ? '⏸ Pausa' : '▶ Reproducir'; };
  $('tl').oninput = () => { T = +$('tl').value; playing = false; $('pl').textContent = '▶ Reproducir'; };
  requestAnimationFrame(frame);
})();
