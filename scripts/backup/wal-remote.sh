# shellcheck shell=sh
# BE-112: WAL arxivining zaxira serveridagi tomoni. BE-75 dagi receive.sh kabi u yerga o'rnatilmaydi: wal-archive.sh matnini
# ssh buyrug'i qilib yuboradi (oldiga qiymatlarni qo'yib). Kalit bu yerda kerak emas — hammasi fayl nomlari bo'yicha.
#
#   $root/wal/<cluster>/segments/<segment>.gz.age                                WAL; vaqti — segment prodda yopilgan payt
#   $root/wal/<cluster>/base/<tugagan vaqti>.<birinchi>.<oxirgi segment>.tar.gz.age   asosiy nusxalar
# <cluster> — baza klasteri raqami (system_identifier): yangi serverdagi yangi baza eskisining WAL i ustiga yozmasin.
#
#   step=receive  stdin (wal-crypt.sh oqimi) → checksum → segments/; qabul qilinganlari `qabul <nom>`, keyin status
#   step=status   oxirgi asosiy nusxa; eng yangi segment; asosiy nusxadan beri birinchi yo'q segment (`-` — uzilish yo'q)
#   step=base     stdin → yarim yuklangan asosiy nusxa
#   step=publish  name, sum, keep_days: WAL i to'liq bo'lsa e'lon qilish, keyin muddati o'tganini o'chirish
#   step=chain    from: shu segmentdan uzluksiz segmentlar ro'yxati (pitr-restore.sh)
set -eu
umask 077
LC_ALL=C
export LC_ALL
cd "$root/wal/$cluster" 2>/dev/null || {
  mkdir -p "$root/wal/$cluster"
  cd "$root/wal/$cluster"
}
[ -d segments ] && [ -d base ] || mkdir -p segments base
fail() {
  printf 'XATO: %s\n' "$1" >&2
  exit 5
}

segments() { ls segments | sed -n 's/^\([0-9A-F]\{24\}\)\.gz\.age$/\1/p' | sort; }
bases() { ls base | sed -n '/^[0-9]\{8\}T[0-9]\{6\}Z\.[0-9A-F]\{24\}\.[0-9A-F]\{24\}\.tar\.gz\.age$/p' | sort; }
# 0000000100000002000000FF → 000000010000000300000000 (segment 16 MB: oxirgi 8 belgi 00…FF)
after() {
  rest=${1#????????}
  log=${rest%????????}
  if [ "${rest#????????}" = 000000FF ]; then
    printf '%s%08X00000000' "${1%"$rest"}" $((0x$log + 1))
  else
    printf '%s%08X' "${1%????????}" $((0x${rest#????????} + 1))
  fi
}
# $1 dan boshlab: last — oxirgi uzluksiz segment, gap — undan keyingi yo'q segment (keyinroqlari bor bo'lsa)
walk() {
  last=-
  gap=-
  next=$1
  while IFS= read -r segment; do
    [ -n "$segment" ] || continue
    if [ "$segment" != "$next" ]; then
      gap=$next
      break
    fi
    last=$segment
    next=$(after "$segment")
  done <<LIST
$(segments | awk -v from="$1" '($0 "") >= (from "")')
LIST
}
status() {
  base=$(bases | tail -n 1)
  newest=$(segments | tail -n 1)
  gap=-
  if [ -n "$base" ]; then
    first=${base#*.}
    walk "${first%%.*}"
    printf 'base %s %s\n' "$base" "$(stat -c %Y "base/$base")"
  fi
  if [ -n "$newest" ]; then printf 'newest %s %s\n' "$newest" "$(stat -c %Y "segments/$newest.gz.age")"; fi
  printf 'gap %s\n' "$gap"
}

case "$step" in
  status) status ;;
  chain)
    walk "$from"
    [ "$last" != - ] || fail "asosiy nusxaning birinchi segmenti yo‘q: $from"
    segments | awk -v from="$from" -v to="$last" '($0 "") >= (from "") && ($0 "") <= (to "") { print $0 ".gz.age" }'
    ;;
  receive)
    rm -rf incoming
    mkdir incoming
    tar -xf - -C incoming || fail 'WAL oqimi uzildi yoki zaxira serverida disk to‘la'
    [ -f incoming/sums ] || fail 'WAL oqimi oxirigacha kelmadi'
    (cd incoming && sha256sum -c sums) >/dev/null || fail 'yuklangan WAL checksum ga mos emas'
    cut -c67- incoming/sums > incoming/names
    sync # tok o'chsa prodda o'chirilgan segment bu yerda bo'sh qolmasin
    while IFS= read -r file; do mv -f "incoming/$file" segments/; done < incoming/names
    sync
    sed 's/^/qabul /' incoming/names
    rm -rf incoming
    status
    ;;
  base)
    rm -f base.partial
    cat > base.partial || fail 'asosiy nusxa yozilmadi — zaxira serverida disk to‘lami?'
    ;;
  publish)
    [ "$(sha256sum < base.partial | cut -d' ' -f1)" = "$sum" ] || fail 'asosiy nusxa checksum ga mos emas'
    range=${name#*.}
    to=${range#*.}
    walk "${range%%.*}"
    # nusxa olinayotgan paytdagi WAL siz u ochilmaydi
    [ "$last" != - ] && [ "$(printf '%s\n%s\n' "$to" "$last" | sort | head -n 1)" = "$to" ] ||
      fail "asosiy nusxaga kerakli WAL to‘liq emas (${range%%.*} … $to, yo‘g‘i: $gap)"
    sync
    mv base.partial "base/$name.tar.gz.age"
    # Muddat (keep_days): undan eski nusxalardan eng yangisi qoladi — oynaning boshiga ham tiklash mumkin bo'lsin.
    # Yangi nusxa e'lon qilingandan keyingina ishlaydi: arxiv to'xtab qolsa eski nusxalar o'chmaydi.
    find base -type f -name '*.tar.gz.age' -mmin "+$((keep_days * 1440))" | sort | sed '$d' |
      while IFS= read -r file; do rm -f "${file:?}"; done
    oldest=$(bases | head -n 1)
    oldest=${oldest#*.}
    # timeline (birinchi 8 belgi) hisobga olinmaydi — pg_archivecleanup kabi; `.history` fayllar qoladi
    ls segments | awk -v oldest="${oldest%%.*}" \
      '/^[0-9A-F]+\./ && length($0) > 24 && !/history/ && (substr($0, 9, 16) "") < (substr(oldest, 9, 16) "")' |
      while IFS= read -r file; do rm -f "segments/${file:?}"; done
    ;;
esac
