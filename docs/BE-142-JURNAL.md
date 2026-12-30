# BE-142 (3-qism): yuborishlar jurnali

Holat: 2026-12-31. Migratsiya yo‘q, faqat o‘qish.

`GET /admin/integration/deliveries` (ADMIN, SUPERADMIN) — FE-37 §4.2:

- Manbalar: lead-service `lead.admin.deliveries` (postback, Meta CAPI, TikTok), notification-service `notification.admin.sms-deliveries` (SMS).
- Gateway har manbadan `sahifa × hajm` gacha qator so‘raydi (≤ 2000) va bir xil tartibda birlashtiradi: muammolilar (navbatda, xato) tepada, keyin yangisi.
- Filtrlar: `channel`, `status` (PENDING, FAILED, SKIPPED, SENT), `event`, `search` (buyurtma yoki lid raqami, `L-1071` ham), `from`/`to` (Toshkent kuni).
- `counts` — holat filtrisiz. Bitta manba javob bermasa, uning nomi `unavailable` da, qolgan kanallar ko‘rsatiladi.
- Holat sotuvchi jurnali (FE-28) bilan bir xil: SKIPPED — so‘rov umuman yuborilmagan. SMS: provayder qabul qilib, mijozga yetmagani — FAILED.
- Sirsiz: postback — faqat domen, CAPI — «Meta», TikTok — «TikTok», SMS — oxirgi 4 raqam. Token, imzo, matn yo‘q.
- SMS da javob kodi saqlanmaydi — `responseCode` null.
- Kirmaydi (kartada so‘ralmagan): tafsilot, qayta yuborish, eksport, karta to‘lovlari, DLQ, kanallar xulosasi.
