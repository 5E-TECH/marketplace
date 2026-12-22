#!/bin/sh
# BE-129: staging stackni yangilash. Serverda, staging katalogida (/srv/marketplace-staging) yuradi:
# .github/workflows/deploy-staging.yml yoki qo'lda `sh scripts/staging/deploy.sh`.
#
# Prodga tegmaydi: loyiha, compose fayli va muhit compose.sh da qat'iy, prod katalogida ishga tushsa — to'xtaydi,
# tozalash faqat staging image'lariga.
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$root"

fail() {
  printf 'Staging deploy: %s\n' "$1" >&2
  exit 1
}
compose() {
  sh scripts/staging/compose.sh "$@"
}

[ ! -e .env.production ] || fail "$root — prod katalogi (.env.production bor), to‘xtatildi"
sh scripts/staging/validate-env.sh .env.staging

# Kirish darvozasi xato bo'lsa — ishlab turgan stackka tegmasdan to'xtaymiz
compose config --quiet
compose run --rm --no-deps -T caddy validate

compose build

# TC4: servislar bazaga tegishidan oldin. Begona ma'lumot (prod nusxasi) topilsa — staging to'liq to'xtatiladi: servislar
# uni qayta ishlamasin (postback, SMS) va u ochiq turmasin. Kod 3 — faqat shu holat.
code=0
compose run --rm -T tools node scripts/staging/seed.mjs --check || code=$?
if [ "$code" -eq 3 ]; then
  compose stop
  fail 'bazada begona ma’lumot bor — staging to‘xtatildi'
fi
[ "$code" -eq 0 ] || fail 'baza tekshiruvi bajarilmadi'

up_failed() {
  compose ps
  compose logs --tail=50
  fail 'servislar tayyor bo‘lmadi'
}
compose up -d --remove-orphans || up_failed
# Caddyfile, darvoza skripti va stub image ichida emas, fayl sifatida ulangan: o'zgarganini `up` sezmaydi
compose up -d --no-deps --force-recreate caddy provider-stub || up_failed

ready=false
for _ in $(seq 1 "${STAGING_READY_ATTEMPTS:-36}"); do
  if compose exec -T api-gateway node -e \
    "fetch('http://127.0.0.1:3000/api/v1/health/readiness').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"; then
    ready=true
    break
  fi
  sleep 5
done
[ "$ready" = true ] || up_failed

compose run --rm --no-deps -T tools node scripts/staging/seed.mjs
compose run --rm --no-deps -T tools node scripts/staging/check-gate.mjs

docker image prune -f --filter label=uz.elchi.env=staging
compose ps
printf 'Staging yangilandi.\n'
