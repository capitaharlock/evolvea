// Módulo Cycling — sesiones de bicicleta + trackpoints + segmentos.
// Aislado de gym. Importable desde index.js sólo donde haga falta.

export class CyclingDB {
  constructor(d1, userId = null) { this.d1 = d1; this.userId = userId; }

  async startSession({ hr_zone_min, hr_zone_max, garmin_activity_id, notes } = {}) {
    return this.d1.prepare(
      `INSERT INTO cycling_session (user_id, started_at, status, hr_zone_min, hr_zone_max, garmin_activity_id, notes)
       VALUES (?, datetime('now'), 'active', ?, ?, ?, ?) RETURNING *`,
    ).bind(this.userId, hr_zone_min || null, hr_zone_max || null, garmin_activity_id || null, notes || null).first();
  }

  async getActive() {
    return this.d1.prepare("SELECT * FROM cycling_session WHERE user_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1").bind(this.userId).first();
  }

  async endSession(id, summary = {}) {
    const startMs = (await this.d1.prepare('SELECT started_at FROM cycling_session WHERE id = ? AND user_id = ?').bind(id, this.userId).first())?.started_at;
    const duration = startMs ? Math.round((Date.now() - new Date(startMs + 'Z').getTime()) / 1000) : null;
    await this.d1.prepare(
      `UPDATE cycling_session SET ended_at = datetime('now'), status = 'done',
       duration_sec = COALESCE(?, ?), distance_km = ?, avg_speed_kmh = ?, max_speed_kmh = ?,
       avg_hr = ?, max_hr = ?, elevation_gain_m = ?, notes = COALESCE(?, notes) WHERE id = ? AND user_id = ?`,
    ).bind(
      summary.duration_sec ?? duration, duration,
      summary.distance_km ?? null, summary.avg_speed_kmh ?? null, summary.max_speed_kmh ?? null,
      summary.avg_hr ?? null, summary.max_hr ?? null, summary.elevation_gain_m ?? null,
      summary.notes ?? null, id, this.userId,
    ).run();
  }

  async insertTrackpoint(sessionId, point) {
    return this.d1.prepare(
      `INSERT INTO cycling_trackpoint (user_id, session_id, ts, lat, lng, speed_kmh, heart_rate, distance_km, altitude_m, cadence, power_w, calories, accuracy_m, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      this.userId,
      sessionId,
      point.ts || new Date().toISOString(),
      point.lat ?? null, point.lng ?? null,
      point.speed_kmh ?? null,
      point.heart_rate ?? null,
      point.distance_km ?? null,
      point.altitude_m ?? null,
      point.cadence ?? null,
      point.power_w ?? null,
      point.calories ?? null,
      point.accuracy_m ?? null,
      point.source ?? 'gps',
    ).run();
  }

  // Bulk insert (para sync offline)
  async insertTrackpointsBatch(sessionId, points) {
    if (!points || !points.length) return 0;
    const stmt = this.d1.prepare(
      `INSERT INTO cycling_trackpoint (user_id, session_id, ts, lat, lng, speed_kmh, heart_rate, distance_km, altitude_m, cadence, power_w, calories, accuracy_m, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const batch = points.map((p) => stmt.bind(
      this.userId,
      sessionId,
      p.ts || new Date().toISOString(),
      p.lat ?? null, p.lng ?? null,
      p.speed_kmh ?? null, p.heart_rate ?? null,
      p.distance_km ?? null, p.altitude_m ?? null,
      p.cadence ?? null, p.power_w ?? null, p.calories ?? null, p.accuracy_m ?? null,
      p.source ?? 'gps',
    ));
    await this.d1.batch(batch);
    return points.length;
  }

  async listSessions(limit = 30) {
    const { results } = await this.d1.prepare(
      `SELECT s.*,
        (SELECT lat FROM cycling_trackpoint WHERE session_id = s.id ORDER BY ts ASC LIMIT 1) AS start_lat,
        (SELECT lng FROM cycling_trackpoint WHERE session_id = s.id ORDER BY ts ASC LIMIT 1) AS start_lng
       FROM cycling_session s
       WHERE s.user_id = ?
       ORDER BY s.started_at DESC LIMIT ?`,
    ).bind(this.userId, limit).all();
    return results;
  }

  async getSession(id) {
    const session = await this.d1.prepare('SELECT * FROM cycling_session WHERE id = ? AND user_id = ?').bind(id, this.userId).first();
    if (!session) return null;
    const { results: trackpoints } = await this.d1.prepare(
      'SELECT * FROM cycling_trackpoint WHERE session_id = ? AND user_id = ? ORDER BY ts ASC'
    ).bind(id, this.userId).all();
    return { ...session, trackpoints };
  }

  // --- Segmentos (preparado para Stage 4, no usado aún en frontend) ---
  async listSegments() {
    const { results } = await this.d1.prepare('SELECT * FROM cycling_segment WHERE user_id = ? ORDER BY id DESC').bind(this.userId).all();
    return results;
  }
  async createSegment(seg) {
    return this.d1.prepare(
      `INSERT INTO cycling_segment (user_id, name, distance_m, start_lat, start_lng, end_lat, end_lng, polyline, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    ).bind(
      this.userId,
      seg.name || 'Segmento',
      seg.distance_m || null,
      seg.start_lat, seg.start_lng,
      seg.end_lat, seg.end_lng,
      seg.polyline ? JSON.stringify(seg.polyline) : null,
      seg.source || 'manual_post',
    ).first();
  }
  async deleteSegment(id) {
    await this.d1.prepare('DELETE FROM cycling_segment WHERE id = ? AND user_id = ?').bind(id, this.userId).run();
    await this.d1.prepare('DELETE FROM cycling_segment_attempt WHERE segment_id = ? AND user_id = ?').bind(id, this.userId).run();
  }

  async getSegment(id) {
    return this.d1.prepare('SELECT * FROM cycling_segment WHERE id = ? AND user_id = ?').bind(id, this.userId).first();
  }

  // Registra un intento; si es mejor que el PR actual, actualiza el segmento.
  async recordSegmentAttempt({ segment_id, session_id, started_at, ended_at, time_sec, avg_hr, max_hr, avg_speed_kmh, max_speed_kmh, distance_m }) {
    const seg = await this.getSegment(segment_id);
    if (!seg) throw new Error('segment not found');
    const isPr = !seg.pr_time_sec || time_sec < seg.pr_time_sec ? 1 : 0;
    await this.d1.prepare(
      `INSERT INTO cycling_segment_attempt (user_id, segment_id, session_id, started_at, ended_at, time_sec, is_pr, avg_hr, max_hr, avg_speed_kmh, max_speed_kmh, distance_m)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      this.userId, segment_id, session_id, started_at, ended_at, time_sec, isPr,
      avg_hr ?? null, max_hr ?? null, avg_speed_kmh ?? null, max_speed_kmh ?? null, distance_m ?? null,
    ).run();
    if (isPr) {
      await this.d1.prepare(
        `UPDATE cycling_segment SET pr_time_sec = ?, pr_session_id = ?, pr_at = datetime('now'),
         attempts = COALESCE(attempts, 0) + 1 WHERE id = ? AND user_id = ?`,
      ).bind(time_sec, session_id, segment_id, this.userId).run();
    } else {
      await this.d1.prepare(
        `UPDATE cycling_segment SET attempts = COALESCE(attempts, 0) + 1 WHERE id = ? AND user_id = ?`,
      ).bind(segment_id, this.userId).run();
    }
    return { isPr: !!isPr, pr_time_sec: isPr ? time_sec : seg.pr_time_sec };
  }

  // Post-producción: para una sesión × todos los segmentos
  async processSessionSegments(sessionId, opts = {}) {
    const session = await this.getSession(sessionId);
    if (!session || !session.trackpoints?.length) return { passes: [] };
    // Best-effort: si la sesión aún no tiene weather, obtén temperatura del primer trackpoint
    if (session.weather_temp_c == null && session.trackpoints?.[0]) {
      const tp = session.trackpoints[0];
      const t = await fetchTempAt(tp.lat, tp.lng, tp.ts).catch(() => null);
      if (t != null) {
        await this.d1.prepare('UPDATE cycling_session SET weather_temp_c = ? WHERE id = ? AND user_id = ?').bind(t, sessionId, this.userId).run();
      }
    }
    const segments = await this.listSegments();
    const passes = [];
    for (const seg of segments) {
      const found = findSegmentPasses(session.trackpoints, seg, opts);
      for (const p of found) {
        const result = await this.recordSegmentAttempt({
          segment_id: seg.id, session_id: sessionId,
          started_at: p.started_at, ended_at: p.ended_at,
          time_sec: p.time_sec, avg_hr: p.avg_hr, max_hr: p.max_hr,
          avg_speed_kmh: p.avg_speed_kmh, max_speed_kmh: p.max_speed_kmh, distance_m: p.distance_m,
        });
        passes.push({ segment_id: seg.id, segment_name: seg.name, ...p,
          isPr: result.isPr, pr_time_sec: result.pr_time_sec });
      }
    }
    return { passes };
  }

  // Backfill: para UN segmento × todas las sesiones. Devuelve ranking.
  async backfillSegmentAttempts(segmentId, opts = {}) {
    const seg = await this.getSegment(segmentId);
    if (!seg) throw new Error('segment not found');
    // Reset idempotente
    await this.d1.prepare('DELETE FROM cycling_segment_attempt WHERE segment_id = ? AND user_id = ?').bind(segmentId, this.userId).run();
    await this.d1.prepare(
      'UPDATE cycling_segment SET pr_time_sec = NULL, pr_session_id = NULL, pr_at = NULL, attempts = 0 WHERE id = ? AND user_id = ?',
    ).bind(segmentId, this.userId).run();

    const { results: sessions } = await this.d1.prepare(
      "SELECT id, started_at, weather_temp_c FROM cycling_session WHERE user_id = ? AND status = 'done' ORDER BY started_at ASC",
    ).bind(this.userId).all();

    const ranking = [];
    for (const s of sessions || []) {
      const { results: tps } = await this.d1.prepare(
        'SELECT lat, lng, ts, speed_kmh, heart_rate, altitude_m FROM cycling_trackpoint WHERE session_id = ? AND user_id = ? ORDER BY ts ASC',
      ).bind(s.id, this.userId).all();
      if (!tps?.length) continue;
      // Populate session weather si falta (best-effort, una llamada por sesión)
      let weather = s.weather_temp_c;
      if (weather == null && tps[0]) {
        weather = await fetchTempAt(tps[0].lat, tps[0].lng, tps[0].ts).catch(() => null);
        if (weather != null) {
          await this.d1.prepare('UPDATE cycling_session SET weather_temp_c = ? WHERE id = ? AND user_id = ?').bind(weather, s.id, this.userId).run();
        }
      }
      const found = findSegmentPasses(tps, seg, opts);
      for (const p of found) {
        const result = await this.recordSegmentAttempt({
          segment_id: segmentId, session_id: s.id,
          started_at: p.started_at, ended_at: p.ended_at,
          time_sec: p.time_sec, avg_hr: p.avg_hr, max_hr: p.max_hr,
          avg_speed_kmh: p.avg_speed_kmh, max_speed_kmh: p.max_speed_kmh, distance_m: p.distance_m,
        });
        ranking.push({
          session_id: s.id,
          session_started_at: s.started_at,
          weather_temp_c: weather ?? null,
          ...p,
          isPr: result.isPr,
        });
      }
    }
    ranking.sort((a, b) => a.time_sec - b.time_sec);
    const updated = await this.getSegment(segmentId);
    return { segment: updated, ranking };
  }

  // Lista los intentos de una sesión (qué segmentos cruzaste durante la ruta + ranking)
  // Stats computados desde trackpoints. Incluye moving_time, elevation +/-,
  // smoothing de altitud para evitar dientes de sierra, y splits opcionales.
  async computeSessionStats(sessionId) {
    const session = await this.getSession(sessionId);
    if (!session || !session.trackpoints?.length) return null;
    const tps = session.trackpoints.filter((p) => p.lat != null && p.lng != null);
    if (tps.length < 2) return null;

    let distM = 0;
    let elevGain = 0, elevLoss = 0;
    let movingSec = 0;
    let maxSpeed = 0;
    let hrSum = 0, hrCount = 0, hrMax = 0;
    const speedSeries = [];

    // Suavizado de altitud: ventana de 5 puntos (mediana móvil corta)
    const altSm = smoothMedian(tps.map((p) => p.altitude_m), 5);

    const tsMs = (t) => new Date(String(t) + (String(t).endsWith('Z') ? '' : 'Z')).getTime();

    for (let i = 1; i < tps.length; i++) {
      const a = tps[i-1], b = tps[i];
      const dKm = haversineKm(a.lat, a.lng, b.lat, b.lng);
      const dSec = (tsMs(b.ts) - tsMs(a.ts)) / 1000;
      if (dSec <= 0 || dSec > 600) continue;  // descarta gaps grandes
      distM += dKm * 1000;
      const v = (dKm / dSec) * 3600;
      if (v > maxSpeed && v < 100) maxSpeed = v;
      speedSeries.push({ t: tsMs(b.ts), v });
      // Auto-pause: contamos movimiento solo si speed > 2 km/h
      if (v > 2) movingSec += dSec;
      // Elevation con altitud suavizada
      if (altSm[i] != null && altSm[i-1] != null) {
        const da = altSm[i] - altSm[i-1];
        if (da > 0) elevGain += da; else elevLoss += -da;
      }
      // HR
      if (b.heart_rate != null && b.heart_rate > 0) {
        hrSum += b.heart_rate; hrCount += 1;
        if (b.heart_rate > hrMax) hrMax = b.heart_rate;
      }
    }

    const t0 = tsMs(tps[0].ts);
    const t1 = tsMs(tps[tps.length - 1].ts);
    const totalSec = Math.round((t1 - t0) / 1000);
    const distKm = distM / 1000;
    const avgSpeed = movingSec > 0 ? (distKm / (movingSec / 3600)) : 0;

    return {
      duration_sec: totalSec,
      moving_time_sec: Math.round(movingSec),
      distance_km: Math.round(distKm * 100) / 100,
      avg_speed_kmh: Math.round(avgSpeed * 100) / 100,
      max_speed_kmh: Math.round(maxSpeed * 100) / 100,
      elevation_gain_m: Math.round(elevGain),
      elevation_loss_m: Math.round(elevLoss),
      avg_hr: hrCount ? Math.round(hrSum / hrCount) : null,
      max_hr: hrMax || null,
      trackpoint_count: tps.length,
    };
  }

  // Splits por distancia (default 1 km)
  async computeSessionSplits(sessionId, kmPerSplit = 1) {
    const session = await this.getSession(sessionId);
    if (!session || !session.trackpoints?.length) return [];
    const tps = session.trackpoints.filter((p) => p.lat != null && p.lng != null);
    if (tps.length < 2) return [];
    const tsMs = (t) => new Date(String(t) + (String(t).endsWith('Z') ? '' : 'Z')).getTime();
    const splits = [];
    let accKm = 0, startIdx = 0, splitElev = 0;
    let lastAlt = tps[0].altitude_m;
    for (let i = 1; i < tps.length; i++) {
      const a = tps[i-1], b = tps[i];
      accKm += haversineKm(a.lat, a.lng, b.lat, b.lng);
      if (b.altitude_m != null && lastAlt != null) {
        const d = b.altitude_m - lastAlt;
        if (d > 0) splitElev += d;
        lastAlt = b.altitude_m;
      } else if (b.altitude_m != null) lastAlt = b.altitude_m;
      if (accKm >= kmPerSplit) {
        const slice = tps.slice(startIdx, i + 1);
        const t0 = tsMs(slice[0].ts), t1 = tsMs(slice[slice.length-1].ts);
        const sec = Math.round((t1 - t0) / 1000);
        const hrs = slice.map((p) => p.heart_rate).filter((x) => x != null && x > 0);
        const avg_hr = hrs.length ? Math.round(hrs.reduce((a,b) => a+b, 0) / hrs.length) : null;
        splits.push({
          idx: splits.length + 1,
          distance_km: Math.round(accKm * 100) / 100,
          duration_sec: sec,
          avg_speed_kmh: sec > 0 ? Math.round((accKm / (sec / 3600)) * 100) / 100 : 0,
          elevation_gain_m: Math.round(splitElev),
          avg_hr,
        });
        accKm = 0; startIdx = i; splitElev = 0;
      }
    }
    return splits;
  }

  async listSessionAttempts(sessionId) {
    const { results } = await this.d1.prepare(
      `SELECT a.*, s.name AS segment_name, s.distance_m AS segment_distance_m, s.pr_time_sec,
              sess.weather_temp_c
       FROM cycling_segment_attempt a
       LEFT JOIN cycling_segment s ON s.id = a.segment_id
       LEFT JOIN cycling_session sess ON sess.id = a.session_id
       WHERE a.session_id = ? AND a.user_id = ? ORDER BY a.started_at ASC`,
    ).bind(sessionId, this.userId).all();
    return results || [];
  }

  async updateSegmentName(id, name) {
    await this.d1.prepare('UPDATE cycling_segment SET name = ? WHERE id = ? AND user_id = ?').bind(name, id, this.userId).run();
  }

  // Rehace la geometría de un segmento existente (inicio/fin/distancia/trazado).
  // El llamador debe lanzar backfill después para recalcular intentos y PR.
  async updateSegmentGeometry(id, { start_lat, start_lng, end_lat, end_lng, distance_m, polyline }) {
    await this.d1.prepare(
      `UPDATE cycling_segment
       SET start_lat = ?, start_lng = ?, end_lat = ?, end_lng = ?, distance_m = ?, polyline = ?
       WHERE id = ? AND user_id = ?`,
    ).bind(
      start_lat, start_lng, end_lat, end_lng,
      distance_m ?? null,
      polyline ? JSON.stringify(polyline) : null,
      id, this.userId,
    ).run();
  }
  async updateSessionName(id, name) {
    await this.d1.prepare('UPDATE cycling_session SET name = ? WHERE id = ? AND user_id = ?').bind(name, id, this.userId).run();
  }

  async listSegmentAttempts(segmentId) {
    // Incluye temperatura y nombre de la sesión (JOIN) para mostrar las condiciones
    // de cada intento en la ficha del segmento. Acotado por user_id en ambos lados.
    const { results } = await this.d1.prepare(
      `SELECT a.*, s.weather_temp_c AS temp_c, s.name AS session_name
       FROM cycling_segment_attempt a
       LEFT JOIN cycling_session s ON s.id = a.session_id AND s.user_id = a.user_id
       WHERE a.segment_id = ? AND a.user_id = ?
       ORDER BY a.started_at DESC LIMIT 50`,
    ).bind(segmentId, this.userId).all();
    return results;
  }
}

// Helper para calcular distancia haversine entre dos puntos (km)
export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180) * Math.cos(lat2*Math.PI/180) * Math.sin(dLon/2)**2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function distMeters(lat1, lng1, lat2, lng2) {
  return haversineKm(lat1, lng1, lat2, lng2) * 1000;
}

// Distancia perpendicular (m) de un punto objetivo al tramo recto A–B, usando
// proyección equirectangular local centrada en el objetivo (exacta a escala de
// decenas de metros). Sirve para medir "cuánto se acerca la ruta a este punto".
function segDistMeters(tLat, tLng, aLat, aLng, bLat, bLng) {
  const rad = Math.PI / 180, R = 6371000;
  const cosLat = Math.cos(tLat * rad);
  const ax = (aLng - tLng) * rad * R * cosLat, ay = (aLat - tLat) * rad * R;
  const bx = (bLng - tLng) * rad * R * cosLat, by = (bLat - tLat) * rad * R;
  const vx = bx - ax, vy = by - ay;
  const len2 = vx * vx + vy * vy;
  let t = len2 ? -(ax * vx + ay * vy) / len2 : 0; // proyecta el origen (objetivo) sobre A–B
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * vx, cy = ay + t * vy;
  return Math.sqrt(cx * cx + cy * cy);
}

// Mediana móvil simple, ignora nulls. Devuelve array de misma longitud.
function smoothMedian(arr, windowSize = 5) {
  const out = new Array(arr.length).fill(null);
  const half = Math.floor(windowSize / 2);
  for (let i = 0; i < arr.length; i++) {
    const buf = [];
    for (let j = Math.max(0, i - half); j <= Math.min(arr.length - 1, i + half); j++) {
      if (arr[j] != null && Number.isFinite(arr[j])) buf.push(arr[j]);
    }
    if (!buf.length) continue;
    buf.sort((a, b) => a - b);
    out[i] = buf[Math.floor(buf.length / 2)];
  }
  return out;
}

// Open-Meteo forecast endpoint (free, sin API key). past_days=92 cubre la mayoría
// de rutas históricas; archive-api también disponible si fuera necesario.
async function fetchTempAt(lat, lng, isoTs) {
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lng.toFixed(3)}&hourly=temperature_2m&past_days=92&forecast_days=1&timezone=auto`;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    const r = await fetch(url, { signal: ctrl.signal });
    clearTimeout(t);
    if (!r.ok) return null;
    const j = await r.json();
    const times = j.hourly?.time || [];
    const temps = j.hourly?.temperature_2m || [];
    if (!times.length) return null;
    const target = new Date(String(isoTs) + (String(isoTs).endsWith('Z') ? '' : 'Z')).getTime();
    let bestI = 0, bestD = Infinity;
    for (let i = 0; i < times.length; i++) {
      const d = Math.abs(new Date(times[i]).getTime() - target);
      if (d < bestD) { bestD = d; bestI = i; }
    }
    const v = temps[bestI];
    return typeof v === 'number' ? Math.round(v * 10) / 10 : null;
  } catch { return null; }
}

// Encuentra todas las pasadas de un segmento dentro de un array de trackpoints.
// Devuelve passes: [{ started_at, ended_at, time_sec, distance_m, avg_hr, max_hr, avg_speed_kmh }]
function findSegmentPasses(trackpoints, seg, { thresholdM = 25 } = {}) {
  const out = [];
  if (!trackpoints?.length || seg.start_lat == null || seg.end_lat == null) return out;
  const tps = trackpoints;
  // Distancia (m) a la MEJOR aproximación dentro de una "visita" que empieza en `from`.
  // Mide la distancia PERPENDICULAR a la línea de la ruta (proyección sobre cada tramo),
  // no al vértice más cercano: así el error de muestreo (puntos GPS espaciados) no cuenta
  // y basta una tolerancia estrecha (~camino real), como en Strava/Komoot.
  const bestApproach = (target, from) => {
    let idx = -1, bestD = Infinity, entered = false;
    for (let k = from; k < tps.length; k++) {
      let d = distMeters(tps[k].lat, tps[k].lng, target[0], target[1]);
      if (k > from) {
        const de = segDistMeters(target[0], target[1], tps[k-1].lat, tps[k-1].lng, tps[k].lat, tps[k].lng);
        if (de < d) d = de;
      }
      if (d <= thresholdM) { entered = true; if (d < bestD) { bestD = d; idx = k; } }
      else if (entered) break; // entramos y ya nos alejamos → fin de esta visita
    }
    return idx;
  };
  let i = 0;
  while (i < tps.length) {
    const idxStart = bestApproach([seg.start_lat, seg.start_lng], i);
    if (idxStart === -1) break;
    const idxEnd = bestApproach([seg.end_lat, seg.end_lng], idxStart + 3);
    if (idxEnd === -1) break;
    const slice = tps.slice(idxStart, idxEnd + 1);
    const tsZ = (t) => new Date(t + (String(t).endsWith('Z') ? '' : 'Z')).getTime();
    const time_sec = Math.round((tsZ(slice[slice.length-1].ts) - tsZ(slice[0].ts)) / 1000);
    let distM = 0;
    for (let k = 1; k < slice.length; k++) {
      distM += distMeters(slice[k-1].lat, slice[k-1].lng, slice[k].lat, slice[k].lng);
    }
    const hrs = slice.map((p) => p.heart_rate).filter((x) => x != null && x > 0);
    const speeds = slice.map((p) => p.speed_kmh).filter((x) => x != null && x >= 0);
    const avg_hr = hrs.length ? Math.round(hrs.reduce((a,b) => a+b, 0) / hrs.length) : null;
    const max_hr = hrs.length ? Math.max(...hrs) : null;
    // Media sobre la distancia CANÓNICA del tramo (misma para todas las pasadas) para
    // que el ranking por tiempo sea coherente con la media: mejor tiempo ⇒ mejor media.
    // (Usar la distancia medida de cada pasada la hace variar con el ruido GPS.)
    const avgDistM = seg.distance_m || distM;
    const avg_speed_kmh = time_sec > 0 ? Math.round((avgDistM / 1000) / (time_sec / 3600) * 10) / 10 : null;
    const max_speed_kmh = speeds.length ? Math.round(Math.max(...speeds) * 10) / 10 : null;
    out.push({
      started_at: slice[0].ts, ended_at: slice[slice.length-1].ts,
      time_sec, distance_m: Math.round(distM),
      avg_hr, max_hr, avg_speed_kmh, max_speed_kmh,
    });
    i = idxEnd + 1;
  }
  return out;
}
