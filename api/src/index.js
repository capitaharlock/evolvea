// Worker — D1 + bearer token + cron coach.

import { DB, toSqliteDate } from './db.js';
import { encrypt } from './crypto.js';
import { hashPassword, verifyPassword, newSessionToken, normalizeEmail, isValidEmail } from './auth.js';
import { syncGarmin, garminCreateStrengthActivity, garminUpdateActivity } from './garmin.js';
import { CyclingDB } from './cycling.js';
import { generatePlan, getPlan } from './pt-engine.js';
import { callCoach, parseNutrition, parseNutritionFromImage, nutritionCoachSuggest, buildContext, editGymSessionWithLLM } from './coach.js';
import { sendWebPush } from './push.js';

// Versión desplegada. Debe coincidir con web/js/app.js window.APP_VERSION.
// El cliente consulta /api/version (1/día) y si difiere muestra banner de update.
const APP_VERSION = 'v130';

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

// Allowlist explícita de orígenes que pueden hablar con la API desde el navegador.
// Bearer auth ya protege los endpoints, pero restringir CORS es defense in depth:
// evita que un atacante engañe al navegador de la víctima para que ejecute peticiones
// desde un dominio que no controlamos.
const ALLOWED_ORIGINS = [
  'https://evolvea.pages.dev',
  // El alias viejo sigue resolviendo hasta que limpiemos Pages
  'https://rjj-trainer.pages.dev',
];
const ALLOWED_ORIGIN_REGEXES = [
  // Preview deploys: <hash>.evolvea.pages.dev
  /^https:\/\/[a-z0-9-]+\.evolvea\.pages\.dev$/,
  // Dev local
  /^http:\/\/localhost(:\d+)?$/,
  /^http:\/\/127\.0\.0\.1(:\d+)?$/,
];

function pickAllowedOrigin(req, env) {
  // Si el usuario fuerza un origen específico via env, respetar (escape hatch).
  if (env.ALLOW_ORIGIN && env.ALLOW_ORIGIN !== '*') return env.ALLOW_ORIGIN;
  const origin = req.headers.get('Origin') || '';
  if (!origin) return ''; // requests no-browser (curl, app móvil) no necesitan CORS
  if (ALLOWED_ORIGINS.includes(origin)) return origin;
  if (ALLOWED_ORIGIN_REGEXES.some((re) => re.test(origin))) return origin;
  // En vez de devolver "*" eco-amos el origen sólo si está permitido. Si no, vacío
  // → el navegador bloqueará la respuesta. La API en sí no devuelve datos sensibles
  // sin token, así que esto es defense in depth.
  return '';
}

const cors = (env, req) => {
  const allowed = req ? pickAllowedOrigin(req, env) : (env.ALLOW_ORIGIN || '');
  const h = {
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,PATCH,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    'Vary': 'Origin',
  };
  if (allowed) h['Access-Control-Allow-Origin'] = allowed;
  return h;
};

// Parsea ID de URL devolviendo null si no es entero válido (evita 500 por NaN).
function parsePathId(s) {
  const n = parseInt(s, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}
// Body JSON con manejo seguro (devuelve {} en lugar de tirar 500).
async function safeBody(req) {
  try { return (await req.json()) || {}; } catch { return null; }
}

// Normaliza el array de sets devuelto por el LLM, filtrando entradas inválidas.
function normalizeSets(arr) {
  return (arr || []).map((s) => ({
    reps: Number.isFinite(Number(s?.reps)) ? Number(s.reps) : null,
    weight_kg: Number.isFinite(Number(s?.weight_kg)) ? Number(s.weight_kg) : null,
  })).filter((s) => s.reps != null || s.weight_kg != null);
}

// Slug estable para exercise_key a partir de un nombre legible.
function slugifyExercise(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'ejercicio';
}

// ── Rate limiting in-memory por isolate ──────────────────────────────────
// Cloudflare Workers no comparten estado entre isolates, así que esto es una
// protección base (no perfecta): un atacante que pegue desde muchas regiones
// puede saltarse el límite. Para protección dura, activar Rate Limiting Rules
// en el dashboard de Cloudflare a nivel de zona/worker.
const RL_WINDOW_MS = 60_000;
const RL_LIMITS = {
  unauth: 10,     // sin Authorization válido — peticiones por IP por minuto
  auth: 12,       // login/signup por IP — anti-bruteforce de credenciales
  llm: 30,        // endpoints que cuestan dinero (LLM, vision) — por usuario post-auth
  default: 200,   // resto — por usuario post-auth
};
const _rlStore = new Map();

function rateLimitKey(req, scope, userId) {
  // Post-auth acotamos por usuario (un usuario abusivo no consume el cupo de otro);
  // pre-auth (userId null) caemos a la IP.
  if (userId != null) return `${scope}:u${userId}`;
  const ip = req.headers.get('CF-Connecting-IP')
          || req.headers.get('X-Forwarded-For')?.split(',')[0]?.trim()
          || 'unknown';
  return `${scope}:${ip}`;
}
function checkRateLimit(req, scope, userId = null) {
  const limit = RL_LIMITS[scope] ?? RL_LIMITS.default;
  const key = rateLimitKey(req, scope, userId);
  const now = Date.now();
  let entry = _rlStore.get(key);
  if (!entry || now - entry.windowStart > RL_WINDOW_MS) {
    entry = { count: 0, windowStart: now };
    _rlStore.set(key, entry);
  }
  entry.count += 1;
  if (_rlStore.size > 2000) {
    const oldest = [..._rlStore.entries()].sort((a, b) => a[1].windowStart - b[1].windowStart)[0];
    if (oldest) _rlStore.delete(oldest[0]);
  }
  return { ok: entry.count <= limit, retryAfter: Math.ceil((RL_WINDOW_MS - (now - entry.windowStart)) / 1000) };
}
function isLlmEndpoint(p) {
  return p.startsWith('/api/nutrition/coach-suggest')
      || p.startsWith('/api/coach/')
      || p.startsWith('/api/meals/photo')
      || (p.startsWith('/api/gym/session/') && p.endsWith('/edit'))
      || p === '/api/gym/alternatives'
      || p === '/api/gym/adjust-today'
      || p === '/api/gym/manual-log'
      || p.startsWith('/api/pt/')
      || p === '/api/nutrition/evaluate';
}

function bearerToken(req) {
  const h = req.headers.get('Authorization');
  return h?.startsWith('Bearer ') ? h.slice(7) : null;
}

// Resuelve el usuario autenticado a partir del token Bearer.
// - El ACCESS_TOKEN legado mapea al usuario id=1 (datos previos a multiusuario),
//   para no romper el cliente existente durante la migración.
// - El resto son tokens de sesión opacos (tabla sessions).
// Devuelve la fila users o null.
async function resolveUser(req, env, db) {
  const tok = bearerToken(req);
  if (!tok) return null;
  if (env.ACCESS_TOKEN && tok === env.ACCESS_TOKEN) {
    return (await db.getUserById(1)) || { id: 1, display_name: 'crack', email: null };
  }
  return await db.getUserBySession(tok);
}

// Sesión de larga duración: una vez dentro no debe caducar en uso normal (~10 años).
const SESSION_TTL_DAYS = 3650;

// Día lógico empieza a las 03:00. Si son las 02:30 todavía es "ayer".
const logicalDayStartISO = () => {
  const d = new Date();
  if (d.getHours() < 3) d.setDate(d.getDate() - 1);
  d.setHours(3, 0, 0, 0);
  return d.toISOString();
};
const startOfDay = logicalDayStartISO;

async function todayContext(db) {
  const start = startOfDay();
  const date = new Date().toISOString().slice(0, 10);
  const [meals, workouts, daily, body] = await Promise.all([
    db.mealsSince(start),
    db.workoutsSince(start),
    db.dailyFor(date),
    db.bodyHistory(5),
  ]);
  return { meals, workouts, daily, body };
}

async function runCoachCheck(env, db) {
  const profile = await db.getProfile();
  if (!profile.notifications_enabled) return null;
  if (!profile.push_subscription) return null;

  const hour = new Date().getHours();
  if (hour < (profile.checkin_start_hour ?? 8) || hour > (profile.checkin_end_hour ?? 23)) return null;

  const { meals, workouts, daily, body } = await todayContext(db);
  const ctx = buildContext(profile, daily, meals, workouts, body);

  const reply = await callCoach(profile, [
    { role: 'user', content: 'Estado actual:\n' + JSON.stringify(ctx, null, 2) +
        '\n\nDecide si toca avisar. Si sí, devuelve {"notify":true,"title":"...","message":"..."}. Si no, {"notify":false}.' },
  ], { jsonOnly: true, env });

  let parsed;
  try { parsed = JSON.parse(reply.match(/\{[\s\S]*\}/)?.[0] || reply); }
  catch { return null; }
  if (!parsed.notify) return null;

  await db.addCoachMessage('coach', parsed.message || parsed.title, 'cron', 1);

  try {
    const sub = JSON.parse(profile.push_subscription);
    await sendWebPush(env, sub, {
      title: parsed.title || 'Coach',
      body: parsed.message || '',
      url: '/',
    });
  } catch (e) {
    console.warn('push send failed', e.message);
  }
  return parsed;
}

function tryJson(s) { try { return s ? JSON.parse(s) : null; } catch { return null; } }

// Weather durante la VENTANA esperada de ruta (no solo "ahora").
// `durationHours` = duración esperada de la ruta (basada en la media histórica).
// Evalúa max temp y max precip durante esa ventana, así detecta calor extremo
// que te va a pillar a mitad de camino aunque ahora estés a 24°.
async function fetchReadinessWeather(lat, lng, durationHours = 2) {
  // Cubrimos un margen extra (duración + 1h) por si la ruta se alarga
  const horizon = Math.max(2, Math.min(8, Math.ceil(durationHours + 1)));
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lng.toFixed(3)}`
    + `&current=temperature_2m,precipitation,weather_code`
    + `&hourly=temperature_2m,precipitation_probability,uv_index`
    + `&forecast_hours=${horizon}&timezone=auto`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 6000);
  const r = await fetch(url, { signal: ctrl.signal });
  clearTimeout(t);
  if (!r.ok) return null;
  const j = await r.json();
  const tNow = j.current?.temperature_2m;
  const precipNow = j.current?.precipitation ?? 0;
  const temps = j.hourly?.temperature_2m || [];
  const probs = j.hourly?.precipitation_probability || [];
  const uv = j.hourly?.uv_index || [];
  // Ventana = duración esperada (redondeada a entero). Mínimo 2 horas.
  const n = Math.max(2, Math.min(horizon, Math.ceil(durationHours)));
  const tempWindow = temps.slice(0, n);
  const probWindow = probs.slice(0, n);
  const uvWindow = uv.slice(0, n);
  const tMax = tempWindow.length ? Math.max(...tempWindow) : tNow;
  const probMax = probWindow.length ? Math.max(...probWindow) : 0;
  const uvMax = uvWindow.length ? Math.max(...uvWindow) : 0;
  // Heurística (con peso a calor sostenido durante la ruta):
  //  rojo:  lluvia ahora, lluvia >70% en la ventana, calor ≥30°,
  //         o calor ≥27° con UV ≥7 (insolación severa)
  //  amari: lluvia 40-70%, calor 26-30°, frío ≤4°
  //  verde: resto
  const fmtDur = `(${Math.round(durationHours * 10) / 10}h)`;
  let level = 'green', label = `${Math.round(tNow)}°`;
  if (precipNow > 0.2) { level = 'red'; label = 'Lluvia ahora'; }
  else if (probMax >= 70) { level = 'red'; label = `Lluvia ${probMax}% ${fmtDur}`; }
  else if (tMax >= 30) { level = 'red'; label = `Calor ${Math.round(tMax)}° en ${n}h`; }
  else if (tMax >= 27 && uvMax >= 7) { level = 'red'; label = `Calor + UV ${Math.round(uvMax)}`; }
  else if (probMax >= 40) { level = 'yellow'; label = `Lluvia posible ${probMax}%`; }
  else if (tMax >= 26) { level = 'yellow'; label = `${Math.round(tNow)}°→${Math.round(tMax)}° en ${n}h`; }
  else if (tNow <= 4) { level = 'yellow'; label = `Frío ${Math.round(tNow)}°`; }
  else { level = 'green'; label = `${Math.round(tNow)}° estable ${fmtDur}`; }
  return { level, label, temp_now: tNow, temp_max: tMax, precip_prob_max: probMax, uv_max: uvMax, hours_evaluated: n };
}

// Evalúa fatiga muscular y nutrición/digestión con el LLM.
// Devuelve { muscle: {level, label}, nutrition: {level, label} } o null si falla.
async function evaluateReadinessLLM(profile, { cyclingHistory, meals }, env) {
  const { callLLM } = await import('./coach.js');
  const rawProvider = profile.nutrition_provider || profile.llm_provider;
  const provider = (!rawProvider || rawProvider === 'openrouter') ? 'aimlapi' : rawProvider;
  const key = profile.nutrition_api_key || profile.llm_api_key || env?.AIMLAPI_API_KEY || env?.OPENROUTER_API_KEY;
  if (!key) return null;
  const model = profile.nutrition_model || 'deepseek/deepseek-chat';
  const system = `Evalúas si un ciclista debería salir a rodar AHORA. Devuelves SOLO JSON, sin prosa.
Eres conciso, basado en evidencia. Sin condescendencia.

CRITERIOS:
- Fatiga muscular: una ruta hace <12h con >30 min o >15 km = pierna cargada (yellow). Múltiples rutas seguidas sin descanso o ruta dura hace <24h = rojo. Sin rutas en 48h = green.
- Nutrición/digestión: comida >300 kcal hace <90 min = digestión activa (yellow). Comida pesada (>600 kcal) hace <120 min = rojo. Ligera (<200 kcal) o >2h = green. Sin comer nada en >5h y baja kcal hoy = yellow (riesgo bajón).

LABELS: máximo 3 palabras, en español, sin emojis. Ej: "Pierna cargada", "Recuperado", "Digestión activa", "Sin comer 6h".

Formato:
{"muscle":{"level":"green|yellow|red","label":"..."},"nutrition":{"level":"green|yellow|red","label":"..."}}`;
  const userPayload = {
    ahora: new Date().toISOString(),
    rutas_recientes: cyclingHistory,
    comidas_12h: meals,
  };
  const raw = await callLLM({
    provider, key, model,
    system,
    messages: [{ role: 'user', content: JSON.stringify(userPayload) }],
    jsonOnly: true,
  });
  let parsed;
  try {
    let s = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a !== -1 && b > a) s = s.slice(a, b + 1);
    parsed = JSON.parse(s);
  } catch { return null; }
  const norm = (x) => {
    if (!x) return null;
    const lvl = ['green', 'yellow', 'red'].includes(x.level) ? x.level : 'gray';
    const lbl = String(x.label || '').slice(0, 40);
    return { level: lvl, label: lbl };
  };
  return { muscle: norm(parsed.muscle), nutrition: norm(parsed.nutrition) };
}

// Procesa una comida via LLM y actualiza la fila. Se invoca vía ctx.waitUntil()
// para no bloquear la respuesta. La fuente (texto/imagen) se preserva siempre.
async function processMealLLM(env, mealId, { image, text }) {
  const db = new DB(env.DB);
  try {
    const profile = await db.getProfile();
    let out;
    if (image) out = await parseNutritionFromImage(profile, image, env, text || null);
    else out = await parseNutrition(profile, text, env);
    const t = out.totals || {};
    const hs = Number.isFinite(Number(out.health_score)) ? Math.max(1, Math.min(5, Math.round(Number(out.health_score)))) : null;
    const hr = typeof out.health_reason === 'string' ? out.health_reason.slice(0, 100) : null;
    await env.DB.prepare(
      `UPDATE meals SET description = ?, grams = ?, calories = ?, protein_g = ?, carbs_g = ?, fat_g = ?, fiber_g = ?, raw = ?, health_score = ?, health_reason = ?, status = 'done', error_msg = NULL WHERE id = ?`,
    ).bind(
      out.description || 'Comida',
      t.grams || null,
      t.calories || 0,
      t.protein_g || 0,
      t.carbs_g || 0,
      t.fat_g || 0,
      t.fiber_g || null,
      JSON.stringify(out),
      hs,
      hr,
      mealId,
    ).run();
  } catch (e) {
    await env.DB.prepare(
      `UPDATE meals SET status = 'failed', error_msg = ?, description = ? WHERE id = ?`,
    ).bind(String(e.message || e).slice(0, 300), '❌ ' + (e.message || 'error LLM'), mealId).run();
  }
}

async function handle(req, env, ctx) {
  const url = new URL(req.url);
  const p = url.pathname;
  const method = req.method;

  if (method === 'OPTIONS') return new Response(null, { headers: cors(env, req) });
  if (p === '/api/health') return json({ ok: true, version: APP_VERSION }, 200, cors(env, req));
  // Versión actual desplegada (público, sin auth) — el cliente la compara con la suya.
  if (p === '/api/version') return json({ version: APP_VERSION }, 200, cors(env, req));

  if (!env.DB) return json({ error: 'D1 binding "DB" no configurado' }, 500, cors(env, req));
  const db = new DB(env.DB);

  // ── Auth pública (guest/signup/login): sin sesión previa, rate-limit por IP ──────
  // Invitado anónimo: nadie está obligado a registrarse. Crea un user is_guest y
  // su sesión; los datos persisten bajo ese user_id mientras dure el token.
  if (p === '/api/auth/guest' && method === 'POST') {
    const rl = checkRateLimit(req, 'auth');
    if (!rl.ok) return json({ error: 'too many requests' }, 429, { ...cors(env, req), 'Retry-After': String(rl.retryAfter) });
    const u = await db.createGuestUser();
    await db.d1.prepare('INSERT OR IGNORE INTO profile (user_id, display_name) VALUES (?, ?)')
      .bind(u.id, 'crack').run().catch(() => {});
    const token = newSessionToken();
    await db.createSession(token, u.id, new Date(Date.now() + SESSION_TTL_DAYS * 86400000).toISOString());
    return json({ token, user: { id: u.id, email: null, display_name: u.display_name, is_guest: true } }, 200, cors(env, req));
  }
  if (p === '/api/auth/signup' && method === 'POST') {
    const rl = checkRateLimit(req, 'auth');
    if (!rl.ok) return json({ error: 'too many requests' }, 429, { ...cors(env, req), 'Retry-After': String(rl.retryAfter) });
    const b = await safeBody(req); if (!b) return json({ error: 'json inválido' }, 400, cors(env, req));
    const email = normalizeEmail(b.email);
    const password = String(b.password || '');
    if (!isValidEmail(email)) return json({ error: 'email inválido' }, 400, cors(env, req));
    if (password.length < 8) return json({ error: 'la contraseña debe tener al menos 8 caracteres' }, 400, cors(env, req));
    if (await db.getUserByEmail(email)) return json({ error: 'ese email ya está registrado' }, 409, cors(env, req));
    const user = await db.createUser(email, b.display_name || null, await hashPassword(password));
    // Crea su fila de profile (multiusuario: una por user_id)
    await db.d1.prepare('INSERT OR IGNORE INTO profile (user_id, display_name) VALUES (?, ?)')
      .bind(user.id, b.display_name || 'crack').run().catch(() => {});
    const token = newSessionToken();
    await db.createSession(token, user.id, new Date(Date.now() + SESSION_TTL_DAYS * 86400000).toISOString());
    return json({ token, user: { id: user.id, email, display_name: user.display_name, is_guest: false } }, 200, cors(env, req));
  }
  if (p === '/api/auth/login' && method === 'POST') {
    const rl = checkRateLimit(req, 'auth');
    if (!rl.ok) return json({ error: 'too many requests' }, 429, { ...cors(env, req), 'Retry-After': String(rl.retryAfter) });
    const b = await safeBody(req); if (!b) return json({ error: 'json inválido' }, 400, cors(env, req));
    const email = normalizeEmail(b.email);
    const user = await db.getUserByEmail(email);
    // Verifica siempre (aunque no exista el user) para no filtrar qué emails existen.
    const ok = user ? await verifyPassword(String(b.password || ''), user.password_hash) : await verifyPassword('x', 'pbkdf2$1$AAAA$AAAA');
    if (!user || !ok) return json({ error: 'credenciales inválidas' }, 401, cors(env, req));
    const token = newSessionToken();
    await db.createSession(token, user.id, new Date(Date.now() + SESSION_TTL_DAYS * 86400000).toISOString());
    await db.touchLogin(user.id);
    return json({ token, user: { id: user.id, email: user.email, display_name: user.display_name, is_guest: !!user.is_guest } }, 200, cors(env, req));
  }

  // ── Resolución de usuario para el resto de endpoints ──────────────────────
  const user = await resolveUser(req, env, db);
  if (!user) {
    const rl = checkRateLimit(req, 'unauth');
    if (!rl.ok) return json({ error: 'too many requests' }, 429, { ...cors(env, req), 'Retry-After': String(rl.retryAfter) });
    return json({ error: 'unauthorized' }, 401, cors(env, req));
  }
  db.userId = user.id;

  // Rate limit post-auth: por usuario, y cap aparte para endpoints LLM (caros).
  {
    const scope = isLlmEndpoint(p) ? 'llm' : 'default';
    const rl = checkRateLimit(req, scope, user.id);
    if (!rl.ok) {
      return json({ error: 'too many requests', scope }, 429, { ...cors(env, req), 'Retry-After': String(rl.retryAfter) });
    }
  }

  if (p === '/api/auth/me' && method === 'GET') {
    // Para invitados el email es un placeholder interno → no lo exponemos.
    return json({ id: user.id, email: user.is_guest ? null : user.email, display_name: user.display_name, is_guest: !!user.is_guest }, 200, cors(env, req));
  }
  if (p === '/api/auth/logout' && method === 'POST') {
    const tok = bearerToken(req);
    if (tok && tok !== env.ACCESS_TOKEN) await db.deleteSession(tok);
    return json({ ok: true }, 200, cors(env, req));
  }
  // Claim: un invitado fija email+password y se convierte en cuenta real,
  // conservando su mismo user_id (y por tanto todos sus datos).
  if (p === '/api/auth/claim' && method === 'POST') {
    if (!user.is_guest) return json({ error: 'esta cuenta ya está registrada' }, 409, cors(env, req));
    const b = await safeBody(req); if (!b) return json({ error: 'json inválido' }, 400, cors(env, req));
    const email = normalizeEmail(b.email);
    const password = String(b.password || '');
    if (!isValidEmail(email)) return json({ error: 'email inválido' }, 400, cors(env, req));
    if (password.length < 8) return json({ error: 'la contraseña debe tener al menos 8 caracteres' }, 400, cors(env, req));
    if (await db.getUserByEmail(email)) return json({ error: 'ese email ya está registrado' }, 409, cors(env, req));
    const updated = await db.claimUser(user.id, email, b.display_name || null, await hashPassword(password));
    if (!updated) return json({ error: 'no se pudo registrar' }, 409, cors(env, req));
    return json({ user: { id: updated.id, email: updated.email, display_name: updated.display_name, is_guest: false } }, 200, cors(env, req));
  }

  // --- Profile ---
  if (p === '/api/profile' && method === 'GET') {
    const prof = await db.getProfile();
    // No exponer secretos al cliente (claves LLM + credenciales/tokens Garmin)
    delete prof.llm_api_key; delete prof.nutrition_api_key;
    delete prof.garmin_email_enc; delete prof.garmin_password_enc;
    delete prof.garmin_oauth1_token; delete prof.garmin_oauth1_secret;
    delete prof.garmin_oauth2_token; delete prof.garmin_oauth2_refresh_token;
    return json(prof, 200, cors(env, req));
  }
  if (p === '/api/profile' && method === 'POST') {
    const patch = await req.json();
    delete patch.id;
    // Si vienen claves nuevas, se actualizan; si vienen vacías, no.
    for (const k of Object.keys(patch)) if (patch[k] === '' || patch[k] === undefined) delete patch[k];
    await db.updateProfile(patch);
    return json({ ok: true }, 200, cors(env, req));
  }

  // --- Garmin ---
  if (p === '/api/garmin/credentials' && method === 'POST') {
    const { email, password } = await req.json();
    const e = await encrypt(env, email);
    const pw = await encrypt(env, password);
    await db.updateProfile({ garmin_email_enc: e, garmin_password_enc: pw, garmin_last_error: null });
    return json({ ok: true }, 200, cors(env, req));
  }
  if (p === '/api/garmin/sync' && method === 'POST') {
    try {
      const r = await syncGarmin(env, db);
      return json({ ok: true, ...r }, 200, cors(env, req));
    } catch (e) {
      await db.updateProfile({ garmin_last_error: e.message });
      return json({ error: e.message }, 500, cors(env, req));
    }
  }

  // --- Meals ---
  if (p === '/api/meals' && method === 'GET') {
    const since = url.searchParams.get('since') || startOfDay();
    return json(await db.mealsSince(since), 200, cors(env, req));
  }
  if (p === '/api/meals/parse' && method === 'POST') {
    const profile = await db.getProfile();
    const { text } = await req.json();
    if (!text) return json({ error: 'falta text' }, 400, cors(env, req));
    try {
      const parsed = await parseNutrition(profile, text, env);
      return json(parsed, 200, cors(env, req));
    } catch (e) {
      return json({ error: e.message }, 502, cors(env, req));
    }
  }

  // Análisis foto SIN guardar (legacy) — devuelve desglose
  if (p === '/api/meals/analyze-photo' && method === 'POST') {
    const profile = await db.getProfile();
    const { image, text } = await req.json();
    if (!image) return json({ error: 'falta image' }, 400, cors(env, req));
    try {
      const out = await parseNutritionFromImage(profile, image, env, text || null);
      return json(out, 200, cors(env, req));
    } catch (e) {
      return json({ error: e.message }, 502, cors(env, req));
    }
  }

  // Endpoint unificado: foto, texto o ambos. SIN guardar — el cliente confirma con OK.
  if (p === '/api/meals/analyze' && method === 'POST') {
    const profile = await db.getProfile();
    const { image, text } = await req.json();
    if (!image && !text) return json({ error: 'falta foto o texto' }, 400, cors(env, req));
    try {
      const out = image
        ? await parseNutritionFromImage(profile, image, env, text || null)
        : await parseNutrition(profile, text, env);
      return json(out, 200, cors(env, req));
    } catch (e) {
      return json({ error: e.message }, 502, cors(env, req));
    }
  }

  // ── CAPTURE: guardado instantáneo + procesado LLM en background ──
  // El cliente envía foto/texto, recibe la fila al instante (status='pending')
  // y puede cerrar la app. El LLM se ejecuta vía ctx.waitUntil() y al terminar
  // actualiza la fila (status='done' o 'failed'). La fuente (texto/imagen) se
  // conserva siempre para reintentos posteriores.
  if (p === '/api/meals/capture' && method === 'POST') {
    const { image, text } = await req.json();
    if (!image && !text) return json({ error: 'falta foto o texto' }, 400, cors(env, req));
    const row = await db.d1.prepare(
      `INSERT INTO meals (user_id, eaten_at, source, description, calories, protein_g, carbs_g, fat_g, status, source_text, source_image)
       VALUES (?, datetime('now'), ?, ?, 0, 0, 0, 0, 'pending', ?, ?) RETURNING *`,
    ).bind(
      db.userId,
      image ? 'photo' : 'text',
      '⏳ Procesando…',
      text || null,
      image || null,
    ).first();
    // Lanza LLM en background — la respuesta ya se ha enviado
    if (ctx?.waitUntil) {
      ctx.waitUntil(processMealLLM(env, row.id, { image, text }));
    } else {
      // Fallback sin ctx (no debería pasar): procesa sincronamente
      await processMealLLM(env, row.id, { image, text });
    }
    return json(row, 200, cors(env, req));
  }

  // Reintenta el análisis LLM sobre la fuente guardada
  if (p.startsWith('/api/meals/') && p.endsWith('/retry') && method === 'POST') {
    const id = parsePathId(p.split('/')[3]); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    const meal = await db.d1.prepare('SELECT source_text, source_image FROM meals WHERE id = ? AND user_id = ?').bind(id, db.userId).first();
    if (!meal) return json({ error: 'no existe' }, 404, cors(env, req));
    if (!meal.source_text && !meal.source_image) return json({ error: 'sin datos fuente' }, 400, cors(env, req));
    await db.d1.prepare("UPDATE meals SET status = 'pending', description = '⏳ Procesando…', error_msg = NULL WHERE id = ? AND user_id = ?").bind(id, db.userId).run();
    if (ctx?.waitUntil) ctx.waitUntil(processMealLLM(env, id, { image: meal.source_image, text: meal.source_text }));
    else await processMealLLM(env, id, { image: meal.source_image, text: meal.source_text });
    return json({ ok: true, id }, 200, cors(env, req));
  }

  // Refinamiento: el usuario añade información adicional (texto) y/o cambia la hora.
  // - Si hay texto: concatena al source_text y reanaliza con LLM (imagen + texto fusionados).
  // - Si hay eaten_at: actualiza la hora (sin recalcular macros, no depende del LLM).
  if (p.startsWith('/api/meals/') && p.endsWith('/refine') && method === 'POST') {
    const id = parsePathId(p.split('/')[3]); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    const { text, eaten_at } = await req.json();
    const extra = (text || '').toString().trim();
    const newWhen = (eaten_at || '').toString().trim();
    if (!extra && !newWhen) return json({ error: 'falta texto o eaten_at' }, 400, cors(env, req));
    const meal = await db.d1.prepare('SELECT source_text, source_image FROM meals WHERE id = ? AND user_id = ?').bind(id, db.userId).first();
    if (!meal) return json({ error: 'no existe' }, 404, cors(env, req));

    // Actualiza eaten_at directamente si vino (formato ISO o "YYYY-MM-DD HH:MM[:SS]")
    if (newWhen) {
      await db.d1.prepare('UPDATE meals SET eaten_at = ? WHERE id = ? AND user_id = ?').bind(newWhen, id, db.userId).run();
    }

    // Si hay texto, reanaliza con LLM
    if (extra) {
      const prev = (meal.source_text || '').trim();
      const combined = prev ? `${prev}\n[Refinamiento del usuario]: ${extra}` : extra;
      await db.d1.prepare("UPDATE meals SET source_text = ?, status = 'pending', description = '⏳ Reanalizando…', error_msg = NULL WHERE id = ? AND user_id = ?")
        .bind(combined, id, db.userId).run();
      if (ctx?.waitUntil) ctx.waitUntil(processMealLLM(env, id, { image: meal.source_image, text: combined }));
      else await processMealLLM(env, id, { image: meal.source_image, text: combined });
    }
    const row = await db.d1.prepare('SELECT * FROM meals WHERE id = ? AND user_id = ?').bind(id, db.userId).first();
    return json(row, 200, cors(env, req));
  }

  // Edición manual (corrección por el usuario)
  if (p.startsWith('/api/meals/') && method === 'PATCH') {
    const id = parsePathId(p.split('/').pop()); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    const b = await req.json();
    const fields = []; const vals = [];
    for (const k of ['description', 'calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'grams', 'health_score', 'health_reason', 'eaten_at']) {
      if (b[k] !== undefined) { fields.push(`${k} = ?`); vals.push(b[k]); }
    }
    if (!fields.length) return json({ ok: true }, 200, cors(env, req));
    fields.push("status = 'done'"); fields.push("error_msg = NULL");
    vals.push(id); vals.push(db.userId);
    await db.d1.prepare(`UPDATE meals SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`).bind(...vals).run();
    const row = await db.d1.prepare('SELECT * FROM meals WHERE id = ? AND user_id = ?').bind(id, db.userId).first();
    return json(row, 200, cors(env, req));
  }

  // Coach nutricional: recibe foto(s) de carta + texto contexto. No persiste.
  if (p === '/api/nutrition/coach-suggest' && method === 'POST') {
    const body = await safeBody(req);
    if (!body || !body.images?.length) return json({ error: 'falta imagen' }, 400, cors(env, req));
    try {
      const profile = await db.getProfile();
      const start = startOfDay();
      const today = new Date().toISOString().slice(0, 10);
      const [meals, workouts, daily] = await Promise.all([
        db.mealsSince(start),
        db.workoutsSince(start),
        db.dailyFor(today),
      ]);
      const totals = meals.reduce((a, m) => ({
        calories: a.calories + (m.calories || 0),
        protein_g: a.protein_g + (m.protein_g || 0),
        carbs_g: a.carbs_g + (m.carbs_g || 0),
        fat_g: a.fat_g + (m.fat_g || 0),
      }), { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 });
      const w = Number(profile.weight_kg) || 75;
      const h = Number(profile.height_cm) || 175;
      const age = Number(profile.age) || 30;
      const ppk = Number(profile.protein_per_kg) || 2.0;
      const surplus = (Number(profile.surplus_pct) || 15) / 100;
      const tdee = Math.round((10*w + 6.25*h - 5*age + 5) * 1.55 * (1 + surplus));
      const targets = {
        calories: profile.target_calories || tdee,
        protein_g: profile.target_protein_g || Math.round(w * ppk),
      };
      const kcalBurned = Number(daily?.kcal_burned || 0);
      const workoutSummaries = (workouts || []).map((w) => ({
        type: w.type || 'entreno',
        duration_min: w.duration_min,
        calories: w.calories,
        started_at: w.started_at,
      }));
      const localHour = new Date().getHours();
      const mealHint = localHour < 11 ? 'desayuno'
                     : localHour < 13 ? 'almuerzo media mañana'
                     : localHour < 16 ? 'comida'
                     : localHour < 19 ? 'merienda'
                     : localHour < 22 ? 'cena'
                     : 'tentempié nocturno';
      const dayCtx = {
        totals,
        targets,
        goal: profile.goal || 'maintain',
        nowISO: new Date().toISOString(),
        localHour,
        mealHint,
        kcalBurned,
        workouts: workoutSummaries,
        mealsCount: meals.length,
      };
      const recommendation = await nutritionCoachSuggest(profile, {
        images: body.images,
        contextText: body.context_text || '',
        dayCtx,
      }, env);
      return json({ recommendation }, 200, cors(env, req));
    } catch (e) {
      return json({ error: e.message }, 502, cors(env, req));
    }
  }

  // (Legacy) Análisis foto + guardado en una sola llamada
  if (p === '/api/meals/photo' && method === 'POST') {
    const profile = await db.getProfile();
    const { image } = await req.json(); // dataURL "data:image/jpeg;base64,..."
    if (!image) return json({ error: 'falta image' }, 400, cors(env, req));
    // Inserta placeholder pendiente para que el frontend pueda mostrar spinner
    const pending = await db.insertMeal({
      source: 'photo', description: '⏳ Analizando…', calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0,
      raw: { pending: true },
    });
    // Procesa síncrono — Worker tiene 30s, suficiente
    try {
      const out = await parseNutritionFromImage(profile, image, env);
      const totals = out.totals || {};
      const hs = Number.isFinite(Number(out.health_score)) ? Math.max(1, Math.min(5, Math.round(Number(out.health_score)))) : null;
      const hr = typeof out.health_reason === 'string' ? out.health_reason.slice(0, 100) : null;
      // Update fila existente
      await db.d1.prepare(
        `UPDATE meals SET description = ?, grams = ?, calories = ?, protein_g = ?, carbs_g = ?, fat_g = ?, fiber_g = ?, raw = ?, health_score = ?, health_reason = ? WHERE id = ? AND user_id = ?`,
      ).bind(
        out.description || 'Comida',
        totals.grams || null,
        totals.calories || 0,
        totals.protein_g || 0,
        totals.carbs_g || 0,
        totals.fat_g || 0,
        totals.fiber_g || null,
        JSON.stringify(out),
        hs,
        hr,
        pending.id,
        db.userId,
      ).run();
      const updated = await db.d1.prepare('SELECT * FROM meals WHERE id = ? AND user_id = ?').bind(pending.id, db.userId).first();
      return json(updated, 200, cors(env, req));
    } catch (e) {
      await db.d1.prepare(
        `UPDATE meals SET description = ?, raw = ? WHERE id = ? AND user_id = ?`,
      ).bind('❌ Error: ' + e.message, JSON.stringify({ error: e.message }), pending.id, db.userId).run();
      return json({ error: e.message, id: pending.id }, 502, cors(env, req));
    }
  }
  if (p === '/api/meals' && method === 'POST') {
    const m = await req.json();
    const out = await db.insertMeal(m);
    return json(out, 200, cors(env, req));
  }
  if (p.startsWith('/api/meals/') && method === 'DELETE') {
    const id = parsePathId(p.split('/').pop()); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    await db.deleteMeal(id);
    return json({ ok: true }, 200, cors(env, req));
  }

  // --- Workouts ---
  if (p === '/api/workouts' && method === 'GET') {
    const since = url.searchParams.get('since') || startOfDay();
    return json(await db.workoutsSince(since), 200, cors(env, req));
  }
  if (p === '/api/workouts' && method === 'POST') {
    const w = await req.json();
    if (!w.started_at) w.started_at = new Date().toISOString();
    return json(await db.insertWorkout(w), 200, cors(env, req));
  }

  // --- Body ---
  if (p === '/api/body' && method === 'GET') {
    return json(await db.bodyHistory(60), 200, cors(env, req));
  }
  if (p === '/api/body' && method === 'POST') {
    const b = await req.json();
    const row = await db.insertBody(b);
    // si trae weight_kg / body_fat_pct, propagar al profile como "actual"
    const patch = {};
    if (b.weight_kg) patch.weight_kg = b.weight_kg;
    if (b.body_fat_pct) patch.body_fat_pct = b.body_fat_pct;
    if (Object.keys(patch).length) await db.updateProfile(patch);
    return json(row, 200, cors(env, req));
  }
  if (p.startsWith('/api/body/') && method === 'PATCH') {
    const id = parseInt(p.split('/').pop(), 10);
    if (!id) return json({ error: 'invalid id' }, 400, cors(env, req));
    const body = await req.json();
    const allowed = ['measured_at', 'weight_kg', 'body_fat_pct', 'muscle_mass_kg', 'waist_cm', 'notes'];
    const fields = [], vals = [];
    for (const k of allowed) {
      if (k in body) { fields.push(`${k} = ?`); vals.push(body[k]); }
    }
    if (!fields.length) return json({ error: 'no fields' }, 400, cors(env, req));
    vals.push(id); vals.push(db.userId);
    await db.d1.prepare(`UPDATE body_log SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`).bind(...vals).run();
    const row = await db.d1.prepare('SELECT * FROM body_log WHERE id = ? AND user_id = ?').bind(id, db.userId).first();
    // si editamos el último peso, refrescamos profile.weight_kg con el más reciente
    if ('weight_kg' in body) {
      const latest = await db.d1.prepare('SELECT weight_kg FROM body_log WHERE user_id = ? AND weight_kg IS NOT NULL ORDER BY measured_at DESC LIMIT 1').bind(db.userId).first();
      if (latest?.weight_kg) await db.updateProfile({ weight_kg: latest.weight_kg });
    }
    return json(row, 200, cors(env, req));
  }
  if (p.startsWith('/api/body/') && method === 'DELETE') {
    const id = parseInt(p.split('/').pop(), 10);
    if (!id) return json({ error: 'invalid id' }, 400, cors(env, req));
    await db.d1.prepare('DELETE FROM body_log WHERE id = ? AND user_id = ?').bind(id, db.userId).run();
    const latest = await db.d1.prepare('SELECT weight_kg FROM body_log WHERE user_id = ? AND weight_kg IS NOT NULL ORDER BY measured_at DESC LIMIT 1').bind(db.userId).first();
    if (latest?.weight_kg) await db.updateProfile({ weight_kg: latest.weight_kg });
    return json({ ok: true }, 200, cors(env, req));
  }

  // --- Stats: días con kcal, proteína, peso, semáforo ---
  if (p === '/api/stats/days' && method === 'GET') {
    const n = Math.min(parseInt(url.searchParams.get('n') || '30', 10), 90);
    const profile = await db.getProfile();
    const w = Number(profile.weight_kg) || 75;
    const h = Number(profile.height_cm) || 175;
    const age = Number(profile.age) || 30;
    const ppk = Number(profile.protein_per_kg) || 2.0;
    const pct = (Number(profile.surplus_pct) || 15) / 100;
    const goal = profile.goal || 'gain';
    const tdee = Math.round((10 * w + 6.25 * h - 5 * age + 5) * 1.55);
    const factor = goal === 'lose' ? (1 - pct) : goal === 'maintain' ? 1 : (1 + pct);
    const targetKcal = profile.target_calories || Math.round(tdee * factor);
    const targetProt = profile.target_protein_g || Math.round(w * ppk);

    // Trae meals + body_log + daily_summary últimos N días en una pasada
    const sinceSql = toSqliteDate(new Date(Date.now() - n * 86400000).toISOString());
    const [mealsRes, bodyRes, dailyRes] = await Promise.all([
      // Bucketing por día lógico (resta 3h antes de extraer la fecha).
      // lunch/dinner = comidas con kcal>0 en ventanas amplias por hora UTC (absorbe DST).
      // health_avg = media ponderada por calorías de health_score (1-5).
      db.d1.prepare(
        `SELECT date(datetime(eaten_at, '-3 hours')) AS d,
                SUM(calories) AS kcal,
                SUM(protein_g) AS prot,
                SUM(CASE WHEN COALESCE(calories,0) > 0
                          AND CAST(strftime('%H', eaten_at) AS INTEGER) BETWEEN 11 AND 15
                         THEN 1 ELSE 0 END) AS lunch_count,
                SUM(CASE WHEN COALESCE(calories,0) > 0
                          AND CAST(strftime('%H', eaten_at) AS INTEGER) BETWEEN 18 AND 22
                         THEN 1 ELSE 0 END) AS dinner_count,
                SUM(CASE WHEN health_score IS NOT NULL THEN health_score * COALESCE(calories,1) ELSE 0 END) AS hs_w,
                SUM(CASE WHEN health_score IS NOT NULL THEN COALESCE(calories,1) ELSE 0 END) AS hs_d,
                COUNT(CASE WHEN health_score IS NOT NULL THEN 1 END) AS hs_n
           FROM meals WHERE user_id = ? AND eaten_at >= ? GROUP BY d`,
      ).bind(db.userId, sinceSql).all(),
      db.d1.prepare("SELECT date(datetime(measured_at, '-3 hours')) AS d, weight_kg, body_fat_pct FROM body_log WHERE user_id = ? AND measured_at >= ? ORDER BY measured_at ASC").bind(db.userId, sinceSql).all(),
      db.d1.prepare("SELECT date AS d, calories_burned, steps FROM daily_summary WHERE user_id = ? AND date >= date('now', ?)").bind(db.userId, `-${n} days`).all(),
    ]);
    const byDateMeal = Object.fromEntries((mealsRes.results || []).map((r) => [r.d, r]));
    const byDateBody = {};
    for (const r of (bodyRes.results || [])) byDateBody[r.d] = r;
    const byDateDaily = Object.fromEntries((dailyRes.results || []).map((r) => [r.d, r]));

    // Construye array de fechas
    const days = [];
    for (let i = n - 1; i >= 0; i--) {
      const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
      const dStr = d.toISOString().slice(0, 10);
      const m = byDateMeal[dStr];
      const b = byDateBody[dStr];
      const ds = byDateDaily[dStr];
      const kcal = Math.round(m?.kcal || 0);
      const prot = Math.round(m?.prot || 0);
      const burned = Math.round(ds?.calories_burned || 0);
      // Semáforo: solo si tenemos comida + cena registradas; si no, gris (incompleto).
      // Criterio: media ponderada de health_score (1-5) de las comidas con score.
      // ≥4.0 verde · ≥3.0 amarillo · <3.0 rojo. Si ninguna comida tiene score → gris.
      const lunchN = Number(m?.lunch_count || 0);
      const dinnerN = Number(m?.dinner_count || 0);
      const hasMain = lunchN > 0 && dinnerN > 0;
      const hsW = Number(m?.hs_w || 0);
      const hsD = Number(m?.hs_d || 0);
      const hsN = Number(m?.hs_n || 0);
      const healthAvg = hsD > 0 ? hsW / hsD : null;
      let rating = 'gray';
      if (hasMain && hsN > 0 && healthAvg != null) {
        if (healthAvg >= 4.0) rating = 'green';
        else if (healthAvg >= 3.0) rating = 'yellow';
        else rating = 'red';
      }
      days.push({
        date: dStr,
        kcal_in: kcal,
        protein_g: prot,
        kcal_burned: burned,
        kcal_target: targetKcal,
        protein_target: targetProt,
        weight_kg: b?.weight_kg ?? null,
        body_fat_pct: b?.body_fat_pct ?? null,
        rating,
        has_main_meals: hasMain,
        lunch_count: lunchN,
        dinner_count: dinnerN,
        health_avg: healthAvg != null ? Math.round(healthAvg * 10) / 10 : null,
      });
    }
    return json({ days, target_kcal: targetKcal, target_protein_g: targetProt }, 200, cors(env, req));
  }

  // --- Daily summary upsert manual (kcal quemadas mientras Garmin no funciona) ---
  if (p === '/api/daily' && method === 'POST') {
    const body = await req.json();
    const date = body.date || new Date().toISOString().slice(0, 10);
    const patch = {};
    for (const k of ['steps','calories_burned','resting_hr','avg_hr','sleep_minutes','sleep_quality']) {
      if (body[k] != null) patch[k] = body[k];
    }
    await db.upsertDaily(date, patch);
    return json({ ok: true }, 200, cors(env, req));
  }

  // --- Today summary ---
  if (p === '/api/today' && method === 'GET') {
    const ctx = await todayContext(db);
    return json(ctx, 200, cors(env, req));
  }

  // --- Coach ---
  if (p === '/api/coach/chat' && method === 'POST') {
    const profile = await db.getProfile();
    const { message } = await req.json();
    const { meals, workouts, daily, body } = await todayContext(db);
    const ctx = buildContext(profile, daily, meals, workouts, body);
    const history = await db.lastCoachMessages(10);
    const messages = [
      { role: 'user', content: 'Contexto actual:\n' + JSON.stringify(ctx) },
      ...history,
      { role: 'user', content: message },
    ];
    const reply = await callCoach(profile, messages, { env });
    await db.addCoachMessage('user', message, 'user_chat');
    await db.addCoachMessage('coach', reply, 'user_chat');
    return json({ reply }, 200, cors(env, req));
  }
  if (p === '/api/coach/check' && method === 'POST') {
    const r = await runCoachCheck(env, db).catch((e) => ({ error: e.message }));
    return json(r || { ok: true, notify: false }, 200, cors(env, req));
  }

  // --- Push ---
  if (p === '/api/push/subscribe' && method === 'POST') {
    const sub = await req.json();
    await db.updateProfile({ push_subscription: JSON.stringify(sub) });
    return json({ ok: true }, 200, cors(env, req));
  }
  if (p === '/api/push/test' && method === 'POST') {
    const profile = await db.getProfile();
    if (!profile.push_subscription) return json({ error: 'sin subscription' }, 400, cors(env, req));
    const sub = JSON.parse(profile.push_subscription);
    await sendWebPush(env, sub, { title: 'Coach', body: 'Test funcionando ✔', url: '/' });
    return json({ ok: true }, 200, cors(env, req));
  }

  // ============= GYM COACH =============

  // Catálogo de programas (de momento devolvemos el manifest hardcodeado;
  // los JSONs viven en /data/programs/ del frontend)
  if (p === '/api/gym/programs' && method === 'GET') {
    return json({
      programs: [
        {
          key: 'mass-functional',
          name: 'Mass Functional · Atlético',
          summary: 'Hipertrofia funcional. 5 días/semana, 1h máx. Pesos arrancan con base sugerida y progresan según tu rendimiento real.',
          image: '🏋️',
          level: 'intermedio',
          schedule: ['push','legs','back','fullbody','upper-heavy'],
          phases_count: 2,
        },
      ],
    }, 200, cors(env, req));
  }

  if (p === '/api/gym/active' && method === 'GET') {
    const r = await db.d1.prepare('SELECT * FROM gym_user_program WHERE user_id = ?').bind(db.userId).first();
    if (!r) return json({ active: null }, 200, cors(env, req));
    // Adjunta resumen de sesiones realizadas
    const { results: sessions } = await db.d1.prepare(
      'SELECT id, day_key, day_index, started_at, ended_at, status FROM gym_session WHERE user_id = ? ORDER BY id DESC LIMIT 30'
    ).bind(db.userId).all();
    return json({ active: r, sessions }, 200, cors(env, req));
  }

  if (p === '/api/gym/select' && method === 'POST') {
    const body = await req.json();
    if (!body.program_key) return json({ error: 'falta program_key' }, 400, cors(env, req));
    // ¿Programa actual ya es el mismo? → preservar progreso
    const current = await db.d1.prepare('SELECT program_key, current_day_index FROM gym_user_program WHERE user_id = ?').bind(db.userId).first();
    const sameProgram = current && current.program_key === body.program_key;

    // Snapshot solo si cambia o aún no hay versión
    let versionId = null;
    if (body.program_json && !sameProgram) {
      const last = await db.d1.prepare(
        'SELECT MAX(version) AS v FROM gym_program_version WHERE user_id = ? AND program_key = ?'
      ).bind(db.userId, body.program_key).first();
      const nextVersion = (last?.v || 0) + 1;
      const row = await db.d1.prepare(
        `INSERT INTO gym_program_version (user_id, program_key, version, json_snapshot, reason)
         VALUES (?, ?, ?, ?, ?) RETURNING id`,
      ).bind(db.userId, body.program_key, nextVersion, JSON.stringify(body.program_json), 'select').first();
      versionId = row?.id;
    }
    if (sameProgram) {
      // Solo refrescar metadata, NO tocar day_index ni started_at
      await db.d1.prepare(
        `UPDATE gym_user_program SET equipment_text = COALESCE(?, equipment_text),
         profile_snapshot = COALESCE(?, profile_snapshot) WHERE user_id = ?`,
      ).bind(
        body.equipment_text || null,
        body.profile_snapshot ? JSON.stringify(body.profile_snapshot) : null,
        db.userId,
      ).run();
    } else {
      await db.d1.prepare(
        `INSERT INTO gym_user_program (user_id, program_key, equipment_text, profile_snapshot, started_at, current_day_index, current_version_id)
         VALUES (?, ?, ?, ?, datetime('now'), 0, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           program_key = excluded.program_key,
           equipment_text = excluded.equipment_text,
           profile_snapshot = excluded.profile_snapshot,
           current_day_index = 0,
           current_version_id = excluded.current_version_id,
           started_at = datetime('now')`,
      ).bind(
        db.userId,
        body.program_key,
        body.equipment_text || null,
        body.profile_snapshot ? JSON.stringify(body.profile_snapshot) : null,
        versionId,
      ).run();
    }
    return json({ ok: true, version_id: versionId, preserved: sameProgram }, 200, cors(env, req));
  }

  // Últimos pesos por exercise_key — para precargar el peso real anterior en cada serie
  // Estado muscular: -5 (perdiendo) a +5 (construyendo) por grupo, basado en
  // series ponderadas de los últimos 21 días. Se recalcula on-demand (cheap).
  if (p === '/api/gym/muscle-state' && method === 'GET') {
    const { computeMuscleState } = await import('./muscle-state.js');
    const { results } = await db.d1.prepare(
      `SELECT exercise_key, exercise_name, completed_at, reps_done, weight_kg
         FROM gym_set
        WHERE user_id = ? AND completed_at >= datetime('now', '-21 days')
        ORDER BY completed_at DESC`,
    ).bind(db.userId).all();
    const muscles = computeMuscleState(results || []);
    return json({ muscles, computed_at: new Date().toISOString() }, 200, cors(env, req));
  }

  if (p === '/api/gym/last-weights' && method === 'GET') {
    const { results } = await db.d1.prepare(
      `SELECT exercise_key, weight_kg, completed_at FROM gym_set
       WHERE id IN (
         SELECT MAX(id) FROM gym_set
         WHERE user_id = ? AND exercise_key IS NOT NULL AND weight_kg IS NOT NULL
         GROUP BY exercise_key
       )`
    ).bind(db.userId).all();
    const map = {};
    for (const r of (results || [])) map[r.exercise_key] = { weight_kg: r.weight_kg, at: r.completed_at };
    return json(map, 200, cors(env, req));
  }

  // Histórico de un ejercicio (para comparar entre versiones)
  if (p === '/api/gym/exercise-history' && method === 'GET') {
    const key = url.searchParams.get('key');
    if (!key) return json({ error: 'falta key' }, 400, cors(env, req));
    const { results } = await db.d1.prepare(
      `SELECT s.id AS set_id, s.session_id, s.set_index, s.reps_target, s.reps_done,
              s.weight_kg, s.completed_at, ses.day_key
         FROM gym_set s
         JOIN gym_session ses ON ses.id = s.session_id
         WHERE s.user_id = ? AND s.exercise_key = ? ORDER BY s.completed_at DESC LIMIT 60`
    ).bind(db.userId, key).all();
    return json({ results }, 200, cors(env, req));
  }

  // Calendario: array de {date, status} para el mes pedido
  if (p === '/api/gym/calendar' && method === 'GET') {
    const month = url.searchParams.get('month') || new Date().toISOString().slice(0, 7);
    const start = `${month}-01`;
    const next = new Date(start); next.setMonth(next.getMonth() + 1);
    const end = next.toISOString().slice(0, 10);
    const { results } = await db.d1.prepare(
      `SELECT
         date(s.started_at) AS d,
         s.status, s.day_key, s.day_index, s.id, s.started_at, s.ended_at,
         (SELECT COUNT(*) FROM gym_set g WHERE g.session_id = s.id) AS sets_count,
         (SELECT COUNT(DISTINCT COALESCE(g.exercise_key, g.exercise_name)) FROM gym_set g WHERE g.session_id = s.id) AS exercises_count
       FROM gym_session s
       WHERE s.user_id = ? AND date(s.started_at) >= ? AND date(s.started_at) < ?
       ORDER BY s.started_at`
    ).bind(db.userId, start, end).all();
    return json({ month, sessions: results || [] }, 200, cors(env, req));
  }

  if (p === '/api/gym/session/start' && method === 'POST') {
    const { program_key, day_key, day_index } = await req.json();
    if (!program_key || !day_key) return json({ error: 'faltan program_key/day_key' }, 400, cors(env, req));
    // Reusa cualquier sesión activa de HOY para no duplicar (resume idempotente)
    const existing = await db.d1.prepare(
      "SELECT * FROM gym_session WHERE user_id = ? AND status = 'active' AND date(started_at) = date('now') ORDER BY id DESC LIMIT 1",
    ).bind(db.userId).first();
    if (existing) return json({ ...existing, resumed: true }, 200, cors(env, req));
    const profile = await db.getProfile();
    const versionId = profile.current_version_id || null;
    const row = await db.d1.prepare(
      `INSERT INTO gym_session (user_id, program_key, day_key, day_index, program_version_id, started_at, status)
       VALUES (?, ?, ?, ?, ?, datetime('now'), 'active') RETURNING *`,
    ).bind(db.userId, program_key, day_key, day_index ?? null, versionId).first();

    // Best-effort: registrar inicio en Garmin (no bloquea si falla)
    let garminActivityId = null;
    if (profile.garmin_email_enc) {
      try {
        garminActivityId = await garminCreateStrengthActivity(env, db, {
          startISO: row.started_at + 'Z',
          durationSec: 60, // placeholder; se actualiza al finalizar
          name: `Gym · ${day_key}`,
        });
        if (garminActivityId) {
          await db.d1.prepare(
            'UPDATE gym_session SET garmin_activity_id = ? WHERE id = ? AND user_id = ?'
          ).bind(String(garminActivityId), row.id, db.userId).run();
        }
      } catch (e) {
        console.warn('garmin activity create skipped:', e.message);
      }
    }
    return json({ ...row, garmin_activity_id: garminActivityId }, 200, cors(env, req));
  }

  if (p === '/api/gym/session/end' && method === 'POST') {
    const { id, notes, partial } = await req.json();
    if (!id) return json({ error: 'falta id' }, 400, cors(env, req));
    const sess = await db.d1.prepare('SELECT * FROM gym_session WHERE id = ? AND user_id = ?').bind(id, db.userId).first();
    if (!sess) return json({ error: 'no encontrada' }, 404, cors(env, req));
    const status = partial ? 'partial' : 'done';
    await db.d1.prepare(
      `UPDATE gym_session SET ended_at = datetime('now'), status = ?, notes = ? WHERE id = ? AND user_id = ?`,
    ).bind(status, notes || null, id, db.userId).run();
    // Avanzar siempre el day_index (la próxima sesión es el siguiente día programado)
    await db.d1.prepare(
      `UPDATE gym_user_program SET current_day_index = (current_day_index + 1) WHERE user_id = ?`,
    ).bind(db.userId).run();

    // Actualizar duración + kcal estimadas en Garmin si la creamos
    if (sess?.garmin_activity_id) {
      try {
        const startMs = new Date(sess.started_at + 'Z').getTime();
        const durationSec = Math.round((Date.now() - startMs) / 1000);
        // Estimación: ~6 kcal/min para fuerza moderada en hombre 70kg
        const calories = Math.round((durationSec / 60) * 6);
        await garminUpdateActivity(env, db, {
          activityId: sess.garmin_activity_id,
          durationSec,
          calories,
        });
      } catch (e) {
        console.warn('garmin activity update skipped:', e.message);
      }
    }
    return json({ ok: true }, 200, cors(env, req));
  }

  if (p === '/api/gym/set' && method === 'POST') {
    const s = await req.json();
    if (!s.session_id) return json({ error: 'falta session_id' }, 400, cors(env, req));
    // Verifica que la sesión es del usuario antes de insertar el set
    const owns = await db.d1.prepare('SELECT 1 FROM gym_session WHERE id = ? AND user_id = ?').bind(s.session_id, db.userId).first();
    if (!owns) return json({ error: 'sesión no encontrada' }, 404, cors(env, req));
    const row = await db.d1.prepare(
      `INSERT INTO gym_set (user_id, session_id, exercise_key, exercise_name, set_index, reps_target, reps_done, weight_kg, rir, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now')) RETURNING *`,
    ).bind(
      db.userId, s.session_id, s.exercise_key || null, s.exercise_name || null,
      s.set_index || 0, s.reps_target || null, s.reps_done || null,
      s.weight_kg || null, s.rir || null,
    ).first();
    return json(row, 200, cors(env, req));
  }

  if (p.startsWith('/api/gym/set/') && method === 'DELETE') {
    const id = parsePathId(p.split('/').pop()); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    if (!Number.isFinite(id)) return json({ error: 'id inválido' }, 400, cors(env, req));
    await db.d1.prepare('DELETE FROM gym_set WHERE id = ? AND user_id = ?').bind(id, db.userId).run();
    return json({ ok: true }, 200, cors(env, req));
  }

  if (p.startsWith('/api/gym/session/') && method === 'DELETE') {
    const id = parsePathId(p.split('/').pop()); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    if (!Number.isFinite(id)) return json({ error: 'id inválido' }, 400, cors(env, req));
    await db.d1.prepare('DELETE FROM gym_set WHERE session_id = ? AND user_id = ?').bind(id, db.userId).run();
    await db.d1.prepare('DELETE FROM gym_event WHERE session_id = ? AND user_id = ?').bind(id, db.userId).run();
    await db.d1.prepare('DELETE FROM gym_session WHERE id = ? AND user_id = ?').bind(id, db.userId).run();
    return json({ ok: true }, 200, cors(env, req));
  }

  if (p.startsWith('/api/gym/session/') && method === 'GET') {
    const id = parsePathId(p.split('/').pop()); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    if (!Number.isFinite(id)) return json({ error: 'id inválido' }, 400, cors(env, req));
    const session = await db.d1.prepare('SELECT * FROM gym_session WHERE id = ? AND user_id = ?').bind(id, db.userId).first();
    if (!session) return json({ error: 'no encontrada' }, 404, cors(env, req));
    const { results: sets } = await db.d1.prepare(
      'SELECT * FROM gym_set WHERE session_id = ? AND user_id = ? ORDER BY completed_at, set_index',
    ).bind(id, db.userId).all();
    const { results: events } = await db.d1.prepare(
      'SELECT id, block_index, block_type, planned_sec, actual_sec, started_at, ended_at FROM gym_event WHERE session_id = ? AND user_id = ? ORDER BY started_at',
    ).bind(id, db.userId).all();
    const startMs = session.started_at ? new Date(session.started_at + 'Z').getTime() : null;
    const endMs = session.ended_at ? new Date(session.ended_at + 'Z').getTime() : Date.now();
    const durationSec = startMs ? Math.max(0, Math.round((endMs - startMs) / 1000)) : null;
    const calories = durationSec ? Math.round((durationSec / 60) * 6) : null;
    const totalVolume = (sets || []).reduce((sum, s) => sum + ((s.reps_done || 0) * (s.weight_kg || 0)), 0);
    return json({
      session: { ...session, duration_sec: durationSec, calories, total_volume_kg: Math.round(totalVolume) },
      sets: sets || [],
      events: events || [],
    }, 200, cors(env, req));
  }

  // Editor de sesión vía LLM: recibe instrucción en lenguaje natural y aplica operaciones.
  if (/^\/api\/gym\/session\/\d+\/edit$/.test(p) && method === 'POST') {
    const id = parsePathId(p.split('/')[4]);
    if (!Number.isFinite(id)) return json({ error: 'id inválido' }, 400, cors(env, req));
    const body = await safeBody(req);
    const instruction = (body?.instruction || '').trim();
    if (!instruction) return json({ error: 'falta instrucción' }, 400, cors(env, req));

    const session = await db.d1.prepare('SELECT * FROM gym_session WHERE id = ? AND user_id = ?').bind(id, db.userId).first();
    if (!session) return json({ error: 'no encontrada' }, 404, cors(env, req));
    const { results: sets } = await db.d1.prepare(
      'SELECT * FROM gym_set WHERE session_id = ? AND user_id = ? ORDER BY completed_at, set_index, id',
    ).bind(id, db.userId).all();

    // Numerar ejercicios E1, E2… agrupando por exercise_key (fallback a name) en orden de aparición.
    const groups = [];
    const seen = new Map();
    for (const s of (sets || [])) {
      const key = (s.exercise_key || s.exercise_name || 'unknown').toString();
      if (!seen.has(key)) {
        seen.set(key, groups.length);
        groups.push({
          exercise_index: groups.length + 1,
          exercise_key: s.exercise_key || null,
          exercise_name: s.exercise_name || key,
          sets: [],
        });
      }
      const g = groups[seen.get(key)];
      g.sets.push({
        set_label: `E${g.exercise_index}.${g.sets.length + 1}`,
        set_index_in_exercise: g.sets.length,
        reps_done: s.reps_done,
        weight_kg: s.weight_kg,
        _row_id: s.id,
      });
    }
    const snapshot = {
      session: {
        id: session.id,
        day_key: session.day_key,
        started_at: session.started_at,
        status: session.status,
      },
      exercises: groups.map((g) => ({
        exercise_index: g.exercise_index,
        name: g.exercise_name,
        sets: g.sets.map((s) => ({
          label: s.set_label,
          set_index: s.set_index_in_exercise,
          reps: s.reps_done,
          weight_kg: s.weight_kg,
        })),
      })),
    };

    const profile = await db.getProfile();
    let result;
    try {
      result = await editGymSessionWithLLM(profile, snapshot, instruction, env);
    } catch (e) {
      return json({ error: e.message }, 502, cors(env, req));
    }
    if (result.error) return json({ error: result.error }, 200, cors(env, req));

    // Aplicar operaciones de forma defensiva. Si una operación falla validación, abortamos sin tocar nada.
    const ops = result.operations || [];
    const validOps = [];
    for (const op of ops) {
      if (!op || typeof op !== 'object' || !op.op) continue;
      const idx = Number(op.exercise_index);
      const group = Number.isFinite(idx) ? groups[idx - 1] : null;
      switch (op.op) {
        case 'replace_exercise':
          if (!group || !Array.isArray(op.sets) || op.sets.length === 0) continue;
          validOps.push({ kind: 'replace_exercise', group, name: String(op.name || group.exercise_name), sets: normalizeSets(op.sets) });
          break;
        case 'delete_exercise':
          if (!group) continue;
          validOps.push({ kind: 'delete_exercise', group });
          break;
        case 'edit_set': {
          if (!group) continue;
          const si = Number(op.set_index);
          const target = group.sets[si];
          if (!target) continue;
          const reps = op.reps != null ? Number(op.reps) : target.reps_done;
          const weight = op.weight_kg != null ? Number(op.weight_kg) : target.weight_kg;
          validOps.push({ kind: 'edit_set', row_id: target._row_id, reps, weight });
          break;
        }
        case 'delete_set': {
          if (!group) continue;
          const si = Number(op.set_index);
          const target = group.sets[si];
          if (!target) continue;
          validOps.push({ kind: 'delete_set', row_id: target._row_id });
          break;
        }
        case 'add_set': {
          if (!group) continue;
          const reps = op.reps != null ? Number(op.reps) : (group.sets[group.sets.length - 1]?.reps_done ?? null);
          const weight = op.weight_kg != null ? Number(op.weight_kg) : (group.sets[group.sets.length - 1]?.weight_kg ?? null);
          validOps.push({ kind: 'add_set', group, reps, weight });
          break;
        }
        case 'add_exercise':
          if (!Array.isArray(op.sets) || op.sets.length === 0 || !op.name) continue;
          validOps.push({ kind: 'add_exercise', name: String(op.name), sets: normalizeSets(op.sets) });
          break;
        default:
          continue;
      }
    }

    if (validOps.length === 0) {
      return json({ error: 'No he podido convertir tu instrucción en cambios aplicables. Sé más concreto (ej: "sustituye E1 por press banca 3x10 a 50kg").' }, 200, cors(env, req));
    }

    // Aplicar
    let applied = 0;
    for (const op of validOps) {
      try {
        if (op.kind === 'replace_exercise') {
          await db.d1.prepare('DELETE FROM gym_set WHERE session_id = ? AND user_id = ? AND COALESCE(exercise_key, exercise_name) = COALESCE(?, ?)')
            .bind(id, db.userId, op.group.exercise_key, op.group.exercise_name).run();
          const newKey = slugifyExercise(op.name);
          for (let i = 0; i < op.sets.length; i++) {
            await db.d1.prepare(
              'INSERT INTO gym_set (user_id, session_id, exercise_key, exercise_name, set_index, reps_done, weight_kg) VALUES (?, ?, ?, ?, ?, ?, ?)',
            ).bind(db.userId, id, newKey, op.name, i, op.sets[i].reps, op.sets[i].weight_kg).run();
          }
        } else if (op.kind === 'delete_exercise') {
          await db.d1.prepare('DELETE FROM gym_set WHERE session_id = ? AND user_id = ? AND COALESCE(exercise_key, exercise_name) = COALESCE(?, ?)')
            .bind(id, db.userId, op.group.exercise_key, op.group.exercise_name).run();
        } else if (op.kind === 'edit_set') {
          await db.d1.prepare('UPDATE gym_set SET reps_done = ?, weight_kg = ? WHERE id = ? AND session_id = ? AND user_id = ?')
            .bind(op.reps, op.weight, op.row_id, id, db.userId).run();
        } else if (op.kind === 'delete_set') {
          await db.d1.prepare('DELETE FROM gym_set WHERE id = ? AND session_id = ? AND user_id = ?').bind(op.row_id, id, db.userId).run();
        } else if (op.kind === 'add_set') {
          const nextIdx = op.group.sets.length;
          await db.d1.prepare(
            'INSERT INTO gym_set (user_id, session_id, exercise_key, exercise_name, set_index, reps_done, weight_kg) VALUES (?, ?, ?, ?, ?, ?, ?)',
          ).bind(db.userId, id, op.group.exercise_key, op.group.exercise_name, nextIdx, op.reps, op.weight).run();
        } else if (op.kind === 'add_exercise') {
          const newKey = slugifyExercise(op.name);
          for (let i = 0; i < op.sets.length; i++) {
            await db.d1.prepare(
              'INSERT INTO gym_set (user_id, session_id, exercise_key, exercise_name, set_index, reps_done, weight_kg) VALUES (?, ?, ?, ?, ?, ?, ?)',
            ).bind(db.userId, id, newKey, op.name, i, op.sets[i].reps, op.sets[i].weight_kg).run();
          }
        }
        applied++;
      } catch (e) {
        console.warn('apply op failed', op.kind, e?.message);
      }
    }

    return json({ ok: true, applied, total: validOps.length, summary: result.summary }, 200, cors(env, req));
  }

  if (p === '/api/gym/sessions' && method === 'DELETE') {
    const date = url.searchParams.get('date');
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: 'date YYYY-MM-DD requerido' }, 400, cors(env, req));
    const { results: ids } = await db.d1.prepare(
      "SELECT id FROM gym_session WHERE user_id = ? AND date(started_at) = ?",
    ).bind(db.userId, date).all();
    const idList = (ids || []).map((r) => r.id);
    if (idList.length === 0) return json({ ok: true, deleted: 0 }, 200, cors(env, req));
    const placeholders = idList.map(() => '?').join(',');
    await db.d1.prepare(`DELETE FROM gym_set WHERE user_id = ? AND session_id IN (${placeholders})`).bind(db.userId, ...idList).run();
    await db.d1.prepare(`DELETE FROM gym_event WHERE user_id = ? AND session_id IN (${placeholders})`).bind(db.userId, ...idList).run();
    await db.d1.prepare(`DELETE FROM gym_session WHERE user_id = ? AND id IN (${placeholders})`).bind(db.userId, ...idList).run();
    return json({ ok: true, deleted: idList.length }, 200, cors(env, req));
  }

  if (p === '/api/gym/event' && method === 'POST') {
    const e = await req.json();
    if (!e.session_id) return json({ error: 'falta session_id' }, 400, cors(env, req));
    const ownsEv = await db.d1.prepare('SELECT 1 FROM gym_session WHERE id = ? AND user_id = ?').bind(e.session_id, db.userId).first();
    if (!ownsEv) return json({ error: 'sesión no encontrada' }, 404, cors(env, req));
    await db.d1.prepare(
      `INSERT INTO gym_event (user_id, session_id, block_index, block_type, planned_sec, actual_sec, started_at, ended_at, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      db.userId, e.session_id, e.block_index ?? null, e.block_type || null,
      e.planned_sec ?? null, e.actual_sec ?? null,
      e.started_at || null, e.ended_at || null,
      e.payload ? JSON.stringify(e.payload) : null,
    ).run();
    return json({ ok: true }, 200, cors(env, req));
  }

  // ============= EVALUACIÓN NUTRICIONAL (LLM, bajo demanda) =============
  if (p === '/api/nutrition/evaluations' && method === 'GET') {
    const n = Math.min(parseInt(url.searchParams.get('n') || '6', 10), 20);
    const { results } = await db.d1.prepare(
      `SELECT id, evaluated_at, period_start, period_end, score, summary, strengths, issues, recommendations
       FROM nutrition_evaluation WHERE user_id = ? ORDER BY evaluated_at DESC LIMIT ?`,
    ).bind(db.userId, n).all();
    const list = (results || []).map((r) => ({
      ...r,
      strengths: tryJson(r.strengths) || [],
      issues: tryJson(r.issues) || [],
      recommendations: tryJson(r.recommendations) || [],
    }));
    return json({ evaluations: list }, 200, cors(env, req));
  }

  if (p === '/api/nutrition/evaluate' && method === 'POST') {
    const body = await req.json().catch(() => ({}));
    const days = Math.min(parseInt(body.days || 7, 10), 14);
    const profile = await db.getProfile();
    const w = Number(profile.weight_kg) || 75;
    const ppk = Number(profile.protein_per_kg) || 2.0;
    const targetProt = profile.target_protein_g || Math.round(w * ppk);
    const targetKcal = profile.target_calories || 3200;

    const periodEnd = new Date().toISOString().slice(0, 10);
    const periodStart = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

    // Agrega meals del periodo
    const { results: meals } = await db.d1.prepare(
      "SELECT date(datetime(eaten_at, '-3 hours')) AS d, description, calories, protein_g, carbs_g, fat_g, fiber_g FROM meals WHERE user_id = ? AND eaten_at >= ? ORDER BY eaten_at",
    ).bind(db.userId, periodStart + ' 00:00:00').all();

    // Agrupa por día
    const byDay = {};
    for (const m of meals || []) {
      if (!byDay[m.d]) byDay[m.d] = { kcal: 0, prot: 0, carbs: 0, fat: 0, fiber: 0, items: [] };
      byDay[m.d].kcal += m.calories || 0;
      byDay[m.d].prot += m.protein_g || 0;
      byDay[m.d].carbs += m.carbs_g || 0;
      byDay[m.d].fat += m.fat_g || 0;
      byDay[m.d].fiber += m.fiber_g || 0;
      byDay[m.d].items.push(m.description || '');
    }
    const dayRows = Object.entries(byDay).map(([d, v]) => ({
      d,
      kcal: Math.round(v.kcal),
      prot: Math.round(v.prot),
      carbs: Math.round(v.carbs),
      fat: Math.round(v.fat),
      fiber: Math.round(v.fiber),
      items_summary: v.items.slice(0, 12).join(' · '),
    }));

    // Contexto: últimas 3 evaluaciones para evolución y no repetir consejos
    const { results: prevEvals } = await db.d1.prepare(
      `SELECT period_start, period_end, score, summary, recommendations
       FROM nutrition_evaluation WHERE user_id = ? ORDER BY evaluated_at DESC LIMIT 3`,
    ).bind(db.userId).all();
    const previous = (prevEvals || []).map((e) => ({
      period: `${e.period_start}..${e.period_end}`,
      score: e.score,
      summary: e.summary,
      recommendations: tryJson(e.recommendations) || [],
    }));

    const ctx = {
      goal: 'ganar masa muscular sostenible · perfil atlético',
      target_kcal: targetKcal,
      target_protein_g: targetProt,
      period: { start: periodStart, end: periodEnd, days },
      days: dayRows,
      previous_evaluations: previous,
    };

    const sys = `Eres el nutricionista personal de RJJ. Evalúas su patrón de alimentación reciente.

REGLAS:
- Razonable y progresivo. Si hay 2 cervezas hoy, sugiere reducir a 1, no abstinencia.
- Si en evaluaciones pasadas ya recomendaste algo similar, comprueba progreso y reconócelo.
- Habla en español, directo, sin moralizar.
- Considera el objetivo (ganar masa, kcal y proteína target).
- Detecta patrones: déficit proteína, exceso azúcar/alcohol, falta fibra, comidas saltadas, días con muy pocas kcal.

Devuelve EXACTAMENTE este JSON (sin markdown):
{
  "score": 0..100,
  "summary": "frase 15-25 palabras del estado general",
  "strengths": ["string corta", ...],
  "issues": ["string corta", ...],
  "recommendations": [{"action":"qué hacer concreto y pequeño","why":"por qué importa","priority":1|2|3}]
}

priority: 1=clave (la primera que harías), 2=importante, 3=nice-to-have. Máximo 4 recomendaciones.`;
    const usr = `Mi semana:\n\n${JSON.stringify(ctx, null, 2)}\n\nEvalúa y devuelve SOLO el JSON.`;

    let parsed;
    try {
      const reply = await callCoach(profile, [
        { role: 'system', content: sys },
        { role: 'user', content: usr },
      ], { jsonOnly: true, env });
      const m = reply.match(/\{[\s\S]*\}/);
      parsed = JSON.parse(m ? m[0] : reply);
      parsed._raw = reply;
    } catch (e) {
      return json({ error: 'LLM falló: ' + e.message }, 502, cors(env, req));
    }

    const row = await db.d1.prepare(
      `INSERT INTO nutrition_evaluation (user_id, period_start, period_end, score, summary, strengths, issues, recommendations, raw)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    ).bind(
      db.userId, periodStart, periodEnd,
      Number(parsed.score) || 0,
      String(parsed.summary || ''),
      JSON.stringify(parsed.strengths || []),
      JSON.stringify(parsed.issues || []),
      JSON.stringify(parsed.recommendations || []),
      String(parsed._raw || ''),
    ).first();
    return json({
      ...row,
      strengths: parsed.strengths || [],
      issues: parsed.issues || [],
      recommendations: parsed.recommendations || [],
    }, 200, cors(env, req));
  }

  // ============= REGISTRAR ENTRENO MANUAL (LLM parse) =============
  if (p === '/api/gym/manual-log' && method === 'POST') {
    const { text } = await req.json();
    if (!text || !text.trim()) return json({ error: 'falta text' }, 400, cors(env, req));
    const profile = await db.getProfile();
    const today = new Date().toISOString().slice(0, 10);
    const sys = `Parseas un entreno descrito por el usuario en lenguaje natural (puede venir de dictado por voz, así que sé tolerante con errores).

Devuelve EXACTAMENTE este JSON (sin markdown):
{
  "date": "YYYY-MM-DD",
  "day_key": "push|pull|back|legs|fullbody|upper-heavy",
  "sets": [
    {"exercise_key": "string-kebab", "exercise_name": "Texto humano", "set_index": 0, "reps_target": "10", "reps_done": 10, "weight_kg": 20, "rir": null}
  ],
  "notes": "frase opcional con detalles que no encajan en sets"
}

REGLAS:
- Si el usuario dice "ayer" toma fecha = ${today} - 1 día. "Hoy" = ${today}. Si dice una fecha explícita, úsala.
- day_key: deduce el grupo principal del entreno (push, pull, back, legs, fullbody, upper-heavy).
- Genera un set por cada serie ejecutada. set_index empieza en 0 por cada exercise.
- exercise_key: kebab-case corto (ej: "db-bench", "goblet-squat", "db-row"). Si no estás seguro, inventa uno consistente.
- weight_kg: número en kg. Si dice "20 kilos", weight_kg=20. Si no menciona peso, déjalo null.
- reps_done: número entero ejecutado. Si no se sabe, igual a reps_target parseado.
- Tolera dictado: "veinte kilos" = 20, "cuatro por diez" = 4 series de 10 reps.`;
    const usr = `Texto del usuario:\n"""${text}"""\n\nDevuelve SOLO el JSON.`;
    let parsed;
    try {
      const reply = await callCoach(profile, [
        { role: 'system', content: sys },
        { role: 'user', content: usr },
      ], { jsonOnly: true, env });
      const m = reply.match(/\{[\s\S]*\}/);
      parsed = JSON.parse(m ? m[0] : reply);
    } catch (e) {
      return json({ error: 'LLM no pudo parsear: ' + e.message }, 502, cors(env, req));
    }
    const date = parsed.date && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date) ? parsed.date : today;
    const dayKey = parsed.day_key || 'fullbody';
    const programKey = (await db.d1.prepare('SELECT program_key FROM gym_user_program WHERE user_id = ?').bind(db.userId).first())?.program_key || 'manual';
    // Crea sesión y sets
    const sess = await db.d1.prepare(
      `INSERT INTO gym_session (user_id, program_key, day_key, started_at, ended_at, status, notes)
       VALUES (?, ?, ?, datetime(? || ' 18:00:00'), datetime(? || ' 18:45:00'), 'done', ?) RETURNING *`,
    ).bind(db.userId, programKey, dayKey, date, date, parsed.notes || 'manual log').first();
    const sets = Array.isArray(parsed.sets) ? parsed.sets : [];
    for (const s of sets) {
      await db.d1.prepare(
        `INSERT INTO gym_set (user_id, session_id, exercise_key, exercise_name, set_index, reps_target, reps_done, weight_kg, rir, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime(? || ' 18:00:00'))`,
      ).bind(
        db.userId, sess.id, s.exercise_key || null, s.exercise_name || null,
        s.set_index ?? 0, s.reps_target ?? null, s.reps_done ?? null,
        s.weight_kg ?? null, s.rir ?? null, date,
      ).run();
    }
    return json({ ok: true, session: sess, day_key: dayKey, date, sets_count: sets.length }, 200, cors(env, req));
  }

  // ============= AJUSTAR ENTRENO DE HOY (LLM) =============
  if (p === '/api/gym/adjust-today' && method === 'POST') {
    const { instruction, day_key, current_blocks } = await req.json();
    if (!instruction) return json({ error: 'falta instruction' }, 400, cors(env, req));
    const profile = await db.getProfile();
    const prefs = profile.gym_preferences || '';
    const sys = `Eres el entrenador personal de RJJ. Vas a MODIFICAR el entreno de HOY según una instrucción del usuario, manteniendo el objetivo (hipertrofia funcional, ganar masa) y respetando preferencias del gym.

PREFERENCIAS Y EQUIPAMIENTO:
${prefs || '(sin info)'}

REGLAS:
- Devuelve los bloques de hoy modificados manteniendo el formato del input. Tipos válidos: stretch, cardio, transition, exercise.
- Para exercise incluye: name, key (mismo si lo conoces), sets, reps, weight_initial_kg (snap al inventario), rest_sec.
- Para stretch/cardio/transition incluye: name, duration_sec, cue (opcional).
- Si el usuario pide reducir tiempo: quita ejercicios secundarios o reduce series, NO compromete la calidad. Sesión MÁX 40 min.
- Si pide cambiar grupos: ajusta day_key y propón los próximos 2 días para cubrir los grupos no entrenados.
- Si pide entrenar grupos específicos: prioriza esos en hoy.

Devuelve EXACTAMENTE este JSON (sin markdown):
{
  "day_key": "push|pull|back|legs|fullbody|upper-heavy",
  "blocks": [ {bloque...}, ... ],
  "rationale": "frase corta de por qué",
  "next_days": [
    {"date":"YYYY-MM-DD","type":"gym","day_key":"...","reason":"..."},
    {"date":"YYYY-MM-DD","type":"gym|cycling|rest","day_key":"...","reason":"..."}
  ]
}`;
    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const dayAfter = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const usr = `HOY: ${today}
Day_key actual: ${day_key}
Bloques actuales:\n${JSON.stringify(current_blocks || [], null, 2)}

Instrucción del usuario: "${instruction}"

Devuelve SOLO el JSON. next_days debe incluir mañana (${tomorrow}) y pasado (${dayAfter}).`;
    try {
      const reply = await callCoach(profile, [
        { role: 'system', content: sys },
        { role: 'user', content: usr },
      ], { jsonOnly: true, env });
      const m = reply.match(/\{[\s\S]*\}/);
      const out = JSON.parse(m ? m[0] : reply);
      // Persiste next_days en pt_plan
      for (const d of (out.next_days || [])) {
        if (!d?.date) continue;
        await db.d1.prepare(
          `INSERT INTO pt_plan (user_id, date, type, day_key, reason, generated_at)
           VALUES (?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(user_id, date) DO UPDATE SET type=excluded.type, day_key=excluded.day_key, reason=excluded.reason, generated_at=datetime('now')`,
        ).bind(db.userId, d.date, d.type, d.day_key || null, d.reason || null).run();
      }
      // Devuelve también el plan actualizado para que la UI lo refresque
      const { results: planRows } = await db.d1.prepare(
        `SELECT date, type, day_key, reason FROM pt_plan WHERE user_id = ? AND date >= ? ORDER BY date ASC LIMIT 7`,
      ).bind(db.userId, today).all();
      return json({ blocks: out.blocks || [], day_key: out.day_key, rationale: out.rationale, plan_update: planRows || [] }, 200, cors(env, req));
    } catch (e) {
      return json({ error: 'LLM falló: ' + e.message }, 502, cors(env, req));
    }
  }

  // ============= ALTERNATIVAS DE EJERCICIO (LLM) =============
  if (p === '/api/gym/alternatives' && method === 'POST') {
    const { current, rejected = [], block_type = 'exercise' } = await req.json();
    if (!current?.name) return json({ error: 'falta current.name' }, 400, cors(env, req));
    const profile = await db.getProfile();
    const prefs = profile.gym_preferences || '';
    const sys = `Eres el entrenador personal de RJJ. Te pide UNA alternativa al ejercicio actual.
Estilo del gym y restricciones del usuario:
${prefs || '(sin info)'}

REGLAS:
- Alternativa debe trabajar el MISMO grupo muscular / patrón de movimiento.
- Respeta las preferencias y el inventario de pesos del usuario.
- Si block_type es cardio/transition, propón un cardio sustituto factible (remo, salto comba, burpees, mountain climbers, asalto-bici, etc.).
- NO repitas ninguna de las ya rechazadas.
- Devuelve SOLO un JSON: {"name":"...","sets":N,"reps":"...","weight_initial_kg":N|null,"rest_sec":N,"why":"frase corta"}
- Para cardio/transition: {"name":"...","duration_sec":N,"cue":"opcional","why":"frase corta"}
- Sin markdown ni explicación.`;
    const usr = `Ejercicio actual: ${current.name} (sets:${current.sets || 1}, reps:${current.reps || ''}, peso:${current.weight_initial_kg || '—'})
Tipo: ${block_type}
Ya rechazadas (NO las propongas): ${rejected.length ? rejected.join(', ') : 'ninguna'}

Dame UNA alternativa.`;
    try {
      const reply = await callCoach(profile, [
        { role: 'system', content: sys },
        { role: 'user', content: usr },
      ], { jsonOnly: true, env });
      const m = reply.match(/\{[\s\S]*\}/);
      const alt = JSON.parse(m ? m[0] : reply);
      return json({ alt }, 200, cors(env, req));
    } catch (e) {
      return json({ error: e.message }, 500, cors(env, req));
    }
  }

  // ============= PERSONAL TRAINER ENGINE =============
  if (p === '/api/pt/plan' && method === 'GET') {
    const from = url.searchParams.get('from') || undefined;
    const days = Math.min(parseInt(url.searchParams.get('days') || '7', 10), 14);
    const plan = await getPlan(env, db, from, days);
    return json({ plan }, 200, cors(env, req));
  }
  if (p === '/api/pt/refresh' && method === 'POST') {
    try {
      const plan = await generatePlan(env, db);
      return json({ plan }, 200, cors(env, req));
    } catch (e) {
      return json({ error: e.message }, 502, cors(env, req));
    }
  }

  // ============= CYCLING =============
  const cyc = new CyclingDB(env.DB, db.userId);

  if (p === '/api/cycling/active' && method === 'GET') {
    const s = await cyc.getActive();
    return json({ active: s || null }, 200, cors(env, req));
  }

  if (p === '/api/cycling/start' && method === 'POST') {
    const body = await req.json().catch(() => ({}));
    const session = await cyc.startSession({
      hr_zone_min: body.hr_zone_min,
      hr_zone_max: body.hr_zone_max,
      garmin_activity_id: body.garmin_activity_id,
      notes: body.notes,
    });
    return json(session, 200, cors(env, req));
  }

  if (p === '/api/cycling/end' && method === 'POST') {
    const { id, summary } = await req.json();
    if (!id) return json({ error: 'falta id' }, 400, cors(env, req));
    await cyc.endSession(id, summary || {});
    return json({ ok: true }, 200, cors(env, req));
  }

  if (p === '/api/cycling/trackpoint' && method === 'POST') {
    const { session_id, point } = await req.json();
    if (!session_id || !point) return json({ error: 'faltan session_id/point' }, 400, cors(env, req));
    await cyc.insertTrackpoint(session_id, point);
    return json({ ok: true }, 200, cors(env, req));
  }

  // Bulk: enviar múltiples trackpoints (sync offline → online)
  if (p === '/api/cycling/trackpoints/batch' && method === 'POST') {
    const { session_id, points } = await req.json();
    if (!session_id || !Array.isArray(points)) return json({ error: 'faltan session_id/points' }, 400, cors(env, req));
    const n = await cyc.insertTrackpointsBatch(session_id, points);
    return json({ ok: true, inserted: n }, 200, cors(env, req));
  }

  if (p === '/api/cycling/sessions' && method === 'GET') {
    const limit = Math.min(parseInt(url.searchParams.get('limit') || '30', 10), 100);
    return json({ sessions: await cyc.listSessions(limit) }, 200, cors(env, req));
  }

  if (p.startsWith('/api/cycling/session/') && method === 'GET' && !p.endsWith('/process') && !p.endsWith('/trackpoints')) {
    const id = parsePathId(p.split('/').pop()); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    const sess = await cyc.getSession(id);
    return json(sess || { error: 'not found' }, sess ? 200 : 404, cors(env, req));
  }
  if (p.startsWith('/api/cycling/session/') && p.endsWith('/stats') && method === 'GET') {
    const id = parsePathId(p.split('/')[4]); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    const stats = await cyc.computeSessionStats(id);
    return json(stats || { error: 'sin datos' }, stats ? 200 : 404, cors(env, req));
  }
  if (p.startsWith('/api/cycling/session/') && p.endsWith('/splits') && method === 'GET') {
    const id = parsePathId(p.split('/')[4]); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    const every = parseFloat(url.searchParams.get('every') || '1') || 1;
    return json({ splits: await cyc.computeSessionSplits(id, every) }, 200, cors(env, req));
  }
  if (p.startsWith('/api/cycling/session/') && p.endsWith('/attempts') && method === 'GET') {
    const id = parsePathId(p.split('/')[4]); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    return json({ attempts: await cyc.listSessionAttempts(id) }, 200, cors(env, req));
  }
  if (p.startsWith('/api/cycling/session/') && method === 'PATCH') {
    const id = parsePathId(p.split('/').pop()); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    const body = await req.json();
    if (body.name !== undefined) await cyc.updateSessionName(id, body.name || null);
    return json({ ok: true }, 200, cors(env, req));
  }
  if (p.startsWith('/api/cycling/session/') && method === 'DELETE') {
    const id = parsePathId(p.split('/').pop()); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    await env.DB.prepare('DELETE FROM cycling_trackpoint WHERE session_id = ? AND user_id = ?').bind(id, db.userId).run();
    await env.DB.prepare('DELETE FROM cycling_segment_attempt WHERE session_id = ? AND user_id = ?').bind(id, db.userId).run();
    await env.DB.prepare('DELETE FROM cycling_session WHERE id = ? AND user_id = ?').bind(id, db.userId).run();
    return json({ ok: true }, 200, cors(env, req));
  }

  // Segmentos
  if (p === '/api/cycling/segments' && method === 'GET') {
    return json({ segments: await cyc.listSegments() }, 200, cors(env, req));
  }
  if (p === '/api/cycling/segments' && method === 'POST') {
    const body = await req.json();
    const seg = await cyc.createSegment(body);
    return json(seg, 200, cors(env, req));
  }
  if (p.startsWith('/api/cycling/segments/') && p.endsWith('/attempts') && method === 'GET') {
    const id = parsePathId(p.split('/')[4]); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    return json({ attempts: await cyc.listSegmentAttempts(id) }, 200, cors(env, req));
  }
  // Readiness para arrancar una ruta de bici: 3 semáforos (músculo, nutrición, clima).
  // - músculo + nutrición → LLM con contexto de entrenos 7d + comidas 12h
  // - clima → Open-Meteo (temp ahora + +2h + precip), evaluación determinista
  // El frontend hace caché 30 min en localStorage; este endpoint computa fresh siempre.
  if (p === '/api/cycling/readiness' && method === 'POST') {
    const body = await req.json().catch(() => ({}));
    let lat = Number(body.lat), lng = Number(body.lng);
    // Fallback: usa start_lat/start_lng de la última sesión si el cliente no envía
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      const lastTp = await db.d1.prepare(
        `SELECT lat, lng FROM cycling_trackpoint
          WHERE user_id = ? AND session_id IN (SELECT id FROM cycling_session WHERE user_id = ? ORDER BY started_at DESC LIMIT 1)
          ORDER BY ts ASC LIMIT 1`,
      ).bind(db.userId, db.userId).first().catch(() => null);
      if (lastTp) { lat = lastTp.lat; lng = lastTp.lng; }
    }

    const since7d = new Date(Date.now() - 7 * 86400000).toISOString();
    const since12h = new Date(Date.now() - 12 * 3600000).toISOString();
    const [cycRes, mealRes, last5Res] = await Promise.all([
      db.d1.prepare(
        `SELECT started_at, duration_sec, distance_km, avg_hr, max_hr, avg_speed_kmh
           FROM cycling_session
          WHERE user_id = ? AND started_at >= ? AND status = 'done'
          ORDER BY started_at DESC LIMIT 10`,
      ).bind(db.userId, since7d).all(),
      db.d1.prepare(
        `SELECT eaten_at, description, calories, health_score
           FROM meals
          WHERE user_id = ? AND eaten_at >= ?
          ORDER BY eaten_at DESC LIMIT 12`,
      ).bind(db.userId, since12h).all(),
      // Últimas 5 rutas (cualquier antigüedad) para estimar duración típica
      db.d1.prepare(
        `SELECT duration_sec FROM cycling_session
          WHERE user_id = ? AND status = 'done' AND duration_sec > 600
          ORDER BY started_at DESC LIMIT 5`,
      ).bind(db.userId).all(),
    ]);
    // Duración media de las últimas 5 rutas (horas). Default 2h si no hay histórico.
    const last5 = (last5Res.results || []).map((r) => Number(r.duration_sec) || 0).filter((x) => x > 0);
    const avgDurationHours = last5.length
      ? (last5.reduce((a, b) => a + b, 0) / last5.length) / 3600
      : 2;
    const cyclingHistory = (cycRes.results || []).map((s) => ({
      hace_horas: Math.round((Date.now() - new Date(s.started_at + 'Z').getTime()) / 3600000),
      km: Math.round((s.distance_km || 0) * 10) / 10,
      min: Math.round((s.duration_sec || 0) / 60),
      hr_media: s.avg_hr || null,
      vel_media: s.avg_speed_kmh || null,
    }));
    const meals = (mealRes.results || []).map((m) => ({
      hace_min: Math.round((Date.now() - new Date(m.eaten_at + 'Z').getTime()) / 60000),
      desc: m.description,
      kcal: Math.round(m.calories || 0),
    }));

    // Weather durante la ventana esperada de la ruta (no solo "ahora")
    const weatherP = (Number.isFinite(lat) && Number.isFinite(lng))
      ? fetchReadinessWeather(lat, lng, avgDurationHours).catch(() => null)
      : Promise.resolve(null);

    // LLM
    const profile = await db.getProfile();
    const llmP = evaluateReadinessLLM(profile, { cyclingHistory, meals }, env).catch((e) => {
      console.warn('readiness LLM', e);
      return null;
    });

    const [weather, llm] = await Promise.all([weatherP, llmP]);

    return json({
      computed_at: new Date().toISOString(),
      muscle: llm?.muscle || { level: 'gray', label: 'Sin datos' },
      nutrition: llm?.nutrition || { level: 'gray', label: 'Sin datos' },
      weather: weather || { level: 'gray', label: 'Sin datos' },
      avg_duration_hours: Math.round(avgDurationHours * 10) / 10,
    }, 200, cors(env, req));
  }

  // Datos para el modo Ghost en sesión: segmento + attempts + polyline real del PR.
  // El polyline del PR se usa como trazado canónico del segmento (sus curvas reales).
  if (p.startsWith('/api/cycling/segments/') && p.endsWith('/ghost') && method === 'GET') {
    const id = parsePathId(p.split('/')[4]); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    const segment = await cyc.getSegment(id);
    if (!segment) return json({ error: 'no existe' }, 404, cors(env, req));
    const { results: attempts } = await env.DB.prepare(
      `SELECT a.id, a.session_id, a.started_at, a.ended_at, a.time_sec, a.avg_hr, a.max_hr,
              a.avg_speed_kmh, a.max_speed_kmh, a.is_pr, s.name AS session_name, s.started_at AS session_started_at
         FROM cycling_segment_attempt a
         LEFT JOIN cycling_session s ON s.id = a.session_id
        WHERE a.segment_id = ? AND a.user_id = ? AND a.time_sec IS NOT NULL AND a.time_sec > 0
        ORDER BY a.time_sec ASC LIMIT 50`,
    ).bind(id, db.userId).all();
    if (segment.polyline && typeof segment.polyline === 'string') {
      try { segment.polyline = JSON.parse(segment.polyline); } catch {}
    }
    // Polyline real del PR: extrae trackpoints entre started_at y ended_at del attempt PR.
    // Muestrea ~120 puntos para que sea ligero en el wire (~3-5KB JSON).
    let pr_polyline = null;
    const prAttempt = (attempts || []).find((a) => a.is_pr) || (attempts || [])[0];
    if (prAttempt) {
      const { results: tps } = await env.DB.prepare(
        `SELECT lat, lng FROM cycling_trackpoint
          WHERE session_id = ? AND user_id = ? AND ts >= ? AND ts <= ?
          ORDER BY ts ASC`,
      ).bind(prAttempt.session_id, db.userId, prAttempt.started_at, prAttempt.ended_at).all();
      if (tps && tps.length > 1) {
        const step = Math.max(1, Math.floor(tps.length / 120));
        const sampled = [];
        for (let i = 0; i < tps.length; i += step) sampled.push([tps[i].lat, tps[i].lng]);
        // Asegúrate de incluir el último
        const last = tps[tps.length - 1];
        if (sampled[sampled.length - 1][0] !== last.lat || sampled[sampled.length - 1][1] !== last.lng) {
          sampled.push([last.lat, last.lng]);
        }
        pr_polyline = sampled;
      }
    }
    return json({ segment, attempts: attempts || [], pr_polyline }, 200, cors(env, req));
  }
  // Rehacer trazado de un segmento existente + recalcular intentos (backfill).
  if (p.startsWith('/api/cycling/segments/') && p.endsWith('/geometry') && method === 'PATCH') {
    const id = parsePathId(p.split('/')[4]); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    const body = await req.json();
    await cyc.updateSegmentGeometry(id, body);
    const result = await cyc.backfillSegmentAttempts(id);
    return json(result, 200, cors(env, req));
  }
  if (p.startsWith('/api/cycling/segments/') && method === 'PATCH') {
    const id = parsePathId(p.split('/').pop()); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    const body = await req.json();
    if (body.name !== undefined) await cyc.updateSegmentName(id, body.name || 'Segmento');
    return json({ ok: true }, 200, cors(env, req));
  }
  if (p.startsWith('/api/cycling/segments/') && p.endsWith('/backfill') && method === 'POST') {
    const id = parsePathId(p.split('/')[4]); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    const result = await cyc.backfillSegmentAttempts(id);
    return json(result, 200, cors(env, req));
  }
  if (p.startsWith('/api/cycling/segments/') && method === 'DELETE') {
    const id = parsePathId(p.split('/').pop()); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    await cyc.deleteSegment(id);
    return json({ ok: true }, 200, cors(env, req));
  }
  // Post-producción: procesa segmentos para una sesión y devuelve passes
  if (p.startsWith('/api/cycling/session/') && p.endsWith('/process') && method === 'POST') {
    const id = parsePathId(p.split('/')[4]); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    const result = await cyc.processSessionSegments(id);
    return json(result, 200, cors(env, req));
  }
  // Trackpoints crudos de una sesión (para mapa del editor de segmentos)
  if (p.startsWith('/api/cycling/session/') && p.endsWith('/trackpoints') && method === 'GET') {
    const id = parsePathId(p.split('/')[4]); if (!id) return json({ error: 'id inválido' }, 400, cors(env, req));
    const { results } = await env.DB.prepare(
      'SELECT lat, lng, ts, speed_kmh, heart_rate, altitude_m FROM cycling_trackpoint WHERE session_id = ? AND user_id = ? ORDER BY ts ASC',
    ).bind(id, db.userId).all();
    return json({ trackpoints: results || [] }, 200, cors(env, req));
  }

  return json({ error: 'not found', path: p }, 404, cors(env, req));
}

export default {
  async fetch(req, env, ctx) {
    try { return await handle(req, env, ctx); }
    catch (e) { console.error(e); return json({ error: e.message }, 500, cors(env, req)); }
  },

  async scheduled(event, env, ctx) {
    if (!env.DB) return;
    // Multiusuario: ejecuta garmin sync + coach check para CADA usuario, con su
    // propio contexto (db.userId) y credenciales. Limpia sesiones caducadas.
    const root = new DB(env.DB);
    try { await root.deleteExpiredSessions(); } catch (e) { console.warn('session cleanup', e.message); }
    let users = [];
    try {
      const { results } = await env.DB.prepare('SELECT id FROM users').all();
      users = (results || []).map((u) => u.id);
    } catch (e) { console.warn('users list', e.message); }
    // Fallback: BD aún sin tabla users (pre-migración) → usuario legado id=1.
    if (!users.length) users = [1];
    for (const uid of users) {
      const db = new DB(env.DB, uid);
      try { await syncGarmin(env, db); } catch (e) { console.warn(`garmin u${uid}`, e.message); }
      try { await runCoachCheck(env, db); } catch (e) { console.warn(`coach u${uid}`, e.message); }
    }
  },
};
