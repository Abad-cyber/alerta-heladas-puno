/**
 * recomendaciones.js — Capa 3: Síntesis híbrida (pronóstico 0–7d + suelo/cielo + historia 45 años)
 * Genera un veredicto claro ("qué es lo más probable") y recomendaciones breves según actividad.
 */

export const ACTIVITIES = [
  { id: 'preparacion', label: 'Preparación' },
  { id: 'crecimiento', label: 'Crecimiento' },
  { id: 'cosecha',     label: 'Cosecha / secado' },
  { id: 'animales',    label: 'Animales y agua' },
  { id: 'general',     label: 'General' }
];

export function generarSintesis({
  queryRain = [],
  meanRain = [],
  curCutVal = 9,
  soilMoisturePct = null,
  forecast7 = [],
  allPass = false,
  probsCal = [0.33, 0.34, 0.33],
  avgDry = 0
}) {
  const sumQ = queryRain.slice(0, curCutVal).reduce((s, v) => s + v, 0);
  const sumM = meanRain.slice(0, curCutVal).reduce((s, v) => s + v, 0);
  const diffPct = sumM > 0 ? Math.round((sumQ / sumM - 1) * 100) : 0;

  const hasFc = Array.isArray(forecast7) && forecast7.length > 0;
  const days3 = hasFc ? forecast7.slice(0, 3) : [];
  const minT7 = hasFc ? Math.min(...forecast7.map(d => d.tmin ?? 99)) : null;
  const coldDays = hasFc ? forecast7.filter(d => (d.tmin ?? 99) <= 0).length : 0;
  const rain3Sum = days3.reduce((s, d) => s + (d.rain ?? 0), 0);
  const rain7Sum = hasFc ? forecast7.reduce((s, d) => s + (d.rain ?? 0), 0) : 0;
  const maxProb3 = days3.length ? Math.max(...days3.map(d => d.prob ?? 0)) : 0;
  const clearColdNight = hasFc && forecast7.some(d => (d.tmin ?? 99) <= 1 && (d.cloud ?? 100) < 40);
  const windyDay = hasFc && forecast7.some(d => (d.wind ?? 0) >= 30);

  const wetNext3 = hasFc && (rain3Sum >= 8 || maxProb3 >= 60);
  const heavyWeek = hasFc && rain7Sum >= 25;
  const drySoil = soilMoisturePct != null && soilMoisturePct < 18;
  const drySeason = diffPct < -25;
  const histDry = allPass && probsCal[0] >= 0.48;
  const histWet = allPass && probsCal[2] >= 0.48;

  // Nivel de atención y frase principal
  let level = 'ok';
  let statusLabel = 'Condición estable';
  let verdictTitle = 'Semana tranquila en tu zona';

  if (coldDays > 0 || (drySoil && !wetNext3 && rain7Sum < 4)) {
    level = 'alert';
    statusLabel = 'Atención';
  } else if ((minT7 != null && minT7 <= 2) || heavyWeek || drySeason || histDry || windyDay) {
    level = 'warn';
    statusLabel = 'Precaución';
  }

  if (hasFc) {
    if (coldDays > 0 && wetNext3) {
      verdictTitle = `Se esperan lluvias entre hoy y pasado mañana (${Math.round(rain3Sum)} mm) y noches con posible helada (hasta ${minT7.toFixed(1)} °C).`;
    } else if (coldDays > 0) {
      verdictTitle = `Vienen ${coldDays} madrugada(s) con posible helada (hasta ${minT7.toFixed(1)} °C) y poca lluvia esta semana.`;
    } else if (heavyWeek) {
      verdictTitle = `Semana con bastante lluvia prevista (unos ${Math.round(rain7Sum)} mm en 7 días); cuida desagües y zonas bajas.`;
    } else if (wetNext3) {
      verdictTitle = `Probables lluvias entre hoy y pasado mañana (${Math.round(rain3Sum)} mm), sin heladas previstas.`;
    } else if (minT7 != null && minT7 <= 2) {
      verdictTitle = `Días mayormente secos esta semana, pero con noches frías (cerca de ${minT7.toFixed(1)} °C).`;
    } else if (drySoil) {
      verdictTitle = `Poca lluvia en los próximos 7 días y tierra seca hoy (${soilMoisturePct}%); cuida las reservas de agua.`;
    } else {
      verdictTitle = `Semana tranquila, con lluvias leves o aisladas (${Math.round(rain7Sum)} mm) y sin heladas fuertes (noches sobre ${minT7 != null ? minT7.toFixed(1) : '2'} °C).`;
    }
  } else {
    verdictTitle = diffPct < -20
      ? `Esta temporada lleva ${Math.abs(diffPct)}% menos lluvia que otros años hasta esta fecha.`
      : 'Lluvia acumulada normal en lo que va de la temporada.';
  }

  let verdictSub = '';
  if (allPass) {
    if (histDry) {
      verdictSub = `En otros años que empezaron igual, los siguientes 2 meses tuvieron menos lluvia de lo común (con pausas de ~${Math.round(avgDry * 10)} días sin llover). Tómelo como guía de referencia.`;
    } else if (histWet) {
      verdictSub = `En otros años que empezaron igual, los siguientes 2 meses trajeron más lluvia que lo común (pausas cortas de ~${Math.round(avgDry * 10)} días).`;
    } else {
      verdictSub = `En otros años parecidos, los siguientes 2 meses vinieron normales (con pausas de ~${Math.round(avgDry * 10)} días sin buena lluvia).`;
    }
  } else {
    verdictSub = 'En años pasados no hubo un mismo patrón para los próximos 2 meses en esta zona; guíate principalmente por el pronóstico de los próximos 7 días.';
  }

  // Señales rápidas detectadas
  const signals = [];
  if (coldDays > 0) signals.push(`Posible helada (0 °C o menos): ${coldDays} día(s)`);
  else if (clearColdNight) signals.push('Madrugada despejada y fría');
  if (wetNext3) signals.push(`Lluvia probable en 1–3 días (${Math.round(maxProb3)}%)`);
  if (drySoil) signals.push(`Tierra seca hoy (${soilMoisturePct}%)`);
  if (windyDay) signals.push('Viento fuerte esta semana');
  if (drySeason) signals.push(`Temporada seca (${diffPct}% menos lluvia)`);
  if (!signals.length) signals.push('Semana sin alertas importantes');

  // Recomendaciones variadas y cortas según actividad
  const activities = {
    preparacion: (() => {
      if (drySoil && !wetNext3) return `La tierra está seca (${soilMoisturePct}%) y no vienen lluvias en los próximos 3 días. Conviene esperar mejor humedad antes de trabajar suelos que necesiten agua.`;
      if (wetNext3 && !heavyWeek) return 'Vienen lluvias moderadas entre hoy y pasado mañana; aprovecha para ver cuánta humedad guarda la tierra antes de preparar o remover.';
      if (heavyWeek) return 'Se esperan lluvias seguidas esta semana; evita remover tierra muy pesada para no apelmazarla y revisa salidas de agua.';
      return 'La humedad de la tierra y los próximos días están parejos para organizar limpieza o preparación de terreno.';
    })(),

    crecimiento: (() => {
      if (coldDays > 0) return `Puede bajar a ${minT7.toFixed(1)} °C en la semana${clearColdNight ? ' con cielo despejado de noche' : ''}. Cuida las partes bajas donde más cae la helada.`;
      if (heavyWeek) return 'Viene buena cantidad de lluvia esta semana; limpia surcos y acequias para que no se empoce el agua.';
      if (histDry || drySeason) return `La temporada viene algo seca${histDry ? ' y en años parecidos hubo varios días seguidos sin lluvia' : ''}. Cuida la humedad que queda en la tierra.`;
      return 'Sin heladas fuertes ni falta grave de lluvia esta semana; sigue atento al clima de los días siguientes.';
    })(),

    cosecha: (() => {
      if (wetNext3) return `Hay buena probabilidad de lluvia entre hoy y pasado mañana (${Math.round(rain3Sum)} mm). Si vas a secar o guardar algo al aire libre, ten lista cobertura o techo.`;
      if (windyDay) return 'Habrá rachas de viento fuerte en la semana; asegura toldos, mantas y techos livianos.';
      return 'Los próximos días se ven favorables y con poca probabilidad de lluvia para secar, recoger o trasladar.';
    })(),

    animales: (() => {
      if (coldDays > 0) return `Noches bajo 0 °C (hasta ${minT7.toFixed(1)} °C). Protege crías y animales pequeños en cobertizos de madrugada y revisa que no se congele el agua.`;
      if (drySoil || drySeason) return 'Por la poca humedad reciente crece menos pasto verde; organiza reservas de heno/forraje y agua para los próximos días.';
      if (heavyWeek) return 'Se esperan lluvias continuas; mantén secos los dormideros y evita zonas con barro acumulado.';
      return 'Semana sin frío extremo previsto; buen momento para revisar bebederos, cercos y reservas de alimento.';
    })(),

    general: (() => {
      if (coldDays > 0) return `Abrígate bien de madrugada y protege agua, cañerías y animales por posibles heladas de hasta ${minT7.toFixed(1)} °C.`;
      if (heavyWeek) return 'Ten cuidado en caminos y acequias por las lluvias seguidas previstas esta semana.';
      return 'Mira primero el pronóstico de hoy a pasado mañana (es lo más seguro) y usa los años pasados como referencia general.';
    })()
  };

  return {
    level,
    statusLabel,
    verdictTitle,
    verdictSub,
    signals,
    activities,
    sumQ,
    sumM,
    diffPct,
    minT7,
    coldDays
  };
}
