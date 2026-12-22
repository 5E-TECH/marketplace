# shellcheck shell=sh
# BE-75: MinIO zaxirasini qabul qilish. Bu fayl ZAXIRA SERVERIDA ishlaydi, lekin u yerga o'rnatilmaydi: minio-backup.sh
# matnini ssh buyrug'i qilib yuboradi (oldiga root, step, snapshot, keep_days qiymatlarini qo'yib).
#   step=list    — bor fayllar (blob) nomlari; oldingi uzilgan yuklashning butun fayllari ham joyiga o'tadi
#   step=receive — stdin dagi tar oqimi → checksum → nusxa e'loni → muddati o'tganini o'chirish
# Kalit bu yerda kerak emas: blob nomi — o'z baytlarining SHA-256 i.
set -eu
umask 077
LC_ALL=C
export LC_ALL
mkdir -p "$root/minio/blobs" "$root/minio/snapshots"
cd "$root/minio"

# incoming/ dagi blob'lar: checksum nomiga mos kelsa — blobs/ ga, mos kelmasa — o'chiriladi. Buzilgani bo'lsa — 1.
promote() {
  [ -d incoming/blobs ] || return 0
  find incoming/blobs -type f -exec sha256sum {} + |
    awk '{ name = $2; sub(/.*\//, "", name); if (name != $1 ".age") print $2 }' > incoming/broken
  while IFS= read -r file; do
    printf 'Buzilgan yoki yarim yuklangan: %s\n' "$file" >&2
    rm -f "$file"
  done < incoming/broken
  for from in incoming/blobs/*/; do
    [ -d "$from" ] || continue
    to="blobs/$(basename "$from")"
    mkdir -p "$to"
    find "$from" -type f -exec mv -f {} "$to/" \;
  done
  [ ! -s incoming/broken ]
}

# Muddati o'tgan nusxalar (`keep_days` kun), keyin hech qaysi qolgan nusxada yo'q blob'lar. Faqat yangi nusxa to'liq
# qabul qilingandan keyin chaqiriladi, shuning uchun oxirgi nusxa hech qachon o'chmaydi.
prune() {
  find snapshots -type f -name '*.sha256' -mtime "+$keep_days" ! -name "$snapshot.sha256" |
    while IFS= read -r list; do
      rm -f "$list" "${list%.sha256}.manifest.age"
    done
  cat snapshots/*.sha256 | cut -c67- | sort -u > incoming/used
  find blobs -type f | sort > incoming/present
  comm -13 incoming/used incoming/present | while IFS= read -r file; do rm -f "$file"; done
}

case "$step" in
  list)
    promote || true
    rm -rf incoming
    find blobs -type f -name '*.age' | sed 's|.*/||; s|\.age$||'
    ;;
  receive)
    rm -rf incoming
    mkdir incoming
    unpacked=0
    tar -xmf - -C incoming || unpacked=$?
    promote || { printf 'XATO: yuklangan fayl checksum ga mos emas\n' >&2; exit 4; }
    if [ "$unpacked" != 0 ] || [ ! -f "incoming/snapshots/$snapshot.sha256" ]; then
      printf 'XATO: oqim oxirigacha kelmadi — nusxa e’lon qilinmadi\n' >&2
      exit 5
    fi
    mv "incoming/snapshots/$snapshot.manifest.age" snapshots/
    # ro'yxatdagi hamma fayl joyidami (oldindan bor blob'lar ham), ro'yxatning o'zi — eng oxirida
    head -n 1 "incoming/snapshots/$snapshot.sha256" | sha256sum -c - >/dev/null
    cut -c67- "incoming/snapshots/$snapshot.sha256" | while IFS= read -r file; do
      [ -f "$file" ] || { printf 'XATO: nusxadagi fayl yo‘q: %s\n' "$file" >&2; exit 6; }
    done
    mv "incoming/snapshots/$snapshot.sha256" snapshots/
    prune
    rm -rf incoming
    ;;
esac
