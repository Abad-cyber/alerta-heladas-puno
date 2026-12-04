/**
 * graficos.js — Gráficos SVG ligeros para Campañas Gemelas Puno
 * 1. Gráfico de barras por década: lluvia de la campaña actual/elegida,
 *    normal histórica y campañas gemelas superpuestas.
 * 2. Barras de distribución ponderada vs tasa base (Bajo / Normal / Alto).
 */

const DEK_LABELS = [
  'Sep 1', 'Sep 2', 'Sep 3',
  'Oct 1', 'Oct 2', 'Oct 3',
  'Nov 1', 'Nov 2', 'Nov 3',
  'Dic 1', 'Dic 2', 'Dic 3',
  'Ene 1', 'Ene 2', 'Ene 3',
  'Feb 1', 'Feb 2', 'Feb 3',
  'Mar 1', 'Mar 2', 'Mar 3',
  'Abr 1', 'Abr 2', 'Abr 3',
  'May 1', 'May 2', 'May 3'
];

export function dekLabel(idx) {
  return DEK_LABELS[idx] || `D${idx + 1}`;
}

/**
 * Dibuja las barras por década de la campaña consultada (hasta cutLen)
 * junto con la normal histórica y las Top 3 campañas gemelas en sus 27 décadas.
 */
export function renderDecadalChart(svgEl, { queryRain, meanRain, twinsRain, cutLen, queryLabel }) {
  const W = 680, H = 260;
  const pad = { l: 42, r: 16, t: 26, b: 36 };
  const pw = W - pad.l - pad.r;
  const ph = H - pad.t - pad.b;
  const nBars = 27;
  const maxVal = Math.max(
    40,
    ...queryRain,
    ...meanRain,
    ...twinsRain.flatMap(t => t.rain)
  ) * 1.08;

  const xStep = pw / nBars;
  const yPos = v => pad.t + ph * (1 - Math.min(v, maxVal) / maxVal);

  let s = '';
  // Grid Y
  for (let g = 0; g <= 4; g++) {
    const val = (maxVal * g) / 4;
    const y = yPos(val);
    s += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}" stroke="#2f2822" stroke-dasharray="3 3"/>`;
    s += `<text x="${pad.l - 6}" y="${y + 4}" text-anchor="end" fill="#8f8275" font-size="10">${Math.round(val)}</text>`;
  }

  // Zona futura (después del corte) sombreada suavemente
  const xCut = pad.l + cutLen * xStep;
  s += `<rect x="${xCut}" y="${pad.t}" width="${W - pad.r - xCut}" height="${ph}" fill="rgba(63,208,201,0.05)"/>`;
  s += `<line x1="${xCut}" x2="${xCut}" y1="${pad.t}" y2="${pad.t + ph}" stroke="#3FD0C9" stroke-width="1.4" stroke-dasharray="4 3"/>`;
  s += `<text x="${Math.min(xCut + 4, W - 125)}" y="${pad.t + 12}" fill="#3FD0C9" font-size="10">← visto | qué pasó después →</text>`;

  // Barras de la campaña consultada
  for (let i = 0; i < queryRain.length; i++) {
    const v = queryRain[i];
    const x = pad.l + i * xStep + 2;
    const w = Math.max(4, xStep - 4);
    const y = yPos(v);
    const h = Math.max(1, pad.t + ph - y);
    const fill = i < cutLen ? '#F2A541' : 'rgba(242,165,65,0.28)';
    s += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="${fill}" rx="1.5"><title>${dekLabel(i)} (${queryLabel}): ${v.toFixed(1)} mm</title></rect>`;
  }

  // Línea punteada: normal histórica (45 años)
  const normPts = meanRain.map((v, i) => `${(pad.l + (i + 0.5) * xStep).toFixed(1)},${yPos(v).toFixed(1)}`).join(' ');
  s += `<polyline fill="none" stroke="#F4EDE4" stroke-width="1.6" stroke-dasharray="4 3" opacity="0.75" points="${normPts}"/>`;

  // Líneas de las Top 3 campañas gemelas superpuestas
  const twinColors = ['#3FD0C9', '#6fc77a', '#D9553F'];
  twinsRain.slice(0, 3).forEach((tw, idx) => {
    const pts = tw.rain.map((v, i) => `${(pad.l + (i + 0.5) * xStep).toFixed(1)},${yPos(v).toFixed(1)}`).join(' ');
    s += `<polyline fill="none" stroke="${twinColors[idx]}" stroke-width="1.8" opacity="0.88" points="${pts}"/>`;
  });

  // Etiquetas eje X cada mes (3 décadas)
  const meses = ['Sep', 'Oct', 'Nov', 'Dic', 'Ene', 'Feb', 'Mar', 'Abr', 'May'];
  meses.forEach((m, mi) => {
    const x = pad.l + (mi * 3 + 1.5) * xStep;
    s += `<text x="${x}" y="${H - 12}" text-anchor="middle" fill="#b9ab99" font-size="11">${m}</text>`;
  });
  s += `<text x="10" y="${pad.t + 10}" fill="#8f8275" font-size="10">mm</text>`;

  svgEl.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svgEl.innerHTML = s;
}

/**
 * Renderiza barras de probabilidad ponderada (bajo / normal / alto) con marca de tasa base.
 */
export function renderProbBars(container, probs, baseRates) {
  const labels = [
    { key: 'bajo',   name: 'Menos lluvia', idx: 0 },
    { key: 'normal', name: 'Normal',       idx: 1 },
    { key: 'alto',   name: 'Más lluvia',   idx: 2 }
  ];
  container.innerHTML = labels.map(l => {
    const p = Math.round(probs[l.idx] * 100);
    const b = Math.round(baseRates[l.idx] * 100);
    return `
      <div class="dist-row">
        <span>${l.name}</span>
        <div class="track" title="En años parecidos: ${p}% · Lo habitual en esta época: ${b}%">
          <div class="fill ${l.key}" style="width:${p}%"></div>
          <div class="base-mark" style="left:${b}%"></div>
        </div>
        <span><b>${p}%</b> <small style="color:var(--mut)">(habitual ${b}%)</small></span>
      </div>`;
  }).join('');
}
