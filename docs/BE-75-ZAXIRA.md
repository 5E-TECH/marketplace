# BE-75: zaxira nusxa — fayllar har kuni, to‘liq tiklash mashqi har oy

TZ T8 «Zaxira nusxa» (kunlik, O‘zbekistondagi boshqa serverga; tiklash sinovi oyiga bir marta), T9-15. Davomi: BE-26
(baza zaxirasi), [C4.6-RUNBOOK](C4.6-RUNBOOK.md). Serverdagi ish — Dilshod; kalit va parollar bu faylga, repoga va
Trello’ga yozilmaydi.

- [Qanday ishlaydi](#qanday-ishlaydi)
- [O‘rnatish](#ornatish-bir-marta) — bir marta, 8 qadam
- [Har oy](#har-oy)
- [Ogohlantirishlar](#ogohlantirishlar)
- [Haqiqiy tiklash](#haqiqiy-tiklash)
- [Zaxirada yo‘q narsalar](#zaxirada-yoq-narsalar)
- [[taklif]lar](#takliflar-ega-tasdiqlaydi) · [Sinovlar](#sinovlar)

## Qanday ishlaydi

| | Baza | Fayllar (MinIO) |
|---|---|---|
| Skript (prod) | `scripts/db-backup.sh` | `scripts/minio-backup.sh` |
| Qachon | har kuni 02:15 (`production-backup.yml`) va har deployda | har kuni 04:20 (`elchi-minio-backup.timer`) |
| Nima | butun baza | hamma bucket: KYC, shartnoma, kreativ, qaytarish rasmi, akt, qo‘ng‘iroq yozuvi nusxasi |
| Nima ketadi | har safar to‘liq | faqat yangi va o‘zgargan fayllar |
| Zaxira serverida | `elchi-marketplace-<vaqt>.dump.age` | `minio/` (pastda) |

**Shifrlash.** Nusxa prod serverdan chiqishidan oldin [age](https://age-encryption.org) bilan shifrlanadi. Prodda faqat
**ochiq** kalit turadi (`BACKUP_AGE_RECIPIENT`), shuning uchun nusxani prod ham, zaxira serveri ham ocholmaydi. **Yopiq**
kalit Dilshod va egada, serverlardan tashqarida saqlanadi. **Yopiq kalit yo‘qolsa, hamma nusxa ham yo‘qoladi.**

```
/srv/elchi-backups/
  elchi-marketplace-<vaqt>.dump.age + .sha256
  minio/blobs/ab/<sha256>.age          fayllar; nomi — shifrlangan baytlarining SHA-256 i
  minio/snapshots/<vaqt>.manifest.age  kunlik ro‘yxat: bucket, kalit, tur, asl SHA-256 (shifrlangan)
  minio/snapshots/<vaqt>.sha256        kalitsiz tekshirish ro‘yxati; shu fayl bor bo‘lsa, nusxa to‘liq
  mashq/<vaqt>.md                      oylik mashq hisobotlari
```

- Yuklash uzilsa, nusxa e’lon qilinmaydi. Yetib borgan fayllar keyingi safar qayta yuborilmaydi.
- `BACKUP_REMOTE_KEEP_DAYS` (30) kundan eski nusxalar yangisi to‘liq yetib borgandan keyin o‘chadi. Oxirgi nusxa hech qachon
  o‘chmaydi. BE-75 dan oldingi shifrsiz `.dump` lar va eski platforma arxiviga (`elchi-arxiv-…`, BE-40) skript tegmaydi.
- Fayllar soni oldingi nusxadan ikki baravardan ko‘p kamaysa, nusxa olinmaydi va ogohlantirish keladi: MinIO tasodifan
  bo‘shab qolsa, eski nusxalar 30 kundan keyin o‘chib ketmasin.
- `creative-uploads/`, `academy-uploads/`, `private-uploads/` olinmaydi: tasdiqlanmagan yuklamalar, MinIO ularni 1 kunda
  o‘chiradi.

**Oylik mashq** (`scripts/restore-drill.sh`, zaxira serverida): checksum → baza va hamma fayl tiklanadi → hamma servis
ko‘tariladi → `readiness` 200 → test buyurtma va KYC fayli API orqali ochiladi → hisobot va kanalga xabar → hammasi
o‘chiriladi. Mashq o‘z vaqtinchalik superadmini bilan kiradi: identity uni faqat bazada superadmin bo‘lmasa yaratadi, shuning
uchun nusxadagi superadminlar roli tushiriladi (faqat shu nusxada). Mashq prodga ulanmaydi. Uning tarmog‘i **internetsiz** (`docker-compose.restore.yml`): tiklangan bazada navbatda
turgan SMS, posilka va to‘lovlar haqiqiy, ular tashqariga ketmasligi shart.

## O‘rnatish (bir marta)

Oldin shu PR deploy qilingan bo‘lsin: shifrlash ilova image’i ichida ishlaydi, prodga yangi dastur o‘rnatilmaydi.

**1. Kalit — o‘z kompyuteringizda, serverda emas** ([age](https://github.com/FiloSottile/age#installation) kerak):

```sh
age-keygen -o elchi-zaxira.txt     # ichida yopiq kalit; ochiq kalit (age1…) ekranga chiqadi
```

Faylni parol saqlagichga qo‘ying va kompyuterdan o‘chiring. [taklif] Ega ham o‘zi uchun shunday kalit yaratadi: ikkalasidan
bittasi bo‘lsa ham nusxa ochiladi.

**2. Zaxira serveri** (O‘zbekistonda, boshqa server). Kerak: Docker, `curl`, `rsync`, `age` (qo‘lda ochish uchun), bo‘sh RAM ≥ 4 GB, disk ≥ fayllar hajmining 3 barobari
(nusxa, 30 kunlik o‘chirilganlar, mashqdagi ochiq nusxa).

```sh
sudo useradd -m -s /bin/sh elchi-backup          # shell — sh yoki bash; `backup` nomi Debian/Ubuntu’da band
sudo install -d -o elchi-backup -m 700 /srv/elchi-backups
```

**3. SSH kaliti — prod serverda**, deploy qiladigan foydalanuvchi bilan:

```sh
sudo install -d -o "$USER" -m 700 /srv/elchi-secrets
ssh-keygen -t ed25519 -N '' -f /srv/elchi-secrets/backup_ed25519     # .pub → zaxira serverida ~elchi-backup/.ssh/authorized_keys
ssh-keyscan <zaxira server> >> ~/.ssh/known_hosts                    # barmoq izini solishtiring
```

> ⚠️ Kalit `/srv/marketplace` **ichida turmasin**. Oldingi yo‘riqdagi `/srv/marketplace/.ssh/` ni deploy (`rsync --delete`)
> har safar o‘chiradi va zaxira to‘xtaydi. U yerda bo‘lsa — ko‘chiring va `BACKUP_SSH_KEY` ni o‘zgartiring.

**4. Prod `.env.production`:**

| Env | Qiymat |
|---|---|
| `BACKUP_REMOTE` | `elchi-backup@<zaxira server>:/srv/elchi-backups` |
| `BACKUP_SSH_KEY` | `/srv/elchi-secrets/backup_ed25519` |
| `BACKUP_REMOTE_REQUIRED` | `on` |
| `BACKUP_AGE_RECIPIENT` | ochiq kalit(lar) `age1…`, ikkita bo‘lsa vergul bilan. Yopiq kalit qo‘yilsa deploy to‘xtaydi |
| `BACKUP_REMOTE_KEEP_DAYS` | `30` (EQ-35 gacha) |
| `ALERT_WEBHOOK_URL` | bor (monitor bilan bir xil kanal) |

**5. Jadval va birinchi nusxa — prod serverda.** Birinchisi hamma faylni yuboradi va uzoq bo‘lishi mumkin, shuning uchun
systemd orqali: SSH sessiyangiz uzilsa ham to‘xtamaydi. O‘zi uzilib qolsa — qayta `start`, qolgan joyidan davom etadi.

```sh
cd /srv/marketplace
sh scripts/db-backup.sh          # «Tashqi zaxira tayyor: ….dump.age»
sudo cp deploy/backup/elchi-minio-backup.* /etc/systemd/system/
sudo sed -i 's/^User=.*/User=<deploy foydalanuvchisi>/' /etc/systemd/system/elchi-minio-backup.service
sudo systemctl daemon-reload && sudo systemctl enable --now elchi-minio-backup.timer
sudo systemctl start --no-block elchi-minio-backup.service
journalctl -fu elchi-minio-backup      # «MinIO zaxirasi tayyor: …»
```

systemd bo‘lmasa, shu foydalanuvchining crontab’iga (server UTC da bo‘lsa):
`20 23 * * * cd /srv/marketplace && sh scripts/minio-backup.sh >> backups/minio.log 2>&1`.

**6. Zaxira serveridagi eski shifrsiz `.dump` lar.** BE-26 dan qolganlari bo‘lsa, ular ochiq turibdi (TC4 ularga
bajarilmaydi). Keraklisini shifrlang, `<tekshirilgan>` nusxani solishtirgandan keyingina ochig‘ini o‘chiring. Eski platforma
arxivi bo‘lsa — EQ-13 muddatigacha saqlanadi:

```sh
age -r <age1…> -o elchi-arxiv-<vaqt>.dump.age elchi-marketplace-<vaqt>.dump
sha256sum elchi-arxiv-<vaqt>.dump.age > elchi-arxiv-<vaqt>.dump.age.sha256
```

**6a. Prod serverdagi eski ochiq nusxalar.** BE-75 gacha `db-restore-test.sh` har ishga tushganda (deploy va kunlik ish) bazaning
to‘liq ochiq nusxasini Docker’ning nomsiz volume’ida qoldirgan. Endi qoldirmaydi, lekin eskilari diskda turibdi. Avval
ro‘yxatni ko‘ring, faqat nomi 64 belgili (nomsiz) va hech qaysi konteynerga ulanmaganlarini o‘chiring:

```sh
docker volume ls -f dangling=true -f label=com.docker.volume.anonymous     # marketplace_* bu yerda bo‘lmasligi kerak
docker volume prune                                                        # faqat nomsiz, ulanmagan volume’lar
```

**7. Mashq — zaxira serverida.** Kod va image prod bilan bir xil versiyada bo‘lsin. `minio/minio` Docker Hub’da endi
yo‘q (404), shuning uchun u ham proddan olinadi. `<admin>` — zaxira serverida sudo va Docker huquqi bor foydalanuvchi. Unda bir
marta: `sudo install -d -o <admin> /srv/marketplace-restore`. Keyin **prod serverdan**:

```sh
docker save elchi-marketplace:latest minio/minio:latest | gzip | ssh <admin>@<zaxira server> 'gunzip | docker load'
rsync -a --delete --exclude backups/ --exclude '.env*' /srv/marketplace/ <admin>@<zaxira server>:/srv/marketplace-restore/
```

Zaxira serverida:

```sh
sudo install -m 600 /srv/marketplace-restore/deploy/backup/restore.env.example /etc/elchi-restore.env   # ALERT_WEBHOOK_URL ni to‘ldiring
sudo cp /srv/marketplace-restore/deploy/backup/elchi-restore-drill.* /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now elchi-restore-drill.timer
```

**8. Birinchi mashq.** Prodda bitta test buyurtma va test optovikka yuklangan KYC fayli bo‘lsin: mashq ularni ochib ko‘radi,
bo‘lmasa yiqiladi. Keyingi kungi nusxadan keyin — «Har oy» bo‘limidagi 2–4-qadamlar.

Tekshiruv (kartadagi TC lar):

| TC | Prodda qanday |
|---|---|
| TC1 | Prodda: `grep private/wholesaler/ backups/minio/index-*.jsonl \| tail -1` — faylning `sha256` va `blob` i. Zaxira serverida: `cd /srv/elchi-backups/minio && sha256sum blobs/<blob ning birinchi 2 belgisi>/<blob>.age` — natija nomi bilan bir xil. Hammasi birdan: `sha256sum --quiet -c snapshots/<oxirgi>.sha256` |
| TC2 | `mashq/<vaqt>.md` hisoboti va kanaldagi `restore_drill_passed` |
| TC3 | Prodda, MinIO’ga tegmasdan: `(umask 077; sed 's#^BACKUP_REMOTE=.*#BACKUP_REMOTE=x@yoq.invalid:/x#' .env.production > .env.tc3); APP_ENV_FILE=.env.tc3 sh scripts/minio-backup.sh; rm .env.tc3` → kanalda `minio_backup_firing`; keyin `sh scripts/minio-backup.sh` → `minio_backup_resolved` |
| TC4 | Zaxira serverida: `age -d -i <boshqa kalit> <nusxa>.dump.age` → `no identity matched any of the recipients` |

## Har oy

1. Prod oxirgi mashqdan keyin yangilangan bo‘lsa — image va kodni yuboring (7-qadamdagi ikki buyruq).
2. Zaxira serverida yopiq kalitni xotiradagi papkaga qo‘ying:

   ```sh
   sudo install -d -m 700 /run/elchi-restore
   sudo sh -c 'umask 077; cat > /run/elchi-restore/key.txt'     # kalitni qo‘yib, Ctrl+D
   ```

3. `sudo systemctl start elchi-restore-drill.service` — tugagach `journalctl -u elchi-restore-drill -n 40`. Taymer ham har oyning
   1-kuni 06:00 da o‘zi yurgizadi. O‘shanda kalit qo‘yilmagan bo‘lsa, mashq o‘tmaydi va kanalga eslatma keladi.
4. `sudo rm -r /run/elchi-restore`. Hisobotni kartaga yoki jurnalga ilova qiling: unda mijoz ma’lumoti yo‘q. Mashq yiqilsa,
   servis loglari faqat `journalctl` da bo‘ladi — ularni kartaga **qo‘ymang**, ichida mijoz ma’lumoti bo‘lishi mumkin.

Mashq o‘rtasida server o‘chib qolsa, tiklangan tizim o‘zi ko‘tarilmaydi, lekin ochiq nusxa diskda qoladi. Keyingi mashq uni
o‘chiradi; kutmasdan o‘chirish: `docker ps -aq --filter label=com.docker.compose.project=elchi-mashq | xargs -r docker rm -f`,
keyin `docker volume ls -q --filter label=com.docker.compose.project=elchi-mashq | xargs -r docker volume rm`.

## Ogohlantirishlar

Monitor bilan bir xil kanal va bir xil JSON (`{service, status, detail, timestamp}`), lekin skriptlarning o‘zi yuboradi.

| `status` | Ma’nosi | Birinchi qadamlar |
|---|---|---|
| `minio_backup_firing` | Kunlik fayl nusxasi olinmadi. Tuzalguncha har yiqilishda keladi | `detail` dagi bosqich: «zaxira serveriga ulanish» — server, SSH kaliti, `known_hosts`; «nusxalash» — MinIO yoki zaxira serverida disk (`df -h`). Keyin qo‘lda `sh scripts/minio-backup.sh`. «N ta fayl, oldingi nusxada M ta edi» — **avval MinIO’da fayllar joyidami, shuni aniqlang**; `--allow-shrink` faqat kamayish ataylab bo‘lsa |
| `minio_backup_resolved` | Nusxa yana olindi | — |
| `restore_drill_firing` | Oylik mashq yiqildi yoki kalit qo‘yilmagan | Hisobot: `/srv/elchi-backups/mashq/` dagi oxirgi fayl. «MinIO nusxasi buzilgan» — ko‘rsatilgan `blobs/…` faylni o‘chiring: keyingi kunlik nusxa uni qayta yuboradi |
| `restore_drill_passed` | Mashq o‘tdi, qisqa hisobot | — |
| `minio_backup_stale_firing`, `minio_backup_stale_resolved` | 26 soatdan beri yangi fayl nusxasi yo‘q: skript umuman ishga tushmagan (server o‘chiq, taymer yo‘q). Buni soatlik `ops-host-check.sh` yuboradi — ikkala serverda ([BE-74](BE-74-METRIKALAR.md), 3- va 4-bo‘lim cron’lari) | `systemctl list-timers elchi-minio-backup.timer`, `journalctl -u elchi-minio-backup -n 50` |

Mashq bazaning **fayllar nusxasidan oldingi** oxirgi nusxasini oladi: keyingi nusxada (har deploy ham nusxa oladi) hali
zaxiralanmagan fayllar bo‘ladi. Shuning uchun birinchi mashqdan oldin 5-qadamdagi tartib muhim: avval baza, keyin fayllar.

Oxirgi muvaffaqiyatli nusxa: prodda `backups/minio/last-success.json` (`finishedAt`, `objects`, `bytes`).

## Haqiqiy tiklash

Qarorni ega beradi. Baza — navbatchi qo‘llanmasi, «Bazani tiklash» (BE-76); shifrlangan nusxa avval ochiladi:
`age -d -i <kalit> <nusxa>.dump.age > <nusxa>.dump`.

**Fayllar** — hammasi yoki bittasi (masalan, tasodifan o‘chirilgan KYC). Prod serverda, deploy foydalanuvchisi bilan (nusxa
hajmicha bo‘sh joy kerak):

```sh
sudo install -d -o "$USER" -m 700 /srv/tiklash /run/elchi-restore
ssh -i /srv/elchi-secrets/backup_ed25519 elchi-backup@<zaxira server> 'tar -cf - -C /srv/elchi-backups minio' | tar -xf - -C /srv/tiklash
(umask 077; cat > /run/elchi-restore/key.txt)     # yopiq kalitni qo‘yib, Ctrl+D
ls /srv/tiklash/minio/snapshots                   # nusxani tanlang
cd /srv/marketplace
docker compose --env-file .env.production -f docker-compose.prod.yml run --rm --no-deps -T --user "$(id -u):$(id -g)" \
  -v "$PWD/scripts:/app/scripts:ro" -v /srv/tiklash:/srv/tiklash:ro -v /run/elchi-restore/key.txt:/run/identity:ro \
  file-service node scripts/backup/minio-import.mjs /srv/tiklash/minio <nusxa> /run/identity \
  --only marketplace-media/private/wholesaler/<id>/       # bu qatorsiz — hamma fayl
```

`<nusxa>` — `snapshots/` dagi nom (`.sha256` siz). MinIO’da bor faylga tegilmaydi (`--overwrite` bilan — almashtiriladi).
Oxirida: `sudo rm -r /srv/tiklash /run/elchi-restore`.

Ilova kodisiz ham ochiladi: `age -d -i <kalit> snapshots/<nusxa>.manifest.age` — ro‘yxat (har qatorda `key` va `blob`), keyin
`age -d -i <kalit> blobs/ab/<blob>.age`.

## Zaxirada yo‘q narsalar

- **`.env.production`.** Uning nusxasi parol saqlagichda bo‘lsin. `SELF_EMPLOYED_SECRET_KEY`, `PAYOUT_SECRET_KEY`,
  `CALL_RECORDING_ENCRYPTION_KEY`, `INTEGRATION_CREDENTIAL_SECRET`, `TWO_FACTOR_SECRET_KEY` siz tiklangan bazadagi JShShIR,
  karta tokenlari, qo‘ng‘iroq yozuvlari, provayder kalitlari va 2FA **ochilmaydi**. Mashq buni tekshirmaydi: u tasodifiy sirlar
  bilan ishlaydi.
- RabbitMQ xabarlari.
- MinIO foydalanuvchilari (`CREATIVE_UPLOAD_ACCESS_KEY`) — qo‘lda qayta yaratiladi. Bucket ruxsatlari va muddat qoidalarini
  file-service ishga tushganda o‘zi qo‘yadi.

## [taklif]lar (ega tasdiqlaydi)

1. Zaxira serverida saqlash — **30 kun** (`BACKUP_REMOTE_KEEP_DAYS`), yurist qarorigacha (EQ-35). Ta’siri: proddan o‘chirilgan
   yoki niqoblangan shaxsiy ma’lumot (BE-127, BE-52) nusxada yana 30 kungacha turadi.
2. Shifrlash — **age**, ochiq kalit bilan. restic tanlanmadi: uning paroli prodda turishi kerak (prodga kirgan odam hamma eski
   nusxani ocha oladi) va fayllarning diskda ikkinchi ochiq nusxasi kerak bo‘ladi.
3. Ikkita yopiq kalit: Dilshod va ega.
4. Yopiq kalit zaxira serverida **doim turmaydi**, mashqda qo‘lda qo‘yiladi. To‘liq avtomatik mashq uchun kalitni o‘sha yerda
   qoldirish kerak bo‘lardi — unda server o‘g‘irlansa, shifrlash himoya qilmaydi.
5. Fayllar soni yarmidan ko‘p kamaysa — nusxa olinmaydi. Mashqda nusxa 48 soatdan eski bo‘lsa — yiqiladi.
6. Vaqtlar: fayllar 04:20, mashq har oyning 1-kuni 06:00 (Toshkent).

**Ma’lum cheklov.** Prod serverdagi SSH kaliti zaxira serverida yozish va o‘chirish huquqiga ega: prodni egallagan odam
nusxalarni ocholmaydi, lekin o‘chira oladi. Himoya — zaxira serverining o‘z snapshot’lari yoki ikkinchi nusxa, provayderga
bog‘liq.

## Sinovlar

`npm run test:ops`: `minio-backup.test.mjs`, `restore-drill.test.mjs`, `backup.test.mjs`, `production-env.test.mjs` — Docker va
MinIO’siz (xotiradagi S3, `docker` va `ssh` o‘rinbosari), skriptlarning o‘zi va shifrlash haqiqiy.

Lokal mashq (2026-12-22): prod compose fayli, haqiqiy PostgreSQL, RabbitMQ, MinIO, 12 servis va SSH bitta kompyuterda.

| TC | Natija |
|---|---|
| TC1 | 2 805 fayl (shu jumladan 100 MB video va KYC), hammasining checksum i mos. Ikkinchi kuni — 0 ta yuborildi. Tezlik: 2 500 mayda fayl ~14 s |
| TC2 | Baza va hamma fayl tiklandi, `readiness` 200, test buyurtma va KYC API orqali ochildi, SHA-256 mos; 1 daqiqa. Konteyner va volume qolmadi |
| TC3 | MinIO o‘chiq va zaxira serveri yo‘q — ikkalasida `minio_backup_firing`; tuzalgach `minio_backup_resolved` |
| TC4 | Kalitsiz va boshqa kalit bilan ochilmadi |
| Uzilish | SSH o‘rtada uzildi, zaxira serverida disk to‘ldi — nusxa e’lon qilinmadi, buzuq fayl qolmadi, keyingi ishga tushirish davom ettirdi |

Mashq tarmog‘idan internetga ulanib bo‘lmadi (`ENETUNREACH`), prod tarmog‘idan bo‘ldi. Prodda hech narsa bajarilmagan.
