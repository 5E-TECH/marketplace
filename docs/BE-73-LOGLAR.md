# BE-73: markaziy loglar — niqob, so‘rov ID si, aylantirish, saqlash muddati

TZ: T8 «Kuzatuv», «Shaxsiy ma’lumot». Bog‘liq: BE-15 (yozuv havolasi), BE-26 (monitor), BE-74 (metrika), BE-76
(navbatchi qo‘llanmasi). Bajaruvchi (server): Dilshod — kod va konfiguratsiya shu yerda, serverda hech narsa
o‘rnatilmagan.

## Nima qilindi

| Qism | Qayerda |
|---|---|
| Umumiy logger: prod’da har qator bitta JSON (`time`, `level`, `service`, `requestId`, `context`, `msg`, `stack`, `data`), dev’da rangli matn | `libs/common/src/logging/app-logger.ts`, har servis `main.ts` da `appLogger('<servis>')` |
| Niqob (hamma qator loggerda o‘tadi) | `libs/common/src/logging/redact.ts`, `security/redact-url.ts` |
| So‘rov ID zanjiri: HTTP → RMQ → outbox → keyingi servis | `x-request-id` sarlavhasi: `RequestIdSerializer` (yuborish), `ReliableRmqServer` (qabul) |
| Har RMQ xabariga bitta qator: `RPC lead.create → ok (12ms)`, `Hodisa lead.confirmed → ok (30ms)` | `ReliableRmqServer` (kontekst `RMQ`) |
| Konteyner loglari aylantiriladi: 5 × 20 MB | `docker-compose.prod.yml` (`x-logging`) |
| Caddy jurnalida token, kalit va telefon yashirilgan | `deploy/Caddyfile` (`log_redacted`) |
| Yig‘uvchi namunasi: Alloy → Loki (30 kun) → Grafana. Prod compose’ga ulanmagan | `deploy/logging/` |

## Niqob qoidalari

| Nima | Logda |
|---|---|
| Telefon: `+998901234567`, `998…`, `+998 90 123-45-67`, `90 123 45 67`, `%2B998…`, boshqa davlat `+…` | `****4567` |
| SMS / 2FA kodi: `kod 305918`, `"code":"305918"`, SMS matni | `******` |
| Imzolangan havola: `/call-recordings/…`, `/signed-files/…`, `/exports/…`, `/marketing-consent/unsubscribe/…`; Eskiz callback siri: `/webhooks/sms/eskiz/…` | `…/[havola]` |
| So‘rov qatorida: `phone`, `q`, `search`, `name`, `token`, `key`, `signature`, `X-Amz-*` | `[yashirildi]` |
| `Authorization`, `Cookie`, `X-Api-Key`, parol, sir, JWT, Telegram bot tokeni, `elk_…` kaliti, URL dagi parol | `[yashirildi]` |
| 32 baytli bir martalik token (SMS tasdiq havolasi) | `[yashirildi]` |
| Karta raqami va JShShIR [taklif] | oxirgi 4 xona |
| Email [taklif] | `a***@domen.uz` |
| JSON ichidagi ism va manzil (`customerName`, `addressLine` …) [taklif] | `[yashirildi]` |
| Xato obyekti (TypeORM) | faqat nom, matn, stack, SQLSTATE; `parameters` va `detail` chiqmaydi |

**Ortiqcha niqob.** «kod»/`code` dan keyingi har 6 xonali son, 4/51–55 bilan boshlangan 16 xonali va 3–6 bilan
boshlangan 14 xonali son ham yashiriladi (kod, karta, JShShIR dan farqi yo‘q). Buyurtma, lid va summa odatda bunga
tushmaydi.

**Chegaralar.** Prefikssiz 9 xona (`901234567`) faqat maydon nomi bilan taniladi (`"phone":"901234567"`): oddiy matnda
u summa yoki ID dan farq qilmaydi. Ism oddiy gapda tanilmaydi. Shuning uchun birinchi to‘siq — kod: telefon, kod,
token log argumentiga berilmaydi. Buni `log-calls.spec.ts` tekshiradi (hamma `apps/` va `libs/` log chaqiruvlari,
AST bo‘yicha); kerak bo‘lsa `maskPhone(phone)`.

**Istisno.** SMS provayderi sozlanmagan va `NODE_ENV` production emas — kod logda ko‘rinadi (`[SMS stub] ****4567
(LOGIN): kod 305918`), usiz lokal muhitda kirib bo‘lmaydi. Prod’da u ham niqoblanadi.

## So‘rov ID si

- Gateway `X-Request-Id` ni qabul qiladi (128 belgigacha, `A-Za-z0-9._-`) yoki UUID beradi; javob sarlavhasida va xato
  javobidagi `requestId` da qaytadi. Mijoz shikoyatida shu ID so‘raladi.
- Outbox hodisasi keyinroq (cron, boshqa so‘rov) yuboriladi, shuning uchun ID hodisa bilan saqlanadi:
  `outbox_event.payload._requestId`. Navbatga yuborishda u sarlavhaga ko‘chadi — qabul qiluvchi hodisani avvalgi
  shaklida oladi. Migratsiya yo‘q; eski (ID siz) hodisalar ham ishlaydi.
- Qayta urinish, DLQ va `rmq-dlq-replay.mjs` ID ni saqlaydi.
- Cron o‘zi boshlagan ishda ID yo‘q; u yuborgan xabar qabul qiluvchida yangi ID oladi.

## Yangi env

| Nom | Kim | Sukut |
|---|---|---|
| `LOG_LEVEL` | hamma servis | prod — `info`, boshqa — `trace` |
| `LOG_FORMAT` | hamma servis | prod — `json`, boshqa — `text` |
| `GRAFANA_ADMIN_PASSWORD` | yig‘uvchi (Grafana) | yo‘q — Grafana ko‘tarilmaydi |
| `LOKI_URL` | yig‘uvchi (Alloy) | `http://loki:3100/loki/api/v1/push` (shu server) |

## Serverda qo‘llash (Dilshod)

Tartib muhim: avval deploy (niqob va aylantirish), keyin yig‘uvchi — eski, niqobsiz loglar markaziy omborga tushmasin.

**1. Deploy.** `logging` o‘zgargani uchun `up -d` **hamma** konteynerni qayta yaratadi — Postgres, RabbitMQ va MinIO
ham (volume’lar saqlanadi, bir necha o‘n soniya uzilish). Kam yuklangan vaqtda qiling. Eski konteynerlar bilan ularning
eski, niqobsiz loglari ham o‘chadi; kerak bo‘lsa oldin ko‘chirib oling (ichida telefonlar bor — yopiq joyga).

**RabbitMQ diqqat:** compose’da doimiy `hostname` yo‘q — qayta yaratilgan konteyner volume’dagi eski navbatlarni ko‘rmaydi va
bo‘sh boshlanadi. Deploydan oldin hamma navbat va DLQ 0 bo‘lsin: [BE-130](BE-130-SIRLAR.md) 3.5.

```sh
cd /srv/marketplace
# tekshiruv: har konteynerda 20m / 5
docker inspect --format '{{.Name}} {{index .HostConfig.LogConfig.Config "max-size"}} {{index .HostConfig.LogConfig.Config "max-file"}}' $(docker ps -q)
```

**2. Postgres.** U xatoda qatorning o‘zini yozadi: `DETAIL: Key (phone)=(+998…) already exists`, `Failing row contains
(…)`. Bu bizning loggerdan o‘tmaydi. Qayta ishga tushirish kerak emas, sozlama volume’da saqlanadi:

```sh
docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
ALTER SYSTEM SET log_error_verbosity = 'terse';
SELECT pg_reload_conf();
SQL
```

**3. Yig‘uvchi.** `.env.production` ga `GRAFANA_ADMIN_PASSWORD` (kamida 20 tasodifiy belgi), keyin:

```sh
docker compose --env-file .env.production -f deploy/logging/docker-compose.logs.yml up -d
docker compose --env-file .env.production -f deploy/logging/docker-compose.logs.yml ps
```

Alohida `elchi-logs` loyihasi: prod deploy uni to‘xtatmaydi ham, yangilamaydi ham. Xotira: uchalasi birga ~0,5–1 GB
[taxmin — serverda o‘lchang]. Xotira yetmasa Loki va Grafana boshqa serverda (O‘zbekistonda) turadi: u yerda
`up -d loki grafana`, prod’da `up -d alloy` va `LOKI_URL`. Loki’da parol yo‘q — orada faqat yopiq tarmoq (WireGuard).

**4. Kirish — faqat navbatchilar.** Port faqat `127.0.0.1:3300`; internetga ochilmaydi:

```sh
ssh -L 3300:127.0.0.1:3300 <server>   # keyin http://localhost:3300
```

Admin har navbatchiga alohida hisob ochadi (Administration → Users): qidirish uchun **Viewer** yetadi (tayyor «Elchi —
loglar» paneli), erkin LogQL uchun **Editor**. Navbatdan chiqqan odamning hisobi o‘chiriladi.

**5. Tekshiruv.**

| TC | Qanday |
|---|---|
| TC1 | Sinov lidi yuboring, javobdagi `X-Request-Id` ni panelda qidiring: `api-gateway`, `lead-service`; ochiq buyurtmali mijozda yoki tasdiqdan keyin `checkout-service` ham |
| TC2 | 1-qadamdagi `docker inspect` — har konteynerda `20m 5`; `du -sh /var/lib/docker/containers` vaqt o‘tib ham ~2,2 GB dan oshmaydi (prod 19 × 100 MB, profillar bilan; yig‘uvchi 3 × 100 MB; frontend va Storefront bunga kirmaydi — pastda «Qolgani») |
| TC3 | Grafana → Explore: `{service=~".+"} \|~ "998[0-9]{9}"` — bo‘sh |
| TC4 | `docker compose … logs caddy \| grep -E 'call-recordings/\|signed-files/'` — faqat `[yashirildi]` |
| TC5 | 31-kuni: panelda eng eski log 30 kundan oshmagan; `docker compose … logs loki` da compactor xatosi yo‘q |

## Qidiruv namunalari (LogQL)

```logql
{service=~".+"} | requestId="<ID>"                       # bitta so‘rov, hamma servis
{service="lead-service", level=~"error|fatal"}            # servis xatolari
{service="api-gateway"} |= "→ 5"                          # 5xx javoblar
{service="lead-service"} |= "RPC lead.create →"            # lid qabul
```

Grafana’siz: `docker compose --env-file .env.production -f docker-compose.prod.yml logs --no-log-prefix | grep '<ID>'`.

## Saqlash muddati

- Markaziy omborda 30 kun [taklif], EQ-35 javobigacha — `deploy/logging/loki.yaml` (`retention_period` va
  `max_query_lookback`, ikkalasi birga), keyin `restart loki`. O‘chirishni compactor qiladi: muddat tugagach ~2 soat ichida.
- Serverdagi konteyner fayllari hajm bo‘yicha aylanadi (vaqt bo‘yicha emas): kam yozadigan servis fayli 30 kundan
  eski bo‘lishi mumkin. Har deploy konteynerni qayta yaratadi va eski fayl o‘chadi.
- Audit va qonuniy jurnallar bu yerda emas — ular bazada (`activity_log`), o‘z muddati bilan.

## Caddy jurnali

`deploy/Caddyfile` da `(log_redacted)` snippeti ikkala saytda va **global `log`** da: backend javob bermasa (502) Caddy
so‘rov manzilini xato jurnaliga ham yozadi, u sayt blokidagi filtrdan o‘tmaydi (haqiqiy Caddy 2.10 da tekshirildi).

- `Authorization` va `Cookie` ni Caddy o‘zi yashiradi. `X-Api-Key`, `X-Monitor-Token`, `X-Session-Id` va webhook imzolari
  o‘chiriladi.
- BE-84 dagi Telegram webhook kaliti (`X-Telegram-Bot-Api-Secret-Token`) ham shu parchada — alohida o‘zgarish kerak emas.
- Yangi token yo‘li qo‘shilsa — uch joyda: `redact-url.ts` (`SIGNED`), `Caddyfile` (`log_redacted_url`) va `config.alloy`. Test
  (`caddyfile-log-redaction.test.mjs`, `log-retention-config.test.mjs`) farqni ushlaydi.

## Qolgani

- Frontend va Storefront o‘z compose’ida: `logging` bloki u yerda ham kerak (alohida repo). Ungacha ularning loglari
  aylantirilmaydi, Grafana’da `service="boshqa"`. Muqobil — serverda `/etc/docker/daemon.json` (`log-opts`) hamma yangi
  konteyner uchun.
- `cloudflared` xatoda so‘rov manzilini to‘liq yozishi mumkin; markaziy omborda Alloy yashiradi, serverdagi faylda qoladi.
