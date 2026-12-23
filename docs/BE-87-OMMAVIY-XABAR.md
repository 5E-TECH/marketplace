# BE-87 — Ommaviy xabar: sotuvchilar segmentiga yangi offer va aksiya (ADM-7)

TZ 6.10 ADM-7 (01:393); 8-bo‘lim «Qo‘ng‘iroq va SMS». Admin (SUPERADMIN) tanlangan sotuvchilar segmentiga yangi offer
yoki aksiya xabarini kabinet (tanlansa SMS) orqali yuboradi. Eski C6.8 `broadcast` qayta ishlatildi: auditoriya
`all/sellers/buyers` o‘rniga sotuvchilar (AFFILIATE) segmenti. `[taklif]` — TZ da aniq yozilmagan, Claude tanlagan
qaror (ega tasdiqlashi kerak).

## Qayerda

| Servis | Nima |
|---|---|
| api-gateway | `AdminNotificationsController` — `POST /admin/broadcast/preview`, `POST /admin/broadcast` (SUPERADMIN), `GET /admin/broadcasts` (ADMIN, SUPERADMIN). Yo‘llar va rollar o‘zgarmadi; yuborish auditga segment va offer bilan yoziladi |
| notification-service | `BroadcastService` (preview → token → send, fonda yuborish), `SellerSegmentService` (segmentni yig‘ish), `sms-quiet-hours.ts`; migratsiya `1800000008700-broadcast-segment.ts` |
| lead-service | `SellerSegmentService` — RPC `lead.segment.affiliates`: faollik, kategoriya sahifalari, sifat |
| catalog-service | `CategoryService.segmentProductIds` — RPC `catalog.segment.category-products` |
| identity-service | `BroadcastRecipientsService` — RPC `identity.broadcast.segment` (yakuniy ro‘yxat) va `identity.broadcast.contacts` (yuborish paytidagi aloqa). Eski `identity.broadcast.count/recipients` olib tashlandi |
| libs/common | `admin-notification.dto.ts` — `SellerSegmentDto`, `SELLER_SEGMENT_RPC`, natija DTO lari |

## Segment [taklif]

Asos — faol, bloklanmagan, o‘chirilmagan AFFILIATE. Berilgan har shart VA bilan; bo‘sh segment — hamma shunday sotuvchi.

| Maydon | Ma’no | Qaysi servis |
|---|---|---|
| `activeDays` (1..90) | Oxirgi N×24 soatda kamida bitta lidi bor (lid holatidan qat’i nazar; sotuvchisiz sayt lidi hisobga kirmaydi) | lead (`lead.lead.created_at`) |
| `categoryId` | Shu kategoriya yoki uning ichki (har chuqurlikdagi, o‘chirilmagan) kategoriyalaridagi offerga **o‘chirilmagan sahifasi** bor | catalog (mahsulotlar) → lead (`lead.stream`) |
| `quality` | `OK` / `LOW` / `NOT_RATED` — admin «Sotuvchilar» (BE-55 `sellerQuality`) bilan bir xil, oxirgi 30 Toshkent kuni ko‘rsatkichi. `NOT_RATED` — lidi kam yoki umuman faoliyati yo‘qlar ham | lead (`PlatformStatsService.platform`) |
| `registeredFrom`, `registeredTo` | Ro‘yxatdan o‘tgan sana, Toshkent kuni (ikki chegara ham kiradi) | identity (`users.created_at`) |

Yig‘ish (notification `SellerSegmentService.resolve`): kategoriya bo‘lsa — catalog dan mahsulotlar; lid shartlari bo‘lsa —
lead dan `{ include, exclude }`; oxirida identity yakuniy id ro‘yxatini beradi. Bir xabarga 50 000 tagacha sotuvchi
[taklif] — oshsa 400.

## Oqim

1. **Preview** — segment, `offerId`, kanallar, sarlavha va matn tekshiriladi; segmentdagi sotuvchilar soni
   (`recipientsCount`) va `previewToken` qaytadi. Offer sotuvchilarga ochiq bo‘lmasa (yo‘q, `cpaAvailable=false`,
   sotuvdan olingan) — 400; kategoriya yo‘q — 404. SMS tanlangan va hozir 18:00–09:00 bo‘lsa — `smsDeferredUntil`;
   `smsAvailable` — SMS provayderi (`SMS_PROVIDER`, BE-71) sozlanganmi.
2. **Send** — tokensiz yoki noto‘g‘ri shakl — 400. Token xabar, segment, offer va sotuvchilar sonidan hisoblanadi:
   biror narsa o‘zgarsa (masalan segmentga yangi lidli sotuvchi qo‘shildi) — 409, admin qayta ko‘rib chiqadi. Bir xil
   token ikkinchi marta — o‘sha xabar (`idempotent: true`), bir vaqtda ikki bosish ham bitta xabar.
3. Xabar va qabul qiluvchilar (`broadcast_recipient`, PK `(broadcast_id, user_id)`) bitta tranzaksiyada yoziladi —
   segment keyin o‘zgarsa ham aynan ko‘rib chiqilgan sotuvchilarga boradi.
4. **Fonda yuborish** — 50 tadan, `user_id` tartibida, kursor bilan. Har bo‘lakda identity dan aloqa olinadi: shu
   orada bloklangan/o‘chirilgan sotuvchiga yuborilmaydi (`sentCount` ga kirmaydi). Har sotuvchiga xabar
   `NotificationService.createOnce` bilan — `processOnce`, consumer `notification.broadcast`, `eventId`
   `broadcast:<xabar id>:<sotuvchi id>`: uzilgan bo‘lak qayta ishlansa ikkinchi xabar yaratilmaydi. Identity javob
   bermasa — `SENDING` da qoladi, cron (har daqiqa, 2 daqiqa yangilanmagan) to‘xtagan joydan davom ettiradi; 5 ketma-ket
   xatodan keyin `FAILED`.
5. BE-87 dan oldin navbatda qolgan eski (`segment` siz) xabar davom ettirilmaydi — `FAILED`, sababi `lastError` da.

## Kanallar

- **Kabinet** — doim, darhol (sotuvchining `GET /notifications` ro‘yxati). Xabar `type: "broadcast"`, `data`:
  `{ broadcastId, offerId, offerName, action: "CREATE_STREAM" }` (offersiz — `{ broadcastId }`). FE `action` bo‘yicha
  «Sahifa yaratish» tugmasini chiqaradi → `POST /affiliate/streams { offerId }` (BE-11). Mijoz ma’lumoti (telefon,
  manzil, lid) xabarga yozilmaydi.
- **SMS** — ixtiyoriy (pulli). Mavjud SMS adapteri (`SMS_PROVIDER`, BE-71); sozlanmagan bo‘lsa yetkazish `SKIPPED` — kabinet
  xabari baribir ketadi. **18:00–09:00 (Toshkent)** da SMS yuborilmaydi: rad etilmaydi, ertasi (yarim tundan keyin —
  shu kuni) **09:00 ga suriladi** [taklif] (yetkazish `PENDING`, `next_retry_at` = 09:00, urinish sanalmaydi; qayta
  urinish ishi 09:00 da yuboradi). Qoida faqat ommaviy xabar turiga (`SMS_QUIET_TYPES`) — tranzaksion SMS (kod,
  buyurtma, to‘lov) kechasi ham ketadi. Kunduzgi xato SMS qayta urinishi ham kechasi ketmaydi.
- **E-pochta** — avvalgidek ixtiyoriy (C6.8).
- **Telegram** — yo‘q: BE-84 da ommaviy xabar qo‘shilmadi [taklif], kerak bo‘lsa alohida karta.

## Hodisalar va outbox (BE-68)

Servislararo hodisa yo‘q: gateway → notification RPC, qabul qiluvchilar notification-service bazasida, segment RPC
bilan olinadi — outbox kerak emas. Har sotuvchiga bir martalik kafolat `processOnce` (`notification.processed_event`)
va `broadcast_recipient` PK bilan. `docs/EVENTS.md` «Istisnolar» ga yozildi.

## Migratsiya

`apps/notification-service/src/migrations/1800000008700-broadcast-segment.ts` (`BroadcastSegment1800000008700`):
`broadcast.segment` (jsonb), `broadcast.offer_id`, `broadcast.offer_name`; yangi `broadcast_recipient` jadvali.
`down` — teskari. Boshqa servislarda migratsiya yo‘q.

## Testlar

| Talab | Test |
|---|---|
| TC1, «Segment soni preview da» | `notification…/broadcast.integration.spec.ts` (preview soni = segment, xabar aynan ularga); `lead…/seller-segment.integration.spec.ts` (7/30 kun, N×24 soat chegarasi) |
| Segment filtri | lead (faollik, kategoriya sahifasi, sifat, VA), catalog `category-segment.integration.spec.ts` (ichki kategoriyalar, o‘chirilganlar), identity `broadcast-recipients.integration.spec.ts` (rol, blok, sana chegarasi, ids/excludeIds), notification `seller-segment.service.spec.ts` |
| TC2, «Bir xabar ikki marta ketmaydi» | bir token ketma-ket va bir vaqtda; uzilgan bo‘lak qayta ishlansa ham bitta xabar (`processed_event` 120 ta), `broadcast_recipient` PK |
| preview’siz / eski token | tokensiz va noto‘g‘ri shakl — 400; segment soni yoki matn o‘zgargan — 409 |
| TC3, 18:00–09:00 SMS | 19:00 da — SMS `PENDING` ertasi 09:00, kabinet xabari darhol; 09:00 da qayta urinish yuboradi; kunduzi darhol; `sms-quiet-hours.spec.ts` chegaralar |
| Mijoz ma’lumoti yo‘q | kabinet xabari `data` aniq `{ broadcastId, offerId, offerName, action }` |

## Test serverda qo‘lda tekshirish

1. SUPERADMIN token. `POST /admin/broadcast/preview` `{ "segment": { "activeDays": 7 }, "title": "Yangi offer",
   "body": "…", "offerId": "<ochiq offer>" }` → `recipientsCount` = oxirgi 7 kunda lidi bor faol sotuvchilar
   (bazada: `SELECT count(DISTINCT affiliate_id) FROM lead.lead WHERE created_at >= now() - interval '7 days'` — faol,
   bloklanmaganlar bilan solishtiring) (TC1).
2. `POST /admin/broadcast` shu tana + `previewToken` → 202; yana bir marta → `idempotent: true`, xabar bitta (TC2).
   Sotuvchi kabinetida (`GET /notifications`) xabar bitta, `data.action = CREATE_STREAM`.
3. Tokensiz → 400; preview’dan keyin matnni o‘zgartirib eski token bilan → 409.
4. Toshkent bo‘yicha 18:00 dan keyin `"channels": ["sms"]` bilan preview → `smsDeferredUntil` ertasi 09:00; yuborgach
   `notification.notification_delivery` da SMS `PENDING`, `next_retry_at` = 09:00 (+05), kabinet xabari darhol (TC3).

## Ochiq savollar

- Segment ro‘yxati va ma’nolari [taklif] — ega tasdiqlashi kerak (ayniqsa «kategoriya» = shu kategoriyadagi offerga
  sahifasi bor sotuvchilar; «sifat» oxirgi 30 kun).
- 18:00–09:00 da SMS — 09:00 ga surish tanlandi (rad etish emas), TC3 ga mos.
- SMS matnida havola yo‘q — sotuvchi kabineti manzili konfiguratsiyada yo‘q; SMS = sarlavha + matn.
- Eski token (segment soni yoki matn o‘zgargan) — mavjud C6.8 shartnomasi bo‘yicha 409 (400 — faqat tokensiz yoki
  noto‘g‘ri shakl).
