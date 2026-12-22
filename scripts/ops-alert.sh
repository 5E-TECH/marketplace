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
  # qo'shtirnoqlar hisobga olinmaydi (compose ularni olib tashlaydi)
  url=$(sed -n 's/^ALERT_WEBHOOK_URL=//p' "$env_file" | tail -n 1 | tr -d "\"'\r")
fi

# JSON satri: boshqaruv belgilari bo'sh joyga, \ va " ekranlanadi
json() { printf '%s' "$1" | tr '\001-\037' ' ' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }
payload=$(printf '{"service":"elchi-marketplace","status":"%s","detail":"%s","timestamp":"%s"}' \
  "$(json "$status")" "$(json "$(hostname): $detail")" "$(date -u +%Y-%m-%dT%H:%M:%SZ)")
printf '%s\n' "$payload" >&2

if [ -z "$url" ]; then
  printf 'OGOHLANTIRISH: ALERT_WEBHOOK_URL yo‘q — xabar yuborilmadi\n' >&2
  exit 1
fi
# manzil stdin orqali: ichida token bo'lishi mumkin, `ps` da ko'rinmasin
printf 'url = "%s"\n' "$url" |
  curl --config - -fsS -o /dev/null --max-time 10 --retry 2 \
    -H 'content-type: application/json' --data-raw "$payload"
