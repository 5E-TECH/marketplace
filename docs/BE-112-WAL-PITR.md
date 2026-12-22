# BE-112: baza yo‘qolsa 1 soatdan ko‘p ma’lumot yo‘qolmaydi (WAL arxivi va vaqt nuqtasiga tiklash)

TZ T8 «Zaxira nusxa»: 2-bosqichda yo‘qotish oynasi ≤ 1 soat. Davomi: [BE-75-ZAXIRA](BE-75-ZAXIRA.md) (kunlik nusxa, shifrlash
kaliti, zaxira serveri — hammasi o‘shaniki). Serverdagi ish — Dilshod; kalit va parollar bu faylga, repoga va Trello’ga
yozilmaydi. **Sukutda o‘chiq.**

- [Qanday ishlaydi](#qanday-ishlaydi)
- [O‘rnatish](#ornatish-bir-marta) — 6 qadam
- [Tiklash](#tiklash)
- [Ogohlantirishlar](#ogohlantirishlar)
- [Disk to‘lib baza to‘xtamaydi](#disk-tolib-baza-toxtamaydi)
- [[taklif]lar](#takliflar-ega-tasdiqlaydi) · [Cheklovlar](#cheklovlar) · [Sinovlar](#sinovlar)

## Qanday ishlaydi

Postgres har o‘zgarishni avval jurnalga (WAL) yozadi. Jurnal bo‘laklari (segment) zaxira serveriga uzluksiz borib turadi.
Kuniga bir marta bazaning to‘liq «asosiy nusxasi» olinadi. Asosiy nusxa + undan keyingi segmentlar = bazaning istalgan
paytdagi holati.

```
Postgres ──(har 5 daqiqada segment yopiladi)──▶ navbat (wal_spool volume)          deploy/wal/spool.sh
navbat ──(har 5 daqiqada: age bilan shifrlash, SSH)──▶ zaxira serveri               scripts/wal-archive.sh ship
baza ──(24 soatda bir marta yoki arxivda uzilish bo‘lsa)──▶ zaxira serveri          scripts/wal-archive.sh base
zaxira serveri ──(har 5 daqiqada: yangi WAL kelyaptimi)──▶ kanal                    scripts/wal-check.sh
```

```
/srv/elchi-backups/wal/<klaster raqami>/
  base/<tugagan vaqti>.<birinchi segment>.<oxirgi segment>.tar.gz.age    7 kunlik [taklif]
  segments/<segment>.gz.age                                              fayl vaqti — segment yopilgan payt
```

- **Yo‘qotish oynasi:** 5 daqiqa (segment yopilishi) + 5 daqiqa (yuborish oralig‘i) + yuborishning o‘zi ≈ **10 daqiqa**.
- Segment navbatdan faqat zaxira serveri checksum ini tekshirib qabul qilgandan keyin o‘chadi.
- Asosiy nusxa unga kerakli hamma WAL yetib borgandan keyingina e’lon qilinadi: e’lon qilingani albatta ochiladi.
- Klaster raqami — har bir `initdb` da yangi. Server almashsa, yangi baza eskisining arxivi ustiga yozmaydi.
- Kunlik `.dump` (BE-26, BE-75) **qoladi**: u alohida format, eski holat (30 kun) va oylik mashq shundan.

## O‘rnatish (bir marta)

Oldin [BE-75](BE-75-ZAXIRA.md#ornatish-bir-marta) ning 1–5-qadamlari bajarilgan bo‘lsin (`BACKUP_REMOTE`, `BACKUP_SSH_KEY`,
`BACKUP_AGE_RECIPIENT` ishlaydi).

> ⚠️ Bu PR ning **birinchi deployida** arxiv o‘chiq bo‘lsa ham `postgres` konteyneri bir marta qayta yaratiladi (compose dagi
> xizmat ta’rifi o‘zgardi): baza bir necha soniya javob bermaydi, ma’lumot volume’da qoladi. Tinch vaqtda deploy qiling.

**1. Disk — prod serverda.** `df -h /var/lib/docker`: kamida 10 GB bo‘sh joy. Kamroq bo‘lsa, 2-qadamda `WAL_SPOOL_MAX_MB` va
`WAL_SPOOL_MIN_FREE_MB` ni kichraytiring ([nima uchun](#disk-tolib-baza-toxtamaydi)).

**2. Yoqish.** `.env.production` ga:

```dotenv
WAL_ARCHIVE_MODE=on
WAL_ARCHIVE_TIMEOUT=300
```

```sh
cd /srv/marketplace
docker compose --env-file .env.production -f docker-compose.prod.yml up -d postgres      # baza bir necha soniya qayta ishga tushadi
```

**3. Birinchi asosiy nusxa** (deploy foydalanuvchisi bilan). Birinchi safar 1–2 daqiqa kutib turishi mumkin: Postgres
navbat katalogi tayyor bo‘lgach qayta urinadi.

```sh
sh scripts/wal-archive.sh base       # «Asosiy nusxa tayyor: …»
sh scripts/wal-archive.sh status     # «Uzluksiz: ha»
```

**4. Jadval — prod serverda:**

```sh
sudo cp deploy/backup/elchi-wal-* /etc/systemd/system/
sudo sed -i 's/^User=.*/User=<deploy foydalanuvchisi>/' /etc/systemd/system/elchi-wal-ship.service /etc/systemd/system/elchi-wal-base.service
sudo systemctl daemon-reload && sudo systemctl enable --now elchi-wal-ship.timer elchi-wal-base.timer
journalctl -fu elchi-wal-ship        # har 5 daqiqada «WAL arxivi: …, uzilish: -»
```

Asosiy nusxa birinchisi olingan soatda takrorlanadi. Boshqa soatga surish: o‘sha soatda bir marta
`sh scripts/wal-archive.sh base --force`.

**5. Kuzatuv — zaxira serverida.** Prod server butunlay o‘chsa, xabar faqat shu yerdan ketadi. BE-74 dagi papkaga
(`/srv/elchi-monitor/scripts/`, yonida `ops-alert.sh`) `scripts/wal-check.sh` ni qo‘ying. Cron `/srv/elchi-backups` ni o‘qiy
oladigan foydalanuvchida (root yoki `elchi-backup`):

```cron
*/5 * * * * APP_ENV_FILE=/srv/elchi-monitor/.env BACKUP_DIR=/srv/elchi-backups sh /srv/elchi-monitor/scripts/wal-check.sh >/dev/null 2>&1
```

Ikkala serverda soat to‘g‘ri bo‘lsin (`timedatectl` — `synchronized: yes`): WAL yoshi vaqt bo‘yicha hisoblanadi.

**6. Tekshiruv** (kartadagi TC lar):

| TC | Prodda qanday |
|---|---|
| Qabul: RPO ≤ 1 soat | Bir kundan keyin bir necha marta `sh scripts/wal-archive.sh status` — «Baza hozir yo‘qolsa: oxirgi N soniya yo‘qoladi», N < 3600 (odatda 600 gacha) |
| TC1 | O‘sha buyruqda «Uzluksiz: ha» |
| TC2 | Test lid qoldiring, 40 daqiqadan keyin [tiklash](#tiklash) ni **zaxira serverida** lid qoldirilgandan 1 daqiqa keyingi vaqtga bajaring: natijada `lead.lead … oxirgisi <shu lid vaqti>`. Prodga tegmaydi |
| TC3 | `sudo systemctl stop elchi-wal-ship.timer elchi-wal-base.timer`; 20–25 daqiqada zaxira serveridan `wal_stale_firing`; `start` → `wal_stale_resolved` |

**O‘chirish:** taymerlarni `disable --now` qiling, zaxira serveridagi cron qatorini oling, `WAL_ARCHIVE_MODE=off`,
`up -d postgres`. Navbatdagi qoldiq: `docker compose … exec -u root postgres sh -c 'rm -f /var/lib/postgresql/wal-spool/*.gz'`.
Qayta yoqilsa, arxivdagi uzilishni skript o‘zi topadi va yangi asosiy nusxa oladi.

## Tiklash

`scripts/pitr-restore.sh` bazaning so‘ralgan paytdagi holatini **alohida, tarmoqsiz** konteynerda tiklaydi va oddiy dump qilib
beradi. Prodga tegmaydi.

**Zaxira serverida** (kod va image — BE-75, 7-qadam; bo‘sh joy — bazaning ikki barobari):

```sh
sudo install -d -m 700 /run/elchi-restore
sudo sh -c 'umask 077; cat > /run/elchi-restore/key.txt'        # yopiq kalitni qo‘yib, Ctrl+D
cd /srv/marketplace-restore
sudo RESTORE_ENV_FILE=/etc/elchi-restore.env sh scripts/pitr-restore.sh '2026-12-22 14:05'     # Toshkent vaqti
```

`latest` — arxivning oxirigacha (server yo‘qolgan). Natija:

```
So‘ralgan payt:      2026-12-22 14:05:00 (Toshkent)
Oxirgi tranzaksiya: 2026-12-22 14:04:58 (Toshkent)
lead.lead: 1204 ta, oxirgisi 2026-12-22 14:03:12
Dump tayyor: /root/tiklash/elchi-pitr-20261222T090500Z.dump
```

- **Vaqtni tanlash:** xatodan **oldingi** daqiqa. Bilmasangiz — bir necha vaqtga ketma-ket tiklab ko‘ring, har biri alohida dump.
- «DIQQAT: arxiv so‘ralgan paytgacha YETMADI» — ko‘rsatilgan vaqtdan keyingi yozuvlar arxivda yo‘q.
- **Prod serverning o‘zida** tiklash uchun arxiv avval nusxalanadi. Faqat `tar` yoki `rsync -a` bilan: fayl vaqtlari saqlansin.

  ```sh
  sudo install -d -o "$USER" -m 700 /srv/tiklash /run/elchi-restore
  ssh -i /srv/elchi-secrets/backup_ed25519 elchi-backup@<zaxira server> 'tar -cf - -C /srv/elchi-backups wal' | tar -xf - -C /srv/tiklash
  BACKUP_DIR=/srv/tiklash BACKUP_AGE_IDENTITY_FILE=/run/elchi-restore/key.txt sh scripts/pitr-restore.sh '2026-12-22 14:05'
  ```

**Bitta yozuv kerak bo‘lsa** (tasodifan o‘chirilgan): `--keep` bilan tiklang, konteyner ochiq qoladi —
`docker exec -it elchi-pitr psql -U <DB_USERNAME> -d <DB_NAME>`. Prodga qo‘lda ko‘chiriladi.

**Butun bazani almashtirish.** Qarorni ega beradi. Tartib kunlik zaxiraniki bilan **bir xil** — navbatchi qo‘llanmasi, «Bazani
tiklash» (BE-76, 4.6-bo‘lim): 2-qadamdan boshlab, `dump=` ga shu fayl qo‘yiladi. U yerdagi ogohlantirishlar (to‘lov va SMS ikkinchi
marta ketmasin) bu yerda ham kuchda. Zaxirada yo‘q narsalar va sirlar — [BE-75](BE-75-ZAXIRA.md#zaxirada-yoq-narsalar).

**Server butunlay yo‘qolgan bo‘lsa:** yangi serverda avval baza tiklanadi, `WAL_ARCHIVE_MODE` **keyin** yoqiladi. Teskarisi bo‘lib
qolgan bo‘lsa, arxivda ikkita klaster ko‘rinadi (skript aytadi) — eskisini `PITR_CLUSTER=<papka nomi>` bilan tanlang.

Oxirida: `sudo rm -r /run/elchi-restore`, dumplarni ham o‘chiring — ular **shifrlanmagan**.

## Ogohlantirishlar

Kanal va shakl — BE-26/BE-74 niki (`ALERT_WEBHOOK_URL`, `scripts/ops-alert.sh`). `<nom>_firing` bir marta keladi, tuzalsa
`<nom>_resolved`.

| Nom | Qayerdan | Ma’nosi | Birinchi qadam |
|---|---|---|---|
| `wal_archive` | prod | 20 daqiqadan beri zaxira serveriga yangi WAL yetmagan. Baza ishlayapti, lekin hozir yo‘qolsa shu vaqtdan keyingi hamma narsa yo‘qoladi | `detail` dagi sabab. «SSH» — zaxira serveri, kalit, `known_hosts`; «zaxira serverida disk» — `df -h`; «navbatga yozolmayapti» — `docker compose logs postgres`. Tuzatgach `sh scripts/wal-archive.sh ship` |
| `wal_stale` | zaxira serveri | O‘sha holat, zaxira serveridan qaralganda | `wal_archive` ham kelgan bo‘lsa — o‘sha. Kelmagan bo‘lsa prod server yoki taymer to‘xtagan: `systemctl list-timers 'elchi-wal*'` |
| `wal_gap` | prod | Arxivda uzilish: bitta yoki ko‘p segment yo‘q. Uzilish va undan keyingi asosiy nusxa orasidagi vaqtga tiklab **bo‘lmaydi** | Yangi asosiy nusxa 15 daqiqada o‘zi olinadi, tekshiring: `journalctl -u elchi-wal-base`. «diskda … MB qoldi» — avval diskni bo‘shating |
| `wal_base` | prod | 26 soatdan beri yangi asosiy nusxa yo‘q: tiklash sekinlashadi, zaxira serverida eski WAL yig‘iladi | `journalctl -u elchi-wal-base`; keyin `sh scripts/wal-archive.sh base --force` |

## Disk to‘lib baza to‘xtamaydi

Eng xavfli holat: arxiv to‘xtasa, Postgres segmentlarni o‘chirmaydi, disk to‘ladi va **baza to‘xtaydi**. Shuning uchun zaxira
serveri ishlamay qolsa:

1. Segmentlar navbatda yig‘iladi (odatda soatiga bir necha MB) va 20 daqiqada ogohlantirish keladi.
2. Navbat `WAL_SPOOL_MAX_MB` (4096) ga yetsa yoki diskda `WAL_SPOOL_MIN_FREE_MB` (2048) dan kam joy qolsa, yangi segmentlar
   **arxivlanmaydi**, Postgres ularni odatdagidek qayta ishlatadi. Baza ishlayveradi, `wal_gap` darhol keladi.
3. Aloqa tiklangach navbat o‘zi ketadi va yangi asosiy nusxa olinadi.

Ya’ni tanlov ataylab: arxivda uzilish — bazaning to‘xtashidan yaxshi. Skript fayli yo‘qolsa ham (`test ! -f …`) baza to‘xtamaydi.

## [taklif]lar (ega tasdiqlaydi)

1. Oraliqlar: segment 5 daqiqada yopiladi, 5 daqiqada bir yuboriladi (yo‘qotish ≈ 10 daqiqa, TZ chegarasi — 60).
2. Ogohlantirish — 20 daqiqadan keyin: tuzatish uchun 40 daqiqa qoladi, bitta uzilgan ulanish uyg‘otmaydi.
3. Asosiy nusxa har kuni, saqlash 7 kun (`WAL_KEEP_DAYS`): shu oynada istalgan daqiqaga, undan eskisiga — kunlik `.dump` (30 kun).
4. Navbat chegarasi 4 GB, diskda qoladigan joy 2 GB.
5. Vosita — oddiy skript, BE-75 dagi age kaliti va SSH bilan. pgBackRest tanlanmadi: `postgres:16-alpine` da yo‘q (o‘z image’imiz
   kerak), shifrlash paroli esa prodda turishi shart — prodga kirgan odam hamma eski nusxani ocha oladi. WAL-G ham image’da yo‘q.
   Baza ~50 GB dan oshsa qayta ko‘riladi: kunlik to‘liq nusxa og‘irlashadi, pgBackRest faqat farqni ola oladi.
6. Har oylik mashqda (BE-75) `pitr-restore.sh latest` ham yurgizilsin.

## Cheklovlar

- Fayllar (MinIO) bu yerga kirmaydi — ular kuniga bir marta (BE-75).
- Prod SSH kaliti zaxira serverida o‘chirish huquqiga ega (BE-75 dagi cheklov): prodni egallagan odam arxivni ocholmaydi, lekin
  o‘chira oladi.
- Eski klaster papkasi (server almashgandan keyin) o‘zi o‘chmaydi: kerak bo‘lmay qolgach qo‘lda o‘chiring, ichida shaxsiy
  ma’lumot bor.
- Server provayder snapshot’idan orqaga qaytarilsa, segment raqamlari takrorlanadi: zaxira serverida `wal/<klaster>` papkasini boshqa
  nomga o‘tkazing va `sh scripts/wal-archive.sh base --force`.
- Proddan o‘chirilgan yoki niqoblangan shaxsiy ma’lumot (BE-127) arxivda yana 7–8 kun turadi (kunlik dumpda — 30 kun).

## Sinovlar

SINOVLAR_BU_YERGA
