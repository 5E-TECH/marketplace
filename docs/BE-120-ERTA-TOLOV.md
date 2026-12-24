# BE-120: Optovikka erta to‘lov (faktoring) — so‘rov, foiz, moliya tasdig‘i (TZ 6.8 MOL-10)

Ega qarori (2026-12-23): pul platformaniki; foiz va limit superadmin sozlamasida, kiritilmaguncha o‘chiq; erta to‘langan
tovar qaytsa, keyingi haftalik aktdan ayriladi. `[taklif]` — ega, buxgalter yoki yurist tasdiqlashi kerak.

## Qanday ishlaydi

1. **Optovik** kabinetda summa so‘raydi. Foiz hozirgi sozlamadan olinadi va so‘rovga muhrlanadi:
   10 000 000 so‘m, 2% → 200 000 platformaga, 9 800 000 optovikka.
2. **Moliya** tasdiqlaydi yoki rad etadi. Optovikning ochiq erta to‘lovlari shu so‘rov bilan 5 mln so‘mdan oshsa, ikki xil
   xodim kerak. Pul yechishdagi (BE-23) chegara, lekin jami bo‘yicha: u yerda kuniga bitta so‘rov, bu yerda bunday cheklov
   yo‘q, bo‘lib so‘rash ikkinchi tasdiqni aylanib o‘tardi [taklif].
3. **Bank fayli** — haftalik akt fayli bilan bir formatda, bitta so‘rovga bitta to‘lov topshiriqnomasi (`ET-000012`).
4. **«To‘landi»** — ledgerga bitta `EARLY_PAYMENT` jurnali: optovikdan −10 000 000, bankdan 9 800 000, platformaga 200 000.
5. **Keyingi haftalik akt** 10 000 000 ni ayiradi. Akt, PDF va bank faylida «Erta to‘lov» alohida qator.

| Holat | Ledger | Mavjud summa | Haftalik akt | Rad / bekor |
| --- | --- | --- | --- | --- |
| `REQUESTED` | yo‘q | band | ta’sir qilmaydi | moliya / optovik |
| `APPROVED` | yo‘q | band | ta’sir qilmaydi | moliya |
| `EXPORTED` (bank fayli olingan) | yo‘q | yechilgan | **ayiradi** | yo‘q |
| `PAID` | yozilgan | yechilgan | ayiradi | yo‘q |
| `REJECTED`, `CANCELLED` | yo‘q | bo‘shagan | ta’sir qilmaydi | — |

Pul majburiyati bank faylidan boshlanadi, tasdiqdan emas. Tasdiqdan keyin haftalik fayl oldinroq olinib, shu pulni to‘lab
yuborsa, erta to‘lov fayli 409 beradi — bir pul ikki yo‘ldan chiqmaydi. Bunday so‘rovni moliya rad etadi.

## Mavjud summa va limit

- **Asos — `AVAILABLE`** [taklif]: Elchi puli platformaga kelgan, lekin haftalik aktda hali to‘lanmagan tovar. `HOLD` (Elchi
  puli kelmagan) kirmaydi: aks holda platforma Elchi qarzini ham o‘z puli bilan yopardi. EQ-34 da bu savolga javob yo‘q.
- Ayiriladi: saqlash haqi, qarz, bank faylidagi (hali «To‘landi» bosilmagan) aktlar va erta to‘lovlar, ochiq so‘rovlar,
  qaytarish so‘ralgan yoki moliyada xatosi ochiq buyurtmalar.
- **Limit — optovikning jami ochiq erta to‘lovi, so‘mda** [taklif]: ochiq so‘rovlar + aktda hali ayirilmagan erta to‘lovlar +
  yopilmagan qarz. Bir so‘rovga limit bo‘lganda uni bir necha so‘rov bilan aylanib o‘tish mumkin edi.
- Moliya ko‘rib chiqmagan so‘rov optovikda bitta [taklif]: ikki marta bosish ikkita so‘rov bo‘lmaydi.
- Tasdiqda va bank faylida mavjud summa qayta tekshiriladi, limit — faqat so‘rovda.

## Akt formulasi

`O‘tkaziladi = tovarlar jami − oldingi qarz − saqlash xizmati − erta to‘lov`, 0 dan kam emas. Ayirish tartibi shu.

- Hisob bitta joyda: `SettlementService.freeze` va `wholesalerPosition` (`early-payment.sql.ts`). Erta to‘lovlar aktga tuzilganda
  biriktiriladi; fayl olinguncha qo‘shilgani — muzlatishda.
- **Yetmasa** — BE-118 qoidasi: qolgani `carriedDebt`, keyingi aktda «Oldingi aktlardan qolgan qarz» qatorida.
- **Tovarsiz akt** (faqat saqlash haqi) erta to‘lovni olmaydi; faqat erta to‘lov uchun akt tuzilmaydi. U tovarli birinchi
  aktni kutadi.
- **Tovar qaytsa:** aktgacha — erta to‘lov qolgan tovardan ayriladi, hammasi qaytgan akt `VOID` bo‘ladi va erta to‘lov keyingi
  tovarli aktga o‘tadi. Aktdan keyin — odatdagi qaytarish qarzi. Foiz qaytarilmaydi [taklif].
- **Eski haftaning olinmagan akti:** o‘tkaziladigan puli yo‘q bo‘lsa, keyingi fayl paytida yopiladi (BE-118 qoidasi). Puli
  bor eski aktning fayli kech olinsa, erta to‘lov yangi aktdan eskisiga ko‘chadi — aks holda eski akt to‘liq to‘lanib,
  ortiqcha pul chiqardi.
- Ayirish tovar bo‘yicha emas, summa bo‘yicha: erta to‘lov eng yaqin aktdan to‘liq ayriladi, tovarining muddati kelmagan
  bo‘lsa ham [taklif]. Platforma puli shunda eng tez qaytadi.

## Sozlama

`PUT /admin/finance/settings/{key}` — faqat SUPERADMIN, izoh va audit bilan (BE-27). Seed yo‘q.

| Kalit | Qiymat |
| --- | --- |
| `early_payment_fee_percent` | butun foiz, 0–20 (yuqori chegara ortiqcha noldan himoya [taklif]) |
| `early_payment_limit` | so‘m, bir optovikka |

Biri kiritilmagan yoki 0 bo‘lsa — o‘chiq: yangi so‘rov 400, aktlar avvalgidek. O‘chirish faqat yangi so‘rovni to‘xtatadi,
yuborilganini moliya tugatadi yoki rad etadi. Foiz yuqoriga yaxlitlanadi, qoldiq platformaga.

## API

| Yo‘l | Kim | Nima |
| --- | --- | --- |
| `GET /wholesaler/early-payments?status=&page=&limit=` | optovik (faqat o‘ziniki) | `terms {enabled, feePercent, limit, limitUsed, available, maxAmount, blockReason}` va so‘rovlar |
| `POST /wholesaler/early-payments` `{amount}` | tasdiqlangan optovik | 201 — so‘rov; 400 — `errorCode` pastda |
| `POST /wholesaler/early-payments/{id}/cancel` | optovik | faqat `REQUESTED`; begona — 404 |
| `GET /admin/finance/early-payments?status=&wholesalerId=`, `/{id}` | ADMIN, FINANCE, SUPERADMIN | ro‘yxat, bitta so‘rov |
| `POST /admin/finance/early-payments/{id}/approve` | FINANCE, SUPERADMIN | so‘ragan odamning o‘zi — 403; summa yetmasa — 409 |
| `POST /admin/finance/early-payments/{id}/reject` `{reason}` | FINANCE, SUPERADMIN | bank fayligacha |
| `GET /admin/finance/early-payments/{id}/bank-file` | FINANCE, SUPERADMIN | CSV; birinchi yuklash `EXPORTED` qiladi |
| `POST /admin/finance/early-payments/{id}/paid` | FINANCE, SUPERADMIN | faqat fayldan keyin; takror — o‘sha natija |

So‘rov xatolari: `EARLY_PAYMENT_DISABLED`, `EARLY_PAYMENT_REQUEST_OPEN`, `EARLY_PAYMENT_OVER_LIMIT`,
`EARLY_PAYMENT_OVER_AVAILABLE`, `EARLY_PAYMENT_TOO_SMALL`.

Mavjud javoblarga qo‘shildi: akt — `earlyPaymentAmount`, `earlyPayments[]`; panel `money.earlyPayments`; komissioner hisoboti —
`acts[].earlyPaymentAmount`, `totals.earlyPaymentAmount`, `debtIncludesEarlyPayment`, `earlyPaymentsOpen` (puli chiqqan,
aktda hali ayirilmagan — qarzga kirmaydi, PDF da alohida qator). Sotuv CSV sida (BE-79) o‘tkazmasiz yopilgan akt tovari
«To‘lanadigan» emas, «Aktda hisoblangan (o‘tkazmasiz)».

Frontend uchun: `terms.enabled` false bo‘lsa bo‘limni yashirsin; eng katta summa — `terms.maxAmount`; foizni o‘zi
hisoblamasin, javobdagi `feeAmount` va `netAmount` ni ko‘rsatsin. `EXPORTED` dan keyin rad tugmasi yo‘q.

## Soliq (BE-104) [taklif — buxgalter tasdiqlaydi]

Foiz — platforma daromadi deb olindi: aylanma solig‘i bazasiga va 5 mlrd chegarasi hisobiga **kiradi**, «To‘landi»
bosilgan kunda. Hisobotda alohida qator: «Erta to‘lov foizi (optoviklardan)». Bazaga kirmasin desa, `TURNOVER_BASE_LINES`
dan olib, `platform` solishtiruviga alohida qo‘shish kerak (rad to‘lovi kabi). BE-46 `platformShare` ga kirmaydi.

## Ochiq savollar

- **Ega:** asos faqat Elchi puli kelgan tovarmi (hozir shunday) yoki yetkazilgan, puli hali kelmagani hammi?
- **Ega:** limit optovikning jami ochiq erta to‘lovigami (hozir shunday), bir so‘rovgami yoki mavjud summadan foizmi?
  Platforma bo‘yicha umumiy chegara kerakmi — hozir yo‘q.
- **Ega:** foiz bir martalik (hozir shunday), muddatga bog‘liq emas. 1,5% kabi kasr foiz kerakmi — hozir faqat butun.
- **Ega:** erta to‘lov olgan optovik sotuvni to‘xtatsa va tovari qaytsa, qarz ledgerda qoladi, undirish yo‘li yo‘q.
- **Yurist:** erta to‘lov optovikka qarz berish (moliyalashtirish yoki faktoring) hisoblanadimi, litsenziya yoki alohida
  shartnoma kerakmi? Komissiya shartnomasida foiz va aktdan ayirish haqida band bormi?
- **Buxgalter:** foiz qaysi daromad turi, soliq bazasiga qaysi kunda kiradi, optovikka hisob-faktura kerakmi?

## Kirmadi

- Optovikka xabar (tasdiqlandi, rad etildi, to‘landi) — holat kabinetda ko‘rinadi.
- Optovik so‘rovdan keyin bloklansa, so‘rov o‘zi to‘xtamaydi (yangi so‘rov 403) — moliya rad etadi.
- Bank rad etgan to‘lovni `EXPORTED` dan qaytarish: haftalik aktda ham yo‘q. Rekvizit tuzatilib, fayl qayta yuklanadi —
  raqam va summa o‘sha. «To‘landi» bosilmaguncha akt PDF ida «to‘lov kutilmoqda» yoziladi.

## Baza va deploy

- finance `1800000120000-be120-early-payment`: `finance.early_payment`, `finance.early_payment_approval`;
  `wholesaler_settlement.early_payment_amount`; ledger CHECK lariga `EARLY_PAYMENT`, `EARLY_PAYMENT_FEE`. Puli chiqqan
  so‘rov bo‘lsa `down` to‘xtaydi.
- finance-service va api-gateway birga yangilansin. Yangi env yo‘q. Foiz va limitni shundan keyin kiriting.

## Qo‘lda tekshirish

1. Sozlama bo‘sh: `GET /wholesaler/early-payments` — `enabled: false`; `POST` — 400.
2. **Foiz 2, limit 10 000 000** kiriting (superadmin). Auditda ikki yozuv.
3. **TC3:** 10 000 001 so‘rang — 400 `EARLY_PAYMENT_OVER_LIMIT`.
4. **TC1:** 10 000 000 so‘rang, ikki moliya xodimi tasdiqlasin, bank faylini yuklang — summa 9 800 000. «To‘landi» dan keyin
   `GET /admin/finance/accounts/PLATFORM_SERVICE/-/entries?search=early-payment:<id>` — 200 000.
5. **TC2:** `POST /admin/finance/settlements/run` — aktda `earlyPaymentAmount` 10 000 000, PDF da «Erta to‘lov».

## Testlar

- `apps/finance-service/src/ledger/early-payment.integration.spec.ts` (PostgreSQL): TC1–TC3, o‘chiq holat, parallel va takror,
  tasdiq qoidasi, qaytarish, qarz va saqlash bilan birga, eski akt, begona optovik, yaxlitlash, BE-46, BE-104, migratsiya va
  tasodifiy ketma-ketlik (chiqqan pul = tovar − foiz − saqlash, balans 0).
- `apps/api-gateway/src/withdrawals/early-payments.controller.spec.ts`: rollar, audit, so‘rov tanasi.
