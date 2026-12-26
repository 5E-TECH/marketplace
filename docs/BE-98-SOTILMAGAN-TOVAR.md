# BE-98: 90 kun sotilmagan tovar — optovikka haftalik ro‘yxat va qaytarib olish taklifi (TZ 6.6 OMB-8)

Trello: [BE-98] 90 kun sotilmagan tovar: optovikka haftalik ro‘yxat va qaytarib olish taklifi (OMB-8). Optovik har
dushanba kabinet xabarida 90 kundan beri sotilmagan partiyalari ro‘yxatini oladi, kabinetda shu ro‘yxatni ko‘radi va
istalgan partiyani mavjud yo‘l (BE-25/BE-57) bilan qaytarib olishni so‘raydi. Admin hamma optovik ro‘yxatini ko‘radi.
`[taklif]` — ega tasdiqlashi kerak bo‘lgan qaror (Uzum Market’ga yaqin variant tanlandi).

## Ta’rif [taklif]

Partiya — kabinetdagi partiya (`GET /wholesaler/stock/lots` qatori: `RECEIVED`/`DISCREPANCY` postavka qatori). Ro‘yxatga
kiradi, agar:

1. qoldig‘i bor va sotuvda (`status = ON_SALE`; qoldiq — kabinetdagi `onHand` bilan bir hisob);
2. **sotuvsiz kunlar ≥ 90**: `bugun − max(qabul kuni, SKU ning oxirgi sotuvi kuni)`, Toshkent kuni bilan.

Ya’ni «qabulidan 90 kun o‘tgan va shu davrda sotuv yo‘q» va «oxirgi sotuvdan 90 kun o‘tgan» bitta qoida: qabuldan keyin
sotuv bo‘lmagan bo‘lsa — qabuldan sanaladi, bo‘lgan bo‘lsa — oxirgi sotuvdan. 89 kun — kirmaydi, 90 — kiradi.

- **Sotuv** — omborda buyurtmani Elchi’ga topshirish (`stock_movement.type = COMMIT`). Inventory dagi SKU sotuvining yagona
  belgisi; moliyadagi «yetkazildi» ga qaraganda erta, lekin tovar harakatda ekanini ko‘rsatadi (posilka qaytsa ham).
- Sotuv **SKU (variant) bo‘yicha**, partiya bo‘yicha emas: bir SKU partiyalari almashinuvchan (chiqim muddati yaqin /
  eski partiyadan, muddatsiz qoldiq eng yangi qatorlarga taqsimlanadi), shuning uchun «SKU sotilyapti» — uning hech bir
  partiyasi «sotilmagan» emas.
- Muddati sabab sotuvdan chiqqan partiya (`WITHDRAWN`) kirmaydi — u talab sababli emas, muddat sababli turibdi va
  optovik BE-58 xabarini (qaytarib olish havolasi bilan) olgan.
- Qoldig‘i 0 partiya kirmaydi.

## API

| Yo‘l | Kim | Nima |
|---|---|---|
| `GET /wholesaler/stock/stale-lots?productId=` | optovik (har qanday holatda, panel kabi) | Faqat o‘z partiyalari, eng uzoq sotilmagani tepada, 500 tagacha |
| `GET /admin/inventory/stale-lots?wholesalerId=&productId=&page=&limit=` | admin, superadmin, omborchi | Hamma optovik, filtr, sahifa (`limit` ≤ 100), `wholesalerName` katalogdan |
| `POST /admin/inventory/stale-lots/notify` | admin, superadmin | Haftalik xabarni hozir yuborish (cron bilan bir xil ish); audit `inventory.stale-lots.notify` |
| `POST /wholesaler/stock/lots/{id}/return-request` | faol optovik | **Mavjud** qaytarib olish so‘rovi (BE-25/BE-57), `id` — ro‘yxatdagi `id`, `quantity` 1…`onHand` |

Ro‘yxat qatori (`WholesalerStaleLotDto`; admin qatorida `wholesalerId`, `wholesalerName` ham): `id` (postavka qatori),
`number` (`PS-…`), `stockLotId`, `batch`, `productId`, `productName`, `sku`, `variantId`, `receivedAt`, `lastSaleAt`
(SKU ning oxirgi sotuvi; yo‘q — null), `daysWithoutSale`, `onHand` (partiya yacheykalarga bo‘lingan bo‘lsa —
hamma bo‘lagi), `totalOnHand` (`onHand` ga teng; pullik saqlash shu songa, [BE-118](BE-118-PULLIK-SAQLASH.md)),
`expiryDate`, `notifiedAt` (partiya kirgan oxirgi haftalik xabar), `returnRequest` (ochiq so‘rov `RR-…` yoki null). Javobda `staleDays: 90`.

Qaytarib olish oqimi yangidan yozilmagan: so‘rov `REQUESTED` bo‘ladi, admin `GET /admin/inventory/lot-return-requests`
da ko‘radi, kun belgilaydi yoki rad etadi, ombor OT-akt bilan topshiradi (BE-57).

## Haftalik xabar

- Har dushanba 09:00 (Toshkent) [taklif], bitta nusxada (`runAsLeader`, qulf `inventory-stale-lots-weekly`; qo‘lda
  ishga tushirish ham shu qulf bilan — bir vaqtda bittasi, ikkinchisi `ran: false`).
- Har optovikka bitta hodisa `inventory.lot.stale-weekly` (outbox, BE-68), `eventId` =
  `stale-lots:<optovik>:<hafta dushanbasi>`. Partiya bir haftada bir marta — `inventory.stale_lot_notice`
  (`UNIQUE (shipment_item_id, week_start)`); optovik shu hafta xabar olgan bo‘lsa, qayta ishga tushirishda (cron qayta,
  admin qo‘lda) **hech narsa yozilmaydi** — hafta o‘rtasida yangi sotilmagan partiya chiqsa ham, u keyingi dushanbada.
- Ochiq qaytarib olish so‘rovi bor partiya xabarga kirmaydi (ro‘yxatda «so‘rov yuborilgan» bilan turadi).
- Har hafta qayta: partiya sotilmaguncha, qaytarilmaguncha yoki so‘ralmaguncha har dushanba ro‘yxatda [taklif].
- notification: `StaleLotsMessagesController` — kabinet xabari `lot_stale_weekly` (shablon, admin «Xabar shablonlari» da
  tahrirlaydi), faqat kabinet, SMS yo‘q [taklif]; `processOnce` (consumer `notification.lot-stale-weekly`) va
  `dedupeKey` `stale-lots:<optovik>:<hafta>:user:<egasi>` — takror hodisa ikkinchi xabar bermaydi. Qabul qiluvchi —
  optovikning kabinet egasi (katalog): optovik faqat o‘z partiyalarini oladi.

Namuna (standart shablon):

- «Sotilmayotgan tovar: 2 ta partiya» — 90 kundan beri sotilmagan 2 ta partiya, jami 30 dona: «Termos 1 l» (PS-000101,
  10 dona, 129 kun); «Termos 2 l» (PS-000102, 20 dona, 128 kun). Qaytarib olishni so‘rashingiz mumkin — Qoldiq →
  Sotilmayotgan tovar.
- Matnda 5 ta partiya, ko‘p bo‘lsa «va yana N ta»; `data.lots` da hodisadagi hammasi (50 tagacha) va har biriga
  `returnRequest {label: 'Qaytarib olishni so‘rash', method: 'POST', path: '/wholesaler/stock/lots/{lotId}/return-request'}`,
  `data.listPath` = `/wholesaler/stock/stale-lots`.

Hodisa maydonlari — `docs/EVENTS.md` (`inventory.lot.stale-weekly`).

## Baza

Migratsiya `apps/inventory-service/src/migrations/1800000009800-stale-lot-notice.ts` (`StaleLotNotice1800000009800`,
inventory `database.ts` ro‘yxati oxirida):

- `inventory.stale_lot_notice` — `week_start`, `wholesaler_id`, `shipment_item_id`, xabar paytidagi `on_hand`,
  `days_without_sale`, `created_at`; `UNIQUE (shipment_item_id, week_start)`, indeks `(wholesaler_id, week_start)`.
- `stock_movement` ga qisman indeks `(variant_id, created_at) WHERE type = 'COMMIT'` — SKU ning oxirgi sotuvi indeksdan.

## Qarorlar [taklif]

1. 90 kunni sanash: `bugun − max(qabul kuni, SKU ning oxirgi COMMIT kuni)` (yuqoridagi «Ta’rif»). Ega tasdiqlaydi
   (kartadagi izoh).
2. Sotuv — `COMMIT` (Elchi’ga topshirish), SKU bo‘yicha.
3. Faqat `ON_SALE` partiya; muddati sabab chiqqani — BE-58 xabarida.
4. Haftalik ish dushanba 09:00 (Toshkent); optovikka haftasiga bitta xabar, partiyalar ro‘yxati bilan (har partiyaga
   alohida xabar emas).
5. Ochiq qaytarib olish so‘rovi bor partiya xabarga kirmaydi, ro‘yxatda qoladi.
6. Admin ro‘yxatini omborchi ham ko‘radi (qaytarib olish so‘rovlari ro‘yxati kabi); qo‘lda yuborish — admin, superadmin.
7. Faqat kabinet xabari, SMS yo‘q.

## Test serverda qo‘lda tekshirish

Oldin: inventory, notification va api-gateway yangilangan, inventory migratsiyasi o‘tgan. A va B — kabineti bor ikki
optovik. Qabul sanasini o‘tmishga surish (test bazasida, `psql`):

```sql
UPDATE inventory.inbound_shipment SET received_at = now() - interval '91 days' WHERE id = <postavka ID>;
```

1. **TC1** (91 kun → ro‘yxatda): A optovikning muddatsiz mahsuloti postavkasini qabul qiling, `received_at` ni 91 kun
   oldinga suring (shu SKU ning so‘nggi 90 kunda Elchi’ga topshirilgani bo‘lmasin). A tokeni bilan
   `GET /wholesaler/stock/stale-lots` — partiya `daysWithoutSale: 91`, `onHand` > 0, `returnRequest: null`. Admin
   `GET /admin/inventory/stale-lots?wholesalerId=<A>` — o‘sha partiya, `wholesalerName` bilan.
2. **TC2** (60 kun → yo‘q): boshqa postavkani 60 kun (va 89 kun) oldinga suring — ro‘yxatda yo‘q. 30 kun oldin sotilgan
   SKU ning eski (200 kunlik) partiyasi ham yo‘q.
3. **Begona optovik:** B tokeni bilan `GET /wholesaler/stock/stale-lots` — A partiyasi yo‘q; B tokeni bilan
   `POST /wholesaler/stock/lots/<A partiyasi>/return-request` — 404.
4. **Haftalik xabar:** admin `POST /admin/inventory/stale-lots/notify` — `{ran: true, wholesalers: ≥1, lots: ≥1}`;
   ~10 s ichida A kabinetida (`GET /notifications`) «Sotilmayotgan tovar: N ta partiya» (`lot_stale_weekly`,
   `data.lots[].returnRequest.path`); B kabinetida A partiyalari yo‘q. Yana `POST …/notify` — `wholesalers: 0`, A
   kabinetida ikkinchi xabar yo‘q. Ro‘yxatda partiyaning `notifiedAt` i to‘ldirilgan.
5. **TC3** («Qaytarib olish» → REQUESTED): A tokeni bilan ro‘yxatdagi `id` bo‘yicha
   `POST /wholesaler/stock/lots/<id>/return-request` `{"quantity": <onHand>}` — 201, `status: REQUESTED`; ro‘yxatda
   `returnRequest.status = REQUESTED`; admin `GET /admin/inventory/lot-return-requests` da so‘rov bor.

Avtomat testlar (PostgreSQL bilan):
`apps/inventory-service/src/stale-lots.integration.spec.ts` (89/90/91/60 kun, oxirgi sotuv, qoldiqsiz va muddati sabab
chiqqan partiya, begona optovik, admin filtri, haftalik xabar va takror, yetakchi qulf, ro‘yxatdan so‘rov),
`apps/notification-service/src/stale-lots-messages.integration.spec.ts` (xabar matni va `data`, takror hodisa, faqat o‘z
optovigiga, shablon tahriri, katalog xatosi), `apps/api-gateway/src/wholesaler-cabinet/wholesaler-stale-lots.spec.ts`
(optovik JWT dan, admin nomlari, qo‘lda ishga tushirish va audit), `apps/api-gateway/src/auth/route-roles.spec.ts`.

## Deploy

- inventory migratsiyasi. notification-service inventory bilan birga yoki oldin yangilansin (aks holda yangi hodisa
  notification’da handlersiz ack qilinadi — xabar yo‘qoladi, partiya belgisi qo‘yilgan bo‘ladi; keyingi hafta qayta
  keladi). api-gateway — yangi yo‘llar.

## Ochiq savollar (ega)

1. 90 kun ta’rifi (yuqoridagi) va «sotuv» = Elchi’ga topshirish to‘g‘rimi, yoki moliyadagi «yetkazildi» bo‘yicha sanash
   kerakmi?
2. Haftalik xabar kuni va vaqti (dushanba 09:00) va SMS kerakmi?
3. Muddati sabab sotuvdan chiqqan partiya ham haftalik ro‘yxatga kirsinmi?
4. Admin (yoki superadmin) ham haftalik umumiy xabar olsinmi (hozir faqat ro‘yxat API)?
