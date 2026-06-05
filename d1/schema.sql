-- Cloudflare D1 schema (SQLite). Multiusuario (M2): cada tabla de datos lleva
-- user_id. Para BD ya existentes, NO re-ejecutar este fichero: aplicar la
-- migración d1/migrations/2026-06-04-multiuser.sql (añade columnas + backfill).
-- Aplica (BD nueva) con:  wrangler d1 execute rjj-trainer --file=d1/schema.sql --remote

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- ============================================================
-- AUTH multiusuario (M1). users + sessions.
-- El usuario id=1 es el legado (datos previos a la migración multiusuario).
-- ============================================================
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,             -- invitados: placeholder guest-<uuid>@guest.local
  display_name TEXT,
  password_hash TEXT NOT NULL,            -- invitados: 'guest' (nunca usado); reales: pbkdf2$...
  is_guest INTEGER DEFAULT 0,             -- 1 = invitado anónimo (placeholder email/pw)
  created_at TEXT DEFAULT (datetime('now')),
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,                 -- token opaco base64url
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at);

-- Perfil + objetivos (1 fila por usuario)
CREATE TABLE IF NOT EXISTS profile (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER UNIQUE REFERENCES users(id),
  display_name TEXT DEFAULT 'crack',
  weight_kg REAL,
  height_cm REAL,
  body_fat_pct REAL,
  age INTEGER,
  -- Objetivos
  target_calories INTEGER,
  target_protein_g INTEGER,
  target_carbs_g INTEGER,
  target_fat_g INTEGER,
  surplus_pct REAL DEFAULT 15,
  protein_per_kg REAL DEFAULT 2.0,
  goal TEXT DEFAULT 'gain',                    -- gain|lose|maintain
  target_weight_kg REAL,
  -- Coach
  llm_provider TEXT DEFAULT 'openrouter',    -- openrouter|anthropic|openai|deepseek|google
  llm_model TEXT DEFAULT 'anthropic/claude-sonnet-4.6',
  llm_api_key TEXT,                           -- si null, Worker usa OPENROUTER_API_KEY del entorno
  nutrition_provider TEXT DEFAULT 'openrouter',
  nutrition_model TEXT DEFAULT 'deepseek/deepseek-chat',
  nutrition_api_key TEXT,                     -- si null, reusa llm_api_key o entorno
  vision_provider TEXT,
  vision_model TEXT,
  current_version_id INTEGER,                  -- versión activa del programa de gym
  checkin_start_hour INTEGER DEFAULT 8,
  checkin_end_hour INTEGER DEFAULT 23,
  checkin_interval_min INTEGER DEFAULT 45,
  notifications_enabled INTEGER DEFAULT 1,
  timezone TEXT DEFAULT 'Europe/Madrid',
  -- Push subscription (JSON)
  push_subscription TEXT,
  -- Equipamiento del gym (JSON con flags por categoría)
  gym_equipment TEXT,
  -- Preferencias libres del gym (texto que lee el LLM: estilo, ejercicios preferidos, evitar...)
  gym_preferences TEXT,
  -- Garmin (cifradas con AES-GCM) + tokens OAuth por usuario
  garmin_email_enc TEXT,
  garmin_password_enc TEXT,
  garmin_oauth1_token TEXT,
  garmin_oauth1_secret TEXT,
  garmin_oauth2_token TEXT,
  garmin_oauth2_refresh_token TEXT,
  garmin_oauth2_expires_at TEXT,
  garmin_last_sync_at TEXT,
  garmin_last_error TEXT,
  -- Auditoría
  updated_at TEXT DEFAULT (datetime('now'))
);

-- (Las filas de profile se crean al hacer signup; el usuario legado id=1 se
--  rellena en la migración multiusuario.)

CREATE TABLE IF NOT EXISTS meals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  eaten_at TEXT NOT NULL DEFAULT (datetime('now')),
  source TEXT DEFAULT 'manual',               -- manual|llm
  description TEXT,
  grams REAL,
  calories REAL,
  protein_g REAL,
  carbs_g REAL,
  fat_g REAL,
  fiber_g REAL,
  raw TEXT,                                    -- JSON respuesta LLM (ingredientes, confianza)
  health_score INTEGER,                        -- 1-5 (calidad nutricional alimento: 1=ultraprocesado, 5=integral)
  health_reason TEXT,                          -- breve justificación (≤80 chars)
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS meals_date_idx ON meals (eaten_at DESC);
CREATE INDEX IF NOT EXISTS meals_user_idx ON meals (user_id, eaten_at DESC);

CREATE TABLE IF NOT EXISTS workouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  started_at TEXT NOT NULL,
  duration_min INTEGER,
  type TEXT,
  calories REAL,
  avg_hr INTEGER,
  max_hr INTEGER,
  garmin_id TEXT,
  notes TEXT,
  source TEXT DEFAULT 'manual',
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(user_id, garmin_id)
);
CREATE INDEX IF NOT EXISTS workouts_date_idx ON workouts (started_at DESC);
CREATE INDEX IF NOT EXISTS workouts_user_idx ON workouts (user_id, started_at DESC);

-- Resumen Garmin diario (por usuario)
CREATE TABLE IF NOT EXISTS daily_summary (
  user_id INTEGER NOT NULL REFERENCES users(id),
  date TEXT NOT NULL,                          -- YYYY-MM-DD
  steps INTEGER,
  calories_burned REAL,
  resting_hr INTEGER,
  avg_hr INTEGER,
  sleep_minutes INTEGER,
  sleep_quality TEXT,
  intensity_minutes INTEGER,
  raw TEXT,
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, date)
);

-- Histórico de peso / grasa / medidas (manual)
CREATE TABLE IF NOT EXISTS body_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  measured_at TEXT NOT NULL DEFAULT (datetime('now')),
  weight_kg REAL,
  body_fat_pct REAL,
  muscle_mass_kg REAL,
  waist_cm REAL,
  notes TEXT
);
CREATE INDEX IF NOT EXISTS body_log_date_idx ON body_log (measured_at DESC);
CREATE INDEX IF NOT EXISTS body_log_user_idx ON body_log (user_id, measured_at DESC);

-- Mensajes coach (chat + check-ins)
CREATE TABLE IF NOT EXISTS coach_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  role TEXT CHECK (role IN ('user','coach','system')) NOT NULL,
  content TEXT NOT NULL,
  notified INTEGER DEFAULT 0,
  trigger_type TEXT,                           -- cron|user_chat|meal|workout
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS coach_messages_idx ON coach_messages (created_at DESC);
CREATE INDEX IF NOT EXISTS coach_messages_user_idx ON coach_messages (user_id, created_at DESC);

-- Gym Coach: programa activo del usuario + sesiones + sets + eventos
CREATE TABLE IF NOT EXISTS gym_user_program (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER UNIQUE REFERENCES users(id),
  program_key TEXT NOT NULL,
  started_at TEXT DEFAULT (datetime('now')),
  current_day_index INTEGER DEFAULT 0,
  current_version_id INTEGER,
  equipment_text TEXT,
  customized_json TEXT,
  profile_snapshot TEXT
);

-- Versiones del programa de gym (snapshots json), por usuario.
CREATE TABLE IF NOT EXISTS gym_program_version (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  program_key TEXT NOT NULL,
  version INTEGER NOT NULL,
  json_snapshot TEXT,
  reason TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS gym_program_version_user_idx ON gym_program_version(user_id, program_key, version);

CREATE TABLE IF NOT EXISTS gym_session (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  program_key TEXT NOT NULL,
  day_key TEXT NOT NULL,
  day_index INTEGER,
  program_version_id INTEGER,
  garmin_activity_id TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT,
  status TEXT DEFAULT 'active',
  notes TEXT
);

CREATE TABLE IF NOT EXISTS gym_set (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  session_id INTEGER NOT NULL,
  exercise_key TEXT,
  exercise_name TEXT,
  set_index INTEGER,
  reps_target TEXT,
  reps_done INTEGER,
  weight_kg REAL,
  rir INTEGER,
  completed_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS gym_event (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  session_id INTEGER NOT NULL,
  block_index INTEGER,
  block_type TEXT,
  planned_sec INTEGER,
  actual_sec INTEGER,
  started_at TEXT,
  ended_at TEXT,
  payload TEXT
);

CREATE INDEX IF NOT EXISTS gym_session_started_idx ON gym_session(started_at DESC);
CREATE INDEX IF NOT EXISTS gym_session_user_idx ON gym_session(user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS gym_set_session_idx ON gym_set(session_id, set_index);

-- Evaluaciones nutricionales (LLM, bajo demanda)
CREATE TABLE IF NOT EXISTS nutrition_evaluation (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  evaluated_at TEXT DEFAULT (datetime('now')),
  period_start TEXT NOT NULL,                       -- YYYY-MM-DD
  period_end TEXT NOT NULL,
  score INTEGER,                                    -- 0..100
  summary TEXT,
  strengths TEXT,                                   -- JSON array de strings
  issues TEXT,                                      -- JSON array
  recommendations TEXT,                             -- JSON array de {action, why, priority}
  raw TEXT
);
CREATE INDEX IF NOT EXISTS nutrition_eval_idx ON nutrition_evaluation(evaluated_at DESC);

-- ============================================================
-- CYCLING (sesiones de bici, trackpoints GPS, segmentos)
-- ============================================================
CREATE TABLE IF NOT EXISTS cycling_session (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT,
  status TEXT DEFAULT 'active',            -- active|done|aborted
  duration_sec INTEGER,
  distance_km REAL,
  avg_speed_kmh REAL,
  max_speed_kmh REAL,
  avg_hr INTEGER,
  max_hr INTEGER,
  elevation_gain_m REAL,
  hr_zone_min INTEGER,
  hr_zone_max INTEGER,
  garmin_activity_id TEXT,
  notes TEXT,
  name TEXT,
  weather_temp_c REAL
);
CREATE INDEX IF NOT EXISTS idx_cycling_session_started ON cycling_session(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_cycling_session_user ON cycling_session(user_id, started_at DESC);

CREATE TABLE IF NOT EXISTS cycling_trackpoint (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  session_id INTEGER NOT NULL,
  ts TEXT NOT NULL,
  lat REAL,
  lng REAL,
  speed_kmh REAL,
  heart_rate INTEGER,
  distance_km REAL,
  altitude_m REAL,
  cadence INTEGER,
  power_w INTEGER,
  calories REAL,
  accuracy_m REAL,
  source TEXT DEFAULT 'gps'                -- gps|reconstructed|merged-garmin|strava
);
CREATE INDEX IF NOT EXISTS idx_cycling_trackpoint_session_ts ON cycling_trackpoint(session_id, ts);

CREATE TABLE IF NOT EXISTS cycling_segment (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  name TEXT,
  distance_m REAL,
  start_lat REAL, start_lng REAL,
  end_lat REAL, end_lng REAL,
  polyline TEXT,
  pr_time_sec INTEGER,
  pr_session_id INTEGER,
  pr_at TEXT,
  attempts INTEGER DEFAULT 0,
  source TEXT DEFAULT 'manual_post',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS cycling_segment_attempt (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  segment_id INTEGER NOT NULL,
  session_id INTEGER NOT NULL,
  started_at TEXT, ended_at TEXT,
  time_sec INTEGER,
  is_pr INTEGER DEFAULT 0,
  avg_hr INTEGER, max_hr INTEGER,
  avg_speed_kmh REAL, max_speed_kmh REAL,
  distance_m REAL
);
CREATE INDEX IF NOT EXISTS idx_cycling_segment_attempt_segment ON cycling_segment_attempt(segment_id, time_sec);
CREATE INDEX IF NOT EXISTS idx_cycling_segment_attempt_session ON cycling_segment_attempt(session_id);
CREATE INDEX IF NOT EXISTS idx_cycling_segment_user ON cycling_segment(user_id);

-- Plan PT (personal trainer): un día por usuario (antes PK=date global).
CREATE TABLE IF NOT EXISTS pt_plan (
  user_id INTEGER NOT NULL REFERENCES users(id),
  date TEXT NOT NULL,                          -- YYYY-MM-DD
  type TEXT,                                   -- gym|cycling|rest
  day_key TEXT,
  reason TEXT,
  generated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, date)
);

-- meals.status / source_text / source_image / error_msg ya añadidos vía migración:
-- ALTER TABLE meals ADD COLUMN status TEXT DEFAULT 'done';
-- ALTER TABLE meals ADD COLUMN source_text TEXT;
-- ALTER TABLE meals ADD COLUMN source_image TEXT;
-- ALTER TABLE meals ADD COLUMN error_msg TEXT;
-- v97:
-- ALTER TABLE meals ADD COLUMN health_score INTEGER;
-- ALTER TABLE meals ADD COLUMN health_reason TEXT;
-- ALTER TABLE profile ADD COLUMN goal TEXT DEFAULT 'gain';
-- ALTER TABLE profile ADD COLUMN target_weight_kg REAL;
CREATE INDEX IF NOT EXISTS idx_meals_eaten ON meals(eaten_at DESC);
