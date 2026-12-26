# BE-104: Aylanma solig‘i hisoboti va yillik tushum kuzatuvi

TZ 6.8 MOL-8, 8-bo‘lim «Soliq rejimi». Ega qarori (2026-12-23): buxgalter shakli kelguncha oddiy Excel; baza — platforma
ulushi, 4%; yillik tushum 5 mlrd so‘m chegarasining 80% ida ogohlantirish. Shakl kelsa moslanadi. 1C eksport qurilmaydi.

**Holat: qisman.** Excel shakli vaqtinchalik (EQ-31 namunasi yo‘q), QQS summasi hisoblanmaydi (faqat «kerak» belgisi).

Manba — faqat BE-22 ledger. Eski `SellerLedger`/`Payout`/`Commission` ishlatilmaydi. Pul — butun so‘m.

## Yo‘llar

Faqat FINANCE va SUPERADMIN; ADMIN va boshqalar — 403.

| Yo‘l | Nima |
| --- | --- |
| `GET /admin/finance/tax/turnover?month=YYYY-MM` | JSON (`TurnoverTaxReportDto`): baza, soliq, ushlangan 1%, solishtiruv, yillik tushum |
| `GET /admin/finance/tax/turnover/export?month=YYYY-MM` | `aylanma-soligi_<YYYY-MM>.xlsx`. Avval audit (`turnover-tax.export`), yozilmasa 503 |

Noto‘g‘ri yoki kelajak oy — 400. Eksport `Authorization` yoki `X-Requested-With` sarlavhasisiz — 403 (BE-124 qoidasi).

## Ikki soliq — alohida

| | Aylanma solig‘i | Sotuvchidan ushlangan 1% (BE-63) |
| --- | --- | --- |
| Kimniki | Platforma o‘z tushumidan to‘laydi | Platforma soliq agenti sifatida ushlaydi |
| Ledger hisobi | `PLATFORM_SERVICE` (baza) | `TAX` |
| Hisobotda | `base`, `ratePercent`, `tax` | `withholding` |

Aylanma solig‘i ledgerga yozilmaydi — u hisobotda hisoblanadi. `TAX` hisobi va BE-63 reestri o‘zgarmadi.

**«TAX hisobi bilan mos» (qabul mezoni) nimani anglatadi** [taklif]: `reconciliation` da ikkita tekshiruv bor, ikkalasi ham
hisobot bilan bitta snapshotda:

- `tax` — ushlangan 1% (`PAID` so‘rovlardan) = `TAX` hisobining shu oydagi hamma yozuvlari; `TAX` balansi = yozuvlari
  yig‘indisi. BE-63 reestrining o‘z hisobi ishlatiladi, shuning uchun ikki hisobot bir xil raqam beradi.
- `platform` — soliq bazasi + rad to‘lovi = `PLATFORM_SERVICE` hisobining shu oydagi hamma yozuvlari; balans = yozuvlar
  yig‘indisi. Bu hisobda hisobotga noma’lum yangi qator turi paydo bo‘lsa, `diff` chiqadi.

Uchinchi belgi — `failedOrders`: shu oyda ledgerga yozilmay qolgan (`finance.event_failure`) yetkazildi yoki qaytarildi
buyurtmalari soni. Bunday buyurtma ikkala tomonda ham yo‘q, shuning uchun `diff` uni ko‘rsatmaydi.

`ok: false` bo‘lsa ham hisobot beriladi, Excel’da «FARQ … so‘m» yoki «BAZA TO‘LIQ EMAS» yoziladi.

## Hisob qoidalari

- **Baza — platforma ulushi**, tovar aylanmasi (GMV) emas. Kiradi: platforma xizmati, ustamaning platforma ulushi, asosiy
  sayt sotuvida platformada qolgan sotuvchi haqi va ustamasi, yetkazish yaxlitlash qoldig‘i, optovikdan olingan saqlash
  haqi (BE-118) va erta to‘lov foizi (BE-120).
- **Kirmaydi, alohida ko‘rsatiladi** (`excluded`): rad etilgan posilka uchun Elchi’ga to‘lov (xarajat — bazani
  kamaytirmaydi) va qo‘ng‘iroq markazi haqi (`CALL_CENTER` — alohida hisob; shundan YaTT operatorlarga yozilgani
  alohida qatorda, [BE-81](BE-81-YATT-OPERATOR-HAQI.md)).
- **Tan olish vaqti — «Yetkazildi» holati yozilgan kun** (`journal.occurred_at`, Toshkent), Elchi o‘tkazmasini kutmaydi.
  Ledger ham platforma ulushini shu paytda yozadi va BE-46 `platformShare` shunday sanaydi. Bu checkout holatni yozgan
  payt: posilka 31-dekabr 23:55 da topshirilib, Elchi xabari 00:10 da kelsa — yanvarga tushadi.
- **Saqlash haqi** — saqlangan kuni bo‘yicha ([BE-118](BE-118-PULLIK-SAQLASH.md)).
- **Erta to‘lov foizi** — «To‘landi» bosilgan kun bo‘yicha ([BE-120](BE-120-ERTA-TOLOV.md)).
- **Yaxlitlash qoldig‘i** — Elchi hisob-kitobi kuni. Buyurtma keyin qaytarilsa ham bazada qoladi (BE-54 ochiq savoli).
- **Qaytarish** — qaytarilgan oyda minus; yetkazilgan oy o‘zgarmaydi. Qaytarish tushumdan ko‘p oyda baza manfiy, soliq 0.
- **Yaxlitlash** — butun so‘mgacha **yuqoriga** (BE-23 dagi 1% bilan bir qoida). Oy bazasining jami yaxlitlanadi, har buyurtma emas.
- **Stavka** — oy oxirida (ochiq oyda — hozir) amaldagi qiymat butun oyga. 1-yanvar 00:00 dan yangi stavka dekabrga
  ta’sir qilmaydi. QQS chegarasi va ogohlantirish foizi ham shunday.
- **Kech yozilgan qatorlar.** Moliya hodisani kech ishlasa (navbat uzilishi), qator «Yetkazildi» yozilgan oyga tushadi va
  oldin yuklangan oy o‘zgaradi. `lateEntries` — oy tugagandan keyin yozilgan qatorlar soni va summasi; Excel’da ham
  chiqadi. `closed: false` — oy tugamagan.

## Yillik tushum va QQS

- Yillik tushum — yanvardan hisobot oyigacha platforma ulushi (kalendar yil, Toshkent).
- `year.status`: `OK`; `WARNING` — ogohlantirish summasiga **yetdi** (4 mlrd, teng ham); `EXCEEDED` — chegaradan **oshdi**
  (5 mlrd dan ko‘p). `vatRequired` oylar oxiri bo‘yicha, har oy o‘z paytidagi chegara bilan: bir marta oshgan bo‘lsa, keyingi
  qaytarish ham, chegaraning oshirilishi ham o‘chirmaydi.
- **Xabar:** har kuni 08:30 (Toshkent) tekshiriladi; yetgan bo‘lsa faol FINANCE va SUPERADMIN larga `turnover_threshold`
  (panel; sozlangan bo‘lsa e-pochta va SMS). `finance.turnover_alert` da yil — kalit, belgi va outbox hodisasi bitta
  tranzaksiyada: **bitta yilda bir marta**. Yanvarda o‘tgan yil ham tekshiriladi (31-dekabrda oshgan bo‘lsa).
- Xabar yuborilgandan keyin chegara yoki foiz o‘zgarsa ham shu yilda ikkinchi xabar yo‘q; 100% dan oshganda ham alohida xabar
  yo‘q — hisobotda ko‘rinadi. Faol FINANCE ham, SUPERADMIN ham bo‘lmasa, xabar hech kimga bormaydi (boshqa moliya xabarlari
  kabi).

## Sozlamalar

`GET/PUT /admin/finance/settings` (BE-27; o‘zgartirish — faqat SUPERADMIN, izoh va audit bilan, o‘tmish sanasi yo‘q):

| Kalit | Sukut | Birlik |
| --- | --- | --- |
| `turnover_tax_percent` | 4 | butun foiz, 0–100 |
| `vat_turnover_limit` | 5 000 000 000 | so‘m, > 0 |
| `vat_warning_percent` | 80 | butun foiz, 1–100 |

## [taklif]lar — buxgalter tasdiqlashi kerak

1. Tushum «Yetkazildi» holati yozilgan kunda tan olinadi, Elchi pulni o‘tkazganda emas.
2. Rad to‘lovi (20 000 so‘m) bazani kamaytirmaydi.
3. Qo‘ng‘iroq markazi haqi bazaga kirmaydi. Markaz shu yuridik shaxsniki bo‘lsa, bu ham tushum bo‘lishi mumkin — unda baza
   oshadi.
4. Qaytarish qaytarilgan oyda ayiriladi (asl oy qayta topshirilmaydi). Baza manfiy oyda soliq 0; ortiqcha qism keyingi oyga
   o‘tkazilmaydi.
5. Yuqoriga yaxlitlash; oy o‘rtasida stavka almashsa — oy oxiridagisi butun oyga.
6. Ogohlantirish 80% ga yetganda (teng ham), QQS — 5 mlrd dan oshganda (teng emas).
7. Optovikdan olingan saqlash haqi (BE-118) bazaga va yillik tushumga kiradi, saqlangan kunda tan olinadi.
8. Erta to‘lov foizi (BE-120) bazaga va yillik tushumga kiradi, pul o‘tkazilgan kunda tan olinadi.

Texnik [taklif]lar: tekshiruv vaqti 08:30; Excel ustunlari; JSON ko‘rish auditlanmaydi (BE-63 dagi kabi, shaxsiy
ma’lumot yo‘q).

## Ochiq savollar (buxgalter)

- Excel shakli (EQ-31). Moslash joyi: `TURNOVER_COLUMNS` va `turnoverRows`
  (`apps/api-gateway/src/withdrawals/turnover-tax-report.ts`).
- Firibgarlik sabab bekor qilingan sotuvchi haqi (BE-35) hozir sotuvchi hisobida ushlangan holda turadi va bazaga kirmaydi.
  Platformaga o‘tkazilsa, bazaga shu paytda qo‘shiladi (ega qarori kerak).
- QQS: qaysi sanadan, stavkasi, bazasi, hisobga olinadigan summalar. Hozir faqat `vatRequired` belgisi.
- Chegaradan oshgandan keyingi oylarda aylanma solig‘i to‘xtaydimi. Hisobot hozir 4% ni hisoblashda davom etadi va
  «QQS kerak» deb yozadi.

## Migratsiya va deploy

`finance` `1800000104000-be104-turnover-tax`: `finance.turnover_alert` jadvali va uchta sozlama. Yangi env va paket yo‘q.
finance-service, notification-service va api-gateway birga yangilanadi.

## Tezlik

Sintetik baza, 450 000 buyurtma (yarim yil, 2,25 mln yozuv), PostgreSQL 16, lokal: yillik so‘rov 0,6 s, qolganlari
0,2–0,3 s dan. O‘qish muddati 8 s, oshsa 503.

## Testlar

- `apps/finance-service/src/ledger/turnover-tax.integration.spec.ts` (PostgreSQL): TC1, TC2, baza tarkibi, qaytarish, manfiy
  oy, oy va yil chegarasi, bo‘sh oy, kech yozilgan va yozilmay qolgan hodisa, stavka va chegara almashishi, `TAX` va `PLATFORM_SERVICE` solishtiruvi.
- `apps/notification-service/src/turnover-threshold-messages.integration.spec.ts` (PostgreSQL): TC2 — kimga, matn, bir marta.
- `apps/api-gateway/src/withdrawals/turnover-tax.controller.spec.ts`: TC3 (vaqtinchalik shakl), rollar, audit, 503, 403.
- `apps/api-gateway/src/auth/route-roles.spec.ts`: yo‘llar faqat FINANCE va SUPERADMIN da.
