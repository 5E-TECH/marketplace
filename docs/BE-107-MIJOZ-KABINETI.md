# BE-107 — Mijoz kabineti: telefon va SMS kod bilan kirish, buyurtmalar tarixi (SAYT-3)

Trello: https://trello.com/c/iB3KcqO8 · M3 · TZ 6.11 SAYT-3 (01:403), T01:140. Bog‘liq: BE-06 (SMS kod qoidasi),
BE-34 (sayt buyurtmasi), BE-71 (SMS provayderi, EQ-03), BE-95 (ikki posilka), BE-127 (niqoblash).

**Ega qarori 2026-12-22 (12-savol):** EQ-03 kutilmaydi — kod hozirgi SMS yo‘li (`SMS_WEBHOOK_URL` adapteri) orqali ketadi;
provayder ulanganda kod o‘zgarmaydi.

## Qisqacha

| Qism | Qayerda | Nima qiladi |
| --- | --- | --- |
| Kirish | identity `customer-auth/` | SMS kod (`OtpGuardService`) → mijoz tokeni |
| Token | `libs/common/src/security/customer-token.util.ts` | HS256, 1 soat, ichida faqat telefon |
| Arizalar, qayta buyurtma | lead `customer-order.service.ts` | Shu telefonning arizalari; qayta buyurtma — BE-34 `SiteOrderService` |
| Buyurtmalar | checkout `customer-orders.service.ts` | Holat, trek, summa |
| HTTP | gateway `customer/` | `/customer/auth/*`, `/customer/orders*` |

Migratsiya yo‘q, yangi env yo‘q. `identity.users` ga hech narsa yozilmaydi, BUYER roli qaytarilmagan.

## API (frontend uchun)

Hammasi `/api/v1` ostida, javob odatdagi `{ statusCode, message, data }`.

| Yo‘l | So‘rov → javob (`data`) |
| --- | --- |
| `POST /customer/auth/otp` | `{ phone }` → `{ expiresIn: 300, delivery: "SENT" }` |
| `POST /customer/auth/verify` | `{ phone, code }` → `{ accessToken, expiresIn: 3600 }` |
| `GET /customer/orders?page&limit` | Bearer → `{ items, total, page, limit, totalPages }`, `limit` ≤ 50 |
| `GET /customer/orders/{id}` | Bearer → bitta buyurtma; yo‘q yoki boshqa telefonniki — 404 |
| `POST /customer/orders/{id}/repeat` | Bearer, `{ confirmMode, consentVersion, deviceId?, contact? }` → 201 `{ id, confirmMode, merged }` |

- Token faqat `Authorization: Bearer` sarlavhasida; cookie yo‘q. 401 kelsa — kod bilan qayta kirish (yangilash tokeni yo‘q).
- `id` — ariza raqami: `POST /storefront/orders` javobidagi `leadId` bilan bir xil. `orderNumber` (`L-1284`) — SMS dagi raqam,
  buyurtma ochilgach paydo bo‘ladi.
- Buyurtma: `id, orderNumber, createdAt, status, items[{ productId, name, quantity, unitPrice, lineTotal }], itemsAmount,
  deliveryFee, totalAmount, parcels[{ trackingNumber, trackingUrl }]`. Tasdiqlanmagan arizada `orderNumber`, `deliveryFee` va
  `totalAmount` — `null`, `parcels` — bo‘sh.
- `contact` = `{ name, regionSoato, districtSoato, addressLine, whereDeliver }`. Berilmasa — o‘sha buyurtmadagi manzil, tasdiqlash
  doim `CALL`. `merged: true` — ochiq ariza yoki buyurtma bor, yangisi ochilmadi: `id` o‘shaniki, yuborilgan `contact` unga
  qo‘llanmaydi (manzilni operator bilan o‘zgartiradi).
- Tovar `name` faqat `orderNumber` `null` bo‘lganda `null` bo‘lishi mumkin (katalog javob bermadi).

| Kod | Qachon |
| --- | --- |
| 400 `OTP_INVALID` | kod noto‘g‘ri, `attemptsLeft` |
| 400 `PHONE_OPERATOR_INVALID` | raqam O‘zbekiston mobil operatoriniki emas |
| 410 `OTP_EXPIRED` | 5 daqiqa o‘tgan, ishlatilgan yoki so‘ralmagan kod |
| 423 `OTP_BLOCKED` | 3 xato, 15 daqiqa; `retryAfterSeconds` |
| 429 `RATE_LIMITED` | IP yoki raqam chegarasi; raqam chegarasida `retryAfterSeconds` |
| 400, `details[].field = "contact"` | manzilsiz qayta buyurtma, lekin avvalgi manzilni ishlatib bo‘lmaydi — manzil so‘rang |
| 409 `SITE_PRODUCT_UNAVAILABLE` | qayta buyurtmadagi tovar saytda sotuvda emas |
| 409 `ORDER_RECENTLY_REJECTED` | shu tovar bo‘yicha ariza 3 kun ichida rad etilgan — buyurtma qabul qilinmadi |

### Holatlar

| `status` | Ariza | Buyurtma |
| --- | --- | --- |
| `PENDING` | yangi, bron, qayta qo‘ng‘iroq | — |
| `CONFIRMED` | tasdiqlangan | `CONFIRMED` |
| `PREPARING` | — | `PICKING`, `PACKED` |
| `IN_TRANSIT` | — | `HANDED_TO_ELCHI`, `IN_TRANSIT` |
| `DELIVERED` | — | `DELIVERED`, `REMITTED`, `SETTLED` |
| `RETURN_REQUESTED` | — | `RETURN_REQUESTED` |
| `RETURNED` | — | `REFUSED`, `RETURNING`, `RETURNED_GRADED` |
| `CANCELLED` | rad etilgan | `CANCELLED` |
| `NO_CONTACT` | aloqa bo‘lmadi | — |

## Xavfsizlik

- **Kod taxmin qilish.** SOT-1 qoidasi: 5 daqiqa, bir martalik, 3 xato → 15 daqiqa blok. Xato hisobi raqam bo‘yicha, qator qulfi
  ostida: yangi kod uni nolga tushirmaydi, parallel so‘rovlar ham 3 tadan ko‘p urinish bermaydi. IP bo‘yicha: kod so‘rash
  3/daqiqa, tekshirish 5/daqiqa. Raqamga sutkasiga 10 ta kod — ya’ni ko‘p IP dan ham kuniga ko‘pi bilan 30 ta taxmin
  (900 000 dan).
- **Raqam bo‘yicha enumeratsiya.** Identity raqamning buyurtmasi borligini tekshirmaydi: har raqamga SMS ketadi va hamma javob bir
  xil. Boshqa telefon buyurtmasi va yo‘q ID — bir xil 404.
- **Token.** Kaliti va auditoriyasi platforma tokenlarinikidan boshqa: mijoz tokeni xodim, sotuvchi va optovik yo‘llarida, ularniki
  mijoz yo‘llarida 401. Telefon har so‘rovda tokendan olinadi, so‘rovdagi telefon qabul qilinmaydi. lead va checkout telefonni
  alohida tekshiradi.
- **Kod maqsadi alohida** (`CUSTOMER_LOGIN`): mijoz kodi sotuvchi kirishida ishlamaydi, mijoz blokidan sotuvchi kirishi to‘xtamaydi.
- **TC4.** lead va checkout faqat kerakli ustunlarni o‘qiydi, gateway maydonlarni birma-bir ko‘chiradi.
- **BE-127.** Niqoblangan telefon (`*…`) tokendagi `+998…` ga teng kelmaydi: muddati o‘tgan yozuv ro‘yxatdan yo‘qoladi, ID si
  404. Buyurtma 03:40 da, arizasi 04:10 da niqoblanadi — oradagi vaqtda ariza holati ko‘rinadi, buyurtma raqami, trek va jami
  summa yo‘q. Niqoblash sukutda o‘chiq.

## [taklif]lar (ega tasdiqlashi kerak)

1. **Sessiya — telefon bo‘yicha token, 1 soat, yangilashsiz.** Serverda sessiya saqlanmaydi: «Chiqish» — frontend tokenni
   o‘chiradi; o‘g‘irlangan tokenni muddatidan oldin bekor qilib bo‘lmaydi. Uzoqroq muddat SMS xarajatini kamaytiradi, lekin
   umumiy telefon yoki kompyuterda xavfni oshiradi.
2. **Har raqamga SMS ketadi**, buyurtmasi yo‘q bo‘lsa ham (enumeratsiyaga qarshi). Narxi — ortiqcha SMS; chegara 3-bandda.
3. **Bitta raqamga daqiqasiga 1 ta, sutkasiga 10 ta kod.** SOT-1 da bunday chegara yo‘q, sotuvchi kirishiga tegilmadi. Begona odam
   raqam egasining sutkalik kodlarini tugatib qo‘yishi mumkin (3 xatoli blok ham shunday) — bu faqat kabinetga kirishni to‘xtatadi.
4. **Ism va manzil javobda yo‘q.** Raqam operatorda boshqa odamga o‘tgan bo‘lishi mumkin; yangi egasi eski mijozning tovar va
   summasini ko‘radi, lekin uyini emas. Muqobil — faqat oxirgi 12 oyni ko‘rsatish.
5. **Manzilsiz qayta buyurtma** avvalgi manzilni oladi, lekin doim operator tasdiqlaydi (4-bandning davomi).
6. **Tasdiqlanmagan arizalar ham ro‘yxatda** (`PENDING`): sayt buyurtmasidan keyin mijoz uni darhol ko‘radi. «Yaroqsiz» (xato raqam,
   spam) ariza ko‘rsatilmaydi.
7. **Pul va ombor holatlari yashirin**: «Pul o‘tkazildi» va «Yopildi» mijozga «Yetkazildi».
8. **Qayta buyurtmada bitta tovar sotuvda bo‘lmasa** — butun so‘rov 409; qolganini mijoz savat orqali oladi.
9. **SMS matni** hozir umumiy: «123456 — tasdiqlash kodi. 5 daqiqa amal qiladi…». `otp-sms.controller.ts` ga
   `CUSTOMER_LOGIN: 'buyurtmalaringizga kirish kodi'` qatori qo‘shilsa aniqroq bo‘ladi — BE-84 shu servisda ishlayotgani uchun bu PR da
   tegilmadi.
10. **Mijoz so‘rovlari** (bekor qilish, manzil o‘zgartirish) — 2-bosqich, bu kartada yo‘q.
11. **Reklama roziligini kabinetdan boshqarish** — BE-108 RPC si (`set`) tayyor, yo‘l bu kartada ochilmadi.
12. **Identity’dagi mijoz telefonlari** — endi mijoz raqamlari ham `identity.verification_code` va `identity.outbox_event` da qoladi, bu jadvallar
    tozalanmaydi (`otp_state` tozalanadi). BE-127 faqat lead va checkout’ni niqoblaydi; uning boshqa sxemalar uchun qoldirilgan
    ishiga shular ham qo‘shilsin.

## Qayta buyurtma va dublikat qoidalari

Yangi lid BE-34 yo‘li bilan ochiladi, uning qoidalari o‘zgarmagan:

- Bitta tovar, saytdan ochiq arizasi yoki buyurtmasi bor — yangi lid yo‘q, `merged: true` (9-qoida). Ochiq lid sotuvchi
  sahifasidan bo‘lsa — bog‘langan yangi sayt lidi, operator so‘raydi (BE-141). «Aloqa bo‘lmadi» arizasi qayta ochilib,
  operator navbatiga qaytadi.
- Bitta tovar, rad etilgan — darhol yangi lid (10-qoida, BE-141). Shu tovarga 24 soatda 3 marta rad etilgan bo‘lsa hech kim
  qo‘ng‘iroq qilmaydi, shuning uchun javob 201 emas, 409 `ORDER_RECENTLY_REJECTED` [taklif]; mijoz yana so‘ragani ariza
  tarixida qoladi va admin ko‘radi.
- Ko‘p tovarli savatni BE-34 birlashtirmaydi. Saytda takrorni savat bo‘shatilgani to‘xtatadi, bu yerda savat yo‘q — shuning uchun
  tovarlari va soni aynan bir xil faol sayt lidi bo‘lsa o‘sha qaytadi (`merged: true`): ikki marta bosish yoki javobsiz qolgan so‘rov
  ikkinchi lid ochmaydi. `SiteOrderService.create` ga shu uchun `reuseActive` qo‘shildi; sayt buyurtmasi uni ishlatmaydi.

## Testlar

- `test/be107-customer-cabinet.integration.spec.ts` — gateway HTTP → identity, lead, checkout, haqiqiy PostgreSQL: TC1–TC4, parallel
  taxmin, SMS chegarasi, enumeratsiya, soxta tokenlar, BE-95, BE-127, dublikatlar, katalog ishlamasa, qayta buyurtma (parallel
  bosish, rad etilgan ariza, eskirgan manzil).
- `apps/api-gateway/src/customer/customer-cabinet.spec.ts` — IP chegaralari, guard, modullar va RPC filtri, hamma holatlar, TC4.
- `libs/common/src/security/customer-token.util.spec.ts` — muddat, kalit, `alg: none`.
