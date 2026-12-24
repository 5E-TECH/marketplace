# Admin: taqiqlangan tovarlar, tekshiruv ro‘yxati va qora ro‘yxat (BE-64; TZ 7, TZ 8, ADM-1, ADM-6, EQ-10)

Yo‘l va nomlar [taklif]. Ro‘yxat mazmuni yuristdan (EQ-10) — u kelguncha taqiqlangan ro‘yxat **bo‘sh**, tekshiruv
ro‘yxatida faqat TZ 8 dagi tizim bandi bor («Dori vositasi emas» yozuvi, BAD uchun). Hech narsa to‘qib qo‘yilmagan:
qolgan bandlar (davolash va’dasi yo‘q, sharhlar ishlatilmagan va h.k.) admin API orqali qo‘shiladi.

## API

| Yo‘l | Kim | Nima |
| --- | --- | --- |
| `GET /admin/moderation/banned` | admin, superadmin | Taqiqlangan tovar turlari; `includeDeleted=true` — tarix ham |
| `POST /admin/moderation/banned` | admin, superadmin | `{name, reason, sourceDocument, categoryId?}` — TC1, auditda |
| `PATCH /admin/moderation/banned/:id` | admin, superadmin | Tahrir (o‘chirilgan yozuv — 409) |
| `DELETE /admin/moderation/banned/:id` | admin, superadmin | Yumshoq o‘chirish (tarixda qoladi) |
| `GET /admin/moderation/checklist` | admin, superadmin | Tekshiruv bandlari (`scope`: `ALL` — har mahsulot, `BAD` — BAD mahsulot) |
| `POST /admin/moderation/checklist` | admin, superadmin | `{title, description?, scope, sortOrder?}` |
| `PATCH /admin/moderation/checklist/:id` | admin, superadmin | Tahrir (tizim bandining `scope` i o‘zgarmaydi, `places` idan `PRODUCT` olinmaydi — 409) |
| `DELETE /admin/moderation/checklist/:id` | admin, superadmin | Yumshoq o‘chirish (tizim bandi — 409) |
| `POST /admin/products/:id/approve` | admin, superadmin | **Endi body majburiy:** `{checklist: string[]}` — belgilangan band ID lari |
| `GET /affiliate/ad-rules` | sotuvchi | Faqat o‘qish: talablar + taqiqlangan ro‘yxat (TC3) |
| `GET /admin/fraud/blacklist` | admin, superadmin | Qora ro‘yxatdagi raqamlar (niqoblangan), `phone`, `page`, `limit` |
| `POST /admin/fraud/blacklist/:leadId/release` | admin, superadmin | `{reason}` (3..500) — qo‘lda chiqarish (TC5) |

Boshqa rollar (sotuvchi ham) `/admin/*` da — 403 (TC6). Har o‘zgarish `identity.audit.log` da (ADM-6, `GET /admin/audit`):
`moderation.banned.create|update|delete`, `moderation.checklist.create|update|delete`, `product.approve`
(`meta.checklist`), `lead.blacklist.release`.

## Mahsulot tasdig‘i (TC2)

- `checklist` yuborilmasa yoki massiv bo‘lmasa — 400. Noma’lum/o‘chirilgan band — 400.
- Majburiy: `places` ida `PRODUCT` bor (FE-45, sukut) faol bandlardan hamma `ALL`; BAD mahsulotda (o‘z `isBad` belgisi yoki
  toifadan meros) `BAD` bandlari ham.
  «Dori vositasi emas» belgilanmasa — 400, `details[].itemId` bilan. Mahsulotga taalluqli band bo‘lmasa — `[]`.
- Boshqa (BE-41 fiskal kodlar, narx va h.k.) tekshiruvlar oldingidek; o‘tilgan ro‘yxat `catalog.product_moderation_check`
  da saqlanadi (dalil).

## Taqiqlangan toifa (TC4)

Yozuvga `categoryId` berilsa — shu toifa va ichki toifalaridagi mahsulot admin ro‘yxati/kartasida `banned: {id, name,
reason, categoryId}` belgisi bilan chiqadi. Tasdiq **to‘silmaydi** — admin qaror qiladi [taklif, egasi tasdiqlashi kerak].

## Qora ro‘yxat (TC5)

- BE-141: bog‘langan lidlarni (bitta mijoz, bir necha sotuvchi) bitta suhbatda rad etish — bitta rad.
- Qoida o‘zgarmagan (TZ 7, BE-12): raqam 2 marta rad etgan (asosiy lid, `REJECTED`, birlashtirilmagan) — qora ro‘yxatda;
  BE-35 `BLACKLIST` chorasi ham shu.
- Qo‘lda chiqarish — `lead.blacklist_release` ga yozuv: o‘sha paytdagi hisobdagi rad etilgan lidlar (`lead_ids`)
  hisobdan chiqadi (qabul, sayt buyurtmasi, lid kartasi va ro‘yxatda bir xil). Keyingi lid odatdagidek navbatga
  tushadi (belgisiz). Keyin yana 2 marta rad etsa — qayta qora ro‘yxatda, BE-35 chorasi yana yoziladi.
- Chiqarish lid tarixida (`field = blacklist_release`, sabab bilan) va auditda.

## Ochiq savollar

1. EQ-10 mazmuni: taqiqlangan ro‘yxat va qolgan tekshiruv bandlari yuristdan kelgach API orqali kiritiladi.
2. Taqiqlangan toifadagi mahsulot faqat belgilanadi — tasdiqni to‘sish kerakmi?
3. FE (FE-12/FE-25): tasdiq so‘rovi endi `checklist` yuborishi shart (eski so‘rov — 400).
4. `GET /affiliate/ad-rules` faqat sotuvchiga; optovikka ham kerakmi?
