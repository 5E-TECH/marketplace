# Operator sotuv bonusi va oylik bonus hisoboti (BE-51; TZ 5-bo‘lim 14-qoida)

TZ: 5-bo‘lim 14-qoida (01:216) — buyurtmani tasdiqlagan operatorga sotuv bonusi; 2.5-5 (01:118) «Operator oylik maosh va
sotuv bonusini oladi»; 6.3 OPR-7 (01:268) «bonus»; 7-bo‘lim «soxta tasdiq → bonus qaytariladi».
Bog‘liq: BE-45 (upsell bonusi, `docs/BE-45-UPSELL.md`), BE-28 (operator statistikasi), BE-35 va BE-65 (firibgarlik
markazi, `docs/BE-65-FIRIBGARLIK-CHEGARALAR.md`).

EQ-04 (ega qarori) javobsiz. Shuning uchun biznes-qoida savollari [taklif] sifatida Uzum Market’ga o‘xshash variant bilan
yozildi. Summa sozlamada turadi (sukut 0 — bonus hisoblanmaydi), ega keyin o‘zgartiradi. Ochiq savollar oxirida.

## Nima qiladi

1. **Sotuv bonusi.** Bonus buyurtmani tasdiqlagan operatorga (`lead.confirmed_by`) yoziladi. Lid avval boshqa operatorda
   bo‘lgan bo‘lsa ham, bonus avvalgi egasiga emas, tasdiqlaganga tushadi (TC1). Bir buyurtmaga bitta bonus.
2. **Qachon.** Mijoz buyurtmani birinchi marta olganda («Yetkazildi» yoki keyingi holat) yoziladi. Summa — shu paytdagi
   sozlama. Keyin sozlama o‘zgarsa, yozilgan bonus o‘z summasi bilan qoladi.
   - Rad etilgan (mijoz olmagan) buyurtmada bonus yo‘q (TC2).
   - Yetkazilgandan keyin qaytarilsa («Qaytmoqda») bonus bekor qilinadi (TC3). Bu BE-45 qoidasi, ega-savollari 102.
3. **Firibgarlik.** REVOKE_BONUS qarori bonusni haqiqatan bekor qiladi (TC4). Avval bu chora faqat yozib qo‘yilardi.
4. **Statistika.** `GET /operator/stats` javobiga `salesBonus`, `salesBonusCount`, `salesBonusCancelled` va
   `bonusCancellations` qo‘shildi.
5. **Oylik hisobot.** Moliya ish haqi uchun oladi: operator, sotuv soni, bonus, bekor qilingan. JSON va CSV. Faqat FINANCE
   va SUPERADMIN (TC5, TC6).

Ish haqi tizimdan tashqarida to‘lanadi (TZ 2.5). Tizim bonusni faqat hisoblab ko‘rsatadi.

## API

Yo‘llar `/api/v1` bilan.

### Sozlama — `GET /admin/operator-bonus` (ADMIN, SUPERADMIN), `PUT /admin/operator-bonus` (SUPERADMIN)

```
PUT /admin/operator-bonus
{ "saleBonus": 5000, "comment": "Ega qarori: sotuv bonusi 5 000" }
→ 200 { "upsellBonus": 10000, "saleBonus": 5000, "updatedBy": "1", "updatedAt": "…" }
```

- `saleBonus` (yangi) va `upsellBonus` (BE-45) — kamida bittasi kerak. Yuborilmagani o‘zgarmaydi.
- Ikkalasi ham yo‘q, manfiy, kasr yoki izohsiz so‘rov — 400. Izoh 3–500 belgi (BE-27).
- Audit `operator-bonus.settings` (`entityType=OperatorBonusSetting`). Yuborilgan har summa uchun bitta yozuv:
  `meta.field` (`upsellBonus` yoki `saleBonus`), `before`, `after`, `comment`, `ip`.

### Operator statistikasi — `GET /operator/stats?from&to` (BE-28 javobi, yangi maydonlar)

| Maydon | Ma’nosi |
| --- | --- |
| `salesBonus` | Sof sotuv bonusi, so‘m: davrda yozilganlar minus davrda bekor qilinganlar. Manfiy bo‘lishi mumkin. |
| `salesBonusCount` | Davrda yozilgan sotuv bonuslari soni minus bekor qilinganlari. |
| `salesBonusCancelled` | Davrda bekor qilingan sotuv bonuslari, so‘m (qaytarish yoki firibgarlik). |
| `bonusCancellations[]` | Davrda bekor qilingan bonuslar (ikkala tur), yangisi birinchi, ko‘pi bilan 100. |

`bonusCancellations[]` elementi: `{ kind: SALE | UPSELL, leadId, orderId, amount, confirmedAt, cancelledAt,
reason: RETURNED | FRAUD, rule, decidedBy }`.
- `rule` — firibgarlik hodisasi qoidasi, masalan `FAKE_CONFIRM`. Qaytarishda bo‘sh.
- `decidedBy` — qaror qilgan admin ismi. Qaytarishda bo‘sh (tizim).

`upsellBonusCancelled` endi firibgarlik qarori bilan bekor qilingan upsell bonuslarini ham o‘z ichiga oladi.

### Oylik hisobot — `GET /admin/finance/operator-bonuses?month=YYYY-MM` (FINANCE, SUPERADMIN)

Oy Toshkent vaqti bo‘yicha olinadi: 1-kun 00:00 dan keyingi oyning 1-kuni 00:00 gacha. `month` YYYY-MM bo‘lmasa — 400.
Boshqa rollar (OPERATOR, SUPERVISOR, ADMIN …) — 403.

```
→ { month, from, to, closed, generatedAt, saleBonusSetting, upsellBonusSetting,
    items: [ { operatorId, operatorName, sales, salesBonusEarned, upsells, upsellBonusEarned,
               cancelledCount, cancelled, cancelledReturned, cancelledFraud,
               salesBonus, upsellBonus, total } ],
    totals: { …xuddi shu maydonlar, operatorId va operatorName — null } }
```

| Maydon | Ma’nosi |
| --- | --- |
| `sales` | Sotuv soni: shu oyda birinchi marta yetkazilgan, shu operator tasdiqlagan buyurtmalar. |
| `salesBonusEarned` | Shu oyda yozilgan sotuv bonuslari, so‘m. |
| `upsells`, `upsellBonusEarned` | Shu oyda yozilgan upsell bonuslari soni va summasi (BE-45). |
| `cancelledCount`, `cancelled` | Shu oyda bekor qilinganlar soni va summasi (ikkala tur). |
| `cancelledReturned` | `cancelled` ning qaytarish sababli qismi. |
| `cancelledFraud` | `cancelled` ning firibgarlik qarori bilan bekor qilingan qismi. |
| `salesBonus`, `upsellBonus` | Sof summalar: yozilgan minus bekor qilingan. `GET /operator/stats` (shu oy davri) bilan bir xil. |
| `total` | Ish haqiga qo‘shiladi: `salesBonus + upsellBonus`. Manfiy bo‘lsa — keyingi to‘lovdan ushlanadi. |
| `closed` | Oy tugaganmi. `false` — raqamlar hali o‘zgaradi. |

Qatorda shu oyda bonusi yozilgan yoki bekor qilingan operatorlar bor, ID bo‘yicha tartiblangan. Ism identity dan olinadi,
javob bo‘lmasa — `#ID`.

### CSV — `GET /admin/finance/operator-bonuses/csv?month=YYYY-MM` (FINANCE, SUPERADMIN)

- Fayl `operator-bonus_<YYYY-MM>.csv`, UTF-8 BOM, ajratgich «;» (Excel uchun, S1–S3 hisobotidagi tartib).
- Ustunlar: Operator ID; Operator; Sotuvlar; Sotuv bonusi (yozilgan); Upsell tovarlar; Upsell bonusi (yozilgan); Bekor
  qilingan; Bekor qilingan, so‘m; shundan qaytarish; shundan firibgarlik; Sotuv bonusi (sof); Upsell bonusi (sof); Jami.
- Oxirgi qator — «Jami».
- Summalar xom butun son, manfiy ham. Ism formula bo‘lib ochilmaydi (`csvCell`).
- Yuklab olish auditga yoziladi: `finance.operator-bonus.export` (`entityType=OperatorBonusReport`, `entityId` — oy).
  Audit yozilmasa — 503, fayl berilmaydi.
- Cookie bilan kelgan so‘rovda `Authorization` ham, `X-Requested-With` ham bo‘lmasa — 403 (moliya eksportlaridagi kabi).

### Firibgarlik qarori — `POST /admin/fraud/incidents/{id}/decision` `{ action: "REVOKE_BONUS", reason }`

Qaror operator bonuslarini (sotuv va upsell) bekor qiladi. Bekor qilish sababi `FRAUD`, kim va qaysi hodisa yoziladi.
Doira [taklif]:

| Hodisa | Qaysi bonuslar bekor qilinadi |
| --- | --- |
| Lid hodisasi | Shu lidning bonuslari. Operator yozilmagan bo‘lsa, choraning nishoni — lidni tasdiqlagan operator. |
| Operator hodisasi (FAKE_CONFIRM detektori) | Dalildagi davrda (`evidence.from`–`evidence.to`) shu operator tasdiqlagan buyurtmalar bonuslari. |
| Operator hodisasi, qo‘lda ochilgan (dalilda davr yo‘q) | Hodisadan `fake_confirm_window_days` (sukut 30) kun oldin — qarorgacha tasdiqlanganlari. |

- Doiradagi hali yozilmagan bonus (buyurtma hali yo‘lda) keyin yetkazilsa ham yozilmaydi.
- Bekor qilish qaror paytida bo‘ladi, ya’ni qaror oyida ayiriladi. O‘tgan oy hisoboti o‘zgarmaydi.
- Tarixda ko‘rinadi:
  - choralar tarixida (`GET /admin/fraud/actions`, `GET /admin/fraud/incidents/{id}`): `evidence.scope`, `count`,
    `amount`, `bonuses[]` (`id`, `kind`, `leadId`, `orderId`, `operatorId`, `amount`);
  - har lid tarixida: `field = fraud`, «Operator bonusi bekor qilindi (firibgarlik qarori, N so‘m)»;
  - operatorning `bonusCancellations` ro‘yxatida va oylik hisobotning `cancelledFraud` ustunida.
- Bekor qilinadigan bonus bo‘lmasa ham qaror o‘tadi. Choralar tarixida izoh qoladi: «Bekor qilinadigan bonus yo‘q».
- Operator ham, lid ham bo‘lmagan hodisada — 400 `FRAUD_ACTION_NOT_APPLICABLE` (avvalgidek).

## Hisoblash qoidalari

- **Egasi.** Bonus `lead.confirmed_by` ga yoziladi — yetkazilgan paytdagi tasdiqlagan operatorga. Buyurtma yaratilmay lid
  navbatga qaytsa, `confirmed_by` tozalanadi. Keyin boshqa operator tasdiqlasa, bonus unga yoziladi.
  - SMS bilan tasdiqlangan sayt buyurtmasida operator yo‘q, sotuv bonusi ham yo‘q.
  - YaTT operatorga sotuv ham, upsell bonusi ham yozilmaydi: haqini moliya har buyurtma uchun yozadi
    ([BE-81](BE-81-YATT-OPERATOR-HAQI.md) [taklif]).
- **Bir marta.** `operator_bonus` da `kind = SALE` uchun lidga bitta qator (qisman unikal indeks). Takror va keyingi
  holatlar («Pul o‘tkazildi», «Qaytarish so‘raldi») ikkinchi bonus yozmaydi.
  - Sozlama 0 bo‘lgan paytda yetkazilgan buyurtmaga keyin, sozlama oshirilganda, bonus orqa sana bilan yozilmaydi
    (BE-45 dagi kabi).
- **Davr hisobi.** Bonus yozilgan paytda (`earned_at`) qo‘shiladi, bekor qilingan paytda (`cancelled_at`) ayiriladi.
  Shuning uchun qaytarish yoki firibgarlik qarori o‘z oyida manfiy bo‘lib tushadi, tugagan oy keyin o‘zgarmaydi (TC3).
  - Operator statistikasi va oylik hisobot bitta funksiyadan o‘qiydi (`bonusTotals`) — summalar bir xil.
- **Tartibsiz hodisa.** «Pul o‘tkazildi» «Yetkazildi» dan oldin kelsa, bonus kuni keyin haqiqiy yetkazilgan kunga
  tuzatiladi (BE-45).
  - BE-51: tuzatish faqat shu oy ichida. Bonus oldingi (yopilgan) oyga ko‘chirilmaydi.
  - Masalan: 30-noyabr 23:00 da yetkazilgan, lekin hodisa 1-dekabrda kelgan bonus dekabrda qoladi.
- **Qaytarish.** Bekor qilish qaytarish (`RETURNING`) paytida, sotuv va upsell bonuslari birga bekor qilinadi.
  Bekor qilingan bonus qayta yozilmaydi.

## Model — migratsiya `1800000010651-operator-sale-bonus` (lead)

- `operator_bonus_setting.sale_bonus` — `BIGINT`, sukut 0, `>= 0`.
- `operator_bonus`:
  - `lead_item_id` — endi bo‘sh bo‘lishi mumkin (sotuv bonusida qator yo‘q);
  - yangi ustunlar: `cancel_reason` (`RETURNED` | `FRAUD`), `cancelled_by`, `cancel_incident_id`;
  - avval bekor qilinganlar — `RETURNED`;
  - CHECK: `kind IN (SALE, UPSELL)`, UPSELL da qator majburiy, sabab faqat bekor qilinganda;
  - sababsiz bekor qilingan qator `RETURNED` deb o‘qiladi. Deploy paytida eski lead-service shunday yozadi, shuning
    uchun CHECK sababni majburlamaydi.
- Indekslar:
  - `uq_lead_operator_bonus_sale` — `(lead_id) WHERE kind = 'SALE'`;
  - `idx_lead_operator_bonus_earned`, `idx_lead_operator_bonus_cancelled` — oylik hisobot uchun;
  - `idx_lead_fraud_action_revoke_bonus` — yangi bonus yozishda REVOKE_BONUS qarorlarini tekshirish uchun.
- `down`: sotuv bonuslari o‘chiriladi, ustunlar va indekslar olib tashlanadi, `lead_item_id` yana majburiy bo‘ladi.
- Test bazada `run → revert → run` o‘tdi.

## [taklif] qarorlar (EQ-04 javobi kutilmoqda)

1. **Bonus turi.** `operator_bonus.kind` — SALE va UPSELL bitta jadvalda.
2. **Summa.** Bitta qat’iy summa, so‘m. Sozlama superadminda, sukut 0. TZ raqam bermaydi.
   Foiz yoki mahsulot bo‘yicha emas.
3. **Bonus soni.** Bir buyurtmaga bitta sotuv bonusi, tovar soni va summasidan qat’i nazar. Ko‘p tovarli buyurtmadagi
   qo‘shimcha tovarlar — BE-45 upsell bonusi.
4. **Qachon yoziladi.** Mijoz olganda, BE-45 bilan bir xil. Tasdiq paytida emas, chunki rad etilgan buyurtmaga bonus
   bo‘lmasligi kerak.
5. **Qaytarish va firibgarlik.** Bekor qilish shu voqea oyida ayiriladi. Hisobotda manfiy jami bo‘lishi mumkin — moliya
   keyingi to‘lovdan ushlaydi. Uzum’dagi kabi: hisoblangan davr yopiladi, tuzatish keyingi davrda.
6. **REVOKE_BONUS doirasi.** Jadval yuqorida. Hali yetkazilmagan buyurtma bonusi ham bloklanadi.
7. **Ruxsat.** Oylik hisobot — faqat FINANCE va SUPERADMIN (karta). ADMIN sozlamani ko‘radi, hisobotni ko‘rmaydi.
8. **Yo‘l.** `/admin/finance/…` — moliya yo‘llari qatorida.
9. **CSV yuklab olish auditga yoziladi.** Operator ish haqi ma’lumoti, shuning uchun moliya eksportlaridagi kabi.

## FE taklifidan farqlar (`Marketplace-FrontEnd` `docs/api-taklif/sahifa-qongiroqlar.md` §3)

- `salesBonus` — taklifdagi nom bilan bir xil.
- Taklifdagi `upsellBonusCancellations[]` o‘rniga `bonusCancellations[]` berildi — ikkala tur, `kind` maydoni bilan.
  - `reason`: `RETURNED` | `FRAUD`; firibgarlik qoidasi alohida `rule` maydonida (masalan `FAKE_CONFIRM`).
  - Taklifda `reason: FAKE_CONFIRM` edi. Frontend `rule ?? reason` ni ko‘rsatishi mumkin.
- Hali qilinmagan (boshqa karta):
  - FE-21 nazoratchi operator profili — `bonusAmount`, `bonus.revoked`;
  - `POST /supervisor/operators/{id}/bonus-revoke-requests`.

## Test serverda qo‘lda tekshirish

Tokenlar: superadmin (S), moliya (M), admin (A), operator A va B (O1, O2). Yo‘llar `/api/v1` bilan.

1. **Sozlama.**
   1. `GET /admin/operator-bonus` (A) — `saleBonus: 0`.
   2. `PUT /admin/operator-bonus` (S) `{ "saleBonus": 5000, "comment": "Sinov: sotuv bonusi" }` — 200. `upsellBonus`
      o‘zgarmagan.
   3. `GET /admin/audit?entityType=OperatorBonusSetting` — yozuvda `meta.field: saleBonus`, `before: 0`, `after: 5000`.
   4. `{ "comment": "x y z" }` (summasiz) — 400.
2. **TC1.**
   1. Yangi lidni O1 oladi, «Javob bermadi» natijasini kiritadi.
   2. Lid qayta navbatga tushganda O2 oladi va «Tasdiqlandi» qiladi.
   3. Buyurtma «Yetkazildi» bo‘lgach (test serverda checkout holati), `GET /operator/stats?from=<bugun>&to=<bugun>`:
      O2 da `salesBonus: 5000`, O1 da `0`.
3. **TC2.** Boshqa tasdiqlangan buyurtma «Rad etildi» (mijoz olmadi) bo‘lsin. Bonus yo‘q: O2 `salesBonus` o‘zgarmaydi.
4. **TC3.**
   1. Yetkazilgan buyurtmaga qaytarish so‘rovi kiritiladi va «Qaytmoqda» gacha yetkaziladi.
   2. `GET /operator/stats` — `salesBonusCancelled: 5000`, `bonusCancellations[0].reason: RETURNED`.
   3. `GET /admin/finance/operator-bonuses?month=<o‘tgan oy>` (M) — qaytarishdan oldingi bilan bir xil.
      Joriy oyda `cancelled: 5000`.
5. **TC4.**
   1. `POST /admin/fraud/incidents` (A) `{ "rule": "FAKE_CONFIRM", "operatorId": "<O2>", "reason": "Sinov" }`.
   2. Keyin `POST /admin/fraud/incidents/{id}/decision` `{ "action": "REVOKE_BONUS", "reason": "Sinov: soxta tasdiq" }`.
   3. Tekshirish:
      - hodisa yopildi;
      - choralar tarixida `evidence.bonuses` (bekor qilingan bonuslar) va `amount`;
      - lid tarixida «Operator bonusi bekor qilindi»;
      - O2 statistikasida `bonusCancellations[0]` — `reason: FRAUD`, `rule: FAKE_CONFIRM`, `decidedBy` — admin ismi.
6. **TC5.**
   1. Sozlama 5 000, bir operatorga shu oyda 3 ta yetkazilgan buyurtma.
   2. `GET /admin/finance/operator-bonuses/csv?month=<joriy oy>` (M) — fayl yuklanadi. Operator qatorida
      «Sotuvlar» 3, «Sotuv bonusi (yozilgan)» va «Jami» 15000.
   3. JSON dagi `salesBonus` shu operatorning `GET /operator/stats?from=<oy 1-kuni>&to=<oy oxiri>` dagi `salesBonus` bilan
      bir xil.
   4. `GET /admin/audit?action=finance.operator-bonus.export` — yuklab olish yozilgan.
7. **TC6.** Shu ikki yo‘l O1, nazoratchi va admin tokeni bilan — 403. S bilan — 200.
8. Oxirida `PUT /admin/operator-bonus` (S) `{ "saleBonus": 0, "comment": "Sinov tugadi" }`. Yoki ega qaror qilgan
   summani qo‘ying.

## Deploy tartibi

1. lead migratsiyasi `1800000010651`: `node scripts/migrate.mjs run lead-service --dist` (yoki prod konteynerida
   `node dist/apps/lead-service/apps/lead-service/src/migrate.js run`).
   - Mavjud BE-45 bonuslari o‘zgarmaydi, bekor qilinganlari `RETURNED` bo‘ladi.
   - Migratsiya oldindan xavfsiz: eski lead-service upsell bonusini avvalgidek yozadi va bekor qiladi (sababsiz qator
     `RETURNED` deb o‘qiladi).
2. lead-service. Yangi RPC: `lead.operator-bonus.report`, `lead.operator-bonus.report-csv`. `settings.set` endi
   `saleBonus` ni ham qabul qiladi.
3. api-gateway.
   - Gateway lead-service dan oldin chiqsa: `saleBonus` ni eski lead-service qabul qilmaydi (400) va hisobot yo‘llari
     javob bermaydi. Shuning uchun tartib — lead, keyin gateway.
   - Eski gateway yangi lead-service bilan to‘g‘ri ishlaydi.
4. Sozlama sukuti 0 — deploydan keyin bonus hisoblanmaydi. Superadmin summani qo‘ygandan keyin yetkazilgan buyurtmalarga
   yoziladi.
5. Frontend: `docs/openapi.json` yangilandi. `contract/pending-endpoints.json` da operator bonusi va oylik hisobot yo‘li
   yo‘q edi; `salesBonus` FE taklifidagi nom bilan.

## Avtomatik testlar

- `apps/lead-service/src/operator-sale-bonus.integration.spec.ts` (PostgreSQL), 10 test:
  - sozlama;
  - TC1–TC5;
  - oy chegarasidagi tartibsiz hodisa;
  - REVOKE_BONUS: operator va lid doirasi, tarix;
  - migratsiya `revert → run`.
- `apps/lead-service/src/operator-bonus.spec.ts` — oy davri, qator formulasi, CSV (formula himoyasi, manfiy son).
- `apps/api-gateway/src/leads/admin-operator-bonus-report.controller.spec.ts`:
  - rollar, `month` tekshiruvi;
  - CSV auditi, sarlavhalar;
  - audit yozilmasa 503, sarlavhasiz cookie so‘rovi 403.
- `apps/api-gateway/src/admin/settings-audit.http.spec.ts` — `saleBonus` auditi, summasiz va manfiy — 400.
- `apps/api-gateway/src/auth/route-roles.spec.ts` — FINANCE ro‘yxati va SUPERADMIN snapshot. TC6: operator — 403.
- O‘zgartirilgan eski testlar:
  - `lead-upsell.integration.spec.ts` — `updateSettings` imzosi; oyning 1-kunida «kecha» o‘tgan oy bo‘lsa, bonus kuni
    ko‘chmaydi;
  - `lead-stats.integration.spec.ts`, `lead.integration.spec.ts`, `platform-stats.integration.spec.ts` — yangi
    maydonlar va migratsiya ro‘yxati.

## Ochiq savollar (EQ-04, ega uchun)

1. Sotuv bonusi summasi qancha? Bitta qat’iy summami yoki mahsulot / narx bo‘yicha (foiz)? Hozir — bitta summa, sukut 0.
2. Bonus tasdiqlagan operatorgami, yoki lid bilan ishlagan hamma operatorlar orasida bo‘linadimi? Hozir — faqat
   tasdiqlagan.
3. Qaytarilgan buyurtma bonusi qaytarish oyida ayiriladimi? Yoki to‘langan oy qayta ochiladimi? Hozir — qaytarish oyida,
   manfiy jami keyingi to‘lovdan.
4. REVOKE_BONUS (soxta tasdiq) doirasi:
   - butun davrmi (hozir — detektor davri, qo‘lda ochilganda 30 kun);
   - yoki admin buyurtmalarni tanlaydimi (FE-21 nazoratchi so‘rovida `orderIds[]`)?
5. Nazoratchi bonusni qaytarishni so‘ray oladimi (FE-21 `bonus-revoke-requests`), yoki faqat admin qaror qiladimi?
6. Oylik hisobotni ADMIN ham ko‘rishi kerakmi? Hozir — faqat FINANCE va SUPERADMIN.
7. Bonusga minimal shart bormi? Masalan, oyiga N ta sotuvdan keyin yoki sotilish foizi X% dan past bo‘lsa bonus yo‘q.
   Hozir — shartsiz.
