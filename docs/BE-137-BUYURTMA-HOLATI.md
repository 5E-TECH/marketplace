# BE-137 — Asosiy sayt: tokenli buyurtma holati (SF-18) va ochiq shikoyat formasi (SF-19)

Trello: https://trello.com/c/4qNLgkJQ · Bog‘liq: BE-107 (mijoz kabineti), BE-67 (shikoyatlar), BE-24/BE-126 (mijoz SMS lari),
BE-86 (captcha), BE-95 (ikki posilka), BE-108 (HMAC havola namunasi), BE-127 (niqoblash).

**Ega qarori (2026-12-23, 7-savol):** SMS havolasi orqali buyurtma holati — ha; saytdan shikoyat — ha. Mijozning o‘zi qaytarish
so‘rovi **qurilmaydi** (xodim kiritadi, BE-44); sharh, so‘rovnoma, sevimlilar — 2-bosqich.

## Qisqacha

| Qism | Qayerda |
| --- | --- |
| Token: imzo, tekshirish, havola | `libs/common/src/security/order-status-token.util.ts` |
| Token → ariza | lead `order-status.service.ts`; ko‘rinish — BE-107 `CustomerOrderService` |
| Holat, summa, trek | checkout — BE-107 RPC si (`checkout.customer.orders`), o‘zgarmagan |
| Shikoyat formasi | lead `site-complaint.service.ts` → `lead.complaint` |
| SMS ga havola | notification `order-status-link.service.ts` |
| HTTP | gateway `storefront/order-support.controller.ts` |
| Migratsiya | lead `1800000137000-be137-site-complaint` |

## API (frontend uchun)

Hammasi `/api/v1` ostida, login yo‘q, javob odatdagi `{ statusCode, message, data }`.

### `GET /storefront/order-status/{token}` — SF-18

`data`:

| Maydon | Izoh |
| --- | --- |
| `orderNumber` | `L-1284`; `null` — buyurtma hali ochilmagan |
| `createdAt` | ISO vaqt |
| `status` | `PENDING, CONFIRMED, PREPARING, IN_TRANSIT, DELIVERED, RETURN_REQUESTED, RETURNED, CANCELLED, NO_CONTACT` |
| `statusText` | shuning o‘zbekcha matni («Yo‘lda») |
| `phoneMasked` | `****4567` |
| `items[]` | `name, quantity, unitPrice, lineTotal`; `name` faqat `orderNumber` `null` bo‘lganda `null` bo‘lishi mumkin |
| `itemsAmount`, `deliveryFee`, `totalAmount` | so‘m; oxirgi ikkitasi buyurtma ochilguncha `null` |
| `parcels[]` | `trackingNumber, trackingUrl` — og‘ir buyurtmada ikkita (BE-95); posilka hali ochilmagan bo‘lsa `null` |

`404` — begona, buzilgan, eskirgan token (javob bir xil). `429` — IP dan daqiqasiga 60 tadan ko‘p. Javob keshlanmaydi
(`private, no-store`).

Sahifa: `<sayt>/buyurtma/holat/<token>` (`…/holat/` majburiy — jurnallarda token shu bo‘yicha yashiriladi). Sahifada `noindex` va
`Referrer-Policy: no-referrer` bo‘lsin: `trackingUrl` ga o‘tilganda token boshqa saytga ketmasin.

### `POST /storefront/complaints` — SF-19

| Maydon | Izoh |
| --- | --- |
| `text` | majburiy, 2000 belgigacha |
| `orderToken` | holat sahifasidan ochilgan forma — URL dagi token. Berilsa pastdagilar kerak emas va e’tiborga olinmaydi |
| `phone` | `+998XXXXXXXXX`; `orderToken` bo‘lmasa majburiy |
| `name`, `orderNumber` | ixtiyoriy; raqam — `L-1284` yoki `1284` (buyurtma yoki ariza raqami) |
| `captchaToken` | captcha yoqilganda, `orderToken` bo‘lmasa majburiy |
| `website` | yashirin maydon (bot tuzog‘i), bo‘sh |

Javob — `201 { accepted: true }`, **har doim bir xil**: raqam yoki buyurtma topilgani aytilmaydi. Mijozga «Shikoyatingiz qabul
qilindi» deyiladi.

| Kod | Qachon |
| --- | --- |
| 400 | maydon noto‘g‘ri (`details[].field`); `CAPTCHA_INVALID` — captcha qaytadan |
| 404 | `orderToken` noto‘g‘ri yoki eskirgan — forma tokensiz (`phone` bilan) ko‘rsatilsin |
| 428 `CAPTCHA_REQUIRED` | captcha yoqilgan, token yo‘q |
| 429 `RATE_LIMITED` | bitta IP dan soatiga 5 tadan ko‘p so‘rov; `Retry-After` |

### Admin ro‘yxati (`/admin/complaints`, BE-67) — o‘zgargan maydonlar

`source: SITE_FORM` da `leadId`, `affiliateId`, `productId`, `customerName`, `createdBy` endi `null` bo‘lishi mumkin. Yangi:
`verified` (`false` — «Tasdiqlanmagan: saytdan havolasiz yuborilgan») va `claimedOrderNumber` (mijoz yozgan raqam, tekshirilmagan).
Xodim yozgan shikoyat javobi va qoidalari o‘zgarmagan.

## Token

`<ariza raqami>.<HMAC-SHA256(ORDER_STATUS_SECRET, "be137-order-status:<ariza>"), base64url, 22 belgi>` — 132 bit, taxmin qilib
bo‘lmaydi. Bazada saqlanmaydi, telefon ichida yo‘q, solishtirish `timingSafeEqual`.

- **Faqat o‘sha ariza.** Dublikat arizadan asosiysiga o‘tilmaydi; o‘chirilgan, yaroqsiz va niqoblangan (BE-127) ariza — 404.
  checkout buyurtmani ariza telefoni bilan yana tekshiradi.
- **Muddat** — ariza yaratilgandan 90 kun [taklif].
- **Jurnal.** `redactUrl`, `deploy/Caddyfile`, staging Caddyfile va Alloy tokenni API yo‘lida (`order-status/…`) ham, sayt
  havolasida (`holat/…`) ham yashiradi.
- Ariza raqami token ichida ochiq — u baribir mijozga beriladi (`POST /storefront/orders`).

## SMS havolasi

«Buyurtma tasdiqlandi» va «Posilka yo‘lga chiqdi» SMS i oxiriga: `… Holati: https://<sayt>/buyurtma/holat/7001.Zk3v…`.

| Env | Servis | Qiymat |
| --- | --- | --- |
| `ORDER_STATUS_URL` | notification | sayt sahifasi, `https://…/holat` |
| `ORDER_STATUS_SECRET` | notification va lead (bir xil) | kamida 32 belgi, masalan `openssl rand -hex 32` |

**Sukutda o‘chiq**: biri bo‘sh yoki yaroqsiz bo‘lsa SMS avvalgidek, havolasiz ketadi va hech narsa to‘xtamaydi. Chala sozlama —
`validate-production-env.sh` da ogohlantirish. Kalit almashtirilsa yuborilgan havolalar 404 bo‘ladi.

Yoqish tartibi (Dilshod): avval saytda SF-18 sahifasi, keyin SMS provayderida havolali matn tasdig‘i (Eskiz matnlarni tekshiradi,
EQ-36), oxirida ikkala env va `up -d lead-service notification-service`.

## Shikoyat qayerga tushadi

| Forma | Lidga bog‘lanishi | `verified` | Firibgarlik signali (30 kunda 3 ta) |
| --- | --- | --- | --- |
| Havola tokeni bilan | aynan o‘sha ariza | `true` | sanaladi, bitta ariza — bir marta |
| Tokensiz, `orderNumber` shu telefonniki | o‘sha ariza | `false` | sanalmaydi |
| Tokensiz, telefonning yagona arizasi bor | o‘sha ariza | `false` | sanalmaydi |
| Tokensiz, boshqa hollarda | lidsiz; ism va raqam shikoyatning o‘zida | `false` | sanalmaydi |

- **Sotuvchisiz buyurtma** (asosiy sayt) ham qabul qilinadi — 409 `COMPLAINT_NO_AFFILIATE` faqat xodim yo‘lida qoldi. Bunday
  shikoyat izoh bilan yopiladi; choralar sotuvchiga qarshi, shuning uchun 400 `COMPLAINT_MEASURE_NOT_APPLICABLE`.
- **Takror**: 24 soat ichida o‘sha ariza yoki raqamdan aynan bir xil matn — ikkinchi qator yozilmaydi, javob o‘sha.
- **Captcha** (BE-86 provayderi): yoqilgan bo‘lsa tokensiz forma har safar so‘raydi — `POST /leads` dagidek faqat shubhalisida
  emas. Provayder javob bermasa shikoyat qabul qilinadi. `captchaUnavailable` yo‘q: bot ham uni yubora olardi.
- **BE-127**: lidsiz shikoyatdagi ism va raqam yopilganidan muddat o‘tgach niqoblanadi (niqoblash yoqilgan bo‘lsa).

## [taklif]lar (ega tasdiqlashi kerak)

1. **Shikoyat ikki yo‘l bilan**: token bilan (aniq buyurtma) va tokensiz (telefon bilan). Faqat token yetmaydi: MVP da SMS o‘chiq,
   havola hech kimda yo‘q.
2. **Tokensiz shikoyat sotuvchiga qarshi signalga kirmaydi** — raqobatchi begona raqamlar bilan signal yasay olmasin.
3. **Bir nechta arizada taxmin qilinmaydi** — shikoyat begona sotuvchiga yozilgandan ko‘ra lidsiz qolgani yaxshi.
4. **Limitlar**: shikoyat — IP dan soatiga 5, holat — daqiqasiga 60; havola 90 kun; takror oynasi 24 soat.
5. **Havola faqat ikki SMS da** («tasdiqlandi», «yo‘lda») — oxirgi holat SMS lari qisqa qoladi.
6. **Holat sahifasida ism va manzil yo‘q**, kabinetdagidek: havola boshqa odamga o‘tishi mumkin.
7. **Holat matnlari** — `CUSTOMER_ORDER_STATUS_TEXT`.

## Ochiq savollar

- **Lidsiz shikoyat egasiga qanday qo‘ng‘iroq qilinadi?** Raqam BE-67 dagidek niqoblangan (DZ-11), lid kartasi esa yo‘q — admin
  mijoz bilan bog‘lana olmaydi. Variant: shu holatda to‘liq raqamni adminga audit bilan ochish. Ega qarori kerak.
- **Captcha yoqilguncha** (EQ-17) himoya — IP chegarasi, yashirin maydon va takror tekshiruvi. Ko‘p IP dan keladigan spamni ular
  to‘xtatmaydi.

## Testlar

- `test/be137-order-status.integration.spec.ts` — gateway HTTP → lead, checkout (PostgreSQL): TC1, TC3, SMS dagi havola, bekor va
  qaytarilgan, ikki posilka, buyurtmasiz lid, buzilgan token, sotuvchisiz buyurtma, javob bir xilligi, signal, captcha, niqoblash.
- `apps/notification-service/src/order-status-link.service.spec.ts` — sozlama yo‘q bo‘lsa SMS o‘zgarmaydi.
- `libs/common/src/security/order-status-token.util.spec.ts`, `redact-url.spec.ts` — imzo va jurnal.
- TC4 — `docs/openapi.json` (CI solishtiradi).
