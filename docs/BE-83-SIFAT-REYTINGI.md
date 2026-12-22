# BE-83 — Sotuvchi sifat reytingi: kunlik hisob va sotuvchi API si (SOT-8)

TZ: SOT-8, 7-bo‘lim; ega qarori 2026-12-22 (8-savol): EQ-24 kutilmaydi — faqat TZ chegaralari
(yaroqli < 60% yoki tasdiq < 25%, kamida 50 lid); sotilish % ko‘rinadi, chegarasi yo‘q (sozlamada bo‘sh).

## Nima qilindi

| Qism | Fayl |
|---|---|
| Kunlik hisob (Toshkent 00:40, kechagi kun; yetakchi qulfi BE-03) | `apps/lead-service/src/affiliate-quality-rating.scheduler.ts` |
| Hisob, BE-35 hodisasi, tarixni o‘qish | `apps/lead-service/src/affiliate-quality-rating.service.ts` |
| Tarix jadvali `lead.affiliate_quality_daily` | `apps/lead-service/src/migrations/1800000010833-affiliate-quality-daily.ts` |
| Sotilish % chegarasi kaliti `quality_min_sale_percent` (sukut 0 = bo‘sh; migratsiya boshlang‘ich qatorni 0 bilan yozadi) | `fraud-settings.ts`, `libs/common/src/dto/fraud-settings.dto.ts` |
| `GET /affiliate/quality` ga `rating`, `ratingHistory`, `rules.salePercent` | `affiliate-measures.service.ts`, `libs/common/src/dto/affiliate-measures.dto.ts` |

- Chegaralar — BE-65 firibgarlik sozlamasi (`quality_min_valid_percent`, `quality_min_confirm_percent`,
  `quality_min_leads`, `quality_window_days`). Yangi sozlama mexanizmi yo‘q; faqat bitta yangi kalit — sotilish %
  chegarasi, sukut 0 (chegara yo‘q). Superadmin `PUT` bilan kiritsagina ishlaydi; `rules.salePercent` 0 da `null`.
- Chora — mavjud BE-35 hodisasi: qoida `QUALITY`, obyekt `affiliate:<id>`, `stream_id` bo‘sh. Admin qarori
  (`WARN` → `fraud_action` nishoni `AFFILIATE`, `BLOCK_AFFILIATE`, `DISMISS`) BE-35 `decide` orqali — sotuvchi
  kabinetidagi choralar va ogohlantirishlar shu jadvaldan (qabul mezoni 2).
- Lid < 50 — `NOT_RATED` («hisoblanmagan»), hodisa ochilmaydi.
- Qator (sotuvchi + kun) bir marta yoziladi: `ON CONFLICT DO NOTHING`; hodisa faqat qatorni yozgan ishda ochiladi —
  ikki nusxa (qulfsiz ham) bir marta (TC4).
- Sotuvchi API: ID faqat tokendan (`sub`), har so‘rov `affiliate_id = $1`; mijoz raqami, ismi, manzili, dalil yo‘q.

## Ta’riflar [taklif]

- **Davr:** kun (Toshkent) oxirigacha `quality_window_days` kun (sukut 7): `[D−6 00:00, D+1 00:00)` Toshkent.
  Qoidalar — kun oxirida amalda bo‘lgan sozlama; qatorda saqlanadi (`rules`).
- **Lid soni:** sotuvchining sahifalaridan kelgan, natijasi bor lidlar (urinish bo‘lgan yoki yakuniy holatda),
  tekshiruvdagilar (`review_reason`) va o‘chirilganlar kirmaydi — `detectQuality` / BE-65 `affiliate/quality` bilan bir xil.
- **Yaroqli %:** (lid − yaroqsiz − dublikat) / lid.
- **Tasdiq %:** tasdiqlangan / yaroqli (BE-28 ta’rifi).
- **Sotilish %:** yetkazilgan / (yetkazilgan + rad); davrda `delivered_at` yoki `refused_at` (rad — yetkazilmagan)
  bo‘yicha, BE-46 statistika va TZ 1-bo‘lim ta’rifi. Lid yaratilgan sanaga bog‘lanmaydi (natija kech keladi).
- **Baholash:** `sellerQuality` (admin «Sotuvchilar» bilan bir xil, yaxlitlanmagan sonlardan) + sotilish % chegarasi
  (faqat > 0 va davrda natija bo‘lsa). `lowReasons`: `VALID`, `CONFIRM`, `SALE`.

## [taklif]lar

1. **Hisob vaqti:** har kuni Toshkent 00:40, kechagi kun uchun (BE-65 soatlik tekshiruvi va BE-52 03:20 bilan
   to‘qnashmaydi). O‘tkazib yuborilgan kun avtomatik qayta hisoblanmaydi (servis o‘sha kecha ishlamagan bo‘lsa —
   tarixda shu kun yo‘q). Kerak bo‘lsa — admin RPC «kunni qayta hisoblash» qo‘shiladi.
2. **Qayta hodisa:** admin shu sotuvchining sifat hodisasini davr boshidan keyin yopgan bo‘lsa (`closed_at ≥ from`),
   o‘sha trafik bo‘yicha yangi hodisa ochilmaydi; davr to‘liq yangilangach (7 kun) yana past bo‘lsa — ochiladi.
3. **Taklif qilinadigan chora:** birinchi marta — `WARN`; sotuvchi avval sifat bo‘yicha ogohlantirilgan bo‘lsa —
   `BLOCK_AFFILIATE` (TZ 7 zinasi). Haq ushlash (`HOLD_FEE`) BE-35 da lid bo‘yicha — sotuvchi darajasidagi sifat
   hodisasida lid yo‘q, shuning uchun avtomatik taklif qilinmaydi; admin lid hodisalarida qo‘llaydi. Sotuvchi bo‘yicha
   umumiy ushlash kerak bo‘lsa — BE-35 ga alohida karta.
4. **Hodisa ochiq turganda** keyingi kunlarda past bo‘lsa — o‘sha ochiq hodisa dalili yangilanadi (BE-35 `upsertOpen`),
   kunlik qator yangi kun bilan.
5. **Tarix chuqurligi:** API da oxirgi 30 kun (`AFFILIATE_MEASURES_LIMITS.ratingHistoryDays`); jadvalda hammasi qoladi.
   Lidi bo‘lmagan kun uchun qator yozilmaydi.
6. **Admin «Sotuvchilar» ro‘yxati** hozircha sotilish % chegarasini hisobga olmaydi (`sellerQuality` o‘zgarmadi):
   superadmin chegara kiritsa, admin ro‘yxatini ham shu reytingdan olish taklif qilinadi.
7. **Stream (sahifa) darajasidagi BE-35 sifat tekshiruvi** o‘zgarmadi va parallel ishlaydi: sahifa uchun ogohlantirish/
   to‘xtatish, sotuvchi uchun — kunlik reyting hodisasi.

## Testlar

- `affiliate-quality-rating.spec.ts` — sof baholash (TC1, TC2, chegaralar, sotilish %, Toshkent kuni).
- `affiliate-quality-rating.integration.spec.ts` (PostgreSQL) — TC1, TC2, TC3, TC4, qabul mezoni 2, sotilish %.
- `api-gateway/.../affiliate-quality.controller.spec.ts` — TC3: ID faqat tokendan; boshqa rollar — 403 (`route-roles.spec.ts`).
