# BE-130: sirlar — ro‘yxat, almashtirish tartibi, shifrlangan nusxa

TZ T8 «Xavfsizlik» («sirlar shifrlangan»); BE-40 1-bo‘lim. Tartibning o‘zi TZ da yo‘q — egasi, chastota va nusxa qoidasi
[taklif]. Kod qismi shu PR da; haqiqiy almashtirish, nusxa va kirish ro‘yxati — prod egasi (Dilshod) ishi.

**Qoida:** sir **qiymati** hech qayerga yozilmaydi — repo, hujjat, Trello, chat, PR, skrinshot. Bu yerda faqat nomlar.

`scripts/tests/secrets-registry.test.mjs` bu faylni kod bilan solishtiradi. Yangi sir qo‘shsangiz (`config.get`, Joi,
compose, workflow, skript) uchta joyga yozing: shu ro‘yxat, `.env.production.example`,
`scripts/validate-production-env.sh` (`optional_secrets` yoki `required`). Aks holda `npm run test:ops` yiqiladi.

## 1. Ro‘yxat

Hamma servis bitta `.env.production` ni oladi (`env_file`), ya’ni har sir har konteynerda ko‘rinadi; «Servis» ustuni — uni
kod haqiqatda o‘qiydigan joy. «Egasi» — rol, ism emas; chastota ham [taklif].

### 1.1 Shifrlash kalitlari — nusxaga kiradi

Yo‘qolsa yoki almashtirilsa, bazadagi eski ma’lumot **ochilmaydi**. Jadval bo‘yicha almashtirilmaydi — faqat sizib
chiqqanda, 3.4 tartibi bilan. Shifrlangan nusxasi ikki odamda turadi (4-bo‘lim).

| Nomi | Servis | Nima uchun | Yo‘qolsa yoki almashtirilsa | Egasi [taklif] | Chastota [taklif] |
| --- | --- | --- | --- | --- | --- |
| `SELF_EMPLOYED_SECRET_KEY` | api-gateway, finance | Sotuvchi JShShIR i (BE-25) | Eski JShShIR ochilmaydi (`reveal` 409), soliq hisobotida «ochilmadi» — o‘tgan oylar uchun ham, ariza qayta yuborilsa ham. Bir JShShIR ikki sotuvchida ekani ko‘rinmay qoladi (kalitli xesh) | Prod egasi | faqat sizganda |
| `TWO_FACTOR_SECRET_KEY` | identity | Xodim 2FA siri va tiklash kodlari (BE-26) | 2FA li xodim kira olmaydi, tiklash kodi ham o‘tmaydi | Prod egasi | faqat sizganda |
| `INTEGRATION_CREDENTIAL_SECRET` | payment, lead, checkout | Payme/Click siri, sotuvchining postback siri, Meta CAPI va TikTok tokeni; niqoblangan telefon (BE-127) va qo‘ng‘iroqdagi raqam xeshi | To‘lov callback i ishlamaydi; postback, CAPI va TikTok `FAILED` («qayta saqlang») — hammasi qayta kiritiladi. Eski va yangi telefon niqobi mos kelmaydi (takroriy xarid statistikasi), tuzatib bo‘lmaydi | Prod egasi | faqat sizganda |
| `PAYOUT_SECRET_KEY` | api-gateway, finance | Sotuvchi kartasining provayder tokeni (BE-32) | Kartaga to‘lov to‘xtaydi; sotuvchilar kartani qayta ulaydi | Prod egasi | faqat sizganda |
| `CALL_RECORDING_ENCRYPTION_KEY` | lead, api-gateway | Nizoli qo‘ng‘iroq yozuvi nusxasi, MinIO da (BE-52) | Eski nusxalar tinglanmaydi — provayderda ham o‘chgan bo‘lsa, dalil butunlay yo‘qoladi | Prod egasi | faqat sizganda |
| `MARKETING_UNSUBSCRIBE_SECRET` | lead | Reklama SMS idagi obunadan chiqish (BE-108) va shaxsiy taklif (BE-109) havolasi imzosi | Yuborilgan SMS lardagi havolalar ishlamaydi — mijoz obunadan chiqa olmaydi (roziligi bazada qoladi) | Prod egasi | faqat sizganda |

### 1.2 Kirish va imzo

Bazada doimiy ma’lumot shifrlamaydi — yo‘qolsa yangisi qo‘yiladi.

| Nomi | Servis | Nima uchun | Almashtirilsa | Egasi [taklif] | Chastota [taklif] |
| --- | --- | --- | --- | --- | --- |
| `JWT_SECRET` | identity, api-gateway | Access token (1 soat); mijoz kabineti tokeni ham shundan (BE-107) | Eski access token 401; xodim, sotuvchi va optovik brauzeri refresh bilan yangisini oladi — **qayta kirish shart emas** (3.2). Mijoz kabinetida refresh yo‘q: mijoz SMS kod bilan qayta kiradi | Prod egasi | 6 oy; xodim ketganda |
| `JWT_REFRESH_SECRET` | identity | Refresh token (7 kun) | Hamma qayta kiradi (access muddati tugashi bilan) | Prod egasi | 12 oy; sizganda |
| `JWT_REGISTRATION_SECRET` | identity | Sotuvchi ro‘yxatdan o‘tish tokeni (30 daqiqa) | O‘rtada qolgan ro‘yxat boshidan. Berilmasa `JWT_SECRET` dan olinadi | Prod egasi | JWT bilan |
| `OTP_HASH_SECRET` | identity | SMS kod xeshi va yuborilmagan kod shifri (5 daqiqa) | Yo‘ldagi SMS kodlar o‘tmaydi — yangi kod so‘raladi; doimiy ma’lumot yo‘qolmaydi. Berilmasa `JWT_SECRET` dan olinadi | Prod egasi | JWT bilan |
| `TWO_FACTOR_TOKEN_SECRET` | identity | Parol va 2FA kodi orasidagi token (5 daqiqa) | Kirish boshidan. Berilmasa `JWT_SECRET` dan olinadi | Prod egasi | JWT bilan |
| `FILE_LINK_SECRET` | api-gateway | Hujjat, yozuv va CSV ning imzolangan havolasi (10 daqiqa) | Ochiq havolalar 403 — sahifa yangilanadi. Berilmasa `JWT_SECRET` dan olinadi | Prod egasi | JWT bilan |
| `ORDER_STATUS_SECRET` | notification, lead | Mijoz SMS idagi buyurtma holati havolasi imzosi (BE-137, ixtiyoriy) | Yuborilgan havolalar 404; keyingi SMS lar yangi havola bilan ketadi | Prod egasi | sizganda |
| `SEED_ADMIN_PASSWORD` | identity | Birinchi SUPERADMIN paroli | Hech narsa: superadmin bor bazada seed ishlamaydi (`docs/BE-40-ISHGA-TUSHIRISH.md`, 7) | Prod egasi | birinchi kirishdan keyin qator o‘chiriladi, parol almashtiriladi |

> `JWT_REGISTRATION_SECRET`, `OTP_HASH_SECRET`, `TWO_FACTOR_TOKEN_SECRET` ni **bo‘sh qator** (`NOM=`) qilib qoldirmang:
> SMS kod xeshi himoyasiz qoladi, ro‘yxat va 2FA oraliq tokeni esa `JWT_SECRET` ning o‘zi bilan imzolanadi va gateway
> ularni kirish tokenidan imzosi bo‘yicha ajrata olmaydi. Qatorning o‘zi yo‘q bo‘lsa — xavfsiz zaxira ishlaydi. Validator bo‘sh
> qatorda deployni to‘xtatadi.

### 1.3 Baza, navbat, fayl, tarmoq

| Nomi | Servis | Nima uchun | Almashtirilsa | Egasi [taklif] | Chastota [taklif] |
| --- | --- | --- | --- | --- | --- |
| `DB_PASSWORD` | hamma servis, zaxira skripti, postgres | Postgres umumiy foydalanuvchisi (rollar yoqilsa — `mkt_migrator`, superuser paroli esa env dan tashqarida, BE-36) | Env ni o‘zgartirish yetmaydi — 3.5 | Prod egasi | 12 oy; xodim ketganda |
| `DB_PASSWORD_<SXEMA>` | har servis o‘zinikini | Servis DB rollari, 9 ta (BE-36) | Shu servis bazaga ulanmaydi — 3.5 | Prod egasi | 12 oy |
| `RABBITMQ_PASSWORD` | rabbitmq, monitor | Navbat paroli | `RABBITMQ_URL` bilan birga — 3.5 | Prod egasi | 12 oy |
| `RABBITMQ_URL` | hamma servis | Parol URL ichida (maxsus belgi URL-kodlanadi) | Servislar ko‘tarilmaydi yoki bir-birini eshitmaydi | Prod egasi | parol bilan |
| `REDIS_PASSWORD` | redis | Umumiy so‘rov chegarasi (BE-36, ixtiyoriy) | `REDIS_URL` bilan birga; hisoblagichlar nolga tushadi | Prod egasi | 12 oy |
| `REDIS_URL` | api-gateway, lead | Parol URL ichida | Xato bo‘lsa API ishlayveradi, limit nusxa xotirasida | Prod egasi | parol bilan |
| `MINIO_ACCESS_KEY` | file, api-gateway, lead, minio | MinIO root nomi | Nomini almashtirmang — faqat `MINIO_SECRET_KEY` ni | Prod egasi | — |
| `MINIO_SECRET_KEY` | file, api-gateway, lead, minio | MinIO root paroli | Fayllar joyida qoladi; ochiq yuklash ruxsatlari bekor bo‘ladi | Prod egasi | 12 oy |
| `CREATIVE_UPLOAD_ACCESS_KEY` | file | Faqat `creative-uploads/*` ga yozadigan foydalanuvchi (BE-08) | 3.5 dagi tartib: avval MinIO, keyin env | Prod egasi | 12 oy |
| `CREATIVE_UPLOAD_SECRET_KEY` | file | Shuning paroli | Shu — MinIO da ham almashadi, aks holda kreativ yuklanmaydi | Prod egasi | 12 oy |
| `TUNNEL_TOKEN` | cloudflared | Cloudflare Tunnel (`docs/C5-DOMEN-HTTPS-RUNBOOK.md`) | Eski token bilan ulanish uziladi — sayt, kabinet va API tashqaridan yopiladi | Prod egasi | 12 oy; sizganda |
| `BACKUP_SSH_KEY` | zaxira skripti (server) | Zaxira serveriga kirish kaliti **faylining yo‘li** (kalitning o‘zi — faylda, `/srv/marketplace` dan tashqarida: deploy `rsync --delete` qiladi) | Avval yangi ochiq kalitni zaxira serveriga qo‘shing, aks holda kunlik nusxa ketmaydi | Prod egasi | 12 oy |

### 1.4 Tashqi xizmatlar — biz chaqiramiz

| Nomi | Servis | Nima uchun | Almashtirilsa | Egasi [taklif] | Chastota [taklif] |
| --- | --- | --- | --- | --- | --- |
| `ELCHI_PARTNER_API_KEY` | elchi-integration | Elchi Partner API: posilka, tarif, holat | Yangi kalitni Elchi superadmini beradi; oraliqda posilka yaratilmaydi (navbatda kutadi) | Prod egasi + Elchi jamoasi | 12 oy |
| `TELEPHONY_API_TOKEN` | lead, api-gateway | Qo‘ng‘iroq va yozuv (BE-15) | Qo‘ng‘iroq tugmasi va yozuv tinglash ishlamaydi | Prod egasi | 12 oy |
| `PAYOUT_API_TOKEN` | finance | Kartaga to‘lov provayderi (BE-32) | Avtomatik to‘lov to‘xtaydi, moliya qo‘lda to‘laydi | Prod egasi + moliya | 12 oy |
| `SMS_WEBHOOK_URL` | notification | SMS provayder manzili (ichida token bo‘lishi mumkin) | SMS kod ketmaydi — sotuvchi kira olmaydi | Prod egasi | provayder talabi |
| `ESKIZ_PASSWORD` | notification | Eskiz SMS API paroli (BE-71) | Eskiz kabinetida almashadi. Eski token 30 kungacha ishlashi mumkin, lekin servis qayta ko‘tarilsa yangi parolsiz SMS ketmaydi — sotuvchi kira olmaydi | Prod egasi | provayder talabi |
| `EMAIL_WEBHOOK_URL` | notification | Email provayder manzili (ichida token bo‘lishi mumkin) | Email ketmaydi | Prod egasi | provayder talabi |
| `TELEGRAM_BOT_TOKEN` | notification | Telegram bot (BotFather, BE-84) | Eski token shu zahoti o‘ladi; yangisi qo‘yilguncha bot xabari ketmaydi, ulanishlar bazada qoladi | Prod egasi | sizganda |
| `CAPTCHA_SECRET_KEY` | lead | Captcha tekshiruvi (BE-86) | Shubhali ariza tekshiruvga tushadi, yo‘qolmaydi | Prod egasi | 12 oy |
| `LANDING_REVALIDATE_SECRET` | api-gateway (va Storefront) | Sotuvchi sahifasi keshini yangilash (BE-55) | Ikkala repoda birga; farq bo‘lsa sahifa 2 daqiqa kech yangilanadi | Prod egasi | 12 oy |

### 1.5 Webhook imzolari — bizni chaqirishadi

Ikkala tomonda bir vaqtda almashadi (3.3). Mos kelmasa hodisa 401 oladi.

| Nomi | Servis | Nima uchun | Almashtirilsa | Egasi [taklif] | Chastota [taklif] |
| --- | --- | --- | --- | --- | --- |
| `ELCHI_WEBHOOK_SECRET` | api-gateway | Elchi posilka holati (`X-Elchi-Signature`) | Elchi 1, 5 va 15 daqiqadan keyin qayta uradi — ~20 daqiqaga ulgurilsa hodisa yo‘qolmaydi | Prod egasi + Elchi jamoasi | 12 oy |
| `TELEPHONY_WEBHOOK_SECRET` | api-gateway | Qo‘ng‘iroq hodisalari | Oraliqdagi qo‘ng‘iroq natijasi qo‘lda belgilanadi | Prod egasi | 12 oy |
| `PAYOUT_WEBHOOK_SECRET` | api-gateway | To‘lov natijasi, karta ulanishi | `PAYING` da turgan to‘lov yo‘q paytda almashtiring | Prod egasi + moliya | 12 oy |
| `SMS_INBOUND_WEBHOOK_SECRET` | api-gateway | Mijozning STOP javobi (BE-108) | STOP qabul qilinmaydi — oraliq qisqa bo‘lsin | Prod egasi | 12 oy |
| `TELEGRAM_WEBHOOK_SECRET` | api-gateway, notification | Telegram xabarlari (`X-Telegram-Bot-Api-Secret-Token`, BE-84) | O‘zimizda almashadi: ikkala servis birga ko‘tariladi, `setWebhook` ni bot o‘zi qiladi. 32–256 belgi, faqat harf, raqam, `_`, `-` | Prod egasi | 12 oy |
| `ESKIZ_CALLBACK_SECRET` | api-gateway, notification | Eskiz yetkazish holati manzilidagi sir (BE-71) | O‘zimizda almashadi: ikkala servis birga ko‘tariladi. Yo‘ldagi SMS larning holati kelmaydi, SMS ning o‘zi ketadi. 32–128 belgi, faqat harf, raqam, `_`, `-` | Prod egasi | 12 oy |

### 1.6 Kuzatuv

| Nomi | Servis | Nima uchun | Almashtirilsa | Egasi [taklif] | Chastota [taklif] |
| --- | --- | --- | --- | --- | --- |
| `MONITOR_TOKEN` | api-gateway, prometheus | `GET /health/ops` va `GET /metrics` (BE-74) | `MONITOR_OPS_TOKEN` bilan birga; `prometheus` ham qayta ko‘tariladi (`up -d` o‘zi qiladi). Farq bo‘lsa monitor `404` ogohlantiradi | Prod egasi | 12 oy |
| `MONITOR_OPS_TOKEN` | monitor | Yuqoridagi bilan bir xil qiymat | Shu | Prod egasi | 12 oy |
| `ALERT_WEBHOOK_URL` | monitor | Ogohlantirish kanali (manzilda token bor); zaxira serverida ham turadi | Ogohlantirish kelmay qoladi — almashtirgach sinab ko‘ring (`docs/C4.6-RUNBOOK.md`) | Prod egasi | 12 oy |
| `GRAFANA_ADMIN_PASSWORD` | grafana (`deploy/logging`, ixtiyoriy) | Markaziy loglar paneli (BE-73) | Grafana env ni faqat birinchi ishga tushishda o‘qiydi — keyin panelning o‘zida almashtiriladi | Prod egasi | 12 oy |

### 1.7 GitHub Actions — `production` muhiti

Server env faylida emas; GitHub → Settings → Environments → `production`.

| Nomi | Servis | Nima uchun | Almashtirilsa | Egasi [taklif] | Chastota [taklif] |
| --- | --- | --- | --- | --- | --- |
| `DEPLOY_SSH_KEY` | `ci.yml`, `production-backup.yml` | Serverga kirish (deploy, kunlik zaxira) | Qiymat **base64** da: `base64 -w0 < yangi_kalit`. Avval yangi ochiq kalit serverga, keyin GitHub; deploy va zaxira yashil bo‘lgach eskisi serverdan o‘chiriladi | Prod egasi | 6 oy; xodim ketganda |
| `DEPLOY_HOST` | shu | Server manzili | Deploy va zaxira boshqa serverga boradi | Prod egasi | — |
| `DEPLOY_USER` | shu | Serverdagi foydalanuvchi | — | Prod egasi | — |
| `DEPLOY_KNOWN_HOSTS` | shu | Server host kaliti | Server qayta o‘rnatilsa yangilanadi, aks holda ulanmaydi | Prod egasi | server almashganda |
| `DEPLOY_DOMAIN` | `ci.yml` | Ixtiyoriy domen | — | Prod egasi | — |

### 1.8 Qo‘lda ishlatiladigan skriptlar — serverda turmaydi

Faqat terminalda, bir martalik. `.env` ga ham, shell tarixiga ham qoldirmang.

| Nomi | Qayerda | Nima uchun |
| --- | --- | --- |
| `ELCHI_ADMIN_TOKEN` | `scripts/setup-elchi-integration.sh` | Elchi superadmin JWT — tugagach chiqib keting |
| `E2E_ADMIN_PASSWORD` | `deploy/e2e-*.json`, `scripts/e2e-smoke.mjs` | Test admin paroli (`.env.e2e`) |
| `E2E_SELLER_PASSWORD` | `deploy/e2e-smoke.json` | Test sotuvchi paroli |
| `E2E_BUYER_PASSWORD` | `deploy/e2e-smoke.json` | Test xaridor paroli |
| `E2E_NEW_BUYER_PASSWORD` | `deploy/e2e-payout.json` | Yangi test xaridor paroli |
| `LOAD_ADMIN_PASSWORD` | `scripts/load-test*.mjs` | Yuklama testi (faqat test serveri) |
| `LOAD_OPERATOR_PASSWORD` | `scripts/load-test*.mjs` | Shu |
| `LOAD_DATABASE_URL` | `scripts/load-test-seed.mjs` | Test bazasi (parol URL ichida) |
| `MIGRATE_DATABASE_URL` | `scripts/migrate.mjs` | Boshqa bazada migratsiya (parol URL ichida) |
| `TRELLO_KEY` | `docs/archive/trello-*.mjs` | Trello API kaliti |
| `TRELLO_TOKEN` | `docs/archive/trello-*.mjs` | Trello tokeni — doskaga to‘liq huquq |

### 1.9 Bazadagi sirlar — env da emas

Admin panel yoki kabinetdan kiritiladi. Bazaning `pg_dump` nusxasida ham shu ko‘rinishda turadi: **nusxa va kalit bir
joyda saqlanmasin**.

| Ustun | Nima | Qanday saqlanadi |
| --- | --- | --- |
| `finance.self_employed_application.pinfl_cipher` | JShShIR | `SELF_EMPLOYED_SECRET_KEY` bilan shifrlangan |
| `identity.users.totp_secret_enc` | Xodim TOTP siri | `TWO_FACTOR_SECRET_KEY` bilan shifrlangan |
| `payment.provider_config.secret_encrypted` | Payme/Click siri | `INTEGRATION_CREDENTIAL_SECRET` bilan shifrlangan |
| `lead.stream.postback_secret_enc` | Sotuvchi postback siri | `INTEGRATION_CREDENTIAL_SECRET` bilan shifrlangan |
| `lead.stream.capi_token_enc` | Meta CAPI tokeni | `INTEGRATION_CREDENTIAL_SECRET` bilan shifrlangan |
| `lead.stream.tiktok_token_enc` | TikTok Events API tokeni (BE-111) | `INTEGRATION_CREDENTIAL_SECRET` bilan shifrlangan |
| `finance.payout_card.token_cipher` | Karta tokeni | `PAYOUT_SECRET_KEY` bilan shifrlangan |
| `finance.withdrawal_request.card_token_cipher` | Shu to‘lovdagi karta tokeni | `PAYOUT_SECRET_KEY` bilan shifrlangan |
| `lead.affiliate_api_key.key_hash` | Sotuvchi API kaliti | Faqat xesh — tiklanmaydi, sotuvchi yangisini oladi |

### 1.10 Skaner topadi, lekin sir emas

| Nomi | Sababi |
| --- | --- |
| `AUTH_TOKENS_IN_BODY` | `true/false` bayroq |
| `MARKET_WEBHOOK_URL` | O‘z ochiq manzilimiz (`setup-elchi-integration.sh`) |
| `SMS_LOGIN` | `on/off` bayroq: sotuvchi va optovik SMS kod bilan kiradimi (BE-140) |
| `TELEGRAM_WEBHOOK_URL` | O‘z ochiq manzilimiz |
| `TEST_DATABASE_URL` | Faqat CI va lokal test bazasi |
| `PAYMENT_TEST_DATABASE_URL` | Faqat CI va lokal test bazasi |

### 1.11 Test (staging) muhiti (BE-129)

`.env.staging` da 1.1–1.5 dagi sirlarning **o‘z** qiymatlari turadi — prod qiymati ko‘chirilmaydi (`scripts/staging/validate-env.sh`
solishtiradi). Shifrlash kalitlarining nusxasi kerak emas: ma’lumot sintetik. Quyidagilar faqat staging uchun
(`docs/BE-129-STAGING.md`).

| Nomi | Qayerda | Nima uchun |
| --- | --- | --- |
| `STAGING_BASIC_AUTH_PASSWORD` | `.env.staging`, staging Caddy | Test saytiga kirish paroli; almashtirilsa eski cookie’lar ishlamaydi |
| `STAGING_DEPLOY_SSH_KEY` | GitHub `staging` muhiti | Staging serveriga kirish, **base64** da. Prod bilan bitta serverda bo‘lsa prodga ham yo‘l ochadi — prod kaliti kabi saqlang |
| `STAGING_DEPLOY_HOST` | GitHub `staging` muhiti | Server manzili |
| `STAGING_DEPLOY_USER` | GitHub `staging` muhiti | Deploy foydalanuvchisi |
| `STAGING_DEPLOY_KNOWN_HOSTS` | GitHub `staging` muhiti | Server host kaliti |

### 1.12 Zaxira serveri (BE-75)

| Nomi | Qayerda | Nima uchun |
| --- | --- | --- |
| `BACKUP_AGE_IDENTITY_FILE` | `/etc/elchi-restore.env`, faqat tiklash va mashq paytida (BE-75, BE-112) | Baza va MinIO nusxasini ochadigan `age` **yopiq** kaliti faylining yo‘li. Kalit Dilshod va egada, serverda doim turmaydi. 4-bo‘limdagi kalitlar nusxasi uchun **boshqa** juftlik: aks holda bitta kalit bazani ham, uning shifrini ham ochadi |

Shu kalitning ochiq yarmi — prod env dagi `BACKUP_AGE_RECIPIENT` (sir emas). Yo‘qolsa yoki sizsa — `docs/BE-75-ZAXIRA.md`.

### 1.13 Ochiq PR lar (2026-12-22)

Hozircha yangi sir qo‘shadigan ochiq PR yo‘q.

### 1.14 Yangi sozlamalar — sir emas (BE-71, BE-73, BE-74, BE-75, BE-84, BE-111, BE-112, BE-129)

Bu jadval sirlar bilan adashmaslik uchun: qiymati yashirin emas, lekin noto‘g‘ri joyga yozilsa ishlamaydi.

| Sozlama | Qayerga yoziladi | Eslatma |
| --- | --- | --- |
| `LOG_LEVEL`, `LOG_FORMAT` | `.env.production` | Noma’lum qiymatda servislar ko‘tarilmaydi — validator tekshiradi |
| `WAL_ARCHIVE_MODE`, `WAL_ARCHIVE_TIMEOUT` | `.env.production` | `on`/`off`; soniya, birliksiz (`300`). Xato qiymatda Postgres ko‘tarilmaydi — validator tekshiradi, to‘liq tekshiruv `wal-archive.sh config`. Yangi sir yo‘q: `BACKUP_SSH_KEY` va ochiq kalit BE-75 niki |
| `WAL_KEEP_DAYS`, `WAL_SPOOL_MAX_MB`, `WAL_SPOOL_MIN_FREE_MB`, `WAL_MAX_AGE_MINUTES` | `.env.production` | Ixtiyoriy; `docs/BE-112-WAL-PITR.md` |
| `APP_ENV` | `.env.production` ga **yozilmaydi** (yoki `production`) | `staging` — faqat `.env.staging` |
| `STAGING_SANDBOX_HOSTS`, `STAGING_*` | `.env.staging` | |
| `LEAD_TIKTOK`, `LEAD_TIKTOK_SEND_PHONE` | `.env.production` | TikTok tokeni env da emas — oqim sozlamasida (1.9) |
| `LEAD_TIKTOK_TEST_EVENT_CODE`, `TELEGRAM_API_URL` | faqat sinov | Prodda bo‘sh |
| `TELEGRAM_WEBHOOK_URL` | `.env.production` | O‘z ochiq manzilimiz |
| `SMS_PROVIDER`, `ESKIZ_EMAIL`, `ESKIZ_FROM`, `ESKIZ_CALLBACK_URL` | `.env.production` | Callback manziliga sir **qo‘shilmaydi** — u alohida `ESKIZ_CALLBACK_SECRET` da. Validator tekshiradi (`docs/BE-71-SMS-ESKIZ.md`) |
| `ESKIZ_API_URL` | faqat sinov | Prodda bo‘sh |
| `MONITOR_PROMETHEUS_URL`, `LOKI_URL` | `.env.production` | Ichki manzil |
| `BACKUP_AGE_RECIPIENT`, `BACKUP_REMOTE_KEEP_DAYS` | `.env.production` | Ochiq kalit va muddat |
| `OPS_DISK_PATHS`, `OPS_DISK_MAX_PERCENT`, `BACKUP_MAX_AGE_HOURS`, `OPS_STATE_DIR` | cron qatori (ikkala server) | `.env.production` ga yozilsa **ta’siri yo‘q** — `ops-host-check.sh` uni o‘qimaydi |
| `UPTIME_LEAD_URL`, `UPTIME_LANDING_URL`, `UPTIME_DATA_DIR`, `UPTIME_INTERVAL_MS`, `UPTIME_FAILURE_THRESHOLD` | zaxira serveri | `docs/BE-74-METRIKALAR.md` |
| `RESTORE_ORDER_ID`, `RESTORE_MAX_AGE_HOURS` | zaxira serveri, `/etc/elchi-restore.env` | `docs/BE-75-ZAXIRA.md` |

## 2. Umumiy qoidalar

1. Yangi qiymat — serverning o‘zida: `openssl rand -hex 32` (yozuv kaliti: `openssl rand -base64 32`). Hex da `$`, `#` va
   qo‘shtirnoq yo‘q — compose ham, shell ham buzmaydi.
2. `.env.production` — `chmod 600`, egasi deploy foydalanuvchisi. Tahrirlash faqat serverda.
3. Qiymatni buyruq qatoriga yozmang (`ps` va shell tarixida qoladi) — so‘ragan joyga kiriting yoki stdin orqali bering.
4. O‘zgartirgach: `sh scripts/validate-production-env.sh` → `docker compose --env-file .env.production -f
   docker-compose.prod.yml up -d` (env o‘zgargan konteynerlar qayta yaratiladi) → `GET /api/v1/health/readiness`.
   Oldin `DOMAIN` shu faylda borligini tekshiring: u faqat GitHub dagi `DEPLOY_DOMAIN` da bo‘lsa, qo‘lda `up -d` API ni HTTP
   rejimiga tushiradi. RabbitMQ parolida `up -d` dan oldin 3.5 ni o‘qing — xabarlar yo‘qolishi mumkin.
5. `apply-domain.sh` va `setup-elchi-integration.sh` `.env.production.bak-…` nusxa qoldiradi. Unda hamma sir ochiq turadi —
   ish tugagach o‘chiring.
6. **Sir sizsa:** avval almashtiring, keyin sababini qidiring. Git tarixidan o‘chirish yetmaydi.
7. **Xodim ketsa:** 6-bo‘limdagi kirishlar yopiladi, so‘ng u ko‘rgan sirlar almashtiriladi (`JWT_SECRET`, `DEPLOY_SSH_KEY`,
   parollar).

## 3. Almashtirish tartibi

### 3.1 Qachon

| Sabab | Nima almashadi |
| --- | --- |
| Reja bo‘yicha [taklif] | 1-bo‘limdagi chastota: tungi, kam trafikli payt |
| Sizib chiqdi yoki shubha | Shu sir darhol; `.env.production` ning o‘zi sizgan bo‘lsa — hammasi, 1.1 dagilar 3.4 tartibi bilan |
| Toza bazaga o‘tish (BE-40) | `JWT_SECRET` va `JWT_REFRESH_SECRET`, albatta ikkalasi: ID lar qaytadan boshlanadi, eski token begona hisobga tushmasin |
| Xodim ketdi | 2-bo‘lim 7-band |

### 3.2 JWT

Lokal sinov (2026-12-22, haqiqiy gateway va identity, Postgres, RabbitMQ; regressiya — `test/be130-jwt-rotation.spec.ts`):

| Nima almashdi | Eski access | Eski refresh | Foydalanuvchi uchun |
| --- | --- | --- | --- |
| Faqat `JWT_SECRET` | 401 | **200** — yangi access beradi | Sezmaydi: brauzer o‘zi yangilaydi |
| Faqat `JWT_REFRESH_SECRET` | 200, muddati tugaguncha (≤ 1 soat) | 401 | 1 soat ichida qayta kiradi |
| Ikkalasi | 401 | 401 | Darhol qayta kiradi |

**Ikki kalitli o‘tish davri kerak emas.** Kod bitta kalitni biladi, lekin access va refresh alohida kalit bilan
imzolangani uchun `JWT_SECRET` ni reja bo‘yicha almashtirish baribir sezilmaydi. Kod o‘zgarmadi.

1. Reja bo‘yicha — faqat `JWT_SECRET`; sizganda yoki BE-40 da — ikkalasi. Ikkalasi bir xil bo‘lmasin (aks holda 7 kunlik
   refresh token access o‘rnida ham o‘tadi).
2. 2-bo‘lim 4-band. `identity-service` va `api-gateway` birga yangilanadi; oradagi bir necha soniyada 401 bo‘lishi mumkin.
3. Mijoz kabineti tokenida (BE-107, 1 soat) refresh yo‘q: `JWT_SECRET` almashsa mijoz SMS kod bilan qayta kiradi.
4. Tekshirish: eski access bilan `GET /api/v1/auth/me` → 401; qayta kirish → 201, yangi token → 200.
5. `OTP_HASH_SECRET`, `JWT_REGISTRATION_SECRET`, `TWO_FACTOR_TOKEN_SECRET`, `FILE_LINK_SECRET` berilmagan bo‘lsa, ular ham
   almashadi: yo‘ldagi SMS kod (5 daqiqa), ro‘yxat (30 daqiqa), havola (10 daqiqa) qayta so‘raladi. Alohida qo‘yilsa — yo‘q.

### 3.3 Webhook sirlari

Kod bitta kalitni biladi, shuning uchun ikkala tomon ketma-ket almashadi; oradagi hodisalar 401 oladi.

- **Elchi.** 1) Elchi hamkor yozuvida `webhook_secret` ni yangilang. 2) Darhol `ELCHI_WEBHOOK_SECRET` → 2-bo‘lim 4-band.
  3) `sh scripts/verify-elchi-integration.sh`: to‘g‘ri imzo 401 bermasin, noto‘g‘risi 401 bersin. Elchi rad etilgan
  hodisani 1, 5 va 15 daqiqadan keyin qayta yuboradi, biz 1 soatgacha kechikkanini qabul qilamiz — 15 daqiqada tugating.
  Yo‘qolgan hodisani kunlik tekshiruv (`ELCHI_STATUS_CHECK`) ko‘rsatadi.
- **Telefoniya, to‘lov, SMS.** 401 dan keyin qayta yuborish-yubormasligi provayderga bog‘liq (shartnomada so‘rang). Ish vaqtidan
  tashqari almashtiring; `PAYOUT_WEBHOOK_SECRET` — `PAYING` holatida so‘rov qolmaganda.
- **`LANDING_REVALIDATE_SECRET`** — backend va Storefront birga.
- **`MONITOR_TOKEN` va `MONITOR_OPS_TOKEN`** — bitta faylda, birga.

### 3.4 Shifrlash kalitlari

Qayta shifrlash skripti **yo‘q** [taklif, 8-bo‘lim]. Hozir almashtirish — ma’lumotni qayta kiritish demak, shuning uchun
faqat kalit sizganda. Boshlashdan oldin baza nusxasi va 4-bo‘limdagi kalitlar nusxasi bo‘lsin.

| Kalit | Tartib |
| --- | --- |
| `TWO_FACTOR_SECRET_KEY` | `ADMIN_2FA=off` → deploy → superadmin har xodimning 2FA sini nolga tushiradi (`POST /admin/users/:id/2fa/reset`) → yangi kalit va `ADMIN_2FA=on` → deploy → xodimlar qayta ulaydi |
| `INTEGRATION_CREDENTIAL_SECRET` | Yangi kalit → deploy → Payme/Click siri darhol qayta kiritiladi (ungacha to‘lov qabul qilinmaydi) → sotuvchilarga xabar: postback siri, CAPI va TikTok tokenini qayta saqlash |
| `PAYOUT_SECRET_KEY` | `PAYING` da so‘rov qolmasin → yangi kalit → sotuvchilar kartani qayta ulaydi; ungacha to‘lov qo‘lda |
| `SELF_EMPLOYED_SECRET_KEY` | **Avval qayta shifrlash skripti yozilsin** (`pinfl_cipher` va `pinfl_hash`). Skriptsiz: hamma oy uchun soliq reestrini yuklab oling (keyin ochilmaydi) → yangi kalit → kutilayotgan arizani rad eting, tasdiqlanganini **bekor qiling** (`revoke`) → sotuvchi qayta yuboradi. Qayta tasdiqlangunicha unga pul to‘lanmaydi |
| `CALL_RECORDING_ENCRYPTION_KEY` | Fayl kalit versiyasini saqlaydi, lekin kod ikkinchi kalitni o‘qimaydi (BE-52, 2-taklif). `V2` yozilguncha almashtirmang |
| `MARKETING_UNSUBSCRIBE_SECRET` | Yangi kalit; eski SMS havolalari ishlamaydi — mijozlar STOP yozadi yoki admin panelda chiqariladi |

Oxirida: `keys-open-check.mjs` (4.3) — amaldagi qatorlar `OK`, «tarix» dagi eski qatorlar ochilmasligi kutilgan — va **yangi nusxa**
(4.2). **Eski nusxani o‘chirmang:** eski baza nusxalari (`BACKUP_KEEP_DAYS`, zaxira serveri, BE-40 arxivi) faqat eski kalit bilan
ochiladi. Fayl nomiga amal qilgan davrini yozing; shu davrdagi oxirgi baza nusxasi o‘chgach yo‘q qiling.

### 3.5 Baza, RabbitMQ, MinIO

Postgres env dagi parolni faqat **birinchi** ishga tushishda (bo‘sh volume) o‘qiydi: faqat env o‘zgartirilsa, servislar ulana
olmay qoladi. `compose` — `docker compose --env-file .env.production -f docker-compose.prod.yml`.

1. **Postgres:** `compose exec postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'` → `\password <rol>` (yangi parolni
   so‘raydi, tarixda qolmaydi) → `.env.production` da `DB_PASSWORD` → `up -d`. Ochiq ulanishlar ishlayveradi, yangilari
   `up -d` gacha xato beradi — orani cho‘zmang.
2. **RabbitMQ — xabar yo‘qolishi mumkin.** Compose’da `hostname` yo‘q, shuning uchun parol o‘zgarib konteyner qayta
   yaratilganda RabbitMQ yangi nom bilan **bo‘sh** boshlanadi: navbatdagi va DLQ dagi xabarlar eski katalogda qolib ketadi,
   servislar esa sog‘lom ko‘rinadi. Tartib:
   1. `compose stop api-gateway` (yangi so‘rov kirmasin).
   2. `compose exec rabbitmq rabbitmqctl list_queues name messages` — **hammasi 0**, `.retry` va `.dlq` ham. DLQ bo‘sh bo‘lmasa
      avval `docs/runbooks/NAVBATCHI.md` dagi `dlq_replay` bilan qaytaring.
   3. `RABBITMQ_PASSWORD` **va** `RABBITMQ_URL` → `up -d`. Yangi parol o‘zi qo‘llanadi.

   Compose’ga doimiy `hostname` qo‘yilgach (BE-40 3-bo‘lim; o‘zi ham bir marta shu tartibni talab qiladi) xabarlar qoladi, lekin
   parolni qo‘lda almashtirish kerak bo‘ladi: `compose exec rabbitmq rabbitmqctl change_password <foydalanuvchi>` (parolni
   so‘raydi) → env → `up -d`.
3. **MinIO:** `MINIO_SECRET_KEY` → `up -d` yetadi. `MINIO_ACCESS_KEY` (root nomi) o‘zgarmaydi.
4. **`CREATIVE_UPLOAD_*`:** MinIO da yangi foydalanuvchi (`mc admin user add`) va unga eskisidagi policy (`mc admin policy
   attach`, faqat `creative-uploads/*` ga `s3:PutObject`) → ikkala env birga → `up -d` → bitta kreativ yuklab ko‘ring → eski
   foydalanuvchini o‘chiring.
5. **Redis:** `REDIS_PASSWORD` va `REDIS_URL` → `up -d`.

## 4. Shifrlash kalitlarining nusxasi

[taklif]: 1.1 dagi kalitlar bitta `age` faylida, **ikki odam** — har biri o‘z shaxsiy kaliti bilan, mustaqil ochadi. Baza
nusxasi (`pg_dump`) boshqa joyda turadi va boshqa `age` kaliti bilan shifrlanadi (BE-75): ikkalasi birga tushsa, JShShIR ochiladi.
Qolgan sirlar nusxaga kirmaydi — ularni qayta chiqarish mumkin.

### 4.1 Tayyorlash (bir marta)

Har ikki odam o‘z kompyuterida ([age](https://github.com/FiloSottile/age), `apt install age` yoki `brew install age`):

```sh
age-keygen -o elchi-shaxsiy-kalit.txt     # chmod 600; parol menejeriga ham saqlang; hech kimga bermang
age-keygen -y elchi-shaxsiy-kalit.txt     # ochiq kalit (age1…) — faqat shu prod egasiga yuboriladi
```

Prod egasi ikki ochiq kalitni bitta faylga yozadi. Ochiq kalit sir emas, lekin **haqiqatan o‘sha odamniki** ekanini ovozda
tasdiqlang.

### 4.2 Nusxa olish (serverda)

```sh
sudo apt install age
cd /srv/marketplace
sh scripts/keys-backup.sh export ochiq-kalitlar.txt elchi-kalitlar-2027-01-08.age
```

Faylni ikkalasiga bering, serverdagisini o‘chiring. Kamida ikki odam bo‘lmasa skript to‘xtaydi. Ekranga faqat nomlar
chiqadi, ochiq matn diskka yozilmaydi. «Yo‘q» deb chiqqan nomlarni 1.1 bilan solishtiring — kutilmagani bo‘lmasin.

**Qachon:** birinchi marta — BE-40 kalitlari qo‘yilgach; keyin 1.1 dagi har kalit qo‘shilganda yoki almashganda; nusxa
egasi almashganda (ketgan odam kalitlarni biladi — 3.4 bo‘yicha almashtirish kerakmi, prod egasi hal qiladi).

### 4.3 Tiklash (toza server)

Shaxsiy kalit serverga ko‘chirilmaydi — fayl odamning kompyuterida ochilib, SSH orqali uzatiladi. Yangi `.env.production` da bu
kalitlarning qatori ham **bo‘lmasin** (namunadagi `REPLACE_WITH…` qatorini o‘chiring, yangi qiymat yaratmang). Kalit — baza nusxasi
olingan davrniki.

```sh
# nusxa egasining kompyuterida
age -d -i elchi-shaxsiy-kalit.txt elchi-kalitlar-2027-01-08.age \
  | ssh <server> 'cd /srv/marketplace && sh scripts/keys-backup.sh import'

# serverda: baza tiklangach va servislar ko‘tarilgach
docker compose --env-file .env.production -f docker-compose.prod.yml exec -T api-gateway \
  node --input-type=module - < scripts/keys-open-check.mjs
```

`keys-open-check.mjs` har shifrlangan ustunda nechta qator ochilganini aytadi («5/5 ochildi»), qiymatni ko‘rsatmaydi. Chiqish
kodi: 0 — amaldagi hammasi ochildi, 1 — ochilmagan yoki o‘qib bo‘lmagani bor, 2 — shifrlangan qator yo‘q (hech narsa
isbotlanmadi). Servis DB rollari yoqilgan bo‘lsa (BE-36), hamma sxemani o‘qiydigan foydalanuvchi bilan yuriting. Yakuniy dalil (TC3): admin
panelda bitta sotuvchi JShShIR ini ochish.

`FARQ` chiqsa: env da boshqa kalit bor va u bilan yangi ma’lumot yozilgan bo‘lishi mumkin. `import` hech narsani o‘zgartirmaydi.
Qaysi kalit bazani ochishini `keys-open-check.mjs` bilan aniqlang, keyin env dagi noto‘g‘ri qatorni qo‘lda o‘chirib,
`import` ni takrorlang.

### 4.4 Mashq — har chorakda [taklif]

Ikkala odam navbat bilan 4.3 dagi buyruqni `import` o‘rniga `check` bilan yuritadi: nusxa serverdagi kalitlar bilan bir xilligini
tekshiradi, hech narsani o‘zgartirmaydi.

## 5. Repoda kalit yo‘qligi (TC4)

- `gitleaks` CI da har PR da branch ning **butun tarixini** tekshiradi (`secrets-scan` ishi, `.gitleaks.toml`). Test fayllarida faqat
  umumiy «yuqori entropiya» va URL paroli qoidalari o‘chirilgan; aniq shakldagi kalitlar (AWS, Telegram, SSH, JWT, Elchi `elp_…`) testda ham
  topiladi.
- Lokal: `gitleaks git . --redact`.
- **Topilsa:** 1) kalitni darhol almashtiring (3-bo‘lim) — u endi oshkor; 2) commit hali push qilinmagan bo‘lsa, tarixdan oling;
  push qilingan bo‘lsa, almashtirgandan keyin hisobotdagi `Fingerprint` ni `.gitleaksignore` ga izoh bilan qo‘shing.
- 2026-12-22 holati: hamma branch tarixi (1316 commit) skanerlandi, haqiqiy kalit topilmadi. Standart qoidalar bergan 35 ta
  topilmaning hammasi test fayllaridagi sinov qiymatlari.
- Trello doskasi bu yerda tekshirilmaydi — prod egasi alohida qiladi.

## 6. Kirish ro‘yxati (shablon)

Prod egasi to‘ldiradi. [taklif]: to‘ldirilgan nusxa repoda emas, yopiq hujjatda tursin; har chorakda va har xodim
ketganda ko‘rib chiqilsin.

| Joy | Huquq | Kim | 2FA bormi | Berilgan sana | Oxirgi ko‘rik |
| --- | --- | --- | --- | --- | --- |
| Prod server — SSH (deploy foydalanuvchisi) | deploy, `.env.production` o‘qish | | | | |
| Prod server — root/sudo | to‘liq | | | | |
| Server provayderi kabineti | konsol, disk, o‘chirish | | | | |
| Zaxira serveri — SSH | baza nusxalarini o‘qish | | | | |
| GitHub — tashkilot egasi, repo admini | sozlama, sirlar | | | | |
| GitHub — `production` muhiti (tasdiqlovchilar) | deployni tasdiqlash | | | | |
| GitHub — `main` ga merge | prod ga chiqarish | | | | |
| Cloudflare (DNS, Tunnel) | domen, trafik | | | | |
| Domen registratori | domenni ko‘chirish | | | | |
| Postgres — umumiy foydalanuvchi | hamma sxema | | | | |
| MinIO — root | hamma fayl | | | | |
| RabbitMQ — boshqaruv | navbatlar | | | | |
| Marketplace — SUPERADMIN | sozlama, JShShIR ochish | | | | |
| Elchi — SUPERADMIN | hamkor yozuvi, API kalit | | | | |
| SMS, telefoniya, to‘lov, captcha kabinetlari | kalit chiqarish | | | | |
| Telegram BotFather akkaunti | bot tokeni | | | | |
| Ogohlantirish kanali | xabarlarni o‘qish | | | | |
| Kalitlar nusxasi (4-bo‘lim) — 1-odam | shifrlash kalitlari | | | | |
| Kalitlar nusxasi (4-bo‘lim) — 2-odam | shifrlash kalitlari | | | | |

## 7. Test holati

| TC | Lokal (kod darajasi) | Prodda qoldi |
| --- | --- | --- |
| TC1 | `secrets-registry.test.mjs`: kod ↔ ro‘yxat ↔ namuna env ↔ validator; `production-env-secrets.test.mjs` | Serverda `validate-production-env.sh` |
| TC2 | Haqiqiy gateway va identity bilan (3.2); `test/be130-jwt-rotation.spec.ts` | Haqiqiy almashtirish va qayta kirish |
| TC3 | `test/be130-keys-restore.integration.spec.ts`: sintetik JShShIR shifrlandi, kalit ikki odamga nusxalandi, toza env ga tiklandi, ochildi | Toza serverda haqiqiy nusxa bilan |
| TC4 | `gitleaks` — repo va butun tarix | Trello skaneri |

## 8. [taklif]lar

1. Egalik, chastota (1-bo‘lim), chorakda bir mashq (4.4) va kirish ko‘rigi (6).
2. Nusxa — `age`, ikki mustaqil odam. Muqobil: 2-tadan-2 (birga ochish) xavfsizroq, lekin bittasi yo‘qolsa ma’lumot ham yo‘qoladi.
3. **Qayta shifrlash skripti** — eski va yangi kalit bilan bitta tranzaksiyada. Yozilmaguncha 1.1 kalitlari sizsa, ma’lumot qayta
   kiritiladi. Birinchi navbatda `SELF_EMPLOYED_SECRET_KEY` va `INTEGRATION_CREDENTIAL_SECRET`.
4. **Webhook uchun ikkinchi kalit** (`…_PREVIOUS`): imzo eski yoki yangi kalit bilan o‘tsa qabul qilinadi — oraliqda hodisa
   yo‘qolmaydi. Provayder 401 dan keyin qayta yubormasa kerak bo‘ladi.
5. Kodda `??` o‘rniga bo‘sh satrni ham «yo‘q» deb olish (`JWT_REGISTRATION_SECRET`, `OTP_HASH_SECRET`,
   `TWO_FACTOR_TOKEN_SECRET`) va ularni Joi sxemasiga qo‘shish. Hozir faqat validator ushlaydi.
6. **RabbitMQ ga doimiy `hostname`** (compose). Usiz konteyner har qayta yaratilganda navbat va DLQ bo‘shaydi — faqat parolda emas,
   image yangilanganda ham (3.5).
7. Har servisga faqat o‘z sirlari (alohida `env_file`) — bitta servis buzilsa hamma sir ketmaydi (BE-36 1-bo‘lim bilan birga).
8. `gitleaks` CI ishini `dev` va `main` uchun majburiy tekshiruv qilish (branch protection). Hozir u PR da qizil bo‘ladi, lekin
   merge va deployni to‘smaydi.
