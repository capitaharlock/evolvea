-- ============================================================
-- Migración multiusuario (M1+M2) para una BD existente mono-usuario.
-- Aplica con:
--   wrangler d1 execute rjj-trainer --remote --file=d1/migrations/2026-06-04-multiuser.sql
--
-- Estrategia: crear users/sessions, sembrar el usuario legado id=1, añadir
-- user_id a todas las tablas de datos y atribuir los datos existentes a id=1.
-- profile / gym_user_program / daily_summary se recrean (cambian PK/CHECK).
-- Idempotente en lo posible (IF NOT EXISTS / OR IGNORE).
--
-- ⚠️  AVISO: la BD de prod ha tenido ALTERs manuales (drift). Las secciones que
--     RECREAN tablas (profile, gym_user_program, daily_summary) enumeran columnas
--     explícitamente. ANTES de ejecutar en prod, verifica que no haya columnas
--     extra que se perderían:
--       wrangler d1 execute rjj-trainer --remote --command "PRAGMA table_info(profile)"
--       wrangler d1 execute rjj-trainer --remote --command "PRAGMA table_info(gym_user_program)"
--     Si aparece alguna columna no listada abajo, añádela al CREATE + INSERT antes de correr.
-- ============================================================

-- 1. AUTH ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  display_name TEXT,
  password_hash TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at);

-- Usuario legado id=1. password_hash 'disabled' = no se puede hacer login con
-- password hasta que el operador le ponga una (sigue funcionando vía ACCESS_TOKEN).
INSERT OR IGNORE INTO users (id, email, display_name, password_hash)
VALUES (1, 'legacy@local', 'crack', 'disabled');

-- 2. Tablas simples: ADD COLUMN user_id + backfill a 1 -------------------
ALTER TABLE meals                   ADD COLUMN user_id INTEGER;
ALTER TABLE workouts                ADD COLUMN user_id INTEGER;
ALTER TABLE body_log                ADD COLUMN user_id INTEGER;
ALTER TABLE coach_messages          ADD COLUMN user_id INTEGER;
ALTER TABLE gym_session             ADD COLUMN user_id INTEGER;
ALTER TABLE gym_set                 ADD COLUMN user_id INTEGER;
ALTER TABLE gym_event               ADD COLUMN user_id INTEGER;
ALTER TABLE nutrition_evaluation    ADD COLUMN user_id INTEGER;
ALTER TABLE cycling_session         ADD COLUMN user_id INTEGER;
ALTER TABLE cycling_trackpoint      ADD COLUMN user_id INTEGER;
ALTER TABLE cycling_segment         ADD COLUMN user_id INTEGER;
ALTER TABLE cycling_segment_attempt ADD COLUMN user_id INTEGER;
ALTER TABLE gym_program_version     ADD COLUMN user_id INTEGER;

UPDATE meals                   SET user_id = 1 WHERE user_id IS NULL;
UPDATE workouts                SET user_id = 1 WHERE user_id IS NULL;
UPDATE body_log                SET user_id = 1 WHERE user_id IS NULL;
UPDATE coach_messages          SET user_id = 1 WHERE user_id IS NULL;
UPDATE gym_session             SET user_id = 1 WHERE user_id IS NULL;
UPDATE gym_set                 SET user_id = 1 WHERE user_id IS NULL;
UPDATE gym_event               SET user_id = 1 WHERE user_id IS NULL;
UPDATE nutrition_evaluation    SET user_id = 1 WHERE user_id IS NULL;
UPDATE cycling_session         SET user_id = 1 WHERE user_id IS NULL;
UPDATE cycling_trackpoint      SET user_id = 1 WHERE user_id IS NULL;
UPDATE cycling_segment         SET user_id = 1 WHERE user_id IS NULL;
UPDATE cycling_segment_attempt SET user_id = 1 WHERE user_id IS NULL;
UPDATE gym_program_version     SET user_id = 1 WHERE user_id IS NULL;

CREATE INDEX IF NOT EXISTS meals_user_idx          ON meals (user_id, eaten_at DESC);
CREATE INDEX IF NOT EXISTS workouts_user_idx       ON workouts (user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS body_log_user_idx       ON body_log (user_id, measured_at DESC);
CREATE INDEX IF NOT EXISTS coach_messages_user_idx ON coach_messages (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS gym_session_user_idx    ON gym_session (user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_cycling_session_user ON cycling_session (user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_cycling_segment_user ON cycling_segment (user_id);
-- workouts: prod tiene UNIQUE(garmin_id) global. insertWorkout usa
-- ON CONFLICT(user_id, garmin_id) → necesita este índice único compuesto.
CREATE UNIQUE INDEX IF NOT EXISTS workouts_user_garmin_idx ON workouts (user_id, garmin_id);

-- 3. profile: recrear (quita CHECK(id=1), añade user_id UNIQUE) -----------
ALTER TABLE profile RENAME TO profile_old;
CREATE TABLE profile (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER UNIQUE REFERENCES users(id),
  display_name TEXT DEFAULT 'crack',
  weight_kg REAL, height_cm REAL, body_fat_pct REAL, age INTEGER,
  target_calories INTEGER, target_protein_g INTEGER, target_carbs_g INTEGER, target_fat_g INTEGER,
  surplus_pct REAL DEFAULT 15, protein_per_kg REAL DEFAULT 2.0,
  goal TEXT DEFAULT 'gain', target_weight_kg REAL,
  llm_provider TEXT DEFAULT 'openrouter', llm_model TEXT DEFAULT 'anthropic/claude-sonnet-4.6', llm_api_key TEXT,
  nutrition_provider TEXT DEFAULT 'openrouter', nutrition_model TEXT DEFAULT 'deepseek/deepseek-chat', nutrition_api_key TEXT,
  vision_provider TEXT, vision_model TEXT, current_version_id INTEGER,
  checkin_start_hour INTEGER DEFAULT 8, checkin_end_hour INTEGER DEFAULT 23, checkin_interval_min INTEGER DEFAULT 45,
  notifications_enabled INTEGER DEFAULT 1, timezone TEXT DEFAULT 'Europe/Madrid',
  push_subscription TEXT, gym_equipment TEXT, gym_preferences TEXT,
  garmin_email_enc TEXT, garmin_password_enc TEXT,
  garmin_oauth1_token TEXT, garmin_oauth1_secret TEXT,
  garmin_oauth2_token TEXT, garmin_oauth2_refresh_token TEXT, garmin_oauth2_expires_at TEXT,
  garmin_last_sync_at TEXT, garmin_last_error TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);
-- Copia la fila legada (id=1) como profile del usuario 1.
-- Lista de columnas = exactamente las que existen en la BD de prod (verificadas
-- contra el backup): prod tiene vision_model + garmin_oauth1/2_* pero NO
-- vision_provider ni current_version_id (esos quedan NULL en la tabla nueva).
INSERT INTO profile (user_id, display_name, weight_kg, height_cm, body_fat_pct, age,
  target_calories, target_protein_g, target_carbs_g, target_fat_g, surplus_pct, protein_per_kg,
  llm_provider, llm_model, llm_api_key, nutrition_provider, nutrition_model, nutrition_api_key,
  checkin_start_hour, checkin_end_hour, checkin_interval_min, notifications_enabled,
  timezone, push_subscription, garmin_email_enc, garmin_password_enc,
  garmin_last_sync_at, garmin_last_error, updated_at,
  vision_model, garmin_oauth1_token, garmin_oauth1_secret, garmin_oauth2_token,
  garmin_oauth2_expires_at, garmin_oauth2_refresh_token, gym_equipment, gym_preferences,
  goal, target_weight_kg)
SELECT 1, display_name, weight_kg, height_cm, body_fat_pct, age,
  target_calories, target_protein_g, target_carbs_g, target_fat_g, surplus_pct, protein_per_kg,
  llm_provider, llm_model, llm_api_key, nutrition_provider, nutrition_model, nutrition_api_key,
  checkin_start_hour, checkin_end_hour, checkin_interval_min, notifications_enabled,
  timezone, push_subscription, garmin_email_enc, garmin_password_enc,
  garmin_last_sync_at, garmin_last_error, updated_at,
  vision_model, garmin_oauth1_token, garmin_oauth1_secret, garmin_oauth2_token,
  garmin_oauth2_expires_at, garmin_oauth2_refresh_token, gym_equipment, gym_preferences,
  goal, target_weight_kg
FROM profile_old WHERE id = 1;
DROP TABLE profile_old;

-- 4. gym_user_program: recrear (quita CHECK(id=1), añade user_id UNIQUE) --
ALTER TABLE gym_user_program RENAME TO gym_user_program_old;
CREATE TABLE gym_user_program (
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
INSERT INTO gym_user_program (user_id, program_key, started_at, current_day_index, current_version_id, equipment_text, customized_json, profile_snapshot)
SELECT 1, program_key, started_at, current_day_index, current_version_id, equipment_text, customized_json, profile_snapshot
FROM gym_user_program_old WHERE id = 1;
DROP TABLE gym_user_program_old;

-- 5. daily_summary: recrear (PK date → PK (user_id, date)) ----------------
ALTER TABLE daily_summary RENAME TO daily_summary_old;
CREATE TABLE daily_summary (
  user_id INTEGER NOT NULL REFERENCES users(id),
  date TEXT NOT NULL,
  steps INTEGER, calories_burned REAL, resting_hr INTEGER, avg_hr INTEGER,
  sleep_minutes INTEGER, sleep_quality TEXT, intensity_minutes INTEGER, raw TEXT,
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, date)
);
INSERT INTO daily_summary (user_id, date, steps, calories_burned, resting_hr, avg_hr, sleep_minutes, sleep_quality, intensity_minutes, raw, updated_at)
SELECT 1, date, steps, calories_burned, resting_hr, avg_hr, sleep_minutes, sleep_quality, intensity_minutes, raw, updated_at
FROM daily_summary_old;
DROP TABLE daily_summary_old;

-- 6. pt_plan: es una caché regenerable (la rehace el LLM). Si existía con
--    PK=date global, se descarta y se recrea por usuario. No se pierde nada real.
DROP TABLE IF EXISTS pt_plan;
CREATE TABLE pt_plan (
  user_id INTEGER NOT NULL REFERENCES users(id),
  date TEXT NOT NULL, type TEXT, day_key TEXT, reason TEXT,
  generated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, date)
);
