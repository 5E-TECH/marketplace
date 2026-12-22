#!/bin/sh
set -eu

ready_attempts=${RESTORE_READY_ATTEMPTS:-60}
case "$ready_attempts" in
  ''|*[!0-9]*|0) printf 'RESTORE_READY_ATTEMPTS musbat butun son bo‘lishi kerak\n' >&2; exit 1 ;;
esac

backup=${1:-}
if [ -z "$backup" ]; then
  # yopiq kalit berilgan — zaxira serveri: shifrlangan nusxalar (BE-75)
  backup=$(find "${BACKUP_DIR:-backups}" -type f -name "elchi-marketplace-*.dump${BACKUP_AGE_IDENTITY_FILE:+.age}" | sort | tail -n 1)
fi
test -n "$backup"
test -s "$backup"
test -f "$backup.sha256"
# checksum fayl nomi bilan yozilgan (db-backup.sh) — nusxa katalogida tekshiriladi
(cd "$(dirname "$backup")" && sha256sum -c "$(basename "$backup").sha256")

container="marketplace-restore-test-$$"
# -v: postgres image'ining nomsiz volume'i ham — aks holda har sinovdan bazaning ochiq nusxasi diskda qoladi
cleanup() { docker rm -fv "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

docker run -d --name "$container" -e POSTGRES_PASSWORD=restore_test -e POSTGRES_DB=restore_test postgres:16-alpine >/dev/null
attempt=0
until docker exec "$container" pg_isready -U postgres -d restore_test >/dev/null 2>&1; do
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
docker exec "$container" pg_restore --exit-on-error -U postgres -d restore_test --no-owner --no-acl /tmp/backup.dump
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
