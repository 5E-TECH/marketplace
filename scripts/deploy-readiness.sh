#!/bin/sh
# Prod deploy: hamma servis tayyor bo'lguncha kutadi (ci.yml, `deploy-production`). Serverda qo'lda ham yuradi:
#   cd /srv/marketplace && sh scripts/deploy-readiness.sh
# DEPLOY_READY_TIMEOUT soniyada (sukut 300 [taklif]) tayyor bo'lmasa — chiqish kodi 1 va qaysi servis ekani.
# Faqat nom va holat chiqadi, servis logi emas: repo ochiq, GitHub Actions logini hamma o'qiydi.
set -eu

limit=${DEPLOY_READY_TIMEOUT:-300}
case "$limit" in
  ''|*[!0-9]*|0) printf 'DEPLOY_READY_TIMEOUT musbat butun son bo‘lishi kerak\n' >&2; exit 2 ;;
esac
compose() { # stderr ham chiqmaydi: docker va rabbitmqctl xatosida sozlama tafsiloti bo'lishi mumkin
  timeout 30 docker compose --env-file .env.production -f docker-compose.prod.yml "$@" < /dev/null 2> /dev/null
}

# Servis javob bermasa gateway uni 10 s kutadi (RPC_TIMEOUT_MS) — so'rov muddati undan uzunroq
probe="fetch('http://127.0.0.1:3000/api/v1/health/readiness', { signal: AbortSignal.timeout(15000) })
  .then((r) => { console.log('HTTP ' + r.status); process.exit(r.ok ? 0 : 1); })
  .catch((e) => { console.log(e.name === 'TimeoutError' ? 'javob yo‘q (15 s)' : 'gateway ulanmadi'); process.exit(1); })"
silent=''
not_ready() {
  silent=1
  printf 'TAYYOR EMAS: %s — %s\n' "$1" "$2"
}
start=$(date +%s)
while :; do
  if result=$(compose exec -T api-gateway node -e "$probe"); then
    printf 'Hamma servis tayyor (%s s).\n' "$(($(date +%s) - start))"
    exit 0
  fi
  waited=$(($(date +%s) - start))
  printf 'Hali tayyor emas (%s s): %s\n' "$waited" "${result:-konteyner javob bermadi}"
  if [ "$waited" -ge "$limit" ]; then break; fi
  sleep 5
done

printf 'XATO: %s s ichida hamma servis tayyor bo‘lmadi.\n' "$limit"
case "$result" in
  'HTTP '* | 'javob yo‘q'*) ;; # gateway ishlayapti, muammo orqasidagi servisda
  *) not_ready api-gateway 'konteyneri ishlamayapti yoki ulanish qabul qilmayapti' ;;
esac
# `readiness` javobida servis nomi yo'q — navbatini tinglamayotgan servisni RabbitMQ aytadi (NAVBATCHI, `firing`)
queues=$(compose exec -T rabbitmq rabbitmqctl -q list_queues name messages consumers) || queues=''
if [ -z "$queues" ]; then
  not_ready rabbitmq 'navbatlar ro‘yxati olinmadi'
else
  for service in $(compose config --services | sort); do
    case "$service" in
      elchi-integration) queue=integration_queue_v2 ;;
      *-service) queue=${service%-service}_queue_v2 ;;
      *) continue ;;
    esac
    consumers=$(printf '%s\n' "$queues" | awk -v queue="$queue" '$1 == queue { print $3 }')
    if [ "${consumers:-0}" -eq 0 ]; then not_ready "$service" 'navbatini hech kim tinglamayapti'; fi
  done
  if [ -z "$silent" ]; then
    printf 'Hamma servis navbatini tinglayapti: bazaga ulana olmayotgani yoki osilib qolgani bor. Kutayotgan xabarlar:\n'
    printf '%s\n' "$queues" | awk '$1 ~ /_queue_v2$/ && $2 > 0 { print "  " $1 ": " $2 }'
  fi
fi
compose ps -a || true
printf 'Sababi serverda: docker compose --env-file .env.production -f docker-compose.prod.yml logs --tail 100 <servis>\n'
printf 'Yangi versiya ishlab turibdi, deploy uni o‘zi qaytarmaydi — docs/runbooks/NAVBATCHI.md (`firing`, 4.8).\n'
exit 1
