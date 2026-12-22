# BE-74: metrikalar va ogohlantirishlar (T8)

TZ: T8 «Tezlik» (`POST /leads` p95 300 ms, operator ekrani p95 1 s), «Ishonchlilik» (99.9%), «Pul» (har kecha tekshiruv,
farq 0), «Kuzatuv». Bajaruvchi (prod): Dilshod — bu PR serverda hech narsani o‘zi yoqmaydi. Parol, token va webhook manzili
bu faylga, repoga va Trello’ga yozilmaydi.

Hamma ogohlantirish bitta kanalga boradi — `ALERT_WEBHOOK_URL` (BE-26), payload bir xil:
`{service, status, detail, timestamp}`. `status` — pastdagi jadvallardagi nom.

## 1. Nima o‘lchanadi

| T8 maqsadi | Metrika | Qayerda | Ogohlantirish |
|---|---|---|---|
| `POST /leads` p95 ≤ 300 ms | `http_request_duration_seconds` | gateway `GET /api/v1/metrics` | `lead_p95` |
| Lid qabul xatosiz (5xx) [taklif] | o‘sha, `status="5xx"` | gateway | `lead_errors` |
| Operator ekrani p95 ≤ 1 s | o‘sha, 7 ta `/operator/*` marshruti (BE-37 dagi ekran) | gateway | `operator_p95` |
| Ishonchlilik 99.9% | har daqiqada tashqi tekshiruv jurnali | **zaxira serveri** | `uptime_lead`, `uptime_landing`, oylik hisobot |
| Pul: har kecha tekshiruv, farq 0 | `finance.balance_check` | `GET /api/v1/health/ops` → `balanceCheck` | `balance_check`, `balance_check_stale`; moliyaga panel xabari |
| Zaxira nusxa va tiklash | skript natijasi, oxirgi `.dump` yoshi | ikkala server | `backup_failed`, `backup_stale`, `restore_test_failed`; fayllar — `minio_backup`, `minio_backup_stale`, `restore_drill_*` ([BE-75](BE-75-ZAXIRA.md)) |
| Disk [taklif] | `df` | ikkala server | `disk` |

Lid navbati, Elchi API, DLQ, sverka va telefoniya — BE-26/BE-21/BE-15 da (`docs/C4.6-RUNBOOK.md`), bu yerda takrorlanmaydi.

**So‘rov davomiyligi.** Yorliqlar: `method`, `route` (shablon — `/api/v1/operator/leads/:id`, haqiqiy ID emas), `status`
(`2xx`…`5xx`, `aborted` — mijoz javobni kutmay uzgan). Topilmagan yo‘llar bitta `unmatched` qatorida. Vaqt guardlar va
RPC bilan birga — so‘rov gatewayga kelgandan javob yozilguncha; Cloudflare va mijoz tarmog‘i kirmaydi.

**`GET /api/v1/metrics`** — Prometheus formati, faqat `Authorization: Bearer <MONITOR_TOKEN>` bilan; aks holda 404
(`health/ops` kabi). Shartnomaga (OpenAPI) kirmaydi.

## 2. Ogohlantirishlar: ma’nosi va birinchi qadam

Qisqasi shu yerda; navbatchi uchun buyruqlari bilan — [NAVBATCHI](runbooks/NAVBATCHI.md), 2-bo‘lim.

`<nom>_firing` — buzildi (bir marta keladi), `<nom>_resolved` — me’yorga qaytdi. `backup_failed`, `restore_test_failed` va
`uptime_report*` — bir martalik, «hal bo‘ldi» si yo‘q. `balance_check` farq saqlansa har kechadan keyin yana keladi.

| Nom | Ma’nosi | Birinchi qadam |
|---|---|---|
| `lead_p95` | Lid qabulining 5% dan ko‘pi 300 ms dan sekin va bu kamida 5 daqiqa davom etyapti (bir daqiqalik sekinlik yonmaydi; 2 daqiqada bittadan ham kam lid bo‘lsa o‘lchanmaydi) | `docker stats` (CPU, xotira) va `compose logs --since 10m api-gateway lead-service`; oxirgi 1 soatda deploy bo‘lganmi; captcha yoqilgan bo‘lsa (BE-86) — provayderi sekin javob beryaptimi (3 s gacha kutiladi) |
| `lead_errors` | 5 daqiqada 3 va undan ko‘p lid 5xx bilan qaytdi — **lidlar yo‘qolyapti**. `uptime_lead` jim turishi mumkin: u faqat o‘qiydi | Shoshilinch. `compose logs --since 10m lead-service postgres`; diskda joy bormi (`df -h`) |
| `operator_p95` | Operator ekranining matndagi so‘rovi 1 s dan sekin | O‘sha; bitta marshrut bo‘lsa — lead-service dagi shu so‘rov, hammasi bo‘lsa — baza yoki RabbitMQ |
| `gateway_metrics` | Prometheus gatewaydan metrika ololmayapti — p95 ogohlantirishlari ishlamaydi | Gateway tirikmi (`/api/v1/health`); tirik bo‘lsa — `MONITOR_TOKEN` o‘zgarganmi (ikkala konteynerni qayta yarating) |
| `prometheus_unavailable` | Monitor Prometheus’ga ulanolmayapti — p95 kuzatilmayapti, savdoga ta’siri yo‘q | `compose ps prometheus`, `compose logs prometheus` |
| `uptime_lead` | Lid qabul **tashqaridan** ishlamayapti: mijozlar buyurtma qoldira olmayapti | Shoshilinch. Serverga SSH kiradimi: yo‘q — hosting; kirsa — `compose ps`, keyin Cloudflare Tunnel (`compose logs cloudflared`) |
| `uptime_landing` | Sotuvchi sahifasi tashqaridan ochilmayapti (reklama puli yonmoqda) | Storefront konteyneri va loglari; `uptime_lead` ham kelgan bo‘lsa — avval server |
| `balance_check` | Kechki tekshiruv farq topdi: hisob balansi yozuvlar yig‘indisiga teng emas | To‘lovlarni (yechish, optovik) **to‘xtatib turing**, moliyaga ayting; qaysi hisob — panel: Moliya → Hisoblar. Balansni qo‘lda SQL bilan tuzatmang |
| `balance_check_stale` | Tekshiruv 26 soatdan beri o‘tmagan yoki natijasi o‘qilmayapti — farq bo‘lsa ham bilinmaydi | `compose logs --since 26h finance-service`; servis 03:00 da ishlab turganmi |
| `backup_failed` | Zaxira olinmadi yoki zaxira serveriga yetmadi. Kod: 3 — `BACKUP_REMOTE` berilmagan, 4 — checksum mos emas, boshqasi — `pg_dump`, `scp` yoki disk | `sh scripts/db-backup.sh` ni qo‘lda ishga tushirib xatoni o‘qing; diskni tekshiring |
| `backup_stale` | 26 soatdan beri yangi `.dump` (zaxira serverida `.dump.age`) yo‘q — zaxira umuman ishga tushmagan (`backup_failed` ham kelmaydi) | GitHub → Actions → «Production database backup»; qo‘lda `sh scripts/db-backup.sh` |
| `restore_test_failed` | Zaxira bor, lekin tiklanmaydi — aslida zaxira yo‘q deb hisoblang | Yangi zaxira oling va sinovni takrorlang; yana yiqilsa — `pg_restore` xatosi bilan Dilshodga |
| `disk` | Disk 85% dan to‘lgan (qaysi server — matn boshida) | `df -h`, `docker system df`; `docker image prune -f`. `docker volume` ni o‘chirmang — baza shu yerda |
| `uptime_report_below_target` | Oylik uptime 99.9% dan past, ma’lumot yo‘q yoki qamrov 95% dan kam [taklif] | Hisobotdagi uzilishlar ro‘yxati; «ANIQLANMADI» — tekshiruvchi server o‘chib turgan (birinchi, to‘liq bo‘lmagan oyda ham shunday) |

Kechki farq haqida moliya (FINANCE) va superadminlarga panel xabari ham ketadi (e-pochta/SMS — umumiy sozlama bo‘yicha),
kuniga bir marta; matni Admin → Xabar shablonlari, `balance_check_mismatch`.

## 3. O‘rnatish: asosiy server (Dilshod)

1. Deploydan keyin `balance_check*` o‘zi ishlaydi — faqat `MONITOR_TOKEN`, `MONITOR_OPS_TOKEN` va `ALERT_WEBHOOK_URL`
   to‘ldirilgan bo‘lsin (BE-26). Zaxira skriptlari ham `ALERT_WEBHOOK_URL` ni `.env.production` dan oladi (hostda `curl`
   kerak).
2. p95 ogohlantirishlari (Prometheus; 12 daqiqalik sinovda ~40 MB xotira oldi, prodda ko‘proq bo‘ladi) — `.env.production`:

   ```dotenv
   COMPOSE_PROFILES=tunnel,monitoring
   MONITOR_PROMETHEUS_URL=http://prometheus:9090
   ```

   (`monitoring` bor profillar yoniga qo‘shiladi.)

   `compose up -d prometheus monitor`. Alertmanager kerak emas: yongan qoidalarni `monitor` o‘qib, webhookka yuboradi.
   Tekshirish: `compose exec prometheus wget -qO- http://localhost:9090/api/v1/targets` da `"health":"up"`.
   Qoida o‘zgargan deploydan keyin: `compose kill -s HUP prometheus` (`restart` emas — u ochiq ogohlantirishni yopib,
   5 daqiqadan keyin qayta yuboradi).
3. Disk va zaxira yangiligi — cron, har soatda:

   ```cron
   7 * * * * cd /srv/marketplace && sh scripts/ops-host-check.sh
   ```

   Zaxira 02:15 da; umuman ishga tushmasa xabar 05:07 da (oxirgi nusxa 26 soatdan eskirgach) — ertalabgacha. Xato bilan
   tugasa — `backup_failed` darhol.

## 4. O‘rnatish: zaxira serveri (Dilshod)

Asosiy server butunlay o‘chsa ham xabar shu yerdan ketadi. **Webhookni qabul qiluvchi (adapter, bot) asosiy serverda
turmasin** — aks holda xabar u bilan birga yo‘qoladi.

1. `/srv/elchi-monitor/scripts/` ga: `uptime-check.mjs`, `uptime-report.mjs`, `ops-notify.mjs`, `ops-alert.sh`,
   `ops-host-check.sh`. Paket o‘rnatilmaydi.
2. `/srv/elchi-monitor/.env` (`chmod 600`; qiymatlar **qo‘shtirnoqsiz va izohsiz** — `docker --env-file` ularni olib
   tashlamaydi):

   ```dotenv
   ALERT_WEBHOOK_URL=…
   UPTIME_LEAD_URL=https://<API domeni>/api/v1/landing/<doimiy sahifa kodi>
   UPTIME_LANDING_URL=https://<landing domeni>/<doimiy sahifa kodi>
   UPTIME_DATA_DIR=/data
   ```

   Lid qabul uchun `GET /landing/<kod>`: u `POST /leads` o‘tadigan yo‘lning o‘zidan (Cloudflare → gateway → RabbitMQ →
   lead-service → baza, katalog) o‘tadi, lekin lid yaratmaydi. Haqiqiy POST har daqiqada soxta lid yozardi; yashirin
   maydonli POST esa bazaga bormaydi — baza o‘chsa ham «ishlayapti» derdi. Sahifa kodi o‘chirilmaydigan (o‘zimizniki)
   bo‘lsin: sahifa o‘chirilsa 404 va soxta ogohlantirish; sotuvchi sahifasining har ochilishi klik statistikasiga ham
   tushishi mumkin.
3. Tekshiruv (doim ishlaydi, har 60 s; ketma-ket 2 xato — xabar [taklif]):

   ```sh
   mkdir -p /srv/elchi-monitor/data && chown 1000:1000 /srv/elchi-monitor/data
   docker run -d --name elchi-uptime --restart unless-stopped --user node \
     --env-file /srv/elchi-monitor/.env \
     -v /srv/elchi-monitor/scripts:/scripts:ro -v /srv/elchi-monitor/data:/data \
     node:22-alpine node /scripts/uptime-check.mjs
   docker logs elchi-uptime      # bo‘sh bo‘lishi kerak; manzil noto‘g‘ri bo‘lsa — shu yerda yoziladi
   # kanal ishlayaptimi — sinov xabari:
   APP_ENV_FILE=/srv/elchi-monitor/.env sh /srv/elchi-monitor/scripts/ops-alert.sh sinov 'zaxira serveridan sinov xabari'
   ```

4. Cron: oylik hisobot (o‘tgan oy, webhookka) va soatlik disk/zaxira. Oylik tiklash sinovi — BE-75 dagi to‘liq mashq
   (`restore-drill.sh`: baza, fayllar va butun tizim), uni systemd taymeri yurgizadi ([BE-75-ZAXIRA](BE-75-ZAXIRA.md),
   7-qadam). Oldin `db-restore-test.sh` qatori qo‘yilgan bo‘lsa — olib tashlang: nusxa endi shifrlangan.

   ```cron
   10 9 1 * * docker exec elchi-uptime node /scripts/uptime-report.mjs --send
   7 * * * *  APP_ENV_FILE=/srv/elchi-monitor/.env BACKUP_DIR=/srv/elchi-backups sh /srv/elchi-monitor/scripts/ops-host-check.sh
   # faqat systemd bo‘lmasa (taymer o‘rniga), root crontab:
   # 0 1 1 * * cd /srv/marketplace-restore && RESTORE_ENV_FILE=/etc/elchi-restore.env sh scripts/restore-drill.sh
   ```

   Server vaqti UTC bo‘lsa 09:10 → 14:10 Toshkent. Istalgan oy: `… uptime-report.mjs 2026-12`.

Hisobot namunasi:

```
Uptime hisoboti 2026-11 (Toshkent vaqti)
Lid qabul: 99.898% (maqsad 99.9% — BAJARILMADI); uzilish ~44 daqiqa, 2 marta; tekshiruvlar 43200, qamrov 100.000%
  2026-11-01 10:00 — ~40 daqiqa: HTTP 502
  2026-11-04 11:20 — ~4 daqiqa: HTTP 502
Sotuvchi sahifasi: 100.000% (maqsad 99.9% — bajarildi); uzilish ~0 daqiqa, 0 marta; tekshiruvlar 43200, qamrov 100.000%
```

99.9% — 30 kunda 43 daqiqa. «Qamrov» — tekshiruvchi serverning o‘zi qancha ishlagani; past bo‘lsa foizga ishonmang.
Zaxira serverining internetidagi uzilish ham «ishlamayapti» bo‘lib yoziladi — ikkala maqsad bir vaqtda yiqilgan bo‘lsa
avval shuni tekshiring.

## 5. Prodda tekshirish (karta TC lari)

| TC | Qanday |
|---|---|
| TC1 | Prodda sun’iy kechikish qo‘shilmaydi. Prometheus’da (`/api/v1/rules`) hamma qoida `"health":"ok"` va `route:http_request_duration_seconds:p95_5m` son qaytarayotganini ko‘ring; kechikish bilan sinov — sinov stendida |
| TC2 | Kelishilgan vaqtda `compose stop caddy` (tunnel bo‘lsa — `cloudflared`), 2–3 daqiqada `uptime_lead_firing`; `start` → `_resolved` |
| TC3 | Prodda balans buzilmaydi. `finance.balance_check` da oxirgi qator 03:00 dan va `ok = true` |
| TC4 | `.env.production` nusxasida `DB_NAME` ni noto‘g‘ri yozib: `APP_ENV_FILE=/srv/marketplace/.env.sinov sh scripts/db-backup.sh` → `backup_failed`; nusxani o‘chiring (ichida parollar bor) |
| TC5 | Bir necha kundan keyin joriy oy uchun `uptime-report.mjs <YYYY-MM>` |

## 6. Sozlamalar

| Env | Sukut | Qayerda |
|---|---|---|
| `MONITOR_PROMETHEUS_URL` | bo‘sh — p95 tekshirilmaydi | asosiy server, `monitor` |
| `UPTIME_LEAD_URL`, `UPTIME_LANDING_URL` | majburiy | zaxira serveri |
| `UPTIME_DATA_DIR` | `uptime-data` | zaxira serveri |
| `UPTIME_INTERVAL_MS`, `UPTIME_FAILURE_THRESHOLD` | 60000, 2 [taklif] | zaxira serveri |
| `OPS_DISK_PATHS`, `OPS_DISK_MAX_PERCENT` | `/` (zaxira yoki Docker alohida diskda bo‘lsa — bo‘sh joy bilan qo‘shing), 85 [taklif] | ikkala server, cron |
| `BACKUP_MAX_AGE_HOURS` | 26 [taklif] | ikkala server, cron |
| `OPS_STATE_DIR` | `~/.elchi-ops` | ikkala server, cron |

Qoidalar — `deploy/monitoring/alert-rules.yml`. Chegarani o‘zgartirsangiz u `HTTP_DURATION_BUCKETS`
(`apps/api-gateway/src/http-metrics/http-metrics.service.ts`) dagi qirralardan biri bo‘lsin. Tekshirish:
`docker run --rm --entrypoint promtool -v "$PWD/deploy/monitoring:/m:ro" prom/prometheus:v3.13.7 test rules /m/alert-rules.test.yml`.
