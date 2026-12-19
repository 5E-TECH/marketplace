# BE-100: bazaviy narxni o‘zgartirish so‘rovi — optovikdan admin tasdig‘iga (TZ 6.9 OPT-6, 6.13 NRX-6, NRX-10)

Trello: [BE-100] Bazaviy narxni o‘zgartirish so‘rovi: optovikdan admin tasdig‘iga (OPT-6). Optovik sotuvdagi mahsulotining
bazaviy narxini (B) o‘zgartirishni so‘raydi, admin «Moderatsiya → Bazaviy narx» navbatida tasdiqlaydi yoki sabab bilan rad
etadi. Tasdiqlanguncha eski narx amal qiladi; tasdiqlansa yangi narx faqat yangi buyurtmalarga — yaratilgan buyurtmalar
o‘z narx nusxasini saqlaydi (NRX-10). `[taklif]` — ega tasdiqlashi kerak bo‘lgan qaror (Uzum Market’ga yaqin variant
tanlandi).

## Model

`catalog.base_price_request` (migratsiya `1800000010000-base-price-request`, `BasePriceRequest1800000010000`; entity
`BasePriceRequest`):

| Ustun | Ma’nosi |
|---|---|
| `product_id`, `shop_id` | mahsulot va optovik (FK) |
| `status` | `PENDING` → `APPROVED` yoki `REJECTED` (qayta ochilmaydi) |
| `current_base_price`, `new_base_price` | so‘rov paytidagi va so‘ralgan B (musbat, bir-biridan farqli — CHECK) |
| `reason` | optovik sababi (majburiy, CHECK) |
| `requested_by` | so‘ragan foydalanuvchi |
| `decided_by`, `decided_at`, `decision_note` | qaror qilgan admin, vaqt, rad sababi yoki tasdiq izohi (rad — sabab majburiy, CHECK) |
| `price_decision_id` | tasdiqda yozilgan narx qarori (`catalog.price_decision`, FK; `APPROVED` da majburiy — CHECK) |

Bir mahsulotga bitta ochiq so‘rov — qisman UNIQUE indeks `uq_catalog_base_price_request_open (product_id) WHERE
status = 'PENDING'` (bir vaqtdagi ikkinchi so‘rov ham 409).

Hisob formulasi yangi emas: BE-09 kalkulyatori (`calculatePrice`, `evaluatePrice`) va `PricingService` dagi narx qarori
mantiqi (NRX-6) qayta ishlatiladi — `PricingService.decide` ikki qismga bo‘lindi (`assessDecision` — tekshiruv,
`recordDecision` — yozuv), oddiy narx qarori xatti-harakati o‘zgarmadi.

## Yo‘llar

| Yo‘l | Kim | Nima |
|---|---|---|
| `POST /wholesaler/products/{id}/price-change` | WHOLESALER (faqat o‘z mahsuloti) | So‘rov: `{newBasePrice, reason}` → 201 `{request, pricing}`. `preview: true` — saqlanmaydi, `request: null`, sabab shart emas |
| `GET /wholesaler/products/{id}/price-change` | WHOLESALER | Mahsulotning oxirgi so‘rovi (har qanday holatda; yo‘q — `null`). Rad sababi `decisionNote` da |
| `GET /admin/moderation/base-prices` | ADMIN, SUPERADMIN | Ochiq so‘rovlar navbati (eskisi birinchi): mahsulot, optovik, joriy va yangi B, joriy mijoz narxi, `pricing` (yangi B bilan tavsiya narx, `yellowFrom`, `orangeFrom`, sukut tasdiq narxi va uning rangi) |
| `POST /admin/moderation/base-prices/{requestId}/approve` | ADMIN, SUPERADMIN | Tasdiq: `{price?, affiliateFee?, reason?, preview?}` → 200 `{request, decision, …pricing}` |
| `POST /admin/moderation/base-prices/{requestId}/reject` | ADMIN, SUPERADMIN | Rad: `{reason}` (majburiy, 3–1000) → 200 so‘rov |

`GET /admin/moderation/summary` ga `basePricesPending` qo‘shildi (navbat hisoblagichi).

Optovik so‘rovidagi `pricing` — `GET /wholesaler/products/{id}/pricing` shaklida, lekin yangi B bilan: `basePrice` —
yangi, `currentBasePrice` — joriy, `calculation` (tavsiya narx, chegaralar), `evaluation.status` — joriy tasdiqlangan
mijoz narxining yangi B dagi rangi (tasdiqlangan narx yo‘q — tavsiya narx bo‘yicha).

Xatolar:

| Holat | Kod |
|---|---|
| Boshqa optovikning mahsuloti | 403 |
| Mahsulot yo‘q yoki o‘chirilgan; optovik yozuvi yo‘q | 404 |
| Optovik rad etilgan yoki to‘xtatilgan | 403 |
| `newBasePrice` musbat butun emas yoki joriysi bilan bir xil; sabab yo‘q; mahsulotda og‘irlik yo‘q | 400 |
| Mahsulot sotuvda emas (`ACTIVE`/`OUT_OF_STOCK` emas yoki bloklangan) | 409 |
| Bu mahsulotda ko‘rib chiqilmagan so‘rov bor | 409 |
| Tasdiq: yangi B da narx qizil (NRX-6) | 400 (`details.price` — eng kam narx) |
| Tasdiq: to‘q sariq, izoh yo‘q | 400 |
| Tasdiq: so‘rovdan keyin B boshqa yo‘l bilan o‘zgargan; so‘rov allaqachon yopilgan | 409 |
| Rad: sabab yo‘q yoki 3 belgidan qisqa | 400 |
| So‘rov topilmadi | 404 |

Tasdiq bitta tranzaksiyada: yangi `price_decision` (B = yangi), mahsulot (`base_price`, `approved_price`,
`price_status`, `affiliate_fee`, `price`), so‘rov `APPROVED`, outbox hodisasi; to‘q sariqda — mavjud
`price.decision.orange` (superadminga xabar, BE-68 outbox). Gateway har qarorni auditga yozadi:
`price.base-change.approve` (Product; `basePrice {before, after}`, `price`, `status`, `decisionId`, `requestId`) va
`price.base-change.reject`.

## Xabarlar [taklif]

Hodisa `catalog.base-price.reviewed` — catalog outboxi (BE-68, `eventId` = `base-price-request:<so‘rov>`), maydonlari
`docs/EVENTS.md` da. notification-service, faqat kabinet xabari (SMS yo‘q):

- optovikka: `base_price_approved` («Bazaviy narx o‘zgardi» — «… 140 000 → 150 000 so‘m. Yangi narx yangi buyurtmalarga
  qo‘llanadi, avvalgi buyurtmalar eski narxda qoladi.») yoki `base_price_rejected` (sabab bilan, «… 140 000 so‘m amal
  qiladi»);
- tasdiqda mijoz narxi o‘zgargan bo‘lsa — shu mahsulotda sahifasi bor sotuvchilarga (`lead.offer.affiliates`, BE-47)
  `offer_price_changed` («Offer narxi o‘zgardi» — «mijoz narxi A → B so‘m (yangi buyurtmalarga) …»). `data`:
  `{productId, previousPrice, price}`.

Har guruh `eventId` bo‘yicha bir marta (`notification.base-price-reviewed.wholesaler`, `…sellers`) va `dedupeKey`
so‘rov va foydalanuvchi bo‘yicha.

## Qarorlar [taklif]

1. So‘rov faqat sotuvdagi mahsulotga (`ACTIVE` yoki `OUT_OF_STOCK`, bloklanmagan). Moderatsiyadagi yoki qoralama
   mahsulotda B kartaning o‘zida tahrirlanadi (BE-25 o‘zgartirish so‘rovlari).
2. Bitta ochiq so‘rov bir mahsulotga; optovik so‘rovni bekor qila olmaydi — admin rad etadi yoki tasdiqlaydi.
3. Sukut tasdiq narxi (`price` berilmasa) — joriy tasdiqlangan mijoz narxi (mijoz narxi o‘zgarmaydi, faqat B va rang);
   tasdiqlangan narx yo‘q bo‘lsa — yangi tavsiya narx. Admin boshqa narx bera oladi; `preview: true` natijani saqlamay
   ko‘rsatadi, navbatda `pricing.price` va `pricing.status` shu sukut narxni ko‘rsatadi.
4. Tasdiqda B so‘rov paytidagidan farq qilsa (admin kartani tahrirlagan) — 409, admin tuzatishi yo‘qolmaydi; optovik
   yangi so‘rov yuboradi (avvalgisi rad etilgandan keyin).
5. Oddiy narx qarori (`POST /admin/products/{id}/price-decision`) B ni yozmaydi (avvalgidek) — B faqat so‘rov tasdig‘ida
   almashadi.
6. Yangi so‘rov kelganda adminga alohida xabar yo‘q — navbat hisoblagichi (`basePricesPending`) yetarli.

## Testlar

- `apps/catalog-service/src/base-price-request.integration.spec.ts` (PostgreSQL, 9 ta): TC4 (boshqa optovik 403, yo‘q
  404), oldindan ko‘rish, tekshiruvlar (400/409), takroriy ochiq so‘rov 409 (bir vaqtdagi ham), navbat va hisoblagich,
  **TC1 + NRX-10** (140 000 → 150 000: yangi narx qarori, `catalog.order.snapshot` yangi buyurtmada yangi B, avvalgi
  nusxa o‘zgarmagan), **TC2** (qizil — 400, hech narsa yozilmaydi; to‘q sariq — izoh majburiy, `price.decision.orange`),
  **TC3** (sababsiz rad 400; sabab bilan — narx o‘zgarmaydi, hodisa), B o‘zgargan — 409, to‘xtatilgan optovik — 403,
  baza CHECK/UNIQUE.
- `apps/checkout-service/src/lead-order.integration.spec.ts`: «BE-100 TC1 (NRX-10)» — tasdiqdan keyingi buyurtma yangi
  B (150 000) bilan, avvalgi buyurtma eski B (140 000) da qoladi, outbox nusxasi ham.
- `apps/api-gateway/src/admin/admin-base-prices.spec.ts` (10 ta): yo‘llar va rollar, RPC yuklamasi, 403/409 o‘tkazilishi,
  DTO tekshiruvi (sababsiz rad 400), audit.
- `apps/notification-service/src/base-price-messages.integration.spec.ts` (PostgreSQL, 5 ta): optovik va sotuvchilar
  xabari, takror hodisa, lead-service ishlamasa qayta urinish.
- `apps/api-gateway/src/auth/route-roles.spec.ts` snapshoti — 3 ta admin yo‘li.

## Test serverda qo‘lda tekshirish

Oldin: catalog (migratsiya `1800000010000` o‘tgan), notification va api-gateway yangilangan. A va B — kabineti bor ikki
optovik; A ning sotuvdagi mahsuloti P (B = 140 000, og‘irlik bor, tasdiqlangan narx bor).

1. **TC4** — B tokeni bilan `POST /wholesaler/products/{P}/price-change` `{"newBasePrice":150000,"reason":"test"}` — 403;
   mavjud bo‘lmagan ID — 404.
2. **Oldindan ko‘rish** — A tokeni bilan `{"newBasePrice":150000,"preview":true}` — 201, `request: null`,
   `pricing.calculation.recommended` va `pricing.evaluation.status` ko‘rinadi; `GET …/price-change` — `null`.
3. **So‘rov** — `{"newBasePrice":150000,"reason":"Yetkazib beruvchi narxi oshdi"}` — 201, `request.status = PENDING`.
   Xuddi shu so‘rov yana — 409. Admin: `GET /admin/moderation/summary` da `basePricesPending: 1`,
   `GET /admin/moderation/base-prices` da P.
4. **TC1** — avval P bo‘yicha bitta buyurtma yarating (eski narx). Admin `POST …/base-prices/{requestId}/approve` `{}`
   — 200, `decision` bor. `GET /admin/products/{P}/pricing` — `basePrice: 150000`. Yangi buyurtma yarating: bazada
   `SELECT order_id, base_price, approved_price FROM checkout.sales_order_item WHERE product_id = '{P}' ORDER BY id` — yangi buyurtmada 150 000, avvalgisida
   140 000. A kabinetida (`GET /notifications`) «Bazaviy narx o‘zgardi»; mijoz narxi o‘zgarmagani uchun sotuvchilarga
   xabar yo‘q (`price` bilan boshqa narx tasdiqlansa — P da sahifasi bor sotuvchilarga «Offer narxi o‘zgardi»).
5. **TC2** — P ga yangi so‘rov, B ni ancha oshiring (masalan 170 000, mijoz narxi qizilga tushadi): navbatda
   `pricing.status = RED`; `approve {}` — 400, `details.price` da eng kam narx; hech narsa o‘zgarmaydi. To‘q sariq narx
   bilan `{"price": <orangeFrom>}` — 400 (izoh kerak); `{"price": <orangeFrom>, "reason": "pilot"}` — 200, superadminga
   «to‘q sariq narx» xabari.
6. **TC3** — yangi so‘rov, `POST …/reject` `{}` — 400; `{"reason":"Hujjat yo‘q"}` — 200, B o‘zgarmagan, A kabinetida
   «Bazaviy narx so‘rovi rad etildi» sabab bilan; `GET /wholesaler/products/{P}/price-change` — `REJECTED`,
   `decisionNote`.

## Ochiq savollar (ega uchun)

1. Optovik o‘z so‘rovini bekor qila olishi kerakmi (hozir yo‘q)?
2. Sotuvda bo‘lmagan (moderatsiyadagi, to‘xtatilgan) mahsulotga ham so‘rov kerakmi?
3. Sukut tasdiq narxi — joriy mijoz narxi to‘g‘rimi yoki yangi tavsiya narxga o‘tkazish kerakmi?
4. Yangi so‘rov kelganda adminga kabinet xabari kerakmi (hozir faqat hisoblagich)?
5. Optovik va sotuvchi xabarlari faqat kabinetda — SMS kerakmi? Matnlarni shablonlarga («Xabar shablonlari») o‘tkazish
   kerakmi?
