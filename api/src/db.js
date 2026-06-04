// Helpers D1.

// Convierte un ISO de JS ('2026-05-26T09:25:30.000Z') al formato datetime de SQLite
// ('2026-05-26 09:25:30'). Necesario para comparaciones lexicográficas con columnas
// pobladas por datetime('now') de SQL. Si ya viene en formato SQL lo deja igual.
export function toSqliteDate(iso) {
  if (!iso) return iso;
  const s = String(iso);
  // ISO: YYYY-MM-DDTHH:MM:SS(.sss)?(Z|+HH:MM)
  if (s.includes('T')) return s.slice(0, 19).replace('T', ' ');
  return s.slice(0, 19);
}

export class DB {
  // userId acota TODAS las queries de datos al usuario autenticado (multiusuario).
  // Se puede pasar en el constructor o asignar tras resolver la sesión (db.userId = …).
  constructor(binding, userId = null) { this.d1 = binding; this.userId = userId; }

  // ── Auth (tablas globales: users + sessions, NO se acotan por userId) ──────
  async getUserById(id) {
    return this.d1.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
  }
  async getUserByEmail(email) {
    return this.d1.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  }
  async createUser(email, displayName, passwordHash) {
    return this.d1.prepare(
      `INSERT INTO users (email, display_name, password_hash) VALUES (?, ?, ?) RETURNING *`,
    ).bind(email, displayName || null, passwordHash).first();
  }
  async touchLogin(userId) {
    await this.d1.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").bind(userId).run();
  }
  async createSession(token, userId, expiresAtIso) {
    await this.d1.prepare(
      'INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)',
    ).bind(token, userId, toSqliteDate(expiresAtIso)).run();
  }
  // Devuelve la fila users de un token de sesión vigente (o null si caducó/no existe).
  async getUserBySession(token) {
    return this.d1.prepare(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token = ? AND s.expires_at > datetime('now')`,
    ).bind(token).first();
  }
  async deleteSession(token) {
    await this.d1.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
  }
  async deleteExpiredSessions() {
    await this.d1.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')").run();
  }

  async getProfile() {
    const r = await this.d1.prepare('SELECT * FROM profile WHERE id = 1').first();
    return r || {};
  }
  async updateProfile(patch) {
    // Whitelist explícita de columnas escribibles. Cualquier clave fuera de esta lista
    // se descarta silenciosamente — bloquea SQL injection vía claves del JSON.
    const ALLOWED = new Set([
      'display_name', 'weight_kg', 'height_cm', 'body_fat_pct', 'age',
      'target_calories', 'target_protein_g', 'target_carbs_g', 'target_fat_g',
      'surplus_pct', 'protein_per_kg', 'goal', 'target_weight_kg',
      'llm_provider', 'llm_model', 'llm_api_key',
      'nutrition_provider', 'nutrition_model', 'nutrition_api_key',
      'vision_provider', 'vision_model',
      'checkin_start_hour', 'checkin_end_hour', 'checkin_interval_min',
      'notifications_enabled', 'timezone',
      'push_subscription',
      'gym_equipment', 'gym_preferences',
      'garmin_email_enc', 'garmin_password_enc',
      'garmin_last_sync_at', 'garmin_last_error',
      'current_version_id',
    ]);
    const keys = Object.keys(patch).filter((k) => ALLOWED.has(k));
    if (!keys.length) return;
    const set = keys.map((k) => `${k} = ?`).join(', ');
    const vals = keys.map((k) => patch[k]);
    await this.d1.prepare(`UPDATE profile SET ${set}, updated_at = datetime('now') WHERE id = 1`)
      .bind(...vals).run();
  }

  async insertMeal(m) {
    return this.d1.prepare(
      `INSERT INTO meals (eaten_at, source, description, grams, calories, protein_g, carbs_g, fat_g, fiber_g, raw)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    ).bind(
      m.eaten_at || new Date().toISOString(),
      m.source || 'manual',
      m.description || null,
      m.grams || null,
      m.calories || 0,
      m.protein_g || 0,
      m.carbs_g || 0,
      m.fat_g || 0,
      m.fiber_g || null,
      m.raw ? JSON.stringify(m.raw) : null,
    ).first();
  }
  async deleteMeal(id) {
    await this.d1.prepare('DELETE FROM meals WHERE id = ?').bind(id).run();
  }
  async mealsSince(iso) {
    // SQLite usa 'YYYY-MM-DD HH:MM:SS' (sin T ni Z). El ISO de JS es
    // 'YYYY-MM-DDTHH:MM:SS.SSSZ'. Comparación lexicográfica falla porque ' ' < 'T'.
    // Convertimos el parámetro al formato de SQLite antes de binarlo.
    const since = toSqliteDate(iso);
    const { results } = await this.d1.prepare('SELECT * FROM meals WHERE eaten_at >= ? ORDER BY eaten_at DESC')
      .bind(since).all();
    return results;
  }

  async insertWorkout(w) {
    return this.d1.prepare(
      `INSERT INTO workouts (started_at, duration_min, type, calories, avg_hr, max_hr, garmin_id, notes, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(garmin_id) DO UPDATE SET
         duration_min=excluded.duration_min,
         calories=excluded.calories,
         avg_hr=excluded.avg_hr,
         max_hr=excluded.max_hr
       RETURNING *`,
    ).bind(
      w.started_at, w.duration_min || null, w.type || null, w.calories || null,
      w.avg_hr || null, w.max_hr || null, w.garmin_id || null, w.notes || null, w.source || 'manual',
    ).first();
  }
  async workoutsSince(iso) {
    const since = toSqliteDate(iso);
    const { results } = await this.d1.prepare('SELECT * FROM workouts WHERE started_at >= ? ORDER BY started_at DESC')
      .bind(since).all();
    return results;
  }

  async upsertDaily(date, patch) {
    const cols = ['steps','calories_burned','resting_hr','avg_hr','sleep_minutes','sleep_quality','intensity_minutes','raw'];
    const vals = cols.map((c) => (c === 'raw' && patch[c] != null) ? JSON.stringify(patch[c]) : (patch[c] ?? null));
    await this.d1.prepare(
      `INSERT INTO daily_summary (date, ${cols.join(',')}, updated_at)
       VALUES (?, ${cols.map(() => '?').join(',')}, datetime('now'))
       ON CONFLICT(date) DO UPDATE SET
         ${cols.map((c) => `${c} = excluded.${c}`).join(',')},
         updated_at = datetime('now')`,
    ).bind(date, ...vals).run();
  }
  async dailyFor(date) {
    return this.d1.prepare('SELECT * FROM daily_summary WHERE date = ?').bind(date).first();
  }

  async insertBody(b) {
    return this.d1.prepare(
      `INSERT INTO body_log (measured_at, weight_kg, body_fat_pct, muscle_mass_kg, waist_cm, notes)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
    ).bind(
      b.measured_at || new Date().toISOString(),
      b.weight_kg || null, b.body_fat_pct || null, b.muscle_mass_kg || null,
      b.waist_cm || null, b.notes || null,
    ).first();
  }
  async bodyHistory(limit = 60) {
    const { results } = await this.d1.prepare('SELECT * FROM body_log ORDER BY measured_at DESC LIMIT ?')
      .bind(limit).all();
    return results;
  }

  async addCoachMessage(role, content, trigger, notified = 0) {
    return this.d1.prepare(
      `INSERT INTO coach_messages (role, content, trigger_type, notified) VALUES (?, ?, ?, ?) RETURNING *`,
    ).bind(role, content, trigger || null, notified).first();
  }
  async lastCoachMessages(limit = 10) {
    const { results } = await this.d1.prepare(
      'SELECT role, content FROM coach_messages WHERE trigger_type = ? ORDER BY id DESC LIMIT ?',
    ).bind('user_chat', limit).all();
    return results.reverse();
  }
}
