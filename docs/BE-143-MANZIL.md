# BE-143 (2-qism): buyurtma manzilini tuzatish

Holat: 2027-01-02. Migratsiya yo‘q.

`PATCH /admin/orders/{id}/address` (SUPERVISOR, ADMIN, SUPERADMIN) — FE-74 §2, FE-26 taklifi, karta TC2 va TC3.

Tana: `regionSoato`, `districtSoato`, `addressLine`, `reason` (majburiy), `whereDeliver` (ixtiyoriy).
Javob: buyurtma kartasi (`GET /admin/orders/{id}` bilan bir xil) va `addressUpdate`.

## Qoidalar

- Faqat tasdiqlangan, yig‘ilayotgan yoki qadoqlangan buyurtma; topshirilgach 409.
- Viloyat va tuman Elchi geo keshida bo‘lishi kerak (lid manzili qoidasi, BE-38), aks holda 400.
- Yetkazish turi o‘zgarmaydi: narx o‘zgaradi, mijoz eski summaga rozi bo‘lgan. Farq qilsa 409 [taklif].
- Posilka holatiga qarab (`addressUpdate.parcels[].action`):
  - `QUEUED` — Elchi’ga hali yuborilmagan: navbatdagi so‘rov tanasi yangilanadi.
  - `ELCHI_UPDATED` — Elchi’da yaratilgan: Elchi `PATCH /partner/shipments/{id}` bilan yangilanadi (Elchi-Backend dev va main da bor). Elchi rad etsa 409, javob bermasa 503 — bizda manzil o‘zgarmaydi.
  - `RESENT` — rad etilgan: yangi manzil bilan qayta yuboriladi.
  - Aynan yuborilayotgan payt, bekor qilingan yoki hali navbatga tushmagan — 409, `details[0].code`: `SENDING`, `CANCELLED`, `NOT_QUEUED`.
- Bo‘lingan buyurtmada ikkala posilka yangilanadi. Elchi ikkinchisini rad etsa, birinchisi eski manzilga qaytariladi.
- Ochiq «Manzil noto‘g‘ri» belgisi «Hal qilindi» bilan yopiladi (izoh — «Manzil tuzatildi: sabab»).
- Qadoqlangan buyurtmada `reprintLabel: true` — yorliqda eski manzil bo‘lishi mumkin [taklif].
- Audit: `order.address.update` — eski va yangi manzil, sabab, posilkalar.

## Ma’lum chegaralar

- Elchi yangilashni 8 soniyadan keyin qabul qilsa, bizda 503 chiqadi, Elchi’da esa yangi manzil qolishi mumkin. Qayta urinish ikkalasini tenglaydi (yangilash takrorlansa xavfsiz).
- Lid kartasidagi manzil (lead-service) o‘zgarmaydi: buyurtma manzili alohida.
- Elchi yangilash yo‘lini prodda sinab ko‘rmadim.
