# Navbatchi qo‘llanmasi: ogohlantirishlar, uzilishlar va qo‘lda ish tartibi

BE-76 · TZ T8 «Kuzatuv», QA-05 TC13. Holat: `dev` `ea0212a4`, BE-74 va BE-73, 2026-12-22.

Ogohlantirish keldimi — [2-bo‘lim](#2-monitor-ogohlantirishlari) dan nomini toping. Ogohlantirish yo‘q, lekin nimadir
ishlamayapti — [4-bo‘lim](#4-holatlar). Bu yerdagi server buyruqlari 2026-12-22 da prod compose faylining lokal nusxasida
sinalgan (nima sinalmagani — [7-bo‘lim](#7-mashqlar)); prodda ularni faqat server mas’uli bajaradi.

- [1. Kim nima qiladi va aloqa](#1-kim-nima-qiladi-va-aloqa)
- [2. Monitor ogohlantirishlari](#2-monitor-ogohlantirishlari)
- [3. Monitor ko‘rmaydigan nosozliklar](#3-monitor-kormaydigan-nosozliklar)
- [4. Holatlar](#4-holatlar): [Elchi](#41-elchi-api-ishlamaydi) · [SMS](#42-sms-ishlamaydi) ·
  [telefoniya](#43-telefoniya-ishlamaydi--qolda-rejim) · [DLQ](#44-dlq-osdi) ·
  [kartaga to‘lov](#45-kartaga-tolov-ishlamaydi) · [baza](#46-bazani-tiklash) · [landing](#47-landing-tushdi) ·
  [orqaga qaytarish](#48-orqaga-qaytarish)
- [5. Xodimlar paneliga keladigan ogohlantirishlar](#5-xodimlar-paneliga-keladigan-ogohlantirishlar)
- [6. Bayroqlar](#6-bayroqlar)
- [7. Mashqlar](#7-mashqlar)
- [8. Ma’lum kamchiliklar](#8-malum-kamchiliklar)
- [9. Boshqa hujjatlar](#9-boshqa-hujjatlar)

## 1. Kim nima qiladi va aloqa

| Rol | Vazifasi |
|---|---|
| **Navbatchi** | Ogohlantirishni oladi, «ko‘rdim» deb yozadi, shu qo‘llanma bo‘yicha birinchi qadamlarni qiladi, kerakli odamni chaqiradi |
| **Server** (Dilshod) | Serverdagi hamma buyruq, `.env.production`, deploy, baza |
| **Nazoratchi** (`SUPERVISOR`) | Operatorlar, lid navbati, qo‘lda rejim |
| **Moliya** (`FINANCE`) | Pul yechish, Elchi sverkasi, bank |
| **Admin** (`ADMIN`, `SUPERADMIN`) | Buyurtma va posilkani qayta yuborish, sotuvchilarga xabar |
| **Ega** (Shodiyor) | Bazani tiklash, xizmatni to‘xtatish, mijoz ma’lumotiga oid qaror |

Kim qaysi kuni navbatchi ekanini ega belgilaydi ([C4.6-RUNBOOK](../C4.6-RUNBOOK.md), «Kanal va qabul qiluvchilar»).

**Aloqalar repoga yozilmaydi.** Telefon, login, shartnoma raqami va provayder xodimlarining ismi bu faylda, Trello’da va
ogohlantirish kanalida bo‘lmaydi. [taklif] Ular jamoaning parol saqlagichida, «Elchi Marketplace — navbatchi aloqalari» yozuvida turadi;
o‘qish huquqi navbatchilarda, tahrir egada. Joyini ega tasdiqlaydi. Yozuvda bo‘lishi kerak:

| Kim bilan | Nima yoziladi | Qachon kerak |
|---|---|---|
| Elchi | Texnik navbatchi va hamkorlik menejeri, ish vaqti, bizning market nomi | [4.1](#41-elchi-api-ishlamaydi) |
| SMS provayderi | Qo‘llab-quvvatlash, shartnoma raqami, kabinet manzili | [4.2](#42-sms-ishlamaydi) |
| Telefoniya provayderi | Qo‘llab-quvvatlash, shartnoma raqami, kabinet manzili | [4.3](#43-telefoniya-ishlamaydi--qolda-rejim) |
| Bank va kartaga to‘lov provayderi | Qo‘llab-quvvatlash, kim to‘lovni tasdiqlaydi | [4.5](#45-kartaga-tolov-ishlamaydi) |
| Server, domen, Cloudflare | Provayder, kim kira oladi | [4.7](#47-landing-tushdi), [4.8](#48-orqaga-qaytarish) |
| O‘zimiz | Server, moliya, nazoratchi, ega | har doim |

### Serverdagi buyruqlar uchun tayyorgarlik

Qo‘llanmadagi hamma buyruq shu to‘rt funksiyadan foydalanadi. Terminal ochilganda bir marta kiriting:

```sh
cd /srv/marketplace
compose() { docker compose --env-file .env.production -f docker-compose.prod.yml "$@"; }
sql() { compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P pager=off -v ON_ERROR_STOP=1'; }
queues() { compose exec -T rabbitmq rabbitmqctl -q list_queues name messages consumers | sort; }
dlq_replay() { compose run --rm --no-deps -T -v "$PWD/scripts/rmq-dlq-replay.mjs:/app/scripts/rmq-dlq-replay.mjs:ro" \
  monitor node scripts/rmq-dlq-replay.mjs "$@"; }
```

- `.env.production` o‘zgarsa — `compose up -d <servis>`. **`compose restart` yangi qiymatni o‘qimaydi**: konteyner eski
  sozlama bilan qayta ko‘tariladi.
- Sozlamani o‘chirish — qatorni bo‘shatish (`NOM=`). Uchta istisno: `SMS_WEBHOOK_URL`, `MONITOR_TOKEN` va
  `ELCHI_PARTNER_API_KEY` bo‘sh qolsa **qayta ko‘tarilgan hamma servis yiqiladi**; ularni faqat `#` bilan izohga oling.
  `ADMIN_2FA` ham bo‘sh bo‘lmaydi — `off`. `CAPTCHA_PROVIDER` da noma’lum qiymat ham, `siteverify` ni manzil va kalitsiz yoqish
  ham hamma servisni yiqitadi. `LOG_LEVEL` va `LOG_FORMAT` da noma’lum qiymat ham. `compose up -d` dan oldin
  `sh scripts/validate-production-env.sh` — shu xatolarni oldindan aytadi ([BE-130](../BE-130-SIRLAR.md)).
- Butun stackni ko‘tarishdan (`compose up -d`, servis nomisiz) oldin `grep '^DOMAIN=' .env.production` qiymat ko‘rsatsin. Domen
  faqat GitHub secret’ida bo‘lsa, Caddy domensiz ko‘tariladi va sayt ochilmay qoladi.
- Serverda `npm run ops:rmq-dlq-replay` ishlamaydi: u yerda `node_modules` yo‘q, image ichida esa bu skript yo‘q.
  `dlq_replay` funksiyasi skriptni konteynerga ulab beradi.

**Loglar** ([BE-73](../BE-73-LOGLAR.md)). Bizning servislarda har qator — bitta JSON: `time`, `level`, `service`, `requestId`,
`msg`. Har so‘rov va hodisa ham bitta `info` qator, shuning uchun `--tail 100` da xato ko‘rinmay qolishi mumkin — darajasi
bo‘yicha saralang:

```sh
xatolar() { compose logs --no-log-prefix "$@" | grep -E '"level":"(warn|error|fatal)"'; }
xatolar --since 30m lead-service
compose logs --no-log-prefix --since 24h | grep '<so‘rov ID>'     # bitta so‘rov, hamma servis bo‘yicha
```

So‘rov ID si — xato javobidagi `requestId` yoki javobning `X-Request-Id` sarlavhasi; shikoyat qilgan odamdan shuni so‘rang.
Telefon logda oxirgi 4 raqam bilan (`****4567`), kod va tokenlar yashirilgan — raqam bo‘yicha oxirgi 4 xonasi bilan qidiring.
Har konteynerda oxirgi ~100 MB log turadi; undan eskisi — Grafana’da, agar server mas’uli yig‘uvchini yoqqan bo‘lsa.
- Navbat va baza chiqishida mijoz ma’lumoti bo‘ladi. Uni kanalga, Trello’ga yoki skrinshotga qo‘ymang.

## 2. Monitor ogohlantirishlari

Manba — `scripts/health-monitor.mjs` (compose’dagi `monitor` servisi). U har `MONITOR_INTERVAL_MS` (30 s) da tekshiradi va
`ALERT_WEBHOOK_URL` ga `{service, status, detail, timestamp}` yuboradi. Quyidagi nomlar — `status` maydoni.

| Ogohlantirish | Hal bo‘ldi | Qisqasi | Kim |
|---|---|---|---|
| [`firing`](#firing) | `resolved` | API, servis, navbat tinglovchisi yoki landing ishlamayapti | Navbatchi → Server |
| [`dlq_firing`](#dlq_firing) | `dlq_resolved` | Ishlanmagan xabar bor | Navbatchi → Server |
| [`elchi_errors_firing`](#elchi_errors_firing) | `elchi_errors_resolved` | Elchi API xato qaytaryapti | Navbatchi → Elchi |
| [`lead_queue_firing`](#lead_queue_firing) | `lead_queue_resolved` | Lid qo‘ng‘iroqsiz uzoq kutyapti | Navbatchi → Nazoratchi |
| [`ops_unavailable_firing`](#ops_unavailable_firing) | `ops_unavailable_resolved` | Monitor Elchi va lid ko‘rsatkichlarini o‘qiy olmayapti | Navbatchi → Server |
| [`rate_limit_redis_firing`](#rate_limit_redis_firing) | `rate_limit_redis_resolved` | So‘rov chegarasi Redis’siz sanalyapti | Server (ish vaqtida) |
| [`lead_errors_firing`](#lead_errors_firing) | `lead_errors_resolved` | Lidlar 5xx bilan qaytyapti — yo‘qolyapti | Navbatchi → Server |
| [`lead_p95_firing`](#lead_p95_firing) | `lead_p95_resolved` | Lid qabuli 300 ms dan sekin | Navbatchi → Server |
| [`operator_p95_firing`](#operator_p95_firing) | `operator_p95_resolved` | Operator ekrani 1 s dan sekin | Navbatchi → Server |
| [`balance_check_firing`](#balance_check_firing) | `balance_check_resolved` | Kechki balans tekshiruvida farq | Navbatchi → Moliya, Server |
| [`balance_check_stale_firing`](#balance_check_stale_firing) | `balance_check_stale_resolved` | Kechki balans tekshiruvi o‘tmagan | Server |
| [`gateway_metrics_firing`](#gateway_metrics_firing) | `gateway_metrics_resolved` | Tezlik o‘lchanmayapti: metrika o‘qilmadi | Server (ish vaqtida) |
| [`prometheus_unavailable_firing`](#prometheus_unavailable_firing) | `prometheus_unavailable_resolved` | Tezlik o‘lchanmayapti: Prometheus javob bermadi | Server (ish vaqtida) |

Uptime, zaxira va disk xabarlari boshqa skriptlardan keladi — [pastda](#uptime-zaxira-va-disk-ogohlantirishlari).

**Bilib qo‘ying:**

- Har ogohlantirish bir marta keladi, hal bo‘lguncha takrorlanmaydi (faqat `balance_check_firing` farq saqlansa har kechadan
  keyin yana keladi). Jim turgani «tuzaldi» degani emas — `…resolved`
  kelishini kuting.
- `firing` ochiq turganda DLQ **tekshirilmaydi**. `resolved` kelgach DLQ ni o‘zingiz ko‘ring: `queues | grep dlq`.
- `firing` ochiq turganda ikkinchi nosozlik yangi xabar bermaydi. Hozirgi sabab — monitor logida.
- Monitor qayta ishga tushsa (masalan, deployda), oldingi holatni unutadi: ochiq ogohlantirishning «hal bo‘ldi» xabari
  kelmay qolishi mumkin.
- Monitorning o‘zi o‘chsa, bu bo‘limdagi xabarlar kelmaydi. Butun server o‘chsa — faqat zaxira serveridan `uptime_lead_firing`
  va `uptime_landing_firing`.

Hozirgi holat:

```sh
compose logs --tail 5 monitor      # healthy yoki unhealthy va sababi
```

### `firing`

**Ma’nosi:** ketma-ket `MONITOR_FAILURE_THRESHOLD` (3) tekshiruv o‘tmadi, ya’ni kamida 1–2 daqiqa. Bittasi yetarli:
`GET /api/v1/health/readiness` 200 emas, kuzatiladigan navbatlardan birida tinglovchi yo‘q yoki sotuvchi sahifasi javob
bermayapti.

**Birinchi qadamlar:** `detail` ni o‘qing.

| `detail` | Sabab | Qadam |
|---|---|---|
| `The operation was aborted due to timeout` | Eng ko‘p uchraydigani: bitta servis to‘xtagan yoki osilib qolgan. Gateway uni 10 s kutadi, monitor esa 5 s | `queues` bilan tinglovchisi 0 bo‘lgan navbatni toping, servisni ko‘taring. Hammasida tinglovchi bor bo‘lsa — bazani tekshiring |
| `HTTP 503 from http://api-gateway:3000` | Servis javob beryapti, lekin bazasiga ulana olmayapti | `compose ps postgres`, `compose logs --tail 50 postgres` |
| `consumer yo'q: <navbat>` | API javob berdi, lekin shu navbatni hech kim tinglamayapti. Deploydan keyingi birinchi daqiqalarda ham chiqadi | O‘tib ketmasa — shu servisning logi (jadval pastda) |
| `fetch failed` | `api-gateway` yoki `rabbitmq` konteyneri ishlamayapti | `compose ps -a` |
| `HTTP 401 from http://rabbitmq:15672` | RabbitMQ paroli mos emas | `.env.production` dagi `RABBITMQ_USER`, `RABBITMQ_PASSWORD` |
| `sotuvchi sahifasi: …` | Landing | [4.7](#47-landing-tushdi) |

`readiness` javobi qaysi servis yiqilganini **aytmaydi** (faqat umumiy 503). Shuning uchun:

```sh
compose ps -a                                       # Restarting yoki Exited bormi
queues | grep _v2 | grep -vE 'dlq|retry'            # oxirgi ustun 0 — tinglovchi yo‘q
compose logs --tail 100 <servis>                    # faqat xatolar: xatolar --since 30m <servis>
compose up -d <servis>                              # to‘xtagan bo‘lsa
```

| Navbat | Servis |
|---|---|
| `identity_queue_v2` | `identity-service` |
| `catalog_queue_v2` | `catalog-service` |
| `inventory_queue_v2` | `inventory-service` |
| `checkout_queue_v2` | `checkout-service` |
| `payment_queue_v2` | `payment-service` |
| `finance_queue_v2` | `finance-service` |
| `integration_queue_v2` | `elchi-integration` |
| `notification_queue_v2` | `notification-service` |
| `file_queue_v2` | `file-service` (MinIO ishlamasa qayta-qayta yiqiladi — avval `minio` ni ko‘ring) |
| `lead_queue_v2` | `lead-service` |

**Kim:** navbatchi `detail` ni aniqlaydi, server tiklaydi. 15 daqiqada tiklanmasa — ega [taklif]. Deploydan keyin boshlangan
bo‘lsa — [4.8](#48-orqaga-qaytarish).

### `dlq_firing`

**Ma’nosi:** kamida bitta `<navbat>.dlq` da xabar bor: servis hodisani ishlay olmagan. Hodisa 3 marta (10 s oraliqda)
urinilgan, bildirishnomalar esa 1 marta. Xabar 14 kun turadi, keyin o‘chadi. Yangi xabar faqat DLQ lar **ro‘yxati** o‘zgarsa
keladi, soni oshsa — yo‘q.

**Birinchi qadamlar:** [4.4](#44-dlq-osdi). Avval sababni tuzating, keyin qayta yuboring.

**Kim:** navbatchi navbat nomi va sonini yozadi, server qayta yuboradi. `finance_queue_v2.dlq` bo‘lsa — moliyaga ham ayting.

### `elchi_errors_firing`

**Ma’nosi:** oxirgi 5 daqiqada Elchi API ga so‘rovlar `MONITOR_ELCHI_ERRORS_5M_MAX` (10) dan ko‘p xato bergan. Manba —
`integration.elchi_api_error`. Buyurtmalar yo‘qolmaydi, navbatda kutadi.

**Birinchi qadamlar:** [4.1](#41-elchi-api-ishlamaydi).

**Kim:** navbatchi Elchi texnik navbatchisiga yozadi; xato 401 yoki 403 bo‘lsa — server (kalit).

### `lead_queue_firing`

**Ma’nosi:** qo‘ng‘iroq qilinmagan eng eski lid `MONITOR_LEAD_QUEUE_MAX_AGE_MIN` (10) daqiqadan ko‘p kutyapti. Faqat
qo‘ng‘iroq oynasida hisoblanadi (sukut 09:00–21:00, Toshkent); kechasi kelgan lid 09:00 dan sanaladi.

**Birinchi qadamlar:**

1. Nazoratchi panelida jamoani ko‘ring: nechta operator «ishda» (`GET /supervisor/team`).
2. Qizil ro‘yxatdagi lidlarni bo‘sh operatorlarga o‘tkazing (`GET /supervisor/red-list`).
3. Operatorlar ishda, lekin lid olmayapti — telefoniyani tekshiring ([4.3](#43-telefoniya-ishlamaydi--qolda-rejim)).
4. Lid odatdagidan juda ko‘p — bir sahifadan yoki bir xil ma’lumot bilan kelyaptimi, admin Firibgarlik markazida ko‘radi.

Teskarisi: reklama ishlayapti, navbat esa bo‘sh. Shubhali arizalar operatorga emas, **tekshiruvga** tushadi va
`lead_queue_firing` ularni sanamaydi. Admin ularni navbatga qo‘yadi yoki spam deydi (`POST /admin/leads/review`).

**Kim:** nazoratchi. Operator yetmasa — ega (qo‘shimcha smena).

### `ops_unavailable_firing`

**Ma’nosi:** monitor `GET /api/v1/health/ops` ni ketma-ket 3 marta o‘qiy olmadi. Shu paytda `elchi_errors_firing`,
`lead_queue_firing`, `balance_check_firing` va `rate_limit_redis_firing` **ishlamaydi**.

**Birinchi qadamlar:**

| `detail` | Qadam |
|---|---|
| `HTTP 404` | Token mos emas. `MONITOR_TOKEN` (gateway) va `MONITOR_OPS_TOKEN` (monitor) bir xil va kamida 16 belgi bo‘lsin, keyin `compose up -d api-gateway monitor` |
| boshqasi | `firing` ham kelgan bo‘lsa — avval uni hal qiling. Kelmagan bo‘lsa — `compose logs --tail 50 api-gateway` |

Tuzalguncha Elchi va lid navbatini qo‘lda kuzating ([4.1](#41-elchi-api-ishlamaydi) so‘rovi, qizil ro‘yxat).

**Kim:** server.

### `rate_limit_redis_firing`

**Ma’nosi:** `REDIS_URL` berilgan, lekin gateway yoki lead-service ketma-ket 3 marta Redis’siz ishladi. API ishlayveradi,
faqat so‘rov chegarasi har nusxada alohida sanaladi. Bitta gateway nusxasida xavfi kam.

**Birinchi qadamlar:**

```sh
compose ps redis && compose logs --tail 30 redis
compose up -d redis          # COMPOSE_PROFILES da redis bo‘lishi kerak
```

Servislar Redis’ga o‘zi qayta ulanadi. Batafsil — [BE-36](../BE-36-KOP-NUSXA.md).

**Kim:** server, ish vaqtida. Kechasi uyg‘otish shart emas [taklif].

### `lead_errors_firing`

**Ma’nosi:** oxirgi 5 daqiqada `POST /leads` ga 3 va undan ko‘p so‘rov 5xx bilan qaytdi. Ariza katta ehtimol bilan **yozilmadi**, reklama puli
esa ketyapti. `uptime_lead_firing` jim turishi mumkin: u faqat o‘qishni tekshiradi.

**Birinchi qadamlar:**

1. `firing` ham kelgan bo‘lsa — avval uni hal qiling.
2. Diskda joy bormi (baza yoza olmayotgan bo‘lishi mumkin): `df -h`.
3. Xatoning o‘zi:

   ```sh
   xatolar --since 10m lead-service | tail -20
   compose logs --since 10m postgres | tail -20
   ```

4. Deploydan keyin boshlangan bo‘lsa — [4.8](#48-orqaga-qaytarish).

**Kim:** server, darhol. 15 daqiqada tuzalmasa — ega: reklamani to‘xtatish qarori [taklif].

### `lead_p95_firing`

**Ma’nosi:** lid qabulining 5% dan ko‘pi 300 ms dan sekin va bu kamida 5 daqiqa davom etyapti. Lidlar yoziladi, faqat sekin.
2 daqiqada bittadan ham kam lid bo‘lsa o‘lchanmaydi.

**Birinchi qadamlar:**

1. Oxirgi soatda deploy bo‘lganmi — [4.8](#48-orqaga-qaytarish).
2. Nima band: `docker stats --no-stream` (CPU, xotira).
3. Baza nimani kutyapti:

   ```sh
   sql <<'SQL'
   SELECT pid, now() - query_start AS davom, wait_event_type, left(query, 80) AS sorov
     FROM pg_stat_activity WHERE state <> 'idle' AND pid <> pg_backend_pid() ORDER BY 2 DESC LIMIT 5;
   SQL
   ```

4. `CAPTCHA_PROVIDER=siteverify` bo‘lsa, provayder sekin javob berayotgan bo‘lishi mumkin (3 s gacha kutiladi):
   `compose logs --since 10m lead-service | grep -i captcha`.

**Kim:** server.

### `operator_p95_firing`

**Ma’nosi:** operator ekranining `detail` dagi so‘rovi (kartochka, tovar, ro‘yxat, holat, navbat yoki natija) 1 s dan sekin va bu
kamida 5 daqiqa davom etyapti. Operatorlar qo‘ng‘iroq paytida kutyapti.

**Birinchi qadamlar:** [`lead_p95_firing`](#lead_p95_firing) dagi kabi. `detail` da bitta marshrut bo‘lsa — sabab shu so‘rovda;
hammasi bo‘lsa — baza yoki RabbitMQ (`queues`).

**Kim:** server; nazoratchiga ayting — operatorlar biladi.

### `balance_check_firing`

**Ma’nosi:** 03:00 dagi tekshiruvda hisob balansi yozuvlar yig‘indisiga teng chiqmadi. Bu bitta so‘m bo‘lsa ham xato: qayerdadir
pul noto‘g‘ri hisoblangan. Farq saqlansa, har kechadan keyin yana keladi. Moliya va superadminga panelda ham boradi
([5-bo‘lim](#5-xodimlar-paneliga-keladigan-ogohlantirishlar)).

**Birinchi qadamlar:**

1. Moliyaga ayting: farq aniqlanmaguncha pul yechish va optovik to‘lovlarini **o‘tkazmasin** [taklif].
2. Qaysi hisob — panelda Moliya → Hisoblar.
3. Balansni SQL bilan qo‘lda to‘g‘rilamang: iz yo‘qoladi.

**Kim:** moliya to‘lovni to‘xtatadi, server sababini topadi. Kechasi uyg‘otish shart emas, to‘lov boshlanishidan oldin hal
bo‘lsin [taklif].

### `balance_check_stale_firing`

**Ma’nosi:** kechki balans tekshiruvi 26 soatdan beri o‘tmagan yoki monitor uning natijasini o‘qiy olmayapti. Farq bo‘lsa ham hozir
bilinmaydi.

**Birinchi qadamlar:**

```sh
sql <<'SQL'
SELECT id, started_at, finished_at, ok, diff_abs_total FROM finance.balance_check ORDER BY id DESC LIMIT 3;
SQL
compose logs --since 26h finance-service | grep -E 'balans|"level":"(error|fatal)"' | tail -20
```

Oxirgi qator eski bo‘lsa — servis 03:00 da ishlamagan yoki tekshiruv xato bergan; panelda qo‘lda ishga tushirish tugmasi yo‘q, keyingisi
03:00 da. Qator yangi bo‘lsa — finance-service monitorga javob bermayapti.

**Kim:** server, ish vaqtida; tuzalguncha moliyaga ayting.

### `gateway_metrics_firing`

**Ma’nosi:** Prometheus gatewaydan metrika o‘qiy olmayapti. Savdoga ta’siri yo‘q, lekin `lead_p95_firing`, `operator_p95_firing` va
`lead_errors_firing` **ishlamaydi**.

**Birinchi qadamlar:** gateway tirik bo‘lsa (`firing` kelmagan), `MONITOR_TOKEN` o‘zgargan va konteynerlardan biri eski qiymat bilan
qolgan: `compose up -d api-gateway prometheus` (faqat o‘zgarganini qayta yaratadi).

**Kim:** server, ish vaqtida.

### `prometheus_unavailable_firing`

**Ma’nosi:** monitor Prometheus’ga ketma-ket 3 marta ulana olmadi. Oqibati [`gateway_metrics_firing`](#gateway_metrics_firing) bilan
bir xil: tezlik va lid xatolari kuzatilmayapti.

**Birinchi qadamlar:** `compose ps -a prometheus && compose logs --tail 30 prometheus`. Servis yo‘q bo‘lsa — `COMPOSE_PROFILES` da
`monitoring` qolmagan. Prometheus ataylab o‘chirilgan bo‘lsa — `MONITOR_PROMETHEUS_URL=` va `compose up -d monitor`.

**Kim:** server, ish vaqtida.

### Uptime, zaxira va disk ogohlantirishlari

Bularni monitor emas, alohida skriptlar shu kanalga yuboradi. O‘rnatish va sozlash — [BE-74](../BE-74-METRIKALAR.md); `wal_…` —
[BE-112](../BE-112-WAL-PITR.md) (sukutda o‘chiq, yoqilmaguncha kelmaydi).

| `status` | Ma’nosi | Birinchi qadamlar | Kim |
|---|---|---|---|
| `uptime_lead_firing`, `uptime_lead_resolved` | Lid qabuli **tashqaridan** ishlamayapti (zaxira serveridan tekshiriladi, 2 daqiqa) | `firing` ham kelganmi. Yo‘q bo‘lsa server yoki tunnel: SSH kiradimi, `compose ps -a`, `compose logs --tail 50 caddy cloudflared` | Server, darhol |
| `uptime_landing_firing`, `uptime_landing_resolved` | Sotuvchi sahifasi tashqaridan ochilmayapti | [4.7](#47-landing-tushdi). `uptime_lead_firing` ham kelgan bo‘lsa — avval server | Server, darhol |
| `backup_failed` | Zaxira olinmadi yoki zaxira serveriga yetmadi. `detail` dagi kod: 3 — `BACKUP_REMOTE` yo‘q, 4 — nusxa buzilgan | `df -h`; keyin `sh scripts/db-backup.sh` va xatosini o‘qing | Server, shu kuni |
| `backup_stale_firing`, `backup_stale_resolved` | 26 soatdan beri yangi zaxira yo‘q (`detail` boshida — qaysi server) | GitHub Actions → «Production database backup»; ishga tushmagan bo‘lsa — `sh scripts/db-backup.sh` | Server, shu kuni |
| `restore_test_failed` | Zaxira sinov bazasida tiklanmadi: aslida zaxira yo‘q deb hisoblang | `sh scripts/db-backup.sh`, keyin `sh scripts/db-restore-test.sh`; yana yiqilsa — xatosi bilan serverga | Server, shu kuni |
| `minio_backup_firing`, `minio_backup_resolved` | Fayllar (KYC, rasm, video, akt) nusxasi olinmadi. Tuzalguncha har yiqilishda keladi | `detail` dagi bosqich: «zaxira serveriga ulanish» — o‘sha server va SSH kaliti; «nusxalash» — `compose ps minio`, zaxira serverida `df -h`. Keyin `sh scripts/minio-backup.sh`. «N ta fayl, oldingi nusxada M ta» — fayllar yo‘qolgan bo‘lishi mumkin: **avval MinIO’ni tekshiring**, `--allow-shrink` ishlatmang | Server, shu kuni; fayllar kamaygan bo‘lsa — darhol va ega |
| `minio_backup_stale_firing`, `minio_backup_stale_resolved` | 26 soatdan beri fayllarning yangi nusxasi yo‘q (`detail` boshida — qaysi server) | `systemctl list-timers elchi-minio-backup.timer`, `journalctl -u elchi-minio-backup -n 50` | Server, shu kuni |
| `restore_drill_firing` | Oylik tiklash mashqi yiqildi yoki yopiq kalit qo‘yilmagan. Ishlab turgan tizimga ta’siri yo‘q | Zaxira serverida `/srv/elchi-backups/mashq/` dagi oxirgi hisobot; kalit yo‘q bo‘lsa — [BE-75](../BE-75-ZAXIRA.md#har-oy), «Har oy» | Server, shu hafta |
| `restore_drill_passed` | Oylik mashq o‘tdi | — | — |
| `wal_archive_firing`, `wal_archive_resolved` | 20 daqiqadan beri bazaning uzluksiz arxivi (WAL) zaxira serveriga yetmayapti. Baza **ishlayapti**, lekin hozir yo‘qolsa shu vaqtdan keyingi hamma yozuv yo‘qoladi | `detail` dagi sabab: «SSH» — zaxira serveri va kalit; «disk» — zaxira serverida `df -h`; «navbatga yozolmayapti» — `compose logs --tail 50 postgres`. Tuzatgach `sh scripts/wal-archive.sh ship` | Server, darhol: 1 soatga 40 daqiqa qolgan |
| `wal_stale_firing`, `wal_stale_resolved` | O‘sha holat, **zaxira serveridan** qaralganda | `wal_archive_firing` ham kelgan bo‘lsa — o‘sha. Kelmagan bo‘lsa prod server yoki taymer to‘xtagan: `systemctl list-timers 'elchi-wal*'` | Server, darhol |
| `wal_archive_failed` | Arxiv skripti umuman ishga tushmadi: env fayli o‘qilmaydi yoki disk to‘la. Soatiga bir marta keladi | `df -h`; `sh scripts/wal-archive.sh ship` va xatosini o‘qing | Server, darhol |
| `wal_gap_firing`, `wal_gap_resolved` | Arxivda uzilish: shu paytdan keyingi asosiy nusxagacha bo‘lgan vaqtga tiklab bo‘lmaydi | «diskda … MB joy qoldi» — avval diskni bo‘shating. Keyin yangi nusxa 10–25 daqiqada o‘zi olinadi: `journalctl -u elchi-wal-base -n 50` | Server, shu kuni |
| `wal_base_firing`, `wal_base_resolved` | 26 soatdan beri bazaning yangi asosiy nusxasi yo‘q: tiklash sekinlashadi | `journalctl -u elchi-wal-base -n 50`, keyin `sh scripts/wal-archive.sh base --force` | Server, shu kuni |
| `disk_firing`, `disk_resolved` | Disk 85% dan to‘lgan (`detail` boshida — qaysi server) | `df -h`, `docker system df`, `docker image prune -f` (`rollback-previous` tegi qoladi). `docker volume` ni **o‘chirmang** — baza shu yerda | Server, shu kuni |
| `uptime_report` | Oylik uptime hisoboti: maqsad (99.9%) bajarilgan | — | — |
| `uptime_report_below_target` | Oylik uptime 99.9% dan past yoki ma’lumot yetarli emas («ANIQLANMADI») | Hisobotdagi uzilishlar ro‘yxatini egaga yuborish | Navbatchi → Ega |

### Monitor logidagi boshqa holatlar

Bular kanalga bormaydi, faqat `compose logs monitor` da ko‘rinadi.

| `status` | Ma’nosi | Nima qilinadi |
|---|---|---|
| `healthy` | Hammasi joyida | — |
| `unhealthy` | Tekshiruv o‘tmadi (`failures` — ketma-ket nechanchi) | `firing` jadvali |
| `ops_unavailable` | `health/ops` bir marta o‘qilmadi | 3 marta bo‘lsa ogohlantirish keladi |
| `alert_delivered` | Kanal xabarni qabul qildi | — |
| `alert_failed` | Kanal xabarni **olmadi**; keyingi tekshiruvda qayta urinadi | `ALERT_WEBHOOK_URL` va adapterni tekshiring |
| `alert_unconfigured` | `ALERT_WEBHOOK_URL` bo‘sh: hech kimga xabar bormaydi | Sozlang, `compose up -d monitor` |
| `ops_unconfigured` | `MONITOR_OPS_TOKEN` bo‘sh: Elchi va lid navbati tekshirilmaydi | Sozlang, `compose up -d monitor` |

## 3. Monitor ko‘rmaydigan nosozliklar

Bular bo‘yicha kanalga xabar **kelmaydi**. Navbat boshida bir marta tekshiring.

| Nima | Qayerdan bilinadi | Qayerga |
|---|---|---|
| SMS ketmayapti | `notification-service` logi: `SMS kod yuborilmadi`, `SMS adapteri sozlanmagan`, `Eskiz kirishni rad etdi`, `SMS yetkazilmadi` | [4.2](#42-sms-ishlamaydi) |
| Telefoniya ishlamayapti | `lead-service` logi: `Qo‘ng‘iroq … boshlanmadi`, `natijasi noma’lum` | [4.3](#43-telefoniya-ishlamaydi--qolda-rejim) |
| Tasdiqlangan lid buyurtma bo‘lmayapti | `checkout-service` logi: `Lid …: buyurtma yaratilmadi` (5-urinishdan `"level":"error"`) | Server |
| Hodisa yuborilmayapti (outbox) | pastdagi so‘rov: `PENDING` o‘sib boradi yoki `FAILED` bor | `LEAD_OUTBOX_RELAY`, `ELCHI_OUTBOX_RELAY` `on` mi; keyin server |
| Kunlik Elchi tekshiruvi yiqildi | `finance-service` logi, 10:00: `Elchi tekshiruvi bajarilmadi` | Moliya qayta ishga tushiradi |
| Captcha provayderi javob bermayapti (faqat `CAPTCHA_PROVIDER=siteverify`) | `lead-service` logi: `captcha tekshirilmadi`, `captcha adapteri xatosi` | Ariza yo‘qolmaydi, tekshiruvga tushadi. Cho‘zilsa — `CAPTCHA_PROVIDER=off`, `compose up -d lead-service` |
| Telegram bot xabar yubormayapti | `notification-service` logi: `Telegram bot o‘chiq — yo‘q yoki noto‘g‘ri`, `webhooki ro‘yxatdan o‘tmadi`, `Telegram xabari …, urinish` | Kabinet xabari va SMS bunga bog‘liq emas. Navbat o‘zi 24 soatgacha qayta urinadi; server ish vaqtida ([BE-84](../BE-84-TELEGRAM-BOT.md)) |
| Shaxsiy ma’lumot niqoblanmadi (faqat yoqilgan bo‘lsa) | `checkout-service` 03:40, `lead-service` 04:10 logi: `Niqoblash jarayoni xato` | Keyingi kecha o‘zi davom etadi; ikki kecha ketma-ket bo‘lsa — server ([BE-127](../BE-127-PII-NIQOBLASH.md)) |
| Telefon raqamlar tekshiruvi yurmadi | `lead-service` logi, 04:40 dan: `Raqamlar tekshiruvi xato` | O‘sha kuni har soat o‘zi qayta urinadi |
| Tezlik va lid xatolari, tashqi uptime, zaxira yangiligi, disk — **serverda o‘rnatilmaguncha** | Kodda bor (BE-74), lekin Prometheus, zaxira serveridagi tekshiruv va cron’larni server mas’uli yoqadi. Yoqilganini undan so‘rang | [BE-74](../BE-74-METRIKALAR.md), 3- va 4-bo‘lim |
| Fayllar (MinIO) zaxirasi va oylik tiklash mashqi — **serverda o‘rnatilmaguncha** | Kodda bor (BE-75), kalit, zaxira serveri va taymerlarni server mas’uli yoqadi. O‘rnatilmagan bo‘lsa fayllar nusxasi **yo‘q** va xabar ham kelmaydi | [BE-75](../BE-75-ZAXIRA.md) |
| Bazaning uzluksiz arxivi (WAL) — **serverda yoqilmaguncha** | Kodda bor (BE-112), sukutda o‘chiq. Yoqilmagan bo‘lsa baza yo‘qolganda oxirgi kunlik zaxiradan keyingi hamma narsa (24 soatgacha) yo‘qoladi | [BE-112](../BE-112-WAL-PITR.md) |
| Sertifikat muddati tugashiga oz qoldi | Oldindan ogohlantirilmaydi; tugagach `uptime_lead_firing` keladi | Server |

```sh
sql <<'SQL'
SELECT 'checkout' AS sxema, status, count(*), min(created_at) FROM checkout.outbox_event WHERE status <> 'PROCESSED' GROUP BY 2
UNION ALL SELECT 'lead', status, count(*), min(created_at) FROM lead.outbox_event WHERE status <> 'PROCESSED' GROUP BY 2
UNION ALL SELECT 'finance', status, count(*), min(created_at) FROM finance.outbox_event WHERE status <> 'PROCESSED' GROUP BY 2
UNION ALL SELECT 'integration', status, count(*), min(created_at) FROM integration.outbox_event WHERE status <> 'PROCESSED' GROUP BY 2
UNION ALL SELECT 'inventory', status, count(*), min(created_at) FROM inventory.outbox_event WHERE status <> 'PROCESSED' GROUP BY 2
UNION ALL SELECT 'catalog', status, count(*), min(created_at) FROM catalog.outbox_event WHERE status <> 'PROCESSED' GROUP BY 2
UNION ALL SELECT 'identity', status, count(*), min(created_at) FROM identity.outbox_event WHERE status <> 'PROCESSED' GROUP BY 2;
SELECT id, ok, diff_abs_total, finished_at FROM finance.balance_check ORDER BY id DESC LIMIT 1;
SQL
```

## 4. Holatlar

### 4.1. Elchi API ishlamaydi

**Belgisi:** `elchi_errors_firing`; omborda yangi buyurtmaga posilka raqami yoki QR chiqmayapti. Buyurtma kam bo‘lsa
ogohlantirish kelmasligi mumkin: har buyurtma 5 daqiqada bir marta uriniladi, chegara esa 10 xato.

**Tizim o‘zi nima qiladi:** buyurtma `integration.parcel_request` da kutadi va 30 s, 1, 2, 4, keyin har 5 daqiqada qayta
urinadi — cheksiz. Elchi qaytsa, hammasi o‘zi ketadi. Elchi aniq rad etgani (400, 409, 422) yoki ma’lumoti to‘liq emasi (tuman
topilmadi) `FAILED` bo‘ladi, uni qo‘lda qayta yuborish kerak. Elchi bugungi qabulni yopgan bo‘lsa (`ORDER_INTAKE_CLOSED`),
buyurtma ochilish vaqtigacha `PENDING` da turadi — bu nosozlik emas.

```sh
sql <<'SQL'
SELECT operation, status, left(message, 120) AS message, count(*), max(at) FROM integration.elchi_api_error
 WHERE at > now() - interval '15 minutes' GROUP BY 1, 2, 3 ORDER BY 4 DESC LIMIT 10;
SELECT status, left(last_error, 120) AS xato, count(*), min(created_at) AS eng_eskisi, max(attempts) AS urinish
  FROM integration.parcel_request
 WHERE status IN ('PENDING', 'CANCEL_PENDING', 'FAILED') GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 20;
SQL
```

| Xato `status` | Kim tuzatadi |
|---|---|
| bo‘sh (ulanmadi, vaqt tugadi), 5xx | Elchi |
| 401, 403 | Server: `ELCHI_PARTNER_API_KEY`, keyin `compose up -d elchi-integration` |
| 400, 409, 422 | So‘rov ma’lumoti xato: admin `xato` matniga qarab buyurtmani tuzatadi. Hammasi birdan rad etilsa — dasturchi |

**Qo‘lda ish tartibi:**

1. Operatorlar ishlayveradi: lid tasdig‘i Elchi’ga bog‘liq emas.
2. Ombor yig‘ishni davom ettiradi, lekin posilka raqami yo‘q tovarni kuryerga **bermaydi**.
3. Elchi panelida buyurtmani **qo‘lda ochmang**: tizim keyin o‘zi ham yaratadi va posilka ikkita bo‘ladi.
4. 2 soatdan oshsa, nazoratchi bugungi yetkazish va’dasini operatorlarga aytadi [taklif].

**Tiklangach:** `PENDING` kamayishini kuzating. `FAILED` lar uchun admin buyurtma kartasida «Elchi’ga qayta yuborish»
(`POST /admin/orders/{id}/elchi/resend`), holati eskirgani uchun «Holatni so‘rash» (`…/elchi/refresh`). Moliya Elchi
tekshiruvini qo‘lda ishga tushiradi (`POST /admin/finance/reconciliation/elchi-check/run`).

### 4.2. SMS ishlamaydi

**Belgisi:** «kod kelmadi» degan murojaatlar; ogohlantirish **yo‘q**. Kod olmagan sotuvchi kabinetga kira olmaydi va
ro‘yxatdan o‘ta olmaydi, mijoz o‘z kabinetida buyurtmalarini ko‘ra olmaydi ([BE-107](../BE-107-MIJOZ-KABINETI.md)).

```sh
compose logs --since 15m notification-service | grep -iE 'SMS|eskiz'
sql <<'SQL'
SELECT channel, status, left(last_error, 80) AS xato, count(*) FROM notification.notification_delivery
 WHERE created_at > now() - interval '1 hour' GROUP BY 1, 2, 3 ORDER BY 4 DESC;
-- provayder qabul qilganlari, kirish kodi ham: SENT — holat kelmagan, UNDELIVERED — telefonga yetmagan (BE-71)
SELECT kind, status, provider_status, count(*) FROM notification.sms_message
 WHERE created_at > now() - interval '1 hour' GROUP BY 1, 2, 3 ORDER BY 4 DESC;
SQL
```

| Log yoki xato | Ma’nosi | Nima qilinadi |
|---|---|---|
| `Eskiz kirishni rad etdi (HTTP 4xx)` | Login yoki parol noto‘g‘ri, hisob yopilgan | Server: `ESKIZ_EMAIL`, `ESKIZ_PASSWORD`, keyin `compose up -d notification-service` |
| `eskiz HTTP 400: …` | Eskiz matn yoki raqamni rad etdi — darhol `FAILED` | Sababi matnda. Hamma SMS da bo‘lsa — matn shabloni yoki yuboruvchi nomi tasdiqlanmagan ([BE-71](../BE-71-SMS-ESKIZ.md)); hisobda pul tugagan bo‘lsa ham shunday kelishi mumkin — ega to‘ldiradi |
| `eskiz HTTP 5xx`, `eskiz: tarmoq xatosi` | Eskiz ishlamayapti | O‘zi qayta urinadi; cho‘zilsa — Eskizga yozing |
| `SMS yetkazilmadi (…): eskiz UNDELIV` | Provayder oldi, telefonga yetmadi | Bitta raqam — telefoni o‘chiq yoki operator to‘sgan. Ko‘p raqam — Eskizga yozing |
| `Eskiz callback’i tushunarsiz` | Eskiz holat shaklini o‘zgartirgan | SMS ketaveradi, faqat holat ko‘rinmaydi. Dasturchiga |
| `SMS_PROVIDER=eskiz: yo‘q yoki noto‘g‘ri — …` | Sozlama chala: **notification-service ko‘tarilmaydi** (`firing`) | Aytilgan qatorni tuzating. Hodisalar navbatda kutadi, yo‘qolmaydi |

**Tizim o‘zi nima qiladi:**

- Kirish kodi 15 s va 60 s dan keyin qayta yuboriladi, keyin yo‘qoladi. Foydalanuvchi yangi kod so‘raydi.
- Boshqa SMS 5 marta uriniladi (15 s, 60 s, 4, 8 daqiqa oraliq, jami ~15 daqiqa), keyin `FAILED`. O‘zi qayta ketmaydi.
- Eskiz tokeni (30 kun) o‘zi yangilanadi.
- Kabinet va panel xabarlari SMS ga bog‘liq emas.

**Qo‘lda ish tartibi:**

1. SMS ni **o‘chirmang** (`SMS_PROVIDER=stub`, `SMS_WEBHOOK_URL` ni izohga olish): SMS lar `SKIPPED` bo‘lib qayta
   urinilmaydi. Bo‘sh `SMS_WEBHOOK_URL=` qatori bilan esa hamma servis ishga tushmaydi.
2. Provayderga yozing: qachondan beri va qaysi HTTP xato (telefon raqami va matnsiz).
3. Mijozga xabarni operator qo‘ng‘iroqda aytadi.
4. Sayt buyurtmasi SMS havola bilan tasdiqlanayotgan bo‘lsa, `SITE_ORDER_CONFIRM_URL` ni bo‘shating va
   `compose up -d lead-service` — yangi arizalar operatorga tushadi.
5. Kodni og‘zaki berib bo‘lmaydi, u jurnalga yozilmaydi. Sotuvchilarga: «SMS vaqtincha ishlamayapti» [taklif].

**Tiklangach:** `FAILED` bo‘lgan buyurtma SMS larini admin buyurtma kartasidan qayta yuboradi
(`POST /admin/orders/{id}/sms/resend`). 4-qadamdagi sozlamani qaytaring. Provayder almashtirilsa — `SMS_PROVIDER` va uning
kalitlari, keyin `compose up -d notification-service`.

### 4.3. Telefoniya ishlamaydi — qo‘lda rejim

**Belgisi:** operatorlarda «Qo‘ng‘iroq» 502 `TELEPHONY_FAILED` beradi yoki qo‘ng‘iroq tugamay qolyapti; keyinroq
`lead_queue_firing`. «Javob bermadi», «band», «o‘chiq» natijalari 409 `CALL_REQUIRED` bilan rad etiladi: tizim ularni faqat
qo‘ng‘iroq holatidan oladi. Shuning uchun qo‘lda rejimga o‘tilmasa, operator lidni yopa olmaydi.

```sh
sql <<'SQL'
SELECT status, end_reason, left(failure, 80) AS sabab, count(*) FROM lead.call
 WHERE requested_at > now() - interval '30 minutes' GROUP BY 1, 2, 3;
SQL
```

**Qachon o‘tiladi:** provayder uzilishni tasdiqladi yoki 10 daqiqadan beri birorta qo‘ng‘iroq ulanmadi [taklif]. Qarorni
nazoratchi beradi, server bajaradi.

**O‘tish:**

1. Nazoratchi operatorlarga: ochiq qo‘ng‘iroqda «Tugatish» ni bosing, qo‘ng‘iroqsiz natija kiritmang.
2. `.env.production` da eski manzilni izohga oling va `TELEPHONY_API_URL=` ni bo‘sh qoldiring. `TELEPHONY_WEBHOOK_SECRET`
   ga tegmang — boshlangan qo‘ng‘iroqlarning yakuni shu bilan qabul qilinadi.
3. `compose up -d lead-service api-gateway` (`restart` emas).
4. Tekshiring:

   ```sh
   compose exec -T lead-service sh -c 'test -z "$TELEPHONY_API_URL" && echo "qo‘lda rejim"'
   ```

   Operator panelida «Qo‘ng‘iroq» tugmasi o‘chiq (`GET /operator/state` → `callEnabled: false`), «Javob bermadi» esa
   qabul qilinadi.

> **⚠️ Mijoz raqami.** Qo‘lda rejimning o‘zi faqat **natija kiritishni** ochadi. To‘liq raqam `OPERATOR_PHONE_REVEAL` ga
> bog‘liq ([BE-15](../BE-15-TELEFONIYA.md#vaqtincha-rejim-telefoniyasiz-toliq-raqam-be-139)):
>
> - `on` — operator o‘zi bron qilgan lidning raqamini kartada ko‘radi va o‘z telefonidan qo‘ng‘iroq qiladi; nazoratchi — o‘z
>   jamoasi bronlarinikini. MVP da (provayder ulanguncha) shunday ishlaydi — ega qarori, 2026-12-23. Har ko‘rish auditda.
> - `off` (sukut) — hammada `****4567`, o‘z telefonidan qo‘ng‘iroq qilib bo‘lmaydi. Lidlar navbatda kutadi, yo‘qolmaydi.
>
> Provayder ulangandan keyingi uzilishda yoqishni **ega tasdiqlaydi** [taklif]: `.env.production` da `OPERATOR_PHONE_REVEAL=on`,
> `compose up -d lead-service`; qaytishda yana `off`. Tekshirish:
> `compose exec -T lead-service sh -c 'echo "${OPERATOR_PHONE_REVEAL:-off}"'`. Bazadan raqam olib tarqatmang.

**Qilmang:** qo‘lda rejim uchun operator telefonini olib tashlamang ([BE-15](../BE-15-TELEFONIYA.md) dagi ikkinchi yo‘l).
Telefon yoki planshetdan ishlaydigan operator mobil raqamsiz yangi lid ololmaydi (409 `OPERATOR_MOBILE_MISSING`).

**Provayder ishlayapti, lekin mijozlar ko‘tarmayapti** — bu uzilish emas, raqam spam deb belgilangan bo‘lishi mumkin. Admin
raqamlar to‘plamini ko‘radi (`GET /admin/phone-numbers`): har raqamning javob foizi va holati shu yerda. Ishlatiladigan raqam
qolmasa ham qo‘ng‘iroq to‘xtamaydi — zaxira raqam yoki provayder tanlagani bilan ketadi ([BE-93](../BE-93-RAQAMLAR-TOPLAMI.md)).

**Qaytish:** `TELEPHONY_API_URL` ni tiklang, `OPERATOR_PHONE_REVEAL=off` qiling, `compose up -d lead-service api-gateway`, bitta sinov qo‘ng‘irog‘i qiling.
Qo‘lda rejimdagi qo‘ng‘iroqlar hisobotda ham, yozuvlarda ham bo‘lmaydi. Uzilish boshida boshlangan, yozuvi kelmaganlarini
nazoratchi `GET /calls?recording=MISSING` da ko‘radi.

### 4.4. DLQ o‘sdi

Qayta yuborish xatoni tuzatmaydi, faqat xabarni yana bir marta ishlatadi. **Avval sabab, keyin qayta yuborish.**

1. Qaysi navbat va nechta:

   ```sh
   queues | grep dlq | awk '$2 > 0'
   ```

2. Sababi — shu servis logida `DLQ ga` qatorida, hodisa nomi bilan:

   ```sh
   compose logs --since 24h <servis> | grep 'DLQ ga'
   ```

3. Xabarning o‘zi (ichida telefon, manzil yoki kod bo‘lishi mumkin; xabar joyida qoladi):

   ```sh
   compose exec -T rabbitmq sh -c 'rabbitmqadmin -q -u "$RABBITMQ_DEFAULT_USER" -p "$RABBITMQ_DEFAULT_PASS" \
     -f pretty_json get queue=<navbat>.dlq count=1 ackmode=ack_requeue_true'
   ```

4. Qayta yuborish xavfsizmi:

   | Navbat | Takror ishlansa | Qoida |
   |---|---|---|
   | `finance_queue_v2`, `lead_queue_v2`, `integration_queue_v2` | `eventId` bo‘yicha tashlanadi | Hammasini yuborish mumkin |
   | `notification_queue_v2` | `eventId` li xabar tashlanadi; eskilari SMS ni ikki marta yuborishi mumkin | Xabarni ko‘ring, avval `--limit 1` |
   | `checkout_queue_v2` | Tasdiqlangan buyurtma o‘zgarmaydi, lekin skript izohi `payment.paid` dan ogohlantiradi | Hodisa nomini ko‘ring; `payment.paid` bo‘lsa — server va moliya birga |
   | Qolgani | Skript kafolat bermaydi | Avval `--limit 1` |

5. Ko‘rish, bittasini sinash, keyin hammasi. `<navbat>` — `.dlq` siz, masalan `notification_queue_v2`:

   ```sh
   dlq_replay <navbat>                      # faqat sonini ko‘rsatadi
   dlq_replay <navbat> --limit 1 --apply    # eng eskisini qaytaradi
   sleep 40; queues | grep <navbat>         # .dlq yana oshmadimi, .retry 0 mi
   dlq_replay <navbat> --apply              # qolganini
   ```

   40 soniya shart: hodisa 10 s oraliq bilan 3 marta uriniladi, xato shundan keyingina DLQ ga qaytadi. Skript doim eng
   eskisidan boshlaydi, bittasini tanlab o‘tkazib yuborolmaydi. Boshidagi xabar eskirgan bo‘lsa (masalan, kechagi SMS) —
   to‘xtang, uni nima qilishni ega va server hal qiladi.

6. `dlq_resolved` kelishi kerak. Xabar yana DLQ ga qaytsa — sabab tuzatilmagan: to‘xtang, dasturchiga bering.

Xabarni o‘chirish (purge) — faqat ega va server birga qaror qilsa. O‘chgan xabar tiklanmaydi.

**Istisno — `search_queue_v2.dlq`.** Bu servis BE-138 da o‘chirilgan, navbati esa serverda qolishi mumkin. Qayta yubormang:
uni hech kim tinglamaydi. Server navbatni [BE-138](../BE-138-ESKI-KOD.md) («Deploy», 3-qadam) bo‘yicha o‘chiradi.

### 4.5. Kartaga to‘lov ishlamaydi

Gap sotuvchi puli haqida ([BE-32](../BE-32-KARTA-TOLOV.md)). **Belgisi:** moliya panelida «Kartaga o‘tmadi»,
«To‘lanmagan so‘rovlar» yoki «provayder natijasi zid»; so‘rovlar «Yuborilmoqda» da turib qolgan.

```sh
sql <<'SQL'
SELECT status, count(*), min(payout_sent_at) AS eng_eskisi FROM finance.withdrawal_request
 WHERE status IN ('REQUESTED', 'APPROVED', 'PAYING') GROUP BY 1;
SQL
compose logs --since 1h finance-service | grep -E 'So‘rov [0-9]+'
```

**Qo‘lda ish tartibi:**

1. **«Yuborilmoqda» (`PAYING`) ga ikkinchi marta pul o‘tkazmang** — pul ketgan bo‘lishi mumkin. Moliya provayder
   kabinetida tekshiradi va «Natijani kiritish» bilan yopadi. Provayder javob bermasa, bu yuborilganidan 1 soat o‘tgach
   mumkin.
2. Uzilish cho‘zilsa, server `PAYOUT_API_URL=` ni bo‘shatadi, `compose up -d finance-service api-gateway` qiladi va **qo‘llanganini
   tekshiradi**:

   ```sh
   compose exec -T finance-service sh -c 'test -z "$PAYOUT_API_URL" && echo "qo‘lda to‘lov"'
   ```

   Moliya faqat shu javobdan keyin «Tasdiqlandi» so‘rovlarni bankdan o‘tkazib, darhol «To‘landi» bosadi. Aks holda tizim o‘sha
   so‘rovni bir daqiqa ichida kartaga ham yuborishi mumkin.
3. `PAYOUT_SECRET_KEY` ni **almashtirmang**: ulangan kartalar ochilmay qoladi.

**Tiklangach:** avval qo‘lda to‘langan hamma so‘rov «To‘landi» bo‘lsin, keyin `PAYOUT_API_URL` ni qaytaring. Aks holda
tizim ularni yana yuboradi.

**Kim:** moliya; sozlama — server; ikki marta to‘lov gumoni — darhol ega.

### 4.6. Bazani tiklash

**Qachon:** ma’lumot buzilgan yoki o‘chgan. Servis yiqilgani yoki sekinligi — sabab emas. Oxirgi zaxiradan keyingi hamma
o‘zgarish yo‘qoladi (24 soatgacha). **Qarorni ega beradi, server bajaradi, moliya yonida turadi.**

**WAL arxivi yoqilgan bo‘lsa** (`sh scripts/wal-archive.sh status`) kunlik zaxira o‘rniga xatodan oldingi **daqiqaga** tiklang
([BE-112](../BE-112-WAL-PITR.md#tiklash)): yo‘qotish ~10 daqiqagacha kamayadi. U ham dump beradi — 1-qadamdagi `dump=` ga
`~/tiklash/elchi-pitr-<vaqt>.dump` ni qo‘ying, qolgan qadamlar o‘sha. Pastdagi «zaxira vaqti» — tiklangan payt.

Eski bazaga yozilmaydi: zaxira yangi bazaga tiklanadi, keyin `DB_NAME` almashtiriladi. **Eski bazani o‘chirmang** — u orqaga
qaytish yo‘li va zaxiradan keyingi buyurtma hamda to‘lovlarning yagona ro‘yxati.

1. `main` ga merge to‘xtatiladi: o‘rtada kelgan deploy hamma servisni ko‘tarib yuboradi. Zaxirani tanlang, `backups/` dan
   tashqariga nusxalang (2-qadamdagi skript 14 kundan eskilarini o‘chiradi) va tekshiring. Serverda yo‘q bo‘lsa — zaxira
   serveridan. U yerdagi nusxa shifrlangan (`….dump.age`), yopiq kalit Dilshod va egada: checksum’ini tekshirib,
   `age -d -i <kalit> <nusxa>.dump.age > <nusxa>.dump` bilan oching ([BE-75](../BE-75-ZAXIRA.md#haqiqiy-tiklash)). Ochilgan
   faylda `.sha256` bo‘lmaydi, pastdagi oxirgi qator kerak emas.

   ```sh
   ls -lt backups/*.dump | head
   umask 077; mkdir -p ~/tiklash && cp backups/elchi-marketplace-<vaqt>.dump* ~/tiklash/
   dump=~/tiklash/elchi-marketplace-<vaqt>.dump
   (cd ~/tiklash && sha256sum -c "$(basename "$dump").sha256")
   ```

2. Yozuvni to‘xtating. `postgres`, `rabbitmq`, `minio` ishlab turadi. Caddy ham to‘xtaydi — panel va API solishtirish
   tugaguncha tashqaridan yopiq bo‘ladi:

   ```sh
   APPS=$(compose config --services | grep -vE '^(postgres|rabbitmq|minio|redis|caddy|cloudflared)$')
   compose stop caddy $APPS
   sh scripts/db-backup.sh        # hozirgi holatdan ham nusxa
   ```

3. Yangi bazaga tiklang:

   ```sh
   new=elchi_marketplace_tiklash_1
   compose exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d postgres -v ON_ERROR_STOP=1 -c 'CREATE DATABASE $new'"
   compose exec -T postgres sh -c "pg_restore --exit-on-error --no-owner --no-acl -U \"\$POSTGRES_USER\" -d $new" < "$dump"
   ```

   Servis baza rollari yoqilgan bo‘lsa (`DB_USERNAME_<SXEMA>`, [BE-36](../BE-36-KOP-NUSXA.md)), ruxsatlar zaxirada yo‘q —
   ularni alohida berish kerak.

4. **Ishga tushirishdan oldin** nusxa oling (`cp -p .env.production .env.production.tiklashdan-oldin`) va o‘zgartiring:
   - `DB_NAME=elchi_marketplace_tiklash_1`;
   - `PAYOUT_API_URL=` — zaxiradan keyin ketgan to‘lovlar bazada yo‘q, tizim ularni **ikkinchi marta** yuborishi mumkin;
   - `LEAD_OUTBOX_RELAY=off`, `ELCHI_OUTBOX_RELAY=off` [taklif] — eski tasdiqdan yangi buyurtma ochilmasin;
   - `SMS_PROVIDER=stub` [taklif] — zaxirada navbatda turgan SMS lar mijozga ikkinchi marta ketmasin, ular
     `SKIPPED` bo‘ladi;
   - `TELEGRAM_BOT_TOKEN=` [taklif] — sotuvchi va optovikka eski xabarlar ikkinchi marta ketmasin.

   Bu sozlamalar hammasini to‘xtatmaydi: checkout hodisalari va Elchi posilka navbati bayroqsiz ishlaydi. RabbitMQ da ham eski
   bazaning xabarlari qolgan bo‘lishi mumkin. Shuning uchun nima kutayotganini oldin ko‘ring:

   ```sh
   queues | grep -v dlq | awk '$2 > 0'
   compose exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d $new -P pager=off" <<'SQL'
   SELECT event_type, count(*), min(created_at) FROM checkout.outbox_event WHERE status = 'PENDING' GROUP BY 1;
   SELECT status, count(*), min(created_at) FROM integration.parcel_request WHERE status IN ('PENDING', 'CANCEL_PENDING') GROUP BY 1;
   SELECT channel, status, count(*) FROM notification.notification_delivery WHERE status IN ('PENDING', 'RETRY') GROUP BY 1, 2;
   SELECT 'telegram' AS channel, status, count(*) FROM notification.telegram_delivery WHERE status = 'PENDING' GROUP BY 2;
   SQL
   ```

   Bo‘sh bo‘lmasa — davom etishdan oldin dasturchi ko‘radi.
5. Buyurtma raqamini oldinga suring [taklif]. Elchi posilkani `mp-order:<buyurtma raqami>` bo‘yicha taniydi: raqam
   takrorlansa, yangi buyurtmaga **eski posilka** qaytadi. Eski bazadagi eng katta raqamdan ancha katta son bering:

   ```sh
   compose exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d <eski baza> -Atc 'SELECT max(id) FROM checkout.sales_order'"
   compose exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d $new -c \
     \"SELECT setval(pg_get_serial_sequence('checkout.sales_order', 'id'), <son>)\""
   ```

   Eski baza o‘qilmasa — raqamni Elchi’dan so‘rang.
6. Caddy’siz ko‘taring va tekshiring (`postgres` konteyneri ham qayta yaraladi, ma’lumoti volume’da qoladi):

   ```sh
   compose up -d $APPS
   compose exec -T api-gateway node scripts/migrate.mjs show --dist      # «hammasi yurgizilgan»
   compose logs --tail 5 monitor                                         # healthy
   ```

7. Panel hali yopiq. Server **eski bazadan** zaxira vaqtidan keyingi ikki ro‘yxatni chiqaradi: to‘langan pul yechish
   so‘rovlari, yangi yoki o‘zgargan lid va buyurtmalar. Moliya to‘lovlarni provayder **va bank** yozuvi bilan solishtiradi.
   Farq bilan nima qilishni ega hal qiladi.
8. Panelni oching: `compose up -d caddy`. Hozircha 4-qadamdagi sozlamalar **o‘chiq turadi**.
   - Moliya zaxiradan keyin to‘langan, lekin yana «Tasdiqlandi» ko‘ringan so‘rovlarga «To‘landi» bosadi. Pul **o‘tkazmaydi**.
   - Zaxiradan keyin ochilib to‘langan so‘rov bazada umuman yo‘q, sotuvchi balansida o‘sha pul yana bor. Dasturchi
     tuzatmaguncha bu sotuvchilarga to‘lov yo‘q.
   - Nazoratchi ro‘yxatdagi lidlarni operatorlardan ushlab turadi: aks holda mijozga ikkinchi qo‘ng‘iroq va ikkinchi posilka
     ketadi.
9. Shaxsiy ma’lumotni niqoblash yoqilgan bo‘lsa, superadmin sozlamani tekshiradi (`GET /admin/settings/pii-retention`): u ham
   zaxira paytidagi holatga qaytgan. Zaxiradan keyin niqoblangan yozuvlar yana ochiq, ular keyingi kecha qayta niqoblanadi.
10. Shundan keyingina sozlamalarni nusxadan qaytaring: avval SMS, Telegram va relaylar, **`PAYOUT_API_URL` — eng oxirida**, moliya «hammasi
    yopildi» degach. Keyin `compose up -d`, DLQ tekshiruvi, merge ochiladi.

**Bekor qilish:** `cp -p .env.production.tiklashdan-oldin .env.production` va `compose up -d`. Faqat `DB_NAME` ni qaytarish
yetmaydi: relaylar `off` qolsa, tasdiqlangan lidlar jimgina buyurtma bo‘lmay qoladi. Yangi bazaga yozilgani yo‘qoladi.

Baza zaxirasida **yo‘q** narsalar: RabbitMQ xabarlari va MinIO fayllari (rasm, video, hujjat, qo‘ng‘iroq yozuvi nusxasi).
Fayllarning alohida nusxasi bor (o‘rnatilgan bo‘lsa), hammasi yoki bittasi tiklanadi —
[BE-75](../BE-75-ZAXIRA.md#haqiqiy-tiklash).

### 4.7. Landing tushdi

**Belgisi:** `firing`, `detail` — `sotuvchi sahifasi: …`; sotuvchilar «sahifa ochilmayapti» deydi. `MONITOR_LANDING_URL` bo‘sh
bo‘lsa monitor landingni **tekshirmaydi**. Landing Storefront reposida (`landing/`), alohida deploy bo‘ladi.

1. Boshqa qurilmadan bitta sahifani oching. Bittasi ochilmasa — admin uni to‘xtatganmi (Sotuvchi sahifalari ro‘yxati).
2. Hammasi ochilmasa, zanjirni tashqaridan ichkariga tekshiring:

   ```sh
   compose logs --tail 20 cloudflared                      # tunnel ulanganmi
   docker ps -a --filter network=marketplace_edge          # landing konteyneri ishlayaptimi
   docker logs --tail 50 <landing konteyneri>
   compose exec -T api-gateway node -e \
     "fetch('http://127.0.0.1:3000/api/v1/landing/<sahifa kodi>').then(r=>console.log(r.status))"   # API javobi
   ```

3. API 200, landing yo‘q — landing konteynerini o‘z compose katalogidan ko‘taring. API ham javob bermasa — `firing`
   bo‘limi. Tunnel uzilgan bo‘lsa — [C5](../C5-DOMEN-HTTPS-RUNBOOK.md).

**Qo‘lda ish tartibi:** landing yopiq paytda ariza qabul qilinmaydi va keyin tiklanmaydi, sotuvchi esa reklamaga pul
sarflayapti. 15 daqiqadan oshsa superadmin sotuvchilarga kabinet xabari yuboradi: «reklamani to‘xtatib turing» [taklif]
(`POST /admin/broadcast`). SMS bilan yuborilsa, 18:00–09:00 da 09:00 ga suriladi.

**Kim:** navbatchi → server; xabar — superadmin.

### 4.8. Orqaga qaytarish

**Qachon:** deploydan keyin `firing` keldi yoki asosiy oqim (lid, tasdiq, posilka) buzildi va 15 daqiqada tuzatib bo‘lmaydi
[taklif].

**Avval migratsiyaga qarang.** Eski kod yangi bazada ishlashi kerak. Buyruq dasturchi kompyuterida bajariladi (serverda git
yo‘q):

```sh
git diff --stat <eski commit> <yangi commit> -- ':(glob)apps/*/src/migrations/**'
```

- O‘zgarish yo‘q yoki faqat jadval va ustun **qo‘shilgan** — kodni qaytarish yetarli.
- Jadval yoki ustun **o‘chirilgan** (masalan, [BE-70](../BE-70-ESKI-KOD-TOZALASH.md), [BE-138](../BE-138-ESKI-KOD.md)) — kodni qaytarish yetmaydi. Yo xatoni
  oldinga tuzating, yo [4.6](#46-bazani-tiklash).

**A yo‘l — `git revert` (asosiy).** Xato merge uchun revert PR → `main` → CI o‘zi deploy qiladi. CI to‘liq yuradi, shuning uchun
tez emas.

**B yo‘l — oldingi image (tez).** Avval eski image borligini aniqlang:

```sh
docker images elchi-marketplace                 # rollback-previous tegi va sanasi
docker images --filter dangling=true            # teg yo‘q bo‘lsa: tegsiz qolgan eski image, sanasiga qarang
docker tag <IMAGE ID> elchi-marketplace:rollback-previous      # faqat teg yo‘q bo‘lsa
```

Keyin qaytaring:

```sh
docker tag elchi-marketplace:rollback-previous elchi-marketplace:latest
compose up -d --no-build
compose logs --tail 5 monitor
```

Deploy tegni o‘zi **qo‘ymaydi**. Zaxira va tiklash sinovidan keyin `docker image prune -f` tegsiz eski image’ni o‘chiradi —
undan keyin public smoke yiqilsa ham u yo‘q. Oldinroq yiqilgan deployda (readiness, zaxira) odatda hali joyida. Hech qayerda
yo‘q bo‘lsa — A yo‘l.

Shuning uchun **har deploydan oldin** teg qo‘yiladi. Yomon deploydan keyin bu buyruqni **ishlatmang** — u yaxshi image tegini
yomoni bilan almashtiradi:

```sh
docker tag elchi-marketplace:latest elchi-marketplace:rollback-previous
```

B yo‘lda `docker-compose.prod.yml` va `deploy/Caddyfile` yangi versiyada qoladi. B dan keyin baribir revert PR oching, aks holda
keyingi deploy xatoni qaytaradi.

O‘chiradigan migratsiyasi bor deploydan **oldin** qo‘lda zaxira oling (`sh scripts/db-backup.sh`): deploy o‘zi zaxirani
migratsiyadan keyin oladi.

Panel (Marketplace-FrontEnd) va landing (Storefront) alohida qaytariladi. API shartnomasi o‘zgargan bo‘lsa — birga. Yangi bazaga
o‘tishni qaytarish — [BE-40](../BE-40-ISHGA-TUSHIRISH.md), 6-bo‘lim.

**Kim:** server; qaror — server va ega.

## 5. Xodimlar paneliga keladigan ogohlantirishlar

Manba — `notification-service`. Kanalga emas, foydalanuvchi paneliga boradi, «Tur» — `type` maydoni. ✉ — sozlangan bo‘lsa
e-pochta va SMS ham. Shu rolda faol xodim bo‘lmasa, xabar hech kimga bormaydi (faqat log).

| Tur | Kimga | Qachon | Nima qilinadi |
|---|---|---|---|
| `cod_reconciliation_mismatch` ✉ | Moliya, nazoratchi | 09:00, kechagi Elchi o‘tkazmasi mos emas | Moliya → kunlik sverka; farqni izoh bilan yopish |
| `elchi_check_mismatch` ✉ | Moliya, nazoratchi | 10:00 (`ELCHI_STATUS_CHECK=on`), posilka holati yoki pulida yangi farq | Moliya → Elchi sverkasi |
| `elchi_status_conflict` ✉ | Moliya, nazoratchi | Elchi buyurtma holatiga zid xabar yubordi; buyurtma o‘zgarmaydi | Posilkani Elchi bilan aniqlash, pul va holatni qo‘lda tekshirish |
| `withdrawal_payout_failed` ✉ | Moliya | Pul kartaga o‘tmadi | Sababni o‘qish; pul sotuvchi balansida ([4.5](#45-kartaga-tolov-ishlamaydi)) |
| `withdrawal_payout_conflict` ✉ | Moliya | Provayder natijasi so‘rovga zid | Provayder kabinetida **darhol** tekshirish |
| `withdrawal_overdue` ✉ | Moliya | Har soat: 24 soatdan beri to‘lanmagan yoki 1 soat javobsiz | To‘lash yoki natijani kiritish |
| `fraud_fee_overdue` | Admin, superadmin | Ushlangan haq muddati o‘tdi | Firibgarlik markazida qaror |
| `problem_orders_daily` | Nazoratchi | 08:00, muammoli buyurtmalar bor | Nazoratchi → Muammoli buyurtmalar |
| `offer_out_of_stock` | Admin, superadmin, sotuvchi | Offer qoldig‘i 0 | Optovikdan postavka so‘rash |
| `lot_blocked` ✉ | Admin, superadmin | 08:00 yoki qabulda, muddatga 60 kundan kam | Optovikka qaytarish yoki hisobdan chiqarish |
| `lot_return_requested` | Admin, superadmin | Optovik partiyani qaytarib so‘radi | Ombor → Qaytarib olish so‘rovlari |
| `inbound_dispute_opened` | Admin, superadmin, ombor | Optovik qabul aktiga e’tiroz bildirdi | Qayta sanash, javob yozish |
| `wholesaler_change_requested` | Admin, superadmin | Bank hisobi yoki rekvizit o‘zgarishi so‘raldi | Optovikka **qo‘ng‘iroq qilib** tasdiqlash, keyin qaror |
| `call_review_quota_weekly` | Nazoratchi, admin | Hafta tugadi, ba’zi operatorlarga yetarli qo‘ng‘iroq bahosi yozilmagan | Nazoratchi → Qo‘ng‘iroq baholari ([BE-89](../BE-89-BAHOLASH-VARAQASI.md)) |
| `phone_number_alert` | Admin, superadmin | 04:40 dan: telefon raqam spam deb belgilandi, almashtirildi yoki almashtirilmadi (`LEAD_OUTBOX_RELAY=on`) | Xabarda ishlatiladigan raqamlar soni bor. Kam qolgan bo‘lsa — telefoniya provayderidan yangi raqam, keyin to‘plamga qo‘shish |
| `balance_check_mismatch` ✉ | Moliya, superadmin | 03:00, kechki balans tekshiruvida farq; kuniga bir marta | [`balance_check_firing`](#balance_check_firing) |
| `turnover_threshold` ✉ | Moliya, superadmin | 08:30, yillik platforma ulushi QQS chegarasining 80% iga yetdi; yiliga bir marta | Buxgalter bilan QQS ga o‘tishni kelishish ([BE-104](../BE-104-SOLIQ-HISOBOTI.md)) |
| `price_orange` ✉ | Superadmin | Admin zararli narxni tasdiqladi | Sababni ko‘rish |
| `elchi_forecast_failed` ✉ | Admin, superadmin | Kunlik prognoz 4 urinishda ham ketmadi | Prognozni Elchi’ga qo‘lda yuborish ([BE-101](../BE-101-ELCHI-PROGNOZ.md)) |

## 6. Bayroqlar

Nosozlikda navbatchi ko‘radigan yoki o‘zgartiradigan sozlamalar, `dev` holati bo‘yicha. O‘zgartirish — `.env.production`, keyin
`compose up -d <servis>`.

| Sozlama | Servis | O‘chiq yoki bo‘sh bo‘lsa |
|---|---|---|
| `LEAD_OUTBOX_RELAY` | lead-service | Tasdiqlangan lid buyurtmaga aylanmaydi, eslatma ketmaydi. **Prodda `on`** |
| `ELCHI_OUTBOX_RELAY` | elchi-integration | Posilka natijasi buyurtmaga yetmaydi. **Prodda `on`** |
| `ELCHI_STATUS_CHECK` | finance-service | Kunlik Elchi tekshiruvi yo‘q; qo‘lda ishlaydi |
| `ELCHI_FISCAL_RECEIPT` | elchi-integration | Chek ma’lumoti yuborilmaydi. `on` paytida Elchi chekni rad etsa, posilka chek ma’lumotisiz ketadi |
| `ELCHI_FORECAST_CHANNEL` | checkout-service | Prognoz saqlanadi, yuborilmaydi (sukut) |
| `TELEPHONY_API_URL` | lead-service, api-gateway | Qo‘lda rejim ([4.3](#43-telefoniya-ishlamaydi--qolda-rejim)) |
| `OPERATOR_PHONE_REVEAL` | lead-service | Operator to‘liq raqamni ko‘rmaydi (sukut). Telefoniyasiz MVP da `on`; `TELEPHONY_API_URL` berilgan bo‘lsa e’tiborsiz ([4.3](#43-telefoniya-ishlamaydi--qolda-rejim)) |
| `CALL_RECORDING_ENCRYPTION_KEY` | lead-service, api-gateway | Nizoli yozuv nusxasi olinmaydi. Almashtirilsa eski nusxalar ochilmaydi |
| `PAYOUT_API_URL` | finance-service, api-gateway | Kartaga avtomatik to‘lov yo‘q, moliya qo‘lda ([4.5](#45-kartaga-tolov-ishlamaydi)) |
| `SMS_PROVIDER` (`eskiz`, `webhook`, `stub`) | notification-service | `stub` — SMS ketmaydi, kirish kodi ham ([4.2](#42-sms-ishlamaydi)). Noma’lum qiymat yoki chala kalit bilan notification-service ko‘tarilmaydi ([BE-71](../BE-71-SMS-ESKIZ.md)) |
| `SMS_LOGIN` | identity-service | `off` — sotuvchi va optovik parol bilan kiradi, SMS kirish va ro‘yxat yopiq. Sukut `on`: SMS provayderisiz ular kira olmaydi ([BE-140](../BE-140-PAROL-BILAN-KIRISH.md)) |
| `SMS_WEBHOOK_URL` (faqat `#` bilan o‘chiriladi) | notification-service | `SMS_PROVIDER` berilmagan yoki `webhook` bo‘lsa — SMS ketmaydi |
| `ESKIZ_CALLBACK_URL`, `ESKIZ_CALLBACK_SECRET` | notification-service; sir api-gateway da ham | SMS ketadi, lekin yetgan-yetmagani bilinmaydi |
| `SMS_INBOUND_WEBHOOK_SECRET` | api-gateway | Mijozning STOP javobi qabul qilinmaydi (401) |
| `MARKETING_UNSUBSCRIBE_URL`, `MARKETING_UNSUBSCRIBE_SECRET` | lead-service | Obunadan chiqish havolasi yo‘q. Roziliksiz raqamga reklama baribir ketmaydi ([BE-108](../BE-108-MIJOZ-ROZILIGI.md)) |
| `ORDER_STATUS_URL`, `ORDER_STATUS_SECRET` | notification-service; sir lead-service da ham | Mijoz SMS lari buyurtma holati havolasisiz ketadi (sukut), holat sahifasi 404 ([BE-137](../BE-137-BUYURTMA-HOLATI.md)) |
| `CUSTOMER_MARKETING_SMS_ENABLED` | lead-service, notification-service | Takroriy xarid kampaniyasi SMS lari ketmaydi (sukut). lead-service dagi navbat saqlanadi, yoqilsa davom etadi; berib bo‘lingan SMS lar ketmaydi ([BE-109](../BE-109-TAKRORIY-KAMPANIYA.md)) |
| `REPEAT_OFFER_URL` | lead-service | Kampaniyani boshlab bo‘lmaydi |
| `no_answer_sms` (admin → lid qoidalari) | lead-service | Javob bermagan mijozga SMS yo‘q (sukut) |
| `SITE_ORDER_CONFIRM_URL` | lead-service | Sayt buyurtmasi SMS bilan emas, operator bilan tasdiqlanadi |
| `LANDING_REVALIDATE_URL` | api-gateway | To‘xtatilgan sahifa landingda 2 daqiqagacha ochiq ko‘rinadi |
| `LEAD_CAPI`, `LEAD_TIKTOK` | lead-service | Meta va TikTok hodisalari yuborilmaydi, navbatda yig‘iladi. Lid qabuliga ta’siri yo‘q |
| `LEAD_CAPI_TEST_EVENT_CODE`, `LEAD_TIKTOK_TEST_EVENT_CODE` | lead-service | **Prodda bo‘sh bo‘lsin**: aks holda hodisalar sinov sifatida ketadi |
| `CAPTCHA_PROVIDER` (`off` yoki `siteverify`) | lead-service | Shubhali ariza captcha’siz tekshiruvga tushadi (sukut). Yoqishdan oldin landing 428 ni qo‘llashi kerak ([BE-86](../BE-86-CAPTCHA.md)) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_URL`, `TELEGRAM_WEBHOOK_SECRET` | notification-service; kalit api-gateway da ham | Uchalasi to‘g‘ri bo‘lmasa faqat bot o‘chiq. Yoqishdan oldin Caddy BE-73 dagi `Caddyfile` bilan ishlayotgani tekshiriladi — u jurnalda kalitni yashiradi ([BE-84](../BE-84-TELEGRAM-BOT.md)) |
| `LOG_LEVEL` (`info`, vaqtincha `debug`) | hamma servis | `info` (sukut). Noma’lum qiymatda servislar ko‘tarilmaydi ([BE-73](../BE-73-LOGLAR.md)) |
| Shaxsiy ma’lumotni niqoblash (superadmin → sozlamalar) | lead-service, checkout-service | Hech narsa niqoblanmaydi (sukut). Yoqish **qaytarilmaydi**: oldin zaxira va yurist muddati ([BE-127](../BE-127-PII-NIQOBLASH.md)) |
| `ADMIN_2FA` (`on` yoki `off`, bo‘sh emas) | identity-service | `off` — admin faqat parol bilan kiradi |
| `SELF_EMPLOYED_SECRET_KEY` | api-gateway, finance-service | Sotuvchi arizasi 503. Almashtirilsa eski JShShIR ochilmaydi |
| `MONITOR_PROMETHEUS_URL` va `COMPOSE_PROFILES` da `monitoring` | monitor, prometheus | Tezlik va lid xatolari kuzatilmaydi (sukut), xabar ham kelmaydi ([BE-74](../BE-74-METRIKALAR.md)) |
| `WAL_ARCHIVE_MODE`, `WAL_ARCHIVE_TIMEOUT` | postgres | Bazaning uzluksiz arxivi yo‘q (sukut), faqat kunlik zaxira. O‘zgartirish **bazani qayta ishga tushiradi**; oldin `sh scripts/wal-archive.sh config` — xato qiymatda baza ko‘tarilmaydi ([BE-112](../BE-112-WAL-PITR.md)) |
| `REDIS_URL` | api-gateway, lead-service | Chegara har nusxada alohida (`rate_limit_redis_firing` ham kelmaydi) |

Sir (kalit, parol, token) almashtirish tartibi va oqibati — [BE-130](../BE-130-SIRLAR.md), 3-bo‘lim. **RabbitMQ parolida navbatdagi
xabarlar yo‘qolishi mumkin** — avval 3.5 ni o‘qing.

### Hali `dev` da yo‘q (ochiq PR lar, 2026-12-22)

Bular prodda **yo‘q**. Merge bo‘lgach shu qo‘llanma ham yangilanadi.

| PR | Nima qo‘shiladi | Bu qo‘llanmada nima o‘zgaradi |
|---|---|---|
| [#181](https://github.com/5E-TECH/marketplace/pull/181) BE-97 | Ogohlantirish `stock_count_discrepancy` | 5-bo‘limga bitta qator, omborga |

## 7. Mashqlar

| Mashq | Lokal (2026-12-22) | Prodda |
|---|---|---|
| **DLQ** (TC2) | O‘tdi. `identity-service` to‘xtatildi → 2 ta bildirishnoma hodisasi DLQ ga tushdi → servis ko‘tarildi → 4.4 bo‘yicha `--limit 1`, keyin qolgani qaytarildi → DLQ bo‘sh. Ogohlantirish zanjiri alohida xabar bilan: `dlq_firing` → qayta yuborish → `dlq_resolved` | Dilshod bilan, qilinmagan |
| **Telefoniya → qo‘lda rejim** (TC3) | O‘tdi. Provayder o‘chiq: qo‘ng‘iroq 502, «Javob bermadi» 409 → 4.3 bo‘yicha o‘tildi: `callEnabled: false`, «Javob bermadi» 200 → manzil qaytarildi: qo‘ng‘iroq 201 | Dilshod va nazoratchi bilan, qilinmagan |
| **Bazani tiklash** | O‘tdi: 4.6, 1–6-qadamlar va bekor qilish; panel yopiq qoldi, `readiness` 200. Bo‘sh bazada. Solishtirish (7–10-qadamlar) sinalmagan | [C4.6](../C4.6-RUNBOOK.md) TC2 |
| **Istalgan daqiqaga tiklash** (BE-112) | O‘tdi: 40 daqiqa oldingi vaqt va «server yo‘qoldi» (590 soniya yo‘qoldi). Dumpni prodga qo‘yish — 4.6 dagi mashq | Dilshod bilan, qilinmagan |
| **Oldingi image** | O‘tdi: 4.8, B yo‘l, teg oldindan qo‘yilgan holda | Dilshod bilan, qilinmagan |

**Test (staging) muhiti** ([BE-129](../BE-129-STAGING.md)) yoqilgan bo‘lsa, mashqlar avval o‘sha yerda o‘tkaziladi. Bitta
serverda ham u alohida: `/srv/marketplace-staging`, konteynerlar `elchi-staging-…`, buyruqlar faqat
`sh scripts/staging/compose.sh …` bilan. Undan ogohlantirish kelmaydi; `docker ps` dagi `elchi-staging-…` prod emas.

Mashqlar `dev` `b8ad117b` holatida o‘tkazilgan, ya’ni BE-84, 86, 93, 107, 111, 127 va 138 dan oldin. Lokal mashqda prod
compose fayli, haqiqiy PostgreSQL va RabbitMQ ishlatildi. MinIO, Elchi, telefoniya va ogohlantirish kanali — o‘rinbosar.

**Prodda DLQ mashqi:** DLQ da haqiqiy xabar bo‘lsa, 4.4 ni shu xabarda bajaring. Bo‘lmasa sun’iy xabar yaratmang, sinov
stendida o‘tkazing. **Prodda telefoniya mashqi:** lid kam vaqtda, nazoratchi ogohlantirilgan holda; 4.3 bo‘yicha o‘ting, bitta
sinov lidida «Javob bermadi» kiriting, qayting. Sana, kim va natija kartaga yoziladi.

## 8. Ma’lum kamchiliklar

2026-12-22 dagi mashqda topilgan, hali tuzatilmagan. Tuzatilganini shu yerdan o‘chiring.

| Kamchilik | Oqibati | Hozircha |
|---|---|---|
| `readiness` javobida yiqilgan servis nomi yo‘q | Qaysi servis ekanini `queues` bilan topish kerak | `firing` bo‘limi |
| Deploy `rollback-previous` tegini qo‘ymaydi | Muvaffaqiyatli deploydan keyin eski image yo‘qoladi, tez qaytarib bo‘lmaydi | Deploydan oldin qo‘lda, 4.8 |
| `firing` ochiq paytda DLQ tekshirilmaydi | DLQ ogohlantirishi kechikadi | `resolved` dan keyin qo‘lda |
| SMS, telefoniya, outbox va monitorning o‘zi kuzatilmaydi | Mijoz yoki operator birinchi bo‘lib biladi | 3-bo‘lim. Lid qabuli va landing zaxira serveridan tekshiriladi (`uptime_lead_firing`), o‘rnatilgan bo‘lsa |
| `minio/minio` image’i Docker Hub’da topilmadi (404) | Yangi serverda stack ko‘tarilmaydi | Mavjud serverda `docker image rm` qilmang; boshqa serverga `docker save` bilan ko‘chiriladi ([BE-75](../BE-75-ZAXIRA.md), 7-qadam) |

## 9. Boshqa hujjatlar

- [C4.6-RUNBOOK](../C4.6-RUNBOOK.md) — deploy, monitor sozlamasi, zaxira, 2FA, Swagger.
- [BE-73](../BE-73-LOGLAR.md) — log shakli, niqob, so‘rov ID si, markaziy qidiruv (Grafana) va saqlash muddati.
- [BE-74](../BE-74-METRIKALAR.md) — tezlik, tashqi uptime, balans, zaxira va disk ogohlantirishlari: o‘rnatish, chegaralar.
- [BE-75](../BE-75-ZAXIRA.md) — fayllar zaxirasi, shifrlash kaliti, oylik tiklash mashqi, fayllarni tiklash.
- [BE-112](../BE-112-WAL-PITR.md) — bazaning uzluksiz arxivi, istalgan daqiqaga tiklash, `wal_…` ogohlantirishlari.
- [BE-129](../BE-129-STAGING.md) — test (staging) muhiti: deploy, provayder stublari, kirish.
- [BE-40](../BE-40-ISHGA-TUSHIRISH.md) — ishga tushirish, toza baza, yangi bazadan qaytish.
- BE-02 — ishonchli navbatlar va DLQ. Alohida hujjati yo‘q: [EVENTS](../EVENTS.md) («Yetkazish qoidalari»),
  `scripts/rmq-dlq-replay.mjs` va `scripts/rmq-migrate-v2.mjs` boshidagi izohlar.
- [BE-15](../BE-15-TELEFONIYA.md) telefoniya · [BE-32](../BE-32-KARTA-TOLOV.md) kartaga to‘lov ·
  [BE-36](../BE-36-KOP-NUSXA.md) Redis va baza rollari · [BE-52](../BE-52-YOZUV-SAQLASH.md) qo‘ng‘iroq yozuvi ·
  [C5](../C5-DOMEN-HTTPS-RUNBOOK.md) domen va tunnel.

**Yangi ogohlantirish qo‘shsangiz** — shu faylda `### <nom>` bo‘limini oching («Ma’nosi», «Birinchi qadamlar», «Kim»).
`scripts/tests/navbatchi-runbook.test.mjs` buni CI da tekshiradi: `health-monitor.mjs` dagi nom qo‘llanmada bo‘lmasa yoki
qo‘llanmada eskirgan nom qolsa, test yiqiladi. Boshqa skriptlar nomlari — «Uptime, zaxira va disk» jadvalida.
