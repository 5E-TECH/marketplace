# BE-58: muddati yaqin va sotuvdan chiqqan partiya haqida optovikka xabar (TZ 6.6 OMB-3, 6.12)

Trello: [BE-58] Ombor: muddati yaqin va sotuvdan chiqqan partiya haqida optovikka xabar. Avval partiya sotuvdan
chiqqanini faqat admin bilardi; endi partiya egasi optovik ham kabinet xabaridan biladi, sotuvdan chiqishidan 14 kun oldin
ogohlantiriladi. `[taklif]` — ega tasdiqlashi kerak bo‘lgan qaror (Uzum Market’ga yaqin variant tanlandi).

## Xabarlar

| Hodisa | Qachon | Kimga | Xabar turi (`type`) |
|---|---|---|---|
| `inventory.lot.blocked` | partiya muddatiga 60 kundan kam qoldi — sotuvdan chiqdi (qabulda va har kuni 08:00) | admin, superadmin (o‘zgarmadi) va **partiya egasi optovik** | `lot_blocked` (admin), `lot_blocked_wholesaler` (optovik) |
| `inventory.lot.expiry-warning` (yangi) | sotuvdan chiqishiga 14 kun yoki kam qoldi (har kuni 08:00; qabuldayoq shunday bo‘lsa — qabulda) | partiya egasi optovik | `lot_expiry_warning` |

- Faqat kabinet xabari (`GET /notifications`), SMS yo‘q [taklif].
- Optovik faqat o‘z partiyalarini oladi: qabul qiluvchi — partiya postavkasi optovigining kabinet egasi (katalog). Bir
  hodisada bir nechta optovik partiyasi bo‘lsa, har biriga faqat o‘ziniki.
- Partiyaga bitta xabar: hodisa `eventId` bo‘yicha bir marta (`processOnce`) va partiya bo‘yicha `dedupeKey`
  (`lot:<partiya>:blocked|expiry-warning:user:<egasi>`). Ogohlantirish partiyaga bir marta — `stock_lot.expiry_warned_at`
  (migratsiya `1800000005800-lot-expiry-warning`, `LotExpiryWarning1800000005800`). Yacheykalarga bo‘lingan partiya (BE-59)
  — bitta partiya: bitta xabar, jami dona bilan; keyin bo‘linsa ham qayta bormaydi.
- Matnlar — shablon (admin «Xabar shablonlari» da tahrirlaydi): `lot_blocked_wholesaler`, `lot_expiry_warning`.

Namuna (standart shablon):

- «Partiya sotuvdan chiqdi» — «Vitamin D3» (VIT-D3-60), partiya PS-000098, seriya VD-2026: yaroqlilik muddati 10.02.2027 —
  60 kundan kam qoldi, 40 dona sotuvdan chiqarildi. Qaytarib olishni so‘rang — Qoldiq → Partiyalar.
- «Partiya sotuvdan chiqishiga 14 kun qoldi» — «Omega-3» (OMG-90), partiya PS-000099, 25 dona: 02.01.2027 dan keyin
  sotuvdan chiqadi (yaroqlilik muddati 04.03.2027). Sotilmasa, qaytarib olishni so‘rang — Qoldiq → Partiyalar.

Xabar `data` si (frontend uchun): `lotId` — kabinet partiyasi (`GET /wholesaler/stock/lots` dagi `id`), `stockLotId`,
`lotNumber` (`PS-…`), `productId`, `expiryDate`, `sellableUntil`, `quantity`, ogohlantirishda `daysLeft`, va
`returnRequest {label: 'Qaytarib olishni so‘rash', method: 'POST', path: '/wholesaler/stock/lots/{lotId}/return-request'}`
— BE-25/BE-57 dagi qaytarib olish so‘rovi (tana `{quantity, comment?}`; ochiq so‘rov bo‘lsa 409).

Hodisalar maydonlari va qabul qiluvchilari — `docs/EVENTS.md` (`inventory.lot.blocked`, `inventory.lot.expiry-warning`).

## Qarorlar [taklif]

1. «Necha kun oldin» — `LOT_EXPIRY_WARNING_DAYS` = 14 (kabinetdagi `expiryWarning` bilan bir son; ega savoli 87 ochiq).
   Shart: `bugun ≤ sotuv chegarasi ≤ bugun + 14` (Toshkent kuni), qoldiq > 0.
2. Kunlik ish 08:00 (Toshkent) — blok tekshiruvi bilan bir vaqtda, bitta nusxada (yetakchi qulf).
3. Qabuldayoq sotuvdan chiqishiga ≤ 14 kun qolgan partiya — ogohlantirish qabul tranzaksiyasida (blok xabari kabi
   kunlik ishni kutmaydi).
4. Ogohlantirish hodisasi — outbox orqali (BE-68), `eventId` = `lot-expiry-warning:<partiya>`. Blok hodisasi — avvalgidek
   to‘g‘ridan-to‘g‘ri (BE-68 istisnosi), unga optovik maydonlari qo‘shildi; optovik xabari alohida handlerda
   (`notification.lot-blocked.wholesaler`) — admin xabari unga bog‘liq emas.
5. Ochiq qaytarib olish so‘rovi bor partiya ham ogohlantiriladi (havola 409 qaytaradi — kabinet ko‘rsatadi).

## Test serverda qo‘lda tekshirish

Oldin: inventory va notification servislari yangilangan, inventory migratsiyasi o‘tgan. A va B — kabineti bor ikki
optovik.

1. **TC1** — omborchi A optovik postavkasini qabul qiladi, partiya muddati bugundan 50 kun keyin. Admin panelida
   «Muddati yaqin tovar sotuvdan chiqdi»; A kabinetida (`GET /notifications`) «Partiya sotuvdan chiqdi»
   (`lot_blocked_wholesaler`, `data.returnRequest.path`). Havola bilan `POST …/return-request` — 201.
2. **TC2** — A optovik postavkasi, muddati bugundan 74 kun keyin (sotuvdan chiqishiga 14 kun): qabuldan keyin ~10 s ichida
   A kabinetida «Partiya sotuvdan chiqishiga 14 kun qoldi». Ertasi kuni 08:00 dan keyin — shu partiya bo‘yicha ikkinchi
   xabar yo‘q (`SELECT expiry_warned_at FROM inventory.stock_lot` — to‘ldirilgan). Kunlik yo‘lni ko‘rish: muddati
   bugundan 75 kun keyingi partiya — qabulda xabar yo‘q, ertasi kuni 08:00 da keladi.
3. **TC3** — B optovik kabinetida A ning yuqoridagi xabarlari yo‘q (`GET /notifications` B tokeni bilan).

Avtomat testlar: `apps/inventory-service/src/lot-expiry-warning.integration.spec.ts`,
`apps/notification-service/src/lot-expiry-messages.integration.spec.ts` (PostgreSQL bilan).
