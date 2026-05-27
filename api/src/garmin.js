// Garmin Connect client — implementación nativa fetch + OAuth1/OAuth2.
// Basada en garth (python-garminconnect) y garmin-connect (npm), pero sin deps Node.

import { decrypt } from './crypto.js';

// Consumer keys publicadas por garth — se fetchean para tener siempre las actuales.
let CONSUMER_KEYS = null;
async function getConsumerKeys() {
  if (CONSUMER_KEYS) return CONSUMER_KEYS;
  const r = await fetch('https://thegarth.s3.amazonaws.com/oauth_consumer.json');
  if (!r.ok) throw new Error('No se pudieron obtener consumer keys de Garmin');
  const j = await r.json();
  CONSUMER_KEYS = { key: j.consumer_key, secret: j.consumer_secret };
  return CONSUMER_KEYS;
}
const UA = 'com.garmin.android.apps.connectmobile';

// ----------- Cookie jar manual -----------
function parseCookies(headers, jar) {
  const setCookies = headers.getSetCookie ? headers.getSetCookie() : [];
  for (const cookie of setCookies) {
    const [pair] = cookie.split(';');
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (value === '' || value === 'deleted') jar.delete(name);
    else jar.set(name, value);
  }
}
function cookieHeader(jar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

// ----------- OAuth1 signing (HMAC-SHA1) -----------
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

async function oauth1Sign(method, baseUrl, params, consumerSecret, tokenSecret) {
  const sortedKeys = Object.keys(params).sort();
  const paramStr = sortedKeys.map((k) => `${enc(k)}=${enc(params[k])}`).join('&');
  const baseString = `${method.toUpperCase()}&${enc(baseUrl)}&${enc(paramStr)}`;
  const signingKey = `${enc(consumerSecret)}&${enc(tokenSecret || '')}`;
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(signingKey),
    { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(baseString));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}

function nonce() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

async function oauth1Header(method, url, queryParams, consumerKey, consumerSecret, token, tokenSecret) {
  const oauth = {
    oauth_consumer_key: consumerKey,
    oauth_nonce: nonce(),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: Math.floor(Date.now() / 1000).toString(),
    oauth_version: '1.0',
  };
  if (token) oauth.oauth_token = token;
  const allParams = { ...oauth, ...(queryParams || {}) };
  const sig = await oauth1Sign(method, url, allParams, consumerSecret, tokenSecret);
  oauth.oauth_signature = sig;
  return 'OAuth ' + Object.entries(oauth).map(([k, v]) => `${k}="${enc(v)}"`).join(', ');
}

// ----------- SSO login → ticket -----------
const SSO_BASE = 'https://sso.garmin.com/sso';
const EMBED_PARAMS = {
  id: 'gauth-widget',
  embedWidget: 'true',
  gauthHost: 'https://sso.garmin.com/sso/embed',
  service: 'https://sso.garmin.com/sso/embed',
  source: 'https://sso.garmin.com/sso/embed',
  redirectAfterAccountLoginUrl: 'https://sso.garmin.com/sso/embed',
  redirectAfterAccountCreationUrl: 'https://sso.garmin.com/sso/embed',
};

async function getCSRFAndCookies(jar) {
  const url = `${SSO_BASE}/signin?` + new URLSearchParams(EMBED_PARAMS).toString();
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml' },
  });
  parseCookies(r.headers, jar);
  const html = await r.text();
  const m = html.match(/name="_csrf"\s+value="([^"]+)"/);
  if (!m) throw new Error('No se pudo obtener CSRF token (login Garmin)');
  return { csrf: m[1], referer: url };
}

async function getTicket(jar, email, password, csrf, referer) {
  const url = `${SSO_BASE}/signin?` + new URLSearchParams(EMBED_PARAMS).toString();
  const body = new URLSearchParams({
    username: email,
    password,
    embed: 'true',
    _csrf: csrf,
  });
  const r = await fetch(url, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      'Cookie': cookieHeader(jar),
      'Content-Type': 'application/x-www-form-urlencoded',
      'Referer': referer,
      'Accept': 'text/html,application/xhtml+xml',
    },
    body,
    redirect: 'manual',
  });
  parseCookies(r.headers, jar);
  const html = await r.text();
  const m = html.match(/embed\?ticket=([^"]+)"/) || html.match(/ticket=([A-Z0-9-]+)["&]/i);
  if (!m) {
    if (/did not match|invalid|incorrect/i.test(html)) throw new Error('Credenciales Garmin inválidas');
    if (/locked/i.test(html)) throw new Error('Cuenta Garmin bloqueada');
    if (/mfa|two.?factor/i.test(html)) throw new Error('MFA activado: deshabilítalo');
    if (/captcha|recaptcha|robot/i.test(html)) throw new Error('Garmin pide CAPTCHA — espera 1-24h y reintenta. Cron pausado.');
    if (/too many|rate|throttl/i.test(html)) throw new Error('Garmin rate-limit. Espera 1h y reintenta.');
    // Dump primeros 200 chars del body para diagnóstico
    const snippet = html.replace(/\s+/g, ' ').slice(0, 200);
    throw new Error(`No se obtuvo ticket [${r.status}]: ${snippet}`);
  }
  return m[1];
}

// ----------- Ticket → OAuth1 token -----------
async function getOAuth1Token(ticket) {
  const { key, secret } = await getConsumerKeys();
  const url = 'https://connectapi.garmin.com/oauth-service/oauth/preauthorized';
  const queryParams = {
    ticket,
    'login-url': 'https://sso.garmin.com/sso/embed',
    'accepts-mfa-tokens': 'true',
  };
  const auth = await oauth1Header('GET', url, queryParams, key, secret);
  const fullUrl = url + '?' + new URLSearchParams(queryParams).toString();
  const r = await fetch(fullUrl, {
    headers: { 'User-Agent': UA, Authorization: auth },
  });
  if (!r.ok) throw new Error(`oauth1 ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const text = await r.text();
  const params = Object.fromEntries(new URLSearchParams(text));
  if (!params.oauth_token) throw new Error('OAuth1 token no recibido: ' + text.slice(0, 200));
  return { token: params.oauth_token, secret: params.oauth_token_secret };
}

// ----------- OAuth1 → OAuth2 bearer -----------
async function getOAuth2Token(oauth1Token, oauth1Secret) {
  const { key, secret } = await getConsumerKeys();
  const url = 'https://connectapi.garmin.com/oauth-service/oauth/exchange/user/2.0';
  const auth = await oauth1Header('POST', url, {}, key, secret, oauth1Token, oauth1Secret);
  const r = await fetch(url, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      Authorization: auth,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: '',
  });
  if (!r.ok) throw new Error(`oauth2 ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

// ----------- Llamadas al API ya autenticadas -----------
async function apiCall(bearer, path) {
  const r = await fetch('https://connectapi.garmin.com' + path, {
    headers: { 'User-Agent': UA, Authorization: `Bearer ${bearer}` },
  });
  if (!r.ok) throw new Error(`api ${path} ${r.status}: ${await r.text().then((t) => t.slice(0, 200))}`);
  return r.json();
}

// ----------- Auth con caché -----------
// Reusa OAuth2 si está vigente. Si caduca, refresca desde OAuth1.
// Si OAuth1 no existe o falla, hace login completo.
async function getValidBearer(env, db, profile) {
  const now = Date.now();

  // 1. ¿OAuth2 todavía válido?
  if (profile.garmin_oauth2_token && profile.garmin_oauth2_expires_at) {
    const exp = new Date(profile.garmin_oauth2_expires_at).getTime();
    if (exp - now > 60_000) return profile.garmin_oauth2_token;
  }

  // 2. ¿Tenemos OAuth1 para refresh sin re-login?
  if (profile.garmin_oauth1_token && profile.garmin_oauth1_secret) {
    try {
      const oauth2 = await getOAuth2Token(profile.garmin_oauth1_token, profile.garmin_oauth1_secret);
      const expiresAt = new Date(now + (oauth2.expires_in || 3600) * 1000).toISOString();
      await db.updateProfile({
        garmin_oauth2_token: oauth2.access_token,
        garmin_oauth2_expires_at: expiresAt,
        garmin_oauth2_refresh_token: oauth2.refresh_token || null,
      });
      return oauth2.access_token;
    } catch (e) {
      console.warn('OAuth1 refresh falló, re-login completo:', e.message);
      // cae a login completo
    }
  }

  // 3. Login completo desde cero
  if (!profile.garmin_email_enc) throw new Error('Garmin no configurado');
  const email = await decrypt(env, profile.garmin_email_enc);
  const password = await decrypt(env, profile.garmin_password_enc);

  const jar = new Map();
  const { csrf, referer } = await getCSRFAndCookies(jar);
  const ticket = await getTicket(jar, email, password, csrf, referer);
  const { token: o1, secret: o1s } = await getOAuth1Token(ticket);
  const oauth2 = await getOAuth2Token(o1, o1s);
  const expiresAt = new Date(now + (oauth2.expires_in || 3600) * 1000).toISOString();

  await db.updateProfile({
    garmin_oauth1_token: o1,
    garmin_oauth1_secret: o1s,
    garmin_oauth2_token: oauth2.access_token,
    garmin_oauth2_expires_at: expiresAt,
    garmin_oauth2_refresh_token: oauth2.refresh_token || null,
  });
  return oauth2.access_token;
}

// ----------- Crear actividad manual (strength training) -----------
// Llama a Garmin Connect para registrar una sesión de fuerza sin necesidad
// de que la pulsera la detecte. Devuelve activityId.
export async function garminCreateStrengthActivity(env, db, { startISO, durationSec, name }) {
  const profile = await db.getProfile();
  if (!profile.garmin_email_enc) throw new Error('Garmin no configurado');
  const bearer = await getValidBearer(env, db, profile);
  // Garmin acepta startTimeLocal en formato "YYYY-MM-DDTHH:MM:SS.0"
  const start = new Date(startISO);
  const local = start.getFullYear() + '-' +
    String(start.getMonth()+1).padStart(2,'0') + '-' +
    String(start.getDate()).padStart(2,'0') + 'T' +
    String(start.getHours()).padStart(2,'0') + ':' +
    String(start.getMinutes()).padStart(2,'0') + ':' +
    String(start.getSeconds()).padStart(2,'0') + '.0';
  const body = {
    activityName: name || 'Entreno fuerza',
    activityTypeDTO: { typeKey: 'strength_training' },
    startTimeLocal: local,
    duration: durationSec || 60,
    eventTypeDTO: { typeKey: 'training' },
  };
  const r = await fetch('https://connectapi.garmin.com/activity-service/activity', {
    method: 'POST',
    headers: { 'User-Agent': UA, Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`garmin activity create ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  return j.activityId || j.id || null;
}

// Update duración / kcal cuando termina la sesión
export async function garminUpdateActivity(env, db, { activityId, durationSec, calories, name }) {
  const profile = await db.getProfile();
  const bearer = await getValidBearer(env, db, profile);
  const body = {};
  if (durationSec) body.duration = durationSec;
  if (calories) body.calories = calories;
  if (name) body.activityName = name;
  const r = await fetch(`https://connectapi.garmin.com/activity-service/activity/${activityId}`, {
    method: 'PUT',
    headers: { 'User-Agent': UA, Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`garmin activity update ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return true;
}


// ----------- Sync principal -----------
export async function syncGarmin(env, db) {
  const profile = await db.getProfile();
  if (!profile.garmin_email_enc) throw new Error('Garmin no configurado');

  const email = await decrypt(env, profile.garmin_email_enc);
  const bearer = await getValidBearer(env, db, profile);

  const today = new Date();
  const dateStr = today.toISOString().slice(0, 10);

  // Datos diarios
  const summary = await apiCall(bearer, `/usersummary-service/usersummary/daily?calendarDate=${dateStr}`).catch(() => null);
  const sleep = await apiCall(bearer, `/wellness-service/wellness/dailySleepData/${email}?date=${dateStr}&nonSleepBufferMinutes=60`).catch(() => null);

  const stepsTotal = summary?.totalSteps || null;
  const caloriesBurned = summary?.totalKilocalories || null;
  const intensityMin = summary?.totalIntensityMinutes || (
    (summary?.moderateIntensityMinutes || 0) + (summary?.vigorousIntensityMinutes || 0) * 2
  ) || null;
  const restingHr = summary?.restingHeartRate || null;
  const avgHr = summary?.averageHeartRate || restingHr || null;

  const sleepMinutes = sleep?.dailySleepDTO
    ? Math.round((sleep.dailySleepDTO.sleepTimeSeconds || 0) / 60)
    : null;
  const sleepQuality = sleep?.dailySleepDTO?.sleepScores?.overall?.qualifierKey || null;

  await db.upsertDaily(dateStr, {
    steps: stepsTotal,
    calories_burned: caloriesBurned,
    avg_hr: avgHr,
    resting_hr: restingHr,
    sleep_minutes: sleepMinutes,
    sleep_quality: sleepQuality,
    intensity_minutes: intensityMin,
    raw: { summary, sleep },
  });

  // Actividades del día
  const activities = await apiCall(bearer, '/activitylist-service/activities/search/activities?limit=10&start=0').catch(() => []);
  const todayStart = new Date(today); todayStart.setHours(0, 0, 0, 0);
  for (const a of (activities || [])) {
    const started = new Date(a.startTimeLocal || a.startTimeGMT);
    if (started < todayStart) continue;
    await db.insertWorkout({
      garmin_id: String(a.activityId),
      started_at: started.toISOString(),
      duration_min: Math.round((a.duration || 0) / 60),
      type: a.activityType?.typeKey || 'workout',
      calories: a.calories || null,
      avg_hr: a.averageHR || null,
      max_hr: a.maxHR || null,
      source: 'garmin',
    });
  }

  await db.updateProfile({
    garmin_last_sync_at: new Date().toISOString(),
    garmin_last_error: null,
  });

  return { steps: stepsTotal, caloriesBurned, intensityMin, sleepMinutes, activities: (activities || []).length };
}
