#!/bin/sh
# BE-112 (T8 «Zaxira nusxa»: yo'qotish oynasi ≤ 1 soat): Postgres WAL arxivi — PROD serverda, `BACKUP_REMOTE` dagi boshqa
# serverga, shifrlangan (BE-75 dagi ochiq kalit va SSH kaliti). Vaqt nuqtasiga tiklash — scripts/pitr-restore.sh.
# docs/BE-112-WAL-PITR.md
#
#   sh scripts/wal-archive.sh ship           navbatdagi segmentlarni yuborish — har 5 daqiqada (elchi-wal-ship.timer)
#   sh scripts/wal-archive.sh base [--force] asosiy nusxa, kerak bo'lsa: yo'q, 24 soatlik yoki arxivda uzilish bor (--force — baribir)
#   sh scripts/wal-archive.sh status         zaxira serverida nima bor, uzluksizmi, hozir baza yo'qolsa qancha yo'qoladi
#
# Kanalga (scripts/ops-alert.sh), `_firing` va tuzalgach `_resolved`: wal_archive — yangi WAL yetib bormayapti; wal_gap —
# arxivda uzilish; wal_base — asosiy nusxa eskirgan. Faqat `ship` yuboradi.
set -eu
umask 077
LC_ALL=C
export LC_ALL

scripts_dir=$(cd "$(dirname "$0")" && pwd)
COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.prod.yml}
ENV_FILE=${APP_ENV_FILE:-.env.production}
command=${1:-ship}
case "$command" in
  ship|base|status) ;;
  *) printf 'wal-archive.sh ship | base [--force] | status\n' >&2; exit 2 ;;
esac
batch=16             # bir oqimda shuncha segment (ko'pi bilan ~0,5 GB)
base_after=84600     # asosiy nusxa 23,5 soatlik bo'lsa yangisi: taymer har 15 daqiqada qaraydi, vaqti kundan-kunga surilmaydi
base_max_age=93600   # 26 soat — ogohlantirish (kunlik nusxa + 2 soat, BE-74 dagi backup_stale kabi)

work=
state=
step='sozlama'
newest= newest_time= base_name= base_time= gap=-
not_archived= # Postgres navbatga yozolmagan oxirgi segment (archive_command xatosi)

# condition <nom> <buzilgan matn yoki ''> <tiklangan matn>: bir marta firing, tuzalsa resolved. Yetkazilmasa — keyingi safar qayta
condition() {
  mark="${state:?}/$1.open"
  if [ -n "$2" ]; then
    [ -e "$mark" ] || { sh "$scripts_dir/ops-alert.sh" "$1_firing" "$2" && : > "$mark"; } || true
  elif [ -e "$mark" ]; then
    { sh "$scripts_dir/ops-alert.sh" "$1_resolved" "$3" && rm -f "${state:?}/${1:?}.open"; } || true
  fi
}
# <fayl> dagi vaqt; yo'q yoki bo'sh (disk to'lganda yozilmay qolgan) bo'lsa — arxiv birinchi yoqilgan payt
known_time() {
  value=$(cat "${state:?}/$1" 2>/dev/null || true)
  case "$value" in ''|*[!0-9]*) value=$(stat -c %Y "${state:?}/since") ;; esac
  printf '%s' "$value"
}
# Natijadan qat'i nazar har `ship` oxirida: bitta uzilgan ulanish emas, WAL ning haqiqiy yoshi hal qiladi
report() {
  now=$(date +%s)
  reason=$(sed -n 's/^XATO: \(.*\)$/\1./p' "$work/errors" | head -n 3 | tr '\n' ' ')
  if [ -n "$not_archived" ]; then
    reason="${reason}Postgres WAL ni navbatga yozolmayapti ($not_archived): docker compose logs postgres."
  fi
  reason=${reason% }
  age=$(((now - $(known_time newest)) / 60))
  text=
  if [ "$age" -ge "$max_age" ]; then
    text="WAL arxivi to‘xtadi: zaxira serveridagi oxirgi WAL $age daqiqa oldingi (chegara $max_age). Bosqich: $step. ${reason:-Sababi: journalctl -u elchi-wal-ship.}"
  fi
  condition wal_archive "$text" 'WAL arxivi yana ishlayapti'

  text=
  if [ -e "$state/dropped" ]; then
    text="WAL arxivida uzilish: Postgres to‘xtamasligi uchun segment tashlandi ($(head -n 1 "$state/dropped")). Shu paytdan yangi asosiy nusxagacha bo‘lgan vaqtga tiklab bo‘lmaydi; nusxa o‘zi olinadi."
  elif grep -q '[0-9A-F]' "$state/gap" 2>/dev/null; then
    text="WAL arxivida uzilish: $(cat "$state/gap") segmenti yo‘q. Undan keyingi vaqtga yangi asosiy nusxagacha tiklab bo‘lmaydi; nusxa o‘zi olinadi."
  fi
  condition wal_gap "$text" 'WAL arxivi yana uzluksiz: yangi asosiy nusxa olindi'

  base_age=$((now - $(known_time base)))
  text=
  if [ "$base_age" -ge "$base_max_age" ]; then
    text="Bazaning yangi asosiy nusxasi $((base_age / 3600)) soatdan beri yo‘q: tiklash sekinlashadi, eski WAL o‘chmaydi. Sababi: journalctl -u elchi-wal-base."
  fi
  condition wal_base "$text" 'Bazaning asosiy nusxasi yana olindi'
}
on_exit() {
  code=$?
  trap - EXIT
  trap '' HUP PIPE # SSH sessiyasi uzilgan bo'lsa ham xabar ketsin
  if [ -n "$work" ]; then
    if [ "$command" = ship ] && [ -n "$state" ]; then report || true; fi
    if [ "$command" = base ] && [ -n "$state" ] && [ "$code" != 0 ]; then : > "$state/base-failed" || true; fi
    cat "$work/errors" >&2 2>/dev/null || true
    rm -rf "${work:?}"
  fi
  exit "$code"
}
trap on_exit EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 141' PIPE
trap 'exit 143' TERM

work=$(mktemp -d)
: > "$work/errors"
fail() {
  printf 'XATO: %s\n' "$2" >> "$work/errors"
  exit "$1"
}

test -f "$ENV_FILE"
case "$ENV_FILE" in
  /*|./*|../*) env_path=$ENV_FILE ;;
  *) env_path=./$ENV_FILE ;;
esac
set -a
. "$env_path"
set +a

max_age=${WAL_MAX_AGE_MINUTES:-20}
case "$max_age" in ''|*[!0-9]*|0) max_age=20 ;; esac
backup_dir=${BACKUP_DIR:-backups}
mkdir -p "$backup_dir/wal"
state=$(cd "$backup_dir/wal" && pwd)
[ -e "$state/since" ] || : > "$state/since"

remote=${BACKUP_REMOTE:-}
root=${remote#*:}
case "$remote" in *?:/?*) ;; *) fail 2 'BACKUP_REMOTE user@host:/katalog formatida bo‘lishi kerak' ;; esac
case "$root" in *[!A-Za-z0-9/._-]*) fail 2 'BACKUP_REMOTE katalogida faqat harf, raqam va / . _ - bo‘lsin' ;; esac
[ -n "${BACKUP_AGE_RECIPIENT:-}" ] || fail 2 'BACKUP_AGE_RECIPIENT berilmagan — WAL shifrsiz yuborilmaydi'
keep_days=${WAL_KEEP_DAYS:-7}
case "$keep_days" in ''|*[!0-9]*|0) fail 2 'WAL_KEEP_DAYS musbat butun son bo‘lishi kerak' ;; esac

ssh_opts="-o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=4"
if [ -n "${BACKUP_SSH_KEY:-}" ]; then ssh_opts="$ssh_opts -i $BACKUP_SSH_KEY"; fi
on_remote() { # <qadam> [qiymatlar]
  # shellcheck disable=SC2086
  ssh $ssh_opts "${remote%%:*}" "root='$root' cluster=$cluster step=$1 ${2:-}
$(cat "$scripts_dir/backup/wal-remote.sh")" 2>> "$work/errors"
}
in_postgres() { docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" exec -T "$@" 2>> "$work/errors"; }
sql() { in_postgres postgres psql -X -U "${DB_USERNAME:?}" -d "${DB_NAME:?}" -v ON_ERROR_STOP=1 -Atc "$1" < /dev/null; }
# navbat katalogida, root bilan: yangi volume root niki — birinchi ishga tushishda Postgres ga beriladi
in_spool() {
  text=$1
  shift
  in_postgres -u root postgres sh -c "cd \"\${WAL_SPOOL_DIR:-/var/lib/postgresql/wal-spool}\" || exit 1
umask 077
$text" spool "$@"
}
encrypt() {
  docker run --rm -i --network none --log-driver none -v "$scripts_dir:/app/scripts:ro" elchi-marketplace:latest "$@" \
    2>> "$work/errors"
}

# zaxira serveri javobi (wal-remote.sh `status`) → o'zgaruvchilar va oxirgi ma'lum holat ($state)
read_status() {
  newest=$(sed -n 's/^newest \([0-9A-F]\{24\}\) [0-9]*$/\1/p' "$1")
  newest_time=$(sed -n 's/^newest [0-9A-F]* \([0-9][0-9]*\)$/\1/p' "$1")
  base_name=$(sed -n 's/^base \([0-9A-Za-z.]*\) [0-9]*$/\1/p' "$1")
  base_time=$(sed -n 's/^base [0-9A-Za-z.]* \([0-9][0-9]*\)$/\1/p' "$1")
  gap=$(sed -n 's/^gap \([0-9A-F-]*\)$/\1/p' "$1")
  [ -n "$gap" ] || fail 6 'zaxira serverining javobi tushunarsiz'
  if [ -n "$newest_time" ]; then printf '%s\n' "$newest_time" > "$state/newest"; fi
  if [ -n "$base_time" ]; then printf '%s\n' "$base_time" > "$state/base"; fi
  printf '%s\n' "$gap" > "$state/gap"
}

read_cluster() {
  step='Postgres'
  # bo'sh turgan bazada ham har safar kichik yozuv: aks holda «arxiv to'xtadi» ni «yozuv yo'q» dan ajratib bo'lmaydi
  info=$(sql "SELECT c.system_identifier, current_setting('archive_mode'), s.setting,
      coalesce((SELECT last_failed_wal FROM pg_stat_archiver WHERE last_failed_time > coalesce(last_archived_time, '-infinity')), '-')
    FROM pg_control_system() c, pg_settings s, pg_logical_emit_message(true, 'elchi-wal', '') WHERE s.name = 'archive_timeout'") ||
    fail 3 'bazaga so‘rov o‘tmadi (postgres konteyneri ishlayaptimi?)'
  cluster=${info%%|*}
  info=${info#*|}
  case "$cluster" in ''|*[!0-9]*) fail 3 'baza klasteri raqami o‘qilmadi' ;; esac
  [ "${info%%|*}" != off ] ||
    fail 3 'WAL arxivi o‘chiq: .env.production da WAL_ARCHIVE_MODE=on qo‘ying va postgres ni qayta yarating'
  info=${info#*|}
  timeout=${info%%|*}
  { [ "$timeout" -gt 0 ] && [ "$timeout" -le 1800 ]; } ||
    fail 3 "WAL_ARCHIVE_TIMEOUT 1…1800 soniya bo‘lsin (hozir $timeout): busiz segment to‘lguncha arxivga tushmaydi"
  if [ "${info#*|}" != - ]; then not_archived=${info#*|}; fi
}

# Quvur (o'qish | shifrlash | zaxira serveri) natijasi. Bittasi yiqilsa qo'shnilari ham uziladi — shuning uchun hamma kod aytiladi
check_stream() { # <nima bo'lmadi> <birinchi bosqich nomi>
  [ "$sent" != 255 ] || fail 4 "$1: zaxira serveriga ulanib bo‘lmadi (SSH)"
  if [ "$sent" != 0 ] || [ -e "$work/read-code" ] || [ -e "$work/encrypt-code" ]; then
    fail 4 "$1 (chiqish kodlari: $2 $(cat "$work/read-code" 2>/dev/null || echo 0), shifrlash $(cat "$work/encrypt-code" 2>/dev/null || echo 0), zaxira serveri $sent)"
  fi
}

# Navbat bo'shaguncha: ro'yxat → tar → shifrlash → zaxira serveri. Prodda faqat u yerda qabul qilingani o'chiriladi.
ship() { # <qulfni kutish, s>
  exec 9> "$state/lock"
  flock -w "$1" 9 || fail 7 'oldingi yuborish hali tugamagan'
  read_cluster
  answered=
  while :; do
    step='navbat'
    # boshqa klasterdan qolgan navbat (baza volume'i yangilangan) o'chadi: raqamlari yangisiniki bilan aralashadi
    in_spool '[ "$(stat -c %U .)" = postgres ] || chown postgres: .
      old=$(cat cluster 2>/dev/null)
      if [ "$old" != "$1" ]; then
        if [ -n "$old" ]; then rm -f ./*.gz ./dropped; fi
        printf %s "$1" > cluster
      fi
      if [ -e dropped ]; then sed "s/^/dropped /" dropped; fi
      ls | grep "[.]gz$" | sort | head -n "$2" || true' "$cluster" "$batch" < /dev/null > "$work/spool" ||
      fail 3 'WAL navbati o‘qilmadi (postgres konteyneri)'
    if grep -q '^dropped ' "$work/spool"; then
      sed -n 's/^dropped //p' "$work/spool" > "$state/dropped"
      in_spool 'rm -f ./dropped' < /dev/null
    fi
    grep -E '^[0-9A-F]{8}([0-9A-F]{16})?(\.(history|partial))?\.gz$' "$work/spool" > "$work/names" || break
    step='zaxira serveriga yuborish'
    sent=0
    {
      {
        # shellcheck disable=SC2046
        in_spool 'tar -cf - -- "$@"' $(cat "$work/names") < /dev/null || echo "$?" > "$work/read-code"
      } | {
        encrypt sh scripts/backup/wal-crypt.sh encrypt "$BACKUP_AGE_RECIPIENT" || echo "$?" > "$work/encrypt-code"
      }
    } | on_remote receive > "$work/reply" || sent=$?
    check_stream 'WAL yuborilmadi' navbat
    sed -n 's/^qabul \(.*\)\.age$/\1/p' "$work/reply" | grep -Fxf "$work/names" > "$work/accepted" ||
      fail 6 'zaxira serverining javobi tushunarsiz'
    # shellcheck disable=SC2046
    in_spool 'rm -f -- "$@"' $(cat "$work/accepted") < /dev/null || fail 3 'yuborilgan WAL navbatdan o‘chmadi'
    read_status "$work/reply"
    answered=1
  done
  if [ -z "$answered" ]; then remote_status; fi
  exec 9>&-
}
remote_status() {
  step='zaxira serveriga ulanish'
  on_remote status < /dev/null > "$work/reply" || fail 4 'zaxira serveriga ulanib bo‘lmadi (SSH)'
  read_status "$work/reply"
}

base() { # [--force]
  exec 8> "$state/base.lock"
  flock -n 8 || { printf 'Boshqa asosiy nusxa olinyapti\n'; exit 0; }
  if [ "${1:-}" != --force ] && [ -n "$(find "$state/base-failed" -mmin -60 2>/dev/null)" ]; then
    printf 'Oxirgi urinish yiqilgan — keyingisi 1 soatdan keyin (yoki --force)\n'
    exit 0
  fi
  ship 300
  if [ "${1:-}" != --force ] && [ -n "$base_time" ] && [ "$gap" = - ] && [ ! -e "$state/dropped" ] &&
    [ $(($(date +%s) - base_time)) -lt "$base_after" ]; then
    printf 'Yangi asosiy nusxa kerak emas: %s\n' "$base_name"
    exit 0
  fi
  step='asosiy nusxa'
  : > "$work/started"
  from=$(sql 'SELECT pg_walfile_name(pg_current_wal_lsn())')
  # LABEL — tiklashda baza nomini bilish uchun (shifrlangan nusxa ichida). fifo — yuborilgan baytlarning checksum i
  mkfifo "$work/fifo"
  sha256sum < "$work/fifo" > "$work/sum" &
  sent=0
  {
    {
      in_postgres postgres pg_basebackup -U "$DB_USERNAME" -D - -Ft -X none -c fast --compress=client-gzip \
        --label "elchi $DB_USERNAME $DB_NAME" < /dev/null || echo "$?" > "$work/read-code"
    } | {
      encrypt node scripts/backup/age.mjs encrypt "$BACKUP_AGE_RECIPIENT" || echo "$?" > "$work/encrypt-code"
    } | tee "$work/fifo"
  } | on_remote base || sent=$?
  check_stream 'asosiy nusxa olinmadi' pg_basebackup
  wait
  # shu paytgacha bo'lgan WAL ham borgandan keyingina e'lon qilinadi
  to=$(sql 'SELECT pg_walfile_name(pg_switch_wal())')
  finished=$(sql "SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD\"T\"HH24MISS\"Z\"')")
  attempt=0
  until
    ship 300
    [ -n "$newest" ] && [ "$(printf '%s\n%s\n' "$to" "$newest" | sort | head -n 1)" = "$to" ]
  do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 60 ] || fail 5 "asosiy nusxaga kerakli WAL ($to) arxivga tushmadi"
    sleep 2
  done
  step='asosiy nusxani e’lon qilish'
  on_remote publish "name='$finished.$from.$to' sum=$(cut -d' ' -f1 "$work/sum") keep_days=$keep_days" < /dev/null ||
    fail 5 'asosiy nusxa e’lon qilinmadi'
  # nusxadan OLDINGI uzilish endi ahamiyatsiz; nusxa paytida tashlangani bo'lsa e'lon qilinmasdi
  find "$state" -maxdepth 1 -name dropped ! -newer "$work/started" -delete
  rm -f "${state:?}/base-failed"
  printf 'Asosiy nusxa tayyor: %s\n' "$finished.$from.$to"
}

case "$command" in
  ship)
    ship 60
    printf 'WAL arxivi: %s, uzilish: %s\n' "${newest:-hali yo‘q}" "$gap"
    ;;
  base) base "${2:-}" ;;
  status)
    read_cluster
    remote_status
    printf 'Klaster: %s\nAsosiy nusxa: %s\nOxirgi segment: %s\n' "$cluster" "${base_name:-yo‘q}" "${newest:-yo‘q}"
    if [ -z "$base_name" ]; then
      printf 'Uzluksiz: asosiy nusxa hali yo‘q\n'
    elif [ "$gap" = - ]; then
      printf 'Uzluksiz: ha\n'
    else
      printf 'Uzluksiz: YO‘Q — %s segmenti yo‘q\n' "$gap"
    fi
    if [ -n "$newest_time" ]; then
      printf 'Baza hozir yo‘qolsa: oxirgi %s soniya yo‘qoladi\n' "$(($(date +%s) - newest_time))"
    fi
    ;;
esac
