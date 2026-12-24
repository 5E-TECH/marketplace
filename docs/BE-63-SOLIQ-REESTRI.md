# BE-63: 1% soliq reestri va sotuvchi daromad ma’lumotnomasi

TZ 8-bo‘lim «Sotuvchilar», 6.8 MOL-8 (1% qismi), №277, №279. Ega qarori (2026-12-22, EQ-10 siz): CSV va XLSX —
F.I.Sh., JShShIR, to‘langan summa, ushlangan 1%, to‘lov sanalari; faqat FINANCE va SUPERADMIN, har yuklash auditda;
soliq maslahatchisi shakl bersa ustunlar moslanadi.

Manba — faqat BE-22 ledger va BE-23 pul yechish (eski `SellerLedger`/`Payout`/`Commission` ishlatilmaydi). Migratsiya
yo‘q, yangi paket yo‘q.

## Yo‘llar

| Yo‘l | Kim | Nima |
| --- | --- | --- |
| `GET /admin/finance/tax/withholding?month=YYYY-MM` | FINANCE, SUPERADMIN | JSON reestr: qatorlar, jami, ledger solishtiruvi. JShShIR — niqob (`**********1234`) |
| `GET /admin/finance/tax/withholding/export?month=YYYY-MM&format=csv\|xlsx` | FINANCE, SUPERADMIN | Fayl, to‘liq JShShIR bilan; default `xlsx`. Avval audit, yozilmasa 503 |
| `GET /affiliate/income-statement?year=YYYY` | AFFILIATE | O‘z daromad ma’lumotnomasi (PDF); `year` yo‘q — joriy yil (Toshkent) |

ADMIN va boshqa rollar — 403 (TC4; `route-roles.spec.ts` da qotirilgan). Sotuvchi ID si faqat tokendan (`sub`) — boshqa
sotuvchining ma’lumotnomasini olib bo‘lmaydi (TC6).

## Qoidalar

- **Qaysi to‘lovlar.** TAX hisobidagi `WITHDRAWAL_TAX` yozuvi → `WITHDRAWAL_PAID` jurnali → `PAID` holatdagi so‘rov.
  Rad etilgan (REJECTED), kartaga o‘tmagan (FAILED) va ochiq (REQUESTED/APPROVED/PAYING) so‘rovlarda jurnal yo‘q —
  kirmaydi (TC2). Teskari yozilgan (holati REVERSED yoki ko‘zgusi bor) soliq yozuvi — «qaytgan to‘lov» — kirmaydi
  [taklif: hozir bunday oqim yo‘q, kelajakdagi qaytarish uchun himoya].
- **Oy** — to‘lov jurnali vaqti (`journal.occurred_at`, Toshkent, UTC+5). To‘lov sanasi ham shundan.
- **Qator** — bitta sotuvchi va bitta JShShIR (to‘lov paytidagi tasdiqlangan ariza; oy ichida JShShIR almashsa — ikki
  qator). Tartib: F.I.Sh., keyin sotuvchi ID.
- **Ustunlar** (CSV va XLSX): №, Sotuvchi ID, F.I.Sh., JShShIR, To‘lovlar soni, To‘langan summa (so‘m), Ushlangan soliq
  1% (so‘m), Kartaga o‘tkazilgan (so‘m), To‘lov sanalari (`dd.mm.yyyy`, vergul bilan); oxirida «Jami».
  BE-81: oxirida «Kim» va «STIR (YaTT)» — soliq ushlangan YaTT operator alohida qator, JShShIR o‘rniga STIR
  ([BE-81](BE-81-YATT-OPERATOR-HAQI.md)). «To‘langan summa» — brutto (so‘ralgan, soliqdan oldin), kartaga o‘tgani alohida ustunda [taklif].
- **Ledger solishtiruvi** (qabul mezoni 1; TC3, TC5) — reestr bilan bitta REPEATABLE READ snapshotda:
  `taxEntriesSum` — TAX hisobidagi shu oy jurnallarining HAMMA yozuvlari (qator turi va holatidan qat’i nazar),
  `withdrawnSum` — o‘sha jurnallarda sotuvchi hisobidan yechilgan summa.
  `diff = |reestr soliq − taxEntriesSum| + |reestr brutto − withdrawnSum|`, `ok = diff == 0`. Qo‘shimcha:
  `taxAccountOk` — TAX hisobi keshi = hamma yozuvlar yig‘indisi (MOL-1). `ok: false` — anomaliya (masalan, jurnal bor,
  so‘rov PAID emas): reestr baribir beriladi, XLSX sarlavhasida «FARQ … so‘m» yoziladi.
- **JShShIR** (BE-25 5-tur): moliya faqat shifrni (`pinfl_cipher`) yuboradi — RMQ javobida ochiq raqam yo‘q; gateway
  `SELF_EMPLOYED_SECRET_KEY` bilan ochadi. JSON da — faqat niqob. Kalit yo‘q — eksport va ma’lumotnoma 503. Kalit
  almashgan (ochilmadi) — katakda «ochilmadi» va auditda `pinflUnreadable` soni. Maqom qo‘lda belgilangan (arizasiz)
  sotuvchida JShShIR bo‘sh — `totals.withoutPinfl` (moliya soliq hisobotida qo‘lda to‘ldiradi).
- **Audit** (qabul mezoni 2, 3): `tax-withholding.export` — `entityType: TaxWithholding`, `entityId` = oy; meta: oy,
  format, qatorlar, sotuvchilar, to‘lovlar, brutto, soliq, `pinflRevealed` (ochilgan JShShIR soni), `pinflUnreadable`,
  `ledgerOk`, rol, IP. Ochiq raqam auditga yozilmaydi. Audit fayl berilishidan
  AVVAL; yozilmasa 503 (BE-79 eksport qoidasi). JSON ko‘rish auditlanmaydi — unda to‘liq JShShIR yo‘q [taklif].
  Ma’lumotnoma: `tax-withholding.statement` (to‘liq JShShIR PDF da — sotuvchining o‘ziniki) [taklif].
- **Fayl:** `soliq-reestri_<YYYY-MM>.csv|xlsx`, `Cache-Control: private, no-store`. CSV — UTF-8 BOM, «;», CRLF,
  matn kataklari `csvCell` (formula in’yeksiyasidan himoya). XLSX — bitta varaq «Reestr YYYY-MM», tepada soliq agenti
  (`payer_name`, `payer_tin` — kvitansiya bilan bir sozlama), ledger qatori va tayyorlangan vaqt; JShShIR matn
  (boshidagi raqamlar va aniqlik saqlanadi), summalar son; matn `inlineStr` — formula sifatida ochilmaydi.
- **XLSX yozuvchi** — `apps/api-gateway/src/exports/xlsx.ts`, Node `zlib` (deflate + crc32) bilan, yangi paketsiz
  [taklif]. openpyxl bilan o‘qib tekshirildi (Excel va LibreOffice da qo‘lda ochib ko‘rish tavsiya etiladi).

## Daromad ma’lumotnomasi (PDF, A4) [taklif tarkib]

Sarlavha «Daromad va ushlangan soliq haqida ma’lumotnoma», yil va tayyorlangan vaqt; soliq agenti (nom, STIR); daromad
oluvchi (F.I.Sh., sotuvchi ID); to‘liq JShShIR (shifr ochilmasa — niqob); stavka 1%; oyma-oy jadval (to‘lovlar,
to‘langan, ushlangan 1%, kartaga) va jami; izoh: faqat «To‘landi», elektron — imzo/muhrsiz. To‘lov bo‘lmagan yilda ham
PDF beriladi («to‘lov bo‘lmagan», nollar). Ism va JShShIR — yilning oxirgi to‘lovidagi ariza, to‘lov yo‘q bo‘lsa —
oxirgi tasdiqlangan ariza. Davr — kalendar yil [taklif: oylar oralig‘i kerak bo‘lsa — `from`/`to` qo‘shiladi].

## [taklif]lar (ega / soliq maslahatchisi)

1. «To‘langan summa» — brutto; kartaga o‘tgani alohida ustun. Soliq shakli boshqacha talab qilsa — ustunlar moslanadi.
2. Oy — to‘lov jurnali vaqti (Toshkent). Tunda (23:59–00:00) to‘lov keyingi oyga tushishi mumkin — jurnal vaqti bo‘yicha.
3. Sotuvchi ma’lumotnomasida to‘liq JShShIR (o‘ziniki) — har yuklash auditda; kerak bo‘lmasa niqobga o‘tkaziladi.
4. JSON ko‘rish auditlanmaydi (to‘liq raqam yo‘q); kerak bo‘lsa — `tax-withholding.view` qo‘shiladi.
5. XLSX — o‘z yozuvchimiz (paketsiz). Ko‘p varaqli yoki formatlangan shakl kerak bo‘lsa — `exceljs` qo‘shish taklifi.
6. «Qaytgan to‘lov» — hozir PAID dan keyin qaytarish oqimi yo‘q. Paydo bo‘lsa — teskari jurnal qaysi oyga tushishi (asl
   oy yoki qaytgan oy) ega/buxgalter qarori; hozir reestr teskari yozilgan soliq yozuvini chiqarmaydi, ledger tomoni esa
   ko‘zgu yozuvni o‘z oyida ko‘rsatadi (`ok: false` bilan ko‘rinadi).
7. Qo‘lda belgilangan maqomdagi (JShShIRsiz) sotuvchilar — reestrda bo‘sh JShShIR; moliya ularni ariza orqali
   to‘ldirishi tavsiya etiladi.

## Testlar

- `apps/finance-service/src/ledger/tax-withholding.integration.spec.ts` (PostgreSQL): TC1 (1 000 000 → 10 000), TC2
  (REJECTED, FAILED, ochiq kirmaydi), TC3/TC5 (reestr = TAX oy yozuvlari = ledger, boshqa oy alohida, kechki balans
  tekshiruvi farqsiz), farq aniqlanishi (`ok: false`), teskari yozilgan yozuv, JShShIRsiz sotuvchi, TC6 (faqat o‘z
  to‘lovlari), oy/yil chegaralari.
- `apps/api-gateway/src/withdrawals/tax-withholding.controller.spec.ts`: TC4 (rollar, ADMIN 403), JSON niqob, CSV va
  XLSX tarkibi, audit (fayldan oldin, ochiq raqamsiz; yozilmasa 503), kalit yo‘q — 503, TC6 (ID tokendan), PDF.
- `apps/api-gateway/src/auth/route-roles.spec.ts`: yangi yo‘llar FINANCE jadvalida, ma’lumotnoma faqat AFFILIATE.

## Deploy

Migratsiya va yangi env yo‘q (`SELF_EMPLOYED_SECRET_KEY` gateway’da allaqachon bor — BE-25).
