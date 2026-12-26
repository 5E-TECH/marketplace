#!/bin/sh
# BE-74: server diski va zaxira yangiligi — cron har soatda, asosiy VA zaxira serverida (docs/BE-74-METRIKALAR.md).
# Zaxira xato bilan tugasa db-backup.sh o'zi xabar beradi; bu skript zaxira umuman ishga tushmagan holatni ushlaydi.
#
#   OPS_DISK_PATHS         tekshiriladigan yo'llar, bo'sh joy bilan (sukut: /)
#   OPS_DISK_MAX_PERCENT   sukut 85 [taklif]
#   BACKUP_DIR             zaxira katalogi (sukut: backups — db-backup.sh dagidek)
#   BACKUP_MAX_AGE_HOURS   sukut 26 [taklif]: kunlik zaxira + 2 soat
#   OPS_STATE_DIR          ochiq ogohlantirishlar belgisi (sukut: ~/.elchi-ops)
set -eu

script_dir=$(dirname "$0")
disk_max=${OPS_DISK_MAX_PERCENT:-85}
backup_dir=${BACKUP_DIR:-backups}
backup_hours=${BACKUP_MAX_AGE_HOURS:-26}
state_dir=${OPS_STATE_DIR:-$HOME/.elchi-ops}
mkdir -p "$state_dir" || true

# condition <nom> <buzilgan matn yoki ''> <tiklangan matn>: bir marta firing, me'yorga qaytsa resolved. Yetkazilmasa
# (yoki belgi yozilmasa — disk to'la) keyingi soatda qayta yuboriladi.
condition() {
  mark="$state_dir/$1.open"
  if [ -n "$2" ]; then
    [ -e "$mark" ] || { sh "$script_dir/ops-alert.sh" "$1_firing" "$2" && touch "$mark"; } || true
  elif [ -e "$mark" ]; then
    sh "$script_dir/ops-alert.sh" "$1_resolved" "$3" && rm -f "$mark" || true
  fi
}

full=''
for path in ${OPS_DISK_PATHS:-/}; do
  used=$(df -P "$path" | awk 'NR == 2 { sub("%", "", $5); print $5 }')
  if [ "${used:-100}" -ge "$disk_max" ]; then full="$full $path — ${used:-?}%"; fi
done
condition disk "${full:+Disk to‘lyapti:$full (chegara $disk_max%)}" 'Disk me’yorda'

# zaxira serverida nusxa shifrlangan: `.dump.age` (BE-75); yarim yuklangan `.partial` hisobga olinmaydi
fresh=$(find "$backup_dir" -type f \( -name 'elchi-marketplace-*.dump' -o -name 'elchi-marketplace-*.dump.age' \) \
  -size +0 -mmin "-$((backup_hours * 60))" 2>/dev/null | head -n 1)
stale=''
if [ -z "$fresh" ]; then stale="Oxirgi $backup_hours soatda zaxira nusxa yo‘q: $backup_dir"; fi
condition backup_stale "$stale" 'Yangi zaxira nusxa bor'

# BE-75: MinIO fayllari nusxasi — prodda oxirgi muvaffaqiyat belgisi, zaxira serverida e'lon qilingan nusxa. O'rnatilmagan
# bo'lsa (minio/ yo'q) tekshirilmaydi; skript yiqilsa minio-backup.sh o'zi xabar beradi, bu — umuman ishga tushmagan holat.
minio_stale=''
if [ -d "$backup_dir/minio" ] && [ -z "$(find "$backup_dir/minio" -type f \( -name last-success.json -o -path '*/snapshots/*.sha256' \) \
  -mmin "-$((backup_hours * 60))" 2>/dev/null | head -n 1)" ]; then
  minio_stale="Oxirgi $backup_hours soatda MinIO fayllari nusxasi yo‘q: $backup_dir/minio"
fi
condition minio_backup_stale "$minio_stale" 'MinIO fayllarining yangi nusxasi bor'
