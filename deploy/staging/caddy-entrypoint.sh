#!/bin/sh
# BE-129: staging Caddy — parol xeshi va darvoza cookie'si kaliti env'dagi paroldan, ishga tushishda.
# Shuning uchun .env.staging ga bcrypt xeshi yozilmaydi (`$` belgilarini compose o'zgaruvchi deb o'qirdi).
# Parol yo'q yoki qisqa, IP ro'yxati juda keng bo'lsa — Caddy ko'tarilmaydi: staging ochiq qolmaydi.
#   entrypoint.sh run | validate
set -eu

fail() {
  printf 'Staging darvozasi: %s\n' "$1" >&2
  exit 1
}

user=${STAGING_BASIC_AUTH_USER:-}
password=${STAGING_BASIC_AUTH_PASSWORD:-}
case "$user" in
  '' | *[!A-Za-z0-9_-]*) fail 'STAGING_BASIC_AUTH_USER kerak (lotin harfi, raqam, _ va -)' ;;
esac
# bcrypt 72 baytdan ortig'ini hisobga olmaydi
[ "${#password}" -ge 16 ] && [ "${#password}" -le 72 ] || fail 'STAGING_BASIC_AUTH_PASSWORD 16–72 belgi bo‘lishi kerak'

# Ro'yxat bo'sh — hamma parol bilan kiradi
allowed=${STAGING_ALLOWED_IPS:-}
case "$allowed" in
  *[!0-9A-Fa-f.:/\ ]*) fail 'STAGING_ALLOWED_IPS — faqat IP yoki CIDR, bo‘shliq bilan ajratiladi' ;;
esac
for ip in $allowed; do
  case "$ip" in
    # ichki manzil: tashqi so'rov Docker shlyuzi nomidan kelsa parolsiz o'tib ketardi
    10.* | 127.* | 192.168.* | 169.254.* | 172.1[6-9].* | 172.2[0-9].* | 172.3[01].* | 0.* | ::* | [fF][cCdDeE]*)
      fail "STAGING_ALLOWED_IPS da ichki manzil: $ip"
      ;;
  esac
  case "$ip" in
    */*)
      bits=${ip#*/}
      case "$bits" in '' | *[!0-9]*) fail "CIDR noto‘g‘ri: $ip" ;; esac
      case "$ip" in *:*) min=32 ;; *) min=16 ;; esac
      [ "$bits" -ge "$min" ] || fail "STAGING_ALLOWED_IPS da juda keng tarmoq: $ip"
      ;;
  esac
done

domain=${STAGING_COOKIE_DOMAIN:-}
case "$domain" in *[!A-Za-z0-9.-]*) fail 'STAGING_COOKIE_DOMAIN — faqat domen nomi' ;; esac

# Cloudflare tunnel ortida mijoz IP si — X-Forwarded-For da (client_ip). Tunnelsiz bu sarlavhani har kim o'zi yozadi,
# Docker shlyuzi orqali kelgan so'rov esa «ishonchli proksi» ko'rinadi — shuning uchun faqat ulanishning o'zi (remote_ip).
STAGING_IP_RULE=
if [ -n "$(printf '%s' "$allowed" | tr -d ' ')" ]; then
  if [ "${STAGING_TUNNEL:-}" = on ]; then
    STAGING_IP_RULE="not client_ip $allowed"
  else
    STAGING_IP_RULE="not remote_ip $allowed"
  fi
fi
STAGING_BASIC_AUTH_HASH=$(caddy hash-password --plaintext "$password")
STAGING_GATE_TOKEN=$(printf 'elchi-staging-gate:%s:%s' "$user" "$password" | sha256sum | cut -d' ' -f1)
STAGING_COOKIE_SUFFIX=${domain:+; Domain=$domain}
[ "${#STAGING_GATE_TOKEN}" -eq 64 ] && [ -n "$STAGING_BASIC_AUTH_HASH" ] || fail 'parol xeshi hisoblanmadi'
export STAGING_IP_RULE STAGING_BASIC_AUTH_HASH STAGING_GATE_TOKEN STAGING_COOKIE_SUFFIX
unset STAGING_BASIC_AUTH_PASSWORD

case "${1:-run}" in
  run) exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile ;;
  validate) exec caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile ;;
  *) fail "noma’lum buyruq: $1" ;;
esac
