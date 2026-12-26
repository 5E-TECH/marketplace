#!/bin/sh
# BE-112: WAL arxivi yangiligi — ZAXIRA SERVERIDA, cron har 5 daqiqada. Prod server butunlay o'chsa yoki u yerdagi taymer
# to'xtasa ham xabar shu yerdan ketadi: `wal_stale_firing`, tuzalgach `wal_stale_resolved`. Prod tomonidagi sabablarni
# scripts/wal-archive.sh o'zi aytadi. Kalit ham, paket ham kerak emas — yonida ops-alert.sh bo'lsa bas.
#
#   BACKUP_DIR            zaxira katalogi (prod BACKUP_REMOTE dagi)
#   WAL_MAX_AGE_MINUTES   sukut 20 [taklif]
#   OPS_STATE_DIR         ochiq ogohlantirish belgisi (sukut: ~/.elchi-ops — ops-host-check.sh dagidek)
set -eu

script_dir=$(cd "$(dirname "$0")" && pwd)
max_age=${WAL_MAX_AGE_MINUTES:-20}
case "$max_age" in ''|*[!0-9]*|0) max_age=20 ;; esac
state_dir=${OPS_STATE_DIR:-$HOME/.elchi-ops}
mkdir -p "$state_dir" || true
mark="$state_dir/wal_stale.open"

# fayl vaqti — segment prodda yopilgan payt; eng yangisi bo'yicha (eski baza klasterlarining papkalari ham bo'lishi mumkin)
newest=$(find "${BACKUP_DIR:?BACKUP_DIR kerak}/wal" -type f -path '*/segments/*.gz.age' -exec stat -c %Y {} + 2>/dev/null |
  sort -n | tail -n 1)
age=$((($(date +%s) - ${newest:-0}) / 60))
if [ "$age" -lt -5 ]; then
  text="WAL arxivining yoshi bilinmayapti: oxirgi segment vaqti kelajakda ($((-age)) daqiqa). Ikkala serverda soatni tekshiring: timedatectl"
elif [ "$age" -lt "$max_age" ]; then
  text=
elif [ -n "$newest" ]; then
  text="Prod bazaning WAL arxivi kelmayapti: oxirgisi $age daqiqa oldingi (chegara $max_age daqiqa). Prod baza hozir yo‘qolsa, shundan keyingi hamma yozuv yo‘qoladi. Prodda: journalctl -u elchi-wal-ship"
else
  text="Prod bazaning WAL arxivi kelmayapti: hali birorta ham yo‘q. Prodda: journalctl -u elchi-wal-ship"
fi
if [ -z "$text" ]; then
  printf 'Oxirgi WAL %s daqiqa oldingi\n' "$age"
  if [ -e "$mark" ]; then
    { sh "$script_dir/ops-alert.sh" wal_stale_resolved "Zaxira serveriga WAL yana kelyapti" && rm -f "${mark:?}"; } || true
  fi
else
  printf '%s\n' "$text" >&2 || true
  [ -e "$mark" ] || { sh "$script_dir/ops-alert.sh" wal_stale_firing "$text" && touch "$mark"; } || true
fi
