# BE-25: Moliya — Elchi sverkasi va farqlar (FE-19 kutayotgan endpointlar)

Frontend FE-19 (`docs/api-taklif/fe-19-moliya-sverka.md`, FrontEnd `dev`) bu yo‘llar va maydonlarni mock bilan
ishlatayotgan edi, backendda yo‘q edi. Ega qarori kerak bo‘lgan joylarda Uzum Market’ga o‘xshash variant olindi va
[taklif] deb belgilandi. Ochiq savollar oxirida.

## 14-tur (2026-12-09): kun va posilka maydonlari, kutilayotgan kunlar, kechikkanlar, kun eksporti

### Yangi yo‘llar

Hammasi ADMIN, FINANCE, SUPERADMIN uchun. Eksport ham — [taklif]: TZ «faqat admin» deydi, dizayn moliyaga beradi.

| Yo‘l | Javob |
|---|---|
| `GET /admin/finance/reconciliation/awaiting?from&to` | `AwaitingDayDto[]` — o‘tkazma kutilayotgan kunlar (yangisi birinchi): `day` (kutilgan o‘tkazma kuni = yakunlangan kun + 1), `finishedOn`, `missed` (kun o‘tdi, o‘tkazma kelmadi), `orders`, `delivered`, `refused`, `collected`, `elchiFee` (fakt yetishmasa null), `refusalFee`, `expectedTotal`, `lateCount`, `lateAmount`. Davr ≤ 366 kun |
| `GET /admin/finance/reconciliation/awaiting/items?day&search&page&limit` | `RemittanceItemPageDto` — kutilayotgan kunning posilkalari (`id` = `awaiting-<orderId>`, `elchiStatus`/`receivedAt` null). `day` kutilayotgan kun bo‘lmasa (kelajak yoki o‘tkazma kuni) — bo‘sh sahifa |
| `GET /admin/finance/reconciliation/late` | `{count, amount}` — hamma kechikkan posilkalar va qoldig‘i (kutilgan − o‘tkazilgan). Sana chegarasi yo‘q, doim 200 |
| `GET /admin/finance/reconciliation/days/{day}/export?format=csv\|pdf&parts=items,totals,diffs` | Fayl `sverka_<day>.csv` / `.pdf`, audit `finance.reconciliation.export` |

`GET /admin/pricing/elchi-tariffs` (§7) — endi FINANCE ham o‘qiydi. `POST` o‘zgarmadi (ADMIN, SUPERADMIN).

### Kun va posilka maydonlari (§2)

`GET …/days` (`RemittanceDayDto`) ga qo‘shildi:

- `transferAt` — kunning eng so‘nggi **to‘langan** o‘tkazma qatori vaqti. Faqat rad qatorlari bo‘lgan kunda null
  («o‘tkazma hali kelmagan»).
- `systemCollected`, `systemElchiFee`, `systemRefusalFee` — tizim hisobi, faqat **Elchi o‘tkazmasidagi** posilkalar
  bo‘yicha. Elchi hisobi bilan bir xil to‘plam, shuning uchun `elchiFee − systemElchiFee` solishtirish to‘g‘ri. Biror
  yetkazilgan posilkada fakt bo‘lmasa yoki turi noma’lum bo‘lsa `systemCollected`/`systemElchiFee` null.
- `notIncludedCount`, `notIncludedCollected`, `notIncludedElchiFee`, `notIncludedExpected` — o‘sha kunga kutilgan,
  lekin Elchi hali xabar bermagan (o‘tkazmaga kirmagan) yetkazilgan posilkalar. Fakt yetishmasa `notIncludedCollected`/
  `notIncludedElchiFee` null. Ayniyat: `systemTotal = (o‘tkazmadagi tizim jami) + notIncludedExpected`. `systemTotal`
  ma’nosi o‘zgarmadi.
- `partialCount`, `partialRemaining` — ochiq PARTIAL posilkalar soni; qoldiq = ochiq qisman qoldig‘i + o‘tkazmaga
  kirmagan yetkazilgan posilkalar kutilgani.
- `lateCount`, `lateAmount` — kechikkanlar (qoida pastda).
- `releasedCount` — puli sotuvchiga ochilgan (MATCHED, yetkazilgan) posilkalar.
- **O‘zgardi:** `diffCount` va `openDiff` endi faqat ochiq MISMATCH; PARTIAL alohida. FE-22 dashboard
  `reconciliationDiff` ham faqat MISMATCH — taxta bilan bir xil [taklif]. Kun `state` algoritmi o‘zgarmadi.

`GET …/items` (`RemittanceItemDto`) ga qo‘shildi:

- `productName` (birinchi mahsulot + ` +N`), `deliveryMode` (`CENTER`/`DOOR`/null), `finishedAt`, `systemCollected`,
  `systemElchiFee`, `systemRefusalFee`, `weightGrams`, `lateDays` (kechikmagan bo‘lsa null).
- `elchiStatus` va `receivedAt` endi null bo‘lishi mumkin (o‘tkazmaga kirmagan posilka).
- `state=PARTIAL` va `state=LATE` tablari. Item `state` ochiq PARTIAL uchun hamon `DIFF` (yopiladi).
- `day` berilsa o‘sha kunga kutilgan, o‘tkazmaga kirmagan yetkazilgan posilkalar ham chiqadi (`awaiting-<orderId>`);
  `day` siz — faqat o‘tkazma qatorlari. Qidiruv trek bo‘yicha ham.
- Yopilgan farqda `resolution.byName` — yopgan xodim ismi; identity javob bermasa null. `items`, `resolve` va Elchi
  tekshiruvi `items`/`resolve` da.

Elchi tekshiruvi (§5): `ElchiCheckItemDto.productName` — buyurtmaning birinchi mahsuloti (eng kichik qator id) + ` +N`
(buyurtmadagi boshqa qatorlar). Imzoga kirmaydi: nom o‘zgarsa yopilgan farq qayta ochilmaydi.

### Qoidalar [taklif]

1. Kun — buyurtmaning oxirgi o‘tkazma qatori Toshkent kuni (avvalgidek).
2. O‘tkazma kuniga faqat **yetkazilgan** va kutilgan kuni (yakunlangan + 1) shu kun bo‘lgan to‘lanmagan posilkalar
   qo‘shiladi. Rad etilganlar o‘tkazma kuniga qo‘shilmaydi.
3. Kutilayotgan kun — bugundan kech bo‘lmagan va o‘tkazma kuni bo‘lmagan kutilgan kun; unda yetkazilgan ham, rad
   etilgan ham bor. Rad to‘lovini Elchi ushlamagan rad posilka faqat kun kutilayotgan bo‘lib turganda ko‘rinadi; o‘sha
   sana o‘tkazma kuniga aylansa ko‘rinmaydi (platforma foydasiga: Elchi hech narsa ushlamagan).
4. Qaytarilgan buyurtma (`ORDER_REVERSAL`) kutilmaydi: to‘lanmaganlar ro‘yxatiga kirmaydi. O‘tkazma qatori taxtada
   qoladi (Elchi ma’lumoti, `partialCount` va PARTIAL tabida, yopsa bo‘ladi), lekin qoldig‘i yo‘q — kechikkan emas,
   `partialRemaining` va `/late` ga kirmaydi.
5. Kechikkan: yetkazilgan; ochiq PARTIAL yoki kutilmoqda; qoldiq (kutilgan − o‘tkazilgan) > 0; yakunlanganidan beri 2
   kalendar kundan ko‘p o‘tgan (`lateDays ≥ 3`; dam olish kunlari alohida emas). MISMATCH, hal qilingan, mos va rad
   etilgan kechikmaydi. `/late` = shu davrdagi o‘tkazma kunlari va kutilayotgan kunlar `lateCount`/`lateAmount`
   yig‘indisi.
6. Bitta so‘rov — bitta «bugun» (Toshkent) va bitta snapshot.
7. Sana 2000-01-01 dan oldin bo‘lsa 400 «`<maydon>`: 2000-01-01 dan oldingi sana qabul qilinmaydi» (`from`, `to`, `day`,
   eksport, metrika va Elchi tekshiruvi sanasi).

### Eksport (§6)

- `format`: `csv` yoki `pdf`; `parts`: `items`, `totals`, `diffs` (vergul bilan, kamida bittasi).
- Qatorlar — taxtada shu kun uchun ko‘rinadiganlar:
  - o‘tkazma kuni → posilkalar (o‘tkazmaga kirmaganlar bilan);
  - kutilayotgan kun → kutilayotgan posilkalar;
  - boshqa kun → qatorsiz «Ma’lumot yo‘q» (200, 404 emas). Kelajak kun — 400.
- Kun jami (o‘tkazma kuni): «Tizim hisobi (o‘tkazmadagi)», «O‘tkazmaga kirmagan (N ta)», «Elchi hisobi»,
  «Farq (Elchi − tizim)». Kutilayotgan kunda — tizim hisobi.
- Chegara (posilkalar + farqlar): CSV 10 000, PDF 1 000 qator — oshsa 400 «Eksport juda katta…».
- CSV: UTF-8 BOM, `;`, CRLF. Matn kataklarida formula belgisi (`= + - @`) har bo‘lak boshida (katak boshi, vergul,
  `;`, tab yoki qator ko‘chishidan keyin) `'` bilan zararsizlantiriladi — ajratgichi vergul bo‘lgan Excel’da ham.
- PDF: A4 yotiq, har sahifada «sahifa k/N». Izoh bo‘sh joylari va boshqaruv belgilari (C0/C1, jumladan U+0085 NEL)
  bitta probelga keltirilib 300 belgigacha qisqartiriladi (mahsulot 40, trek 64, xodim ismi 60) — izohdagi qator
  ko‘chishi PDF sahifasini buzmaydi. CSV da izoh to‘liq.
- Shaxsiy ma’lumot: mijoz ismi va telefoni ustuni yo‘q; izohlardagi telefon raqamiga o‘xshash ketma-ketliklar `***`;
  «Kim yopdi» — «Ism F.» (topilmasa `#id`). Fayl boshida izoh va «Tayyorlandi» vaqti.
- Gateway: daqiqasiga 10 ta (IP bo‘yicha); `Authorization` ham, `X-Requested-With: XMLHttpRequest` ham bo‘lmasa 403;
  `Cache-Control: private, no-store`; audit yozilmasa fayl berilmaydi (503).
- Bir vaqtda bitta PDF (servis nusxasi bo‘yicha): band bo‘lsa 409 «Eksport band — boshqa PDF tayyorlanmoqda, birozdan
  so‘ng urinib ko‘ring».
- Muddatlar (gateway 10 s ichida): ma’lumot o‘qish 6 s (+ xodim ismlari so‘rovi ≤ 1,5 s — 8 s gacha tugaydi); 8 s
  o‘tgan bo‘lsa render boshlanmaydi; render paytida 9,5 s o‘tsa to‘xtaydi. Uchala holatda 503
  `RECONCILIATION_TIMEOUT`, PDF navbati bo‘shaydi.

### Tezlik va xatolar

- Har bir sverka o‘qishi (kunlar, posilkalar, kutilayotganlar, kechikkanlar, eksport ma’lumoti, FE-22 metrikasi) —
  bitta REPEATABLE READ tranzaksiya va jami 8 s muddat (har so‘rov oldidan `statement_timeout` = qolgan vaqt;
  tranzaksiyada JIT o‘chiq). Oshsa 503 `RECONCILIATION_TIMEOUT`, matni yo‘lga qarab:
  - `/days`, `/awaiting` — «Sverka so‘rovi juda uzoq davom etdi — davrni qisqartirib qayta urinib ko‘ring»;
  - `/items` (qidiruv ham), `/awaiting/items`, `/late`, eksport — «… — birozdan so‘ng qayta urinib ko‘ring» (qisqartiradigan
    davr yo‘q);
  - `GET /admin/metrics` (moliya qismi) — «Hisobot so‘rovi juda uzoq davom etdi — davrni qisqartirib qayta urinib
    ko‘ring» (avval «Ichki xato» edi).
- Katta hajmda o‘lchandi (~134 ming buyurtma, 400 kun):

  | So‘rov | Review oldidan | Hozir |
  |---|---|---|
  | `/days`, 31 kun | 3,1 s | 0,29 s |
  | `/days`, 366 kun | 30 s (503) | 1,9 s (FE-19 dan oldingi `/days` — 1,4 s) |
  | `/awaiting`, 31 kun | 11 s (503) | 0,07 s |
  | `/awaiting`, 366 kun | daqiqalar | 0,23 s |
  | FE-22 metrika, 31 kun | 39 s | 0,4 s |

  Natijalar eski SQL bilan bir xil (md5). Sabab: CTE ustidagi `DISTINCT ON` uchun planner 1 qator deb baholab
  kvadratik nested loop tanlardi — `remittanceOrdersSql` window funksiyalar bilan bir o‘tishda, o‘tkazma kunlari
  to‘plami alohida hisoblanadi.
- `/late` nomzodlari — yakunlanganiga 2 kundan oshgan va puli hali ochilmagan yetkazilganlar (bir marta hisoblanadi).
- 429 (gateway, hamma yo‘llarda): «Juda ko‘p so‘rov — birozdan so‘ng qayta urinib ko‘ring», `errorCode` `RATE_LIMITED`,
  `Retry-After` o‘zgarmadi.

### Boshqa eksportlarga ta’siri

CSV himoyasi umumiy (`libs/common` `csvCell`): lid hisobotlari va admin buyurtmalar CSV ham shu helperda. Vergul
ortidan formula belgisi kelsa matn o‘zgaradi: «Kabel, -20%» → «Kabel, '-20%». Admin buyurtmalar CSV ga vergulli
himoya birinchi marta qo‘shildi.

### Migratsiyalar

- finance `1799280000000` — `finance.order_fact` (buyurtma: mahsulot nomi, yetkazish turi, vazn, COD, Elchi tarifi,
  trek) va `journal(occurred_at)` bo‘yicha qisman indeks (yetkazildi/rad). Fakt yetkazildi/rad yozilganda savepoint
  ichida yoziladi — xato bo‘lsa pul yozuvi buzilmaydi (ogohlantirish logi).
- finance `1799366400000` — `finance.elchi_check_item.product_name`.
- Eski buyurtmalar uchun to‘ldirish (backfill) yo‘q: prod toza bazadan boshlanadi (BE-40). Faktsiz kunda
  `systemCollected`/`systemElchiFee` null.

Joylash tartibi: finance va checkout avval, keyin gateway (gateway yangi RPC larni chaqiradi).

### Frontend (Bahodir) uchun

- `contract/pending-endpoints.json` dan o‘chirish mumkin: `GET …/reconciliation/awaiting`, `…/awaiting/items`,
  `…/late`, `…/days/{}/export`. `contractAssertions.ts` dagi `RemittanceDayProposed`, `RemittanceItemProposed` va
  `'productName'` istisnosini olib tashlash, `api:generate`.
- `api:generate` dan keyin TS2430: `RemittanceDay`, `RemittanceItem`, `ElchiCheckItem` da DTO dagi majburiy
  maydonlarni ixtiyoriy qilib qayta e’lon qilmaslik (yoki `Omit<>` ga qo‘shish).
- Kun jami jadvali: «Tizim hisobi» = `system*` va O‘tkazma = `systemTotal − notIncludedExpected`; alohida
  «O‘tkazmaga kirmagan (N ta)» qatori = `notIncluded*`. Farq = Elchi − o‘tkazmadagi tizim. `panelReason` 'fee' va Farq
  kataklari endi bir xil to‘plamni solishtiradi.
- `AwaitingDay.collected`/`elchiFee` null bo‘lishi mumkin — `DayPanel` formulasida null tekshiruvi (`formatMoney(null)`
  «0» chiqaradi).
- Aralash kun: `lateCount > 0` bo‘lsa ham PARTIAL/PENDING tablarini faqat `partialCount + pendingCount === lateCount`
  bo‘lganda yashirish. Farq kunida «Ochiq farq» formulasini faqat MISMATCH qatorlari bo‘yicha ko‘rsatish.
- `awaiting/items` bo‘sh qaytsa-yu, ro‘yxatdagi kunda `orders > 0` bo‘lsa — shu orada o‘tkazma kelgan: `days` va
  `awaiting` ni qayta so‘rash.
- Telefon sahifasida `limit` ≤ 100 (`@Max(100)`, aks holda 400); qidiruvga `maxLength={64}`.
- Mock: `partialRemaining` PENDING yetkazilganlarni ham qo‘shadi (e2e 299 000); `releasedCount` faqat MATCHED
  yetkazilganlar; LATE va `lateAmount` MISMATCH va rad etilganlarni chiqarmaydi.
- Xatolar: 409 (PDF band) va 503 `RECONCILIATION_TIMEOUT` — server matnini ko‘rsatish yetarli. 429 matni endi
  o‘zbekcha. 404 endi «yo‘l yo‘q» emas — eksport yo‘li bor.
- `transferTime`: `transferAt` null bo‘lsa — «o‘tkazma hali kelmagan» (ixtiyoriy).

### Ega savollari

1. Tizim qatori har doim qo‘shilmaydi: BE-22 kutilgan = tovar − Σ narx ustamasi; Elchi o‘tkazmasi = COD − tarif.
   PARTIAL/FREE narxda MATCHED posilka musbat farq bilan chiqadi. «Tizim hisobi» COD − tarif bo‘lsinmi?
2. Faqat rad qatorlari bo‘lgan kun «o‘tkazma kuni» sanaladi — shu kunga kutilgan posilkalar «kutilmoqda» ko‘rinadi.
3. Rad to‘lovi ushlanmagan rad posilka — qachongacha ko‘rsatiladi?
4. Kechikish: 2 kalendar kun, dam olish kunlari va bayramlar hisobga olinmaydi.
5. Eksport huquqi: TZ «faqat admin», dizayn — moliya ham. Hozir FINANCE ham oladi.
6. PARTIAL yopilaveradi va FE-22 uni farq sifatida sanamaydi.
7. `finishedAt` — checkout holat vaqti, Elchi hodisasi vaqti emas (admin «Elchidan yangilash» dan keyin kechikishi
   mumkin).
8. O‘lchanmagan: 10 000 qatorli CSV ning RabbitMQ xabar hajmi.

### Ma’lum cheklovlar

- Throttle 403 tekshiruvidan oldin sanaladi (global guard tartibi): `X-Requested-With` siz so‘rovlar ham daqiqalik
  limitni yeydi. Limit IP bo‘yicha — bitta ofis NAT ortida 10 ta eksport/daqiqa umumiy.
- Telefon niqobi uzun raqamlarni ham yashiradi (xavfsiz tomonga).
- Muddat finance ishlovchisi boshlangandan sanaladi: RabbitMQ navbatida kutgan vaqt hisobga olinmaydi.
- Cookie bilan kelgan GET o‘qishlar boshqa saytdan ham chaqirilishi mumkin (gateway bo‘yicha umumiy dizayn); sverka
  o‘qishlari 8 s bilan chegaralangan.
- `/days` 366 kun hali chiziqli (~1,9 s, har buyurtma bo‘yicha indeks so‘rovlari).
