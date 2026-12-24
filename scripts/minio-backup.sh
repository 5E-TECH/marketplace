#!/bin/sh
# BE-75 (T8 «Zaxira nusxa»): MinIO fayllarining (KYC, shartnoma, kreativ, qaytarish rasmi, akt) kunlik zaxirasi — prod
# serverda, `BACKUP_REMOTE` dagi boshqa serverga. Fayllar shu yerda, yuborishdan OLDIN shifrlanadi (BACKUP_AGE_RECIPIENT —
# ochiq kalit); faqat yangi va o'zgarganlari ketadi. Yiqilsa — kanalga `minio_backup_firing`. docs/BE-75-ZAXIRA.md
#
#   sh scripts/minio-backup.sh [--allow-shrink]     # --allow-shrink: fayllar ataylab ko'p kamaytirilgan bo'lsa
set -eu
umask 077

scripts_dir=$(cd "$(dirname "$0")" && pwd)
COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.prod.yml}
ENV_FILE=${APP_ENV_FILE:-.env.production}
alert() { sh "$scripts_dir/ops-alert.sh" "$@"; }

work=
container=
step='sozlama'
on_exit() {
  code=$?
  trap - EXIT
  trap '' HUP PIPE # SSH sessiyasi uzilgan bo'lsa ham xabar ketsin
  # oqim uzilganda compose chiqib ketadi, konteyner esa MinIO ni o'qishda davom etadi
  if [ -n "$container" ]; then docker rm -f "$container" >/dev/null 2>&1 || true; fi
  if [ "$code" != 0 ]; then
    reason=
    if [ -n "$work" ]; then reason=$(grep '^XATO' "$work/errors" 2>/dev/null | head -n 1 | cut -c1-400 || true); fi
    if alert minio_backup_firing "MinIO zaxirasi olinmadi (bosqich: $step, kod $code). ${reason:-Sababi serverdagi logda.}" &&
      [ -n "${state:-}" ]; then
      : > "$state/alert-open"
    fi
  fi
  if [ -n "$work" ]; then
    cat "$work/errors" >&2 2>/dev/null || true
    rm -rf "$work"
  fi
  exit "$code"
}
trap on_exit EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 141' PIPE
trap 'exit 143' TERM

test -f "$ENV_FILE"
case "$ENV_FILE" in
  /*|./*|../*) env_path=$ENV_FILE ;;
  *) env_path=./$ENV_FILE ;;
esac
set -a
. "$env_path"
set +a

work=$(mktemp -d)
: > "$work/errors"
fail() {
  printf 'XATO: %s\n' "$2" >> "$work/errors"
  exit "$1"
}

remote=${BACKUP_REMOTE:-}
root=${remote#*:}
case "$remote" in *?:/?*) ;; *) fail 2 'BACKUP_REMOTE user@host:/katalog formatida bo‘lishi kerak' ;; esac
case "$root" in *[!A-Za-z0-9/._-]*) fail 2 'BACKUP_REMOTE katalogida faqat harf, raqam va / . _ - bo‘lsin' ;; esac
[ -n "${BACKUP_AGE_RECIPIENT:-}" ] || fail 2 'BACKUP_AGE_RECIPIENT berilmagan — fayllar shifrsiz yuborilmaydi'
keep_days=${BACKUP_REMOTE_KEEP_DAYS:-30}
case "$keep_days" in ''|*[!0-9]*|0) fail 2 'BACKUP_REMOTE_KEEP_DAYS musbat butun son bo‘lishi kerak' ;; esac

backup_dir=${BACKUP_DIR:-backups}
mkdir -p "$backup_dir/minio"
state=$(cd "$backup_dir/minio" && pwd)
exec 9> "$state/lock"
flock -n 9 || fail 7 'oldingi MinIO zaxirasi hali tugamagan'
container=elchi-minio-backup # faqat qulf bizda bo'lgach: aks holda ishlayotgan nusxaning konteyneri o'chib ketardi
docker rm -f "$container" >/dev/null 2>&1 || true

ssh_opts="-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=20 -o ServerAliveInterval=30 -o ServerAliveCountMax=20"
if [ -n "${BACKUP_SSH_KEY:-}" ]; then ssh_opts="$ssh_opts -i $BACKUP_SSH_KEY"; fi
snapshot=$(date -u +%Y%m%dT%H%M%SZ)-$$
on_remote() {
  # shellcheck disable=SC2086
  ssh $ssh_opts "${remote%%:*}" "root='$root' step=$1 snapshot='$snapshot' keep_days=$keep_days
$(cat "$scripts_dir/backup/receive.sh")" 2>> "$work/errors"
}

step='zaxira serveriga ulanish'
on_remote list < /dev/null > "$state/remote-blobs"

step='nusxalash'
{
  export_code=0
  docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" -f "$scripts_dir/backup/compose.no-log.yml" \
    run --rm --name "$container" --no-deps -T --user "$(id -u):$(id -g)" \
    -v "$scripts_dir:/app/scripts:ro" -v "$state:$state" file-service \
    node scripts/backup/minio-export.mjs "$state" "$snapshot" "$@" < /dev/null 2>> "$work/errors" || export_code=$?
  printf '%s' "$export_code" > "$work/export-code"
} | on_remote receive || receive_code=$?
# avval manba xatosi: u bo'lsa zaxira serveri ham «oqim oxirigacha kelmadi» deydi
[ "$(cat "$work/export-code")" = 0 ] || exit 1
[ "${receive_code:-0}" = 0 ] || exit "$receive_code"

step='yakunlash'
for next in "$state"/*.next; do mv "$next" "${next%.next}"; done
printf 'MinIO zaxirasi tayyor: %s/minio/snapshots/%s — %s\n' "$remote" "$snapshot" "$(cat "$state/last-success.json")"
if [ -f "$state/alert-open" ] && alert minio_backup_resolved "MinIO zaxirasi yana olindi: $snapshot"; then
  rm -f "$state/alert-open"
fi
