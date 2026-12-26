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

# incoming/ dagi blob'lar: faqat o'zi hisoblangan checksum nomiga TENG bo'lgani blobs/ ga o'tadi, qolgani o'chiriladi.
# Biror qadam yiqilsa ham (masalan, disk to'la: checksum ro'yxati ham yozilmaydi) — 1, tekshirilmagan fayl o'tmaydi.
# `||` bilan chaqirilganda `set -e` ishlamaydi, shuning uchun har qadam o'zi tekshiriladi.
promote() {
  [ -d incoming/blobs ] || return 0
  find incoming/blobs -type f -exec sha256sum {} + > incoming/sums || return 1
  broken=0
  while read -r sum file; do
    case "$file" in
      */"$sum".age)
        to=${file%/*}
        to=blobs/${to##*/}
        [ -d "$to" ] || mkdir -p "$to" || return 1
        mv -f "$file" "$to/" || return 1
        ;;
      *)
        printf 'Buzilgan yoki yarim yuklangan: %s\n' "$file" >&2
        rm -f "$file"
        broken=1
        ;;
    esac
  done < incoming/sums
  return "$broken"
}

# Muddati o'tgan nusxalar (`keep_days` kun), keyin hech qaysi qolgan nusxada yo'q blob'lar. Faqat yangi nusxa to'liq
# qabul qilingandan keyin chaqiriladi, shuning uchun oxirgi nusxa hech qachon o'chmaydi. Ro'yxatlardan biri o'qilmasa —
# hech narsa o'chirilmaydi (`set -e`).
prune() {
  find snapshots -type f -name '*.sha256' -mtime "+$keep_days" ! -name "$snapshot.sha256" > incoming/expired
  while IFS= read -r list; do
    rm -f "$list" "${list%.sha256}.manifest.age"
  done < incoming/expired
  cat snapshots/*.sha256 > incoming/lists
  cut -c67- incoming/lists > incoming/names
  sort -u incoming/names > incoming/used
  find blobs -type f > incoming/files
  sort incoming/files > incoming/present
  comm -13 incoming/used incoming/present > incoming/unused
  while IFS= read -r file; do rm -f "$file"; done < incoming/unused
}

case "$step" in
  list)
    promote || printf 'Oldingi yuklashning qoldig‘i to‘liq o‘tmadi — qayta yuboriladi\n' >&2
    rm -rf incoming
    find blobs -type f -name '*.age' | sed 's|.*/||; s|\.age$||'
    ;;
  receive)
    rm -rf incoming
    mkdir incoming
    unpacked=0
    tar -xmf - -C incoming || unpacked=$?
    promote || { printf 'XATO: yuklangan fayllar tekshiruvdan o‘tmadi (checksum yoki disk to‘la)\n' >&2; exit 4; }
    if [ "$unpacked" != 0 ] || [ ! -f "incoming/snapshots/$snapshot.sha256" ]; then
      printf 'XATO: oqim oxirigacha kelmadi — nusxa e’lon qilinmadi\n' >&2
      exit 5
    fi
    mv "incoming/snapshots/$snapshot.manifest.age" snapshots/
    # ro'yxatdagi hamma fayl joyidami (oldindan bor blob'lar ham), ro'yxatning o'zi — eng oxirida
    head -n 1 "incoming/snapshots/$snapshot.sha256" | sha256sum -c - >/dev/null
    cut -c67- "incoming/snapshots/$snapshot.sha256" | while IFS= read -r file; do
      [ -s "$file" ] || { printf 'XATO: nusxadagi fayl yo‘q: %s\n' "$file" >&2; exit 6; }
    done
    sync # tok o'chsa «bor» deb sanalgan fayl bo'sh qolmasin
    mv "incoming/snapshots/$snapshot.sha256" snapshots/
    prune
    rm -rf incoming
    ;;
esac
