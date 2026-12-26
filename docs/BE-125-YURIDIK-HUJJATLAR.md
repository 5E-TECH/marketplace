# BE-125: Yuridik va soliq hujjatlari — Elchi oylik akt-sverkasi, komissioner hisoboti, ESF ma’lumoti

TZ 8-bo‘lim «Komissiya shartnomasi», «Fiskal chek», MOL-1, ELC-4, ELC-5; №272, №273, №325. Ega qarori 2026-12-22
(Trello Y1uRhzgd, 13-savol): **QISMAN** — ma’lumot qatlami va vaqtinchalik shakl hozir; komissioner hisoboti va ESF
ning yakuniy shakli yurist va soliq maslahatchisidan (EQ-10, EQ-31) keyin.

Manba — faqat BE-22 ledger (`finance.ledger_entry`) va BE-33 haftalik aktlar. Yangi pul hisobi yo‘q, **migratsiya
yo‘q**, yangi paket yo‘q, env yo‘q. Pul — BIGINT, **butun so‘m** (repo qoidasi, BE-01): kartadagi «tiyin» emas, tiyin
ledgerda umuman yo‘q.

## Yo‘llar

Hammasi faqat FINANCE va SUPERADMIN (ADMIN ham, WHOLESALER ham 403 — `route-roles.spec.ts`).

| Yo‘l | Javob |
| --- | --- |
| `GET /admin/finance/legal/elchi-act?month=YYYY-MM` | `ElchiActDto` (JSON) |
| `GET /admin/finance/legal/elchi-act/pdf?month=YYYY-MM` | PDF, `elchi-akt_<oy>.pdf` |
| `GET /admin/finance/legal/commission-report?wholesalerId=&from=&to=` | `CommissionReportDto` (JSON) |
| `GET /admin/finance/legal/commission-report/pdf?wholesalerId=&from=&to=` | PDF, `komissioner-hisoboti_<optovik>_<from>_<to>.pdf` |
| `GET /admin/finance/legal/esf-export?from=&to=&wholesalerId=&format=csv\|json` | Fayl, `esf-malumot_<from>_<to>[_optovik-<id>][_yakuniy-emas].<csv\|json>` |

Fayllar (BE-124 qoidasi): audit fayldan **avval**, yozilmasa — 503; cookie bilan kelgan GET da `Authorization` ham,
`X-Requested-With` ham bo‘lmasa — 403; `Cache-Control: private, no-store`. Audit harakatlari: `finance.elchi-act.export`,
`finance.commission-report.export`, `finance.esf-data.export`. Davr — ko‘pi bilan 366 kun.

## Elchi oylik akt-sverkasi

ELCHI hisobining oy ichidagi harakati (TC1):

`oy boshi + hisoblandi − Elchi ushladi − qaytarish bilan bekor qilindi = oy oxiri`

- **Ishora:** `+` — platforma Elchi’ga qarzdor, `−` — Elchi ortiqcha ushlagan (PDF da so‘z bilan yoziladi).
- **Hisoblandi** — `ORDER_DELIVERED` (yashirin yetkazish) va `ORDER_REFUSED` (rad to‘lovi); **ushladi** —
  `ELCHI_SETTLEMENT`; **bekor qilindi** — `ORDER_REVERSAL`. Teskari yozuv «to‘lov» deb ko‘rsatilmaydi.
- `creditTurnover` va `debitTurnover` — oylik aylanma, alohida ikki son (qo‘shilmaydi).
- **Oy — yozuv ledgerga tushgan vaqt** (`created_at`, Toshkent), hodisa vaqti emas: kech kelgan hodisa imzolangan oy
  raqamini o‘zgartirmaydi, o‘zi tushgan oyga kiradi.
- `closed: false` — oy tugamagan (PDF da ogohlantirish); kelajak oy — 400.
- `ledger.ok` — hisob keshi = hamma yozuvlar (MOL-1) va qoldiqlar zanjiri. `false` bo‘lsa PDF da «LEDGER FARQI».
- `returnedKept` — Elchi ushlagan, buyurtmasi keyin qaytarilgan yashirin yetkazish. Uni kim qoplashi — BE-62 dagi ochiq
  savol; aktda alohida izoh bilan ko‘rinadi.
- **Akt Elchi tariflari yig‘indisi emas:** mijoz alohida to‘lagan yetkazish ledgerga yozilmaydi, yaxlitlash qoldig‘i
  (BE-54) platforma hisobida (`deliveryRounding` — faqat ma’lumot). PDF izohida yozilgan. Tarif bo‘yicha solishtirish —
  mavjud `GET /admin/finance/elchi-account/tariff-gaps`.

## Komissioner hisoboti

Bitta optovikning davrdagi haftalik akt-sverkalari (BE-33). Akt **oxirgi kuni (yakshanba)** tushgan davrga kiradi — har
akt aynan bitta oyda. Bu sotuv sanasi emas; yetkazilgan kunlar oralig‘i `deliveredFrom`/`deliveredTo` da.

- `totals.base` — akt qatorlariga mos ledger yozuvlari yig‘indisi = optovik akt-sverkalari jami (TC2). `ledger.ok` har
  aktni alohida solishtiradi.
- **Akt muzlatilgandan keyin qaytgan tovar** aktda qoladi (BE-33), shuning uchun alohida `returns` da — qaytarish
  yozilgan kun davrida. `outstandingDebt` — hali ushlanmagan qarz (hozirgi holat).
- READY aktda turgan, lekin allaqachon qaytgan tovar — `readyReturnedBase` (bank faylida aktdan chiqadi); u ham
  `netBase` dan ayiriladi: `netBase = base − returnedBase − readyReturnedBase`.
- READY aktda qarz va o‘tkaziladigan summa hali noma’lum — `null` (PDF da «—»), 0 emas.
- `provisional` — hisobot nega yakuniy emas (hisobot va ESF da bir xil qoida):
  - `PERIOD_NOT_ENDED` — davr tugamagan;
  - `LAST_WEEK_OPEN` — davrdagi oxirgi haftaga hali akt qo‘shilishi mumkin: dushanba 09:00 kelmagan yoki hisob-kitob
    o‘tkazib yuborilgan, yoki muddati o‘tgan sotuvning Elchi puli kutilmoqda va shu hafta bank fayli hali olinmagan.
    Keyingi dushanbadan bunday sotuv yangi haftaga o‘tadi — belgi yo‘qoladi;
  - `READY_ACTS` — muzlatilmagan akt bor;
  - `RETURN_WINDOW_NOT_SET` — EQ-10 muddati yo‘q, aktlar umuman tuzilmaydi.
- `notInAct` — davr oxirigacha yetkazilgan, hech bir aktda yo‘q sotuv: akt tuzilmagan davrda hisobot «hammasi 0» bo‘lib
  yakuniy ko‘rinmasin.
- `saleMinusBase` — sotuv va bazaviy narx farqi; **platforma daromadi emas**, tarkibi `split` da (sotuvchi, qo‘ng‘iroq
  markazi, Elchi, platforma).
- PDF da faqat bazaviy narx: sotuv narxi va farqni optovikka ko‘rsatish-ko‘rsatmaslik — ochiq savol.
- Nom va rekvizitlar katalogdan (joriy qiymat, tarix yo‘q). Katalog jim bo‘lsa: JSON — `null`, summalar baribir
  chiqadi; PDF — 503 (imzolanadigan hujjat komitentsiz chiqmaydi). Katalogda ham, ledgerda ham yo‘q ID — 404. Bank
  hisobi va MFO javobga chiqmaydi. Platforma rekvizitlari — davr oxiridagi sozlamadan (EQ-05).

## ESF ma’lumoti

- Qator — aktga kirgan bitta tovar qatori (`Sotuv`) yoki akt muzlatilgandan keyingi qaytarish (`Qaytarish`: soni va
  summalar manfiy, qaytarish yozilgan kun davrida).
- **Faqat muzlatilgan aktlar** (EXPORTED, PAID, NETTED). READY aktdan qator chiqib keyingi aktga qayta kirishi mumkin —
  aks holda bir sotuv ikki faylda chiqardi. Kirmaganlari: JSON `notFrozenActs`, audit meta va fayl nomida
  `_yakuniy-emas`.
- CSV: UTF-8 BOM, «;», 22 ustun, bo‘laklab oqim (BE-79 usuli), qator chegarasi yo‘q. JSON: ko‘pi bilan 10 000 qator,
  `format: "elchi-esf-draft-1"`.
- Fayl jami oldindan ledgerda hisoblanadi va qatorlar yig‘indisi bilan solishtiriladi. Tayyorlash paytida ledger
  o‘zgargan bo‘lsa — JSON 503, CSV oqimi uziladi (chala fayl to‘liq bo‘lib ko‘rinmaydi).
- Katalog javob bermasa — 503 (rekvizitsiz ESF ma’lumoti berilmaydi). STIR yoki shartnomasi yo‘q optovik — bo‘sh katak,
  JSON `requisitesMissing`, audit `requisitesMissing` soni. Filtrda noma’lum optovik — 404.

## [taklif]lar

1. Uchala hujjat shakli va tarkibi, ESF ustunlari va format nomi — vaqtinchalik; PDF da «VAQTINCHALIK SHAKL».
2. Elchi akti oyi — ledgerga yozilgan vaqt; aylanma kredit va debet alohida.
3. Komissioner hisobotida akt oxirgi kuni bo‘yicha davrga kiradi; keyingi qaytarish — o‘z davrida.
4. PDF da sotuv narxi va farq ko‘rsatilmaydi, JSON va ESF da bor.
5. ESF ga faqat muzlatilgan aktlar; qaytarish — alohida manfiy qator.
6. Faqat FINANCE va SUPERADMIN; optovik kabinetida bu hisobot yo‘q (haftalik akt-sverkasi bor).
7. JSON 10 000 qator, PDF 1 000 qator chegarasi.

## EQ-10, EQ-31 dan keyin qoladigan ish

| Savol | Nima o‘zgaradi |
| --- | --- |
| Komissioner hisobotining yurist shakli (EQ-10) | faqat `commission-report-pdf.ts` |
| Elchi akti shakli, Elchi rekvizitlari (nomi, STIR — hozir bo‘sh chiziq) | faqat `elchi-act-pdf.ts` |
| ESF shakli va kanali (soliq.uz / operator) (EQ-31) | faqat `esf-export.ts` ustunlari |
| ESF asosi: haftalik akt yoki yetkazilgan sana | sana bo‘lsa — `legal-documents.sql.ts` dagi `SALES` sharti |
| Farqning soliqqa tortiladigan qismi, QQS | `split` tayyor; stavka va hisob maslahatchidan |
| Kim kimga ESF yozadi (komitent–komissioner–xaridor) | shablon va ehtimol ikkinchi fayl |
| MXIK, qadoq kodi, o‘lchov birligi | katalogda bor (BE-41), ESF ga qo‘shish uchun katalog RPC si kengayadi |
| Qaytarish muddati (EQ-10) | `return_window_days` kiritilmaguncha aktlar, demak hisobot va ESF ham bo‘sh |

Kod joylari: gateway shablonlari — `apps/api-gateway/src/legal-documents/`, ma’lumot —
`apps/finance-service/src/ledger/legal-documents.{sql,service,controller}.ts`, shartnoma —
`libs/common/src/dto/legal-documents.dto.ts`.

## Ma’lum cheklovlar

- Bazaviy narxi 0 bo‘lgan tovar ledgerga optovik yozuvi bermaydi (BE-22) — hisobot va ESF da qatori yo‘q; komitentga
  tegishli summa baribir 0.
- Superadmin o‘tgan sana bilan hisob-kitobni qo‘lda ishga tushirsa, o‘tgan davrga yangi (READY) akt qo‘shilishi mumkin —
  hisobot yana `READY_ACTS` bo‘ladi.

## Tezlik

Sintetik baza: 300 000 buyurtma (2 500/kun, 1,8 mln ledger yozuvi), PostgreSQL 16, lokal: Elchi akti (oy) — 0,35 s;
komissioner hisoboti (1 optovik, 4 oy) — 0,2 s; ESF jami, hamma optovik: 1 oy (70 000 qator) — 0,4 s, 294 000 qator —
1,7 s; ESF bo‘lagi (1 000 qator) — 0,06 s gacha. O‘qish muddati — 8 s, oshsa 503 «davrni qisqartiring».

## Testlar

- `apps/finance-service/src/ledger/legal-documents.integration.spec.ts` (Postgres) — TC1, TC2, qabul mezoni, qaytarish,
  NETTED, READY, aralash buyurtma (ikki optovik), kech yozilgan hodisa, ochiq hafta, ESF jami va bo‘laklar, oy va davr
  chegaralari.
- `apps/api-gateway/src/legal-documents/admin-legal-documents.controller.spec.ts` — PDF tarkibi, CSV/JSON, audit, 403,
  404, 503, MOL-1 tekshiruvi.
- `apps/api-gateway/src/auth/route-roles.spec.ts` — rollar.
