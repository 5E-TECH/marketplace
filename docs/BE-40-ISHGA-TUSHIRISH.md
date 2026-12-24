# BE-40: ishga tushirish — eski bazani arxivlash, toza baza, kalitlar, prodda tekshiruv

TZ: 1-bo‘lim 3-qaror (elchimarket.uz yopiladi, ma’lumot ko‘chirilmaydi); T8 «Zaxira nusxa»; 10-bo‘lim «Ishga
tushirish» darvozasi (QA-05). Bajaruvchi: Dilshod (prod server), ega (qarorlar va kalitlar). Kalitlar bu faylga,
repoga va Trello kartasiga yozilmaydi — faqat «olindi».

## 0. Oldin tugashi kerak (to‘siqlar)

| Shart | Karta/qaror | Nega |
|---|---|---|
| Eski platforma yopildi, arxiv saqlash muddati aniq | EQ-13, SF-00 | arxivda eski mijozlarning shaxsiy ma’lumoti bor |
| Zaxira serveri, `BACKUP_REMOTE`, SSH kaliti | BE-26 | arxiv boshqa serverda bo‘lishi shart (T8) |
| SMS provayderi: `SMS_PROVIDER=eskiz` va kalitlari ([BE-71](BE-71-SMS-ESKIZ.md)) | EQ-03, BE-24, BE-71 | SMS kodsiz sotuvchi ro‘yxatdan o‘ta olmaydi (BE-06). MVP da `SMS_LOGIN=off` — parol bilan ([BE-140](BE-140-PAROL-BILAN-KIRISH.md)) |
| Sotuvchi sahifasi domeni, Cloudflare hostname | EQ-05, SF-01…03 | `LANDING_*`, `MONITOR_LANDING_URL` |
| Elchi platforma marketi va kaliti | EQ-06, BE-20 | `ELCHI_PLATFORM_MARKET_ID`, `ELCHI_PARTNER_API_KEY` |
| Oferta va rozilik matni (yurist) | EQ-10, BE-06 | matnsiz ro‘yxat yopiq (seed 1.0 bo‘sh) |
| Operator kodlari | QA 2026-11-21 | `LEAD_PHONE_OPERATOR_CODES` bo‘sh bo‘lsa +998 12 ham qabul qilinadi |

## 1. Kalitlar va sozlamalar (`.env.production`, serverda)

Hamma sir ro‘yxati, egasi, almashtirish tartibi va shifrlash kalitlarining ikki odamdagi nusxasi —
`docs/BE-130-SIRLAR.md`. Kalitlar qo‘yilgach **darhol** nusxa olinadi (4-bo‘lim).

- **Yangi JWT sirlari** — `JWT_SECRET`, `JWT_REFRESH_SECRET` almashtiriladi: toza bazada ID lar qaytadan boshlanadi,
  eski tokenlar yangi foydalanuvchiga to‘g‘ri kelib qolmasin (BE-05 eslatmasi). `JWT_REGISTRATION_SECRET`,
  `OTP_HASH_SECRET`, `TWO_FACTOR_SECRET_KEY` (≥ 32) — alohida.
- `SEED_ADMIN_PHONE`, `SEED_ADMIN_PASSWORD` — birinchi SUPERADMIN (identity ishga tushganda yaratiladi). Faqat toza bazaga
  kerak, birinchi kirishdan keyin o‘chiriladi — 7-bo‘lim.
- Relaylar: `LEAD_OUTBOX_RELAY=on`, `ELCHI_OUTBOX_RELAY=on` — sukut bo‘yicha o‘chiq, ularsiz lid buyurtmaga, buyurtma
  Elchi’ga bormaydi (`docs/EVENTS.md`).
- `ELCHI_FISCAL_RECEIPT=off` — Elchi chek maydonlarini qabul qilguncha (BE-41).
- `SWAGGER_ENABLED=off`, `ADMIN_2FA=off` (FE-27 chiqquncha), `MONITOR_TOKEN`/`MONITOR_OPS_TOKEN` (BE-26).
- Tekshirish: `sh scripts/validate-production-env.sh`.

## 2. Eski bazani arxivlash va yangi bo‘sh baza

```sh
cd /srv/marketplace
sh scripts/launch-fresh-db.sh elchi_marketplace_v2          # nima qilinishini ko‘rsatadi
sh scripts/launch-fresh-db.sh elchi_marketplace_v2 --apply  # arxiv → zaxira serveri, keyin bo‘sh baza
```

Skript: eski bazaning `pg_dump` nusxasi `BACKUP_REMOTE` ga (checksum bilan, `.partial` → asl nom), keyin
`elchi_marketplace_v2` yaratiladi (bor bo‘lsa — bo‘sh ekani tekshiriladi). **Eski baza o‘chirilmaydi** — orqaga
qaytish yo‘li (6-bo‘lim); EQ-13 muddati tugagach alohida o‘chiriladi.

Arxiv nomi — `elchi-arxiv-<vaqt>.dump.age` (BE-75: shifrlangan; kunlik nusxalar muddati unga tegmaydi). Shifrlash kaliti
(`BACKUP_AGE_RECIPIENT`) oldin qo‘yilsin — [BE-75-ZAXIRA](BE-75-ZAXIRA.md).

**TC4** — arxiv zaxira serverida ochiladi:

```sh
# zaxira serverida
cd /srv/marketplace-restore
sudo BACKUP_AGE_IDENTITY_FILE=/run/elchi-restore/key.txt sh scripts/db-restore-test.sh /srv/elchi-backups/elchi-arxiv-<vaqt>.dump.age
```

## 3. Yangi bazaga o‘tish

1. RabbitMQ: eski konteynerlar to‘xtagach `npm run ops:rmq-migrate-v2 -- --apply` (BE-02, `_v2` navbatlar);
   RabbitMQ konteyneriga doimiy `hostname`.
2. `.env.production` da `DB_NAME=elchi_marketplace_v2`; ikkala `SEED_ADMIN_*` qatori bor (oldin o‘chirilgan bo‘lsa, qayta yozing —
   ularsiz yangi bazada superadmin bo‘lmaydi).
3. Deploy (3 repo va sotuvchi sahifasi konteyneri birga). Servislar ishga tushishda migratsiyalarni o‘zi yurgizadi
   (`DB_AUTO_MIGRATE`), HQ ombor va narx/tarif sukutlari migratsiyalarda, SUPERADMIN — seed. Deploy yashil — hamma servis
   tayyor, zaxira tiklab ko‘rilgan; qizil bo‘lsa — [C4.6](C4.6-RUNBOOK.md), «Prod deploy nimani tekshiradi».
4. **TC2:** `docker compose exec api-gateway node scripts/migrate.mjs check --dist` — «yangi migratsiya yo‘q» va
   «hamma jadval va ustun migratsiyada bor» (lokal 2026-11-22: 10 servis, ikkinchi yurgizish o‘zgarishsiz).
5. **TC1:** SUPERADMIN bilan kirish (`POST /api/v1/auth/login`); bazada eski foydalanuvchi, do‘kon va mahsulot yo‘q:
   `SELECT count(*) FROM identity.users` = 1. Keyin parolni almashtiring va `.env.production` dan ikkala `SEED_ADMIN_*`
   qatorini **butunlay** o‘chiring (bo‘sh qoldirilsa servislar ishga tushmaydi); keyingi deployda kuchga kiradi.
6. Superadmin oferta va rozilik matnini e’lon qiladi (`PUT /api/v1/admin/legal/documents/{type}`).

## 4. Prodda tekshiruv

- **TC5:** `GET /api/v1/health/readiness` — hamma servislar, lead-service ham `up`; sotuvchi sahifasi `/healthz`.
- **TC6:** sotuvchi sahifasidan test lid va admin audit jurnalida mijozning haqiqiy IP si (Cloudflare → cloudflared →
  sotuvchi sahifasi → gateway zanjiri; `apps/api-gateway/src/trust-proxy.ts`, `docs/C4.8-TRUST-PROXY.md`).
- **TC3:** test buyurtma: optovik va mahsulot (MXIK, qadoq kodi, video bilan) → sotuvchi sahifasi → lid → operator
  tasdig‘i → buyurtma → Elchi posilkasi yaratildi → **bekor qilinadi** (Elchi’da ham). Natija TC3 izohiga.

## 5. Kuzatuv

`npm run ops:monitor` (BE-26): API, consumerlar, DLQ, Elchi xatolari, lid navbati. Zaxira har kuni
(`production-backup.yml`) — `BACKUP_REMOTE` bilan tashqi serverga.

## 6. Orqaga qaytish yo‘li

1. `.env.production` da `DB_NAME` eski bazaga qaytariladi (u o‘chirilmagan).
2. Oldingi image: deploy `rollback-previous` tegi bilan; storefront — o‘sha teg.
3. RabbitMQ `_v2` dan qaytish kerak bo‘lsa — `ops:rmq-dlq-replay` va eski navbatlar (BE-02 runbook).
4. Qaytgandan keyin yangi bazada yaratilgan test ma’lumoti saqlanadi (keyingi urinishda `launch-fresh-db.sh` bo‘sh
   bazani talab qiladi — boshqa nom yoki tozalangan baza).

## 7. Birinchi superadmin: `SEED_ADMIN_*` qoidasi

Seed faqat **birinchi** superadminni yaratadi. Avval env da qolib ketgan qatorlar har ishga tushishda eski raqamda yangi
superadmin ochardi yoki shu raqamdagi odamni superadmin qilardi (2026-12-24 da tuzatildi).

| Bazada | identity ishga tushganda |
|---|---|
| Superadmin yo‘q, raqam bo‘sh | Superadmin yaratiladi |
| Superadmin yo‘q, raqam band | Yaratilmaydi, hech kimning roli ko‘tarilmaydi. Logda xato: hech kimda yo‘q raqam bering |
| Superadmin bor | Hech narsa o‘zgarmaydi. Logda ogohlantirish: qatorlarni o‘chiring (stagingda yozilmaydi — u yerda qatorlar kerak) |

[taklif] Bloklangan, nofaol va o‘chirilgan superadmin ham «bor» hisoblanadi: aks holda hamma superadmin bloklansa (masalan,
parol sizganda), keyingi ishga tushish eski seed paroli bilan yangisini ochib berardi.

**Hech bir superadmin kira olmasa** (yagona superadmin parolini yo‘qotdi, hammasi bloklangan). Boshqa superadmin bo‘lsa, bu
kerak emas — u panelda parolni tiklaydi yoki blokdan chiqaradi. Aks holda, prod serverda:

1. **Avval** `.env.production` ga `SEED_ADMIN_PHONE` (bazada yo‘q raqam) va `SEED_ADMIN_PASSWORD` (yangi) yozing. Eski qatorlar
   qolsa, 2-qadamdan keyin superadmin eski parol bilan ochilib qoladi.
2. Hozirgi superadminlar `ADMIN` bo‘ladi va bloklanadi, sessiyalari tugaydi; identity darhol yangi qiymatlar bilan qayta yaratiladi:

   ```sh
   cd /srv/marketplace
   ( set -a; . ./.env.production; set +a
     docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
       psql -U "$DB_USERNAME" -d "$DB_NAME" -v ON_ERROR_STOP=1 -c \
       "UPDATE identity.users SET role = 'ADMIN', is_blocked = true, auth_version = auth_version + 1 WHERE role = 'SUPERADMIN'" ) &&
   docker compose --env-file .env.production -f docker-compose.prod.yml up -d --no-deps --force-recreate identity-service
   ```

3. Yangi superadmin bilan kirib parolni almashtiring, ikkala qatorni o‘chiring. Eski hisoblarni o‘chiring yoki qaytaring:
   avval parolini tiklang, keyin blokdan chiqarib, rolini bering — aks holda eski parol yana ishlaydi.
