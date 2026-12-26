# BE-129: test (staging) muhiti

`dev` dagi holat alohida muhitda: alohida baza, kalitlar va tarmoq, provayderlar o‘rnida stub, kirish parol bilan. Qo‘lda
test (QA-01…QA-06) prodga tegmasdan shu yerda o‘tadi. Staging TZ da yo‘q — [taklif].

Bu yerda **Dilshod bajaradigan** qadamlar va kod qismi qanday ishlashi. Kalit va parol qiymatlari bu faylga, repoga va
Trello’ga yozilmaydi — faqat nomlari.

## 1. Fayllar

| Fayl | Vazifasi |
|---|---|
| `docker-compose.staging.yml` | alohida loyiha `elchi-staging`, image `elchi-marketplace-staging`, tarmoq `elchi_staging_edge`, host portlari 8180/8543 |
| `.env.staging.example` | sozlamalar namunasi; serverda `.env.staging` |
| `.github/workflows/deploy-staging.yml` | `dev` ga push → deploy. `ci.yml` va prod deploy o‘zgarmagan |
| `scripts/staging/deploy.sh` | serverdagi qadamlar; qo‘lda ham shu |
| `scripts/staging/compose.sh` | staging uchun `docker compose`: loyiha, fayl va muhit qat’iy. Qo‘lda buyruqlar ham faqat shu orqali |
| `scripts/staging/validate-env.sh` | `.env.staging` tekshiruvi (to‘ldirilmagan qiymat, baza nomi, prod bilan bir xil kalit) |
| `scripts/staging/seed.mjs` | test ma’lumoti, har deployda; takror xavfsiz |
| `scripts/staging/provider-stub.mjs` | Elchi, SMS, telefoniya va kartaga to‘lov stubi, paneli bilan |
| `scripts/staging/check-gate.mjs` | parolsiz kirish yo‘qligi, har deploy oxirida (TC3) |
| `scripts/staging/qa01-chain.mjs` | QA-01 zanjiri bitta buyruq bilan (TC2) |
| `deploy/staging/` | Caddy: parol yoki IP ro‘yxati |
| `libs/common/src/config/staging-guard.ts` | stub prodda, haqiqiy provayder stagingda ishlamasligi |

## 2. Yoqish — qadamlar

### 2.1. Server

Tavsiya — **alohida server** (O‘zbekistonda, karta talabi). Prod bilan bitta serverda ham to‘qnashmaydi, lekin image qurish
(11 servis) va test yuklamasi prod bilan bir xil CPU va diskni ishlatadi. Bo‘sh turganda stack ~1.3 GB RAM oladi
(lokal o‘lchov, 2026-12-22); har konteynerga xotira chegarasi qo‘yilgan (`mem_limit`, [taklif]).

1. Docker, `docker compose` va `rsync`. Deploy uchun alohida Linux foydalanuvchisi va SSH kaliti (prodniki emas).
   `docker` guruhi — amalda root: bitta serverda staging kaliti prodga ham yo‘l ochadi. Alohida server tavsiyasining
   asosiy sababi shu.
2. Katalog: `/srv/marketplace-staging` (workflow’da qat’iy), egasi — deploy foydalanuvchisi.
3. **MinIO image.** `minio/minio` 2026-12-22 da Docker Hub’dan tortilmadi («repository does not exist»); prod compose ham
   shu image’ni ishlatadi, ya’ni yangi serverda prod ham ko‘tarilmaydi. Yo‘llar: prod serverdan ko‘chirish
   (`docker save minio/minio:latest | ssh <server> docker load`) yoki boshqa registrdagi image —
   `STAGING_MINIO_IMAGE`. Image ichida `mc` bo‘lishi kerak (healthcheck).

### 2.2. Domen va Cloudflare

| Host (misol) | O‘zgaruvchi | Nima |
|---|---|---|
| `staging-api.<domen>` | `DOMAIN` | API |
| `staging-kabinet.<domen>` | `APP_DOMAIN` | kabinet va admin panel, `/api` ham shu yerda |
| `staging.<domen>` | `SITE_DOMAIN` | xaridor sayti |
| `staging-sahifa.<domen>` | `LANDING_DOMAIN` | sotuvchi sahifasi |
| `staging-stub.<domen>` | `STUB_DOMAIN` | stub paneli: SMS kodlar, posilka holati |

- Nomlar bir pog‘onali: Cloudflare’ning bepul sertifikati `*.<domen>` ni qoplaydi, `api.staging.<domen>` ni — yo‘q.
- **Yangi tunnel** yarating. Prod tunnel tokenini qo‘ymang: Cloudflare prod so‘rovlarining bir qismini stagingga
  yuborardi. `validate-env.sh` hamma kalitni shu serverdagi `/srv/marketplace/.env.production` bilan solishtiradi, lekin
  deploy foydalanuvchisi uni o‘qiy olmasa (shunday bo‘lishi to‘g‘ri) — faqat ogohlantiradi. Shuning uchun `.env.staging`
  o‘zgarganda bir marta: `sudo sh scripts/staging/validate-env.sh .env.staging`.
- Beshala public hostname **`http://caddy:80`** ga qaraydi — sayt ham. `storefront:3001` ga to‘g‘ridan-to‘g‘ri
  qaratilsa (prodda shunday) sayt ochilmaydi: tunnel faqat Caddy’ni ko‘radi.
- Tunnelsiz alohida server: domenlar `http://` siz, `STAGING_HTTP_BIND=0.0.0.0:80`, `STAGING_HTTPS_BIND=0.0.0.0:443`.

### 2.3. `.env.staging`

```sh
cd /srv/marketplace-staging
# namuna rsync bilan bormaydi (.env.* istisno) — repodan nusxalang
nano .env.staging && chmod 600 .env.staging
```

Fayl birinchi deploydan oldin tayyor bo‘lishi shart (workflow aks holda to‘xtaydi); deploy uni o‘zi tekshiradi. Shakli —
oddiy `KALIT=qiymat`: `export`, qator oxirida izoh va `$` qabul qilinmaydi.

Hamma `REPLACE_WITH_…` — yangi qiymat (`openssl rand -hex 24`). `STAGING_COOKIE_DOMAIN` — `<domen>`: parol bitta hostda
kiritilsa, qolganlarida ham amal qiladi. Shu cookie prod subdomenlariga ham yuboriladi (ota domen umumiy); u faqat
staging parolining xeshi, prodda hech narsa ochmaydi. Bu ham kerak bo‘lmasa — staging uchun alohida domen.

### 2.4. GitHub (`5E-TECH/marketplace` → Settings)

1. **Environments → New environment: `staging`**. Deployment branches: faqat `dev`. Secret’lar:

   | Secret | Qiymat |
   |---|---|
   | `STAGING_DEPLOY_HOST` | server manzili |
   | `STAGING_DEPLOY_USER` | deploy foydalanuvchisi |
   | `STAGING_DEPLOY_SSH_KEY` | shaxsiy kalit, base64 (`base64 -w0 < key`) — prod deploydagi kabi |
   | `STAGING_DEPLOY_KNOWN_HOSTS` | `ssh-keyscan <host>` natijasi, barmoq izi tekshirilgan |

2. **Secrets and variables → Actions → Variables (repository)**: `STAGING_DEPLOY_ENABLED` = `on`. Avval environment, keyin
   o‘zgaruvchi: o‘zgaruvchi yoqilmaguncha job o‘tkazib yuboriladi va CI qizil bo‘lmaydi. Secret yetishmasa ham job
   to‘xtaydi, yashil, qaysi nom yo‘qligi yoziladi.

Nomlar `STAGING_` bilan: environment’da secret topilmasa GitHub shu nomli repo secret’ini beradi, `DEPLOY_HOST` bo‘lsa
prod manzili kelib qolishi mumkin edi.

### 2.5. Birinchi deploy

Actions → **Deploy staging** → Run workflow (`dev`) yoki `dev` ga navbatdagi merge. Tartib: env tekshiruvi → darvoza
sozlamasi → image → bazada begona ma’lumot yo‘qligi → `up` → readiness → seed → parolsiz kirish tekshiruvi. Biri
yiqilsa — deploy qizil.

Keyin QA-01 zanjiri (TC2), 1–2 daqiqa:

```sh
cd /srv/marketplace-staging
sh scripts/staging/compose.sh run --rm --no-deps tools node scripts/staging/qa01-chain.mjs
```

`docker compose` ni to‘g‘ridan-to‘g‘ri emas, `compose.sh` orqali ishlating: terminalda qolgan prod o‘zgaruvchilari
`.env.staging` dan ustun turardi. O‘chirish: `STAGING_DEPLOY_ENABLED` ni `off` qiling va
`sh scripts/staging/compose.sh down` (`-v` — baza ham o‘chadi).

## 3. Seed va ma’lumot (TC4)

**Prod ma’lumoti ko‘chirilmaydi** — dump ham, bitta jadval ham, MinIO fayllari ham. Hamma narsa o‘ylab topilgan:

| Nima | Qayerdan |
|---|---|
| SUPERADMIN | `SEED_ADMIN_PHONE`, `SEED_ADMIN_PASSWORD` — mavjud `AdminSeeder` |
| Kategoriyalar | `SEED_DEFAULT_CATEGORIES=true` — mavjud `CategorySeeder` |
| HQ ombor | inventory migratsiyasi; seed borligini tekshiradi |
| Test optovik «TEST optovik (staging)», shartnoma `STAGING-SEED-1` | admin API |
| Test offer: rasm, video, tasdiq, narx, 1000 dona qoldiq | admin API |
| Oferta, rozilik va shartnoma — «Test muhiti matni» | admin API (matnsiz ro‘yxatdan o‘tish yopiq) |

- Seed faqat `APP_ENV=staging`, `STAGING_SEED=on` va baza nomida `staging` bo‘lsa yuradi.
- Bazada test optovik (shartnoma yoki STIR bo‘yicha) yo‘q, lekin foydalanuvchi, do‘kon, lid yoki buyurtma bor bo‘lsa —
  prod nusxasi tiklangan bo‘lishi mumkin: servislar ko‘tarilmaydi, ishlab turgan staging to‘xtatiladi, deploy qizil.
  Tozalash: `sh scripts/staging/compose.sh down -v`, keyin qayta deploy.
- SUPERADMIN raqami yoki parolini panelda almashtirsangiz, `.env.staging` da ham almashtiring — seed shu hisob bilan kiradi.
  Raqamni faqat env da almashtirish yangi superadmin ochmaydi (deploy «SUPERADMIN (SEED_ADMIN_PHONE)» da to‘xtaydi):
  `AdminSeeder` faqat birinchisini yaratadi. Shu sabab stagingda qatorlar o‘chirilmaydi.
- Xodimlar (operator, omborchi, moliya) seedda yo‘q: admin panelidan yaratiladi, `qa01-chain.mjs` o‘ziga operator yaratadi.

## 4. Provayderlar

Kodda tayyor stub rejimi yo‘q edi (faqat Elchi prognozi kanalida bor), lekin hamma adapter manzilni env’dan oladi.
Shuning uchun adapterlar o‘zgarmagan, `provider-stub` servisi ularning shaklida javob beradi va hodisalarni imzolangan
webhook bilan qaytaradi — webhook yo‘li ham sinaladi.

| Provayder | O‘zgaruvchi | Stubda |
|---|---|---|
| Elchi | `ELCHI_PARTNER_API_URL` | hudud, tarif, posilka; holat paneldan: `received → on the road → sold → paid`, `cancelled → returned` |
| SMS | `SMS_WEBHOOK_URL` | yuborilmaydi, matn panelda — kirish kodi ham |
| Telefoniya | `TELEPHONY_API_URL` | mijoz raqami oxiri `01` — javob bermadi, `02` — band, `03` — o‘chiq, boshqasi — 5 s suhbat va yozuv |
| Kartaga to‘lov | `PAYOUT_API_URL` | «Oddiy karta» — o‘tadi, «rad etadigan karta» — «O‘tmadi» |

Panel: `https://staging-stub.<domen>/`.

**Sandboxga o‘tish:** manzil va kalitni almashtiring, hostini `STAGING_SANDBOX_HOSTS` ga qo‘shing. Provayder webhooki
tashqaridan kelsa, IP sini `STAGING_ALLOWED_IPS` ga yozing.

Stubi yo‘q provayderlar — stagingda sukut bo‘yicha o‘chiq. Yoqish uchun hosti `STAGING_SANDBOX_HOSTS` ga ataylab
qo‘shiladi, aks holda servis ishga tushmaydi:

| Provayder | Host | Yana nima kerak |
|---|---|---|
| Meta CAPI (`LEAD_CAPI=on`) | `graph.facebook.com` | `LEAD_CAPI_TEST_EVENT_CODE` |
| TikTok Events API (`LEAD_TIKTOK=on`) | `business-api.tiktok.com` | `LEAD_TIKTOK_TEST_EVENT_CODE` |
| Eskiz SMS (`SMS_PROVIDER=eskiz`, [BE-71](BE-71-SMS-ESKIZ.md)) | `notify.eskiz.uz` | SMS **haqiqiy raqamga** ketadi va pul yechiladi; stagingda SMS stubi yetarli (`SMS_PROVIDER` yozilmaydi) |
| Telegram bot (`TELEGRAM_BOT_TOKEN`) | `api.telegram.org` | alohida test boti (prod tokeni bilan webhook test muhitiga ko‘chib ketardi); Telegram tarmoqlari `STAGING_ALLOWED_IPS` da, aks holda webhook paroldan o‘tmaydi |

Payme/Click admin panelida sozlanadi: stagingda faqat sandbox `baseUrl` bilan — bo‘sh
qolsa haqiqiy to‘lov sahifasi ochiladi, buni kod to‘smaydi.

**Himoya — servis ishga tushmaydi, agar:**

- prodda (`NODE_ENV=production`, `APP_ENV` staging emas) Elchi, SMS, email, telefoniya, to‘lov yoki captcha manzili stub
  hostiga qarasa, yoki `ELCHI_FORECAST_CHANNEL=stub` bo‘lsa (u prognozni «yuborildi» deb belgilab, yubormaydi);
- `APP_ENV=staging` bo‘lib, baza nomida `staging` yo‘q yoki manzil haqiqiy provayderniki bo‘lsa. Shu sabab prodga
  adashib `APP_ENV=staging` yozish himoyani o‘chirmaydi.

Stub kodi prod image’ga kirmaydi, o‘zi ham `APP_ENV=staging` siz ishga tushmaydi. Prod `.env.production` ga hech narsa
qo‘shish kerak emas. Stub hosti nomidan taniladi (`stub` so‘zi) — IP bilan yozilgan stub ushlanmaydi. Shu qoidalarni
`validate-production-env.sh` ham biladi (BE-130): xato env konteynerlar almashtirilishidan oldin deployni to‘xtatadi.

## 5. Kirish (TC3)

Hamma host Caddy orqali: login va parol (`STAGING_BASIC_AUTH_*`), yoki `STAGING_ALLOWED_IPS` dagi IP — parolsiz. To‘g‘ri
paroldan keyin 30 kunlik cookie qo‘yiladi: kabinet API’ga `Authorization: Bearer` yuboradi, basic auth esa shu
sarlavhani egallaydi. Parol almashtirilsa eski cookie’lar ishlamaydi. Parol yo‘q yoki qisqa bo‘lsa Caddy ko‘tarilmaydi.

Tunnelsiz IP ro‘yxati ulanishning o‘zidan, tunnel bilan — `X-Forwarded-For` ning oxirgi manzilidan olinadi; mijoz
o‘zi yozgan sarlavha o‘tmaydi.

## 6. Loglar, kuzatuv va zaxira

- **Loglar:** hajm chegarasi va Caddy jurnalidagi niqob prod bilan bir xil ([BE-73](BE-73-LOGLAR.md)). Bitta serverda markaziy
  yig‘uvchi staging loglarini ham o‘qiydi — ular «boshqa» ostida turadi, prod servislariga aralashmaydi. Ko‘rish:
  `sh scripts/staging/compose.sh logs --tail 100 lead-service`.
- **Monitor va Prometheus yo‘q** [taklif]: test muhiti xatolari prod ogohlantirish kanaliga tushmasin. Holatni har deploy
  tekshiradi (readiness, darvoza).
- **Zaxira yo‘q:** ma’lumot sintetik, seed qayta yaratadi. `.env.staging` da `BACKUP_*` va `ALERT_WEBHOOK_URL` taqiqlangan;
  prod zaxira skriptlari ([BE-75](BE-75-ZAXIRA.md)) staging katalogida `.env.production` topolmay to‘xtaydi.

## 7. FrontEnd, Storefront va landing

Bu repolar shu PR ga kirmagan va ularning compose fayllari ko‘rilmagan — quyidagi namuna, joyida moslanadi.

**Umumiy talab:** staging konteyneri `elchi_staging_edge` tarmog‘iga quyidagi nom bilan ulanadi, compose loyihasi nomi,
image tegi, katalog va host porti prodnikidan boshqa.

| Repo | Tarmoqdagi nom:port | Build/env |
|---|---|---|
| Marketplace-FrontEnd | `frontend:8080` | `VITE_API_URL=/api/v1` — nisbiy: boshqa hostga so‘rov preflight (OPTIONS) yuboradi, u parolsiz bo‘lgani uchun 401 oladi |
| Storefront | `storefront:3001` | `API_BASE_URL=http://api-gateway:3000/api/v1`, `NEXT_PUBLIC_SITE_URL=https://staging.<domen>` |
| landing | `landing:3002` (boshqa bo‘lsa — `LANDING_UPSTREAM`) | API — ichki `http://api-gateway:3000/api/v1` |

Server tomonda rasm yuklaydigan sayt (Next.js rasm optimizatori) `https://staging-kabinet.<domen>/media/…` dan 401 oladi —
serverning tashqi IP sini `STAGING_ALLOWED_IPS` ga qo‘shing.

`docker-compose.staging.yml` (namuna, FrontEnd misolida):

```yaml
name: elchi-staging-frontend
services:
  frontend:
    image: marketplace-frontend-staging:latest
    build:
      context: .
      args:
        VITE_API_URL: /api/v1
    restart: unless-stopped
    networks:
      edge:
        aliases: [frontend]
networks:
  edge:
    name: elchi_staging_edge
    external: true
```

`.github/workflows/deploy-staging.yml` (namuna; katalog har repoga alohida):

```yaml
name: Deploy staging
on:
  push:
    branches: [dev]
  workflow_dispatch:
permissions:
  contents: read
concurrency:
  group: deploy-staging
  cancel-in-progress: false
jobs:
  deploy-staging:
    if: github.ref == 'refs/heads/dev' && vars.STAGING_DEPLOY_ENABLED == 'on'
    runs-on: ubuntu-latest
    environment: staging
    env:
      HOST: ${{ secrets.STAGING_DEPLOY_HOST }}
      USER_NAME: ${{ secrets.STAGING_DEPLOY_USER }}
      SSH_KEY: ${{ secrets.STAGING_DEPLOY_SSH_KEY }}
      KNOWN_HOSTS: ${{ secrets.STAGING_DEPLOY_KNOWN_HOSTS }}
      TARGET: /srv/marketplace-frontend-staging
    steps:
      - id: secrets
        run: |
          if [ -n "$HOST" ] && [ -n "$USER_NAME" ] && [ -n "$SSH_KEY" ] && [ -n "$KNOWN_HOSTS" ]; then
            echo "ready=true" >> "$GITHUB_OUTPUT"
          else
            echo "::notice::staging secret'lari yo'q — deploy o'tkazib yuborildi"
            echo "ready=false" >> "$GITHUB_OUTPUT"
          fi
      - uses: actions/checkout@v4
        if: steps.secrets.outputs.ready == 'true'
      - name: Deploy
        if: steps.secrets.outputs.ready == 'true'
        run: |
          install -m 700 -d ~/.ssh
          printf '%s' "$SSH_KEY" | base64 --decode > ~/.ssh/staging_key
          chmod 600 ~/.ssh/staging_key
          printf '%s\n' "$KNOWN_HOSTS" > ~/.ssh/known_hosts
          ssh="ssh -i $HOME/.ssh/staging_key -o StrictHostKeyChecking=yes"
          $ssh "$USER_NAME@$HOST" "test -d $TARGET && test ! -e $TARGET/.env.production"
          rsync -az --delete --exclude .git/ --exclude '.env*' --exclude node_modules/ --exclude dist/ --exclude .next/ \
            -e "$ssh" ./ "$USER_NAME@$HOST:$TARGET/"
          $ssh "$USER_NAME@$HOST" \
            "cd $TARGET && docker compose -f docker-compose.staging.yml up -d --build"
```

Backend birinchi deploy bo‘lishi kerak: `elchi_staging_edge` tarmog‘ini u yaratadi.

## 8. Holat

| Tekshiruv | Lokal (2026-12-22) | Serverda (Dilshod) |
|---|---|---|
| TC1: `dev` push → deploy | `actionlint`; `deploy.sh` toza va to‘la baza ustida | birinchi deploy |
| TC2: QA-01 zanjiri | staging compose + stub: sahifa → lid → qo‘ng‘iroq → tasdiq → posilka → taqsimot → o‘tkazma | `qa01-chain.mjs` |
| TC3: parolsiz ochilmaydi | 5 host, haqiqiy Caddy; `check-gate.mjs` | tashqi tarmoqdan `curl -I https://staging-api.<domen>/api/v1/health` → 401, beshala host |
| TC4: prod ma’lumoti yo‘q | begona bazada seed to‘xtaydi | deploy yashil |

Lokal sinovda stack tayyor `dist` dan yig‘ilgan image bilan ko‘tarilgan. Haqiqiy `Dockerfile` alohida qurildi (o‘tdi; sinov
muhitining TLS sertifikati qo‘shilgan nusxasi), lekin stack u bilan ko‘tarilmagan. MinIO — manbadan qurilgan. FrontEnd,
sayt va landing konteynerlari yo‘q edi: ularning hostlari paroldan keyin 502 berdi.
