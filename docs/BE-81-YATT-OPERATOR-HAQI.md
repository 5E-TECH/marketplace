# BE-81: YaTT operator haqi — hisob, ushlab turish va pul yechish

Trello: https://trello.com/c/D8XP1qWT · TZ 1-bo‘lim 7-qaror; 2.2 «Qo‘ng‘iroq markazi» qatori; 2.5-3, 2.5-5. Ega qarori
(2026-12-23): YaTT operatorga haq — yetkazilgan har buyurtma uchun so‘mda, summa superadmin sozlamasida (kiritilmaguncha 0),
narxdagi «Qo‘ng‘iroq markazi» qatoridan. Operator ro‘yxati va tasdig‘i — [BE-80](BE-80-YATT-OPERATOR.md).
`[taklif]` — ega yoki buxgalter tasdiqlashi kerak.

## Qanday ishlaydi

1. YaTT operator tasdiqlagan buyurtma **yetkazildi**: haq «Qo‘ng‘iroq markazi» hisobidan operator hisobiga o‘tadi va ushlab
   turiladi (`HOLD`). Masalan haq 5 000: qatordagi 12 000 dan 7 000 qo‘ng‘iroq markazida qoladi, 5 000 operatorda.
2. **Elchi pulni o‘tkazdi**: haq `AVAILABLE` — operator yecha oladi.
3. **Buyurtma qaytarildi**: haq teskari yoziladi. Pul yechib olingan bo‘lsa balans manfiy bo‘ladi va keyingi haqdan qoplanadi —
   sotuvchidagi kabi (BE-22). Qisman qaytarishda sotuvchi haqi ham, operator haqi ham o‘zgarmaydi (hozirgi BE-22 qoidasi).
4. Operator kabinetdan so‘rov yuboradi, moliya tasdiqlaydi, qo‘lda o‘tkazadi va «To‘landi» bosadi — BE-23 oqimi.

Haq yozilmaydi: shtatdagi operator, mijoz SMS havola bilan tasdiqlagan buyurtma (operator yo‘q), rad etilgan buyurtma, sozlama 0.

**Summa** — buyurtma yetkazilgan paytdagi sozlama, lekin shu buyurtmaning o‘z «Qo‘ng‘iroq markazi» qatoridan ko‘p emas (qator
mahsulot yoki kategoriyada 12 000 dan farq qilishi mumkin). Bir buyurtmaga bitta haq, tovar soniga bog‘liq emas [taklif].

**Kim YaTT** — lid tasdiqlangan paytdagi ish turi (BE-80 qoidasi), identity dan so‘raladi. Summa va aniqlangan tur
`finance.operator_fee` da muhrlanadi: keyin sozlama yoki rol o‘zgarsa, eski buyurtmaga ta’sir qilmaydi.

**Taqsimot o‘zgarmaydi.** Buyurtma jurnali (`ORDER_DELIVERED`) avvalgidek: «Qo‘ng‘iroq markazi» +12 000. Haq — alohida
`OPERATOR_FEE` jurnali: CALL_CENTER −haq, OPERATOR +haq. Shuning uchun identity javob bermasa sotuvchi va optovik puli
kutmaydi: haq qarori `PENDING` bo‘lib saqlanadi va har 5 daqiqada qayta aniqlanadi, buyurtmaga bir marta yoziladi. Shu orada
Elchi puli kelgan bo‘lsa haq darhol `AVAILABLE`, buyurtma qaytgan bo‘lsa umuman yozilmaydi.

| `operator_fee.status` | Ma’nosi |
| --- | --- |
| `PENDING` | ish turi hali aniqlanmagan (1 soatdan oshsa — logda xato) |
| `RECORDED` | YaTT — jurnal yozilgan |
| `SKIPPED` | shtatdagi operator (`employment = STAFF`) yoki bunday foydalanuvchi yo‘q (`NULL`) |
| `RETURNED` | aniqlanguncha buyurtma qaytarilgan |

## Sozlama

`PUT /admin/finance/settings/{key}` — faqat SUPERADMIN, izoh va audit bilan (BE-27); kelajak sanasi bilan ham.

| Kalit | Qiymat |
| --- | --- |
| `operator_order_fee` | so‘m, bir buyurtmaga. Seed yo‘q — kiritilmaguncha 0. Narx sozlamasidagi (umumiy) «Qo‘ng‘iroq markazi» dan katta — 400; katalog javob bermasa — 503 |
| `operator_withdrawal_tax_percent` | 1 — sotuvchidagi kabi ushlanadi (seed), 0 — ushlanmaydi. Boshqa qiymat — 400 [taklif, EQ-23] |

Eng kam summa — sotuvchiniki bilan bitta sozlama (`withdrawal_min`, 50 000) [taklif, EQ-23].

## Pul yechish

Sotuvchi bilan bitta jadval va bitta moliya ro‘yxati (`withdrawal_request.owner_type`), qoidalar ham bir xil: kuniga bitta so‘rov,
5 mln dan katta — ikki xodim tasdig‘i, to‘lashda balans qayta tekshiriladi. Farqi:

- o‘zini o‘zi band qilganlik maqomi so‘ralmaydi; pul **tasdiqlangan arizadagi** YaTT ga — ism va STIR so‘rovga muhrlanadi;
- soliq stavkasi so‘rov yuborilgan paytdagi sozlamadan va so‘rovda qoladi (`taxPercent`);
- kartaga avtomatik to‘lov (BE-32) yo‘q — moliya qo‘lda o‘tkazadi.

Bir foydalanuvchi oldin YaTT operator, keyin sotuvchi bo‘lsa, ikkala hisobi, kunlik cheklovi va ro‘yxati alohida.

**Tasdig‘i qaytarilgan, bloklangan, roli almashgan yoki o‘chirilgan operator** [taklif]: ishlagan puli hisobida qoladi, yo‘ldagi
buyurtmalar haqi ham yoziladi. O‘zi yecha olmaydi — BE-80 dagi yopiq yo‘llar ochilmadi. Qoldiqni moliya chiqaradi:
`POST /admin/finance/operators/{id}/withdrawals`, izoh majburiy, eng kam summasiz; so‘rovni ochgan xodim o‘zi tasdiqlay olmaydi.
Ishlayotgan operator o‘rniga ochib bo‘lmaydi (409). Operator so‘rov yuborgach ish joyi yopilsa, so‘rov tasdiqlanmaydi (409): moliya
rad etadi va kerak bo‘lsa shu yo‘l bilan qayta ochadi (rad etilgan so‘rov kunni band qilmaydi). Tasdiqlangandan keyin yopilsa —
to‘lanadi. Qayta tasdiqlangan operator kabinetdan o‘zi yechadi.

Hech kim o‘z pulini o‘zi tasdiqlay olmaydi (409): operator yoki sotuvchi keyin moliya xodimi bo‘lishi mumkin. Qoida sotuvchi
so‘roviga ham qo‘shildi.

## BE-51 va BE-45 bonuslari [taklif]

YaTT operatorga ish haqi bonuslari — sotuv (BE-51) va upsell (BE-45) — **yozilmaydi**. Oylik bonus hisoboti shtatdagi operatorlar
oyligi uchun, YaTT esa oylik olmaydi: bir buyurtma uchun ikki marta to‘lanmaydi. Lead-service bonusni yozgach ish turini identity
dan tekshiradi: aniqlanguncha bonus hisobot va statistikaga kirmaydi, YaTT niki o‘chiriladi.

Firibgarlik (BE-35): sotuvchi haqi ushlanganda operator haqi ushlanmaydi. `REVOKE_BONUS` qarori faqat bonuslarga tegadi, YaTT
operator haqini bekor qilmaydi (haq faqat yetkazilgan va qaytmagan buyurtmaga beriladi).

## API (frontend uchun)

| Yo‘l | Kim | Kirish → javob |
| --- | --- | --- |
| `GET /operator/balance` | YaTT operator | → `{hold, available, reserved, withdrawable, minAmount, taxPercent, twoApprovalAbove, orderFee, returnedOrders, blockReason}` |
| `GET /operator/balance/movements` | YaTT operator | `?state&from&to&page&limit` → `{items: [{id, kind, state, amount, at, orderNumber, releasedAt, withdrawalId, taxAmount, netAmount}], total, …}`; `kind`: `FEE`, `REVERSAL`, `WITHDRAWAL`; `state`: `HOLD`, `AVAILABLE`, `REVERSED`, `PAID` |
| `POST /operator/withdrawals` | YaTT operator | `{amount}` → 201, so‘rov |
| `GET /operator/withdrawals` | YaTT operator | `?status&page&limit` → sotuvchidagi shakl |
| `GET /operator/withdrawals/{id}/receipt` | YaTT operator | PDF; begona yoki to‘lanmagan — 404 |
| `GET /admin/finance/withdrawals` | ADMIN, FINANCE, SUPERADMIN | yangi filtrlar `ownerType=AFFILIATE\|OPERATOR`, `operatorId`; berilmasa — hammasi |
| `POST /admin/finance/withdrawals/{id}/approve`, `/reject`, `/paid` | FINANCE, SUPERADMIN | avvalgidek, operator so‘roviga ham |
| `POST /admin/finance/operators/{id}/withdrawals` | FINANCE, SUPERADMIN | `{amount, comment}` → 201 (yuqorida) |
| `GET /admin/finance/accounts?type=OPERATOR`, `/accounts/OPERATOR/{id}/entries` | FINANCE, SUPERADMIN | BE-62 sahifasi |

So‘rov javobiga qo‘shildi (hammasida): `ownerType`, `taxPercent`, `payeeName`, `payeeTin`, `requestedBy`, `comment`. **`ownerType =
OPERATOR` da `affiliateId` — operator ID si**: moliya ro‘yxatida sotuvchi ismini qidirmang, `payeeName` va `payeeTin` ni ko‘rsating.
Qoida xatolari sotuvchinikidek: 400 `WITHDRAWAL_BELOW_MIN`, `WITHDRAWAL_DAILY_LIMIT`, `WITHDRAWAL_OVER_AVAILABLE`.

`/operator/balance…` va `/operator/withdrawals…`: shtatdagi operator — 403 `FORBIDDEN` (bo‘limni `GET /auth/me` dagi `employment =
FREELANCE` bo‘yicha ko‘rsating), tasdiqlanmagan — 403 `OPERATOR_NOT_APPROVED`, telefondan ruxsatsiz — 403 `REMOTE_ACCESS_DENIED`.
`orderFee = 0` — ega summani hali kiritmagan.

## Hisobotlar

- **BE-62 hisoblar:** yangi tur `OPERATOR` (egasi bor), 8 qator; `CALL_CENTER` balansi — operator ulushisiz. Kechki tekshiruv yangi
  hisobni ham solishtiradi.
- **BE-63 1% reestri:** soliq ushlangan operator — alohida qator (`ownerType`, JShShIR o‘rniga `tin`), faylda oxirgi ikki ustun «Kim»,
  «STIR (YaTT)». Reestr va TAX hisobi teng qoladi. Soliq 0 bo‘lsa reestrda yo‘q. Sotuvchi ma’lumotnomasiga kirmaydi.
- **BE-104 soliq hisoboti:** «qo‘ng‘iroq markazi haqi» qatori to‘liq, ostida «shundan YaTT operatorlarga haq» (`excluded.operatorFee`).
  Soliq bazasi o‘zgarmaydi.
- **BE-125 komissioner hisoboti:** «Qo‘ng‘iroq markazi» ustuni to‘liq qoladi — optovik uchun bu bitta xizmat.
- **BE-46 «pul yechish medianasi»** — sotuvchi ko‘rsatkichi, operator so‘rovi kirmaydi.
- BE-118 (saqlash) va BE-120 (erta to‘lov) hisoblariga tegilmadi — ular optovik hisobida.

## Deploy

Migratsiyalar: finance `1800000140081-be81-operator-fee` (`operator_fee`, `withdrawal_request` ustunlari, ledger CHECK lari), lead
`1800000140081-be81-bonus-employment` (`operator_bonus.employment_checked`). Yangi env yo‘q.

Tartib: identity → checkout → finance → lead → notification → api-gateway. **Haq summasini hamma servis yangilangandan keyin
kiriting:** eski checkout hodisasida tasdiqlagan operator yo‘q, bunday buyurtmaga haq yozilmaydi va keyin tiklanmaydi (logda xato).

SMS ishlasa (Eskiz), yangi matnni kabinetga kiriting — [BE-71](BE-71-SMS-ESKIZ.md) «Matn shablonlari».

**Orqaga qaytarish.** Quyidagi uch servisdan istalgan birini qaytarishdan oldin `operator_order_fee` ni 0 qiling:

- **finance** — eski versiya haqni `AVAILABLE` qilmaydi va qaytarishda teskari yozmaydi: `PENDING` qatorlar yopilganini, `HOLD` dagi haq
  qolmaganini ham tekshiring;
- **checkout** — hodisada tasdiqlagan operator bo‘lmaydi, haq yozilmaydi;
- **lead** — YaTT operatorga BE-51 bonusi yozila boshlaydi (haq bilan ikki marta), keyin qayta tekshirilmaydi: bonus sozlamasi ham 0 bo‘lsin.

Haq yozilgan bazada migratsiyaning `down` i to‘xtaydi (pul yozuvi o‘chirilmaydi).

## Qarorlar [taklif]

1. Haq — bir buyurtmaga bitta, yetkazilgan paytdagi sozlama bo‘yicha; qatordan oshsa — qatorgacha kesiladi.
2. Eng kam summa sotuvchiniki bilan umumiy; soliq — alohida sozlama, boshlanishiga 1%.
3. Ish joyi yopilgan operatorning puli kuymaydi; qoldiqni moliya ochadi, boshqa xodim tasdiqlaydi. O‘zi oldin yuborgan so‘rovi rad etiladi.
4. YaTT operatorga BE-51 va BE-45 bonuslari yo‘q.
5. Operator so‘rovlari sotuvchilarniki bilan bitta moliya ro‘yxatida.
6. Sotuvchi haqi firibgarlik tekshiruvida ushlansa, operator haqi ushlanmaydi.

## Ega va buxgalter uchun savollar

1. **Soliq (EQ-23).** YaTT soliqni o‘zi to‘laydi. Platforma undan 1% ushlab qolishi kerakmi? Hozir sotuvchidagi kabi ushlanadi; kerak
   bo‘lmasa superadmin `operator_withdrawal_tax_percent` ni 0 qiladi — kod o‘zgarmaydi. **Birinchi pul yechishdan oldin hal bo‘lsin:**
   to‘langan so‘rovdagi 1% avtomatik qaytarilmaydi.
2. **Haq summasi** va eng kam yechish summasi (hozir 50 000: haq 5 000 bo‘lsa — kamida 10 ta buyurtma).
3. YaTT operatorga upsell uchun qo‘shimcha haq kerakmi? Hozir yo‘q — faqat buyurtma haqi.
4. Pul qayerga o‘tkaziladi: YaTT ning bank hisob raqami yoki kartasi hozir hech qayerda so‘ralmaydi (sotuvchida ham shunday — EQ-08).
5. Firibgarlik sababli bloklangan operator puli ham to‘liq to‘lanadimi? Hozir moliya qaror qiladi.
6. YaTT bilan hisob-kitob uchun hujjat (akt, hisob-faktura) kerakmi? Hozir faqat to‘lov kvitansiyasi.

## Testlar

- `apps/finance-service/src/ledger/operator-fee.integration.spec.ts` — TC1–TC4, chegara va sozlama, takror va tartibsiz hodisalar,
  identity javob bermagani, poygalar, qisman qaytarish, pul yechish va undan keyingi qaytarish, parallel so‘rovlar, hisobotlar, migratsiya.
- `test/be81-operator-fee.integration.spec.ts` — gateway HTTP → identity va finance (haqiqiy PostgreSQL): kabinet, moliya, yopiq yo‘llar,
  tasdig‘i qaytarilgan operator, tasdiq paytidagi ish turi.
- `operator-sale-bonus.integration.spec.ts` (bonus yo‘q), `lead-order.integration.spec.ts` (hodisa), `order-sms.spec.ts`,
  `tax-withholding.controller.spec.ts`, `route-roles.spec.ts`.
