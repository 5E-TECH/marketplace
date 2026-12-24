# BE-25 · FE-18: ombor — Elchi’dan qabul akti, saralanganlar, brak aktlari va rasmlari

Trello: [BE-25] API shartnomasi — FE-18 bo‘lagi. Frontend (`Marketplace-FrontEnd`, `docs/api-taklif/fe-18-ombor-qaytganlar.md`
§3.2–§4.3) mock bilan ishlatayotgan 10 ta yo‘l endi backendda bor. `[taklif]` — ega tasdiqlashi kerak bo‘lgan qaror.

## Yo‘llar

| Yo‘l | Rollar | Tana | Javob |
|---|---|---|---|
| `GET /warehouse/returns/graded?date=` | ADMIN, WAREHOUSE, SUPERADMIN | — | `GradedReturnsDto` |
| `POST /warehouse/returns/{orderId}/photos` | WAREHOUSE, SUPERADMIN | multipart `files` (2 tagacha) | 201 `ReturnDefectPhotosResultDto` |
| `GET /warehouse/defect-acts` | ADMIN, WAREHOUSE, SUPERADMIN | — | `WarehouseDefectActsDto` |
| `GET /warehouse/return-receipts?date=` | ADMIN, WAREHOUSE, SUPERADMIN | — | `{items, atCourier}` |
| `POST /warehouse/return-receipts` | WAREHOUSE, SUPERADMIN | `{elchiListNo?, expectedCount?}` | 201 `ReturnReceiptDto` |
| `POST /warehouse/return-receipts/{id}/scans` | WAREHOUSE, SUPERADMIN | `{code}` | 200 `{result, orderId, receipt}` |
| `POST /warehouse/return-receipts/{id}/finish` | WAREHOUSE, SUPERADMIN | `{note?}` | 200 akt |
| `POST /warehouse/return-receipts/{id}/cancel` | WAREHOUSE, SUPERADMIN | — | 200 akt |
| `GET /warehouse/return-receipts/{id}/pdf` | ADMIN, WAREHOUSE, SUPERADMIN | — | PDF `qaytgan-qabul-akti_QQ-0020.pdf` |
| `POST /warehouse/returns/alerts` | WAREHOUSE, SUPERADMIN | `{code, receiptId?}` | 201 `{id, code, orderId, createdAt}` |

Yozish amallari — omborchi va superadmin (jismoniy ish, BE-17 saralashi kabi); ko‘rish va PDF — admin ham.

## Qabul akti (§4)

- Akt `QQ-0020` (checkout `return_receipt.id`, 4 xonagacha nol bilan); yo‘lda `QQ-0020`, `QQ-20` yoki `20`; noto‘g‘ri — 404.
- Holatlar: `OPEN` → `DONE` | `SHORT` | `CANCELLED`.
- Kutilayotgan posilka [taklif]: lid buyurtmasi `REFUSED` (Elchi’da) yoki `RETURNING`, hali birorta aktda qabul qilinmagan.
  `atCourier` — shunday buyurtmalar soni.
- Skan kodi: yorliq QR i (`parcel.qr_code_token`), Elchi posilka raqami yoki `L-1284`/`1284` — shu tartibda.
  - `ACCEPTED` — qator yoziladi (kim, qachon, kod).
  - `DUPLICATE` — shu yoki boshqa aktda allaqachon (buyurtma bir marta qabul qilinadi — UNIQUE).
  - `NOT_LISTED` — kod topilmadi yoki buyurtma qaytish yo‘lida emas; hech narsa yozilmaydi.
  - Ochiq bo‘lmagan aktga skan — 409 `INVALID_STATE`.
- **Skan buyurtma holatini o‘zgartirmaydi** [taklif]: `REFUSED → RETURNING` ni Elchi xabari yuritadi (BE-21). Shuning uchun
  `GET /warehouse/returns` (BE-17) ro‘yxati o‘zgarmadi — §3.1 dagi `arrivedAt` qo‘shilmadi (qo‘shilsa, qabul aktini
  ishlatmagan ombor saralash ro‘yxatini bo‘sh ko‘rardi). Ega savoli: qabul skani `REFUSED` buyurtmani `RETURNING` ga o‘tkazsinmi?
- Ikki posilkaga bo‘lingan buyurtma (BE-95): hisob buyurtma bo‘yicha, BE-17 saralash ro‘yxati kabi — aktda bitta qator
  (skanerlangan posilka, tovarlar butun buyurtma), ikkinchi posilka skani `DUPLICATE`, `atCourier` da bitta. Shu sabab
  `expectedCount` posilka bo‘yicha kiritilsa, ikkalasi kelgan bo‘lsa ham akt `SHORT` bo‘ladi (izoh so‘raladi). Bo‘lish hozir
  o‘chiq (`ORDER_SPLIT_WEIGHT_GRAMS` bo‘sh); posilka bo‘yicha qabul — EQ-28 javobidan keyin, BE-95 ning qaytish tarmog‘i
  bilan birga [taklif].
- Yakunlash: kamida bitta posilka (aks holda 409 — bo‘sh aktni bekor qiling). `expectedCount` berilgan va qabul qilingani
  kam — `SHORT`, kuryer izohi majburiy (400 `details[note]`). Takror yakun — o‘sha akt.
- Bekor qilish: faqat skansiz ochiq akt (409 aks holda); takror — o‘sha akt.
- Ro‘yxat: shu kuni (Toshkent) ochilganlar va oldingi kunlardan ochiq qolganlari, yangisi tepada, 100 tagacha.
- PDF: 2 nusxa (ombor va kuryer), har biri o‘z betida, ikki imzo joyi.

## Ro‘yxatda yo‘q posilka (§4.3)

`POST /warehouse/returns/alerts` — checkout `return_parcel_alert` ga yozadi va outbox hodisasi
`checkout.warehouse.return-parcel-alert` → notification-service: har faol ADMIN va SUPERADMIN ga panel xabari (SMS yo‘q),
`dedupeKey` alert + foydalanuvchi bo‘yicha. Kod biror lid buyurtmasiga mos kelsa — `orderId`.

## Saralanganlar (§3.2)

Inventory `return_inspection` dan shu kuni (Toshkent) saralangan qatorlar — buyurtmadagi har tovar alohida qator, yangisi
tepada, 500 tagacha (`truncated`). Checkout dan: QR, Elchi raqami, tovar nomi, sabab, qabul akti.

- `reason`: buyurtmada qabul qilingan `RETURN_REQUESTED` o‘tishi bo‘lsa `CUSTOMER_RETURN`, aks holda `REFUSED`;
  `reasonAt` — shu o‘tish vaqti.
- `arrivedAt`, `receiptId` — qabul aktidan; akt ishlatilmagan bo‘lsa null.
- `cell` — doim null: saralash natijasiga yacheyka yozilmaydi (BE-59 yacheykalari SKU va partiyada). `defectAct` — `BA-001284`, faqat brak bo‘lsa.

## Brak aktlari (§3.4)

Brakli saralash qatorlari va OT-akt holati (BE-57 `wholesaler_return_act_line`, `source = RETURN`), eskisi birinchi, 300 tagacha:

- `NEXT` — hali OT-aktga kirmagan qoldig‘i; `AWAITING_SIGNATURE` — imzo kutayotgan aktdagi qismi; `HANDED` — bugun
  (Toshkent) topshirilgani. Oldingi kunlarda to‘liq topshirilgani chiqmaydi; qisman aktga kirgan tovar ikki qator.
- Bekor qilingan OT-akt hisobga olinmaydi.

## Brak rasmlari (§3.3)

JPG, PNG, WEBP, 5 MB gacha, buyurtma bo‘yicha jami 2 ta. Saralash yo‘q — 404, brak yo‘q yoki joy yo‘q — 409. Fayl
file-service da yopiq (`private/return-defects/<buyurtma>/…`), qayd — inventory `return_inspection_photo`. Ko‘rish yo‘li
hali yo‘q (frontend so‘ramagan).

## Migratsiyalar

- checkout `1800000011710-return-receipt` — `return_receipt`, `return_receipt_line`, `return_parcel_alert`.
- inventory `1800000010710-return-defect-photo` — `return_inspection_photo`; `return_inspection` ga brak qatorlari uchun qisman indeks.
- Env yo‘q. Deploy tartibi: migratsiyalar → checkout, inventory, file, notification → api-gateway.

## Frontend (Bahodir) uchun

- `contract/pending-endpoints.json` dan FE-18 ning 15 ta yo‘lini o‘chirish mumkin (10 tasi shu PR da, 5 tasi —
  `wholesaler-returns` — BE-57 da allaqachon bor edi).
- Farqlar: saralanganlar qatorida `variantId` va `truncated` qo‘shimcha; brak aktlarida `variantId`; qabul aktida
  `expectedCount`, `createdBy`, qatorda `shipmentId`, `qrCodeToken`, `scannedBy`.
