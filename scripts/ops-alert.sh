#!/bin/sh
# BE-74: shell skriptlardan ogohlantirish — health-monitor.mjs bilan bir xil payload va kanal.
#   sh scripts/ops-alert.sh <status> <matn>
# ALERT_WEBHOOK_URL muhitdan, bo'lmasa .env.production dan (APP_ENV_FILE). Yetkazilmasa — chiqish kodi 1.
set -eu

status=${1:?status kerak}
detail=${2:-}
url=${ALERT_WEBHOOK_URL:-}
env_file=${APP_ENV_FILE:-.env.production}
if [ -z "$url" ] && [ -f "$env_file" ]; then
  # compose kabi: qator oxiridagi izoh va qo'shtirnoqlar qiymatga kirmaydi
  url=$(sed -n 's/^ALERT_WEBHOOK_URL=//p' "$env_file" | tail -n 1 |
    tr -d "\"'\r" | sed -e 's/[[:space:]]#.*$//' -e 's/[[:space:]]*$//')
fi

# JSON satri: boshqaruv belgilari bo'sh joyga, \ va " ekranlanadi
json() { printf '%s' "$1" | tr '\001-\037' ' ' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }
payload=$(printf '{"service":"elchi-marketplace","status":"%s","detail":"%s","timestamp":"%s"}' \
  "$(json "$status")" "$(json "$(hostname): $detail")" "$(date -u +%Y-%m-%dT%H:%M:%SZ)")
# Avval yuborish, keyin log: SSH uzilgan bo'lsa stderr yopiq — log yozish xabarni to'xtatib qo'ymasin.
log() { printf '%s\n' "$1" >&2 || true; }

if [ -z "$url" ]; then
  log "OGOHLANTIRISH: ALERT_WEBHOOK_URL yo‘q — xabar yuborilmadi: $payload"
  exit 1
fi
# manzil stdin orqali: ichida token bo'lishi mumkin, `ps` da ko'rinmasin
code=0
printf 'url = "%s"\n' "$url" |
  curl --config - -fsS -o /dev/null --max-time 10 --retry 2 \
    -H 'content-type: application/json' --data-raw "$payload" || code=1
log "$payload"
exit "$code"
