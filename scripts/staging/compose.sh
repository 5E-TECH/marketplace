#!/bin/sh
# BE-129: staging uchun `docker compose` — loyiha, fayl va env qat'iy. Deploy ham, qo'lda buyruqlar ham shu orqali:
#   sh scripts/staging/compose.sh ps
#   sh scripts/staging/compose.sh run --rm --no-deps tools node scripts/staging/qa01-chain.mjs
#
# Terminaldagi o'zgaruvchi --env-file dan ustun turadi: .env.production `source` qilingan terminalda staging prod tunnel
# tokeni yoki portini olardi. Shuning uchun muhit tozalanadi, faqat Docker ishlashi uchun keraklilari o'tadi.
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$root"
# Prod katalogi belgisi — .env.production (u yerda staging fayllari ham bor: butun repo rsync bilan boradi)
if [ -e .env.production ]; then
  printf 'Staging: %s — prod katalogi (.env.production bor), to‘xtatildi\n' "$root" >&2
  exit 1
fi

exec env -i PATH="$PATH" HOME="${HOME:-/}" ${XDG_RUNTIME_DIR:+XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR"} \
  docker compose -p elchi-staging --env-file .env.staging -f docker-compose.staging.yml "$@"
