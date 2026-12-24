# BE-57: brak va qaytarib olinadigan partiyani optovikka OT-akt bilan topshirish (`RETURN_TO_SUPPLIER`)

Trello: [BE-57] Ombor: brakni va optovik so‘ragan partiyani optovikka akt bilan topshirish (OMB-6). Frontend sahifasi
`/warehouse/wholesaler-handover` (FE-18, `src/features/returns/api/returnsApi.ts`) mock bilan ishlayotgan edi — yo‘llar
va javob shakli shu sahifaga moslandi. `[taklif]` — ega tasdiqlashi kerak bo‘lgan qaror (Uzum Market’ga yaqin variant
tanlandi).

## Jarayon

1. Brak to‘planadi: qabuldagi brak (`RCV-<postavka qatori>`), qaytgan tovarni saralashdagi brak (`RET-<saralash yozuvi>`).
   Optovik kabinetdan partiyani qaytarib olishni so‘raydi (`RR-000007`, BE-25).
2. Admin so‘rovga kun belgilaydi yoki rad etadi (sabab bilan) — optovikka kabinet xabari.
3. Admin yoki omborchi optovik bo‘yicha OT-akt tuzadi (`OT-000001`): brak va so‘rov qatorlari. Qoldiq hali kamaymaydi.
4. Vakil keladi: omborchi har donani skanerlaydi, vakil F.I.Sh. va ishonchnoma raqami yoziladi → bitta tranzaksiyada
   brak va qoldiq kamayadi, so‘rov `DONE`, akt `HANDED`.
5. PDF chop etiladi (ikki imzo), imzolangan skan yuklanadi. Optovik aktni kabinetda ko‘radi.

## Yo‘llar

| Yo‘l | Rollar | Tana | Javob |
|---|---|---|---|
| `GET /warehouse/wholesaler-returns` | ADMIN, WAREHOUSE, SUPERADMIN | — | 200 `WholesalerReturnBoardDto` |
| `POST /warehouse/wholesaler-returns/acts` | ADMIN, WAREHOUSE, SUPERADMIN | `{wholesalerId, lineIds[1…200], quantities?[{lineId, quantity}]}` | 201 `WholesalerReturnActDto` |
| `POST /warehouse/wholesaler-returns/acts/{id}/handover` | WAREHOUSE, SUPERADMIN | `{representative, proxyNo?, objection?, scans[{barcode, quantity}]}` | 200 akt |
| `POST /warehouse/wholesaler-returns/acts/{id}/cancel` | ADMIN, WAREHOUSE, SUPERADMIN | `{reason?}` | 200 akt |
| `GET /warehouse/wholesaler-returns/acts/{id}/pdf` | ADMIN, WAREHOUSE, SUPERADMIN | — | PDF `optovikka-topshirish-akti_OT-000001.pdf` |
| `POST /warehouse/wholesaler-returns/acts/{id}/signed` | WAREHOUSE, SUPERADMIN | multipart `file` | 201 `{id, signedScan}` |
| `POST /admin/inventory/lot-return-requests/{id}/schedule` | ADMIN, SUPERADMIN | `{pickupDate: 'YYYY-MM-DD'}` | 200 `AdminLotReturnRequestDto` |
| `POST /admin/inventory/lot-return-requests/{id}/reject` | ADMIN, SUPERADMIN | `{reason}` (3…500) | 200 `AdminLotReturnRequestDto` |
| `GET /wholesaler/stock/acts/OT-000001.pdf` | WHOLESALER (o‘z akti) | — | PDF |

- `{id}` (akt) — `OT-000001`, `OT-0001` yoki `1`; noto‘g‘ri yoki juda katta — 404 «Akt topilmadi» (frontend mocklari
  `OT-0001` ishlatadi). So‘rov `{id}` — admin ro‘yxatidagi raqamli `id` (inventory `RR-000007` ni ham qabul qiladi).
- Vakilga topshirish va skan — jismoniy ish, saralash kabi faqat omborchi va superadmin; akt tuzish — karta bo‘yicha
  «admin yoki omborchi»; kun belgilash va rad etish — admin, superadmin [taklif].
- Mavjud yo‘llar kengaydi: `GET /wholesaler/stock/defects` — son topshirilgani ayirilgan, `returnAct` to‘ldiriladi;
  `GET /wholesaler/stock/lots` — `returnRequest.pickupDate`; `GET /wholesaler/stock/movements` — `RETURN_TO_SUPPLIER`
  qatorlari; `GET /admin/inventory/lot-return-requests` — `pickupDate`, `rejectReason`, `decidedAt`, `actId`;
  `GET /admin/inventory/stock` — `defect` (variantning topshirilmagan braki).

### Sahifa (`GET`)

`{ready: [{wholesalerId, wholesalerName, lines}], acts, upcoming: [], sortingReturns, handed, truncated}`.

- `ready` — hali aktga kirmagan qatorlar, optovik bo‘yicha (eng eski asosli optovik birinchi). Qatorda: `id`
  (`RCV-…`/`RET-…`/`RR-…`), `source` (`INBOUND` | `RETURN` | `LOT_RETURN`), `productName`, `sku`, `barcode` (skan kodi —
  shtrix-kod, yo‘q bo‘lsa SKU, bo‘shliqsiz va katta harf; hech qachon null), `lot`, `basis` (`PS-…`/`BA-…`/`RR-…`),
  `basisAt`, `orderId`, `note`, `quantity` (qolgani), `pickupDate`, `variantId`.
- Qaytarib olish so‘rovi — `REQUESTED` yoki `SCHEDULED`, aktga kirmagan. Uning `note` i: «Qaytarib olish so‘rovi
  RR-000007 · sotuvdagi partiya, brak emas · olib ketish 20.12.2026» (+ optovik izohi) — frontend hozir `LOT_RETURN`
  ni bilmaydi, shuning uchun farq matnda.
- Saralashdagi brak egasi — katalog variantlaridan (`catalog.wholesaler.attention-variants`, kabinetdagi kabi);
  katalogda yo‘q (o‘chirilgan) optovik guruhi chiqmaydi.
- Chegaralar [taklif]: optovik guruhida 200 qator (bitta akt chegarasi), jami 2000, `acts` 100 (eskisi birinchi),
  `handed` — oxirgi 30 kun, 50 ta (yangisi birinchi). Chegaraga yetsa `truncated: true`.
- `sortingReturns` — saralanmagan qaytgan posilkalar soni (checkout 1,5 s ichida javob bermasa 0). `upcoming` — doim
  `[]` (frontend bloki yashirinadi).
- Xodim ismi — qisqa («Jasur T.», identity 1,5 s ichida; yo‘q — null); optovik nomi katalogdan (yo‘q — `Optovik #15`).

### Akt tuzish — tekshiruv tartibi

1. `lineIds` 1…200, har biri `RCV-`/`RET-`/`RR-`, kanonik ko‘rinishda takrorsiz; `quantities` faqat `lineIds` dagi
   brak qatori uchun (`RR-` — doim so‘rovdagi butun son) — 400 `details[lineIds|quantities]`.
2. Manba qatorlari qulflanadi (`inbound_shipment_item` → `return_inspection` → `lot_return_request`, ID tartibida).
3. Qator yo‘q yoki braki yo‘q — 404 «Qator topilmadi: RCV-12».
4. Egasi aniqlanmadi yoki boshqa optovikniki — 409; boshqa aktda (imzo kutayotgan yoki topshirilgan) — 409 (akt nomi
   bilan); `quantities` qolganidan ko‘p — 409 (TC9).
5. So‘rov qatorida partiya qoldig‘i oldindan tekshiriladi (quyidagi qoida, qulfsiz) — 409.
6. `REQUESTED` so‘rov `SCHEDULED` bo‘ladi, olib ketish kuni — bugun (Toshkent) [taklif].
7. Akt va qatorlar (snapshot: nom, SKU, skan kodi, partiya, asos) yoziladi, outbox `act-ready`.

Bir vaqtdagi ikki akt bitta qatorga — biri o‘tadi, ikkinchisi 409 (manba qatori qulfi).

### Vakilga topshirish — tartib (hammasi bitta tranzaksiya)

1. Akt `FOR UPDATE`. Yo‘q — 404, bekor qilingan — 409. Allaqachon `HANDED` — o‘sha akt, hech narsa o‘zgarmaydi, skan
   tekshirilmaydi (TC3).
2. Skanlar (hech narsa o‘zgarmasdan): kodlar bo‘shliqsiz va katta harfga keltiriladi, bir kod — yig‘iladi. Aktda yo‘q
   kod — 409 «Aktda yo‘q tovar skanerlandi: X» (`errorCode: WRONG_ITEM`); son mos emas yoki skanerlanmagan kod — 409
   «Skanerlangan son aktdagi bilan mos emas: X — aktda N, skanerlandi M» (TC2). Javobda `scanCheck`, `unknownCodes`,
   `mismatches` (JSON satr), `details[scans]`.
3. Manba qatorlari qulflanadi va qayta tekshiriladi (qaytarilgan + shu akt ≤ brak / so‘rov soni; so‘rov `SCHEDULED`).
4. Qoldiq qatorlari variant ID si tartibida qulflanadi. Har akt qatoriga bitta `RETURN_TO_SUPPLIER` harakati, son −q,
   `reference = ('WHOLESALER_RETURN_LINE', qator ID)`:
   - brak qatori — omborda soni o‘zgarmaydi (brak qoldiqda emas edi);
   - qaytarib olish qatori — omborda −q va partiya −q, qatorma-qator, har qatordan keyin qayta hisoblab. Yacheykalarga
     bo‘lingan partiya — hamma bo‘laklaridan ([BE-59](BE-59-OMBOR-SKU-YACHEYKA.md#qoidalar)).
5. So‘rovlar `DONE`, akt `HANDED` (vakil, ishonchnoma, e’tiroz — boshqaruv belgilari tozalangan). «Offer qoldig‘i
   tugadi» — faqat bo‘sh qoldiq shu topshirish bilan > 0 dan 0 ga tushgan variantda. Outbox `act-handed`.

Bir vaqtdagi ikki topshirish — bitta o‘tish, bitta harakatlar to‘plami, bitta hodisa.

### Qaytarib olish qatori — partiya qoidasi (akt tuzishda va topshirishda bir xil)

- Qator qoldig‘i — kabinetdagi partiya qoldig‘i (`WholesalerStockService.lotItems`): muddatli partiya — `stock_lot`
  soni (bo‘lingan bo‘lsa — hamma bo‘laklari); muddatsiz qatorlar — muddatsiz qoldiq yangisidan taqsimlanadi, qator chegarasi = qabul − brak − shu qatordan
  avval topshirilgani. `q` dan kam — 409 «Partiyada N dona qoldi — aktda M (RR-…)».
- Bo‘sh = omborda − band − bloklangan (sotuvdan chiqqan partiyalar). Sotuvdagi partiya yoki muddatsiz qator: bo‘sh ≥ q;
  sotuvdan chiqqan partiya: omborda − q ≥ band. Aks holda 409 «N dona buyurtmalarga band — band bo‘shamaguncha
  topshirib bo‘lmaydi (RR-…)» (TC6). Band hech qachon o‘zgartirilmaydi.
- Partiya hisobdan chiqarishda `Lot*Error` — 409 (422 emas).

### Bekor qilish, kun belgilash, rad etish

- Bekor qilish [taklif — xavfsizlik klapani, frontendda tugma hali yo‘q]: imzo kutayotgan → `CANCELLED` (qatorlar
  tarixda qoladi, yana tayyor), outbox `act-cancelled`; bekor qilingan — o‘z holicha; topshirilgan — 409.
- Kun belgilash: haqiqiy kun, bugundan 60 kungacha — aks holda 400 `details[pickupDate]`; `REQUESTED` yoki `SCHEDULED`
  bo‘lsin (409 «So‘rov holati: …»); imzo kutayotgan aktdagi so‘rov kunini ham o‘zgartirish mumkin [taklif]; o‘sha kun
  qayta — o‘zgarishsiz va xabarsiz. Tana faqat `{pickupDate}` (`comment` — 400).
- Rad etish: sabab tozalangandan keyin 3…500 belgi — aks holda 400 `details[reason]` (TC4); aktdagi so‘rov — 409
  «avval aktni bekor qiling».

### Imzolangan skan

Tartib: multer (bitta `file`, 10 MB, boshqa maydon yo‘q — 400 `details[file]`) → akt topshirilgan bo‘lsin (409 «Akt
hali topshirilmagan») va skan hali yo‘q (409 «Imzolangan akt allaqachon yuklangan» — almashtirilmaydi [taklif]) → tur
fayl tarkibidan (PDF/JPG/PNG) → file-service yopiq papkaga `private/wholesaler-return-acts/<akt>/<uuid>.<ext>` →
aktga yoziladi (gateway `deadline` dan keyin — 503). Yozuv rad etilsa yangi fayl o‘chiriladi; javob kelmasa (500/504)
qoladi va audit `unknown: true`. Bir daqiqada 30 tadan ortiq — 429. Aktda `signedScan {fileName, contentType, size,
uploadedAt}`.

## Hisob (bitta joyda — `apps/inventory-service/src/wholesaler-return.queries.ts`)

- Band qilingan = imzo kutayotgan va topshirilgan akt qatorlari; qaytarilgan = faqat topshirilgan akt qatorlari.
- Hamma o‘quvchi qolgan brakni (`brak − qaytarilgan`) shu bo‘laklardan oladi va `> 0` shartini SQL da, `ORDER BY` /
  `LIMIT` dan oldin qo‘yadi: kabinet brak ro‘yxati, «Diqqat talab qiladi» (`defectsNotReturned`, `SHIPMENT_DEFECT`),
  panel `stockTotals.defective` (mahsulot kartasi shundan), admin qoldig‘idagi `defect`, sahifa.
- Panelda faqat `defective` o‘zgaradi: harakatlar va `shippedNet` o‘zgarmaydi — «sotilgan», «yo‘lda» ta’sirlanmaydi.
- Kabinet jurnali: `RETURN_TO_SUPPLIER` → `type: WRITTEN_OFF` («Hisobdan chiqdi»), `source` va `act` —
  `{kind: 'HANDOVER', id: 'OT-…', number: 'OT-…'}` (frontend PDF ni `/wholesaler/stock/acts/OT-….pdf` dan oladi),
  `lotNumber` — qabuldagi brak va qaytarib olishda `PS-…` [taklif — frontenddagi mavjud qiymatlar; alohida tur —
  frontend ishi].
- Kabinet `returnAct` — optovikning imzo kutayotgan, brak qatori bor eng eski akti `{id, number, readyAt, quantity}`
  (`quantity` — undagi brak donasi), yo‘q — null.

## PDF

«Tovarni optovikka topshirish akti № OT-000001», DejaVu (PR 133 `registerPdfFonts`). Holat («Imzo kutilmoqda» yoki
«Topshirildi: sana»), tomonlar (optovik nomi va STIR katalogdan, shartnoma), jadval «№ | Mahsulot | Shtrix-kod / SKU |
Partiya | Asos | Sabab | Soni» (sabab: brak (qabul), brak (qaytgan), qaytarib olish), «Jami: N dona (brak X, qaytarib
olish Y)», vakil e’tirozi, imzolar: «Topshirdi — ombor: …», «Qabul qildi — optovik vakili (F.I.Sh.): …», «Ishonchnoma
№: …». Imzo kutilganda vakil va ishonchnoma — bo‘sh chiziq (qo‘lda yoziladi), topshirilgach — to‘ldirilgan. Xodim —
qisqa ism va rol, topilmasa «—» (`#ID` hech qachon). Har betda «k / n bet». Kabinet faqat o‘z aktini oladi (imzo
kutayotgan va topshirilgan); boshqaniki, bekor qilingan yoki yo‘q — 404 (TC5, TC8).

## Hodisalar va xabarlar

Outbox (o‘zgarish bilan bitta tranzaksiyada) → notification, optovik kabineti egasiga, faqat kabinet, SMS yo‘q
[taklif]. Batafsil — `docs/EVENTS.md`.

| Hodisa | Qachon | Xabar |
|---|---|---|
| `inventory.lot.return-scheduled` | admin kun belgiladi (o‘zgartirdi) | «Olib ketish kuni belgilandi» / «… o‘zgardi» |
| `inventory.lot.return-rejected` | admin rad etdi | «Qaytarib olish so‘rovi rad etildi» + sabab |
| `inventory.wholesaler-return.act-ready` | akt tuzildi | «Topshirish akti tayyor»: OT-…, 8 dona (brak 3, qaytarib olish 5), kun |
| `inventory.wholesaler-return.act-handed` | vakilga topshirildi (faqat o‘tishda) | «Tovar optovikka topshirildi» |
| `inventory.wholesaler-return.act-cancelled` | bekor qilindi (faqat o‘tishda) | «Topshirish akti bekor qilindi» |

Xodim ismi, vakil va ishonchnoma hodisaga ham, xabarga ham kirmaydi.

## Audit

`warehouse.wholesaler-return.act.create`, `…act.handover` (takrorda `repeated: true`), `…act.handover-rejected` (skan
409: `unknownCodes`, `mismatches`; vakil ismi yo‘q), `…act.cancel`, `…act.signed` (javob kelmasa `unknown: true`) —
`WholesalerReturnAct`, `OT-…`; `inventory.lot.return-request.schedule|reject` — `LotReturnRequest`, `RR-…`.

## Migratsiya va sozlamalar

- inventory `1800000005700-wholesaler-return-act`: `lot_return_request` ga `pickup_date`, `scheduled_by/at`,
  `reject_reason`, `rejected_by/at`, `done_at` (yangi CHECK yo‘q — mavjud testlar holatni qo‘lda yozadi, qoidani servis
  tekshiradi); yangi `wholesaler_return_act` (holat, kim/qachon, vakil, ishonchnoma, e’tiroz, bekor qilish, imzoli skan)
  va `wholesaler_return_act_line` (manba, snapshot, son > 0, `UNIQUE (act_id, source, source_id)`).
- Env yo‘q. Yangi paket yo‘q.

## Test holatlari

| TC | Avtomatik test | Test serverda qo‘lda |
|---|---|---|
| TC1 (brak 3 + partiya 5 → bitta akt, 8 dona, topshirish) | `wholesaler-return.integration.spec` «akt tuzish (TC1 qismi…)», `wholesaler-return-handover.integration.spec` «TC1» | Ha: sahifada akt tuzish, skaner, PDF, kabinet raqamlari |
| TC2 (aktda yo‘q kod — 409, hech narsa o‘zgarmaydi) | handover spec «TC2», gateway spec «skan aktga mos emas» | Ha: noto‘g‘ri shtrix-kod |
| TC3 (takroriy topshirish) | handover spec «TC3», gateway spec «takroriy chaqiruv» | Ha |
| TC4 (sababsiz rad etish — 400; sabab bilan — xabar) | `lot-return-decision.integration.spec` «rad etish (TC4)», notification spec «TC4», gateway DTO spec | Ha: admin UI yo‘q — Swagger/curl bilan |
| TC5 (boshqa optovik akti — 404) | `wholesaler-return-documents.integration.spec` «TC8 / TC5», kabinet spec «OT-» | Ha: ikki optovik bilan |
| TC6 (sotuvdagi partiya to‘liq band — 409) | handover spec «TC6», `wholesaler-return.integration.spec` «R4» | Ha |
| TC7 (faqat brak — kabinet −3, jurnal) | handover spec «TC7», `wholesaler-return-readers.integration.spec` «TC7» | Ha: kabinet brak, panel, «Diqqat» |
| TC8 (o‘z akti PDF — imzo kutganda va topshirilgach) | documents spec «TC8 / TC5», `wholesaler-return-pdf.spec` | Ha: PDF ko‘rinishi |
| TC9 (qolganidan ko‘p, boshqa aktda — 409) | `wholesaler-return.integration.spec` «TC9» | Ha |

Qo‘shimcha: bir vaqtdagi akt tuzish va topshirish, bekor qilish, kun o‘zgartirish, akt va rad etish bir vaqtda,
migratsiya up/down, yo‘l-rollar (`route-roles.spec` + snapshot), file-service kalitlari, multer xatolari.

## Frontend (Bahodir) uchun

- `contract/pending-endpoints.json` dan: `GET /warehouse/wholesaler-returns`, `POST …/acts`, `POST …/acts/{id}/handover`,
  `GET …/acts/{id}/pdf`, `POST …/acts/{id}/signed`.
- `source: 'LOT_RETURN'` — yangi qiymat (qaytarib olish so‘rovi, brak emas). Hozirgi parser uni `INBOUND` deb o‘qiydi —
  belgi kerak; hozircha farq `note` da.
- Akt bekor qilish tugmasi va `status: 'CANCELLED'` ko‘rinishi (backend tayyor).
- Admin: so‘rovlar ro‘yxatida «Kun belgilash» va «Rad etish» (`POST …/lot-return-requests/{id}/schedule|reject`),
  `pickupDate`, `rejectReason`, `actId` ustunlari.
- Kabinet jurnali: `RETURN_TO_SUPPLIER` hozir `WRITTEN_OFF` + `HANDOVER OT-…` — alohida belgi istasa, backend tur
  qo‘shadi; admin jurnalida xom `RETURN_TO_SUPPLIER` turi chiqadi — tarjima kerak.
- Imzoli skan tanlagich: `accept=".pdf,.jpg,.jpeg,.png"` (backend tarkibdan tekshiradi).
- Today sahifasi brakni endi `GET /admin/inventory/stock` dagi `defect` dan oladi (zaxira hisobsiz).

## Qurilmagan / keyingi ish

- `GET /warehouse/wholesaler-returns/acts/{id}`, imzoli skanni ochish (`GET …/signed` yoki havola),
  `GET /warehouse/defect-acts` (frontend 404 da o‘z hisobiga qaytadi).
- Qator ID sini skan kodi sifatida qabul qilish; admin yo‘lida `RR-…` ko‘rinishidagi `{id}` (gateway faqat raqam).
- Optovik o‘z so‘rovini bekor qilishi (`CANCELLED`); postavka kartasida `defectReturn`; partiya kartasida qolgan brak.
- `SCHEDULED` so‘rov donalarini sotuvdan avtomatik ushlab turish (hozir topshirishda tekshiriladi — band bo‘lsa 409).
- finance `pdfText` ni umumiy `plainText` ga o‘tkazish (BE-62 shu joyda ishlayotgani uchun tegilmadi).
