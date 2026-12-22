# 13-qoida: javob bermagan mijozga bir martalik SMS (BE-49; TZ 5-bo‘lim 13-qoida, 6.12)

## Muammo

TZ 5-bo‘lim 13-qoida va 6.12 jadvali («Javob bermadi (13-qoida) — Mijoz — SMS — MVP»): operator mijozga bog‘lana
olmasa, mijozga «Buyurtmangiz bo‘yicha qo‘ng‘iroq qildik» SMS i ketadi. BE-24 bu ishni EQ-04 javobigacha qoldirgan —
kodda yo‘q edi.

Ega qarori (2026-12-22, 11-savol): EQ-04 va EQ-03 kutilmaydi. Qoida quriladi, lekin **sozlamada sukutda o‘chiq** — ega
yoqmaguncha SMS ketmaydi. «Javob bermadi», «band» va «telefon o‘chiq» — hammasi muvaffaqiyatsiz urinish.

## Qoida

1. Operator natija kiritadi (`POST /operator/leads/:id/result`). Natija «javob bermadi» (`NO_ANSWER`), «band»
   (`BUSY`) yoki «telefon o‘chiq» (`PHONE_OFF`) bo‘lsa, lead-service shu lidning muvaffaqiyatsiz urinishlarini sanaydi.
2. Bu **ikkinchi** muvaffaqiyatsiz urinish bo‘lsa va sozlama yoqilgan bo‘lsa — outbox’ga `lead.no-answer.sms` hodisasi
   yoziladi. Natija bilan bitta tranzaksiyada, lid qatori qulf ostida.
3. Commitdan keyin relay darhol chaqiriladi (zaxira — 10 s cron). notification-service SMS ni BE-24 dagi mijoz SMS yo‘li
   orqali yuboradi (`SMS_WEBHOOK_URL` adapteri).
4. Birinchi, uchinchi va keyingi urinishlar SMS bermaydi.

Lid holati 13-qoidadan o‘zgarmaydi: navbat 1–3-qoidalar bo‘yicha yuradi (qayta qo‘ng‘iroq yoki «Aloqa bo‘lmadi»). SMS
yuborilmasa ham lidga ta’sir qilmaydi.

### Bir lidga bitta SMS

- **lead-service:** urinishlar lidning **butun tarixi** bo‘yicha sanaladi (`lead.lead_attempt`), joriy aloqa oynasi
  bo‘yicha emas. Shuning uchun lid qayta ochilsa yoki `attempts` nolga tushsa (BE-18 «qoldiq yo‘q» qaytishi, 10-qoida),
  yangi SMS ketmaydi. Hisob lid qatori qulf ostida — ikki operator bir vaqtda yoza olmaydi.
- **notification-service:** `dedupeKey = lead-no-answer:<leadId>` (idempotent kalit — lid ID). Bir hodisa ikki marta
  kelsa (outbox «kamida bir marta») yoki boshqa `eventId` bilan kelsa ham — bitta xabar, bitta SMS. Qo‘shimcha:
  `processOnce` (`eventId`, consumer `notification.lead-no-answer-sms`).
- **Dublikat:** 9-qoida bo‘yicha qo‘shilgan ariza (`MERGED`) operatorga chiqmaydi — urinish va SMS faqat asosiy lidda.

### Sozlama

BE-48 lid qoidalari (`GET/PUT /admin/settings/leads`, FE-14 ekrani): kalit `no_answer_sms`, 13-qoida, birlik `FLAG`
(0 — o‘chiq, 1 — yoqiq), **sukut 0**. Migratsiya yo‘q: qatori bo‘lmasa kod sukuti (0) ishlaydi. Yoqish — oddiy `PUT`
(izoh majburiy, auditda `lead.setting.update`), kuchga kirish vaqti bilan ham rejalashtirsa bo‘ladi. Qiymat urinish
yozilgan paytdagisi olinadi.

```http
PUT /admin/settings/leads/no_answer_sms
{ "value": 1, "comment": "Ega qarori: 13-qoida SMS ini yoqish" }
```

## [taklif]lar

1. **SMS matni.** TZ dagi gap + brend + aloqa telefoni (EQ-05):

   > Elchi Market: Buyurtmangiz bo‘yicha qo‘ng‘iroq qildik, lekin bog‘lana olmadik. Tez orada yana qo‘ng‘iroq qilamiz.
   > Aloqa: +998 71 200 00 00

   Aloqa telefoni — `CUSTOMER_SUPPORT_PHONE` (`+998XXXXXXXXX`, notification-service muhiti). Berilmasa (EQ-05 javobi
   yo‘q) — oxirgi gapsiz. Matnda tovar nomi va narx yo‘q: SMS qisqa bo‘lsin, ism va tovar begona ko‘zga ko‘rinmasin.
   Matn `apps/notification-service/src/no-answer-sms.ts` da.
2. **Yuborish oynasi 09:00–21:00** (Toshkent, 3-qoidaning qo‘ng‘iroq oynasi bilan bir xil). Hodisa 21:00–09:00 da
   tushsa, SMS rad etilmaydi — ertasi (yarim tundan keyin bo‘lsa shu kuni) 09:00 ga suriladi. Qayta urinish ham shu
   oynada (kunduzgi xato SMS kechasi qayta ketmaydi). Oyna notification-service da qat’iy (BE-87 ommaviy SMS tinch
   oynasi mexanizmi, `sms-quiet-hours.ts`), BE-48 dagi `call_window_*` sozlamasiga ergashmaydi — kerak bo‘lsa keyin
   ulanadi.
3. **Yuborilmaydi:** sayt SMS tasdig‘idagi lid (`confirm_mode = SMS` — mijoz allaqachon SMS havola olgan), tekshiruvdagi
   lid (`review_reason` — spam shubhasi) va boshqa lidga qo‘shilgan lid.
4. **«Aloqa bo‘lmadi».** `max_attempts` 2 ga tushirilgan bo‘lsa, ikkinchi urinish lidni «Aloqa bo‘lmadi» ga yopadi —
   SMS baribir ketadi (mijoz qo‘ng‘iroqni ko‘rgani yaxshi).
5. **Provayder xatosi.** BE-24 qoidasi: 5 tagacha urinish (15 s, 60 s, 4, 8 daqiqa — BE-71), 24 soatdan keyin «eskirgan». SMS
   jurnali buyurtma kartasida emas (buyurtma hali yo‘q) — `notification.notification` da, `type = lead_no_answer`,
   `data.leadId`.
6. **Telefoniya ulanmagan** (EQ-02): natija qo‘lda kiritiladi — qoida bir xil ishlaydi.

## Ochiq savollar (egaga)

1. SMS matni va aloqa telefoni (EQ-05) — tasdiqlanadimi? Rus tilida ham kerakmi (mijoz tili ma’lum emas)?
2. Yuborish oynasi 09:00–21:00 — maqulmi yoki SMS darhol (kechasi ham) ketsinmi?
3. Ikkinchi emas, birinchi muvaffaqiyatsiz urinishdan keyin yuborish kerak bo‘lsa — raqam sozlamaga chiqariladi.

## Testlar

- `apps/lead-service/src/no-answer-sms.integration.spec.ts` (PostgreSQL): sozlama sukuti, TC1, TC2, TC6, «band» va
  «o‘chiq», qayta ochilgan lid, `max_attempts = 2`, sayt SMS tasdig‘i va tekshiruvdagi lid.
- `apps/notification-service/src/no-answer-sms.integration.spec.ts` (PostgreSQL): matn (qabul 2), TC3 (21:30 → 09:00),
  TC4 (takror va boshqa `eventId`), TC5 (provayder xatosi → `RETRY` → yuborildi), noto‘g‘ri hodisa.
- `apps/notification-service/src/no-answer-sms.spec.ts`: matn va 09:00–21:00 oynasi chegaralari.
- `apps/lead-service/src/lead-rule-settings.spec.ts`, `lead-rule-settings.integration.spec.ts`,
  `apps/api-gateway/src/admin/admin-lead-settings.http.spec.ts` — 14-kalit.

| TC | Natija |
| --- | --- |
| TC1 1-urinish → SMS yo‘q; 2-urinish → 1 daqiqada SMS | ✓ (relay commitdan keyin darhol, SMS birinchi urinishda) |
| TC2 3-urinish → SMS yo‘q | ✓ |
| TC3 2-urinish 21:30 da → ertasi 09:00 | ✓ |
| TC4 hodisa ikki marta → bitta SMS | ✓ |
| TC5 provayder xatosi → qayta urinish, lid holati o‘zgarmaydi | ✓ (lid notification-service ga bog‘liq emas) |
| TC6 sozlama o‘chiq → SMS yo‘q | ✓ |
