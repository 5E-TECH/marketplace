#!/bin/sh
set -eu
umask 077

COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.prod.yml}
ENV_FILE=${APP_ENV_FILE:-.env.production}
BACKUP_DIR=${BACKUP_DIR:-backups}
KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}

test -f "$ENV_FILE"
case "$ENV_FILE" in
  /*|./*|../*) env_path=$ENV_FILE ;;
  *) env_path=./$ENV_FILE ;;
esac
set -a
. "$env_path"
set +a
mkdir -p "$BACKUP_DIR"
timestamp=$(date -u +%Y%m%dT%H%M%SZ)-$$
# BACKUP_NAME — uzoq saqlanadigan arxiv (launch-fresh-db.sh): kunlik nusxalar muddati bilan o'chmasin
target="$BACKUP_DIR/${BACKUP_NAME:-elchi-marketplace}-$timestamp.dump"

partial="$target.partial"
encrypted="$target.age"
cleanup() { rm -f "$partial" "$encrypted" "$encrypted.sha256"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T postgres \
  pg_dump -U "${DB_USERNAME:?DB_USERNAME is required}" -d "${DB_NAME:?DB_NAME is required}" \
  --format=custom --no-owner --no-acl > "$partial"

test -s "$partial"
mv "$partial" "$target"
# checksum fayl nomi bilan (yo'lsiz) — nusxa boshqa katalog yoki serverda ham `sha256sum -c` bilan tekshiriladi
(cd "$BACKUP_DIR" && sha256sum "$(basename "$target")") > "$target.sha256"
find "$BACKUP_DIR" -type f -name 'elchi-marketplace-*.dump*' -mtime "+$KEEP_DAYS" -delete
printf 'Backup tayyor: %s\n' "$target"

# BE-26 (T8 «Zaxira nusxa»: kunlik, O'zbekiston ichidagi boshqa serverga). BACKUP_REMOTE=user@host:/katalog,
# BACKUP_SSH_KEY — shu serverga kirish kaliti (faqat shu foydalanuvchi o'qiy oladigan fayl). Server kaliti
# known_hosts da bo'lishi shart (StrictHostKeyChecking=yes). Yuborilmasa yoki u yerda checksum mos kelmasa —
# skript xato kodi bilan tugaydi (cron ogohlantiradi).
if [ -z "${BACKUP_REMOTE:-}" ]; then
  printf 'OGOHLANTIRISH: BACKUP_REMOTE berilmagan — zaxira faqat shu serverda (T8 talabi bajarilmadi)\n' >&2
  if [ "${BACKUP_REMOTE_REQUIRED:-off}" = on ]; then exit 3; fi
  exit 0
fi
remote_host=${BACKUP_REMOTE%%:*}
remote_dir=${BACKUP_REMOTE#*:}
case "$remote_dir" in
  ''|"$BACKUP_REMOTE") printf 'BACKUP_REMOTE user@host:/katalog formatida bo‘lishi kerak\n' >&2; exit 2 ;;
esac
keep_days=${BACKUP_REMOTE_KEEP_DAYS:-30}
case "$keep_days" in
  ''|*[!0-9]*|0) printf 'BACKUP_REMOTE_KEEP_DAYS musbat butun son bo‘lishi kerak\n' >&2; exit 2 ;;
esac
# BE-75: zaxira serveriga faqat shifrlangan nusxa ketadi (age, ochiq kalit bilan; ilova image'ida — hostga hech narsa
# o'rnatilmaydi). Shu serverdagi nusxa ochiq qoladi: jonli baza ham shu yerda, deploy tiklash sinovi uni ochadi.
send=$target
if [ -n "${BACKUP_AGE_RECIPIENT:-}" ]; then
  docker run --rm -i --network none -v "$(cd "$(dirname "$0")" && pwd):/app/scripts:ro" elchi-marketplace:latest \
    node scripts/backup/age.mjs encrypt "$BACKUP_AGE_RECIPIENT" < "$target" > "$encrypted"
  (cd "$BACKUP_DIR" && sha256sum "$(basename "$encrypted")") > "$encrypted.sha256"
  send=$encrypted
else
  printf 'OGOHLANTIRISH: BACKUP_AGE_RECIPIENT berilmagan — zaxira serveridagi nusxa SHIFRLANMAGAN (BE-75)\n' >&2
fi
ssh_opts="-o BatchMode=yes -o StrictHostKeyChecking=yes"
if [ -n "${BACKUP_SSH_KEY:-}" ]; then ssh_opts="$ssh_opts -i $BACKUP_SSH_KEY"; fi
name=$(basename "$send")
expected=$(cut -d' ' -f1 "$send.sha256")
# `.partial` nomi bilan yuklanadi; u yerda checksum mos kelgandagina asl nomga o'tadi — uzilgan yuklash
# «eng yangi nusxa» bo'lib qolmaydi
# shellcheck disable=SC2086
scp $ssh_opts -q "$send" "$remote_host:$remote_dir/$name.partial"
# shellcheck disable=SC2086
scp $ssh_opts -q "$send.sha256" "$remote_host:$remote_dir/$name.sha256"
# shellcheck disable=SC2086
if ! ssh $ssh_opts "$remote_host" "cd '$remote_dir' && [ \"\$(sha256sum '$name.partial' | cut -d' ' -f1)\" = '$expected' ] && mv '$name.partial' '$name'"; then
  printf 'XATO: zaxira serverdagi nusxa checksum ga mos emas: %s\n' "$remote_host:$remote_dir/$name" >&2
  exit 4
fi
# BE-75: muddati o'tgan kunlik nusxalar (BACKUP_REMOTE_KEEP_DAYS, EQ-35) — faqat yangisi yetib borgandan keyin. BE-75 dan
# oldingi shifrsiz `.dump` lar va BACKUP_NAME li arxivlarga tegilmaydi: ular haqida qaror qo'lda.
# shellcheck disable=SC2086
ssh $ssh_opts "$remote_host" "find '$remote_dir' -maxdepth 1 -type f -name 'elchi-marketplace-*.dump.age*' -mtime +$keep_days -delete"
printf 'Tashqi zaxira tayyor: %s\n' "$remote_host:$remote_dir/$name"
