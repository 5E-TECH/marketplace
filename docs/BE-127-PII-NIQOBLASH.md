# BE-127: saqlash muddati o‘tgan shaxsiy ma’lumotni niqoblash (TZ T8)

Bog‘liq: EQ-35 (saqlash muddatlari — yurist), BE-03 (yetakchi qulf), BE-52 (qo‘ng‘iroq yozuvi va nizo), BE-64/65 (qora
ro‘yxat, firibgarlik), BE-110 (takroriy xarid), BE-123 (darvozalar).

Ega qarori (2026-12-22, 4-savol): mexanizm quriladi, **sozlamada o‘chiq**. Yurist muddatni aytmaguncha (EQ-35) hech bir
yozuv niqoblanmaydi va o‘chirilmaydi.

## Holat: o‘chiq

- Sozlama jadvali (`lead.pii_retention_setting`) bo‘sh yaratiladi: qator yo‘q — o‘chiq, muddatlar bo‘sh.
- Yoqish uchun superadmin uchalasini birga beradi: `enabled: true`, kamida bitta muddat, asos (`comment`).
- Shubhali har qanday holat — o‘chiq: checkout sozlamani ola olmasa, muddat bo‘sh yoki chegaradan tashqari bo‘lsa.
- Isbot: `test/be127-pii-mask.integration.spec.ts`, «sukutda o‘chiq» — ikkala sxemaning **hamma jadvali**, qator versiyasi
  (`xmin`) bilan, jarayondan oldin va keyin bir xil. «Nazorat» testi aynan shu yozuvlar yoqilganda niqoblanishini ko‘rsatadi.

**Niqoblash qaytarilmaydi.** Yoqishdan oldin zaxira nusxa oling. Migratsiya ham niqoblangan yozuv bo‘lsa qaytmaydi.

## Nima qilindi

| Qism | Qayerda |
|---|---|
| Sozlama: `GET`/`PUT /api/v1/admin/settings/pii-retention` | gateway `admin-pii-retention.controller.ts`; `lead.pii_retention_setting` (faqat qo‘shiladi — tarix) |
| Buyurtmalar, har kuni Toshkent 03:40 | `apps/checkout-service/src/pii` · `runAsLeader('checkout-pii-mask')` |
| Lidlar, har kuni Toshkent 04:10 | `apps/lead-service/src/pii` · `runAsLeader('lead-pii-mask')` |
| Partiya 200 ta, bir kechada ko‘pi bilan 20 000 lid va 20 000 buyurtma; takror ishga tushish xavfsiz | `pii_masked_at` |
| Audit: nechta yozuv o‘zgardi | `lead.pii_mask_run`, `checkout.pii_mask_run` (niqoblash bilan bitta tranzaksiyada) va umumiy audit `pii.mask.run`; sozlama — `pii.retention.update` |

Sozlama har partiyadan oldin qayta o‘qiladi: superadmin o‘chirsa, ishlab turgan jarayon keyingi partiyadan oldin to‘xtaydi.

### Nima niqoblanadi

| Maydon | Natija |
|---|---|
| Ism | `***` |
| Telefon | `*` + 11 belgi + oxirgi 4 raqam (masalan `*x8Kd_a91Lqz4567`) |
| Manzil (ko‘cha, uy) | o‘chadi (`NULL`) |
| Viloyat va tuman, summa, sana, holat, tovar, sub/utm | **o‘zgarmaydi** (statistika) |

Shu lid yoki buyurtmaning nusxalari ham tozalanadi: manzil tuzatish tarixi, `lead.confirmed` / `order.status.changed` / SMS
hodisalari, buyurtma yaratish so‘rovi, Meta CAPI jurnalidagi telefon xeshi, firibgarlik dalilidagi manzil, qora ro‘yxat
yozuvlaridagi raqam. Izoh, sabab va firibgarlik matnlarida telefon raqami `***` bo‘ladi, qolgan matn qoladi (bazadagi
`pii_scrub_text`); «Manzil noto‘g‘ri» izohi to‘liq yopiladi.

Saytdan kelgan lidsiz shikoyatda (BE-137) ism va raqam shikoyatning o‘zida turadi — yopilganidan (yopilmagan bo‘lsa,
yozilganidan) muddat o‘tgach ular ham niqoblanadi. Tokensiz shikoyat lidni ko‘pi bilan bitta muddat ushlab turadi: uni begona
odam ham yubora oladi.

Matn qoidasining chegarasi:
- mavjud operator yoki shahar kodi bilan boshlangan 9 xonali son (masalan, `901234567` posilka raqami) telefondan
  farqlanmaydi — u ham yopiladi;
- niqoblangandan **keyin** yozilgan izoh qayta tekshirilmaydi; firibgarlik matnlari — hodisa yopilganidan muddat o‘tgach
  tekshiriladi;
- lidga bog‘lanmagan firibgarlik yozuvi (sotuvchi, sahifa yoki operator bo‘yicha hodisa va chora matni) tegilmaydi.

Bazadagi CHECK niqoblangan qatorga to‘liq raqam, ism yoki manzilni qaytib yozdirmaydi.

### Qaysi yozuvning muddati o‘tgan

Muddat oxirgi harakatdan sanaladi (yaratilgan kundan emas).

| Yozuv | Shart | Muddat |
|---|---|---|
| Buyurtmasiz lid | «Rad etildi», «Yaroqsiz», «Aloqa bo‘lmadi»; «Dublikat» — asosiy lidi niqoblangach | `leadRetentionDays` |
| Buyurtma | «Yopildi», «Qaytib saralandi», «Bekor» | `orderRetentionDays` |
| Eski sayt buyurtmasi | bekor, pul qaytarilgan yoki hamma posilkasi yakunlangan | `orderRetentionDays` |
| Buyurtmali lid | buyurtmasi niqoblangach (checkout tasdiqlaydi) | buyurtma bilan |

Ochiq lid va yakunlanmagan buyurtma hech qachon niqoblanmaydi (eski saytdagi to‘lanmagan qoralama ham).

**Muddat uzayadi:**
- nizoli buyurtma — nizo ochiq ekan; yopilgach — nizoning 1 yili (`keep_until`) tugaguncha va yopilganidan to‘liq muddat
  o‘tguncha;
- Elchi ziddiyati — 1 yil; hal bo‘lmagan qaytarish so‘rovi — hal bo‘lguncha;
- lidda yoki uning dublikatida shikoyat, firibgarlik hodisasi (guruh dalilida ham; ikkalasi ham yopilganidan to‘liq muddat
  o‘tguncha) yoki nizoli qo‘ng‘iroq (BE-52) — lid ham, uning **buyurtmasi ham** kutadi. Checkout buni lead-service dan so‘raydi; javob bo‘lmasa, o‘sha kecha buyurtma niqoblanmaydi;
- yuborilmagan hodisa bor yozuv — yuborilguncha.

## Telefon bo‘yicha qidiruvlarga ta’siri

| Qidiruv | Ta’sir |
|---|---|
| Dublikat (30 kun), ochiq buyurtmali qayta ariza, sayt SMS cheklovi | yo‘q: muddat kamida 90 kun, ochiq yozuv niqoblanmaydi |
| Firibgarlik detektorlari (manzil, qurilma, o‘z buyurtmasi) | yo‘q: sozlamadagi eng uzun oyna 90 kun |
| Darvoza B «takroriy xarid ulushi» (BE-123) | yo‘q: niqob bir raqam uchun doim bir xil, hisob ikki yo‘nalishda ham solishtiradi |
| Qora ro‘yxat (2 marta rad) | **bor**: niqoblangan rad etish endi sanalmaydi — 2-taklif |
| BE-110 «olib kelgan sotuvchi» ulushi (`findRepeatSeller`) | **bor**: birinchi buyurtma niqoblansa, mijozning keyingi xaridida sotuvchi topilmaydi — 3-taklif. Yozilib bo‘lgan ulushlar o‘zgarmaydi |
| Admin lid va buyurtma qidiruvi | niqoblangani ism bo‘yicha topilmaydi; raqami va sahifa kodi bilan topiladi |
| Lid kartasidagi «shu raqamdan boshqa lidlar» soni | qaytgan mijozda niqoblangan lidlar sanalmaydi |
| Operator «dublikat» belgisi | asosiy lid niqoblangan bo‘lsa — 400 (raqam mos kelmaydi) |
| Lidni qayta ochish | 409 `LEAD_PII_MASKED` |

## [taklif]lar (ega yoki yurist tasdiqlashi kerak)

1. **Telefon niqobi kalitli** (HMAC, `INTEGRATION_CREDENTIAL_SECRET`). Oddiy `****4567` statistikani buzardi: oxirgi 4 raqam
   minglab mijozda bir xil. Kalit va bazaga birga ega odam raqamni tanlab topishi mumkin, ya’ni bu to‘liq anonim emas —
   **yuristga aytilsin**. Kalit almashtirilsa, eski va yangi niqoblar mos kelmaydi (faqat takroriy xarid ulushiga ta’sir qiladi).
2. **Qora ro‘yxat unutadi**: muddati o‘tgan rad etish sanalmaydi. Muqobil — niqob bo‘yicha sanashda davom etish (kichik
   o‘zgarish, ma’lumot yo‘qolmaydi).
3. **BE-110 bilan bog‘lash**: `findRepeatSeller` raqam bilan birga niqobni ham qidirsin
   (`customer_phone = ANY([raqam, piiPhoneToken(raqam)])`), aks holda sotuvchi muddat o‘tgach ulushini yo‘qotadi
   yoki 12 oylik muddat (BE-109) keyingi sotuvchi buyurtmasidan qayta boshlanadi. **Yoqishdan
   oldin hal qilinishi shart** (kichik ish; pul qoidasi bo‘lgani uchun bu PR da o‘zgartirilmadi).
4. **Ikki alohida muddat** (lid va buyurtma): asoslari har xil, yurist har xil muddat aytishi mumkin. Biri `null` bo‘lsa — shu
   qism ishlamaydi.
5. **Muddat chegarasi 90–3650 kun**: 90 — telefon va manzil bo‘yicha qidiradigan eng uzun qoida oynasi.
6. **Yopilgan nizo**: 1 yil (TEL-6 dagidek) va yopilganidan to‘liq muddat — qaysi biri kechroq. Shikoyat va firibgarlik
   hodisasi — yopilganidan to‘liq muddat.
7. **`fraud_action` jurnali** faqat qo‘shiladi qoidasi saqlanadi, bitta istisno bilan: telefonni niqobga va dalildagi manzilni
   `NULL` ga almashtirish, matndagi raqamni yopish (trigger boshqa har qanday o‘zgarishni rad etadi).
8. **Vaqt va hajm**: 03:40 / 04:10, partiya 200, kechasiga 20 000.

## EQ-35 dan keyin qoladigan ish

1. Yurist muddatlarni aytadi → superadmin sozlamaga kiritadi. Kod o‘zgarmaydi.
2. Yuristga savollar:
   - IP, brauzer satri, qurilma ID si va `fbclid` (`lead.lead`, `lead.click`, firibgarlik dalili) shaxsiy ma’lumotmi?
     Hozir tegilmaydi.
   - Operator izohlarini butunlay o‘chirish kerakmi? Hozir faqat telefon raqami yopiladi; izohga yozilgan ism yoki manzilni
     dastur ajrata olmaydi.
3. Boshqa sxemalardagi nusxalar (bu karta — faqat lead va checkout), alohida karta:
   - `integration.parcel_request.payload` — Elchi’ga yuborilgan qabul qiluvchi;
   - `notification.notification_delivery.recipient` va SMS matni;
   - `finance.event_failure.payload` — xato bergan hodisa nusxasi;
   - `identity.users` — ro‘yxatdan o‘tgan xaridor.
4. **BE-108 reklama roziligi** (`lead.marketing_consent`, `marketing_consent_event`) — ataylab tegilmaydi: raqam «STOP» degan
   mijozga qayta SMS yubormaslik uchun kerak. Lekin tarix qatorida lid ID si va to‘liq telefon birga turadi, ya’ni rozilik
   bergan mijozning niqoblangan lidi shu orqali raqamga bog‘lanadi. **Yuristga savol:** rozilik dalili qancha saqlanadi va
   muddatdan keyin bu bog‘lanish uzilsinmi?
5. Zaxira nusxalar va loglar muddati — Dilshod hududi (deploy). RabbitMQ DLQ — 14 kun. Elchi bazasidagi nusxa — Elchi qoidasi.

## Frontend uchun

- `GET /api/v1/admin/settings/pii-retention` — ADMIN, SUPERADMIN. Javob: `enabled`, `leadRetentionDays`,
  `orderRetentionDays`, `comment`, `updatedBy`, `updatedAt` (hech qachon kiritilmagan bo‘lsa — `false` va `null`).
- `PUT` shu yo‘l — SUPERADMIN. To‘rttala maydon majburiy: `enabled`, `leadRetentionDays` (90–3650 yoki `null`),
  `orderRetentionDays` (90–3650 yoki `null`), `comment` (3–500). Yoqishda «qaytarilmaydi» ogohlantirishi kerak.
- Niqoblangan yozuv: ism `***`, manzil `null`. Buyurtma kartasida `lead.customerPhone` `*` bilan boshlansa — niqob:
  qo‘ng‘iroq havolasi o‘rniga `phoneMasked` ni ko‘rsating.
- `POST /admin/leads/:id/reopen` niqoblangan lidda 409 `LEAD_PII_MASKED`.

## Testlar

- `test/be127-pii-mask.integration.spec.ts` — ikkala sxema birga, PostgreSQL: TC1–TC4, sukutda o‘chiq, har himoya sharti
  alohida, niqoblash paytida ochilgan nizo, servis javob bermasa, jarayon o‘rtasida o‘chirish, matn nusxalari, qora ro‘yxat,
  migratsiya qaytarilishi.
- `apps/api-gateway/src/admin/admin-pii-retention.http.spec.ts` — rollar, tekshiruv, audit.
- `libs/common/src/security/pii-mask.spec.ts` — niqob shakli va «shubhali holat — o‘chiq».
