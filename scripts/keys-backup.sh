#!/bin/sh
# BE-130: shifrlash kalitlarining shifrlangan nusxasi — ikki odamda. Tartib: docs/BE-130-SIRLAR.md, 4-bo'lim.
#
#   Serverda (nusxa olish; ochiq kalitlar.txt — har qatorda bitta odamning age ochiq kaliti):
#     sh scripts/keys-backup.sh export ochiq-kalitlar.txt elchi-kalitlar-<sana>.age
#
#   Nusxa egasining kompyuterida (shaxsiy kalit serverga hech qachon ko'chirilmaydi):
#     age -d -i shaxsiy-kalit.txt elchi-kalitlar-<sana>.age | ssh <server> 'cd /srv/marketplace && sh scripts/keys-backup.sh check'
#     age -d -i shaxsiy-kalit.txt elchi-kalitlar-<sana>.age | ssh <server> 'cd /srv/marketplace && sh scripts/keys-backup.sh import'
#
# check — nusxa serverdagi kalitlar bilan bir xilmi (hech narsa o'zgarmaydi); import — yo'q kalitlarni env faylga qo'shadi,
# boshqa qiymat bor bo'lsa to'xtaydi. Ekranga faqat kalit NOMI chiqadi, qiymat — hech qachon.
set -eu
umask 077

# Yo'qolsa bazadagi ma'lumot ochilmaydigan kalitlar. Ro'yxat hujjatdagi «Nusxa: ha» bilan bir xil
# (scripts/tests/secrets-registry.test.mjs solishtiradi).
keys='SELF_EMPLOYED_SECRET_KEY TWO_FACTOR_SECRET_KEY INTEGRATION_CREDENTIAL_SECRET PAYOUT_SECRET_KEY CALL_RECORDING_ENCRYPTION_KEY MARKETING_UNSUBSCRIBE_SECRET'

ENV_FILE=${APP_ENV_FILE:-.env.production}
mode=${1:-}

fail() {
  printf 'XATO: %s\n' "$1" >&2
  exit 1
}
# Compose kabi o'qiydi (validate-production-env.sh dagi env_value bilan bir xil); namuna qiymati — kalit yo'q degani
env_value() {
  sed -n "s/^$1=[[:space:]]*//p" "$ENV_FILE" | tail -n 1 | grep -v 'REPLACE_WITH' | sed -e 's/^"\([^"]*\)".*$/\1/;t' \
    -e "s/^'\([^']*\)'.*\$/\1/;t" -e 's/^#.*$//' -e 's/[[:space:]]#.*$//' -e 's/[[:space:]]*$//'
}
copy_value() { printf '%s\n' "$copy" | sed -n "s/^$1=//p"; }
# Env faylni deploy `. ./.env.production` bilan ham o'qiydi: `;`, `$`, bo'shliq kabi belgi buyruq bo'lib bajarilardi
safe_value() {
  case "$2" in
    *[!A-Za-z0-9+/=_.:,@%^!-]*) fail "$1 qiymatida ruxsat etilmagan belgi bor — bu kalitni qo‘lda ko‘chiring" ;;
  esac
}
[ -f "$ENV_FILE" ] || fail "$ENV_FILE topilmadi"
for key in $keys; do
  # `export KEY=…` yoki boshida bo'shliq bilan yozilgan kalit ko'rinmay qolib, nusxaga kirmasdi
  if grep -Eq "^([[:space:]]+(export[[:space:]]+)?|export[[:space:]]+)$key[[:space:]]*=|^$key[[:space:]]+=" "$ENV_FILE"; then
    fail "$key qatori $key=qiymat ko‘rinishida bo‘lsin (export va bo‘shliqsiz)"
  fi
done

if [ "$mode" = export ]; then
  recipients=${2:-}
  out=${3:-}
  [ -n "$recipients" ] && [ -n "$out" ] || fail 'sh scripts/keys-backup.sh export <ochiq-kalitlar.txt> <nusxa.age>'
  command -v age >/dev/null 2>&1 || fail 'age o‘rnatilmagan (apt install age)'
  [ -f "$recipients" ] || fail "$recipients topilmadi"
  [ ! -e "$out" ] || fail "$out bor — ustidan yozilmaydi, boshqa nom bering"
  if grep -q 'AGE-SECRET-KEY' "$recipients"; then
    fail "$recipients ichida SHAXSIY kalit bor — faqat ochiq kalit (age1…) bo‘lsin"
  fi
  people=$(tr -d '\r' < "$recipients" | awk '!/^[[:space:]]*(#|$)/ { print $1 }' | sort -u | wc -l)
  [ "$people" -ge 2 ] || fail 'kamida ikki odamning ochiq kaliti kerak — bittasi yo‘qolsa nusxa ochilmay qoladi'

  present=''
  for key in $keys; do
    value=$(env_value "$key")
    if [ -n "$value" ]; then
      safe_value "$key" "$value"
      present="$present $key"
    else
      printf 'yo‘q (env da qiymatsiz): %s\n' "$key" >&2
    fi
  done
  [ -n "$present" ] || fail "$ENV_FILE da shifrlash kaliti topilmadi"

  partial="$out.partial"
  trap 'rm -f "$partial"' EXIT
  # ochiq matn diskka yozilmaydi — to'g'ridan-to'g'ri age ga
  {
    for key in $present; do printf '%s=%s\n' "$key" "$(env_value "$key")"; done
    printf '# oxiri\n'
  } | age -R "$recipients" -o "$partial"
  mv "$partial" "$out"
  printf 'Nusxada:%s\n' "$present"
  printf 'Tayyor: %s (%s odam ocha oladi). Endi har biri o‘z kompyuterida `check` qilsin.\n' "$out" "$people"
  exit 0
fi

case "$mode" in check | import) ;; *) fail 'buyruq: export | check | import (skript boshidagi izoh)' ;; esac

copy=$(cat)
[ "$(printf '%s\n' "$copy" | tail -n 1)" = '# oxiri' ] ||
  fail 'nusxa bo‘sh yoki to‘liq emas (age ochmadimi?) — hech narsa o‘zgarmadi'
for key in $keys; do safe_value "$key" "$(copy_value "$key")"; done

differ=0
stale=0
missing=''
for key in $keys; do
  saved=$(copy_value "$key")
  current=$(env_value "$key")
  if [ -z "$saved" ] && [ -z "$current" ]; then
    continue
  elif [ -z "$saved" ]; then
    printf 'NUSXADA YO‘Q: %s — yangi nusxa oling\n' "$key"
    stale=1
  elif [ -z "$current" ]; then
    printf 'env da yo‘q: %s\n' "$key"
    missing="$missing $key"
  elif [ "$saved" = "$current" ]; then
    printf 'mos: %s\n' "$key"
  else
    printf 'FARQ: %s — nusxa va env dagi kalit har xil\n' "$key"
    differ=1
  fi
done

if [ "$mode" = check ]; then
  [ "$differ$stale" = 00 ] && [ -z "$missing" ] || fail 'nusxa va env bir xil emas'
  printf 'Nusxa %s bilan bir xil.\n' "$ENV_FILE"
  exit 0
fi

# import: env dagi boshqa kalit ustidan yozilmaydi — u bilan yangi ma'lumot shifrlangan bo'lishi mumkin
[ "$differ" = 0 ] || fail 'hech narsa o‘zgarmadi: avval farqni hal qiling (docs/BE-130-SIRLAR.md, 4.3)'
if [ -z "$missing" ]; then
  printf 'Hamma kalit env da bor — o‘zgarish yo‘q.\n'
  exit 0
fi
# Faqat oxiriga qo'shiladi (fayl egasi va ruxsati o'zgarmaydi). Bir kalit ikki marta bo'lsa compose ham, sh ham oxirgisini oladi.
{
  printf '\n# BE-130: shifrlangan nusxadan tiklandi\n'
  for key in $missing; do printf '%s=%s\n' "$key" "$(copy_value "$key")"; done
} >> "$ENV_FILE"
printf 'Qo‘shildi:%s\nKeyin: servislarni qayta ko‘taring va scripts/keys-open-check.mjs bilan ma’lumot ochilishini tekshiring.\n' "$missing"
