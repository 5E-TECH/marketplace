# BE-99 — Optovik sotuv tahlili: viloyatlar, rad sabablari, sotilish foizi dinamikasi (OPT-5)

Trello: [BE-99] Optovik sotuv tahlili API si (TZ 6.9 OPT-5). Bog‘liq: BE-30 (optovik kabineti), BE-25 12-tur
(mahsulot kartasi «Sotuv» — `GET /wholesaler/products/{id}/sales`), BE-79 (sotuv CSV). `[taklif]` — ega tasdiqlashi
kerak bo‘lgan qaror.

## Qayerda

- Gateway: `apps/api-gateway/src/wholesaler-cabinet/wholesaler-analytics.controller.ts` (yo‘l),
  `wholesaler-analytics.cache.ts` (haftalik kesh), `wholesaler-analytics.examples.ts` (namuna).
- Shartnoma va sof hisob: `libs/common/src/dto/wholesaler-analytics.dto.ts` (`wholesalerAnalyticsView`, ulushlar,
  haftalar); sotilish foizi — `wholesaler-sales.dto.ts` `wholesalerSaleRate` (`:id/sales` ham shu funksiyaga o‘tdi).
- checkout: `WholesalerSalesService.analyticsOrders` — `productOrders` (`:id/sales`) bilan **bitta SQL**
  (`COHORT_OUTCOME` + `OUTCOME_COUNTS`), RPC `checkout.wholesaler.analytics-orders`.
- lead: `WholesalerAnalyticsService.rejectReasons`, RPC `lead.wholesaler.reject-reasons`; migratsiya
  `1800000009900-rejected-product-index` (qisman indeks `idx_lead_lead_rejected_product`).
- Yangi hodisa yo‘q (outbox kerak emas) — faqat o‘qish RPC lari.

## Yo‘l

| Yo‘l | Rol | So‘rov | Javob |
|---|---|---|---|
| `GET /wholesaler/analytics` | WHOLESALER | `from`, `to` (majburiy, Toshkent kunlari, ≤ 366 kun), `productId?` | `WholesalerAnalyticsDto` |

- Optovik — JWT foydalanuvchisining optovigi, so‘rovdan olinmaydi (`wholesalerId` yuborilsa — 400).
- `productId` bilan — mahsulot kartasi bilan bir xil egalik (`catalog.wholesaler.product.get`): boshqa optovikniki —
  403, yo‘q yoki o‘chirilgan — 404 (TC3). Usiz — optovikning o‘chirilmagan hamma mahsulotlari
  (`catalog.wholesaler.variants`); optovik yozuvi yo‘q — 403.
- Egalik har so‘rovda keshdan **oldin** tekshiriladi.

## Javob (FE uchun)

```json
{
  "from": "2027-01-04", "to": "2027-01-17", "productId": "42",
  "generatedAt": "2027-01-18T04:10:00.000Z", "refreshAt": "2027-01-24T19:00:00.000Z",
  "total": { "orders": 42, "delivered": 31, "refused": 6, "saleRate": 84,
             "inProgress": { "warehouse": 3, "transit": 1 }, "cancelled": 1 },
  "regions": [
    { "regionSoato": "1726", "regionName": "Toshkent shahri", "orders": 12, "delivered": 8, "refused": 2, "saleRate": 80 }
  ],
  "rejectReasons": {
    "total": 20, "operator": 14, "elchi": 6,
    "items": [
      { "reason": "TOO_EXPENSIVE", "source": "OPERATOR", "count": 6, "share": 30 },
      { "reason": "NOT_NEEDED", "source": "OPERATOR", "count": 4, "share": 20 },
      { "reason": "BOUGHT_ELSEWHERE", "source": "OPERATOR", "count": 2, "share": 10 },
      { "reason": "OTHER", "source": "OPERATOR", "count": 2, "share": 10 },
      { "reason": "ELCHI_REFUSED", "source": "ELCHI", "count": 6, "share": 30 }
    ]
  },
  "weeks": [
    { "week": "2027-01-04", "from": "2027-01-04", "to": "2027-01-10", "orders": 22, "delivered": 17, "refused": 3, "saleRate": 85 },
    { "week": "2027-01-11", "from": "2027-01-11", "to": "2027-01-17", "orders": 20, "delivered": 14, "refused": 3, "saleRate": 82 }
  ]
}
```

To‘liq namuna — Swagger (`docs/openapi.json`, `GET /wholesaler/analytics`).

## Ta’riflar

- **Buyurtmalar** — `:id/sales` kogortasi: davrda tasdiqlangan lid buyurtmalari (`sales_order.created_at`), optovik
  mahsulotining qatori bor (qator optovigi, eski qatorda posilka optovigi), bir buyurtma bir marta, hozirgi holat
  bo‘yicha guruhlar (`WHOLESALER_SALES_STATUSES`; qaytish yo‘li holat jurnali bilan rad/yetkazilganga ajraladi). checkout
  da bitta SQL: `productOrders` va `analyticsOrders` faqat oxirgi `SELECT` da farq qiladi.
- **Sotilish foizi** — `delivered × 100 ÷ (delivered + refused)`, yaxlitlangan; maxraj 0 — `null`.
- `productId` bilan `total` = `:id/sales` dagi `orders`, `delivered`, `refused`, `saleRate`, `inProgress`, `cancelled`.
  Usiz — hamma mahsulotlar; ikki o‘z mahsuloti bitta buyurtmada — bir marta (mahsulotlar `:id/sales` yig‘indisidan kam
  bo‘lishi mumkin).
- **Viloyat** — `sales_order.region_soato` (nom — Elchi hududlar keshi, olinmasa `null`). Buyurtmasi bor viloyatlar,
  ko‘p buyurtmali tepada. Yig‘indisi — `total`.
- **Haftalar** — Toshkent haftasi (dushanba 00:00 – yakshanba 23:59, UTC+5), buyurtma yaratilgan vaqt bo‘yicha. Davrga
  tushgan har hafta, bo‘sh hafta ham (grafik uzilmasin); chetki haftalar `from`/`to` bilan kesilgan. Yig‘indisi —
  `total`.
- **Rad sabablari** — doim 5 qator:
  - operator sabablari (`LeadRejectReason`) — davrda **kelgan** (lid `created_at`; S1/S3 hisobotidagi «Rad sabablari»
    qoidasi) va hozir «Rad etildi» holatidagi asosiy lidlar (dublikatga qo‘shilgan va o‘chirilgan kirmaydi), lidning
    mahsuloti bo‘yicha [taklif];
  - `ELCHI_REFUSED` — mijoz posilkani olmadi = `total.refused`.
  - `share` — butun foiz, yig‘indisi aniq 100 (eng katta qoldiq usuli; TC2); rad umuman yo‘q — `null`.
- **Mijoz ma’lumoti yo‘q**: ism, telefon, manzil, tuman, lid/buyurtma raqami javobda ham, RPC larda ham o‘qilmaydi —
  faqat viloyat kodi va sonlar.

## Haftalik yangilanish (kesh) [taklif]

- Gateway xotirasida (`WholesalerAnalyticsCache`, `ProductResultsCache` naqshi; prod’da gateway bitta nusxa). Kalit —
  optovik × mahsulot (yoki «hammasi») × davr.
- Hisoblangan sonlar **keyingi dushanba 00:00 (Toshkent)** gacha saqlanadi: hafta ichida bir xil so‘rovga bir xil javob.
  `generatedAt` — sonlar qaysi vaqtdagi, `refreshAt` — qachon yangilanadi (FE: «Ma’lumot … holatiga, keyingi yangilanish
  …»).
- Xato (checkout yoki lid servisi javob bermadi) saqlanmaydi — 5xx, keyingi so‘rov qayta hisoblaydi. Bir vaqtdagi bir
  xil so‘rovlar bitta hisobni kutadi. Eng ko‘pi 500 kalit (eskisi chiqadi), muddati o‘tganlari yozishda tozalanadi.
- Natija: `generatedAt` paytida sonlar `:id/sales` bilan aynan bir xil; hafta ichida `:id/sales` (jonli) undan oldinga
  ketishi mumkin.

## Testlar

- `libs/common/src/dto/wholesaler-analytics.dto.spec.ts` — TC1 (80%), jami = viloyatlar = haftalar, `:id/sales`
  ko‘rinishi bilan bir xil, haftalar (bo‘sh hafta, kesilgan chetlar), TC2 (ulush 100, nollar), kesh chegarasi, mijoz
  maydoni yo‘q, ichki RPC kirishi.
- `apps/api-gateway/src/wholesaler-cabinet/wholesaler-analytics.spec.ts` — TC1, `:id/sales` controlleri bilan bir xil
  son va foiz, TC2, TC3 (403/404, keshdagi javob ham egalikdan keyin), «hamma mahsulot», bo‘sh optovik, mijoz maydoni
  yo‘q, haftalik kesh (yakshanba 23:59:59 — eski, dushanba 00:00 — yangi), bir vaqtdagi so‘rovlar, qisman javob yo‘q,
  geo xatosi, ValidationPipe, namuna izchilligi.
- `apps/checkout-service/src/wholesaler-analytics.integration.spec.ts` (Postgres) — TC1 fixture (Toshkent 8/2, Andijon),
  **kataklar yig‘indisi = `productOrders`** (hamma holat, qaytish yo‘li, davr chegaralari, bir nechta davr), Toshkent
  haftasi chegarasi, bir nechta mahsulot (buyurtma bir marta, upsell qatori, boshqa optovik, eski buyurtma), 400, indeks.
- `apps/lead-service/src/wholesaler-analytics.integration.spec.ts` (Postgres) — sabab bo‘yicha sonlar (boshqa mahsulot,
  davr chegarasi, holat, dublikat, o‘chirilgan kirmaydi), qayta ochilgan lid, 400, qisman indeks rejada.
- `route-roles.spec.ts` — `GET /wholesaler/analytics` faqat WHOLESALER (snapshot o‘zgarmadi: unda ADMIN/SUPERADMIN).

## Test serverda qo‘lda tekshirish

1. Optovik (WHOLESALER) tokeni bilan mahsulot kartasi: `GET /api/v1/wholesaler/products/<id>/sales?from=<D1>&to=<D2>`
   — `orders`, `delivered`, `refused`, `saleRate` ni yozib oling.
2. Shu zahoti `GET /api/v1/wholesaler/analytics?from=<D1>&to=<D2>&productId=<id>` — `total` dagi sonlar 1-qadam bilan
   bir xil («Sonlar `:id/sales` bilan bir xil»). Shu davr va mahsulot bilan bu haftada birinchi so‘rov bo‘lsin (aks
   holda `generatedAt` dagi holat — 4-qadam).
3. TC1: Toshkent shahri (1726) bo‘yicha 8 ta yetkazilgan va 2 ta rad etilgan buyurtma bor davrda `regions` da
   `{"regionSoato":"1726","delivered":8,"refused":2,"saleRate":80}`. TC2: `rejectReasons.items[].share` yig‘indisi 100;
   `ELCHI_REFUSED.count` = `total.refused`.
4. «Haftalik yangilanadi»: so‘rovni takrorlang — `generatedAt` o‘zgarmaydi, `refreshAt` — keyingi dushanba 00:00
   (Toshkent; JSON da UTC `…T19:00:00.000Z`). Yangi son ko‘rish uchun: boshqa davr (masalan `to` ni bir kunga
   o‘zgartiring) yoki gateway qayta ishga tushirilgandan keyin.
5. TC3: boshqa optovikning mahsuloti `productId=<begona>` → 403; mavjud bo‘lmagan ID → 404; ADMIN yoki AFFILIATE token
   bilan → 403. `productId` siz — faqat o‘z mahsulotlari.
6. Javobda mijoz ismi, telefoni, manzili yo‘qligini ko‘ring (faqat viloyat).

## Ochiq savollar

- **Kesh turi** [taklif]: haftalik snapshot (hozirgi) hafta ichida `:id/sales` (jonli) dan orqada qolishi mumkin. Agar
  «sonlar doim bir xil» muhimroq bo‘lsa — qisqa kesh (masalan 1 soat, admin «Natijalar» 5 daqiqa) yoki keshsiz; agar
  «haftalik» muhimroq bo‘lsa — hozirgisi. Bir nechta gateway nusxasida — Redis (`REDIS_URL`) kerak bo‘ladi.
- Operator rad sababining davri — lid kelgan vaqt (S1/S3 hisobotidagi qoida) yoki rad etilgan vaqt? Hozir — kelgan
  vaqt, hozirgi holat.
- Faqat lidning asosiy mahsuloti: rad etilgan lidning upsell mahsuloti boshqa optovikka sanalmaydi; «Noto‘g‘ri»,
  «Bog‘lanib bo‘lmadi», «Dublikat» — rad sababi emas, kirmaydi.
- Elchi rad sababi (Elchi `reason` matni) ko‘rsatilmaydi — bitta `ELCHI_REFUSED` qatori (matnda mijoz gapi bo‘lishi
  mumkin). Elchi toifali sabab bersa — ajratish mumkin.
- «Hamma mahsulot» rejimida o‘chirilgan mahsulot kirmaydi (`:id/sales` ham ularga 404).
