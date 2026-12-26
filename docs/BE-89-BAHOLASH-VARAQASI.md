# BE-89: qo‘ng‘iroq sifatini baholash varaqasi va haftalik kvota (TZ TEL-12)

Nazoratchi qo‘ng‘iroq yozuvini varaqa bo‘yicha baholaydi; ball operator reytingiga qo‘shiladi; har operatorga haftasiga
kamida 5 ta baho. Ega qarori 2026-12-22 (Trello Y1uRhzgd, 7-savol): EQ-25 kutilmaydi — mezon va og‘irliklarni admin
kiritadi va o‘zgartiradi; kvota haftasiga kamida 5.

Bog‘liqlik: BE-15 (qo‘ng‘iroq, yozuv kaliti `call.recording_ref`), BE-52 (yozuv muddati), BE-28 (operator
statistikasi), BE-03 (yetakchi qulf), BE-47/BE-68 (panel xabari, bir marta).

## Ma’lumot (lead-service, migratsiya `1800000010890-call-review`)

| Jadval | Nima |
| --- | --- |
| `lead.call_review_template` | Varaqa versiyalari: `version` (1, 2, …), `criteria` (JSON: `key`, `title`, `weight` 1–100, `maxScore` 1–10; 1–20 ta), `total_weight`, `created_by`. Faqat qo‘shiladi — hozirgisi eng katta versiya |
| `lead.call_review` | Baho: `call_id` (bitta qo‘ng‘iroq — bitta baho, UNIQUE), `lead_id`, `operator_id`, `reviewer_id`, `template_id`, `scores` (mezon nomi, og‘irligi va ball nusxasi), `total` (0–100), `comment` (≤ 1000), `week_start` (Toshkent dushanbasi), `created_at` |
| `lead.call_review_quota_run` | Haftalik tekshiruv belgisi (hafta bir marta): `week_start`, `required`, `operators`, `shortfall` (JSON) |

Migratsiya mavjud ma’lumotga tegmaydi; `down` uchala jadvalni o‘chiradi.

## API (gateway, `/api/v1`)

| Yo‘l | Kim | Nima |
| --- | --- | --- |
| `GET /admin/call-review-template/versions` | admin, superadmin | Varaqa versiyalari (yangisi birinchi, `current`) |
| `PUT /admin/call-review-template` | admin, superadmin | Varaqani saqlash — **yangi versiya**; audit `call_review.template.update` |
| `GET /call-reviews/template` | nazoratchi, admin, superadmin | Hozirgi varaqa; yo‘q — 404 `CALL_REVIEW_TEMPLATE_MISSING` |
| `POST /calls/{id}/review` | nazoratchi, admin, superadmin | Baho: `{templateId, scores: [{key, score}], comment?}` (`templateId` majburiy); audit `call.review.create` |
| `GET /call-reviews` | nazoratchi, admin, superadmin | Ro‘yxat: `operatorId`, `week` (shu kun tushgan hafta), `page`, `limit` |
| `GET /call-reviews/quota` | nazoratchi, admin, superadmin | Haftalik kvota: `week`, `operatorId` |
| `GET /call-reviews/{id}` | operator (faqat o‘ziniki), nazoratchi, admin, superadmin | Bitta baho; boshqa operatorniki — **403** (operatorga yo‘q baho ham 403 — boshqa baholar borligi bilinmaydi) |
| `GET /operator/call-reviews` | operator, nazoratchi (o‘zi qo‘ng‘iroq qilsa) | O‘z baholari (ID tokendan); `week`, `page`, `limit` |
| `GET /operator/stats` (BE-28) | — | Yangi maydonlar: `qualityScore` (davrdagi baholar o‘rtachasi, 0–100; baho yo‘q — `null`), `qualityReviews` |

**Xatolar:** 400 — ball mezonlarga mos emas (yetishmaydi, ortiqcha, takror, `0..maxScore` dan tashqari) yoki varaqa
noto‘g‘ri (kalit takrorlangan va h.k.); 403 — o‘z qo‘ng‘irog‘ini baholash, boshqa operatorning bahosi; 404 —
qo‘ng‘iroq/baho topilmadi; 409 — `CALL_REVIEW_EXISTS` (allaqachon baholangan), `CALL_NOT_REVIEWABLE` (suhbat yoki yozuv
yo‘q, yozuv muddati tugagan), `CALL_REVIEW_TEMPLATE_MISSING`, `CALL_REVIEW_TEMPLATE_CHANGED` (varaqa ochilgandan keyin
admin o‘zgartirgan — `templateId` eskirgan).

**Frontend oqimi:** nazoratchi `GET /calls` (BE-15) dan qo‘ng‘iroqni tanlaydi → `POST /calls/{id}/recording-link`
bilan tinglaydi → `GET /call-reviews/template` → `POST /calls/{id}/review` (`templateId` = varaqa `id`). Kvota sahifasi —
`GET /call-reviews/quota` (`warning: true` qatorlar qizil). Operator — `GET /operator/call-reviews` va
`GET /operator/stats` (`qualityScore`).

## Hafta va kvota

- Hafta — Toshkent vaqti bilan dushanba 00:00 dan yakshanba 24:00 gacha (UTC+5).
- Baho **yozilgan** haftaga hisoblanadi (`week_start` = baho vaqti) [taklif]: kvota — nazoratchi ishining haftalik
  me’yori; qo‘ng‘iroq o‘tgan haftada bo‘lgan bo‘lsa ham, shu haftada baholansa shu haftaga.
- Kvota ro‘yxatidagi operatorlar — shu haftada suhbat bo‘lgan (`ANSWERED`) qo‘ng‘irog‘i yoki shu haftada bahosi bor
  operatorlar [taklif]: o‘sha hafta ishlamagan (ta’tildagi) operatorga ogohlantirish chiqmaydi.
- `done` — baholar ≥ 5; `warning` — hafta tugagan va `done = false`.

**Ogohlantirish (TC2):** `CallReviewScheduler` har soat :15 da (Toshkent) bitta nusxada (`runAsLeader`, qulf
`lead-call-review-quota-weekly`, BE-03) o‘tgan haftani tekshiradi: belgi `call_review_quota_run` va (bajarilmagan
operator bo‘lsa) outbox hodisasi `lead.call-review.quota-shortfall` bitta tranzaksiyada — hafta bir marta. Odatda
dushanba 00:15 da; servis o‘sha payt ishlamagan bo‘lsa — keyingi soatda. notification-service har faol nazoratchi va
adminga panel xabari yozadi (shablon `call_review_quota_weekly` — «Xabar shablonlari» da o‘zgartiriladi), SMS yo‘q.
Hodisa tafsiloti — `docs/EVENTS.md`. Relay — `LEAD_OUTBOX_RELAY=on` (mavjud sozlama).

## Umumiy ball va reyting [taklif]

- Baho balli: `Σ(ball / maxScore × og‘irlik) / Σ og‘irlik × 100`, 2 xonagacha (0–100). Masalan, varaqa
  «Salomlashish» (20, max 5), «Skript» (50, max 10), «Yakunlash» (30, max 5), ballar 4, 7, 5 → 16 + 35 + 30 = **81**.
- Operator reytingi: `GET /operator/stats` davrida (Toshkent kunlari) yozilgan baholarning oddiy o‘rtachasi —
  `qualityScore`, soni — `qualityReviews`. Boshqa ko‘rsatkichlar bilan yagona «reyting» formulasi hozircha yo‘q:
  bonus va boshqa hisoblarga ta’sir qilmaydi.

## Boshqa qarorlar [taklif]

1. Varaqa versiyalanadi: admin saqlaganda yangi versiya, eskisi o‘zgarmaydi; baho o‘z versiyasining mezon nomi va
   og‘irligi nusxasi bilan saqlanadi — keyin varaqa o‘zgarsa ham eski baho va balli o‘zgarmaydi.
2. Varaqa sukutda bo‘sh — admin kiritmaguncha baholab bo‘lmaydi (409/404 `CALL_REVIEW_TEMPLATE_MISSING`).
3. Bitta qo‘ng‘iroq — bitta baho; tahrirlash va o‘chirish yo‘q (keyingi kartada kerak bo‘lsa — admin, auditi bilan).
4. Faqat suhbat bo‘lgan (`ANSWERED`) va yozuvi saqlangan (muddati tugamagan) qo‘ng‘iroq baholanadi.
5. Hech kim o‘z qo‘ng‘irog‘ini baholamaydi (nazoratchi ham qo‘ng‘iroq qila oladi) — 403; bazada ham cheklov.
6. Baholashni nazoratchidan tashqari admin va superadmin ham qila oladi; nazoratchi hamma operatorni baholaydi va
   ko‘radi (BE-15 `GET /calls` dagidek), faqat o‘z jamoasi bilan cheklanmaydi.
7. Kvota soni (5) — TZ dagi qat’iy qiymat, sozlama emas.
8. Ogohlantirish qabul qiluvchilari — faol nazoratchilar va adminlar; operatorning o‘ziga xabar yo‘q.
9. `templateId` majburiy: varaqa ochilgandan keyin admin yangi versiya chiqarsa (masalan `maxScore` 5 → 10), baho
   jimgina boshqa shkala bilan hisoblanmasin — 409 `CALL_REVIEW_TEMPLATE_CHANGED`.
10. Hafta boshida (dushanba 00:00) varaqa bo‘lmagan hafta uchun ogohlantirish yuborilmaydi (belgi yoziladi): deploydan
    keyingi birinchi tekshiruvda va varaqa hafta o‘rtasida kiritilganda hamma operatorga soxta «0/5» chiqmasin.
11. Kvota ro‘yxatida qo‘ng‘iroq qilgan nazoratchi ham chiqishi mumkin (rol bo‘yicha ajratish identity ma’lumotini talab
    qiladi) — keyin kerak bo‘lsa filtrlanadi.
12. Faqat bevosita o‘tgan hafta tekshiriladi: lead-service bir haftadan ko‘p ishlamay qolsa, o‘sha hafta ogohlantirishi
    yuborilmaydi (kvota sahifasida `warning` baribir ko‘rinadi).

## Testlar

- `apps/lead-service/src/call-review/call-review-score.spec.ts` (6): Toshkent haftasi chegarasi, varaqa tekshiruvi,
  ball formulasi va chegaralari.
- `apps/lead-service/src/call-review/call-review.integration.spec.ts` (PostgreSQL, 11): varaqa versiyalari (eski baho
  eski versiya bilan), parallel saqlash, baholanmaydigan qo‘ng‘iroqlar, o‘z qo‘ng‘irog‘i 403, takror/parallel 409,
  **TC1** (5 ta — bajarildi), **TC2** (4 ta — hafta oxirida bitta hodisa, qayta/parallel ishga tushishda takror yo‘q,
  relay → notification), **TC3** (operator boshqa operator bahosi — 403, ro‘yxat egasi bilan), hafta chegarasi,
  reyting (`qualityScore`), varaqasiz hafta — ogohlantirish yo‘q, `templateId` majburiy, migratsiya down/up.
- `apps/notification-service/src/call-review-messages.integration.spec.ts` (PostgreSQL, 4): nazoratchi va adminga bitta
  panel xabari, SMS yo‘q, takror/parallel hodisa, ism olinmasa `#ID`, buzilgan hodisa, identity ishlamasa qayta urinish.
- `apps/api-gateway/src/calls/call-reviews.http.spec.ts` (HTTP, 5): **TC3** (operator — 403/200, aktor tokendan,
  yopiq yo‘llar lead ga bormaydi), operator ro‘yxati, baholash rollari va validatsiya, audit, varaqa rollari, kvota.
- `apps/api-gateway/src/auth/route-roles.spec.ts` va snapshot — 9 ta yangi yo‘l.

## Test serverda qo‘lda tekshirish

Oldin: lead (migratsiya `1800000010890` o‘tgan, `LEAD_OUTBOX_RELAY=on`), notification va gateway yangilangan.

1. Admin: `PUT /admin/call-review-template` (3 mezon) → `version: 1`; yana saqlash → `version: 2`, `versions` da ikkalasi.
2. Nazoratchi: suhbat bo‘lgan qo‘ng‘iroqni `POST /calls/{id}/review` → 201, `total`; shu qo‘ng‘iroq yana → 409.
3. Operator: `GET /operator/call-reviews` — faqat o‘ziniki; boshqa operator baho `id` si bilan `GET /call-reviews/{id}`
   → 403 (**TC3**); `GET /operator/stats?from=…&to=…` → `qualityScore`.
4. Bir operatorga 5 ta baho → `GET /call-reviews/quota` da `done: true` (**TC1**); boshqasiga 4 ta → `done: false`.
5. Dushanba 00:15 dan keyin nazoratchi `GET /notifications` — «Baholash kvotasi bajarilmadi: 1 operator» bitta
   (**TC2**); o‘tgan hafta kvotasida `warning: true`.
