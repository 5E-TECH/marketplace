#!/bin/sh
# BE-40: prodni yangi bo'sh bazaga o'tkazadi. Tashqi arxivsiz (BACKUP_REMOTE yo'q) ham yuradi: zaxira shu serverda qoladi,
# T8 bo'yicha tashqi arxiv — qarz. Tashqi server bor bo'lsa — launch-fresh-db.sh.
#
#   cd /srv/marketplace && sh scripts/switch-fresh-db.sh <yangi_baza>           # hisobot, hech narsa o'zgarmaydi
#   cd /srv/marketplace && sh scripts/switch-fresh-db.sh <yangi_baza> --apply   # o'tadi, xatoda o'zi orqaga qaytadi
#
# Tartib: zaxira → bo'sh baza → yangi sozlama tekshiriladi → servislar to'xtaydi → eski xabarlar chetga → sozlama almashadi
# → servislar ko'tariladi → tekshiruv. Eski baza va navbatdagi xabar hech qachon o'chirilmaydi.
# Repo ochiq, Actions logini hamma o'qiydi: ekranga faqat nom, son va holat; docker va skriptlar chiqishi — serverdagi logga.
set -eu
umask 077
exec < /dev/null

new_db=${1:-}
mode=${2:-}
case "$new_db" in
  '' | postgres | template* | [!a-z]* | *[!a-z0-9_]*) new_db='' ;;
esac
if [ -z "$new_db" ] || [ "${#new_db}" -gt 40 ] || { [ -n "$mode" ] && [ "$mode" != --apply ]; }; then
  printf 'Foydalanish: sh scripts/switch-fresh-db.sh <yangi_baza> [--apply]; nom — kichik lotin harf, raqam, _ (40 gacha)\n' >&2
  exit 2
fi
script_dir=$(cd "$(dirname "$0")" && pwd)
if [ ! -f .env.production ] || [ ! -f docker-compose.prod.yml ]; then
  printf 'Prod papkasida yurgizing: .env.production va docker-compose.prod.yml topilmadi\n' >&2
  exit 2
fi
env_file=$(readlink -f .env.production)
stamp=$(date -u +%Y%m%d%H%M%S)
next="$env_file.yangi-$stamp"
copy="$env_file.oldin-$stamp"
restore="$env_file.qaytarish-$stamp" # huquqlari bilan nusxa: orqaga qaytish — bitta `mv`, disk to'la bo'lsa ham o'tadi
lock="$env_file.lock"
log=/dev/null
switched=''
aside_done=''
problems=''

# SSH uzilsa ham (yopiq stdout) skript o'rtada to'xtamasin
say() {
  printf '%s\n' "$1" 2> /dev/null || :
  printf '%s\n' "$1" >> "$log"
}
say_lines() { while IFS= read -r line; do say "$line"; done; }
problem() {
  problems=1
  say "TO‘SIQ: $1"
}
die() {
  say "XATO: $1"
  exit 1
}
compose() { timeout 600 docker compose --env-file .env.production -f docker-compose.prod.yml "$@" 2>> "$log"; }
sql() { compose exec -T postgres psql -X -U "$db_user" -d "$1" -v ON_ERROR_STOP=1 -tAc "$2"; } # <baza> <so'rov>

# Compose kabi o'qiydi (validate-production-env.sh dagi bilan bir xil). Fayl `.` bilan o'qilmaydi: qiymat bo'lagi xato matnida chiqardi
env_value() {
  sed -n "s/^$1=[[:space:]]*//p" "$env_file" | tail -n 1 | sed -e 's/^"\([^"]*\)".*$/\1/;t' \
    -e "s/^'\([^']*\)'.*\$/\1/;t" -e 's/^#.*$//' -e 's/[[:space:]]#.*$//' -e 's/[[:space:]]*$//'
}
state() { # bor / bo'sh / yo'q; bayroqda yoqilgan-yoqilmagani ham
  value=$(env_value "$1")
  if ! grep -q "^$1=" "$env_file"; then
    echo 'yo‘q'
  elif [ -z "$value" ]; then
    echo 'bo‘sh'
  else
    case "$value" in
      on | true) echo 'bor (yoqilgan)' ;;
      off | false) echo 'bor (o‘chiq)' ;;
      *) echo 'bor' ;;
    esac
  fi
}
env_set() { # <nom> <qiymat> — qiymat argumentda emas, muhitda: `ps` da ko'rinmaydi
  key=$1 value=$2 awk 'BEGIN { k = ENVIRON["key"] "=" }
    index($0, k) == 1 { if (!done) print k ENVIRON["value"]; done = 1; next }
    { print }
    END { if (!done) print k ENVIRON["value"] }' "$next" > "$next.tmp"
  mv "$next.tmp" "$next"
}
install_env() { # <manba> — huquqlari o'zgarmay, bir yo'la almashadi
  cp -p "$env_file" "$env_file.tmp-$stamp" && cat "$1" > "$env_file.tmp-$stamp" && mv "$env_file.tmp-$stamp" "$env_file"
}
random_hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }

new_db_state() {
  exists=$(sql postgres "SELECT count(*) FROM pg_database WHERE datname = '$new_db'") || return 1
  if [ "$exists" = 0 ]; then
    echo 'yo‘q'
    return
  fi
  objects=$(sql "$new_db" "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'") || return 1
  if [ "$objects" = 0 ]; then echo 'bo‘sh'; else echo 'bo‘sh emas'; fi
}

# Navbatdagi eski xabarlar. Hodisa va so'rovlarda eski baza ID lari bor, takrorni ushlaydigan `processed_event` yangi bazada
# bo'sh: servislar ularni yangi bazaga yozib qo'yardi. Hech kim tinglamagan navbatda (identity) eski so'rovlar ham yig'ilgan.
queues() { compose exec -T rabbitmq rabbitmqctl -q list_queues name messages; }
waiting() { # xabari bor navbatlar: «nom son»; chetga olinganlari kirmaydi
  list=$(queues) || return 1
  printf '%s\n' "$list" | awk '$1 !~ /\.(eski|yangi)-[0-9]+$/ && $2 ~ /^[0-9]+$/ && $2 > 0 { print $1, $2 }'
}
move() { # <manba>=<manzil> … Skript stdin orqali: konteyner foydalanuvchisi bu papkani o'qiy olmasligi mumkin
  compose run --rm -T --no-deps monitor node --input-type=module - "$@" < "$script_dir/rmq-move.mjs" >> "$log"
}
set_aside() { # <qo'shimcha>; takror: `.retry` dagi xabar 10 s da asosiy navbatga qaytadi
  tries=0
  while :; do
    busy=$(waiting) || return 1
    [ -n "$busy" ] || return 0
    tries=$((tries + 1))
    [ "$tries" -le 5 ] || return 1
    # shellcheck disable=SC2046
    move $(printf '%s\n' "$busy" | awk -v s="$1" '{ print $1 "=" $1 "." s }') || return 1
  done
}
set_aside_list() { # <qo'shimcha>: chetga olingan navbatlar, «nom son»
  list=$(queues) || return 1
  printf '%s\n' "$list" | awk -v s=".$1" 'substr($1, length($1) - length(s) + 1) == s { print $1, $2 }'
}
say_aside() { # <qo'shimcha>
  found=$(set_aside_list "$1") || return 1
  printf '%s\n' "${found:-xabar yo‘q}" | sed -e 's/^/   /' -e 's/ \([0-9]*\)$/: \1/' | say_lines
}
bring_back() { # <qo'shimcha>
  found=$(set_aside_list "$1") || return 1
  [ -n "$found" ] || return 0
  # shellcheck disable=SC2046
  move $(printf '%s\n' "$found" | awk -v s=".$1" '{ print $1 "=" substr($1, 1, length($1) - length(s)) }')
}

readiness() { # <muddat, soniya>: ekranga faqat xulosa, qolgani logga
  code=0
  result=$(DEPLOY_READY_TIMEOUT=$1 sh "$script_dir/deploy-readiness.sh" 2>> "$log") || code=1
  printf '%s\n' "$result" >> "$log"
  printf '%s\n' "$result" | grep -E '^(TAYYOR EMAS|Hamma servis)' | say_lines
  return "$code"
}
api="const api = (path, init) => fetch('http://127.0.0.1:3000/api/v1/auth/' + path, { signal: AbortSignal.timeout(15000), ...init });"
login_mode() {
  compose exec -T api-gateway node -e "$api
    api('login-methods').then(async (r) => {
      const on = r.ok ? (await r.json()).data?.smsLogin : undefined;
      console.log(typeof on === 'boolean' ? 'smsLogin: ' + on : 'HTTP ' + r.status);
    }).catch(() => console.log('javob yo‘q'))" || echo 'gateway ishlamayapti'
}
admin_login() { # raqam va parol konteyner muhitidan; faqat HTTP kodi chiqadi
  compose exec -T api-gateway node -e "$api
    const { SEED_ADMIN_PHONE: phone, SEED_ADMIN_PASSWORD: password } = process.env;
    api('login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone, password }) })
      .then((r) => console.log('HTTP ' + r.status)).catch(() => console.log('javob yo‘q'))" || echo 'gateway ishlamayapti'
}
verify() {
  login=$(login_mode)
  say "GET /auth/login-methods → $login"
  tries=0 # seed identity navbatni tinglay boshlagandan keyin yoziladi
  while :; do
    admins=$(sql "$new_db" "SELECT count(*) FROM identity.users WHERE role = 'SUPERADMIN'") || admins='o‘qilmadi'
    tries=$((tries + 1))
    if [ "$admins" = 1 ] || [ "$tries" -ge 6 ]; then break; fi
    sleep 5
  done
  say "Yangi bazada SUPERADMIN: $admins"
  [ "$login" = 'smsLogin: false' ] && [ "$admins" = 1 ]
}

rollback() {
  say 'ORQAGA QAYTISH: eski sozlama va eski baza qaytarilyapti'
  undone=''
  # shellcheck disable=SC2086
  if mv "$restore" "$env_file" && compose stop $apps >> "$log"; then
    # yangi baza bilan yozilgan xabar ham eski bazaga tushmasin (eskilari hali chetga olinmagan bo'lsa — navbatdagi hammasi eski)
    { { [ -z "$aside_done" ] || set_aside "yangi-$stamp"; } && bring_back "eski-$stamp"; } ||
      undone="$undone navbatdagi eski xabarlar (.eski-$stamp);"
    # nom bo'shaydi — qayta urinish mumkin; baza o'chirilmaydi. To'xtagan servisning migratsiyasi bazada hali tugamagan bo'lishi mumkin
    if [ "$(new_db_state)" != 'bo‘sh' ]; then
      sql postgres "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$new_db'" >> "$log" || :
      if sql postgres "ALTER DATABASE \"$new_db\" RENAME TO \"${new_db}_xato_$stamp\"" >> "$log"; then
        say "Chala yangi baza: ${new_db}_xato_$stamp"
      else
        undone="$undone chala yangi baza nomi;"
      fi
    fi
  else
    # yangi baza bilan ishlayotgan servis qolgan bo'lishi mumkin: eski xabarlar unga berilmaydi
    undone="$undone eski sozlama yoki servislarni to‘xtatish; navbatdagi eski xabarlar (.eski-$stamp);"
  fi
  # shellcheck disable=SC2086
  compose up -d $apps >> "$log" || undone="$undone servislarni ko‘tarish;"
  if [ -n "$undone" ]; then
    say "DIQQAT, qo‘lda tuzatiladi:$undone"
    say "Eski sozlama nusxasi: .env.production.oldin-$stamp. Tartib: docs/BE-40-ISHGA-TUSHIRISH.md, 8-bo‘lim"
  else
    say 'Eski holat qaytarildi: servislar yana eski bazada, xabarlar joyida'
  fi
  if [ -n "$(set_aside_list "yangi-$stamp")" ]; then
    say 'Yangi bazadan qolgan xabarlar chetda (o‘chirilmadi):'
    say_aside "yangi-$stamp"
  fi
}
on_exit() {
  code=$?
  trap '' EXIT HUP INT TERM PIPE
  set +e
  if [ -n "$switched" ]; then
    rollback
    code=1
  fi
  rm -f "$next" "$next.tmp" "$env_file.tmp-$stamp" "$restore"
  if [ "$code" -ne 0 ] && [ "$log" != /dev/null ]; then say "Tafsilot serverda: $log"; fi
  exit "$code"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# SSH uzilsa skript serverda davom etadi (pastda), GitHub esa yangisini boshlay oladi: ikkinchisi birinchisining sozlamasini
# «eski» deb saqlab qolmasin
if [ "$mode" = --apply ]; then
  exec 9> "$lock"
  flock -n 9 || die 'boshqa o‘tish yuryapti — tugagach hisobotni yurgizing'
elif [ -e "$lock" ] && ! flock -n "$lock" true; then
  say 'DIQQAT: hozir o‘tish yuryapti — hisobot chala bo‘lishi mumkin'
fi

# ── Hisobot: faqat o'qiydi ──
old_db=$(env_value DB_NAME)
db_user=$(env_value DB_USERNAME)
if [ -z "$old_db" ] || [ -z "$db_user" ]; then die 'DB_NAME yoki DB_USERNAME yo‘q'; fi
sql "$old_db" 'SELECT 1' > /dev/null || die 'Postgres javob bermadi yoki hozirgi baza ochilmadi'
apps=$(compose config --services | grep -E '^(api-gateway|monitor|elchi-integration|[a-z-]+-service)$') || die 'servislar ro‘yxati o‘qilmadi'

say '— Servislar —'
readiness 1 || :
say "GET /auth/login-methods → $(login_mode)"
identity_log=$(compose logs --no-color --no-log-prefix --tail 3000 identity-service) || identity_log=''
for cause in 'eski rollar bor' 'Config validation error' 'password authentication failed' 'ECONNREFUSED'; do
  if printf '%s\n' "$identity_log" | grep -qF "$cause"; then found=ha; else found='yo‘q'; fi
  say "identity-service logida «$cause»: $found"
done

say '— Hozirgi baza —'
if [ -n "$(sql "$old_db" "SELECT to_regclass('identity.users')")" ]; then
  sql "$old_db" 'SELECT role, count(*) FROM identity.users GROUP BY role ORDER BY role' | tr '|' ' ' |
    awk '$1 ~ /^[A-Z_]+$/ && $2 ~ /^[0-9]+$/ { print "identity.users " $1 ": " $2 }' | say_lines
else
  say 'identity.users: jadval yo‘q'
fi
# Elchi takrorni `mp-order:<buyurtma ID>` bo'yicha tekshiradi, yangi bazada ID 1 dan boshlanadi
if [ -n "$(sql "$old_db" "SELECT 1 FROM information_schema.columns WHERE table_schema = 'checkout' AND table_name = 'sales_order' AND column_name = 'source'")" ]; then
  orders=$(sql "$old_db" 'SELECT count(*) FROM checkout.sales_order WHERE source IS NOT NULL') || orders='o‘qilmadi'
  say "Lid buyurtmalari (0 bo‘lmasa Elchi kaliti mp-order:<ID> takrorlanishi mumkin): $orders"
fi
size=$(sql "$old_db" 'SELECT pg_database_size(current_database()) / 1048576')
say "Hajmi: $size MB; diskda bo‘sh joy: $(df -Pm . | awk 'NR == 2 { print $4 }') MB"

say '— Navbatda kutayotgan xabarlar —'
busy=$(queues) || die 'RabbitMQ navbatlari o‘qilmadi' # oldin chetga olinganlari (.eski-…) ham ko'rinadi
busy=$(printf '%s\n' "$busy" | awk '$2 ~ /^[0-9]+$/ && $2 > 0 { print $1 ": " $2 }')
printf '%s\n' "${busy:-yo‘q}" | say_lines

say '— Sozlamalar —'
for name in BACKUP_REMOTE ELCHI_PLATFORM_MARKET_ID ELCHI_PARTNER_API_KEY ELCHI_WEBHOOK_SECRET SEED_ADMIN_PHONE \
  SEED_ADMIN_PASSWORD LEAD_PHONE_OPERATOR_CODES LEAD_LANDING_BASE_URL SITE_ORDER_CONFIRM_URL SMS_LOGIN \
  OPERATOR_PHONE_REVEAL LEAD_OUTBOX_RELAY ELCHI_OUTBOX_RELAY DB_AUTO_MIGRATE; do
  say "$name: $(state "$name")"
done

if [ "$old_db" = "$new_db" ]; then
  say '— Natija —'
  say "Prod allaqachon $new_db bazasida — sozlama va bazaga tegilmaydi"
  if ! verify; then
    [ "$mode" = --apply ] || die 'yangi baza tekshiruvdan o‘tmadi — --apply servislarni qayta ko‘taradi'
    # o'tish o'rtasida server o'chgan: sozlama yangi, servislar to'xtagan
    say 'Servislar qayta ko‘tarilyapti'
    # shellcheck disable=SC2086
    compose up -d $apps > /dev/null || die 'servislar ko‘tarilmadi'
    readiness "${DEPLOY_READY_TIMEOUT:-300}" || die 'hamma servis tayyor bo‘lmadi'
    verify || die 'yangi baza tekshiruvdan o‘tmadi (docs/BE-40-ISHGA-TUSHIRISH.md, 8-bo‘lim)'
  fi
  say OTISH_TUGADI
  exit 0
fi

say '— O‘tish shartlari —'
fresh=$(new_db_state) || die 'yangi baza holati o‘qilmadi'
say "Yangi baza $new_db: $fresh"
if [ "$fresh" = 'bo‘sh emas' ]; then problem "$new_db bo‘sh emas — boshqa nom bering"; fi
if [ "$(env_value DB_HOST)" != postgres ]; then problem 'DB_HOST — compose dagi postgres emas'; fi
# Bo'sh bazada jadvallarni servislarning o'zi yaratadi
if [ "$(env_value DB_AUTO_MIGRATE)" = false ]; then problem 'DB_AUTO_MIGRATE o‘chiq — yangi bazada jadvallar yaratilmaydi'; fi
if grep -Eq '^DB_USERNAME_[A-Z_]+=.+' "$env_file"; then problem 'servis DB rollari yoqilgan (BE-36) — yangi baza qo‘lda tayyorlanadi'; fi
seed_phone=$(env_value SEED_ADMIN_PHONE)
if [ -n "$seed_phone" ]; then
  say 'Superadmin raqami: .env.production dan'
else
  seed_phone=$(sql "$old_db" "SELECT phone FROM identity.users WHERE role = 'SUPERADMIN' AND is_active AND NOT is_blocked
    AND NOT is_deleted ORDER BY created_at, id LIMIT 1") || seed_phone=''
  if [ -n "$seed_phone" ]; then say 'Superadmin raqami: eski bazadagi eng eski faol SUPERADMIN'; fi
fi
if [ -z "$seed_phone" ]; then
  problem 'superadmin raqami yo‘q: .env.production da ham, eski bazada ham'
elif ! printf '%s\n' "$seed_phone" | grep -Eqx '\+998[0-9]{9}'; then
  problem 'superadmin raqami +998 va 9 raqam emas — servislar ko‘tarilmaydi'
fi
if [ -n "$(env_value SEED_ADMIN_PASSWORD)" ]; then
  say 'Superadmin paroli: .env.production dan'
else
  say 'Superadmin paroli: yangi, tasodifiy — faqat .env.production ga yoziladi'
fi

if [ "$mode" != --apply ]; then
  if [ -n "$problems" ]; then say 'Natija: to‘siq bor, --apply to‘xtaydi'; else say 'Natija: to‘siq yo‘q, --apply mumkin'; fi
  say 'Hech narsa o‘zgarmadi'
  say OTISH_TUGADI
  exit 0
fi
[ -z "$problems" ] || die 'to‘siq bor — hech narsa o‘zgarmadi'

# ── O'tish ──
trap '' HUP PIPE # SSH uzilsa ham oxirigacha boradi: yo yangi baza tekshirilgan, yo eskisi qaytarilgan
backup_dir=$(env_value BACKUP_DIR)
backup_dir=${backup_dir:-backups}
mkdir -p "$backup_dir"
log="$backup_dir/switch-fresh-db-$stamp.log"

say '— O‘tish —'
# BACKUP_NAME: kunlik nusxalar muddati (BACKUP_KEEP_DAYS) bu nusxani o'chirmasin
BACKUP_NAME=elchi-arxiv sh "$script_dir/db-backup.sh" >> "$log" 2>&1 || die 'zaxira olinmadi — hech narsa o‘zgarmadi'
say '1. Eski baza zaxirasi olindi (shu serverda, elchi-arxiv-…)'

if [ "$fresh" = 'yo‘q' ]; then
  sql postgres "CREATE DATABASE \"$new_db\" OWNER \"$db_user\"" >> "$log" || die 'yangi baza yaratilmadi — sozlama o‘zgarmadi'
fi
say "2. Bo‘sh baza tayyor: $new_db"

cat "$env_file" > "$next"
env_set DB_NAME "$new_db"
env_set JWT_SECRET "$(random_hex 32)"
env_set JWT_REFRESH_SECRET "$(random_hex 32)"
env_set SMS_LOGIN off
env_set OPERATOR_PHONE_REVEAL on
env_set LEAD_OUTBOX_RELAY on
if [ -z "$(env_value SEED_ADMIN_PHONE)" ]; then env_set SEED_ADMIN_PHONE "$seed_phone"; fi
if [ -z "$(env_value SEED_ADMIN_PASSWORD)" ]; then env_set SEED_ADMIN_PASSWORD "$(random_hex 12)"; fi
sed '/^SITE_ORDER_CONFIRM_URL=/d' "$next" > "$next.tmp"
mv "$next.tmp" "$next"
checked=$(sh "$script_dir/validate-production-env.sh" "$next" 2>&1) || {
  # xato qatorida faqat sozlama nomi bor (validate-production-env.sh)
  die "sozlama tekshiruvdan o‘tmadi — hech narsa o‘zgarmadi: $(printf '%s\n' "$checked" | tail -n 1)"
}
{ cat "$env_file" > "$copy" && cp -p "$env_file" "$restore"; } || die 'sozlama nusxasi olinmadi — hech narsa o‘zgarmadi'
say "3. Yangi sozlama tekshirildi, eskisining nusxasi: .env.production.oldin-$stamp"

switched=1 # shu yerdan keyin har qanday xato — orqaga
# shellcheck disable=SC2086
compose stop $apps >> "$log" || die 'servislar to‘xtamadi'
set_aside "eski-$stamp" || die 'navbatdagi eski xabarlar chetga olinmadi'
aside_done=1
say '4. Servislar to‘xtadi, navbatdagi eski xabarlar chetga olindi (o‘chirilmadi):'
say_aside "eski-$stamp" || die 'chetdagi navbatlar o‘qilmadi'

install_env "$next" || die '.env.production yozilmadi'
# Faqat shu sozlamani o'qiydigan servislar (va baza): Caddy domeni GitHub secret'ida bo'lishi mumkin — butun stack
# ko'tarilsa u domensiz qolardi (NAVBATCHI)
# shellcheck disable=SC2086
compose up -d $apps >> "$log" || die 'servislar yangi sozlama bilan ko‘tarilmadi'
say '5. Servislar yangi baza bilan ko‘tarildi'
readiness "${DEPLOY_READY_TIMEOUT:-300}" || die 'hamma servis tayyor bo‘lmadi'
verify || die 'yangi baza tekshiruvdan o‘tmadi'
switched=''

admin=$(admin_login)
say "Superadmin bilan kirish: $admin"
case "$admin" in
  'HTTP 2'*) ;;
  *) say 'DIQQAT: superadmin kira olmadi — o‘tish qaytarilmadi; raqam va parolni .env.production da tekshiring (docs/BE-40-ISHGA-TUSHIRISH.md, 7-bo‘lim)' ;;
esac
say "TAYYOR: prod $new_db bazasida. Eski baza o‘chirilmadi."
say 'Superadmin raqami va paroli serverda, .env.production: SEED_ADMIN_PHONE, SEED_ADMIN_PASSWORD. Birinchi kirishdan keyin parolni almashtiring va ikkala qatorni o‘chiring'
if [ -z "$(env_value BACKUP_REMOTE)" ]; then say 'QARZ: eski baza arxivi faqat shu serverda — tashqi server kerak (T8, TC4)'; fi
say OTISH_TUGADI
