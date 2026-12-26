#!/bin/sh
# BE-112 (T8 «Zaxira nusxa»: yo'qotish oynasi ≤ 1 soat): Postgres WAL arxivi — PROD serverda, `BACKUP_REMOTE` dagi boshqa
# serverga, shifrlangan (BE-75 dagi ochiq kalit va SSH kaliti). Vaqt nuqtasiga tiklash — scripts/pitr-restore.sh.
# docs/BE-112-WAL-PITR.md
#
#   sh scripts/wal-archive.sh ship           navbatdagi segmentlarni yuborish — har 5 daqiqada (elchi-wal-ship.timer)
#   sh scripts/wal-archive.sh base [--force] asosiy nusxa, kerak bo'lsa: yo'q, 24 soatlik yoki arxivda uzilish bor (--force — baribir)
#   sh scripts/wal-archive.sh status         zaxira serverida nima bor, uzluksizmi, hozir baza yo'qolsa qancha yo'qoladi
#   sh scripts/wal-archive.sh config         faqat .env.production dagi qiymatlarni tekshirish — postgres ni qayta yaratishdan OLDIN
#
# Kanalga (scripts/ops-alert.sh), `_firing` va tuzalgach `_resolved`: wal_archive — yangi WAL yetib bormayapti; wal_gap —
# arxivda uzilish; wal_base — asosiy nusxa eskirgan. `wal_archive_failed` — skriptning o'zi ishga tushmadi (env fayli, disk to'la).
set -eu
umask 077
LC_ALL=C
export LC_ALL

scripts_dir=$(cd "$(dirname "$0")" && pwd)
COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.prod.yml}
ENV_FILE=${APP_ENV_FILE:-.env.production}
command=${1:-ship}
case "$command" in
  ship|base|status|config) ;;
  *) printf 'wal-archive.sh ship | base [--force] | status | config\n' >&2; exit 2 ;;
esac
batch=16             # bir oqimda shuncha segment (ko'pi bilan ~0,5 GB)
base_after=85950     # oldingi nusxa BOSHLANGANIGA 24 soat bo'lsa yangisi. 7,5 daqiqa kam: taymer har 15 daqiqada qaraydi, soati surilmasin
base_max_age=93600   # 26 soat — ogohlantirish (kunlik nusxa + 2 soat, BE-74 dagi backup_stale kabi)

begun=$(date +%s)
work=
state=
step='sozlama'
tried_base=
newest= newest_time= base_name= base_time= gap=-
not_archived= # Postgres navbatga yozolmagan oxirgi segment (archive_command xatosi)

alert() { sh "$scripts_dir/ops-alert.sh" "$@"; }
# Belgi qo'yib bo'lmaydigan holatda (disk to'la, ruxsat yo'q) xabar har safar emas, soatiga bir marta ketadi
hourly() { [ "$(date +%M)" -lt 5 ]; }
# condition <nom> <buzilgan matn yoki ''> <tiklangan matn>: bir marta firing, tuzalsa resolved. Yetkazilmasa — keyingi safar qayta
condition() {
  mark="${state:?}/$1.open"
  if [ -n "$2" ]; then
    if [ -e "$mark" ]; then return 0; fi
    if touch "$state/probe" 2>/dev/null || hourly; then
      { alert "$1_firing" "$2" && touch "$mark"; } || true
    fi
  elif [ -e "$mark" ]; then
    { alert "$1_resolved" "$3" && rm -f "${state:?}/${1:?}.open"; } || true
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
  if [ "$age" -lt -5 ]; then
    text="WAL arxivining yoshi bilinmayapti: oxirgi segment vaqti kelajakda ($((-age)) daqiqa). Serverda soatni tekshiring: timedatectl"
  elif [ "$age" -ge "$max_age" ]; then
    text="WAL arxivi to‘xtadi: zaxira serveridagi oxirgi WAL $age daqiqa oldingi (chegara $max_age). Bosqich: $step. ${reason:-Sababi: journalctl -u elchi-wal-ship.}"
  fi
  condition wal_archive "$text" 'WAL arxivi yana ishlayapti'

  report_gap

  base_age=$((now - $(known_time base)))
  text=
  if [ "$base_age" -ge "$base_max_age" ]; then
    text="Bazaning yangi asosiy nusxasi $((base_age / 3600)) soatdan beri yo‘q: tiklash sekinlashadi, eski WAL o‘chmaydi. Sababi: journalctl -u elchi-wal-base."
  fi
  condition wal_base "$text" 'Bazaning asosiy nusxasi yana olindi'
}
# Uzilishni yangi asosiy nusxa tez yopib qo'yishi mumkin — shuning uchun `base` ham aytadi. Matn saqlanadi: kanal o'sha payt
# ishlamagan bo'lsa, xabar uzilish yopilgandan keyin bo'lsa ham boradi (bu vaqt oralig'iga tiklab bo'lmaydi).
report_gap() {
  text=
  if [ -e "$state/dropped" ]; then
    text="WAL arxivida uzilish: Postgres to‘xtamasligi uchun segment tashlandi ($(head -n 1 "$state/dropped")). Shu paytdan yangi asosiy nusxagacha bo‘lgan vaqtga tiklab bo‘lmaydi; nusxa o‘zi olinadi."
  elif grep -q '[0-9A-F]' "$state/gap" 2>/dev/null; then
    text="WAL arxivida uzilish: $(cat "$state/gap") segmenti yo‘q. Undan keyingi vaqtga yangi asosiy nusxagacha tiklab bo‘lmaydi; nusxa o‘zi olinadi."
  fi
  if [ -n "$text" ]; then
    printf '%s\n' "$text" > "$state/gap-text" || true
  elif [ -s "$state/gap-text" ] && [ ! -e "$state/wal_gap.open" ]; then
    text=$(cat "$state/gap-text")
  fi
  condition wal_gap "$text" 'WAL arxivi yana uzluksiz: yangi asosiy nusxa olindi'
  if [ -z "$text" ]; then rm -f "${state:?}/gap-text"; fi
}
on_exit() {
  code=$?
  trap - EXIT
  trap '' HUP INT PIPE TERM # SSH sessiyasi uzilgan yoki taymer to'xtatgan bo'lsa ham xabar ketsin
  if [ "$command" = ship ]; then
    if [ -n "$work" ] && [ -n "$state" ]; then
      report || true
    elif [ "$code" != 0 ] && hourly; then
      alert wal_archive_failed "WAL arxivi skripti ishga tushmadi (bosqich: $step, kod $code). Prodda: journalctl -u elchi-wal-ship" || true
    fi
  fi
  if [ -n "$tried_base" ] && [ "$code" != 0 ]; then touch "$state/base-failed" || true; fi
  if [ -n "$work" ]; then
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

step='env fayli'
[ -r "$ENV_FILE" ] || { printf 'XATO: env fayli o‘qilmadi: %s\n' "$ENV_FILE" >&2; exit 1; }
case "$ENV_FILE" in
  /*|./*|../*) env_path=$ENV_FILE ;;
  *) env_path=./$ENV_FILE ;;
esac
set -a
. "$env_path"
set +a

max_age=${WAL_MAX_AGE_MINUTES:-20}
case "$max_age" in ''|*[!0-9]*|0*|????*) max_age=20 ;; esac
backup_dir=${BACKUP_DIR:-backups}
step="vaqtinchalik katalog (disk to‘lami?)"
work=$(mktemp -d)
printf '' > "$work/errors"
fail() {
  printf 'XATO: %s\n' "$2" >> "$work/errors"
  exit "$1"
}
step='sozlama'
if [ "$command" != config ]; then
  mkdir -p "$backup_dir/wal"
  state=$(cd "$backup_dir/wal" && pwd)
  [ -e "$state/since" ] || touch "$state/since" ||
    fail 2 "$state ga yozib bo‘lmadi — egasi deploy foydalanuvchisi bo‘lsin (sudo bilan yurgizilganmi?)"
fi

remote=${BACKUP_REMOTE:-}
root=${remote#*:}
case "$remote" in *?:/?*) ;; *) fail 2 'BACKUP_REMOTE user@host:/katalog formatida bo‘lishi kerak' ;; esac
case "$root" in *[!A-Za-z0-9/._-]*) fail 2 'BACKUP_REMOTE katalogida faqat harf, raqam va / . _ - bo‘lsin' ;; esac
[ -n "${BACKUP_AGE_RECIPIENT:-}" ] || fail 2 'BACKUP_AGE_RECIPIENT berilmagan — WAL shifrsiz yuborilmaydi'
keep_days=${WAL_KEEP_DAYS:-7}
case "$keep_days" in ''|*[!0-9]*|0*) fail 2 'WAL_KEEP_DAYS musbat butun son bo‘lishi kerak' ;; esac

# segment yopilishi + yuborish oralig'i (5 daqiqa) + yuborish chegaradan oshmasin, aks holda ogohlantirish har safar yonib-o'chadi
max_timeout=$((max_age * 60 - 420))
if [ "$command" = config ]; then
  # xato qiymatda Postgres umuman ko'tarilmaydi — shuning uchun oldindan
  case "${WAL_ARCHIVE_MODE:-off}" in on|off) ;; *) fail 2 'WAL_ARCHIVE_MODE faqat on yoki off' ;; esac
  timeout=${WAL_ARCHIVE_TIMEOUT:-0}
  case "$timeout" in ''|*[!0-9]*|0?*|?????*) fail 2 'WAL_ARCHIVE_TIMEOUT — butun son, soniyada (birliksiz), masalan 300' ;; esac
  if [ "${WAL_ARCHIVE_MODE:-off}" = on ] && { [ "$timeout" = 0 ] || [ "$timeout" -gt "$max_timeout" ]; }; then
    fail 2 "WAL_ARCHIVE_TIMEOUT 1…$max_timeout soniya bo‘lsin (WAL_MAX_AGE_MINUTES=$max_age)"
  fi
  for value in "${WAL_SPOOL_MAX_MB:-4096}" "${WAL_SPOOL_MIN_FREE_MB:-2048}"; do
    case "$value" in *[!0-9]*|0*|?????????*) fail 2 'WAL_SPOOL_MAX_MB va WAL_SPOOL_MIN_FREE_MB — butun son, MB' ;; esac
  done
  printf 'WAL sozlamasi to‘g‘ri (arxiv: %s)\n' "${WAL_ARCHIVE_MODE:-off}"
  exit 0
fi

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
  { [ "$timeout" -gt 0 ] && [ "$timeout" -le "$max_timeout" ]; } ||
    fail 3 "WAL_ARCHIVE_TIMEOUT 1…$max_timeout soniya bo‘lsin (hozir $timeout): busiz yo‘qotish oynasi kafolatlanmaydi"
  if [ "${info#*|}" != - ]; then not_archived=${info#*|}; fi
}

# Quvur (o'qish | shifrlash | zaxira serveri) natijasi. Bittasi yiqilsa qo'shnilari ham uziladi — shuning uchun hamma kod aytiladi
check_stream() { # <nima bo'lmadi> <birinchi bosqich nomi>
  [ "$sent" != 255 ] || fail 4 "$1: zaxira serveriga ulanib bo‘lmadi (SSH)"
  if [ "$sent" != 0 ] || [ -e "$work/read-code" ] || [ -e "$work/encrypt-code" ]; then
    fail 4 "$1 (chiqish kodlari: $2 $(cat "$work/read-code" 2>/dev/null || echo 0), shifrlash $(cat "$work/encrypt-code" 2>/dev/null || echo 0), zaxira serveri $sent)"
  fi
}

# Bitta klaster navbati bo'shaguncha: ro'yxat → tar → shifrlash → zaxira serveri. Prodda faqat u yerda qabul qilingani o'chadi.
send_queue() {
  while :; do
    step='navbat'
    in_spool 'cd "$1" 2>/dev/null || exit 0
      ls | grep "[.]gz$" | sort | head -n "$2"' "$cluster" "$batch" < /dev/null > "$work/spool" ||
      fail 3 'WAL navbati o‘qilmadi (postgres konteyneri)'
    grep -E '^[0-9A-F]{8}([0-9A-F]{16})?(\.(history|partial))?\.gz$' "$work/spool" > "$work/names" || return 0
    step='zaxira serveriga yuborish'
    sent=0
    {
      {
        # shellcheck disable=SC2046
        in_spool 'cd "$1" && shift && tar -cf - -- "$@"' "$cluster" $(cat "$work/names") < /dev/null ||
          echo "$?" > "$work/read-code"
      } | {
        encrypt sh scripts/backup/wal-crypt.sh encrypt "$BACKUP_AGE_RECIPIENT" || echo "$?" > "$work/encrypt-code"
      }
    } | on_remote receive > "$work/reply" || sent=$?
    check_stream 'WAL yuborilmadi' navbat
    sed -n 's/^qabul \(.*\)\.age$/\1/p' "$work/reply" | grep -Fxf "$work/names" > "$work/accepted" ||
      fail 6 'zaxira serverining javobi tushunarsiz'
    # shellcheck disable=SC2046
    in_spool 'cd "$1" && shift && rm -f -- "$@"' "$cluster" $(cat "$work/accepted") < /dev/null ||
      fail 3 'yuborilgan WAL navbatdan o‘chmadi'
    if [ "$cluster" = "$current" ]; then
      read_status "$work/reply"
      answered=1
    fi
  done
}
ship() { # <qulfni kutish, s>
  exec 9> "$state/lock"
  flock -w "$1" 9 || fail 7 'oldingi yuborish hali tugamagan'
  read_cluster
  current=$cluster
  answered=
  step='navbat'
  in_spool '[ "$(stat -c %U .)" = postgres ] || chown postgres: .
    if [ -e dropped ]; then sed "s/^/dropped /" dropped; fi
    for dir in [0-9]*; do if [ -d "$dir" ]; then echo "klaster $dir"; fi; done' < /dev/null > "$work/clusters" ||
    fail 3 'WAL navbati o‘qilmadi (postgres konteyneri)'
  if grep -q '^dropped ' "$work/clusters"; then
    sed -n 's/^dropped //p' "$work/clusters" > "$state/dropped"
    in_spool 'rm -f ./dropped' < /dev/null
  fi
  # Baza yangidan yaratilgan bo'lsa (initdb), eskisining yuborilmagan WAL i — uning oxirgi daqiqalarining yagona nusxasi:
  # avval u, o'z papkasiga ketadi
  for cluster in $(sed -n 's/^klaster \([0-9][0-9]*\)$/\1/p' "$work/clusters" | grep -vx "$current") $current; do
    send_queue
    if [ "$cluster" != "$current" ]; then
      in_spool 'rmdir -- "$1"' "$cluster" < /dev/null || true
      printf 'Oldingi klaster %s ning qolgan WAL i yuborildi\n' "$cluster"
    fi
  done
  if [ -z "$answered" ]; then remote_status; fi
  exec 9>&-
}
# Skript ishlamasa Postgres segmentlarni arxivsiz qoldiradi va «arxivlandi» deb hisoblaydi — buni faqat shu yerda bilsa bo'ladi
check_script() {
  in_postgres -u postgres postgres sh -c 'sh -n "${WAL_SPOOL_SCRIPT:-/opt/elchi-wal/spool.sh}"' < /dev/null ||
    fail 3 'archive_command skripti ishlamaydi (deploy/wal/spool.sh yo‘q, o‘qilmaydi yoki xato): yangi WAL ARXIVLANMAYAPTI'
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
  check_script
  report_gap
  if [ "${1:-}" != --force ]; then
    if [ -n "$(find "$state/dropped" -mmin -10 2>/dev/null)" ]; then
      # nusxaning o'z WAL i ham tashlanadi — e'lon qilib bo'lmasdi
      printf 'Postgres hozir ham segment tashlayapti — nusxa keyinroq: avval diskni bo‘shating\n'
      exit 0
    fi
    since=$(cat "$state/base-begun" 2>/dev/null || true)
    case "$since" in ''|*[!0-9]*) since=${base_time:-0} ;; esac
    if [ -n "$base_name" ] && [ "$gap" = - ] && [ ! -e "$state/dropped" ] && [ $((begun - since)) -lt "$base_after" ]; then
      printf 'Yangi asosiy nusxa kerak emas: %s\n' "$base_name"
      exit 0
    fi
  fi
  step='asosiy nusxa'
  tried_base=1
  touch "$work/started"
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
  # +1 s: nomda soniyaning kasri yo'q, nusxa esa shu vaqtdan keyin tugagan bo'lib qolmasin
  finished=$(sql "SELECT to_char((now() + interval '1 second') AT TIME ZONE 'UTC', 'YYYYMMDD\"T\"HH24MISS\"Z\"')")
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
  printf '%s\n' "$begun" > "$state/base-begun"
  rm -f "${state:?}/base-failed"
  printf 'Asosiy nusxa tayyor: %s\n' "$finished.$from.$to"
}

case "$command" in
  ship)
    ship 60
    check_script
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
