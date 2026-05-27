#!/usr/bin/env bash
# Sube los valores de .dev.vars como secrets del Worker de producción.
# Requiere: wrangler login (ya hecho) + .dev.vars relleno.
set -euo pipefail
cd "$(dirname "$0")"

if [[ ! -f .dev.vars ]]; then
  echo "Falta .dev.vars"; exit 1
fi

while IFS='=' read -r key val; do
  [[ -z "$key" || "$key" =~ ^# ]] && continue
  val="${val%\"}"; val="${val#\"}"
  if [[ -z "$val" || "$val" == *"YOUR_"* || "$val" == *"example.com"* ]]; then
    echo "⚠  $key vacío o placeholder, lo salto"
    continue
  fi
  echo "→ $key"
  printf '%s' "$val" | npx wrangler secret put "$key"
done < .dev.vars

echo "✅ Secrets subidos."
