# Lid qoidalari va qo‘ng‘iroq vaqti sozlamasi (BE-48; TZ 5-bo‘lim 1–8-qoidalar, 6.10 ADM-2, 3-bo‘lim jadvali)

TZ 5-bo‘lim: «Raqamlar admin panelda o‘zgartiriladi». Raqamlar endi `lead.lead_rule_setting` jadvalida (kalit, qiymat,
kuchga kirish vaqti, kim, izoh). Kod qiymatlari (`QUEUE_RULES` — `lead-schedule.ts`, `LEAD_RULES.contactWindowDays` —
`lead-rules.ts`) sukut bo‘lib qoladi: migratsiya ularni boshlang‘ich qator sifatida yozadi, qator bo‘lmasa — kod qiymati.
Shartnoma — FE-14 taklifi (Marketplace-FrontEnd `docs/api-taklif/fe-14-sozlamalar.md` 4-bo‘lim), BE-27 moliya
sozlamalari naqshi.

## API

| Yo‘l | Kim | Nima |
| --- | --- | --- |
| `GET /admin/settings/leads` | admin, superadmin | 12 kalit: `value` (hozir amaldagi), `current`, `scheduled` (eng yaqini birinchi), `history` (≤ 20), `rule`, `unit`, `min`, `max`, `defaultValue` |
| `PUT /admin/settings/leads/{key}` | superadmin | `{value, effectiveFrom?, comment}` → `{key, before, after, effectiveFrom, laterScheduled}` |
| `POST /admin/settings/leads/{key}/cancel` | superadmin | `{effectiveFrom, comment}` — hali kuchga kirmagan qiymatni bekor qilish → bekor qilingan qiymat + `restoredValue` |

Admin `PUT`/`cancel` da — 403 (TC3), boshqa rollar `GET` da ham 403. `ValueDto`: `value`, `effectiveFrom`, `changedBy`
(`user:<id>`; boshlang‘ich qator — `null`), `changedByName`, `comment`, `createdAt`.

- `effectiveFrom` berilmasa — hozir; faqat sana (`2026-12-22`) — Toshkent kuni boshi; o‘tmish — 400.
- `comment` majburiy, 3–500 belgi (BE-27, ADM-6). Bir kalitga bir vaqtga ikkinchi qiymat — 409.
- Xato 400 da xabar kalit nomi bilan boshlanadi va `details[].field` — kalit (TC5), masalan:
  `booking_minutes 1–60 daqiqa oralig‘ida butun son bo‘lishi kerak (yuborildi: 0)`.
- Audit (TC6, `GET /admin/audit?entityType=LeadSetting&entityId=<kalit>`): `lead.setting.update` —
  `meta {before, after, effectiveFrom, comment, ip}`; `lead.setting.cancel` — `before` = bekor qilingan, `after` = o‘sha
  vaqtda endi amal qiladigan qiymat. Kim — `actorId`/`actorName`, qachon — `createdAt`. Izoh sozlama qatorida ham qoladi.

## Kalitlar va chegaralar (FE-14 uchun)

Chegaralar [taklif] — TZ da yo‘q. `MINUTE_OF_DAY` — Toshkent kuni boshidan daqiqa (540 = 09:00).

| Kalit | Qoida | Birlik | Sukut | Chegara |
| --- | --- | --- | --- | --- |
| `retry_1_minutes` | 1 | daqiqa | 15 | 1–1440 |
| `retry_2_hours` | 1 | soat | 1 | 1–24 |
| `retry_3_hours` | 1 | soat | 3 | 1–24 |
| `retry_next_day_at` | 1 | kun boshidan daqiqa | 600 (10:00) | 0–1439 |
| `max_attempts` | 2 | ta | 6 | 1–50 |
| `contact_window_days` | 2 | kun | 3 | 1–30 |
| `call_window_start` | 3 | kun boshidan daqiqa | 540 (09:00) | 0–1439, oxiridan oldin |
| `call_window_end` | 3 | kun boshidan daqiqa (oynaga kirmaydi) | 1260 (21:00) | 1–1440, boshidan keyin |
| `callback_grace_minutes` | 4 | daqiqa | 15 | 1–240 |
| `booking_minutes` | 5 | daqiqa | 10 | 1–60 (kartadagi taklif; FE-14 hujjatida 1–120) |
| `max_new_bookings` | 6 | ta | 5 | 1–50 |
| `reminder_minutes` | 8 | daqiqa | 5 | 1–120 |
| `finished_order_new_lead` (BE-50) | 9 | `FLAG`: 0 — o‘chiq, 1 — yoqiq | 1 | 0–1 |
| `no_answer_sms` (BE-49) | 13 | `FLAG`: 0 — o‘chiq, 1 — yoqiq | 0 | 0–1 |

Qo‘ng‘iroq oynasi (3-qoida): boshi oxiridan oldin — o‘zgarish vaqtidan **va** keyingi rejalashtirilgan o‘zgarishlarda
ham tekshiriladi (bekor qilishda ham). 10:00–20:00 ga o‘tish — ikkita `PUT` (`call_window_start` 600,
`call_window_end` 1200), tartib muhim emas.

Qo‘shilmagan: 9 va 10-qoidalar — ega qarori 2026-12-23 bilan qayta yozildi (`docs/BE-141-BOGLANGAN-LIDLAR.md`), sozlanadigan
raqami yo‘q: `rejected_reopen_days` kerak emas (rad etilgandan keyin darhol yangi lid). 9-qoidadan faqat BE-50 ning
«buyurtmasi yakunlangan» tarmog‘i kaliti bor (`docs/BE-50-YANGI-LID.md`) — BE-141 dan keyin u faqat shu sotuvchining takror
arizasiga ta’sir qiladi, boshqa sotuvchining arizasi doim o‘z lidi. 14–16-qoidalar — alohida kartalarda;
12-qoida (qo‘shimcha taklif oynasi) — EQ-14 bo‘yicha qo‘llanmaydi. IP chegarasi (BE-12) va qora ro‘yxat (2 rad) — 5-bo‘lim
raqamlari emas, kodda.

## Qachon kuchga kiradi (TC1, TC2, TC4)

- Qiymat hodisa paytida kuchga kirgan qatordan olinadi: bron (`takeNext`, nazoratchi o‘tkazishi), urinish natijasi
  (1–3-qoidalar), ariza (aloqa oynasi), eslatma, navbatga qaytish. Saqlangan `booked_until`, `next_attempt_at`,
  `expires_at` qayta hisoblanmaydi — mavjud bron o‘z muddati bilan tugaydi (TC1), ertangi sanadan o‘zgartirish bugungi
  navbatga ta’sir qilmaydi (TC4).
- Bron boshlanishi (telefoniya: bron davridagi qo‘ng‘iroqlar, operator faoliyati) va aloqa oynasi boshi (1-qoida
  zinapoyasi) `booked_until`/`expires_at` dan **o‘sha paytdagi** qiymat bilan tiklanadi (`LeadRuleTimeline.startOf`).
- Kesh: lead-service har nusxasida 30 soniya. O‘zgartirgan nusxada darhol; boshqa nusxada ≤ 30 soniyada. Rejalashtirilgan
  qiymat keshda ham bor — o‘z vaqtida kuchga kiradi.

## Test serverda qo‘lda tekshirish

1. Superadmin: `GET /api/v1/admin/settings/leads` — 12 kalit, `booking_minutes.value = 10`.
2. TC1: operator A lid oladi (bron 10 daq). `PUT /admin/settings/leads/booking_minutes {"value":15,"comment":"TC1"}`.
   Operator B lid oladi — lid tarixida «bron 15 daqiqa». 10 daqiqadan keyin A ning lidi navbatda, B niki 15 daqiqada.
3. TC2: `call_window_start` 600 va `call_window_end` 1200; 20:00 dan keyin «javob bermadi» → `nextAttemptAt` ertasi 10:00.
4. TC3: admin token bilan `PUT` → 403.
5. TC4: `{"value":20,"effectiveFrom":"<ertangi sana>","comment":"TC4"}` → `scheduled` da; bugungi bron hali 15 daqiqa.
6. TC5: `{"value":0,"comment":"TC5"}` → 400, `details[0].field = "booking_minutes"`.
7. TC6: `GET /admin/audit?entityType=LeadSetting&entityId=booking_minutes` — kim, qachon, eski, yangi, izoh.

## Ochiq savollar

1. EQ-04: 9, 10-qoidalar — hal qilindi (BE-141, 2026-12-23).
2. Bron chegarasi: kartada 1–60, FE-14 hujjatida 1–120 — backend 1–60 ni qo‘llaydi; FE shu chegarani `GET` dan oladi.
3. 1-qoida zinapoyasi (15 daq ≤ 1 soat ≤ 3 soat) o‘sib borishi majburiymi — hozir tekshirilmaydi.
