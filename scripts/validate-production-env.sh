#!/bin/sh
set -eu

env_file=${1:-.env.production}
test -f "$env_file"

if grep -Eq '=(REPLACE_WITH|change-me|changeme|example\.com)' "$env_file"; then
  printf 'Production env ichida placeholder qiymat bor: %s\n' "$env_file" >&2
  exit 1
fi

# DOMAIN va TLS_EMAIL server faylidan yoki deploy jarayonida export qilingan
# qiymatdan kelishi mumkin. Ikkalasi ham bo'sh qolsa Caddyfile parse bo'lmaydi.
# APP_DOMAIN (sotuvchi kabineti) ixtiyoriy: berilmasa compose xavfsiz
# `.localhost` zaxirasini qo'yadi va faqat ogohlantirish chiqadi.
required='DB_PASSWORD RABBITMQ_PASSWORD RABBITMQ_URL JWT_SECRET JWT_REFRESH_SECRET INTEGRATION_CREDENTIAL_SECRET MINIO_ACCESS_KEY MINIO_SECRET_KEY CORS_ORIGINS ELCHI_PARTNER_API_URL ELCHI_PARTNER_API_KEY'
for key in $required; do
  value=$(sed -n "s/^${key}=//p" "$env_file" | tail -n 1)
  if [ -z "$value" ]; then
    eval "value=\${${key}:-}"
  fi
  if [ -z "$value" ]; then
    printf 'Production env qiymati yo‘q: %s\n' "$key" >&2
    exit 1
  fi
done

# RATE_LIMIT_* berilmasa backend production uchun xavfsiz defaultlardan
# foydalanadi: 100 request / 60 soniya. Eski production env deployini buzmaydi.
rate_limit_max=$(sed -n 's/^RATE_LIMIT_MAX=//p' "$env_file" | tail -n 1)
rate_limit_window=$(sed -n 's/^RATE_LIMIT_WINDOW_MS=//p' "$env_file" | tail -n 1)
rate_limit_max=${rate_limit_max:-100}
rate_limit_window=${rate_limit_window:-60000}
case "$rate_limit_max:$rate_limit_window" in
  *[!0-9:]*|:*)
    printf 'RATE_LIMIT_MAX/RATE_LIMIT_WINDOW_MS musbat son bo‘lishi kerak\n' >&2
    exit 1
    ;;
esac
[ "$rate_limit_max" -gt 0 ] && [ "$rate_limit_window" -ge 1000 ] || {
  printf 'Rate-limit qiymatlari noto‘g‘ri\n' >&2
  exit 1
}

# BE-130: qolgan sirlar (ro'yxat, egasi, almashtirish tartibi — docs/BE-130-SIRLAR.md; test ikkalasini solishtiradi).
# Shakl: nom:kamida-belgi:bo'sh qator (`NOM=`) mumkinmi. Qatorning o'zi bo'lmasligi mumkin — hammasi ixtiyoriy.
# `rad` — bo'sh qator bilan servis ko'tarilmaydi (Joi) yoki kod boshqa, zaif kalitga o'tadi (JWT_REGISTRATION_SECRET,
# OTP_HASH_SECRET, TWO_FACTOR_TOKEN_SECRET: `??` zaxirasi faqat qator umuman bo'lmaganda ishlaydi). Qisqa qiymat —
# servis ko'tarilmaydi yoki imkoniyat jim o'chiq qoladi.
optional_secrets='
JWT_REGISTRATION_SECRET:1:rad OTP_HASH_SECRET:1:rad TWO_FACTOR_TOKEN_SECRET:1:rad FILE_LINK_SECRET:1:ha
TWO_FACTOR_SECRET_KEY:32:rad PAYOUT_SECRET_KEY:32:ha CALL_RECORDING_ENCRYPTION_KEY:44:ha MARKETING_UNSUBSCRIBE_SECRET:32:ha
CREATIVE_UPLOAD_ACCESS_KEY:1:ha CREATIVE_UPLOAD_SECRET_KEY:1:ha SEED_ADMIN_PASSWORD:4:rad TUNNEL_TOKEN:1:ha BACKUP_SSH_KEY:1:ha
TELEPHONY_API_TOKEN:1:ha PAYOUT_API_TOKEN:1:ha SMS_WEBHOOK_URL:1:rad EMAIL_WEBHOOK_URL:1:rad TELEGRAM_BOT_TOKEN:1:ha
CAPTCHA_SECRET_KEY:1:ha LANDING_REVALIDATE_SECRET:32:ha ORDER_STATUS_SECRET:32:ha
ELCHI_WEBHOOK_SECRET:16:rad TELEPHONY_WEBHOOK_SECRET:16:ha PAYOUT_WEBHOOK_SECRET:16:ha SMS_INBOUND_WEBHOOK_SECRET:16:ha
TELEGRAM_WEBHOOK_SECRET:32:ha ESKIZ_PASSWORD:1:ha ESKIZ_CALLBACK_SECRET:32:ha
MONITOR_TOKEN:16:rad MONITOR_OPS_TOKEN:16:ha ALERT_WEBHOOK_URL:1:ha GRAFANA_ADMIN_PASSWORD:1:ha
'
# Compose kabi o'qiydi: atrofidagi bo'shliq, qiymatdan keyingi ` # izoh` va qo'shtirnoq hisobga olinmaydi.
env_value() {
  # `t` — qo'shtirnoq ochilgan bo'lsa, qolgan qoidalar qo'llanmasin
  sed -n "s/^$1=[[:space:]]*//p" "$env_file" | tail -n 1 | sed -e 's/^"\([^"]*\)".*$/\1/;t' \
    -e "s/^'\([^']*\)'.*\$/\1/;t" -e 's/^#.*$//' -e 's/[[:space:]]#.*$//' -e 's/[[:space:]]*$//'
}
# Joi bularni kamida 16 belgi talab qiladi — qisqa bo'lsa hamma servis ko'tarilmaydi
for key in JWT_SECRET JWT_REFRESH_SECRET INTEGRATION_CREDENTIAL_SECRET; do
  value=$(env_value "$key")
  if [ -n "$value" ] && [ "${#value}" -lt 16 ]; then
    printf '%s kamida 16 belgi bo‘lishi kerak\n' "$key" >&2
    exit 1
  fi
done
if [ -n "$(env_value JWT_SECRET)" ] && [ "$(env_value JWT_SECRET)" = "$(env_value JWT_REFRESH_SECRET)" ]; then
  printf 'OGOHLANTIRISH: JWT_SECRET va JWT_REFRESH_SECRET bir xil — 7 kunlik refresh token access o‘rnida ham o‘tadi\n' >&2
fi
not_set=''
for rule in $optional_secrets; do
  key=${rule%%:*}
  rest=${rule#*:}
  value=$(env_value "$key")
  if [ -n "$value" ]; then
    if [ "${#value}" -lt "${rest%:*}" ]; then
      printf '%s kamida %s belgi bo‘lishi kerak\n' "$key" "${rest%:*}" >&2
      exit 1
    fi
  elif [ "${rest#*:}" = rad ] && grep -q "^$key=" "$env_file"; then
    printf '%s bo‘sh: qiymat bering yoki qatorni olib tashlang (docs/BE-130-SIRLAR.md)\n' "$key" >&2
    exit 1
  else
    not_set="$not_set $key"
  fi
done
# Sir emas, lekin bo'sh qator bilan ham servislar ko'tarilmaydi (Joi). Birinchi superadmindan keyin ikkala SEED_ADMIN_*
# qatori o'chiriladi — biri bo'sh qoldirilsa, deploydan oldin bilinsin (docs/BE-40-ISHGA-TUSHIRISH.md, 7-bo'lim)
if [ -z "$(env_value SEED_ADMIN_PHONE)" ] && grep -q '^SEED_ADMIN_PHONE=' "$env_file"; then
  printf 'SEED_ADMIN_PHONE bo‘sh: qatorni butunlay o‘chiring (docs/BE-40-ISHGA-TUSHIRISH.md)\n' >&2
  exit 1
fi
# namuna qiymat sirning o'rtasida ham bo'lishi mumkin (RABBITMQ_URL dagi parol), `.env.example` niki esa `change_me…`
for key in $required $(printf '%s' "$optional_secrets" | sed 's/:[^ ]*//g') SELF_EMPLOYED_SECRET_KEY; do
  case "$(env_value "$key")" in
    *REPLACE_WITH* | *change_me*)
      printf 'Production env ichida namuna qiymat bor: %s\n' "$key" >&2
      exit 1
      ;;
  esac
done
# Imkoniyat yoqilgan, siri yo'q — servis ko'tarilmaydi (Joi yoki servisning o'zi). Deploydan oldin aytamiz.
needs() { # <nima yoqilgan> <qiymati> <kerakli kalit>
  if [ -n "$2" ] && [ -z "$(env_value "$3")" ]; then
    printf '%s yoqilgan, lekin %s yo‘q — servislar ishga tushmaydi (docs/BE-130-SIRLAR.md)\n' "$1" "$3" >&2
    exit 1
  fi
}
needs ADMIN_2FA "$(env_value ADMIN_2FA | grep -x on || true)" TWO_FACTOR_SECRET_KEY
needs TELEPHONY_API_URL "$(env_value TELEPHONY_API_URL)" TELEPHONY_WEBHOOK_SECRET
needs PAYOUT_API_URL "$(env_value PAYOUT_API_URL)" PAYOUT_WEBHOOK_SECRET
needs PAYOUT_API_URL "$(env_value PAYOUT_API_URL)" PAYOUT_SECRET_KEY
needs LANDING_REVALIDATE_URL "$(env_value LANDING_REVALIDATE_URL)" LANDING_REVALIDATE_SECRET
needs CREATIVE_UPLOAD_ACCESS_KEY "$(env_value CREATIVE_UPLOAD_ACCESS_KEY)" CREATIVE_UPLOAD_SECRET_KEY
needs CREATIVE_UPLOAD_SECRET_KEY "$(env_value CREATIVE_UPLOAD_SECRET_KEY)" CREATIVE_UPLOAD_ACCESS_KEY
captcha=$(env_value CAPTCHA_PROVIDER | grep -x siteverify || true)
needs CAPTCHA_PROVIDER "$captcha" CAPTCHA_VERIFY_URL
needs CAPTCHA_PROVIDER "$captcha" CAPTCHA_SECRET_KEY

# BE-129: prodda stub bo'lsa servis ko'tarilmaydi (libs/common/src/config/staging-guard.ts — ro'yxat va qoida shundan;
# scripts/tests/production-env-secrets.test.mjs solishtiradi). Aks holda xato konteynerlar almashgandan keyin bilinardi.
case "$(env_value APP_ENV)" in
  '' | production) ;;
  *)
    printf 'APP_ENV prodda bo‘sh yoki production bo‘ladi (staging — faqat .env.staging da, docs/BE-129-STAGING.md)\n' >&2
    exit 1
    ;;
esac
provider_urls='ELCHI_PARTNER_API_URL SMS_WEBHOOK_URL ESKIZ_API_URL EMAIL_WEBHOOK_URL TELEPHONY_API_URL PAYOUT_API_URL CAPTCHA_VERIFY_URL LANDING_REVALIDATE_URL TELEGRAM_API_URL'
for key in $provider_urls; do
  # faqat host: sxema, login, port va yo'lsiz. Stub — nomda alohida `stub` so'zi (provider-stub, stub.example.uz)
  if env_value "$key" | sed -n 's|^[A-Za-z][A-Za-z0-9+.-]*://||p' | sed -e 's|[/?#].*$||' -e 's|^.*@||' -e 's|:[0-9]*$||' |
    grep -Eiq '(^|[.-])stub([.-]|$)'; then
    printf '%s prodda stubga qaragan — servislar ishga tushmaydi (docs/BE-129-STAGING.md)\n' "$key" >&2
    exit 1
  fi
done
if env_value ELCHI_FORECAST_CHANNEL | grep -Eixq 'stub'; then
  printf 'ELCHI_FORECAST_CHANNEL=stub prodda ishlatilmaydi — servislar ishga tushmaydi (docs/BE-129-STAGING.md)\n' >&2
  exit 1
fi

# BE-73: noma'lum qiymatda hamma servis Joi xatosi bilan ko'tarilmaydi
if [ -n "$(env_value LOG_LEVEL)" ] && ! env_value LOG_LEVEL | grep -Eixq 'fatal|error|warn|info|log|debug|trace|verbose'; then
  printf 'LOG_LEVEL noma’lum: fatal, error, warn, info, log, debug, trace yoki verbose (docs/BE-73-LOGLAR.md)\n' >&2
  exit 1
fi
if [ -n "$(env_value LOG_FORMAT)" ] && ! env_value LOG_FORMAT | grep -Eixq 'json|text'; then
  printf 'LOG_FORMAT json yoki text bo‘ladi (docs/BE-73-LOGLAR.md)\n' >&2
  exit 1
fi

# BE-112: WAL arxivi (ixtiyoriy) — xato qiymatda («5m») Postgres ko'tarilmaydi. To'liq tekshiruv: wal-archive.sh config
case "$(env_value WAL_ARCHIVE_MODE)" in
  '' | on | off) ;;
  *)
    printf 'WAL_ARCHIVE_MODE faqat on yoki off — aks holda Postgres ko‘tarilmaydi\n' >&2
    exit 1
    ;;
esac
case "$(env_value WAL_ARCHIVE_TIMEOUT)" in
  *[!0-9]*)
    printf 'WAL_ARCHIVE_TIMEOUT — soniyada, birliksiz butun son (masalan 300), aks holda Postgres ko‘tarilmaydi\n' >&2
    exit 1
    ;;
esac

if [ -n "$not_set" ]; then
  printf 'Ma’lumot: sozlanmagan ixtiyoriy sirlar (nima uchun — docs/BE-130-SIRLAR.md):%s\n' "$not_set" >&2
fi

# BE-25: sotuvchi JShShIR kaliti ixtiyoriy (bo'sh — ariza qabul qilinmaydi), lekin qisqa bo'lsa servislar ishga tushmaydi.
# qo'shtirnoqlar hisobga olinmaydi (compose ularni olib tashlaydi)
self_employed_key=$(sed -n 's/^SELF_EMPLOYED_SECRET_KEY=//p' "$env_file" | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/")
if [ -z "$self_employed_key" ]; then
  printf 'Ogohlantirish: SELF_EMPLOYED_SECRET_KEY yo‘q — sotuvchilar JShShIR yubora olmaydi\n' >&2
elif [ "${#self_employed_key}" -lt 32 ]; then
  printf 'SELF_EMPLOYED_SECRET_KEY kamida 32 belgi bo‘lishi kerak\n' >&2
  exit 1
fi

# BE-36: servis DB rollari. Bitta DB_USERNAME_<SXEMA> berilsa — hamma 9 servisning roli va paroli kerak, boshqa
# nom (xato yozilgan kalit) bo'lmasin: aks holda servis ishga tushmaydi (typeorm.util dbCredentials).
if grep -Eq '^DB_USERNAME_[A-Z_]+=.+' "$env_file"; then
  schemas='IDENTITY CATALOG INVENTORY CHECKOUT PAYMENT FINANCE INTEGRATION NOTIFICATION LEAD'
  for schema in $schemas; do
    for key in "DB_USERNAME_$schema" "DB_PASSWORD_$schema"; do
      value=$(sed -n "s/^${key}=//p" "$env_file" | tail -n 1)
      if [ -z "$value" ] || [ "$value" = '""' ] || [ "$value" = "''" ]; then
        printf 'Servis DB rollari yoqilgan, lekin qiymat yo‘q: %s (docs/BE-36-KOP-NUSXA.md)\n' "$key" >&2
        exit 1
      fi
    done
  done
  for key in $(sed -n 's/^\(DB_USERNAME_[A-Z_]*\)=.*/\1/p' "$env_file"); do
    # BE-138: qidiruv servisi o'chirildi — eski env'da qolgan kalit deploy'ni to'xtatmaydi
    if [ "$key" = DB_USERNAME_SEARCH ]; then
      printf 'Ogohlantirish: DB_USERNAME_SEARCH/DB_PASSWORD_SEARCH endi ishlatilmaydi — olib tashlang (docs/BE-138-ESKI-KOD.md)\n' >&2
      continue
    fi
    case " $schemas " in
      *" ${key#DB_USERNAME_} "*) ;;
      *)
        printf 'Noma’lum servis DB roli kaliti: %s (sxemalar: %s)\n' "$key" "$schemas" >&2
        exit 1
        ;;
    esac
  done
fi

# BE-36: umumiy rate limit (Redis) — ixtiyoriy. REDIS_URL berilsa parol bilan bo'lsin (Redis tarmoqda parolsiz
# qolmasin). Compose'dagi `redis` servisi `COMPOSE_PROFILES` dagi `redis` bilan yoqiladi va REDIS_PASSWORD oladi —
# URL dagi parol shu bilan bir xil bo'lishi kerak. Redis bo'lmasa API to'xtamaydi, shuning uchun profil
# yoqilmagani — faqat ogohlantirish. docs/BE-36-KOP-NUSXA.md
redis_url=$(sed -n 's/^REDIS_URL=//p' "$env_file" | tail -n 1)
redis_url=${redis_url:-${REDIS_URL:-}}
redis_password=$(sed -n 's/^REDIS_PASSWORD=//p' "$env_file" | tail -n 1)
redis_password=${redis_password:-${REDIS_PASSWORD:-}}
compose_profiles=$(sed -n 's/^COMPOSE_PROFILES=//p' "$env_file" | tail -n 1)
compose_profiles=${compose_profiles:-${COMPOSE_PROFILES:-}}
case ",$(printf '%s' "$compose_profiles" | tr -d ' ')," in
  *,redis,*) redis_profile=1 ;;
  *) redis_profile=0 ;;
esac
if [ "$redis_profile" = 1 ]; then
  case "$redis_password" in
    '' | *[!A-Za-z0-9_-]*)
      printf 'COMPOSE_PROFILES da redis bor: REDIS_PASSWORD kerak (faqat harf, raqam, _ va -; masalan openssl rand -hex 24)
' >&2
      exit 1
      ;;
  esac
fi
if [ -n "$redis_url" ]; then
  case "$redis_url" in
    redis://*:?*@?* | rediss://*:?*@?*) ;;
    *)
      printf 'REDIS_URL parol bilan bo‘lishi kerak: redis://:<parol>@redis:6379 (docs/BE-36-KOP-NUSXA.md)
' >&2
      exit 1
      ;;
  esac
  redis_host=${redis_url#*@}
  redis_host=${redis_host%%[:/]*}
  if [ "$redis_host" = redis ]; then
    if [ "$redis_profile" != 1 ]; then
      printf 'OGOHLANTIRISH: REDIS_URL compose `redis` servisiga qaraydi, lekin COMPOSE_PROFILES da redis yo‘q —
' >&2
      printf '  limit har gateway nusxasi xotirasida sanaladi (docs/BE-36-KOP-NUSXA.md).
' >&2
    else
      case "$redis_url" in
        *":$redis_password@"*) ;;
        *)
          printf 'REDIS_URL dagi parol REDIS_PASSWORD bilan bir xil emas
' >&2
          exit 1
          ;;
      esac
    fi
  fi
fi

# BE-75: zaxira nusxasi ochiq kalit bilan shifrlanadi. Yopiq kalit prodda bo'lsa shifrlash ma'nosiz — qiymati ko'rsatilmaydi.
if grep -Eq 'AGE-SECRET-KEY-(PQ-)?1[0-9A-Z]' "$env_file"; then
  printf 'Env faylida age YOPIQ kaliti bor — olib tashlang: bu yerda faqat ochiq kalit, BACKUP_AGE_RECIPIENT=age1… (docs/BE-75-ZAXIRA.md)\n' >&2
  exit 1
fi
if grep -Eq '^BACKUP_REMOTE=.+' "$env_file" && ! grep -Eq "^BACKUP_AGE_RECIPIENT=[\"']?age1" "$env_file"; then
  printf 'OGOHLANTIRISH: BACKUP_AGE_RECIPIENT yo‘q — zaxira serveriga baza shifrsiz ketadi, MinIO fayllari zaxiralanmaydi.\n' >&2
fi

# BE-71 (EQ-03): SMS provayderi. Chala sozlama bilan notification-service ko'tarilmaydi (create-sms-provider.ts) —
# deploydan oldin aytamiz. Xabarda faqat nom, qiymat yo'q. docs/BE-71-SMS-ESKIZ.md
sms_fail() {
  printf 'SMS sozlamasi: %s (docs/BE-71-SMS-ESKIZ.md)\n' "$1" >&2
  exit 1
}
# Deploy va zaxira skriptlari bu faylni `. ./.env.production` bilan ham o'qiydi: qo'shtirnoqsiz bo'shliq, $, ; yoki &
# shell buyrug'iga aylanadi — deploy va tungi zaxira yiqiladi, parol bo'lagi CI logiga chiqadi.
for key in ESKIZ_EMAIL ESKIZ_PASSWORD ESKIZ_FROM ESKIZ_API_URL ESKIZ_CALLBACK_URL ESKIZ_CALLBACK_SECRET; do
  case "$(sed -n "s/^$key=//p" "$env_file" | tail -n 1)" in
    "'"*) continue ;;
    '"'*) unsafe='[$`\\]' ;;
    *) unsafe='[^A-Za-z0-9_@%+=:,./-]' ;;
  esac
  if env_value "$key" | grep -q "$unsafe"; then
    sms_fail "$key da maxsus belgi yoki bo‘shliq bor — qiymatni 'bir tirnoqqa' oling"
  fi
done
sms_provider=$(env_value SMS_PROVIDER | tr '[:upper:]' '[:lower:]')
case "$sms_provider" in
  eskiz)
    for key in ESKIZ_EMAIL ESKIZ_PASSWORD; do
      [ -n "$(env_value "$key")" ] || sms_fail "SMS_PROVIDER=eskiz, lekin $key yo‘q"
    done
    case "$(env_value ESKIZ_API_URL)" in
      '' | https://?*) ;;
      *) sms_fail 'ESKIZ_API_URL https:// bilan boshlansin (yoki bo‘sh)' ;;
    esac
    if [ -z "$(env_value ESKIZ_FROM)" ]; then
      printf 'Ma’lumot: ESKIZ_FROM yo‘q — SMS umumiy 4546 raqamidan ketadi (alpha-name tasdiqlangach qo‘ying)\n' >&2
    elif ! env_value ESKIZ_FROM | grep -Eq '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,10}$'; then
      sms_fail 'ESKIZ_FROM — 11 belgigacha lotin harfi, raqam, bo‘shliq, . _ -'
    fi
    if [ -z "$(env_value ESKIZ_CALLBACK_URL)$(env_value ESKIZ_CALLBACK_SECRET)" ]; then
      printf 'OGOHLANTIRISH: ESKIZ_CALLBACK_URL va ESKIZ_CALLBACK_SECRET yo‘q — SMS yetgan-yetmagani bilinmaydi\n' >&2
    else
      env_value ESKIZ_CALLBACK_URL | grep -Eq '^https://[^/?#]+/api/v1/webhooks/sms/eskiz/?$' ||
        sms_fail 'ESKIZ_CALLBACK_URL=https://<API domeni>/api/v1/webhooks/sms/eskiz bo‘lsin (sirsiz)'
      if env_value ESKIZ_CALLBACK_URL | grep -q 'example\.com'; then
        sms_fail 'ESKIZ_CALLBACK_URL da namuna domen — o‘z API domeningizni yozing'
      fi
      env_value ESKIZ_CALLBACK_SECRET | grep -Eq '^[A-Za-z0-9_-]{32,128}$' ||
        sms_fail 'ESKIZ_CALLBACK_SECRET — 32–128 ta harf, raqam, _ yoki -'
    fi
    ;;
  webhook) [ -n "$(env_value SMS_WEBHOOK_URL)" ] || sms_fail 'SMS_PROVIDER=webhook, lekin SMS_WEBHOOK_URL yo‘q' ;;
  '' | stub)
    if [ "$sms_provider" = stub ] || [ -z "$(env_value SMS_WEBHOOK_URL)" ]; then
      printf 'OGOHLANTIRISH: SMS o‘chiq (SMS_PROVIDER) — kirish kodi ham, mijoz SMS lari ham ketmaydi\n' >&2
    fi
    ;;
  *) sms_fail 'SMS_PROVIDER — eskiz, webhook yoki stub' ;;
esac
# BE-136: yoqilgan, lekin SMS yo'q — mijoz kelmaydigan kodni kutadi
case "$(env_value BACK_IN_STOCK_SMS_ENABLED)" in
  '' | off | false) ;;
  on | true)
    if [ "$sms_provider" = stub ] || [ -z "$sms_provider$(env_value SMS_WEBHOOK_URL)" ]; then
      printf 'BACK_IN_STOCK_SMS_ENABLED yoqilgan, lekin SMS o‘chiq (SMS_PROVIDER) — docs/BE-136-TOPLAM-VA-QAYTGANDA-XABAR.md\n' >&2
      exit 1
    fi
    ;;
  *)
    printf 'BACK_IN_STOCK_SMS_ENABLED — on yoki off, aks holda servislar ishga tushmaydi\n' >&2
    exit 1
    ;;
esac

# BE-140: sotuvchi va optovik qanday kiradi. SMS provayderisiz va SMS_LOGIN yoqiq bo'lsa ular umuman kira olmaydi
case "$(env_value SMS_LOGIN)" in
  '' | on | true)
    if [ "$sms_provider" = stub ] || [ -z "$sms_provider$(env_value SMS_WEBHOOK_URL)" ]; then
      printf 'OGOHLANTIRISH: SMS yo‘q, SMS_LOGIN esa yoqiq — sotuvchi va optovik kira olmaydi. MVP da SMS_LOGIN=off (docs/BE-140-PAROL-BILAN-KIRISH.md)\n' >&2
    fi
    ;;
  off | false) ;;
  *)
    printf 'SMS_LOGIN — on yoki off, aks holda servislar ishga tushmaydi\n' >&2
    exit 1
    ;;
esac

# BE-137: buyurtma holati havolasi mijoz SMS ida — ikkalasi birga ishlaydi; chala bo'lsa SMS havolasiz ketaveradi
case "$(env_value ORDER_STATUS_URL)" in
  '')
    if [ -n "$(env_value ORDER_STATUS_SECRET)" ]; then
      printf 'OGOHLANTIRISH: ORDER_STATUS_URL yo‘q — SMS da buyurtma holati havolasi bo‘lmaydi (docs/BE-137-BUYURTMA-HOLATI.md)\n' >&2
    fi
    ;;
  https://?*/holat | https://?*/holat/)
    if [ -z "$(env_value ORDER_STATUS_SECRET)" ]; then
      printf 'OGOHLANTIRISH: ORDER_STATUS_SECRET yo‘q — SMS da buyurtma holati havolasi bo‘lmaydi (docs/BE-137-BUYURTMA-HOLATI.md)\n' >&2
    fi
    ;;
  *)
    printf 'ORDER_STATUS_URL=https://<sayt>/…/holat bo‘lsin: jurnallarda token shu yo‘l bo‘yicha yashiriladi (docs/BE-137-BUYURTMA-HOLATI.md)\n' >&2
    exit 1
    ;;
esac

# BE-109: reklama SMS i yoqilgan, lekin SMS yoki havolalar yo'q — kampaniya boshlanmaydi yoki SMS ketmaydi
case "$(env_value CUSTOMER_MARKETING_SMS_ENABLED)" in
  '' | off | false) ;;
  on | true)
    marketing_missing=''
    if [ "$sms_provider" = stub ] || [ -z "$sms_provider$(env_value SMS_WEBHOOK_URL)" ]; then
      marketing_missing='SMS_PROVIDER'
    fi
    for key in REPEAT_OFFER_URL MARKETING_UNSUBSCRIBE_URL; do
      env_value "$key" | grep -Eq '^https://[^[:space:]]+$' || marketing_missing="$marketing_missing $key"
    done
    [ -n "$(env_value MARKETING_UNSUBSCRIBE_SECRET)" ] || marketing_missing="$marketing_missing MARKETING_UNSUBSCRIBE_SECRET"
    if [ -n "$marketing_missing" ]; then
      printf 'CUSTOMER_MARKETING_SMS_ENABLED yoqilgan, lekin sozlanmagan: %s — docs/BE-109-TAKRORIY-KAMPANIYA.md\n' "$marketing_missing" >&2
      exit 1
    fi
    ;;
  *)
    printf 'CUSTOMER_MARKETING_SMS_ENABLED — on yoki off, aks holda servislar ishga tushmaydi\n' >&2
    exit 1
    ;;
esac

# BE-139: telefoniyasiz vaqtincha rejim. Telefoniya ulangach qolib ketsa, uzilishda (TELEPHONY_API_URL bo'shatilganda)
# raqamlar bilinmasdan yana ochiladi — shuning uchun aytamiz
case "$(env_value OPERATOR_PHONE_REVEAL)" in
  '' | off | false) ;;
  on | true)
    if [ -n "$(env_value TELEPHONY_API_URL)" ]; then
      printf 'OGOHLANTIRISH: OPERATOR_PHONE_REVEAL telefoniya ulanganda ishlamaydi — off qiling, aks holda qo‘lda rejimda raqamlar yana ochiladi (docs/BE-15-TELEFONIYA.md)\n' >&2
    else
      printf 'OGOHLANTIRISH: OPERATOR_PHONE_REVEAL yoqilgan — operator bron qilgan lidida mijozning to‘liq raqamini ko‘radi (docs/BE-15-TELEFONIYA.md)\n' >&2
    fi
    ;;
  *)
    printf 'OPERATOR_PHONE_REVEAL — on yoki off, aks holda servislar ishga tushmaydi\n' >&2
    exit 1
    ;;
esac

domain=$(sed -n 's/^DOMAIN=//p' "$env_file" | tail -n 1)
if [ -z "${domain:-}" ] || [ "${domain#:}" != "$domain" ]; then
  printf 'OGOHLANTIRISH: DOMAIN yo‘q yoki HTTP rejimi — API sertifikatsiz, IP orqali ochiladi.\n' >&2
  printf '  Production uchun .env.production ga DOMAIN va TLS_EMAIL qo‘shing.\n' >&2
fi

# TRUST_PROXY_HOPS endi o'qilmaydi (C4.8, 2026-10-03): api-gateway ishonchli
# proksilarni bosqichlar soni bo'yicha emas, ichki tarmoq bo'yicha aniqlaydi —
# storefront proksisi qo'shgan uzunroq zanjirga bitta raqam to'g'ri kelmasdi.
# Qolgan qiymat zararsiz, faqat chalg'itmasligi uchun eslatamiz.
if grep -q '^TRUST_PROXY_HOPS=' "$env_file"; then
  printf 'OGOHLANTIRISH: TRUST_PROXY_HOPS endi ishlatilmaydi — %s dan olib tashlang.\n' "$env_file" >&2
  printf '  Batafsil: docs/C4.8-TRUST-PROXY.md\n' >&2
fi

# Tokenlar body'da qaytsa XSS ularni `POST /auth/refresh` orqali o'qib olishi
# mumkin (API_CONTRACT §2.2.1). Deploy'ni to'xtatmaymiz: frontendlar cookie
# rejimiga tayyor bo'lmaguncha true qolishi to'g'ri, faqat unutilmasin.
auth_in_body=$(sed -n 's/^AUTH_TOKENS_IN_BODY=//p' "$env_file" | tail -n 1)
auth_in_body=${auth_in_body:-${AUTH_TOKENS_IN_BODY:-true}}
if [ "$auth_in_body" != "false" ]; then
  printf 'OGOHLANTIRISH: AUTH_TOKENS_IN_BODY=%s — tokenlar body‘da ham qaytadi.\n' "$auth_in_body" >&2
  printf '  Frontendlar cookie rejimiga o‘tgach false qiling (docs/API_CONTRACT.md §2.2.1).\n' >&2
fi

printf 'Production env audit muvaffaqiyatli: %s\n' "$env_file"
