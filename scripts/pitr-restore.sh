#!/bin/sh
# BE-112: vaqt nuqtasiga tiklash (PITR). WAL arxividan (scripts/wal-archive.sh) bazaning so'ralgan paytdagi holati alohida,
# tarmoqsiz Postgres konteynerida tiklanadi va oddiy dump qilib beriladi: `elchi-pitr-<vaqt>.dump`. Prodga tegmaydi — dumpni
# prodga qo'yish tartibi kunlik zaxiraniki bilan bir xil. docs/BE-112-WAL-PITR.md
#
#   sh scripts/pitr-restore.sh '2026-12-22 14:05' [--keep]    Toshkent vaqti; boshqasi: '2026-12-22 09:05+00:00'
#   sh scripts/pitr-restore.sh latest [--keep]                arxivning oxirigacha
#
# --keep: konteyner qoladi — bitta yozuvni ko'rish yoki olish uchun. Aks holda ochiq nusxa o'chiriladi, faqat dump qoladi.
# Env (yoki RESTORE_ENV_FILE, BE-75): BACKUP_DIR — ichida `wal/` bor katalog (zaxira serverida /srv/elchi-backups yoki undan
# `tar`/`rsync -a` bilan olingan nusxa), BACKUP_AGE_IDENTITY_FILE — yopiq kalit, PITR_OUT_DIR — dump qayerga (sukut: ~/tiklash),
# PITR_CLUSTER — arxivda bir nechta baza klasteri bo'lsa (server almashtirilgan), qaysi biri (`wal/` dagi papka nomi).
set -eu
umask 077
LC_ALL=C
export LC_ALL

scripts_dir=$(cd "$(dirname "$0")" && pwd)
app_image=elchi-marketplace:latest
pg_image=postgres:16-alpine
name=elchi-pitr # konteyner va volume

target=${1:-}
keep=${2:-}
usage() { printf "pitr-restore.sh '<YYYY-MM-DD HH:MM[:SS]>' [--keep] | latest [--keep]\n" >&2; exit 2; }
case "$keep" in ''|--keep) ;; *) usage ;; esac
epoch=
if [ "$target" != latest ]; then
  # boshqa shakl («… UTC», «kecha») `date` da boshqacha tushunilishi mumkin — qabul qilinmaydi
  printf '%s\n' "$target" |
    grep -Eqx '[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}(:[0-9]{2})?(Z|[+-][0-9]{2}:[0-9]{2})?' || usage
  # zona yozilmagan — Toshkent (UTC+5, yozgi vaqt yo'q)
  case "${target#* }" in *Z|*+*|*-*) ;; *) target="$target+05:00" ;; esac
  epoch=$(date -d "$target" +%s) || usage
fi
at() { date -u -d "@$1" "+${2:-%Y-%m-%d %H:%M:%S+00}"; }
tashkent() { at $(($1 + 18000)) '%Y-%m-%d %H:%M:%S (Toshkent)'; }

work=$(mktemp -d)
: > "$work/errors"
created=
ready=
remove() {
  docker rm -fv elchi-pitr >/dev/null 2>&1 || true
  docker volume rm elchi-pitr >/dev/null 2>&1 || true
}
on_exit() {
  code=$?
  trap - EXIT
  if [ "$code" != 0 ]; then cat "$work/errors" >&2; fi
  # ochiq nusxa serverda qolmasin
  if [ -n "$created" ] && { [ -z "$ready" ] || [ -z "$keep" ]; }; then remove; fi
  rm -rf "${work:?}"
  exit "$code"
}
trap on_exit EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
fail() {
  printf 'XATO: %s\n' "$1" >> "$work/errors"
  exit 1
}

if [ -n "${RESTORE_ENV_FILE:-}" ]; then
  set -a
  . "$RESTORE_ENV_FILE"
  set +a
fi
[ -d "${BACKUP_DIR:-}/wal" ] || fail 'BACKUP_DIR — ichida wal/ bor zaxira katalogi topilmadi'
archive=$(cd "$BACKUP_DIR/wal" && pwd -P)
[ -n "${BACKUP_AGE_IDENTITY_FILE:-}" ] && [ -r "$BACKUP_AGE_IDENTITY_FILE" ] ||
  fail 'yopiq kalit fayli kerak (BACKUP_AGE_IDENTITY_FILE)'
identity=$(cd "$(dirname "$BACKUP_AGE_IDENTITY_FILE")" && pwd -P)/$(basename "$BACKUP_AGE_IDENTITY_FILE")
out_dir=${PITR_OUT_DIR:-$HOME/tiklash}
mkdir -p "$out_dir"
out_dir=$(cd "$out_dir" && pwd)
if docker container inspect "$name" >/dev/null 2>&1 || docker volume inspect "$name" >/dev/null 2>&1; then
  fail "oldingi tiklash turibdi. Kerak bo‘lmasa o‘chiring: docker rm -fv $name; docker volume rm $name"
fi

# 1. So'ralgan paytdan oldin TUGAGAN oxirgi asosiy nusxa (nom boshida tugagan vaqti, UTC)
if [ -n "$epoch" ]; then
  [ "$epoch" -le "$(date +%s)" ] || fail "bu vaqt hali kelmagan: $(tashkent "$epoch")"
  limit=$(at "$epoch" %Y%m%dT%H%M%SZ)
else
  limit=99999999T999999Z
fi
find "$archive" -mindepth 3 -maxdepth 3 -type f -path "$archive/${PITR_CLUSTER:-*}/base/*.tar.gz.age" > "$work/bases"
base=$(awk -F/ -v limit="$limit" '{ split($NF, part, "."); if ((part[1] "") <= (limit "")) print $NF "/" $(NF - 2) }' "$work/bases" |
  sort | tail -n 1)
[ -n "$base" ] || fail "bu vaqtga tiklab bo‘lmaydi: undan oldin tugagan asosiy nusxa yo‘q. Borlari (UTC): $(sed 's|.*/||; s|\..*||' "$work/bases" | sort | tr '\n' ' ')"
cluster=${base#*/}
base=${base%%/*}
from=${base#*.}
from=${from%%.*}
printf 'Asosiy nusxa: %s (klaster %s)\n' "$base" "$cluster"
if [ "$(sed 's|/base/.*||' "$work/bases" | sort -u | wc -l)" -gt 1 ]; then
  printf 'DIQQAT: arxivda bir nechta baza klasteri bor — boshqasi kerak bo‘lsa PITR_CLUSTER bilan tanlang\n'
fi

# 2. Shu nusxadan boshlab uzluksiz WAL — hammasi beriladi, qayerda to'xtashni Postgres o'zi biladi
root=${archive%/wal} cluster=$cluster step=chain from=$from sh "$scripts_dir/backup/wal-remote.sh" \
  > "$work/segments" 2>> "$work/errors" || fail 'WAL zanjiri o‘qilmadi'
last=$(tail -n 1 "$work/segments")
until=$(stat -c %Y "$archive/$cluster/segments/$last")
printf 'WAL: %s ta segment, oxirgisi %s, yopilgan: %s\n' "$(wc -l < "$work/segments")" "${last%.gz.age}" "$(tashkent "$until")"

app() {
  docker run --rm -i --network none --log-driver none --user "$(id -u):$(id -g)" \
    -v "$scripts_dir:/app/scripts:ro" -v "$identity:/run/identity:ro" "$app_image" "$@" 2>> "$work/errors"
}
unpack() {
  docker run --rm -i --network none --log-driver none -v "$name:/pitr" --entrypoint sh "$pg_image" -c "$1" 2>> "$work/errors"
}
created=1
docker volume create "$name" >/dev/null
printf 'Ochilmoqda…\n'
{
  app node scripts/backup/age.mjs decrypt /run/identity < "$archive/$cluster/base/$base" || : > "$work/closed"
} | unpack 'set -e
  mkdir /pitr/data /pitr/wal
  tar -xzf - -C /pitr/data
  pg_verifybackup --no-parse-wal --quiet /pitr/data >&2
  sed -n "s/^LABEL: elchi //p" /pitr/data/backup_label
  touch /pitr/data/recovery.signal
  chmod 700 /pitr/data
  chown -R postgres:postgres /pitr' > "$work/label" || fail 'asosiy nusxa ochilmadi yoki buzilgan (kalit shu nusxanikimi?)'
[ ! -e "$work/closed" ] || fail 'asosiy nusxa ochilmadi (kalit shu nusxanikimi?)'
read -r db_user db_name < "$work/label" || fail 'asosiy nusxa yorlig‘i o‘qilmadi'
{
  tar -C "$archive/$cluster/segments" -cf - -T "$work/segments" 2>> "$work/errors" |
    app sh scripts/backup/wal-crypt.sh decrypt /run/identity || : > "$work/closed"
} | unpack 'tar -xf - -C /pitr/wal && chown -R postgres:postgres /pitr/wal' || fail 'WAL ochilmadi'
[ ! -e "$work/closed" ] || fail 'WAL ochilmadi (segment buzilganmi?)'

# 3. Tiklash. Arxiv o'chiq va tarmoq yo'q: tiklangan baza prod arxiviga hech narsa yozmaydi
start() {
  docker run -d --name "$name" --network none -v "$name:/pitr" -e PGDATA=/pitr/data "$pg_image" postgres \
    -c archive_mode=off -c hot_standby=off -c recovery_target_action=promote \
    -c 'restore_command=test -f "/pitr/wal/%f.gz" && gunzip -c "/pitr/wal/%f.gz" > "%p"' "$@" >/dev/null 2>> "$work/errors"
}
printf 'Tiklanmoqda…\n'
if [ -n "$epoch" ]; then start -c "recovery_target_time=$(at "$epoch")"; else start; fi
short=
attempt=0
until docker exec "$name" pg_isready -q -U "$db_user" -d "$db_name" 2>/dev/null; do
  if [ "$(docker inspect -f '{{.State.Running}}' "$name")" != true ]; then
    docker logs "$name" > "$work/log" 2>&1
    if [ -z "$short" ] && grep -q 'recovery ended before configured recovery target was reached' "$work/log"; then
      # so'ralgan paytdan keyin birorta ham yozuv yo'q: arxivda bori — hammasi kerak
      short=1
      docker rm -fv elchi-pitr >/dev/null
      start
      continue
    fi
    tail -n 15 "$work/log" >> "$work/errors"
    fail 'Postgres tiklanmadi'
  fi
  attempt=$((attempt + 1))
  [ "$attempt" -lt "${PITR_READY_SECONDS:-3600}" ] || fail 'Postgres tiklash vaqtida tugamadi (PITR_READY_SECONDS)'
  sleep 1
done
docker logs "$name" > "$work/log" 2>&1

# 4. Natija
query() { docker exec "$name" psql -X -U "$db_user" -d "$db_name" -v ON_ERROR_STOP=1 -At -F ' ' -c "$1" 2>> "$work/errors"; }
if [ -n "$epoch" ]; then printf 'So‘ralgan payt:      %s\n' "$(tashkent "$epoch")"; fi
last_tx=$(sed -n 's/.*last completed transaction was at log time //p' "$work/log" | tail -n 1)
if [ -n "$last_tx" ]; then
  last_tx=$(date -d "$last_tx" +%s)
  printf 'Oxirgi tranzaksiya: %s\n' "$(tashkent "$last_tx")"
fi
# Arxiv ishlab turganda har 5 daqiqada yozuv bor (wal-archive.sh). Ikkinchi shart — fayl vaqtlari nusxalashda yo'qolgan bo'lsa ham
if [ -n "$short" ] && { [ "$until" -lt "$epoch" ] || [ $((epoch - ${last_tx:-0})) -gt 900 ]; }; then
  printf 'DIQQAT: arxiv so‘ralgan paytgacha YETMADI — undan keyingi yozuvlar yo‘q: %s\n' "$(tashkent "${last_tx:-$until}")"
fi
for table in lead.lead checkout.sales_order; do
  if [ "$(query "SELECT to_regclass('$table') IS NOT NULL")" = t ]; then
    query "SELECT '$table:', count(*), 'ta, oxirgisi', coalesce(to_char(max(created_at) AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD HH24:MI:SS'), '—') FROM $table"
  fi
done
stamp=$(at "${epoch:-$until}" %Y%m%dT%H%M%SZ)
dump="$out_dir/elchi-pitr-$stamp.dump"
docker exec "$name" pg_dump -U "$db_user" -d "$db_name" --format=custom --no-owner --no-acl > "$dump.partial" 2>> "$work/errors" ||
  { rm -f "${dump:?}.partial"; fail 'pg_dump bajarilmadi'; }
mv "$dump.partial" "$dump"
(cd "$out_dir" && sha256sum "$(basename "$dump")") > "$dump.sha256"
ready=1
printf 'Dump tayyor: %s\n' "$dump"
if [ -n "$keep" ]; then
  printf 'Baza ochiq turibdi: docker exec -it %s psql -U %s -d %s\nIsh tugagach: docker rm -fv %s; docker volume rm %s\n' \
    "$name" "$db_user" "$db_name" "$name" "$name"
fi
