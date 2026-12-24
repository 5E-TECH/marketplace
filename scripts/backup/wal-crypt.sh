#!/bin/sh
# BE-112: WAL segmentlarini shifrlash yoki ochish — ilova image'ida (age.mjs, BE-75). stdin: tar, stdout: tar. Har segment
# alohida shifrlanadi: zaxira serverida oddiy fayllar, bittasi `age -d -i <kalit> <segment>.gz.age | gunzip` bilan ham ochiladi.
#   sh scripts/backup/wal-crypt.sh encrypt <age1…>        <segment>.gz → <segment>.gz.age, oxirida `sums` (oqim to'liqligi belgisi)
#   sh scripts/backup/wal-crypt.sh decrypt <kalit fayli>  teskarisi, `sums` siz
set -eu
umask 077

work=$(mktemp -d)
trap 'rm -rf "${work:?}"' EXIT
mkdir "$work/in" "$work/out"
tar -xf - -C "$work/in"
for file in "$work"/in/*; do
  [ -f "$file" ] || { printf 'XATO: segmentlar oqimi bo‘sh\n' >&2; exit 1; }
  name=${file##*/}
  case "$1" in encrypt) name=$name.age ;; decrypt) name=${name%.age} ;; esac
  node scripts/backup/age.mjs "$1" "$2" < "$file" > "$work/out/$name"
  touch -r "$file" "$work/out/$name"
  rm -f "${file:?}"
done
cd "$work/out"
if [ "$1" = encrypt ]; then
  sha256sum -- * > "$work/sums"
  mv "$work/sums" .
  tar -cf - -- *.age sums
else
  tar -cf - -- *
fi
