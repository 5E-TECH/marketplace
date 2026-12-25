#!/bin/sh
# BE-40: yangi bazaga o'tgandan keyin viloyat va tumanlar ro'yxatini (integration.geo_cache) eski bazadan tiklaydi va sotuvchi
# sahifasi manzilini (LEAD_LANDING_BASE_URL) qo'yadi. Bazani almashtirmaydi, boshqa jadvalga tegmaydi, eski bazani faqat o'qiydi.
#
#   cd /srv/marketplace && sh scripts/restore-geo.sh           # hisobot, hech narsa o'zgarmaydi
#   cd /srv/marketplace && sh scripts/restore-geo.sh --apply   # faqat bo'sh keshni to'ldiradi, faqat yo'q manzilni qo'yadi
#
# Ro'yxat faqat vaqtincha yopadi: Elchi API javob bermaguncha yangi tuman yoki o'zgargan nom kelmaydi (kunlik sinxronlash 02:00).
set -eu

mode=${1:-}
if [ $# -gt 1 ] || { [ -n "$mode" ] && [ "$mode" != --apply ]; }; then
  printf 'Foydalanish: sh scripts/restore-geo.sh [--apply]\n' >&2
  exit 2
fi
script_dir=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=scripts/lib/prod-db.sh
. "$script_dir/lib/prod-db.sh"
landing_url=https://shop.elchimarket.uz # sotuvchi sahifasi domeni — ochiq manzil, sir emas
copy="$env_file.geo-oldin-$stamp"       # `.oldin-*` emas: u nomlar bo'yicha eski baza topiladi
switched=''

on_exit() {
  code=$?
  trap '' EXIT HUP INT TERM PIPE
  set +e
  if [ -n "$switched" ]; then
    code=1
    say 'ORQAGA QAYTISH: eski sozlama qaytarilyapti'
    if mv "$restore" "$env_file" && compose up -d --no-deps lead-service >> "$log"; then
      say 'Eski sozlama qaytarildi, lead-service qayta ko‘tarildi'
    else
      say "DIQQAT, qo‘lda tuzatiladi: .env.production (nusxasi — .env.production.geo-oldin-$stamp) va lead-service"
    fi
  fi
  rm -f "$next" "$next.tmp" "$env_file.tmp-$stamp" "$restore"
  if [ "$code" -ne 0 ] && [ "$log" != /dev/null ]; then say "Tafsilot serverda: $log"; fi
  exit "$code"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# SOATO kodi yo'q faol qator ko'chirilmaydi: bittasi bo'lsa ham GET /regions Elchi'ga boradi (elchi-integration.service.ts:
# getRegions, getDistricts) — yana 500. Forma bunday tumanni baribir ko'rsatmaydi (geo-lookup.service.ts)
usable="is_deleted OR sato_code <> ''"
# Lid formasi (viloyat, tuman), daraxt va har viloyat tumanlari: 200 va bo'sh emas
check_regions() {
  answer=$(compose exec -T api-gateway node -e "
    const get = async (path, label) => {
      let status = 'javob yo‘q', data = [], ok = false;
      try {
        const r = await fetch('http://127.0.0.1:3000/api/v1/regions' + path, { signal: AbortSignal.timeout(20000) });
        status = 'HTTP ' + r.status;
        ok = r.ok;
        if (ok) data = (await r.json()).data;
      } catch {}
      if (!Array.isArray(data)) data = [];
      if (label === null) return { ok, count: data.length };
      const tree = path === '/tree' ? ', tuman ' + data.reduce((n, region) => n + (region.districts?.length ?? 0), 0) : '';
      console.log('GET /regions' + label + ' → ' + status + ', ' + data.length + ' ta' + tree);
      return data;
    };
    (async () => {
      const regions = await get('', '');
      const tree = await get('/tree', '/tree');
      const each = [];
      for (const { id } of regions) each.push(await get('/' + id + '/districts', null));
      const good = each.filter((one) => one.ok).length, total = each.reduce((n, one) => n + one.count, 0);
      console.log('GET /regions/{id}/districts → ' + regions.length + ' viloyatdan ' + good + ' tasida HTTP 200, ' + total + ' tuman');
      const ok = regions.length && good === regions.length && total && tree.some((region) => region.districts?.length);
      console.log(ok ? 'REGIONS_OK' : 'REGIONS_XATO');
    })();") || answer='gateway ishlamayapti'
  printf '%s\n' "$answer" | grep -v '^REGIONS_' | say_lines
  printf '%s\n' "$answer" | grep -qx REGIONS_OK
}

take_lock "$mode"

# ── Hisobot: faqat o'qiydi ──
new_db=$(env_value DB_NAME)
if [ -z "$new_db" ] || [ -z "$db_user" ]; then die 'DB_NAME yoki DB_USERNAME yo‘q'; fi
new_rows=$(sql_read "$new_db" 'SELECT count(*) FROM integration.geo_cache') || die 'hozirgi bazadagi geo_cache o‘qilmadi'
# Oxirgi o'tishdan oldingi sozlama nusxasidagi baza (nomi chiqarilmaydi)
old_db=''
for file in "$env_file".oldin-*; do
  [ -f "$file" ] || continue
  name=$(env_value DB_NAME "$file")
  case "$name" in '' | "$new_db" | *[!A-Za-z0-9_-]*) ;; *) old_db=$name ;; esac
done

say '— Viloyat va tumanlar (geo_cache) —'
say "Hozirgi baza: $(geo_counts "$new_db" || echo 'o‘qilmadi')"
old_rows=0
skipped=0
if [ -z "$old_db" ]; then
  say 'Eski baza: .env.production.oldin-* da topilmadi'
elif counts=$(sql_read "$old_db" "SELECT count(*) FILTER (WHERE $usable), count(*) FILTER (WHERE ($usable) IS NOT TRUE),
  least(count(*) FILTER (WHERE kind = 'region' AND NOT is_deleted AND sato_code <> ''),
    count(*) FILTER (WHERE kind = 'district' AND NOT is_deleted AND sato_code <> '')) FROM integration.geo_cache"); then
  say "Eski baza: $(geo_counts "$old_db" || echo 'o‘qilmadi')"
  # viloyat yoki tuman umuman bo'lmasa ko'chirish foydasiz
  if [ "${counts##*|}" != 0 ]; then
    old_rows=${counts%%|*}
    skipped=${counts#*|}
    skipped=${skipped%|*}
  fi
else
  say 'Eski baza: geo_cache o‘qilmadi'
fi

say '— Elchi Partner API —'
if say_elchi_geo; then elchi=1; else elchi=''; fi
if [ "$new_rows" != 0 ]; then
  say 'Xulosa: ro‘yxat bo‘sh emas; to‘liqligini yuqoridagi sonlardan ko‘ring'
elif [ -n "$elchi" ]; then
  say 'Xulosa: Elchi ro‘yxati to‘liq keldi — GET /regions baribir 500 bo‘lsa, sabab bizning kodda'
else
  say 'Xulosa: kesh bo‘sh va Elchi’dan olib bo‘lmayapti — GET /regions 500 shundan'
fi

say '— Sozlama —'
say "LEAD_LANDING_BASE_URL: $(state LEAD_LANDING_BASE_URL)"

say '— Nima qilinadi —'
if [ "$new_rows" != 0 ]; then
  say 'geo_cache: bo‘sh emas — tegilmaydi'
elif [ "$old_rows" = 0 ]; then
  problem 'eski bazada SOATO kodli viloyat va tuman yo‘q — ko‘chiradigan narsa yo‘q'
else
  say "geo_cache: eski bazadan $old_rows qator ko‘chiriladi; SOATO kodi yo‘q $skipped faol qator qoldiriladi"
fi
if [ -n "$(env_value LEAD_LANDING_BASE_URL)" ]; then
  say 'LEAD_LANDING_BASE_URL: bor — tegilmaydi'
else
  say 'LEAD_LANDING_BASE_URL: qo‘yiladi, faqat lead-service qayta ko‘tariladi'
  # hozirgi fayl o'tmasa yangisi ham o'tmaydi — ko'chirishdan oldin bilinsin. Xato qatorida faqat sozlama nomi bor
  checked=$(sh "$script_dir/validate-production-env.sh" "$env_file" 2>&1) ||
    problem "sozlama tekshiruvdan o‘tmaydi: $(printf '%s\n' "$checked" | tail -n 1)"
fi

if [ "$mode" != --apply ]; then
  if [ -n "$problems" ]; then say 'Natija: to‘siq bor, --apply to‘xtaydi'; else say 'Natija: to‘siq yo‘q, --apply mumkin'; fi
  say 'Hech narsa o‘zgarmadi'
  say OTISH_TUGADI
  exit 0
fi
[ -z "$problems" ] || die 'to‘siq bor — hech narsa o‘zgarmadi'

# ── Bajarish ──
start_log restore-geo
say '— Bajarish —'
if [ "$new_rows" = 0 ]; then
  columns='kind, elchi_id, name, sato_code, elchi_region_id, is_deleted'
  # avval to'liq o'qiladi: quvurda manba yarmida uzilsa, bu yerda bilinmasdi
  data=$(sql_read "$old_db" "COPY (SELECT $columns FROM integration.geo_cache WHERE $usable ORDER BY id) TO STDOUT") ||
    die 'eski ro‘yxat o‘qilmadi — hech narsa o‘zgarmadi'
  # bitta tranzaksiya: jadval qulflanadi (servis shu orada yozmasin), bo'shligi va soni ichida tekshiriladi. COMMIT gacha
  # uzilsa — hech narsa yozilmaydi
  printf '%s\n' 'BEGIN;' 'LOCK TABLE integration.geo_cache IN SHARE ROW EXCLUSIVE MODE;' \
    "DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM integration.geo_cache) THEN RAISE EXCEPTION 'bo‘sh emas'; END IF; END \$\$;" \
    "COPY integration.geo_cache ($columns) FROM STDIN;" "$data" '\.' \
    "DO \$\$ BEGIN IF (SELECT count(*) FROM integration.geo_cache) <> $old_rows THEN RAISE EXCEPTION 'soni mos emas'; END IF; END \$\$;" \
    'COMMIT;' > "$next.tmp"
  compose exec -T postgres psql -X -q -U "$db_user" -d "$new_db" -v ON_ERROR_STOP=1 < "$next.tmp" >> "$log" ||
    die 'ro‘yxat ko‘chirilmadi — baza o‘zgarmadi'
  rm -f "$next.tmp"
  say "geo_cache: $old_rows qator ko‘chirildi (soni bazada tekshirildi). Endi: $(geo_counts "$new_db" || echo 'o‘qilmadi')"
fi

if [ -z "$(env_value LEAD_LANDING_BASE_URL)" ]; then
  cat "$env_file" > "$next"
  env_set LEAD_LANDING_BASE_URL "$landing_url"
  check_next_env
  { cat "$env_file" > "$copy" && cp -p "$env_file" "$restore"; } || die 'sozlama nusxasi olinmadi — sozlama o‘zgarmadi'
  switched=1 # shu yerdan keyin xato — eski sozlama qaytadi (ro'yxat qoladi)
  install_env "$next" || die '.env.production yozilmadi'
  compose up -d --no-deps lead-service >> "$log" || die 'lead-service ko‘tarilmadi'
  readiness "${DEPLOY_READY_TIMEOUT:-300}" || die 'hamma servis tayyor bo‘lmadi'
  switched=''
  say "LEAD_LANDING_BASE_URL qo‘yildi, eski sozlama nusxasi: .env.production.geo-oldin-$stamp"
fi

say '— Tekshiruv —'
check_regions || die 'GET /regions tekshiruvdan o‘tmadi'
if [ -z "$elchi" ]; then
  say 'QARZ: Elchi API viloyat va tumanlarni bermayapti — ro‘yxat eski bazadagi holatda, yangilanmaydi. Elchi bilan hal qilinadi'
fi
say OTISH_TUGADI
