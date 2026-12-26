# BE-95 — Bir buyurtma, ikki posilka (TZ 6.5 BUY-5)

Trello: https://trello.com/c/O0eEOBBr · Ega qarori 2026-12-22 (https://trello.com/c/Y1uRhzgd, 13-savol): **QISMAN** —
qarorga bog‘liq bo‘lmagan qism qilindi; og‘irlik chegarasi (EQ-28) hali yo‘q, shuning uchun u sozlamada va sukut
bo‘yicha **bo‘sh = bo‘linmaydi** (BE-95 gacha bo‘lgan xatti-harakat o‘zgarmaydi).

## Sozlama

| O‘zgaruvchi                | Ma’nosi                                                                       | Sukut          |
| -------------------------- | ----------------------------------------------------------------------------- | -------------- |
| `ORDER_SPLIT_WEIGHT_GRAMS` | Lid buyurtmasining jami og‘irligi shundan (gramm) oshsa — ikki posilkaga bo‘linadi | bo‘sh — bo‘linmaydi |

- checkout-service o‘qiydi; Joi tekshiruvi: butun son 1…1 000 000 yoki bo‘sh (`libs/common/src/config/env.validation.ts`).
- Testlarda chegara sinov qiymati bilan qo‘yiladi (20 kg, `parcel-split.integration.spec.ts`).
- EQ-28 javobi kelgach faqat qiymat qo‘yiladi (`.env.production`) — kod o‘zgarmaydi.

## Qanday ishlaydi

1. **Qachon bo‘linadi** — buyurtma yaratilganda (operator tasdig‘idan keyin, `LeadOrderService.create`). Elchi posilkasi
   tasdiqdan keyin darhol navbatga tushadi (BE-20), shuning uchun qadoqlashda bo‘lish kech bo‘lardi.
   Shart: chegara sozlangan, jami og‘irlik > chegara va kamida 2 dona.
2. **Jadvallar** (`checkout` migratsiyasi `1800000095100-be95-parcel-split`):
   - `parcel.parcel_seq` / `parcel_count` — 1/2 va 2/2 (bo‘linmagan — 1/1); bo‘lingan buyurtmada tartib raqami noyob.
   - `parcel.subtotal`, `cod_amount`, `delivery_fee` — har posilkaniki.
   - `sales_order_item.split_of` — ikki posilkaga bo‘lingan tovar qatorining 2-bo‘lagi asl qatorga bog‘lanadi.
   - `fulfillment_task` — har posilkaga o‘z vazifasi (buyurtma bo‘yicha noyoblik olib tashlandi).
   - Ombordagi band — o‘zgarmaydi: butun buyurtma bo‘yicha bitta.
3. **Elchi** (`integration` migratsiyasi `1800000095101-be95-parcel-request-seq`):
   - `order.status.changed` («Tasdiqlandi») ga `parcels[]` qo‘shildi (faqat bo‘lingan buyurtmada): har posilka tovarlari,
     COD i va yetkazish summasi. `items` va `codAmount` — har doim butun buyurtma (moliya o‘zgarmaydi).
   - `parcel_request` noyobligi `(order_id, parcel_seq)` bo‘yicha — **BE-20 idempotentligi posilka raqami bo‘yicha**:
     takroriy «Tasdiqlandi» uchinchi posilka yaratmaydi (TC3).
   - Elchi kaliti: 1-posilka `mp-order:<id>` (o‘zgarmagan), 2-posilka `mp-order:<id>-p2`. Webhook DTO va
     `leadOrderIdFromElchiRef` ikkalasini bitta buyurtmaga bog‘laydi.
   - `elchi.parcel.*` xabarlarida `parcelSeq` (2-posilka uchun); checkout shu posilka qatoriga yozadi.
   - «Bekor qilindi» ikkala posilkani bekor qiladi; «Bekor» «Tasdiqlandi» dan oldin kelsa — posilka ochilmaydi.
4. **Ombor** (BE-19): yig‘ish ro‘yxatida ikki qator (bitta buyurtma raqami, `parcel.seq/count`, posilka COD i).
   Buyurtma «Qadoqlandi» — ikkala posilka qadoqlanganda; «Elchi’ga topshirildi» (band chiqimga) — ikkalasi
   topshirilganda, bir marta.
5. **Yorliq**: har posilkaga alohida yorliq, o‘ng yuqorida **«POSILKA 1/2»**, «POSILKA 2/2»; buyurtma raqami ikkalasida
   bir xil. Buyurtma yorlig‘i ikkala posilka Elchi’da yaratilgandan keyin chiqadi (bitta PDF, 2 sahifa); partiyada ham
   ikkalasi.
6. **Buyurtma holati** (Elchi webhooki, BE-21): oldinga holatlar (yo‘lda, yetkazildi, pul o‘tkazildi) avval posilkaga
   (`parcel.elchi_progress`) yoziladi, buyurtma **eng orqada qolgan posilka** holatiga o‘tadi. Ikkalasi yetkazilganda —
   «Yetkazildi» (TC2). Kutilayotgan xabar jurnalda `NOOP` va izoh «bo‘lingan buyurtma: …».
7. **Moliya taqsimoti — bir marta**: moliya kodi o‘zgarmagan. Buyurtma «Yetkazildi» ga bir marta o‘tadi → bitta
   `order.status.changed` DELIVERED → mavjud idempotent taqsimot (BE-22). Hodisadagi tovarlar bo‘linmagan
   buyurtmadagidek (bo‘lingan qator `split_of` bo‘yicha yig‘iladi) — taqsimot summalari o‘zgarmaydi.

8. **Pul (Elchi `paid` / `partly_paid`)**: har posilka summasi `parcel.elchi_paid` ga yoziladi; moliyaga buyurtma
   bo‘yicha BITTA yig‘ma `finance.cod.settled` — hamma posilka puli kelganda (moliya buyurtma kutgan summa bilan
   solishtiradi; moliya kodi o‘zgarmagan). Bir posilka puli kelganda — hech narsa yuborilmaydi.
9. **Bekor qilish**: bir posilka Elchi’ga topshirilgan, ikkinchisi omborda — buyurtma bekor qilinmaydi (409; Elchi
   «bekor» xabari — NOOP), band butunicha bo‘shab ketmasin.
10. **Admin «Elchi’ga qayta yuborish»** — rad etilgan har posilka (masalan, faqat 2-posilka) qayta navbatga;
    **«Elchi’dan holatni so‘rash»** — eng orqada qolgan posilka bo‘yicha (`mp-order:<id>-p2` bilan).
11. **Qaytarish rad etilsa** «Pul o‘tkazildi» faqat hamma posilka puli kelgan bo‘lsa; ombor qaytishlari ro‘yxatida
    bo‘lingan buyurtma bitta qator.

## [taklif]lar (ega tasdiqlashi kerak)

1. **Mahsulotlarni qanday taqsimlash**: donalar og‘iridan boshlab navbat bilan yengil posilkaga (teng bo‘lsa —
   kam donali, so‘ng 1-posilka). Ikki posilka og‘irligi imkon qadar teng; bitta tovar qatorining donalari ikki
   posilkaga bo‘linishi mumkin (masalan, 5 × 6 kg → 3 + 2).
2. **COD**: har posilkada o‘z tovarlari summasi, yetkazish haqi — 1-posilkada (jami = buyurtma COD i).
3. **Har doim ikki posilka**: bo‘lingandan keyin ham posilka chegaradan og‘ir bo‘lsa — uchinchisi yo‘q (karta: ikki).
4. **Bitta dona** chegaradan og‘ir bo‘lsa — bo‘linmaydi.
5. **Holat qoidasi**: buyurtma eng orqadagi posilka bo‘yicha — «Yo‘lda» ikkalasi yo‘lga chiqqanda, «Yetkazildi» ikkalasi
   yetkazilganda, «Pul o‘tkazildi» ikkalasining puli kelganda.
6. **Yorliq**: buyurtma yorlig‘i ikkala posilka tayyor bo‘lganda (bittasi bo‘lmasa — 409, sababida «2/2»).

## EQ-28 dan keyin qoladigan ish

- `ORDER_SPLIT_WEIGHT_GRAMS` qiymatini prodda qo‘yish (Dilshod hududi).
- **Salbiy tarmoq**: bitta posilka rad etilsa / qaytsa / Elchi bekor qilsa, ikkinchisi yetkazilgan bo‘lsa — hozir
  buyurtma butunicha rad/qaytish tarmog‘iga o‘tadi (BE-95 gacha bo‘lgan qoida), yetkazilgan posilka moliyaga
  yozilmaydi. Qisman yetkazish qoidasi (qisman taqsimot, qisman qaytish) EQ-28 javobidan keyin.
- **Moliya Elchi sverkasi** (`elchi-check`, posilka bo‘yicha Elchi summasi): bo‘lingan buyurtmada ikki posilka —
  sverka buyurtma bo‘yicha yig‘ishi moliya tomonida (BE-110 bilan kelishib). Rad to‘lovi (`extra_cost`) ikki posilkada —
  hozir posilka bo‘yicha alohida.
- Admin ro‘yxati va tafsilotida buyurtma bitta qator (1-posilka vazifasi va posilkasi ko‘rsatiladi; «birinchi tovar»
  ustunida bo‘lingan qatorning 1-bo‘lagi soni).
- Qaytarish (BE-44) bo‘lingan qatorda `productId` bo‘yicha emas, `orderItemId` bilan; SMS kuzatuv havolasi va
  `order_fact.shipment_id` — 1-posilka; admin ro‘yxatida «sotuvchilar soni»/qatorlar soni bo‘lingan buyurtmada 2.
- Deploy tartibi: avval elchi-integration (BE-95), keyin sozlama qo‘yiladi — eski integratsiya `parcels[]` ni
  bilmaydi.
- Admin/optovik ko‘rinishlarida (buyurtma tafsiloti, problem-orders, optovik paneli) ikkinchi posilka raqami va
  holatini ko‘rsatish; qaytarish (BE-44) — posilka bo‘yicha.
- Agar EQ-28 boshqa bo‘lish usulini tanlasa (masalan, qatorni bo‘lmaslik yoki 2 dan ortiq posilka) —
  `planParcelSplit` (`apps/checkout-service/src/parcel-split.ts`) o‘zgaradi, qolgan oqim o‘sha.
- **Qaytganlarni qabul akti** (BE-25 FE-18): qabul buyurtma bo‘yicha — ikkinchi posilka skani `DUPLICATE`, kuryer ro‘yxatidagi
  son posilka bo‘yicha bo‘lsa akt `SHORT`; posilka bo‘yicha qabul (`return_receipt_line`) kerak bo‘ladi.
- **Oraliq holat**: 1-posilka topshirilgan, 2-si omborda — hozir bekor qilish taqiqlangan [taklif]. Mijoz voz
  kechsa qanday yo‘l (2-posilkani alohida bekor qilish) — ega qarori.
- Qadoqlashda qayta bo‘lish (haqiqiy tortilgan og‘irlik bo‘yicha) — hozir yo‘q.

## Testlar

- `apps/checkout-service/src/parcel-split.spec.ts` — bo‘lish rejasi, sozlama, pul (unit).
- `apps/checkout-service/src/parcel-split.integration.spec.ts` — TC1 (2 posilka, yorliqlar 1/2, 2/2, bitta buyurtma
  raqami), ombor darvozasi, TC2 (ikkalasi yetkazilganda «Yetkazildi», DELIVERED hodisasi bitta, taqsimot butun buyurtma).
- `apps/elchi-integration/src/parcel-split.integration.spec.ts` — TC3 (takroriy hodisa uchinchi posilka yaratmaydi),
  Elchi kalitlari, bekor qilish.
