// Mapeo exercise_key → grupos musculares (primario + secundario).
// Los grupos secundarios cuentan a 0.5 por serie; los primarios a 1.0.
// Los keys deben corresponderse con los del programa (web/data/programs/*.json).
// Si un ejercicio no está mapeado se intenta inferir por nombre (heurística simple).

export const MUSCLE_GROUPS = [
  'pectoral', 'espalda', 'hombro', 'biceps', 'triceps',
  'cuadriceps', 'isquios', 'gluteo', 'gemelos', 'core', 'trapecio',
];

export const MUSCLE_LABELS = {
  pectoral: 'Pectoral',
  espalda: 'Espalda',
  hombro: 'Hombro',
  biceps: 'Bíceps',
  triceps: 'Tríceps',
  cuadriceps: 'Cuádriceps',
  isquios: 'Isquios',
  gluteo: 'Glúteo',
  gemelos: 'Gemelos',
  core: 'Core',
  trapecio: 'Trapecio',
};

export const EXERCISE_MUSCLES = {
  'cable-row':           { primary: ['espalda'], secondary: ['biceps'] },
  'chest-supported-row': { primary: ['espalda'], secondary: ['biceps'] },
  'db-bench':            { primary: ['pectoral'], secondary: ['triceps', 'hombro'] },
  'db-bench-heavy':      { primary: ['pectoral'], secondary: ['triceps', 'hombro'] },
  'db-curl':             { primary: ['biceps'], secondary: [] },
  'db-shoulder-press':   { primary: ['hombro'], secondary: ['triceps'] },
  'db-shrugs':           { primary: ['trapecio'], secondary: [] },
  'farmer-carry':        { primary: ['trapecio', 'core'], secondary: [] },
  'goblet-squat':        { primary: ['cuadriceps'], secondary: ['gluteo', 'core'] },
  'hammer-curl':         { primary: ['biceps'], secondary: [] },
  'incline-db':          { primary: ['pectoral', 'hombro'], secondary: ['triceps'] },
  'kb-swing':            { primary: ['gluteo'], secondary: ['isquios', 'core'] },
  'lat-pulldown':        { primary: ['espalda'], secondary: ['biceps'] },
  'leg-curl-seat':       { primary: ['isquios'], secondary: [] },
  'leg-press':           { primary: ['cuadriceps'], secondary: ['gluteo'] },
  'machine-chest':       { primary: ['pectoral'], secondary: ['triceps'] },
  'plank':               { primary: ['core'], secondary: [] },
  'pullup-assisted':     { primary: ['espalda'], secondary: ['biceps'] },
  'pushups':             { primary: ['pectoral'], secondary: ['triceps', 'hombro'] },
  'rdl-db':              { primary: ['isquios', 'gluteo'], secondary: ['espalda'] },
  'ring-rows':           { primary: ['espalda'], secondary: ['biceps'] },
  'rope-pushdown':       { primary: ['triceps'], secondary: [] },
  'seated-row':          { primary: ['espalda'], secondary: ['biceps'] },
  'shoulder-press':      { primary: ['hombro'], secondary: ['triceps'] },
  'sled-push':           { primary: ['cuadriceps'], secondary: ['gluteo', 'core'] },
  'thrusters':           { primary: ['hombro', 'cuadriceps'], secondary: ['gluteo'] },
  'walking-lunges':      { primary: ['cuadriceps'], secondary: ['gluteo', 'isquios'] },
  'weighted-pulldown':   { primary: ['espalda'], secondary: ['biceps'] },
};

// Heurística por nombre cuando el key no está en el mapa (ejercicios añadidos por LLM)
function inferFromName(name) {
  if (!name) return null;
  const n = name.toLowerCase();
  const has = (re) => re.test(n);
  if (has(/press.*banca|pectoral|push.?up|flexion|fondo/)) return { primary: ['pectoral'], secondary: ['triceps', 'hombro'] };
  if (has(/jalon|pull.?up|domin|remo|row|pulldown|lat/)) return { primary: ['espalda'], secondary: ['biceps'] };
  if (has(/curl.*biceps|biceps|martillo|hammer/)) return { primary: ['biceps'], secondary: [] };
  if (has(/triceps|pushdown|francés|frances/)) return { primary: ['triceps'], secondary: [] };
  if (has(/hombro|shoulder|press militar|lateral|deltoid/)) return { primary: ['hombro'], secondary: ['triceps'] };
  if (has(/sentadilla|squat|prensa|leg press/)) return { primary: ['cuadriceps'], secondary: ['gluteo'] };
  if (has(/femoral|hamstring|isquio|leg curl/)) return { primary: ['isquios'], secondary: [] };
  if (has(/peso muerto|deadlift|rdl/)) return { primary: ['isquios', 'gluteo'], secondary: ['espalda'] };
  if (has(/hip thrust|gluteo|glute/)) return { primary: ['gluteo'], secondary: ['isquios'] };
  if (has(/swing|kettlebell/)) return { primary: ['gluteo'], secondary: ['isquios', 'core'] };
  if (has(/lunge|zancada|step.?up/)) return { primary: ['cuadriceps'], secondary: ['gluteo', 'isquios'] };
  if (has(/gemelo|calf/)) return { primary: ['gemelos'], secondary: [] };
  if (has(/plancha|plank|abdom|crunch|core/)) return { primary: ['core'], secondary: [] };
  if (has(/shrug|encogimiento|trapec/)) return { primary: ['trapecio'], secondary: [] };
  if (has(/farmer|carry|paseo/)) return { primary: ['trapecio', 'core'], secondary: [] };
  return null;
}

export function musclesForExercise(key, name) {
  return EXERCISE_MUSCLES[key] || inferFromName(name) || null;
}

// Calcula el estado de cada grupo muscular (-5 a +5).
// Inputs: sets = [{ exercise_key, exercise_name, completed_at, reps_done, weight_kg }]
// nowMs = referencia temporal (Date.now() por defecto)
export function computeMuscleState(sets, nowMs = Date.now()) {
  const HORIZON_DAYS = 21;
  const groups = {};
  for (const m of MUSCLE_GROUPS) {
    groups[m] = { sets_7d: 0, sets_14d: 0, volume_7d: 0, last_hit_ms: 0 };
  }

  for (const s of sets || []) {
    const ts = s.completed_at ? new Date(String(s.completed_at).endsWith('Z') ? s.completed_at : s.completed_at + 'Z').getTime() : 0;
    if (!ts) continue;
    const ageDays = (nowMs - ts) / 86400000;
    if (ageDays > HORIZON_DAYS) continue;
    const muscles = musclesForExercise(s.exercise_key, s.exercise_name);
    if (!muscles) continue;
    const reps = Number(s.reps_done) || 0;
    const w = Number(s.weight_kg) || 0;
    const vol = reps * (w > 0 ? w : 1); // bodyweight cuenta como 1
    const addToGroup = (grp, weight) => {
      const g = groups[grp]; if (!g) return;
      if (ageDays <= 7)  { g.sets_7d  += weight; g.volume_7d += vol * weight; }
      if (ageDays <= 14) { g.sets_14d += weight; }
      g.last_hit_ms = Math.max(g.last_hit_ms, ts);
    };
    for (const grp of muscles.primary || []) addToGroup(grp, 1.0);
    for (const grp of muscles.secondary || []) addToGroup(grp, 0.5);
  }

  // Dos scorings, mismo dato → dos vistas:
  //
  // 1) building_score: −5 (perdiendo músculo) a +5 (construyendo). Alto = bueno.
  //    Mide progreso real (más entrenamiento reciente = mejor).
  //
  // 2) opportunity_score: −5 (recién entrenado, en plena fatiga) a +5 (necesita
  //    entreno urgente, perdiendo músculo). Alto = atención. Centro (0) =
  //    ventana óptima para entrenar otra vez. Captura el coste de oportunidad:
  //    aunque a los 6 días estés "recuperado", se te escapa la ventana de crecimiento.
  const result = [];
  for (const m of MUSCLE_GROUPS) {
    const g = groups[m];
    const neverTrained = !g.last_hit_ms;
    const lastDays = neverTrained ? 999 : (nowMs - g.last_hit_ms) / 86400000;

    // building_score
    let buildingScore, buildingState;
    if (lastDays > 14) { buildingScore = -5; buildingState = 'perdiendo'; }
    else if (lastDays > 10) { buildingScore = -3; buildingState = 'cayendo'; }
    else if (lastDays > 7) { buildingScore = -1; buildingState = 'standby'; }
    else {
      const s = g.sets_7d;
      if (s >= 10)      { buildingScore = 5; buildingState = 'construyendo'; }
      else if (s >= 7)  { buildingScore = 4; buildingState = 'construyendo'; }
      else if (s >= 5)  { buildingScore = 3; buildingState = 'creciendo'; }
      else if (s >= 3)  { buildingScore = 2; buildingState = 'creciendo'; }
      else if (s >= 1)  { buildingScore = 1; buildingState = 'tocado'; }
      else              { buildingScore = 0; buildingState = 'standby'; }
    }

    // opportunity_score (ventana óptima de re-estímulo)
    // 0-1d: −5 (recién, en fatiga aguda)
    // 1-2d: −3 (recuperando)
    // 2-4d: 0 (zona óptima, listo para nuevo estímulo)
    // 4-6d: +1 (todavía bien, pero ventana cerrándose)
    // 6-9d: +3 (ya deberías haberlo entrenado)
    // 9-12d: +4 (urgente, hipertrofia se estanca)
    // 12+d ó nunca: +5 (perdiendo o sin estímulo)
    let oppScore, oppState;
    if (neverTrained) { oppScore = 5; oppState = 'sin-datos'; }
    else if (lastDays > 12) { oppScore = 5; oppState = 'critico'; }
    else if (lastDays > 9) { oppScore = 4; oppState = 'urgente'; }
    else if (lastDays > 6) { oppScore = 3; oppState = 'entrenar-pronto'; }
    else if (lastDays > 4) { oppScore = 1; oppState = 'ventana-cerrando'; }
    else if (lastDays > 2) { oppScore = 0; oppState = 'optimo'; }
    else if (lastDays > 1) { oppScore = -3; oppState = 'recuperando'; }
    else { oppScore = -5; oppState = 'fatigado'; }

    result.push({
      muscle: m,
      label: MUSCLE_LABELS[m],
      // building view
      building_score: buildingScore,
      building_state: buildingState,
      // opportunity view
      opportunity_score: oppScore,
      opportunity_state: oppState,
      // datos brutos
      sets_7d: Math.round(g.sets_7d * 10) / 10,
      sets_14d: Math.round(g.sets_14d * 10) / 10,
      days_since: lastDays > 90 ? null : Math.round(lastDays * 10) / 10,
      // legacy (compatibilidad con cliente anterior)
      score: buildingScore,
      state: buildingState,
    });
  }
  return result;
}
