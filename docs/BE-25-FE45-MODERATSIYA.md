# BE-25 · FE-45: taqiqlangan tovarlar va reklama qoidalari (frontend shakli)

Trello: [BE-25] API shartnomasi — FE-45 bo‘lagi (`Marketplace-FrontEnd` `docs/api-taklif/fe-45-taqiqlangan.md` §1–§2).
Ma’lumot va qoidalar BE-64 niki (`docs/BE-64-MODERATSIYA-QORA-ROYXAT.md`): bu yo‘llar o‘sha jadvallarni frontend nomlari
bilan beradi va har o‘zgarishga sabab so‘raydi. `[taklif]` — ega tasdiqlashi kerak bo‘lgan qaror.

## Yo‘llar (ADMIN, SUPERADMIN)

| Yo‘l | Tana | Javob |
|---|---|---|
| `GET /admin/moderation/banned-goods` | — | `{ items: BannedGoodsDto[] }`, `createdAt` bo‘yicha |
| `POST /admin/moderation/banned-goods` | `{ name, scope?, basis, categoryId?, reason }` | 201 `BannedGoodsDto` |
| `PATCH /admin/moderation/banned-goods/{id}` | `{ name?, scope?, basis?, categoryId?, reason }` | `BannedGoodsDto` |
| `DELETE /admin/moderation/banned-goods/{id}` | `{ reason }` | `{ deleted: true }` |
| `GET /admin/moderation/ad-rules` | — | `{ items: AdRuleDto[] }`, `position` bo‘yicha |
| `POST /admin/moderation/ad-rules` | `{ title, description?, places, badOnly?, reason }` | 201 `AdRuleDto` |
| `PATCH /admin/moderation/ad-rules/{id}` | `{ title?, description?, places?, badOnly?, reason }` | `AdRuleDto` |
| `DELETE /admin/moderation/ad-rules/{id}` | `{ reason }` | `{ deleted: true }` |

## BE-64 bilan moslik

| FE-45 | BE-64 (`banned_item`, `moderation_check_item`) |
|---|---|
| `basis` | `sourceDocument` |
| `scope` («Nimalar kiradi») | yangi ustun `banned_item.scope` |
| qo‘shishdagi `reason` | yozuvning «nega taqiqlangan» sababi (`reason`) va audit |
| tahrir va o‘chirishdagi `reason` | faqat audit (yozuv sababi o‘zgarmaydi) [taklif] |
| `badOnly` | `scope: BAD` (aks holda `ALL`) |
| `position` | `sortOrder`; yangi qoida ro‘yxat oxiriga [taklif] |
| `places` | yangi ustun `moderation_check_item.places` (`PRODUCT`, `CREATIVE`, `LANDING`) |
| `code` | tizim bandi kodi — hozir faqat `NOT_MEDICINE` |

- Mahsulot tasdig‘ida endi faqat `places` da `PRODUCT` bor bandlar majburiy. Mavjud bandlar migratsiyada `{PRODUCT}` —
  hozirgi xatti-harakat o‘zgarmaydi.
- Frontend taklifidagi qolgan 3 tizim qoidasi (`CURE`, `REVIEWS`, `DISCOUNT`) qo‘shilmadi: BE-64 qarori — ro‘yxat
  mazmuni yuristdan (EQ-10), hech narsa to‘qib qo‘yilmaydi. Admin ularni `POST /admin/moderation/ad-rules` bilan qo‘shadi.
- Toifa topilmasa — 404 (FE-45 shartnomasi; BE-64 yo‘li 400 beradi).
- Tizim qoidasi o‘chirilmaydi, `badOnly` i o‘zgarmaydi va `places` idan `PRODUCT` olib tashlanmaydi — 409 (BE-64
  qoidasi: «Dori vositasi emas» BAD mahsulot tasdig‘ida doim majburiy).
- Eski BE-64 yo‘llari (`banned`, `checklist`) o‘z holicha ishlaydi, javobga `scope`, `places`, `createdBy` qo‘shildi.

## Audit

`entityType: ModerationList`, harakatlar `moderation.banned.create|update|delete`, `moderation.adRule.create|update|delete`;
`meta`: nom yoki sarlavha, `reason`, tahrirda `before` va `after`, IP.

## Qilinmagan: qora ro‘yxat (§3)

`POST /admin/fraud/blacklist`, `DELETE /admin/fraud/blacklist/{id}` va `GET` ning yangi shakli (telefon, IP, qurilma;
AUTO va MANUAL; muddat; `counts`) bu bo‘lakka kirmadi. Sababi: qo‘lda qo‘shilgan yozuv lid qabulini o‘zgartiradi
(mos kelgan yangi lid navbatga tushmaydi, «Tekshiruvda» qoladi) — bu lid oqimiga tegadi va ishga tushirish arafasida ega
qarorini kutadi (FE-45 ochiq savol 1, 45-qaror).

## Migratsiya

catalog `1800000010720-moderation-list-fields` — `banned_item.scope`, `moderation_check_item.places`. Env yo‘q.
Deploy: migratsiya → catalog-service → api-gateway.

## Frontend (Bahodir) uchun

`contract/pending-endpoints.json` dan FE-45 ning 8 ta yo‘lini (banned-goods 4, ad-rules 4) o‘chirish mumkin.
