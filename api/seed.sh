#!/usr/bin/env bash
# Siembra perfil + credenciales Garmin en el Worker desplegado.
# Uso: ./seed.sh https://rjj-trainer-api.<sub>.workers.dev
set -euo pipefail
cd "$(dirname "$0")"

API="${1:-}"
if [[ -z "$API" ]]; then
  echo "Uso: $0 <URL del worker>"; exit 1
fi

source <(grep -E '^(ACCESS_TOKEN|GARMIN_)' .dev.vars 2>/dev/null | sed 's/="/=/; s/"$//')
TOKEN="${ACCESS_TOKEN:?Falta ACCESS_TOKEN en .dev.vars}"

echo "→ profile defaults"
curl -fsSL -X POST "$API/api/profile" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "display_name": "RJJ",
    "timezone": "Europe/Madrid",
    "llm_provider": "openrouter",
    "llm_model": "anthropic/claude-sonnet-4.6",
    "nutrition_provider": "openrouter",
    "nutrition_model": "deepseek/deepseek-chat",
    "checkin_start_hour": 8,
    "checkin_end_hour": 23,
    "checkin_interval_min": 30,
    "notifications_enabled": 1,
    "surplus_pct": 15,
    "protein_per_kg": 2.0
  }' | jq -c . || true
echo

echo "→ credenciales Garmin"
curl -fsSL -X POST "$API/api/garmin/credentials" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"email": "rjj@proars.com", "password": "akapulpoX711"}' | jq -c . || true
echo

echo "✅ Seed completado. Comprueba: curl -H \"Authorization: Bearer \$TOKEN\" $API/api/profile"
