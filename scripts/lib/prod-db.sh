# shellcheck shell=sh
# BE-40: prod bazasi va sozlamasi bilan ishlaydigan skriptlar uchun umumiy qism (switch-fresh-db.sh, restore-geo.sh).
# Ulash: script_dir=…; . "$script_dir/lib/prod-db.sh" — prod papkasida (/srv/marketplace).
# Repo ochiq, Actions logini hamma o'qiydi: `say` bilan faqat nom, son va holat; docker va skriptlar chiqishi — "$log" ga.
umask 077
exec < /dev/null

if [ ! -f .env.production ] || [ ! -f docker-compose.prod.yml ]; then
  printf 'Prod papkasida yurgizing: .env.production va docker-compose.prod.yml topilmadi\n' >&2
  exit 2
fi
env_file=$(readlink -f .env.production)
stamp=$(date -u +%Y%m%d%H%M%S)
next="$env_file.yangi-$stamp"
restore="$env_file.qaytarish-$stamp" # huquqlari bilan nusxa: orqaga qaytish — bitta `mv`, disk to'la bo'lsa ham o'tadi
lock="$env_file.lock"
log=/dev/null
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
sql_read() { # <baza> <so'rov> — yozishga urinish xato beradi
  compose exec -T -e PGOPTIONS='-c default_transaction_read_only=on' postgres \
    psql -X -U "$db_user" -d "$1" -v ON_ERROR_STOP=1 -tAc "$2"
}

# Compose kabi o'qiydi (validate-production-env.sh dagi bilan bir xil). Fayl `.` bilan o'qilmaydi: qiymat bo'lagi xato matnida chiqardi
env_value() { # <nom> [fayl]
  sed -n "s/^$1=[[:space:]]*//p" "${2:-$env_file}" | tail -n 1 | sed -e 's/^"\([^"]*\)".*$/\1/;t' \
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
env_set() { # <nom> <qiymat> — "$next" da; qiymat argumentda emas, muhitda: `ps` da ko'rinmaydi
  key=$1 value=$2 awk 'BEGIN { k = ENVIRON["key"] "=" }
    index($0, k) == 1 { if (!done) print k ENVIRON["value"]; done = 1; next }
    { print }
    END { if (!done) print k ENVIRON["value"] }' "$next" > "$next.tmp"
  mv "$next.tmp" "$next"
}
check_next_env() { # "$next" ni tekshiradi; xato qatorida faqat sozlama nomi bor (validate-production-env.sh)
  checked=$(sh "$script_dir/validate-production-env.sh" "$next" 2>&1) ||
    die "sozlama tekshiruvdan o‘tmadi — hech narsa o‘zgarmadi: $(printf '%s\n' "$checked" | tail -n 1)"
}
install_env() { # <manba> — huquqlari o'zgarmay, bir yo'la almashadi
  cp -p "$env_file" "$env_file.tmp-$stamp" && cat "$1" > "$env_file.tmp-$stamp" && mv "$env_file.tmp-$stamp" "$env_file"
}

# SSH uzilsa skript serverda davom etadi, GitHub esa yangisini boshlay oladi: ikkinchisi birinchisining sozlamasini «eski» deb
# saqlab qolmasin
take_lock() { # <--apply yoki bo'sh>
  if [ "$1" = --apply ]; then
    exec 9> "$lock"
    flock -n 9 || die 'boshqa o‘tish yuryapti — tugagach hisobotni yurgizing'
  elif [ -e "$lock" ] && ! flock -n "$lock" true; then
    say 'DIQQAT: hozir o‘tish yuryapti — hisobot chala bo‘lishi mumkin'
  fi
}
start_log() { # <nom>: xom chiqish serverda qoladi. SSH uzilsa ham skript oxirigacha boradi
  trap '' HUP PIPE
  backup_dir=$(env_value BACKUP_DIR)
  backup_dir=${backup_dir:-backups}
  mkdir -p "$backup_dir"
  log="$backup_dir/$1-$stamp.log"
}

readiness() { # <muddat, soniya>: ekranga faqat xulosa, qolgani logga
  code=0
  result=$(DEPLOY_READY_TIMEOUT=$1 sh "$script_dir/deploy-readiness.sh" 2>> "$log") || code=1
  printf '%s\n' "$result" >> "$log"
  printf '%s\n' "$result" | grep -E '^(TAYYOR EMAS|Hamma servis)' | say_lines
  return "$code"
}

db_user=$(env_value DB_USERNAME)

# ── Viloyat va tumanlar (integration.geo_cache) ──
# Kesh bo'sh bo'lsa elchi-integration uni Elchi Partner API dan oladi; Elchi rad etsa GET /regions — 500
geo_counts() { # <baza>: «viloyat 14 (SOATO bor: 14), tuman 200 (SOATO bor: 199), o‘chirilgan 3», jadval yo'q bo'lsa xato
  sql_read "$1" "SELECT format('viloyat %s (SOATO bor: %s), tuman %s (SOATO bor: %s), o‘chirilgan %s',
    count(*) FILTER (WHERE kind = 'region' AND NOT is_deleted), count(nullif(sato_code, '')) FILTER (WHERE kind = 'region' AND NOT is_deleted),
    count(*) FILTER (WHERE kind = 'district' AND NOT is_deleted), count(nullif(sato_code, '')) FILTER (WHERE kind = 'district' AND NOT is_deleted),
    count(*) FILTER (WHERE is_deleted)) FROM integration.geo_cache"
}
# elchi-integration bilan bir xil so'rov va javob o'qish (elchi-api.client.ts: request, list, requiredGeoValue). Chiqadi: HTTP
# kodi yoki xato turi, qatorlar va to'liqmas qatorlar soni — javob matni, manzil va kalit emas. Oxirgi qator — ELCHI_GEO_OK
# yoki ELCHI_GEO_XATO
elchi_geo() {
  compose exec -T elchi-integration node -e "
    const base = String(process.env.ELCHI_PARTNER_API_URL).replace(/\/+\$/, '');
    const kinds = { ENOTFOUND: 'DNS', EAI_AGAIN: 'DNS', ECONNREFUSED: 'ulanish rad etildi', ECONNRESET: 'ulanish uzildi',
      ETIMEDOUT: 'timeout', UND_ERR_CONNECT_TIMEOUT: 'timeout', ENETUNREACH: 'tarmoq yo‘q', EHOSTUNREACH: 'tarmoq yo‘q' };
    const has = (row, keys) => keys.some((key) => row?.[key] != null && String(row[key]).trim());
    const soato = ['sato_code', 'soato_code', 'soato', 'sato'];
    const check = async (path, fields) => {
      const say = (text, ok) => { console.log('Elchi GET ' + path + ' → ' + text); return ok; };
      let response, text;
      try {
        response = await fetch(base + path, { headers: { 'content-type': 'application/json', 'x-api-key': process.env.ELCHI_PARTNER_API_KEY },
          signal: AbortSignal.timeout(15000) });
        text = await response.text();
      } catch (e) {
        const code = e?.cause?.code ?? '';
        return say(e?.name === 'TimeoutError' ? 'timeout (15 s)' : kinds[code] ?? (/CERT|TLS|SSL|ALTNAME/.test(code) ? 'TLS' : 'ulanish xatosi'), false);
      }
      const status = 'HTTP ' + response.status;
      if (!response.ok) return say(status, false);
      let body;
      try { body = JSON.parse(text); } catch { return say(status + ', JSON emas', false); }
      const rows = [body, body?.data, body?.data?.data].find(Array.isArray) ?? [];
      const missing = fields.map(([label, keys]) => [label, rows.filter((row) => !has(row, keys)).length]).filter(([, n]) => n);
      return say([status, rows.length + ' qator', ...missing.map(([label, n]) => label + ' yo‘q: ' + n)].join(', '), rows.length > 0 && !missing.length);
    };
    (async () => {
      const id = ['id', ['id']], name = ['nom', ['name']], code = ['SOATO', soato];
      const ok = [await check('/partner/regions', [id, name, code]),
        await check('/partner/districts', [id, name, ['viloyat', ['region_id']], code])];
      console.log(ok.every(Boolean) ? 'ELCHI_GEO_OK' : 'ELCHI_GEO_XATO');
    })();" || echo 'elchi-integration ishlamayapti
ELCHI_GEO_XATO'
}
say_elchi_geo() { # kod 0 — Elchi ro'yxati to'liq keladi, kesh o'zi to'ladi
  geo_answer=$(elchi_geo)
  printf '%s\n' "$geo_answer" | grep -v '^ELCHI_GEO_' | say_lines
  printf '%s\n' "$geo_answer" | grep -qx ELCHI_GEO_OK
}
