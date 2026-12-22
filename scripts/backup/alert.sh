# shellcheck shell=sh
# BE-75: zaxira skriptlarining ogohlantirishi — monitor (health-monitor.mjs) bilan bir xil kanal va bir xil JSON:
# {service, status, detail, timestamp} → ALERT_WEBHOOK_URL. Konteynersiz (curl): Docker yoki image yiqilganda ham ketadi.
#   ops_alert <status> <matn>
ops_alert() {
  # JSON uchun: qo'shtirnoq va teskari chiziq himoyalanadi, boshqaruv belgilari (yangi qator ham) — bo'shliq
  alert_detail=$(printf '%s' "$2" | tr '\000-\037' ' ' | sed 's/\\/\\\\/g; s/"/\\"/g')
  alert_payload=$(printf '{"service":"elchi-marketplace","status":"%s","detail":"%s","timestamp":"%s"}' \
    "$1" "$alert_detail" "$(date -u +%Y-%m-%dT%H:%M:%SZ)")
  printf '%s\n' "$alert_payload" >&2
  if [ -z "${ALERT_WEBHOOK_URL:-}" ]; then
    printf 'OGOHLANTIRISH: ALERT_WEBHOOK_URL yo‘q — kanalga yuborilmadi\n' >&2
    return 1
  fi
  # manzil (ichida token bo'lishi mumkin) jarayonlar ro'yxatida ko'rinmasin — curl uni stdin dan o'qiydi
  if ! printf 'url = "%s"\n' "$ALERT_WEBHOOK_URL" |
    curl --config - --fail --silent --show-error --max-time 10 --retry 3 --output /dev/null \
      --header 'content-type: application/json' --data-binary "$alert_payload"; then
    printf 'XATO: ogohlantirish kanalga yetkazilmadi (%s)\n' "$1" >&2
    return 1
  fi
}
