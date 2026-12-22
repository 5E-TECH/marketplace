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
required='DB_PASSWORD RABBITMQ_PASSWORD JWT_SECRET JWT_REFRESH_SECRET INTEGRATION_CREDENTIAL_SECRET MINIO_SECRET_KEY CORS_ORIGINS ELCHI_PARTNER_API_URL ELCHI_PARTNER_API_KEY'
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
sms_env() { # compose kabi: qo'shtirnoq, atrofidagi bo'shliq va ` # izoh` hisobga olinmaydi
  sed -n "s/^$1=[[:space:]]*//p" "$env_file" | tail -n 1 | sed -e 's/^"\([^"]*\)".*$/\1/;t' \
    -e "s/^'\([^']*\)'.*\$/\1/;t" -e 's/^#.*$//' -e 's/[[:space:]]#.*$//' -e 's/[[:space:]]*$//'
}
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
  if sms_env "$key" | grep -q "$unsafe"; then
    sms_fail "$key da maxsus belgi yoki bo‘shliq bor — qiymatni 'bir tirnoqqa' oling"
  fi
done
sms_provider=$(sms_env SMS_PROVIDER | tr '[:upper:]' '[:lower:]')
case "$sms_provider" in
  eskiz)
    for key in ESKIZ_EMAIL ESKIZ_PASSWORD; do
      [ -n "$(sms_env "$key")" ] || sms_fail "SMS_PROVIDER=eskiz, lekin $key yo‘q"
    done
    case "$(sms_env ESKIZ_API_URL)" in
      '' | https://?*) ;;
      *) sms_fail 'ESKIZ_API_URL https:// bilan boshlansin (yoki bo‘sh)' ;;
    esac
    if [ -z "$(sms_env ESKIZ_FROM)" ]; then
      printf 'Ma’lumot: ESKIZ_FROM yo‘q — SMS umumiy 4546 raqamidan ketadi (alpha-name tasdiqlangach qo‘ying)\n' >&2
    elif ! sms_env ESKIZ_FROM | grep -Eq '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,10}$'; then
      sms_fail 'ESKIZ_FROM — 11 belgigacha lotin harfi, raqam, bo‘shliq, . _ -'
    fi
    if [ -z "$(sms_env ESKIZ_CALLBACK_URL)$(sms_env ESKIZ_CALLBACK_SECRET)" ]; then
      printf 'OGOHLANTIRISH: ESKIZ_CALLBACK_URL va ESKIZ_CALLBACK_SECRET yo‘q — SMS yetgan-yetmagani bilinmaydi\n' >&2
    else
      sms_env ESKIZ_CALLBACK_URL | grep -Eq '^https://[^/?#]+/api/v1/webhooks/sms/eskiz/?$' ||
        sms_fail 'ESKIZ_CALLBACK_URL=https://<API domeni>/api/v1/webhooks/sms/eskiz bo‘lsin (sirsiz)'
      if sms_env ESKIZ_CALLBACK_URL | grep -q 'example\.com'; then
        sms_fail 'ESKIZ_CALLBACK_URL da namuna domen — o‘z API domeningizni yozing'
      fi
      sms_env ESKIZ_CALLBACK_SECRET | grep -Eq '^[A-Za-z0-9_-]{32,128}$' ||
        sms_fail 'ESKIZ_CALLBACK_SECRET — 32–128 ta harf, raqam, _ yoki -'
    fi
    ;;
  webhook) [ -n "$(sms_env SMS_WEBHOOK_URL)" ] || sms_fail 'SMS_PROVIDER=webhook, lekin SMS_WEBHOOK_URL yo‘q' ;;
  '' | stub)
    if [ "$sms_provider" = stub ] || [ -z "$(sms_env SMS_WEBHOOK_URL)" ]; then
      printf 'OGOHLANTIRISH: SMS o‘chiq (SMS_PROVIDER) — kirish kodi ham, mijoz SMS lari ham ketmaydi\n' >&2
    fi
    ;;
  *) sms_fail 'SMS_PROVIDER — eskiz, webhook yoki stub' ;;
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
