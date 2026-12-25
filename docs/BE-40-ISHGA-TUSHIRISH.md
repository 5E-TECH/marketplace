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

Zaxira serveri (`BACKUP_REMOTE`) hali yo‘q bo‘lsa — [8-bo‘lim](#8-tashqi-arxivsiz-otish-switch-fresh-dbsh-va-workflow): 2–3-bo‘limlar o‘rnida bitta
skript, xatoda o‘zi orqaga qaytadi.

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

## 8. Tashqi arxivsiz o‘tish: `switch-fresh-db.sh` va workflow

2026-12-24: prodda kirish ishlamadi — identity-service eski bazada ko‘tarilmadi. `BACKUP_REMOTE` yo‘q, shuning uchun
`launch-fresh-db.sh` ataylab to‘xtaydi. Bu yo‘l arxivni shu serverda qoldirib o‘tadi, **eski baza o‘chirilmaydi**.

> **Qarz (T8, TC4):** eski bazaning tashqi arxivi hali yo‘q. Zaxira serveri tayyor bo‘lgach (BE-26, BE-75)
> `backups/elchi-arxiv-<vaqt>.dump` o‘sha yerga ko‘chiriladi va TC4 bajariladi. Ungacha server diski buzilsa, eski ma’lumot yo‘qoladi.

**Yurgizish.** GitHub → Actions → «Prod bazasi — geo tiklash, yangi bazaga o'tish (BE-40)» → Run workflow, branch `main`, `vazifa` —
`yangi-baza`:

1. `apply` belgilanmagan — hisobot, hech narsa o‘zgarmaydi: qaysi servis navbatini hech kim tinglamayapti, identity yiqilishining ma’lum
   sababi, rollar soni, kutayotgan xabarlar, disk, sozlamalar «bor / bo‘sh / yo‘q», oxirida «to‘siq bor» yoki «to‘siq yo‘q».
2. `apply` belgilangan — o‘tadi (servislar 1–2 daqiqa to‘xtaydi). Yashil — tugadi; qizil — logda sababi va orqaga qaytgani.

Serverda qo‘lda: `cd /srv/marketplace && sh scripts/switch-fresh-db.sh elchi_marketplace_v2 [--apply]`.

**`--apply` nima qiladi:** zaxira → bo‘sh baza → yangi sozlama tuziladi va tekshiriladi → servislar to‘xtaydi → navbatdagi eski
xabarlar chetga → `.env.production` almashadi → servislar ko‘tariladi (migratsiya va superadmin o‘zi) → readiness, `login-methods` →
`smsLogin: false`, SUPERADMIN bitta. Servislar to‘xtaganidan keyingi istalgan xatoda eski sozlama, eski baza va xabarlar
qaytadi, chala yangi baza `<nom>_xato_<vaqt>` bo‘ladi — o‘sha nom bilan qayta urinish mumkin. SSH uzilsa ham serverda oxirigacha
boradi (kod 255) — qayta yurgizishdan oldin hisobotni ko‘ring; ikkita o‘tish bir vaqtda yurmaydi (`.env.production.lock`).

| `.env.production` | Yangi qiymat |
|---|---|
| `DB_NAME` | yangi baza |
| `JWT_SECRET`, `JWT_REFRESH_SECRET` | yangi, tasodifiy |
| `SMS_LOGIN` / `OPERATOR_PHONE_REVEAL` / `LEAD_OUTBOX_RELAY` | `off` / `on` / `on` |
| `SITE_ORDER_CONFIRM_URL` | qator olib tashlanadi |
| `SEED_ADMIN_PHONE`, `SEED_ADMIN_PASSWORD` | bor bo‘lsa o‘zgarmaydi; yo‘q bo‘lsa — eski bazadagi eng eski faol SUPERADMIN raqami va tasodifiy parol |

Qolgani, Elchi relayi va kalitlari ham, o‘zgarmaydi. Eski fayl — `.env.production.oldin-<vaqt>` (0600).

**Navbatdagi eski xabarlar.** Ularda eski baza ID lari bor, takrorni ushlaydigan `processed_event` esa yangi bazada bo‘sh: servislar
ularni yangi bazaga yozib qo‘yardi. Hech kim tinglamagan `identity_queue_v2` da javobini hech kim kutmayotgan so‘rovlar ham yig‘ilgan.
Shuning uchun xabari bor har navbat (`.retry`, `.dlq` ham) `<navbat>.eski-<vaqt>` ga ko‘chiriladi — o‘chirilmaydi, soni logda.
Ularni **yangi bazaga qaytarmang**. Ichida mijoz ma’lumoti bo‘lishi mumkin, muddati yo‘q: eski baza bilan birga (EQ-13) qo‘lda
o‘chiriladi — `rabbitmqctl delete_queue <navbat>.eski-<vaqt>`. RabbitMQ konteyneri qayta yaratilsa (3-bo‘lim 1-qadamdagi `hostname`,
[BE-130](BE-130-SIRLAR.md) 3.5) hamma navbat, bular ham, ko‘rinmay qoladi — kerak bo‘lsa, undan oldin ko‘rib chiqing.

**O‘tgandan keyin:** avval 9-bo‘lim (viloyat va tumanlar). Superadmin raqami va paroli serverda, `.env.production` da (logda yo‘q). Kirib parolni almashtiring va ikkala qatorni
o‘chiring (3-bo‘lim, 5-qadam). Keyin oferta matni (3-bo‘lim, 6-qadam) va 4-bo‘lim.

**Muvaffaqiyatli o‘tishdan keyin qo‘lda qaytish** (`compose` — [NAVBATCHI](runbooks/NAVBATCHI.md) dagi funksiya; `apps` — `.env.production` ni o‘qiydigan servislar):

```sh
cd /srv/marketplace; vaqt=<vaqt>
apps=$(compose config --services | grep -E '^(api-gateway|monitor|elchi-integration|[a-z-]+-service)$')
busy() { compose exec -T rabbitmq rabbitmqctl -q list_queues name messages | awk '$2 + 0 > 0 { print $1 }'; }
move() { [ $# -eq 0 ] || compose run --rm -T --no-deps monitor node --input-type=module - "$@" < scripts/rmq-move.mjs; }
compose stop $apps
move $(busy | grep -Ev -- '-[0-9]+$' | sed "s/.*/&=&.yangi-$vaqt/")    # yangi baza xabarlari chetga
move $(busy | sed -n "s/^\(.*\)\.eski-$vaqt\$/&=\1/p")                # eskilari joyiga
cp -p .env.production .env.production.yangi-baza && cat .env.production.oldin-$vaqt > .env.production
compose up -d $apps
```

**Qarorlar [taklif]:** skript nomi va yangi baza nomi (`elchi_marketplace_v2`); xabarlar o‘chirilmay chetga olinishi; faqat
`.env.production` ni o‘qiydigan servislar qayta ko‘tarilishi (Caddy domeni GitHub secret’ida bo‘lishi mumkin); chala baza o‘chirilmay
nomi o‘zgarishi; `SEED_ADMIN_*` dan bittasi bor bo‘lsa faqat yo‘g‘i to‘ldirilishi; superadmin kira olmasa orqaga qaytmay, logda ogohlantirish; `DB_AUTO_MIGRATE=false` yoki servis DB rollari (BE-36) yoqilgan bo‘lsa to‘xtash; `main` da CI yoki deploy yurayotgan
bo‘lsa workflow boshlanmasligi (navbatdagi deploy bekor bo‘lmasin).

## 9. O‘tgandan keyin viloyat va tumanlar: `restore-geo.sh`

2026-12-25: prod `elchi_marketplace_v2` ga o‘tdi (8-bo‘lim), shundan keyin `GET /regions` va `/regions/tree` 500 bo‘ldi. Viloyat va
tumanlar `integration.geo_cache` da turadi; u bo‘sh bo‘lsa elchi-integration ro‘yxatni Elchi Partner API dan oladi
([C1.44](C1.44-GEO-SYNC.md)). Taxmin: Elchi ro‘yxatni bermayapti, eski bazadagi to‘la kesh buni yashirgan — hisobot tasdiqlaydi. Lid formasi va operator manzili
shu ro‘yxatga bog‘liq.

**Yurgizish.** O‘sha workflow, `vazifa` — `geo` (sukut). Avval `apply` siz, keyin `apply` bilan. Serverda qo‘lda:
`cd /srv/marketplace && sh scripts/restore-geo.sh [--apply]`.

- **Hisobot:** ikkala bazadagi ro‘yxat sonlari; Elchi `/partner/regions` va `/partner/districts` ning HTTP kodi yoki xato turi va qatorlar
  soni; xulosa — sabab Elchi’dami yoki bizning kodda.
- **`apply`:** hozirgi bazada `geo_cache` butunlay bo‘sh bo‘lsagina eskisidan ko‘chiradi (bitta tranzaksiya, soni ichida tekshiriladi; eski baza
  faqat o‘qiladi). SOATO kodi yo‘q faol qator ko‘chirilmaydi, soni logda: bittasi bo‘lsa ham `/regions` yana Elchi’ga borib, 500 bo‘lardi. `LEAD_LANDING_BASE_URL` yo‘q yoki bo‘sh bo‘lsa `https://shop.elchimarket.uz` qo‘yadi va faqat lead-service ni qayta
  ko‘taradi; u ko‘tarilmasa eski sozlama qaytadi (nusxasi — `.env.production.geo-oldin-<vaqt>`). Oxirida `/regions`, `/regions/tree` va har
  viloyat tumanlari 200 va bo‘sh emasligi tekshiriladi. Bazani almashtirmaydi, qayta yurgizish xavfsiz.

> **Qarz:** ko‘chirilgan ro‘yxat — eski bazadagi holat. Elchi API tuzalmaguncha yangi yoki yopilgan tuman kelmaydi. Tuzalgach kunlik
> sinxronlash (02:00) yoki `POST /api/v1/admin/integration/geo/sync` o‘zi yangilaydi. Posilka ham shu kalit bilan yaratiladi:
> hisobotda 401 yoki 403 bo‘lsa, buyurtma ham Elchi’ga o‘tmasligi mumkin.

8-bo‘limdagi hisobot endi shu qatorlarni ham ko‘rsatadi: Elchi ro‘yxat bermayotgan bo‘lsa, o‘tishdan oldin ogohlantiradi.

**Qarorlar [taklif]:** alohida skript va bitta workflow ichida `vazifa` tanlovi (sukut — `geo`, bazaga tegmaydigani); o‘chirilgan belgili tumanlar ham
ko‘chiriladi (keyingi sinxronlash bir xil ishlasin), SOATO kodi yo‘q faol qatorlar — yo‘q; tekshiruv yiqilsa ko‘chirilgan ro‘yxat qoladi.
