# BE-124: Moliya hujjatlari — operator bonus vedomosti, to‘lov kvitansiyasi

TZ 2.5 (5-qoida), 5-bo‘lim 14-qoida, 8-bo‘lim (1% soliq agenti), MOL-5; №284, №278. Ega qarori 2026-12-22
(Trello Y1uRhzgd, 13-savol): **QISMAN** — qarorga bog‘liq bo‘lmagan qism hozir; to‘lov reestri (EQ-37) qilinmaydi.

Manba — mavjud API lar: BE-51/BE-45 oylik bonus hisoboti (lead-service) va BE-23/BE-25 pul yechish so‘rovi
(finance-service). Yangi hisob yo‘q, **migratsiya yo‘q**, yangi paket yo‘q.

## Yo‘llar

| Yo‘l | Kim | Nima |
| --- | --- | --- |
| `GET /admin/finance/operator-bonuses/csv?month=YYYY-MM` | FINANCE, SUPERADMIN | Vedomost CSV — **BE-51 da bor edi**, o‘zgarmagan |
| `GET /admin/finance/operator-bonuses/pdf?month=YYYY-MM` | FINANCE, SUPERADMIN | **Yangi.** Vedomost PDF (A4 albom) |
| `GET /admin/finance/withdrawals/{id}/receipt` | FINANCE, SUPERADMIN | **Yangi.** Istalgan sotuvchining to‘langan so‘rovi kvitansiyasi (PDF) |
| `GET /affiliate/withdrawals/{id}/receipt` | AFFILIATE | BE-25 da bor edi: faqat o‘z `PAID` so‘rovi (ID tokendan) |

Boshqa rollar (ADMIN, OPERATOR, AFFILIATE va h.k.) yangi yo‘llarda — 403 (`route-roles.spec.ts`, BE-124 testi).

## Operator bonus vedomosti (PDF)

- Ma’lumot — `lead.operator-bonus.report` (BE-51 `GET /admin/finance/operator-bonuses` JSON i): qatorlar `items`,
  oxirgi qator — `totals` **qayta hisoblanmaydi**, shuning uchun vedomost jami = bonus API jami (TC2).
- Ustunlar: №, Operator (ism + ID), Sotuvlar, Sotuv bonusi, Upsell, Upsell bonusi, Bekor (soni), Bekor qilingan (so‘m),
  Jami to‘lanadi, Imzo. Tepada oy, davr, «oy yopilgan / hali tugamagan», tayyorlangan vaqt (Toshkent).
- Shrift — DejaVu Sans Condensed (`registerPdfFonts`, boshqa PDF lar kabi). Ko‘p operator — sahifalarga bo‘linadi,
  sarlavha har sahifada.
- Audit — `finance.operator-bonus.export` (CSV bilan bir harakat), `meta.format: pdf`, operatorlar soni, jami, `closed`,
  rol, IP. Fayl berilishidan AVVAL; yozilmasa — 503.
- Cookie bilan kelgan GET da `Authorization` ham, `X-Requested-With` ham bo‘lmasa — 403 (BE-79 eksport qoidasi).

## To‘lov kvitansiyasi (PDF)

- Bitta PDF (BE-25 `receiptPdf`) — sotuvchi kabineti va moliya yo‘li bir xil faylni oladi. Tarkib: to‘lovchi
  (platforma rekvizitlari), qabul qiluvchi (ism, JShShIR oxirgi 4), so‘rov va to‘lov vaqti, so‘ralgan summa, ushlangan
  1% soliq, kartaga o‘tgani, to‘lov usuli, to‘lov raqami.
- Summa, soliq va sof summa — `finance.withdrawal_request` yozuvidan (`amount`, `tax_amount`, `net_amount`) — qabul
  mezoni 1 (integratsiya testi solishtiradi).
- **Karta — faqat oxirgi 4 raqam** (`**** **** **** 1234`). Avval saqlangan niqob to‘liq chiqardi (`8600 **** **** 1234`,
  BIN bilan); endi ikkala yo‘lda ham faqat oxirgi 4 raqam.
- Moliya yo‘li: yangi RPC `finance.withdrawal.receipt.admin` (`{ id }`), `FinanceDocumentsController`. Faqat `PAID`;
  yo‘q, to‘lanmagan yoki noto‘g‘ri ID — 404 (audit yozilmaydi). Audit — `finance.withdrawal-receipt.download`,
  `entityType: WithdrawalRequest`, meta: sotuvchi ID, summa, soliq, sof, rol, IP; yozilmasa — 503.
- Sotuvchi yo‘li o‘zgarmadi: ID faqat tokendan, boshqa sotuvchining so‘rovi — 404 (TC3).

## [taklif]lar

1. Yangi yo‘llar faqat FINANCE va SUPERADMIN (ADMIN ataylab yo‘q) — BE-51 va BE-63 bilan bir qoida.
2. Vedomostda har qatorda «Imzo» katagi va pastda «Tuzdi (moliya)» / «Tasdiqladi» joyi — qog‘ozda tarqatish uchun.
3. Vedomost PDF auditi CSV bilan bir harakat nomida (`finance.operator-bonus.export`), format meta da.
4. Moliya kvitansiyani yuklashi ham auditda (`finance.withdrawal-receipt.download`) — faylda sotuvchi ismi va JShShIR
   oxirgi 4 raqami bor. Sotuvchining o‘z kvitansiyasi auditlanmaydi (avvalgidek).
5. Kvitansiyada karta faqat oxirgi 4 raqam bilan (kartadagi talab) — sotuvchi kvitansiyasida ham.

## Ochiq: to‘lov reestri CSV (EQ-37)

Ega qarori bilan **qilinmadi**. Ega «kerak» desa qoladigan ish: `GET /admin/finance/withdrawals/registry?month=…`
(yoki sana oralig‘i) — `PAID` so‘rovlar ro‘yxati CSV (so‘rov ID, sotuvchi, summa, 1%, sof, to‘lov sanasi, usul, karta
oxirgi 4, to‘lov raqami), oxirida «Jami»; jami BE-63 soliq reestri bilan solishtiriladi; faqat FINANCE/SUPERADMIN,
audit avval. Ma’lumot hozirgi jadvallarda bor — migratsiya kerak bo‘lmaydi.

## Testlar

- `apps/api-gateway/src/withdrawals/admin-finance-documents.controller.spec.ts` — rollar belgisi, TC2 (vedomost jami =
  API jami, DejaVu), bo‘sh oy, ko‘p sahifa, kvitansiya RPC va audit, 404 da audit yo‘q, 503, 403.
- `apps/finance-service/src/ledger/withdrawal-receipt-admin.integration.spec.ts` (Postgres) — TC1 + qabul mezoni 1,
  TC3, karta niqobi.
- `apps/api-gateway/src/auth/route-roles.spec.ts` — yangi yo‘llar faqat FINANCE va SUPERADMIN.
