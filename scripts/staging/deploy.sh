#!/bin/sh
# BE-129: staging stackni yangilash. Serverda, staging katalogida (/srv/marketplace-staging) yuradi:
# .github/workflows/deploy-staging.yml yoki qo'lda `sh scripts/staging/deploy.sh`.
#
# Prodga tegmaydi: loyiha nomi va compose fayli shu yerda qat'iy, prod katalogida ishga tushsa — to'xtaydi,
# tozalash faqat staging image'lariga.
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$root"

fail() {
  printf 'Staging deploy: %s\n' "$1" >&2
  exit 1
}

# Prod katalogi belgisi — .env.production (u yerda staging fayllari ham bor: butun repo rsync bilan boradi)
[ ! -e .env.production ] || fail "$root — prod katalogi (.env.production bor), to‘xtatildi"

# Muhitdan kelgan qiymatlar loyiha yoki faylni almashtirib qo'ymasin
unset COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_ENV_FILES
sh scripts/staging/validate-env.sh .env.staging

compose() {
  docker compose -p elchi-staging --env-file .env.staging -f docker-compose.staging.yml "$@"
}

# Kirish darvozasi xato bo'lsa — ishlab turgan stackka tegmasdan to'xtaymiz
compose config --quiet
compose run --rm --no-deps -T caddy validate

compose build
compose up -d --remove-orphans
# Caddyfile, darvoza skripti va stub image ichida emas, fayl sifatida ulangan: o'zgarganini `up` sezmaydi
compose up -d --no-deps --force-recreate caddy provider-stub

ready=false
for _ in $(seq 1 "${STAGING_READY_ATTEMPTS:-36}"); do
  if compose exec -T api-gateway node -e \
    "fetch('http://127.0.0.1:3000/api/v1/health/readiness').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"; then
    ready=true
    break
  fi
  sleep 5
done
if [ "$ready" != true ]; then
  compose ps
  compose logs --tail=50
  fail 'servislar tayyor bo‘lmadi'
fi

compose run --rm --no-deps -T tools node scripts/staging/seed.mjs
compose run --rm --no-deps -T tools node scripts/staging/check-gate.mjs

docker image prune -f --filter label=uz.elchi.env=staging
compose ps
printf 'Staging yangilandi.\n'
