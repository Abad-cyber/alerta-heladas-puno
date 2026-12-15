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
      verdictTitle = `Lluvia probable en los próximos 3 días (${Math.round(rain3Sum)} mm aprox.) y noches con posible helada hasta ${minT7.toFixed(1)} °C.`;
    } else if (coldDays > 0) {
      verdictTitle = `Se esperan ${coldDays} noche(s) con posible helada (hasta ${minT7.toFixed(1)} °C) y poca lluvia esta semana.`;
    } else if (heavyWeek) {
      verdictTitle = `Semana lluviosa prevista (alrededor de ${Math.round(rain7Sum)} mm en 7 días); cuida desagües y zonas bajas.`;
    } else if (wetNext3) {
      verdictTitle = `Lluvias probables entre hoy y pasado mañana (${Math.round(rain3Sum)} mm aprox.), sin heladas previstas.`;
    } else if (minT7 != null && minT7 <= 2) {
      verdictTitle = `Días mayormente secos esta semana, pero con noches frías (mínima cerca de ${minT7.toFixed(1)} °C).`;
    } else if (drySoil) {
      verdictTitle = `Pocas lluvias en los próximos 7 días y suelo seco hoy (${soilMoisturePct}%); administra bien el agua.`;
    } else {
      verdictTitle = `Días relativamente estables esta semana (${Math.round(rain7Sum)} mm esperados y mínimas sobre ${minT7 != null ? minT7.toFixed(1) : '2'} °C).`;
    }
  } else {
    verdictTitle = diffPct < -20
      ? `La temporada viene con ${Math.abs(diffPct)}% menos lluvia que lo normal para esta fecha.`
      : 'Lluvia acumulada dentro de lo habitual hasta esta fecha.';
  }

  let verdictSub = '';
  if (allPass) {
    if (histDry) {
      verdictSub = `En las próximas 4–8 semanas, los años pasados que empezaron parecido tendieron a traer menos lluvia (pausas secas de ~${Math.round(avgDry * 10)} días). Úsalo como referencia, no como pronóstico seguro.`;
    } else if (histWet) {
      verdictSub = `En años pasados parecidos, las semanas siguientes trajeron más lluvia de lo normal (pausas secas cortas de ~${Math.round(avgDry * 10)} días).`;
    } else {
      verdictSub = `En años pasados que empezaron parecido, los siguientes 2 meses se mantuvieron cerca de lo normal (pausas secas de ~${Math.round(avgDry * 10)} días).`;
    }
  } else {
    verdictSub = 'En el historial de años anteriores no hay una tendencia clara para las próximas semanas; apóyate principalmente en el pronóstico de 7 días y el estado del suelo.';
  }

  // Señales rápidas detectadas
  const signals = [];
  if (coldDays > 0) signals.push(`Helada probable (≤ 0 °C) en ${coldDays} día(s)`);
  else if (clearColdNight) signals.push('Madrugada despejada fría');
  if (wetNext3) signals.push(`Lluvia probable en 1–3 días (hasta ${Math.round(maxProb3)}%)`);
  if (drySoil) signals.push(`Suelo seco (${soilMoisturePct}%)`);
  if (windyDay) signals.push('Viento fuerte en la semana');
  if (drySeason) signals.push(`Temporada ${diffPct}% bajo lo normal`);
  if (!signals.length) signals.push('Sin alertas destacadas en los próximos días');

  // Recomendaciones variadas y cortas según actividad
  const activities = {
    preparacion: (() => {
      if (drySoil && !wetNext3) return 'El suelo está seco y no se esperan lluvias próximas en 3 días. Conviene esperar mayor humedad antes de remover o arriesgar labores que dependan de agua.';
      if (wetNext3 && !heavyWeek) return 'Vienen lluvias moderadas entre hoy y pasado mañana; es buen momento para observar cuánta humedad retiene el terreno antes de trabajarlo.';
      if (heavyWeek) return 'Se prevén lluvias frecuentes esta semana; evita trabajar suelos muy pesados para no compactarlos y revisa bordes de escorrentía.';
      return 'Las condiciones de humedad y cielo lucen estables para planificar limpieza o preparación de terreno.';
    })(),

    crecimiento: (() => {
      if (coldDays > 0) return `Posible descenso a ${minT7.toFixed(1)} °C en la semana${clearColdNight ? ' con cielo despejado de noche' : ''}. Vigila las zonas más bajas donde se acumula aire frío.`;
      if (heavyWeek) return 'Se espera lluvia abundante esta semana; revisa surcos y acequias para evitar empozamientos prolongados.';
      if (histDry || drySeason) return `La campaña viene algo seca${histDry ? ' y años parecidos mostraron pausas secas largas' : ''}. Cuida la humedad existente y prioriza cobertura del suelo.`;
      return 'Sin heladas ni déficit fuerte previsto esta semana; sigue vigilando las lluvias de los días siguientes.';
    })(),

    cosecha: (() => {
      if (wetNext3) return `Hay probabilidad de lluvia en los próximos 1–3 días (${Math.round(rain3Sum)} mm aprox.). Si vas a secar o recoger al aire libre, protege el material bajo techo.`;
      if (windyDay) return 'Se esperan ráfagas de viento en la semana; asegura cubiertas, mantas y techos ligeros.';
      return 'Los próximos días se muestran favorables y con baja probabilidad de lluvia fuerte para avanzar con secado o traslado.';
    })(),

    animales: (() => {
      if (coldDays > 0) return `Noches con temperaturas bajo 0 °C (hasta ${minT7.toFixed(1)} °C). Resguarda crías y animales jóvenes en cobertizos durante la madrugada y revisa bebederos.`;
      if (drySoil || drySeason) return 'La poca humedad reciente reduce el rebrote natural; planifica reservas de forraje y puntos de agua para los próximos días.';
      if (heavyWeek) return 'Lluvias seguidas en puerta; mantén secos los corrales y evita zonas con lodo o empozamiento.';
      return 'Semana sin frío extremo previsto; aprovecha los días estables para revisar cercos, bebederos y reservas.';
    })(),

    general: (() => {
      if (coldDays > 0) return `Abrígate y protege tuberías, agua y animales ante posibles noches bajo 0 °C (mínima de ${minT7.toFixed(1)} °C).`;
      if (heavyWeek) return 'Organiza traslados y trabajos al aire libre considerando lluvias frecuentes en la semana y caminos húmedos.';
      return 'Consulta primero el pronóstico de hoy a pasado mañana (mayor certeza) y usa los años anteriores solo como referencia general.';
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
