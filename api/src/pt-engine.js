// Personal Trainer engine — propone próximos días basándose en histórico real + LLM.

import { callCoach } from './coach.js';

const SYSTEM_PROMPT = `Eres el entrenador personal de RJJ, especialista en hipertrofia funcional con perfil atlético.
Objetivo: ganar masa muscular con calidad sostenida.
Programa base: Mass Functional 5 días/semana — push, pull, back, legs, fullbody, upper-heavy.
Sesión objetivo: 40 minutos MÁXIMO por entrenamiento.

Recibirás un JSON con:
- recent_gym: últimos 10 entrenos reales (fecha + day_key)
- forbidden_today: grupos que NO puedes proponer hoy (entrenados hace ≤2 días)
- recovery_priority: grupos que llevan ≥4 días sin trabajar (priorizar)
- recent_cycling, weight_trend, sleep_recent_h, equipment
- gym_preferences: texto en lenguaje natural con estilo del gym, ejercicios preferidos y a evitar — RESPÉTALO al describir el día (en el campo reason cita brevemente la preferencia si aplica)

Devuelve EXACTAMENTE un array JSON con 5 días empezando HOY:
[
  {"date":"YYYY-MM-DD","type":"gym","day_key":"push","reason":"frase corta"},
  {"date":"YYYY-MM-DD","type":"cycling","reason":"frase corta"},
  {"date":"YYYY-MM-DD","type":"rest","reason":"frase corta"}
]

REGLAS DURAS (no negociables):
- type ∈ {gym, cycling, rest}
- day_key SOLO si type=gym; valores: push, pull, back, legs, fullbody, upper-heavy.
- PROHIBIDO repetir un day_key listado en forbidden_today para HOY. Si todo está prohibido, propón cycling o rest.
- Si recovery_priority no está vacío, prioriza esos grupos los próximos días.
- Trata "pull" y "back" como grupos relacionados (ambos trabajan dorsales): si ayer fue back, hoy no pull, y viceversa.
- Sueño <6h ayer → día más ligero (cycling z2 o rest, NO fuerza intensa).
- 1-2 días de rest por semana son obligatorios.
- Mezclar bici si entrenó 5+ días seguidos.
- reason: máximo 12 palabras, accionable. Cita el día reciente si es relevante (ej: "back el día 5, hoy push").
- Sesión 40 min máximo.

Devuelve SOLO el array JSON, sin markdown ni explicaciones.`;

// Grupos que comparten musculatura: entrenar uno implica reciente trabajo del otro
const GROUP_FAMILY = {
  push: ['push', 'upper-heavy', 'fullbody'],
  pull: ['pull', 'back', 'upper-heavy', 'fullbody'],
  back: ['back', 'pull', 'upper-heavy', 'fullbody'],
  legs: ['legs', 'fullbody'],
  fullbody: ['fullbody', 'push', 'pull', 'back', 'legs'],
  'upper-heavy': ['upper-heavy', 'push', 'pull', 'back', 'fullbody'],
};

function daysAgo(dateStr) {
  const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00');
  const d = new Date(dateStr + 'T00:00');
  return Math.round((today - d) / 86400000);
}

export async function buildContext(env, db) {
  const profile = await db.getProfile();

  const { results: gymSessions } = await db.d1.prepare(
    `SELECT day_key, date(started_at) AS date, status,
            CAST((julianday(COALESCE(ended_at, datetime('now'))) - julianday(started_at)) * 86400 AS INTEGER) AS duration_sec
     FROM gym_session
     WHERE user_id = ? AND status IN ('done','partial')
     ORDER BY started_at DESC LIMIT 10`,
  ).bind(db.userId).all();

  // Grupos prohibidos hoy: entrenados hace ≤2 días (incluye familia)
  const forbidden = new Set();
  for (const s of gymSessions) {
    const ago = daysAgo(s.date);
    if (ago <= 2 && s.day_key && GROUP_FAMILY[s.day_key]) {
      for (const g of GROUP_FAMILY[s.day_key]) forbidden.add(g);
    }
  }
  // Recovery: grupos que no aparecen en los últimos 10 entrenos o llevan ≥4 días
  const lastSeen = {};
  for (const s of gymSessions) {
    if (s.day_key && (lastSeen[s.day_key] === undefined || daysAgo(s.date) < lastSeen[s.day_key])) {
      lastSeen[s.day_key] = daysAgo(s.date);
    }
  }
  const allGroups = ['push', 'pull', 'back', 'legs', 'upper-heavy'];
  const recovery = allGroups.filter((g) => lastSeen[g] === undefined || lastSeen[g] >= 4);

  const { results: cycSessions } = await db.d1.prepare(
    `SELECT date(started_at) AS date, distance_km, duration_sec
     FROM cycling_session
     WHERE user_id = ? AND status='done'
     ORDER BY started_at DESC LIMIT 7`,
  ).bind(db.userId).all();

  const { results: weights } = await db.d1.prepare(
    "SELECT date(measured_at) AS date, weight_kg FROM body_log WHERE user_id = ? AND weight_kg IS NOT NULL ORDER BY measured_at DESC LIMIT 7",
  ).bind(db.userId).all();

  const { results: sleep } = await db.d1.prepare(
    "SELECT date, sleep_minutes FROM daily_summary WHERE user_id = ? AND sleep_minutes IS NOT NULL ORDER BY date DESC LIMIT 5",
  ).bind(db.userId).all();

  let equip = {};
  try { equip = JSON.parse(profile.gym_equipment || '{}'); } catch {}
  const equipment = Object.entries(equip).filter(([_, v]) => v).map(([k]) => k);
  const preferences = profile.gym_preferences || '';

  const today = new Date().toISOString().slice(0, 10);
  return {
    today,
    profile: {
      age: profile.age || 45,
      weight_kg: profile.weight_kg || 70,
      height_cm: profile.height_cm || 175,
      goal: 'ganar masa muscular · perfil atlético',
      surplus_pct: profile.surplus_pct || 15,
    },
    program: 'mass-functional · 5 días · push, pull/back, legs, fullbody, upper-heavy',
    session_target_min: 40,
    forbidden_today: [...forbidden],
    recovery_priority: recovery,
    recent_gym: gymSessions.map((s) => `${s.date} (hace ${daysAgo(s.date)}d): ${s.day_key} · ${Math.round((s.duration_sec || 0) / 60)}min · ${s.status}`),
    recent_cycling: cycSessions.map((s) => `${s.date}: ${(s.distance_km || 0).toFixed(1)}km en ${Math.round((s.duration_sec || 0) / 60)}min`),
    weight_trend: weights.map((w) => `${w.date}: ${w.weight_kg}kg`),
    sleep_recent_h: sleep.map((s) => `${s.date}: ${Math.round((s.sleep_minutes / 60) * 10) / 10}h`),
    equipment,
    gym_preferences: preferences,
    weight_inventory_kg: {
      dumbbells: [5, 7.5, 10, 12, 15, 17.5, 20, 22.5, 25, 27.5, 30, 32.5, 35, 37.5, 40],
      light_set: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      fixed_barbells: [10, 15, 20, 25, 30],
    },
  };
}

export async function generatePlan(env, db) {
  const ctx = await buildContext(env, db);
  const profile = await db.getProfile();
  const userMsg = `Mi contexto:\n\n${JSON.stringify(ctx, null, 2)}\n\nPropón los próximos 5 días empezando HOY (${ctx.today}). Devuelve SOLO el array JSON.`;
  const reply = await callCoach(profile, [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: userMsg },
  ], { jsonOnly: true, env });

  // Parse: extraer primer array JSON
  let plan;
  try {
    const m = reply.match(/\[\s*\{[\s\S]*?\}\s*(?:,\s*\{[\s\S]*?\}\s*)*\]/);
    plan = JSON.parse(m ? m[0] : reply);
  } catch (e) {
    throw new Error('LLM devolvió formato inválido: ' + reply.slice(0, 300));
  }
  if (!Array.isArray(plan) || !plan.length) throw new Error('LLM devolvió plan vacío');

  // Validación + persistencia
  const valid = plan.filter((d) => d && d.date && d.type && /^(gym|cycling|rest)$/.test(d.type));
  for (const d of valid) {
    await db.d1.prepare(
      `INSERT INTO pt_plan (user_id, date, type, day_key, reason, generated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, date) DO UPDATE SET
         type=excluded.type, day_key=excluded.day_key, reason=excluded.reason, generated_at=datetime('now')`,
    ).bind(db.userId, d.date, d.type, d.day_key || null, d.reason || null).run();
  }
  return valid;
}

export async function getPlan(env, db, fromDate, days = 7) {
  const start = fromDate || new Date().toISOString().slice(0, 10);
  const { results } = await db.d1.prepare(
    `SELECT date, type, day_key, reason, generated_at
     FROM pt_plan
     WHERE user_id = ? AND date >= ?
     ORDER BY date ASC LIMIT ?`,
  ).bind(db.userId, start, days).all();
  return results || [];
}
