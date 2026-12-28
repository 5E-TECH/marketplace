# BE-142 (1-qism): buyurtma pul izi va posilka navbati xatosi

Holat: 2026-12-28. Baza o‘zgarmaydi (migratsiya yo‘q), faqat o‘qish.

## `GET /admin/finance/orders/{number}/trail` (FE-42 §5)

- Raqam `L-1071` yoki `1071`. Boshqa shakl — 400. Buyurtma yo‘q — 404 `ORDER_NOT_FOUND`.
- Rollar: FINANCE, ADMIN, SUPERADMIN. OPERATOR, AFFILIATE va qolganlar — 403.
- Manbalar:
  - checkout `checkout.admin.order-trail` — buyurtma, summalar, holat vaqtlari (`order_status_history` dagi qabul qilingan o‘tishlar), sotuvchi ismi va oqim kodi;
  - finance `finance.order.trail` — ledger yozuvlari vaqt tartibida, egali hisoblar qoldig‘i, Elchi o‘tkazmasining oxirgi qatori (bitta REPEATABLE READ snapshot, 8 s);
  - katalog — optovik nomi. Ismlar kelmasa null, sahifa baribir ochiladi.
- `entries` texnik COD_CLEARING hisobisiz (frontend taklifidagidek). `entriesTotal` — hamma yozuvlar yig‘indisi COD_CLEARING bilan, to‘g‘ri buyurtmada doim 0 (TC4) [taklif].
- `cash` — Elchi o‘tkazmasi kelgandagina; `visibleDelivery` va `hiddenDelivery` checkout dan (`delivery_shown`, `delivery_cost − delivery_shown`).
- `deliveryMode`: bazadagi SEPARATE → FULL [taklif]. `deliveryPoint`: ADDRESS → DOOR.
- `returnedAt` — qaytgan tovar omborda baholangan vaqt (RETURNED_GRADED) [taklif].
- `duplicates` hozircha doim bo‘sh: takroriy webhook yozilmaydi, bu BE-142 ning 2-qismi.
- `receipt` — null: chek ma’lumoti backendda saqlanmaydi.

## `GET /admin/integration/shipments` — qatorda `queue` (FE-37 §1.4)

- `integration.parcel-queue.state` — sahifadagi posilkalar uchun bitta RPC (≤ 100), buyurtma va posilka raqami (`parcelSeq`, BE-95) bo‘yicha.
- `queue`: `status`, `attempts`, `lastError` (≤ 300 belgi), `lastErrorCode`, `lastAttemptAt`, `nextAttemptAt`.
- `lastErrorCode` alohida ustun emas, xato matnidan olinadi: Elchi HTTP holati (`503`, `400`) yoki `TIMEOUT`, aniqlanmasa null [taklif].
- `lastAttemptAt` — qator oxirgi o‘zgargan vaqt (urinish bo‘lgan bo‘lsa) [taklif]; `nextAttemptAt` faqat navbatda turgan so‘rovda.
- Integratsiya 3 s da javob bermasa ro‘yxat ochiladi, `queue` null.
- Qatorga `parcelSeq` ham qo‘shildi.
