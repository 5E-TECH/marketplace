#!/bin/sh
set -eu

# BE-74: tiklash sinovi yiqilsa (nusxa yo'q, checksum, pg_restore, jadvallar) — navbatchiga xabar.
script_dir=$(dirname "$0")
container="marketplace-restore-test-$$"
on_exit() {
  code=$?
  trap '' HUP PIPE # SSH uzilgan bo'lsa ham xabar ketsin
  # BE-75, -v: postgres image'ining nomsiz volume'i ham — aks holda har sinovdan bazaning ochiq nusxasi diskda qoladi
  docker rm -fv "$container" >/dev/null 2>&1 || true
  if [ "$code" -ne 0 ]; then
    sh "$script_dir/ops-alert.sh" restore_test_failed "Zaxirani tiklash sinovi yiqildi (${backup:-nusxa topilmadi}, chiqish kodi $code)" || true
  fi
}
trap on_exit EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 141' PIPE
trap 'exit 143' TERM

backup=${1:-}
ready_attempts=${RESTORE_READY_ATTEMPTS:-60}
case "$ready_attempts" in
  ''|*[!0-9]*|0) printf 'RESTORE_READY_ATTEMPTS musbat butun son bo‘lishi kerak\n' >&2; exit 1 ;;
esac

if [ -z "$backup" ]; then
  # yopiq kalit berilgan — zaxira serveri: shifrlangan nusxalar (BE-75)
  backup=$(find "${BACKUP_DIR:-backups}" -type f -name "elchi-marketplace-*.dump${BACKUP_AGE_IDENTITY_FILE:+.age}" | sort | tail -n 1)
fi
test -n "$backup"
test -s "$backup"
test -f "$backup.sha256"
# checksum fayl nomi bilan yozilgan (db-backup.sh) — nusxa katalogida tekshiriladi
(cd "$(dirname "$backup")" && sha256sum -c "$(basename "$backup").sha256")

docker run -d --name "$container" -e POSTGRES_PASSWORD=restore_test -e POSTGRES_DB=restore_test postgres:16-alpine >/dev/null
attempt=0
# TCP orqali: image birinchi ishga tushishda bazani vaqtinchalik serverda (faqat soket) yaratib, uni qayta ishga tushiradi —
# soket bo'yicha «tayyor» o'sha paytda ham chiqadi va pg_restore yiqiladi (kunlik ishda shunday bo'lgan)
until docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -d restore_test >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge "$ready_attempts" ]; then
    printf 'Restore PostgreSQL tayyor bo‘lmadi\n' >&2
    exit 1
  fi
  sleep 1
done
case "$backup" in
  *.age)
    # BE-75: shifrlangan nusxa to'g'ridan-to'g'ri konteynerga ochiladi — serverda ochiq fayl ham, Docker logi ham qolmaydi
    identity=${BACKUP_AGE_IDENTITY_FILE:?shifrlangan nusxa: yopiq kalit fayli kerak (BACKUP_AGE_IDENTITY_FILE)}
    # quvurda faqat oxirgi buyruqning kodi ko'rinadi — ochish natijasi 3-deskriptor orqali
    decrypted=$({
      {
        docker run --rm -i --network none --log-driver none --user "$(id -u):$(id -g)" \
          -v "$(cd "$(dirname "$0")" && pwd):/app/scripts:ro" \
          -v "$(cd "$(dirname "$identity")" && pwd)/$(basename "$identity"):/run/identity:ro" elchi-marketplace:latest \
          node scripts/backup/age.mjs decrypt /run/identity < "$backup" && echo ok >&3
      } | docker exec -i "$container" sh -c 'cat > /tmp/backup.dump' >&2
    } 3>&1)
    [ "$decrypted" = ok ] || { printf 'Nusxa ochilmadi: %s\n' "$backup" >&2; exit 1; }
    ;;
  *) docker cp "$backup" "$container:/tmp/backup.dump" ;;
esac
# pg_restore xatosida baza qatori (telefon, ism) bo'lishi mumkin, CI logi esa ochiq — matni faqat serverda, nusxa yonida;
# muddati nusxa bilan birga tugaydi (db-backup.sh)
errors="$backup.restore-error.log"
(umask 077 && : > "$errors")
docker exec "$container" pg_restore --exit-on-error -U postgres -d restore_test --no-owner --no-acl /tmp/backup.dump 2> "$errors" || {
  code=$?
  printf 'pg_restore yiqildi, sababi serverda: %s\n' "$errors" >&2
  exit "$code"
}
rm -f "$errors"
# A blank database already has the public schema; count(*) on schemas is not proof.
# BE-13 TC9: lid-sotuv jadvallari ham — lidlar (BE-10), posilka (BE-19), yangi moliya hisoblari (BE-22, BE-23, BE-33, BE-35).
# BE-75: jadval hozirgi sxemada bo'lishi shart (backup.test.mjs migratsiyalar bilan solishtiradi) — BE-70 finance.payout ni o'chirgan.
docker exec "$container" psql -U postgres -d restore_test -v ON_ERROR_STOP=1 -Atqc '
  SELECT count(*) FROM identity.users;
  SELECT count(*) FROM catalog.shop;
  SELECT count(*) FROM catalog.product;
  SELECT count(*) FROM checkout.sales_order;
  SELECT count(*) FROM checkout.parcel;
  SELECT count(*) FROM payment.payment;
  SELECT count(*) FROM finance.account;
  SELECT count(*) FROM lead.lead;
  SELECT count(*) FROM finance.journal;
  SELECT count(*) FROM finance.ledger_entry;
  SELECT count(*) FROM finance.withdrawal_request;
  SELECT count(*) FROM finance.wholesaler_settlement;
  SELECT count(*) FROM finance.fee_hold;
' >/dev/null
printf 'Restore testi muvaffaqiyatli: %s\n' "$backup"
