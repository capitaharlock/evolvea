-- ============================================================
-- Migración: cuentas invitado (M8). Enfoque seguro sin recrear users
-- (recrear chocaba con la FK de sessions → users). Solo añade is_guest.
-- Los invitados se crean con email/password PLACEHOLDER (NOT NULL se mantiene);
-- nunca hacen login con ellos. Al "claim" se sustituyen por los reales.
-- Aplica:
--   wrangler d1 execute rjj-trainer --remote --file=d1/migrations/2026-06-05-guest-accounts.sql
-- ============================================================
ALTER TABLE users ADD COLUMN is_guest INTEGER DEFAULT 0;
