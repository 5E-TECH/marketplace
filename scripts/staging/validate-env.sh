#!/bin/sh
# BE-129: .env.staging tekshiruvi — deploy hech narsaga tegmasdan oldin. Qiymatlar chiqarilmaydi, faqat nomlar.
#   sh scripts/staging/validate-env.sh [.env.staging]
# Provayder manzillari (stub yoki sandbox) servislarning o'zida tekshiriladi: libs/common/src/config/staging-guard.ts
set -eu

env_file=${1:-.env.staging}
# Shu serverdagi prod sozlamasi: o'qilsa — kalitlar bir xil emasligi tekshiriladi
prod_env=${PROD_ENV_FILE:-/srv/marketplace/.env.production}

fail() {
  printf 'Staging env: %s\n' "$1" >&2
  exit 1
}
# Oxirgi qiymat, atrofidagi qo'shtirnoqsiz (compose ham shunday o'qiydi)
value() {
  sed -n "s/^$2=//p" "$1" | tail -n 1 | tr -d '\r' | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}

[ -f "$env_file" ] || fail "$env_file topilmadi (namuna: .env.staging.example)"
if grep -Eq '^[A-Z_]+=.*(REPLACE_WITH|example\.com)' "$env_file"; then
  fail "to‘ldirilmagan qiymat: $(grep -E '^[A-Z_]+=.*(REPLACE_WITH|example\.com)' "$env_file" | cut -d= -f1 | tr '\n' ' ')"
fi

[ "$(value "$env_file" APP_ENV)" = staging ] || fail 'APP_ENV=staging bo‘lishi kerak'
case "$(value "$env_file" DB_NAME)" in
  *staging*) ;;
  *) fail 'DB_NAME ichida «staging» bo‘lishi kerak' ;;
esac
for key in COMPOSE_PROJECT_NAME COMPOSE_FILE; do
  [ -z "$(value "$env_file" "$key")" ] || fail "$key berilmaydi: loyiha nomi va fayl qat’iy (docker-compose.staging.yml)"
done
[ -z "$(value "$env_file" BACKUP_REMOTE)" ] || fail 'BACKUP_REMOTE berilmaydi: test bazasi prod zaxirasiga aralashmasin'

for key in DB_USERNAME DB_PASSWORD RABBITMQ_USER RABBITMQ_PASSWORD RABBITMQ_URL MINIO_ACCESS_KEY MINIO_SECRET_KEY \
  MINIO_PUBLIC_URL JWT_SECRET JWT_REFRESH_SECRET INTEGRATION_CREDENTIAL_SECRET CORS_ORIGINS \
  STAGING_BASIC_AUTH_USER STAGING_BASIC_AUTH_PASSWORD ELCHI_PARTNER_API_URL ELCHI_PARTNER_API_KEY ELCHI_WEBHOOK_SECRET \
  ELCHI_PLATFORM_MARKET_ID SEED_ADMIN_PHONE SEED_ADMIN_PASSWORD; do
  [ -n "$(value "$env_file" "$key")" ] || fail "qiymat yo‘q: $key"
done
seed_password=$(value "$env_file" SEED_ADMIN_PASSWORD)
[ "${#seed_password}" -ge 12 ] || fail 'SEED_ADMIN_PASSWORD kamida 12 belgi bo‘lishi kerak'

# Tunnel rejimida mijoz IP si X-Forwarded-For dan olinadi — port tashqariga ochilsa uni soxtalashtirish mumkin
if [ -n "$(value "$env_file" TUNNEL_TOKEN)" ]; then
  for key in STAGING_HTTP_BIND STAGING_HTTPS_BIND; do
    case "$(value "$env_file" "$key")" in
      '' | 127.0.0.1:*) ;;
      *) fail "$key: tunnel bilan faqat 127.0.0.1 da ochiladi" ;;
    esac
  done
fi

if [ -r "$prod_env" ]; then
  for key in TUNNEL_TOKEN DB_PASSWORD RABBITMQ_PASSWORD MINIO_ACCESS_KEY MINIO_SECRET_KEY JWT_SECRET JWT_REFRESH_SECRET \
    INTEGRATION_CREDENTIAL_SECRET SELF_EMPLOYED_SECRET_KEY TWO_FACTOR_SECRET_KEY ELCHI_PARTNER_API_KEY \
    ELCHI_WEBHOOK_SECRET TELEPHONY_API_TOKEN TELEPHONY_WEBHOOK_SECRET PAYOUT_API_TOKEN PAYOUT_WEBHOOK_SECRET \
    PAYOUT_SECRET_KEY TELEGRAM_BOT_TOKEN SEED_ADMIN_PASSWORD; do
    staging_value=$(value "$env_file" "$key")
    if [ -n "$staging_value" ] && [ "$staging_value" = "$(value "$prod_env" "$key")" ]; then
      fail "$key prod bilan bir xil — staging uchun yangi qiymat kerak"
    fi
  done
fi

printf 'Staging env joyida: %s\n' "$env_file"
