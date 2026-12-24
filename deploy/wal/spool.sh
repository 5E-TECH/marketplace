#!/bin/sh
# BE-112: Postgres `archive_command` — POSTGRES KONTEYNERIDA, har tugagan WAL segmenti uchun (docker-compose.prod.yml):
#   sh /opt/elchi-wal/spool.sh "%p" "%f"
# Segmentni siqib navbat katalogiga qo'yadi, xolos. Zaxira serveriga scripts/wal-archive.sh yuboradi: tarmoq bu yerda yo'q,
# zaxira serveri o'chsa ham Postgres uni kutmaydi.
#
# ARXIV BAZANI TO'XTATMASIN. Bu skript xato qaytarsa, Postgres segmentni o'chirmaydi va pg_wal disk to'lguncha o'sadi —
# keyin baza to'xtaydi. Shuning uchun chegaradan o'tganda segment TASHLANADI (chiqish kodi 0): arxivda uzilish bo'ladi
# (ogohlantirish va yangi asosiy nusxa — wal-archive.sh), baza esa ishlayveradi.
#   WAL_SPOOL_MAX_MB       navbat (yoki navbatga yozib bo'lmasa — pg_wal) shundan oshmasin
#   WAL_SPOOL_MIN_FREE_MB  baza diskida shuncha joy qolsin
set -u
umask 077

src=$1
name=$2
spool=${WAL_SPOOL_DIR:-/var/lib/postgresql/wal-spool}
max_mb=${WAL_SPOOL_MAX_MB:-4096}
min_free_mb=${WAL_SPOOL_MIN_FREE_MB:-2048}
# noto'g'ri qiymat («4GB», 9 xonali son) hamma segmentni tashlab yubormasin
case "$max_mb" in ''|*[!0-9]*|?????????*) max_mb=4096 ;; esac
case "$min_free_mb" in ''|*[!0-9]*|?????????*) min_free_mb=2048 ;; esac

drop() {
  printf 'elchi-wal: %s ARXIVLANMADI: %s\n' "$name" "$1" >&2
  # birinchisi yetarli; disk to'la bo'lsa yozilmaydi ham — uzilishni wal-archive.sh zaxira serveridagi nomlardan ham topadi
  [ -e "$spool/dropped" ] ||
    { printf '%s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$name" "$1" > "$spool/dropped"; } 2>/dev/null
  exit 0
}
size_mb() { du -sk "$1" 2>/dev/null | awk '{ print int($1 / 1024) }'; }

# asosiy nusxa haqidagi ma'lumotnoma — tiklashga kerak emas
case "$name" in *.backup) exit 0 ;; esac

free_mb=$(df -Pk . | awk 'NR == 2 { print int($4 / 1024) }')
[ "${free_mb:-0}" -ge "$min_free_mb" ] || drop "diskda ${free_mb:-0} MB joy qoldi (chegara $min_free_mb MB)"
used_mb=$(size_mb "$spool")
[ "${used_mb:-0}" -lt "$max_mb" ] || drop "navbat $used_mb MB ga yetdi (chegara $max_mb MB) — zaxira serveriga yuborilmayapti"

# Navbat klaster (system_identifier — pg_control ning birinchi 8 bayti) bo'yicha: baza yangidan yaratilsa (initdb), raqamlari
# bir xil segmentlar eskisining hali yuborilmagani ustiga yozilmaydi.
cluster=$(od -An -tu8 -N8 global/pg_control 2>/dev/null | tr -d ' ')
# vaqti — segment yopilgan payt (`touch -r`): «oxirgi arxivlangan WAL yoshi» shundan hisoblanadi
partial="$spool/$cluster/.$name.partial"
if [ -n "$cluster" ] && mkdir -p "$spool/$cluster" && gzip -c "$src" > "$partial" && touch -r "$src" "$partial" &&
  sync "$partial" && mv -f "$partial" "$spool/$cluster/$name.gz" && sync "$spool/$cluster"; then
  exit 0
fi
rm -f "$partial" 2>/dev/null
wal_mb=$(size_mb "$(dirname "$src")")
[ "${wal_mb:-0}" -lt "$max_mb" ] || drop "navbatga yozib bo‘lmayapti, pg_wal ${wal_mb} MB (chegara $max_mb MB)"
exit 1 # Postgres shu segmentni qayta beradi
