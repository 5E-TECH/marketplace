# BE-93 — Telefon raqamlar to‘plami, javob foizi va telefoniya hisoboti (TEL-15)

TZ: TEL-15, TEL-1; T4 `telephony.phone_number`; T6 «Raqamlar». Ega qarori 2026-12-22 (13-savol): qarorga bog‘liq
bo‘lmagan qism hozir; raqamni provayderda almashtirish — EQ-02 (provayder) va EQ-26 (chegara) dan keyin.

## Nima qilindi

| Qism | Fayl |
|---|---|
| Jadvallar: `lead.phone_number`, `phone_number_setting`, `phone_number_check_run`, `phone_number_log` | `apps/lead-service/src/migrations/1800000010930-phone-number-pool.ts` |
| Navbat (`callerId`), admin amallari, sozlama | `apps/lead-service/src/telephony/phone-number.service.ts` |
| Kunlik tekshiruv: spam belgisi, almashtirish, audit, xabar | `apps/lead-service/src/telephony/phone-number-check.service.ts`, `phone-number.scheduler.ts` |
| Almashtirish interfeysi va stub | `apps/lead-service/src/telephony/phone-number-provisioner.ts` |
| Hisobot | `apps/lead-service/src/telephony/call-report.service.ts`, ta’riflar — `call-stats.ts` |
| API | `apps/api-gateway/src/calls/phone-numbers.controller.ts` |
| Adminga xabar | `apps/notification-service/src/phone-number-messages.controller.ts` |

`CallService` da faqat `callerId` tanlash o‘zgardi. Yangi env yo‘q.

## Navbat

- Yangi qo‘ng‘iroqqa eng uzoq ishlatilmagan raqam beriladi (`ACTIVE`, spam emas). Tanlov qo‘ng‘iroq tranzaksiyasi
  ichida va navbat qulfi bilan: qo‘ng‘iroq yozilmasa navbat siljimaydi, parallel qo‘ng‘iroqlar ham navbat tartibida.
  Qulf 1 soniyada bo‘shamasa (osilib qolgan tranzaksiya) — navbatsiz, istalgan ishlatiladigan raqam: qo‘ng‘iroq to‘xtamaydi.
- Tanlangan raqam `call.platform_number` da — hisobot shu bo‘yicha.
- Ishlatiladigan raqam yo‘q — BE-15 dagidek: `TELEPHONY_CALLER_ID`, u ham bo‘lmasa provayder o‘zi tanlaydi. Istisno:
  `TELEPHONY_CALLER_ID` to‘plamda bo‘lib, spam, o‘chiq, almashtirilgan yoki o‘chirib tashlangan bo‘lsa — ishlatilmaydi,
  raqamni provayder tanlaydi. Uni qaytarish uchun raqam to‘plamga qayta qo‘shiladi.

## Kunlik tekshiruv

Toshkent 04:40 da, bitta nusxada (yetakchi qulf, BE-03) va kuniga bir marta (`phone_number_check_run`). Cron 23:40 gacha
har soat uradi: 04:40 da servis o‘chiq bo‘lsa yoki baza xatosi sabab biror raqam tekshirilmay qolsa, o‘sha kuni
keyinroq bajariladi (belgilangan va so‘ralgan raqamlar takrorlanmaydi).

| Holat | Natija |
|---|---|
| Javob foizi chegaradan past, almashtirish ulanmagan (hozir) | `spam` (AUTO), audit, adminga xabar |
| … almashtirish ulangan, provayder raqam berdi | eski — `REPLACED`, yangisi navbatda (so‘rovdan oldin to‘plamda o‘chiq yoki spam holda turgan bo‘lsa ham toza holatda), audit, xabar |
| … provayder xatosi | raqam o‘zgarmaydi (spam belgisi bilan qoladi, ishlatilmaydi), `replaceError`, audit, ogohlantirish; ertaga o‘sha `requestId` bilan qayta |
| … provayder raqam berdi, lekin bizda saqlanmadi | yangi raqam xabar, audit va jurnalda; ertaga o‘sha `requestId` bilan yakunlanadi |
| Davrda qo‘ng‘iroq `minCalls` dan kam | baholanmaydi |

Provayderga so‘rov ketishidan oldin raqam band qilinadi (`replace_requested_at`): admin belgini olgan yoki raqamni
o‘chirgan bo‘lsa provayderga borilmaydi. So‘rov ketgach natija aniq bo‘lguncha (javob kutilmoqda, vaqt tugadi yoki yangi
raqam saqlanmadi) admin raqamni o‘zgartira olmaydi — 409 `PHONE_NUMBER_REPLACING`: eski raqam endi platformaniki
bo‘lmasligi mumkin. Provayder aniq rad etsa (`PhoneNumberRejectedError`) raqam darhol bo‘shaydi; natija birinchi
so‘rovdan ikki kun ichida aniqlanmasa — qaror yana adminda. Bitta raqamdagi xato qolganlarini to‘xtatmaydi.

Admin qo‘lda spam qilgan raqam ham almashtiriladi; `INACTIVE` — yo‘q. Admin belgini olsa, javob foizi shu paytdan qaytadan
hisoblanadi (eski qo‘ng‘iroqlar ertaga yana spam qilib qo‘ymasin).

Audit (`GET /admin/audit?entityType=PhoneNumber`): `telephony.number.add`, `.update`, `.delete`, `.settings.update` — kim;
`telephony.number.spam`, `.replaced`, `.replace-failed` — tizim. Identity javob bermasa tizim amali `phone_number_log` da.

Xabar — `telephony.number.alert` hodisasi (outbox, `LEAD_OUTBOX_RELAY=on`), har faol admin va superadmin paneliga, tur
`phone_number_alert` (`docs/EVENTS.md`).

## API

| Yo‘l | Kim | Nima |
|---|---|---|
| `GET /calls/report?from&to&groupBy&operatorId&number` | nazoratchi, admin, superadmin | Soni, javob foizi, o‘rtacha davomiylik; kesim: `NUMBER` (sukut), `DAY`, `OPERATOR`, `CHANNEL` |
| `GET /admin/phone-numbers?replaced` | admin, superadmin | To‘plam: holat, spam, joriy ko‘rsatkichlar, oxirgi tekshiruv |
| `POST /admin/phone-numbers` `{number, provider?}` | admin, superadmin | Qo‘shish; 409 `PHONE_NUMBER_EXISTS` |
| `PATCH /admin/phone-numbers/{id}` `{status?, spam?, reason?}` | admin, superadmin | `ACTIVE`/`INACTIVE`, spam belgisi; 409 `PHONE_NUMBER_REPLACED`, `PHONE_NUMBER_REPLACING` |
| `DELETE /admin/phone-numbers/{id}` | admin, superadmin | To‘plamdan olib tashlash (hisobot saqlanadi); 409 — yuqoridagidek |
| `GET /admin/settings/phone-numbers` | admin, superadmin | Chegara va davr |
| `PUT /admin/settings/phone-numbers` `{minAnswerPercent, windowDays, minCalls}` | superadmin | Keyingi tekshiruvdan |

Hisobot manbai va davr filtri — BE-15 `GET /calls` bilan bir xil: `totals.calls` = o‘sha ro‘yxatdagi `total`.

## [taklif]lar

1. **Sozlama sukutlari** (TZ da qiymat yo‘q, EQ-26): javob foizi < 30%, oxirgi 7 kun, kamida 50 qo‘ng‘iroq. Chegaralar:
   0–90% (0 — avtomatik belgi o‘chiq), 1–90 kun, 1–10 000 qo‘ng‘iroq.
2. **Javob foizi maxraji** — mijozgacha yetgan qo‘ng‘iroqlar: javob berdi, javob bermadi, band, o‘chiq. Operator olmagan,
   to‘xtatgan yoki provayder boshlamagan qo‘ng‘iroq foizga kirmaydi (raqam aybi emas), soniga kiradi (`notReached`).
   Foiz 0,1 gacha pastga yaxlitlanadi: chegaradan past raqam ekranda ham past ko‘rinadi.
3. **Provayder xatosida** spam belgisi qoladi, faqat raqamning o‘zi o‘zgarmaydi: past raqamdan qo‘ng‘iroq qilinmaydi.
4. **Tekshiruv vaqti** 04:40 (ish vaqtidan oldin; BE-83 00:40 va BE-52 03:20 bilan to‘qnashmaydi).
5. **Hamma raqam spam bo‘lsa** qo‘ng‘iroqlar to‘xtamaydi (yuqoridagi zaxira); xabarda «Ishlatiladigan raqam qolmadi».
6. **Hisobot davri** sukuti 7 kun, ko‘pi bilan 366 kun.
7. **O‘chirib tashlangan raqam** env da qolgan bo‘lsa ham ishlatilmaydi: admin uni odatda provayderga qaytargani uchun
   o‘chiradi, undan qo‘ng‘iroq rad etilardi.

## Keyin (EQ-02 va EQ-26 dan so‘ng)

1. EQ-02: `PhoneNumberProvisioner` ga provayder adapteri yoziladi va `lead.module.ts` da `StubPhoneNumberProvisioner`
   o‘rniga ulanadi. Shartlari interfeysda: `requestId` bo‘yicha idempotent, o‘z kutish vaqti, aniq rad —
   `PhoneNumberRejectedError`, xato matnida maxfiy qiymat yo‘q. Kalit — faqat env da.
2. EQ-26: chegara va davr superadmin sozlamasida o‘zgartiriladi, kod o‘zgarmaydi.
3. PR #201 (BE-89) birlashgach, xohlansa `telephony.number.alert` umumiy `LeadOutboxRelayService` ga ko‘chiriladi: hozir
   parallel ish fayllariga tegmaslik uchun alohida (`PhoneNumberScheduler.relayAlerts`).

## Testlar

- `apps/lead-service/src/telephony/phone-number.integration.spec.ts` (PostgreSQL, haqiqiy `CallService`) — TC1–TC6.
- `apps/api-gateway/src/calls/phone-numbers.http.spec.ts` — rollar, tekshiruv, audit.
- `apps/notification-service/src/phone-number-messages.integration.spec.ts` (PostgreSQL) — xabarlar.
