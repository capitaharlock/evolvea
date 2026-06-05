-- ============================================================
-- Migración: cuentas invitado (M8). Recrea users para:
--   - permitir email/password NULL (invitados anónimos)
--   - añadir columna is_guest
-- users solo tiene al owner (id=1) → recreate trivial. Preserva id=1 como is_guest=0.
-- Aplica:
--   wrangler d1 execute rjj-trainer --remote --file=d1/migrations/2026-06-05-guest-accounts.sql
-- ============================================================
ALTER TABLE users RENAME TO users_old;
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE,
  display_name TEXT,
  password_hash TEXT,
  is_guest INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  last_login_at TEXT
);
INSERT INTO users (id, email, display_name, password_hash, is_guest, created_at, last_login_at)
SELECT id, email, display_name, password_hash, 0, created_at, last_login_at FROM users_old;
DROP TABLE users_old;
