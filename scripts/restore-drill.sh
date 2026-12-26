#!/bin/sh
# BE-75 (T8 «Zaxira nusxa»: tiklash sinovi oyiga bir marta): ZAXIRA SERVERIDA oxirgi baza va MinIO nusxasidan butun tizim
# tiklanadi, ko'tariladi, readiness, test buyurtma va KYC fayli tekshiriladi, hisobot yoziladi va kanalga yuboriladi:
# `restore_drill_passed` yoki `restore_drill_firing`. Prodga ulanmaydi; tarmoq internetsiz (docker-compose.restore.yml);
# oxirida hammasi (ochiq ma'lumotli volume'lar ham) o'chiriladi. docs/BE-75-ZAXIRA.md
#
#   RESTORE_ENV_FILE=/etc/elchi-restore.env sh scripts/restore-drill.sh
#
# Sozlama (namuna: deploy/backup/restore.env.example): BACKUP_DIR, BACKUP_AGE_IDENTITY_FILE, ALERT_WEBHOOK_URL;
# ixtiyoriy MINIO_BUCKET, RESTORE_ORDER_ID, RESTORE_MAX_AGE_HOURS.
set -eu
umask 077

repo=$(cd "$(dirname "$0")/.." && pwd)
alert() { sh "$repo/scripts/ops-alert.sh" "$@"; }
app_image=elchi-marketplace:latest
project=elchi-mashq

started=$(date +%s)
work=
report=
step='sozlama'
compose() { docker compose -p "$project" -f "$work/stack.json" "$@"; }
# muvaffaqiyatli bo'lsa ham, yiqilsa ham: ochiq nusxa zaxira serverida qolmasin
remove_stack() { compose down --volumes --remove-orphans --timeout 5 >/dev/null 2>&1; }
minutes() { echo $((($(date +%s) - started + 59) / 60)); }
on_exit() {
  code=$?
  trap - EXIT
  trap '' HUP PIPE # SSH sessiyasi uzilgan bo'lsa ham tozalash va xabar bo'lsin
  if [ -n "$work" ]; then
    # servis loglari faqat stderr (journal) ga: xatolarida mijoz ma'lumoti bo'lishi mumkin, hisobot esa kartaga qo'yiladi
    if [ "$code" != 0 ] && [ -f "$work/stack.json" ]; then compose logs --no-color --tail 30 >&2 || true; fi
    if [ -f "$work/stack.json" ] && ! remove_stack; then
      printf 'XATO: mashq konteynerlari o‘chirilmadi: docker compose -p %s down --volumes\n' "$project" >> "$work/errors"
      [ "$code" != 0 ] || code=8
    fi
    cat "$work/errors" >&2
  fi
  if [ "$code" != 0 ]; then
    reason=
    if [ -n "$work" ]; then reason=$(grep '^XATO' "$work/errors" | head -n 1 | cut -c1-400 || true); fi
    summary="Oylik tiklash mashqi YIQILDI (bosqich: $step, kod $code). ${reason:-Sababi zaxira serveridagi logda.}"
    if [ -n "$report" ]; then
      {
        printf '# Tiklash mashqi — YIQILDI\n\n- Vaqt: %s\n- %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$summary"
        cat "$work/checks"
        printf -- '- To‘liq log: journalctl -u elchi-restore-drill\n'
      } > "$report"
    fi
    alert restore_drill_firing "$summary" || true
  fi
  if [ -n "$work" ]; then rm -rf "$work"; fi
  exit "$code"
}
trap on_exit EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 141' PIPE
trap 'exit 143' TERM

if [ -n "${RESTORE_ENV_FILE:-}" ]; then
  set -a
  . "$RESTORE_ENV_FILE"
  set +a
fi
work=$(mktemp -d)
: > "$work/errors"
: > "$work/checks"
fail() {
  printf 'XATO: %s\n' "$1" >> "$work/errors"
  exit 1
}
check() { printf -- '- %s\n' "$1" >> "$work/checks"; }

[ -d "${BACKUP_DIR:-}" ] || fail 'BACKUP_DIR — zaxira nusxalari katalogi (prod BACKUP_REMOTE dagi) topilmadi'
backups=$(cd "$BACKUP_DIR" && pwd -P)
max_age=${RESTORE_MAX_AGE_HOURS:-48}
case "$max_age" in ''|*[!0-9]*|0) fail 'RESTORE_MAX_AGE_HOURS musbat butun son bo‘lishi kerak' ;; esac
mkdir -p "$backups/mashq"
report="$backups/mashq/$(date -u +%Y-%m-%dT%H%M%SZ).md"

exec 9> "$backups/mashq/lock"
flock -n 9 || fail 'boshqa mashq hali tugamagan'
[ -n "${BACKUP_AGE_IDENTITY_FILE:-}" ] && [ -r "$BACKUP_AGE_IDENTITY_FILE" ] ||
  fail 'yopiq kalit qo‘yilmagan (BACKUP_AGE_IDENTITY_FILE) — kalitni qo‘yib, mashqni qo‘lda yurgizing: docs/BE-75-ZAXIRA.md'
identity=$(cd "$(dirname "$BACKUP_AGE_IDENTITY_FILE")" && pwd -P)/$(basename "$BACKUP_AGE_IDENTITY_FILE")
for image in "$app_image" minio/minio:latest; do
  docker image inspect "$image" >/dev/null 2>&1 || fail "$image image'i yo‘q — prod serverdan oling: docs/BE-75-ZAXIRA.md"
done

step='nusxa checksum i'
list=$(find "$backups/minio/snapshots" -type f -name '*.sha256' 2>/dev/null | sort | tail -n 1)
[ -n "$list" ] || fail 'MinIO nusxasi yo‘q'
snapshot=$(basename "$list" .sha256)
# fayllar nusxasidan OLDINGI oxirgi baza nusxasi: keyingisida (deploy ham nusxa oladi) hali zaxiralanmagan fayl bo'ladi
dump=$(find "$backups" -maxdepth 1 -type f -name 'elchi-marketplace-*.dump.age' | sort |
  awk -v snapshot="$snapshot" '{ time = $0; sub(/.*elchi-marketplace-/, "", time); if (time < snapshot) print }' | tail -n 1)
[ -n "$dump" ] || fail "fayllar nusxasidan ($snapshot) oldin olingan shifrlangan baza nusxasi (elchi-marketplace-*.dump.age) yo‘q"
for file in "$dump" "$list"; do
  [ -n "$(find "$file" -mmin "-$((max_age * 60))")" ] ||
    fail "oxirgi nusxa $max_age soatdan eski: $(basename "$file") — kunlik zaxira to‘xtab qolgan"
done
(cd "$backups" && sha256sum -c "$(basename "$dump").sha256") >/dev/null 2>> "$work/errors" ||
  fail "baza nusxasi buzilgan: $(basename "$dump")"
(cd "$backups/minio" && sha256sum --quiet -c "snapshots/$snapshot.sha256") > "$work/broken" 2>&1 ||
  fail "MinIO nusxasi buzilgan: $(head -n 1 "$work/broken")"
check "Baza nusxasi: $(basename "$dump") ($(wc -c < "$dump") bayt), checksum mos"

step='toza muhit'
secret() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
rabbit_password=$(secret)
# hamma sir — faqat shu mashq uchun, tasodifiy; prod sirlari zaxira serveriga keltirilmaydi
cat > "$work/drill.env" <<ENV
APP_ENV_FILE=$work/drill.env
NODE_ENV=production
DB_HOST=postgres
DB_USERNAME=mashq
DB_PASSWORD=$(secret)
DB_NAME=mashq
RABBITMQ_USER=mashq
RABBITMQ_PASSWORD=$rabbit_password
RABBITMQ_URL=amqp://mashq:$rabbit_password@rabbitmq:5672
MINIO_ENDPOINT=minio
MINIO_ACCESS_KEY=$(secret)
MINIO_SECRET_KEY=$(secret)
MINIO_BUCKET=${MINIO_BUCKET:-marketplace-media}
MINIO_PUBLIC_URL=http://minio:9000
JWT_SECRET=$(secret)
JWT_REFRESH_SECRET=$(secret)
INTEGRATION_CREDENTIAL_SECRET=$(secret)
ELCHI_PARTNER_API_URL=https://mashq.invalid
ELCHI_PARTNER_API_KEY=mashq
AUTH_TOKENS_IN_BODY=true
ADMIN_2FA=off
SEED_ADMIN_PHONE=+99800$(od -An -N4 -tu4 /dev/urandom | tr -d ' ' | sed 's/^/0000000/; s/.*\(.\{7\}\)$/\1/')
SEED_ADMIN_PASSWORD=$(secret)
RESTORE_ORDER_ID=${RESTORE_ORDER_ID:-}
ENV
# compose o'zgaruvchilarni avval muhitdan oladi — chaqiruvchining DB_* yoki MINIO_* i aralashmasin
set -a
. "$work/drill.env"
set +a
# prod compose'dan: ilova servislari va ular tayanadigani; internetsiz tarmoq shu yerda, birinchi konteynerdan oldin tekshiriladi
docker compose -p "$project" --env-file "$work/drill.env" -f "$repo/docker-compose.prod.yml" \
  -f "$repo/docker-compose.restore.yml" config --format json 2>> "$work/errors" |
  docker run --rm -i --network none --log-driver none -v "$repo/scripts:/app/scripts:ro" "$app_image" \
    node scripts/backup/drill-stack.mjs "$app_image" > "$work/stack.partial" 2>> "$work/errors"
mv "$work/stack.partial" "$work/stack.json"
remove_stack || true # oldingi mashq yarmida o'chgan bo'lsa
compose up -d --wait --no-build postgres rabbitmq minio >/dev/null 2>> "$work/errors"

app() {
  compose run --rm --no-deps -T --user "$(id -u):$(id -g)" \
    -v "$repo/scripts:/app/scripts:ro" -v "$backups:$backups:ro" -v "$identity:/run/identity:ro" \
    asbob node "$@" 2>> "$work/errors"
}

step='baza tiklash'
{
  app scripts/backup/age.mjs decrypt /run/identity < "$dump" || echo failed > "$work/decrypt-failed"
} | compose exec -T postgres pg_restore --exit-on-error --no-owner --no-acl -U mashq -d mashq 2>> "$work/errors" ||
  fail 'pg_restore bajarilmadi'
[ ! -f "$work/decrypt-failed" ] || fail 'baza nusxasi ochilmadi'
check 'Baza: ochildi va tiklandi (pg_restore, xatosiz)'
# drill.env dagi SEED_ADMIN_* bilan kirish uchun: identity superadminni faqat bazada superadmin yo'q bo'lsa yaratadi, nusxada
# esa prodniki bor. Rol shu yopiq nusxada tushiriladi — seederda mashq uchun chetlab o'tish yo'li bo'lmasin (prodda teshik)
compose exec -T postgres psql -U mashq -d mashq -v ON_ERROR_STOP=1 -c \
  "UPDATE identity.users SET role = 'ADMIN' WHERE role = 'SUPERADMIN'" >/dev/null 2>> "$work/errors" ||
  fail 'mashq superadmini uchun joy ochilmadi (identity.users)'

step='fayllarni tiklash'
files=$(app scripts/backup/minio-import.mjs "$backups/minio" "$snapshot" /run/identity < /dev/null)
check "Fayllar (MinIO nusxasi $snapshot): $files, SHA-256 mos"

step='servislarni ko‘tarish'
compose up -d --no-build >/dev/null 2>> "$work/errors"

step='readiness'
attempt=0
until compose exec -T api-gateway node -e '
  fetch("http://127.0.0.1:3000/api/v1/health/readiness").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))
' 2>/dev/null; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt "${RESTORE_READY_ATTEMPTS:-60}" ] || fail 'readiness 200 bo‘lmadi'
  sleep 5
done
check 'Readiness: 200 (hamma servis va bazalari javob berdi)'

step='test buyurtma va KYC fayli'
app scripts/backup/drill-check.mjs "$backups/minio" "$snapshot" /run/identity < /dev/null >> "$work/checks"

step='tozalash'
remove_stack || fail "mashq konteynerlari o‘chirilmadi: docker compose -p $project down --volumes"
rm -f "$work/stack.json"
check "Davomiyligi: $(minutes) daqiqa"
{
  printf '# Tiklash mashqi — O‘TDI\n\n- Vaqt: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  cat "$work/checks"
} > "$report"
cat "$report"
if ! alert restore_drill_passed "Oylik tiklash mashqi o‘tdi. $(sed 's/^- //' "$work/checks" | tr '\n' ';')"; then
  # hisobot «O‘TDI» bo'lib qoladi — faqat xabar yetmadi
  trap - EXIT
  rm -rf "$work"
  exit 9
fi
