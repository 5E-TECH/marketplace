# BE-25 (FE-28): sotuvchi «Postback va API» — sinov postback, qator tafsiloti, qayta yuborish, filtrlar, kalit nomi

FE-28 taklifi (`Marketplace-FrontEnd`: `docs/api-taklif/fe-28-postback-api.md`) §1–§7. Frontend bu yo‘llarni mock bilan
ishlatyapti (`src/mocks/handlers/affiliateIntegrations.ts`), iste’molchi — `src/features/affiliateIntegrations/api/integrationsApi.ts`;
maydon nomlari va javob shakli shu kodga moslangan. `[taklif]` — ega tasdiqlashi kerak bo‘lgan qaror (Uzum Market’ga
yaqin variant tanlandi). Asos: BE-11 (sahifa sozlamasi), BE-14 (postback, SSRF), BE-31 (Meta CAPI), BE-43 (lid API kaliti).

**Qamrovda yo‘q:** CAPI qatorini qayta yuborish (taklif faqat postback uchun), har urinishning alohida so‘rovi va javobi
(taklif — oxirgi so‘rov va oxirgi javob).

## Model

Migratsiya: lead `1800000010310-postback-test-detail` (`PostbackTestDetail1800000010310`), `database.ts` ro‘yxati oxirida.

| Joy | Nima |
|---|---|
| `lead.postback_delivery.lead_id` | Endi NULL bo‘lishi mumkin — faqat `event = 'test'` (CHECK `chk_lead_postback_delivery_lead`). Unikal `(lead_id, event)` NULL larni to‘qnashtirmaydi — sinov qatorlari ko‘p bo‘la oladi |
| `postback_delivery.last_error` (500) | §4 xato matni (`capi_delivery.last_error` BE-31 dan beri bor) |
| `postback_delivery`, `capi_delivery`: `attempt_log` (JSONB, `[]`) | Urinishlar: `{number, at, responseCode, error}`, oxirgi 20 tasi. `number` «Qayta yuborish»dan keyin ham davom etadi (6, 7, …) |
| … `request` (JSONB, NULL) | Oxirgi yuborilgan so‘rov `{method, url, headers, body}`: postback — imzo sarlavhalari bilan, sir yo‘q; CAPI — `access_token` siz, mijoz IP si `***`. So‘rov yuborilmagan bo‘lsa NULL |
| … `response_body` (TEXT, NULL) | Oxirgi javobning boshi, 1 KB gacha (NUL belgisiz; CAPI da token `***`) |
| indeks `idx_lead_{postback,capi}_delivery_stream (stream_id, id)` | Sotuvchi jurnali va sinov cheklovi |
| `lead.stream.postback_secret_set_at`, `capi_token_set_at` | §7: sir/token saqlangan vaqt; o‘chirilsa NULL |
| `lead.affiliate_api_key`: `name` (60), `key_last4` (4), `throttled_day` (DATE), `throttled_count`, `last_throttled_at` | §6 |

Eski qatorlar to‘ldirilmaydi (backfill yo‘q): deploydan oldingi postback/CAPI qatorlarida tarix `[]`, `request` NULL;
eski kalitlarda `last4` NULL (to‘liq kalit bazada yo‘q — faqat xesh); eski sir/tokenda `…SetAt` NULL (FE «saqlangan»
deb yozadi).

## Yo‘llar va maydonlar (FE uchun)

Hammasi faqat `AFFILIATE`; sotuvchi ID si tokendan. Javob umumiy qobiqda (`{statusCode, message, data}`).

| Yo‘l | Javob (`data`) | Izoh |
|---|---|---|
| `POST /affiliate/streams/{id}/postback-test` | `AffiliatePostbackTestDto` = jurnal qatori + `url`, `responseBody` | **200**. §1: lidsiz `event: "test"`, `leadId: null`. `{status}` = `test`, `{lead_id}`, `{click_id}` bo‘sh, `{product_id}` va `{sub1}`…`{sub5}` — sahifa sozlamasidan. Birinchi urinish shu so‘rov ichida (umumiy muddat 10 s), o‘tmasa `PENDING` va odatdagi navbat (1, 2, 4, 8 daqiqa, jami 5). Sir bo‘lsa imzolanadi. 404 — sahifa yo‘q, o‘chirilgan yoki boshqa sotuvchiniki; 409 — `postbackUrl` saqlanmagan; 429 `RATE_LIMITED` — sahifaga daqiqasiga 5 / soatiga 30 dan ko‘p |
| `GET /affiliate/postbacks/{id}` | `AffiliateDeliveryDetailDto` `{attempts[], request \| null, response \| null}` | §2. `attempts[]`: `{number, at, responseCode, error}`. `request`: `{method: "GET", url, headers: {User-Agent, X-Elchi-Timestamp, X-Elchi-Signature}, body: null}` — imzo, sir emas. `response`: `{status, body}` — oxirgi urinish, 1 KB gacha. «O‘tkazib yuborildi» — `request: null`, `response: null`. Boshqa sotuvchining qatori, yo‘q yoki noto‘g‘ri ID — 404 |
| `GET /affiliate/capi-deliveries/{id}` | `AffiliateDeliveryDetailDto` | §2. `request`: `POST https://graph.facebook.com/{v}/{pixel}/events`, `Content-Type`, `body` — JSON (token yo‘q, `client_ip_address: "***"`, telefon faqat `ph` xeshi va faqat `LEAD_CAPI_SEND_PHONE=on` da). `response.body` — Meta javobi (token `***`). 404 — yuqoridagidek |
| `POST /affiliate/postbacks/{id}/retry` | `AffiliatePostbackDto` (`status: PENDING`, `attempts: 0`, `nextAttemptAt` — hozir, `lastError: null`) | **200**. §3: faqat 5 urinishdan keyin `FAILED`. Keyingi navbat aylanishida (≤ 30 s) yuboriladi, imzo yangi vaqt bilan, yana 5 urinish. 409: `SENT` yoki `PENDING`; `SKIPPED`; 5 dan kam urinishli `FAILED`; `test`; sahifada postback manzili o‘chirilgan. 404 — boshqa sotuvchiniki |
| `GET /affiliate/postbacks` | + `summary`, qatorda + `lastError` | §4–§5. Yangi ixtiyoriy parametrlar: `event` (`lead`, `confirmed`, `rejected`, `delivered`, `test`), `status` (`PENDING`, `SENT`, `FAILED`, `SKIPPED`), `from`, `to` (`YYYY-MM-DD`, `createdAt` ning Toshkent kuni, ikkala chet ham kiradi), `leadId`. `summary: {SENT, PENDING, FAILED}` — `status` filtrisiz, qolganlari bilan; `FAILED` ga `SKIPPED` ham kiradi. `leadId` endi `null` bo‘lishi mumkin (sinov) |
| `GET /affiliate/capi-deliveries` | + `summary` | §5. Xuddi shu parametrlar; `event` — `LEAD`, `PURCHASE` |
| `POST /affiliate/api-keys` `{name?}` | + `name`, `last4`, `throttledToday`, `lastThrottledAt` | §6. `name` — 60 belgigacha, chetdagi bo‘shliqlar olinadi, bo‘sh — `null`. Tanasiz so‘rov ham ishlaydi |
| `GET /affiliate/api-keys`, `DELETE /affiliate/api-keys/{id}` | + o‘sha 4 maydon | `last4` — kalitning oxirgi 4 belgisi (eski kalitda `null` → FE `prefix••••`). `throttledToday` — bugun (Toshkent kuni) 429 bilan rad etilganlar, yo‘q bo‘lsa `0` |
| `GET /affiliate/streams`, `PATCH /affiliate/streams/{id}` | + `postbackSecretSetAt`, `capiTokenSetAt` | §7. Sir/token yangidan saqlanganda — hozirgi vaqt; `""` bilan o‘chirilsa — `null`; boshqa maydon o‘zgarsa — o‘zgarmaydi |

**`status` (ekran holati)**: `SENT` — `deliveredAt` bor; `PENDING` — navbatda; `FAILED` — urinib, yetib bormagan
(`attempts > 0`); `SKIPPED` — so‘rov umuman yuborilmagan (`FAILED` va `attempts = 0`). Qatorning o‘zidagi `status`
avvalgidek `PENDING | SENT | FAILED` — `SKIPPED` ni FE `deliveryView` bilan chiqaradi.

**`lastError` matnlari** [taklif]: `HTTP 500`; `HTTP 302 (yo‘naltirish kuzatilmaydi)`; `Javob kelmadi (10 soniya)`;
`Domen topilmadi`; `Ichki/xususiy manzilga so'rov taqiqlangan (SSRF)`; `Ulanish rad etildi`; `Ulanish uzildi`;
`SSL sertifikati yaroqsiz`; `Tarmoq: …`; `Postback sirini ochib bo‘lmadi — sirni qayta saqlang`; «O‘tkazib yuborildi»
qatorida — `Sahifada postback manzili yo‘q — yuborilmadi` yoki `Lid topilmadi — yuborilmadi`. `SENT` qatorda doim `null`.

RPC (gateway → lead-service): `lead.postback.test`, `lead.postback.detail`, `lead.postback.retry`, `lead.capi.detail`;
`lead.postback.journal`, `lead.capi.journal` yangi filtrlarni oladi; `lead.api-key.create` — `name`. Yangi RabbitMQ
hodisasi yo‘q (`docs/EVENTS.md` o‘zgarmadi).

## SSRF (BE-14)

Sinov ham, navbat ham bitta `sendPostback` orqali: URL dagi host `assertSafeUrl` (literal ichki IP, `localhost`),
DNS javobidagi har manzil `safeLookup` da tekshiriladi va ulanish aynan tekshirilgan manzilga (DNS rebinding oralig‘i
yo‘q). Saqlashda (`PATCH`) `assertSafeUrlResolved` avvalgidek. Ichki manzilga so‘rov yuborilmaydi — urinish
hisoblanadi, `lastError` da SSRF matni, javob kodi `null`. Endi **butun so‘rov** (DNS, ulanish, javob) 10 s ichida —
avval faqat «jim turish» muddati edi, sekin tomchilatib javob beradigan treker navbatni ushlab turardi. Javob tanasidan
faqat 1 KB o‘qiladi.

## Qarorlar [taklif]

1. **Sinov cheklovi — sahifaga daqiqasiga 5, soatiga 30.** «Qayta sinash» darhol ishlaydi, lekin tugma trekerga so‘rov
   oqimiga aylanmaydi. Hisob bazadan (sahifa qatori `FOR UPDATE` bilan qulflanadi — bir vaqtda bosilgan ikki sinov
   chegarani birga aylanib o‘tolmaydi), lead-service nusxalari soniga bog‘liq emas.
2. **Sinov sinxron, 10 s.** Gateway faqat shu yo‘lda RPC ni 15 s kutadi (`sendRpc` ga ixtiyoriy `timeoutMs`, sukut
   o‘zgarmagan 10 s) — treker 10 s ustiga baza va RMQ.
3. **To‘xtatilgan (STOPPED) sahifada sinov mumkin** — treker sozlash sahifa ochiqligiga bog‘liq emas; o‘chirilgan
   sahifa — 404.
4. **Tarix qatorda (JSONB), oxirgi 20 urinish**, alohida jadval emas: taklif faqat urinishlar ro‘yxati va oxirgi
   so‘rov/javobni so‘raydi; 5 urinish × qayta yuborishlar uchun alohida jadval ortiqcha.
5. **«Qayta yuborish» faqat 5 urinishdan keyingi «Xato»** (karta talabi). Sir ochilmagan qator (1 urinish, `FAILED`)
   ham 409 — sotuvchi sirni qayta saqlagach keyingi hodisalar yetib boradi. `responseCode` (oxirgi ma’lum) qoladi,
   `lastError` tozalanadi, tarix saqlanadi.
6. **CAPI tafsilotida mijoz IP si yashiriladi** (`***`): «mijoz ma’lumoti sotuvchiga qaytmaydi» qoidasiga yaqin;
   User-Agent, `fbp`/`fbc`, `event_id` ko‘rinadi — sozlashga yetarli.
7. **`throttledToday` — Toshkent kuni**, yangi kunda 0; har 429 da bitta atomar UPDATE (qabul qilingan so‘rovdagi
   `last_used_at` yozuvidan og‘ir emas). Sanoq yozilmasa ham 429 javobi o‘zgarmaydi.
8. **Kalit nomi ixtiyoriy** (FE nomsiz kalitni «Nomsiz kalit» deydi); bo‘sh yoki faqat bo‘shliq — `null`.
9. **Eski qatorlarni to‘ldirmaslik**: `updated_at` dan «sir saqlangan sana» noto‘g‘ri bo‘lardi; eski postback URL ni
   hozirgi shablondan tiklash ham noto‘g‘ri bo‘lardi.

## Test serverda qo‘lda tekshirish

`API=https://<test-server>/api/v1`. Sotuvchi test hisobi (SMS kod bilan), bitta sahifasi bor; tashqi «so‘rovni ko‘rsatuvchi»
xizmat (masalan, webhook.site) manzili.

1. `PATCH $API/affiliate/streams/{id}` `{"postbackUrl":"https://webhook.site/<uuid>?s={status}&l={lead_id}&a={sub1}","postbackSecret":"pbs_…"}`
   → javobda `hasPostbackSecret: true`, `postbackSecretSetAt` — hozir.
2. `POST …/affiliate/streams/{id}/postback-test` → 200, `event: "test"`, `status: "SENT"`, `url` da `s=test&l=&a=<sub1>`;
   webhook.site da so‘rov `X-Elchi-Timestamp`, `X-Elchi-Signature` bilan.
3. Ketma-ket 6 marta bosish → 6-chisi 429. Boshqa sotuvchining sahifa ID si bilan — 404. `postbackUrl: null` saqlab
   sinov — 409.
4. `GET …/affiliate/postbacks?event=test` → sinov qatori, `summary`. `GET …/affiliate/postbacks/{qatorId}` →
   `attempts`, `request.headers` (sir yo‘q), `response.body`. Boshqa sotuvchi tokeni bilan — 404.
5. Postback manzilini xato beradigan manzilga almashtirib (`https://httpstat.us/503`), sinov → `PENDING`,
   `lastError: "HTTP 503"`, ~1 daqiqadan keyin jurnalda `attempts: 2`.
6. Haqiqiy lid: landing’dan ariza → jurnalda `lead`. Treker 5 marta xato bersa (~15 daqiqa) `FAILED`;
   `POST …/postbacks/{id}/retry` → `PENDING`, `attempts: 0`; manzil tuzatilgan bo‘lsa 30 s ichida `SENT`, tafsilotda
   urinishlar 6 ta. `SENT` qatorga retry — 409.
7. Filtrlar: `?status=SKIPPED`, `?from=…&to=…`, `?leadId=…` — FE «Bu filtr hozircha ishlamaydi» yozuvi yo‘qoladi.
8. CAPI yoqilgan sahifada (`LEAD_CAPI=on`, piksel va token) lid → `GET …/capi-deliveries/{id}`: `request.body` da
   `access_token` yo‘q, `client_ip_address: "***"`.
9. `POST …/affiliate/api-keys` `{"name":"Asosiy landing"}` → `name`, `last4` = kalitning oxirgi 4 belgisi. Kalit bilan
   daqiqasiga 60 dan ko‘p `POST /partner/leads` → 429; `GET …/api-keys` → `throttledToday > 0`.

## Deploy tartibi

1. lead migratsiyasi (`node scripts/migrate.mjs run lead-service` yoki `migrationsRun`). Ustun/indeks qo‘shish,
   `lead_id` NOT NULL ni olish va CHECK — eski kod bilan mos (eski kod har doim `lead_id` yozadi). Indekslar oddiy
   `CREATE INDEX` (jadvallar kichik; katta bo‘lsa — qisqa yozish qulfi).
2. **lead-service**, keyin **api-gateway**. Teskarisida yangi gateway yangi RPC larni eski lead-service’ga yuboradi
   (javob yo‘q — 504/5xx); jurnal filtrlari eski servisda e’tiborsiz qoladi. Yangi lead-service eski gateway bilan
   ishlaydi.
3. Orqaga qaytarish: `migrate.mjs revert lead-service` sinov qatorlarini (lidsiz) o‘chiradi va `lead_id` ni yana
   majburiy qiladi — avval lead-service’ni eski versiyaga qaytaring.
4. Yangi env yo‘q. Frontend o‘zgarishi shart emas (mock shakli bilan bir xil); `contract/openapi.json` ni yangilash va
   `pending-endpoints.json` dan 4 yo‘lni (`postback-test`, `postbacks/{}`, `capi-deliveries/{}`, `postbacks/{}/retry`)
   olib tashlash — FE ishi.

## Ega uchun ochiq savollar

1. Sinov cheklovi (sahifaga 5/daqiqa, 30/soat) mosmi?
2. Sinov qatorlari jurnalda abadiy qoladimi yoki N kundan keyin tozalansinmi? Treker javobi (1 KB) va so‘rov tarixini
   saqlash muddati kerakmi?
3. CAPI tafsilotida sotuvchiga telefon xeshi (`ph`) ko‘rinadi (faqat `LEAD_CAPI_SEND_PHONE=on` da). O‘zbekiston raqami
   xeshini tanlab tiklash oson — EQ-10 qarori bilan birga: xeshni ham yashirish kerakmi? Mijoz IP sini yashirish
   to‘g‘rimi?
4. «Qayta yuborish» sir ochilmagan (1 urinishli) `FAILED` qatorga ham ruxsat etilsinmi? CAPI qatori uchun ham kerakmi?
5. `lastError` matnlari (yuqoridagi ro‘yxat) — dizayn matnlari bilan mosmi, rus tilida ham kerakmi?
6. Admin sotuvchi kartasidagi postback/CAPI jurnali (FE-35 §6, BE-55) ham shu tafsilot va filtrlarni olsinmi?

## Testlar

- `apps/lead-service/src/affiliate-postback.integration.spec.ts` (PostgreSQL, 18 ta): sinov (makrolar, imzo, javob,
  navbat, cron lidsiz qatorni yetkazadi, xato matnlari), **SSRF** haqiqiy `sendPostback` bilan (bazada ichki manzilga
  o‘zgargan URL va ichki IP ga ochiladigan domen — mahalliy serverga so‘rov yetmaydi), cheklov (429), **boshqa
  sotuvchining sahifasi/qatori — 404** (sinov, tafsilot, retry, jurnal filtrlari), tafsilot (sir, token, telefon, IP
  javobda yo‘q), retry (yangi imzo vaqti, urinish raqami davomi, 409 holatlari), filtrlar va `summary`, kalit nomi /
  `last4` / 429 sanog‘i, sir va token sanasi, migratsiya down/up.
- `postback.service.spec.ts`: sinov makrolari, xato matnlari, haqiqiy HTTP (1 KB, sarlavhalar, umumiy muddat, kod
  kelib tana osilsa), SSRF (literal IP, `localhost`, `[::1]`, DNS orqali ichki IP).
- `delivery-journal.spec.ts`: urinish raqami va 20 ta chegara, 1 KB kesish, sarlavha nomlari, CAPI so‘rovi (token,
  IP, telefon).
- gateway: `lead-contract.spec.ts` (RPC yuklamalari, 15 s RPC kutishi, DTO tekshiruvi, javobda sir yo‘q),
  `route-roles.spec.ts` (4 yangi yo‘l faqat AFFILIATE; ADMIN/SUPERADMIN snapshoti o‘zgarmadi — ularga ochiq emas).
- Mavjud `lead.integration`, `capi.integration`, `lead-stats`, `variant-report`, `lead-fraud` integratsiya testlari
  migratsiya ro‘yxatiga yangi migratsiya qo‘shildi (entity yangi ustunlarni o‘qiydi).
