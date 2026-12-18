# BE-61: optovik kabineti — buyurtmalar (tovar taqdiri) va qaytganlar ro‘yxati

Trello: [BE-61] Optovik: buyurtmalar (tovar taqdiri) va qaytgan tovar ro‘yxatlari API si (TZ 6.9 OPT-3). Bog‘liq:
BE-30 (panel OPT-3), BE-57 (OT-akt), BE-25 12-tur (mahsulot kartasi «Sotuv»/«Qaytganlar», upsell qatori qoidasi).
`[taklif]` — ega tasdiqlashi kerak bo‘lgan qaror (Uzum Market sotuvchi kabinetiga yaqin variant tanlandi).

## Yo‘llar

| Yo‘l | Rol | So‘rov | Javob |
|---|---|---|---|
| `GET /wholesaler/orders` | WHOLESALER | `status?`, `from?`, `to?`, `productId?`, `page?` (1), `limit?` (20, ≤ 100) | `{items, total, page, limit, counts, units}` |
| `GET /wholesaler/returns` | WHOLESALER | `kind?`, `from?`, `to?`, `productId?`, `page?`, `limit?` | `{items, total, page, limit, counts, acts}` |

- Optovik — JWT foydalanuvchisining optovigi (`catalog.wholesaler.me`), so‘rovdan olinmaydi; `wholesalerId` yuborilsa —
  400 (`forbidNonWhitelisted`). Boshqa optovik buyurtmasi ko‘rinmaydi (TC3). Optovik yozuvi yo‘q — 403.
- Davr ixtiyoriy, Toshkent kunlari (ikkalasi ham kiradi); bittasi berilsa — o‘sha tomondan chegara. `from > to`, mavjud
  bo‘lmagan sana — 400 `details[from|to]`. Sahifalangan ro‘yxat — davr uzunligi cheklanmagan.
- Boshqa optovik mahsuloti `productId` bilan — bo‘sh ro‘yxat (403 emas: ro‘yxat filtri).

## Buyurtmalar

Qator — buyurtmadagi optovikning **bitta mahsuloti** (o‘z qatorlari yig‘indisi; odatda buyurtmaga bitta qator):
`orderId`, `orderNumber` (`L-…`), `createdAt` (buyurtma sanasi — admin ro‘yxati bilan bir xil), `productId`,
`productName` (buyurtma paytidagi nom), `quantity`, `regionName`, `status` (yorliq), `orderStatus` (aniq T5 holati),
`amount`.

Yorliq (`status`) — hozirgi holat; har holat aynan bitta yorliqda:

| Yorliq | Holatlar |
|---|---|
| `WAREHOUSE` | CONFIRMED, PICKING, PACKED |
| `TRANSIT` | HANDED_TO_ELCHI, IN_TRANSIT |
| `DELIVERED` | DELIVERED, REMITTED, SETTLED, RETURN_REQUESTED |
| `REFUSED` | REFUSED; RETURNING / RETURNED_GRADED — holat jurnalida qabul qilingan `REFUSED` bo‘lsa |
| `RETURNED` | RETURNING / RETURNED_GRADED — yetkazilgandan keyin mijoz qaytargan (qaytarish tasdiqlangan) |
| `CANCELLED` | CANCELLED |

- `counts` — qatorlar, `units` — dona; ikkalasi yorliqsiz (davr va mahsulot bo‘yicha), har kalit doim (0 bilan), `ALL`.
- `amount` — optovikka summa: bazaviy narx × dona, butun so‘m (`base_price` BIGINT nusxasi, moliya taqsimoti
  `WHOLESALER_BASE` bilan bir formula). Yetkazilganda optovikka yoziladi, mijoz olmasa yoki bekor bo‘lsa yozilmaydi,
  mijoz qaytarsa teskari yoziladi. Narx nusxasi yo‘q eski qator — null.

### Panel bilan bir son (TC4)

Panel «sotilgan» (`stockTotals.sold`, mahsulot bo‘yicha `stock[].sold`) — moliyadagi yetkazilgan va teskari yozilmagan
`WHOLESALER_BASE` donasi (`finance.wholesaler.sold-units`). Ro‘yxatda filtrsiz `units.DELIVERED` (mahsulot bo‘yicha —
`productId` bilan) aynan shu son: `DELIVERED` yorlig‘i — moliya yetkazildi hodisasida yozadigan va qaytarishda teskari
yozadigan holatlar to‘plami. Shuning uchun mahsulot kartasi «Sotuv» dan farqli, mijoz qaytargani `DELIVERED` da emas,
alohida `RETURNED` da (kartada `delivered` — «mijoz pulini to‘lagan», keyin qaytargani ham; puli `reversedOrders` da).

Tenglik haqiqiy ledger bilan sinalgan: `test/be61-wholesaler-orders-panel.integration.spec.ts` (checkout va moliya — har
biri o‘z bazasida; HOLD, AVAILABLE, qaytarish so‘ralgan, upsell qatori, boshqa optovik, rad, yo‘ldagi, mijoz qaytargani).
Farq faqat quyidagilarda bo‘lishi mumkin: (1) yetkazildi hodisasi moliyaga yetib borguncha (outbox, soniyalar);
(2) bazaviy narxi 0 qator (moliya yozmaydi). Lid buyurtmasida mijoz qaytarishi hozir faqat to‘liq (`lead-return.service`)
— qisman qaytarish paydo bo‘lsa, bu qoida qayta ko‘riladi.

## Qaytganlar

Qator — qaytish yo‘lidagi buyurtmadagi optovikning bitta mahsuloti:

- `kind`: `REFUSED` — mijoz olmadi (holat `REFUSED` yoki jurnalda qabul qilingan `REFUSED`), `CUSTOMER_RETURN` —
  yetkazilgandan keyin mijoz qaytardi.
- `stage`: `AT_COURIER` (`REFUSED`, posilka Elchi’da), `SORTING` (`RETURNING`), `SORTED` (`RETURNED_GRADED`) — qoldiq
  sahifasi «qaytmoqda» va mahsulot kartasi «Qaytganlar» bilan bitta qoida.
- `returnedAt` — qaytish yo‘liga kirgan vaqt (jurnaldagi birinchi qabul qilingan `REFUSED` yoki `RETURNING`; jurnal yo‘q
  — buyurtma yangilangan vaqti). Davr filtri va tartib (yangisi tepada) shu bo‘yicha.
- `amount` — `CUSTOMER_RETURN` da teskari yoziladigan bazaviy summa, `REFUSED` da null (optovikka yozilmagan).
- `sorting` (faqat `SORTED`, ombor natijasi topilmasa null): `restocked` (yaroqli — omborga qaytdi), `defective`,
  `sortedAt`, `defectAct` (brak bo‘lsa `BA-…`, PDF `/wholesaler/stock/acts/BA-….pdf`), `handedToWholesaler` (shu brakdan
  topshirilgan OT-akt bilan optovikka qaytarilgani), `returnAct` (shu brak kirgan imzo kutayotgan yoki topshirilgan
  oxirgi `OT-…`). Yig‘indi — shu buyurtmadagi shu mahsulot variantlari bo‘yicha. Omborchi izohi chiqmaydi.
- `counts` — `{ALL, REFUSED, CUSTOMER_RETURN}`, tur filtrisiz.
- `acts` — optovikning OT-aktlari (BE-57: brak va qaytarib olish), imzo kutayotgan va topshirilgan, yangisi tepada,
  50 tagacha, filtrlarga bog‘liq emas: `{id, number, status, createdAt, handedAt, quantity, defective, lotReturn, lines,
  signed}`; PDF — `GET /wholesaler/stock/acts/OT-….pdf`.
- Qisman javob yo‘q: checkout yoki ombor javob bermasa — xato (5xx), «saralanmoqda» natijasiz ko‘rsatilmaydi.

## Upsell aralash buyurtma va mijoz ma’lumoti

- Qator optovigi — `sales_order_item.wholesaler_id` (eski qatorda — posilka optovigi), BE-25 12-tur qoidasi: boshqa
  optovik buyurtmasidagi o‘z upsell qatori ko‘rinadi, o‘z buyurtmasidagi boshqa optovik qatori — yo‘q. Summa, dona va
  saralash natijasi ham faqat o‘z qatorlaridan.
- Javobda mijoz ismi, telefoni, manzili va tumani yo‘q (TC2). Viloyat nomi — integration geo keshidan (1,5 s; javob
  bermasa null, ro‘yxat ochilaveradi) [taklif — viloyat mijoz shaxsiy ma’lumoti emas, optovikka talab geografiyasi].

## Ichki RPC lar

`checkout.wholesaler.orders`, `checkout.wholesaler.returns`, `inventory.wholesaler.order-inspections`,
`inventory.wholesaler.return-acts` (`WHOLESALER_ORDERS_RPC`). Kirish ichki tekshiriladi (400 `details[field]`).
Migratsiya, env va yangi hodisa yo‘q.

## Qabul qilingan qarorlar [taklif]

1. Viloyat ko‘rsatiladi (karta izohi), tuman — yo‘q.
2. Qator — buyurtma × mahsulot; bitta buyurtmada optovikning ikki mahsuloti bo‘lsa — ikki qator.
3. Mijoz qaytargani alohida `RETURNED` yorlig‘ida (TC4 uchun `DELIVERED` panel bilan teng bo‘lsin).
4. `RETURN_REQUESTED` — `DELIVERED` da (pul hali yozilgan, qaror kutilmoqda) va «Qaytganlar» da yo‘q: rad etilishi mumkin.
5. Buyurtmalar davri — buyurtma sanasi, qaytganlar davri — qaytish yo‘liga kirgan kun.
6. OT-aktlar ro‘yxati 50 tagacha va filtrsiz (aktda bir necha buyurtma va mahsulot bo‘ladi).

## Ochiq savollar va keyingi ish

- Hajm oshsa `checkout.sales_order_item (wholesaler_id)` qisman indeksi kerak bo‘ladi (hozir posilka optovigi va
  qatorlar to‘liq ko‘rib chiqiladi; MVP hajmida yetarli) — alohida kichik migratsiya.
- Frontend: `units.DELIVERED` ni panel «sotilgan» bilan solishtirish uchun ishlatish mumkin; `orderStatus` — yorliq
  ichidagi aniq holat belgisi.

## Qo‘lda tekshiruv (test server)

1. TC1: optovik tovari bilan 3 ta lid buyurtma (masalan, biri omborda, biri yo‘lda, biri yetkazilgan) → `GET
   /wholesaler/orders` da 3 qator, `status` lar to‘g‘ri, `counts` mos.
2. TC2: javob JSON ida mijoz telefoni, ismi, ko‘cha/uy va tuman yo‘q; viloyat bor.
3. TC3: ikkinchi optovik tokeni bilan — birinchi optovik buyurtmalari yo‘q; `?wholesalerId=` — 400.
4. TC4: `GET /wholesaler/dashboard` `stockTotals.sold` = `GET /wholesaler/orders` (filtrsiz) `units.DELIVERED`;
   mahsulot bo‘yicha `stock[].sold` = `?productId=` bilan `units.DELIVERED`.
5. Qaytganlar: rad etilgan posilka `REFUSED/AT_COURIER`, ombor saralagach `SORTED` va `sorting`; brak OT-aktga kirgach
   `returnAct`, topshirilgach `handedToWholesaler` va `acts` da `HANDED`.
