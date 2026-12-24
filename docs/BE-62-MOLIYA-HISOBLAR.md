# BE-62: Moliya hisoblari va Elchi hisobi (FE `/finance/accounts`, `/finance/elchi-account`)

BE-22 ledger hisoblari (ikki tomonlama yozuv) va Elchi’dan kutilayotgan pul — faqat o‘qish. Ledger yozuvlari,
sverka va kechki tekshiruv o‘zgarmadi, migratsiya yo‘q. Ega qarori kerak bo‘lgan joylarda Uzum Market’ga o‘xshash
variant olindi va [taklif] deb belgilandi. Ochiq savollar oxirida.

## Yo‘llar

Hammasi faqat **FINANCE** va **SUPERADMIN** uchun (klass darajasida `@Roles`). ADMIN ataylab yo‘q — boshqa moliya
o‘qishlaridan farqli; AFFILIATE, WAREHOUSE, ADMIN va qolganlar — 403 «Bu amal uchun ruxsat yetarli emas» (TC5).

| Yo‘l | Javob |
|---|---|
| `GET /admin/finance/accounts?type&ownerId&page&limit` | `FinanceAccountsDto` — 8 hisob turi bo‘yicha jami (HOLD / AVAILABLE / balans / qaytarilgan / ushlangan lid haqi / kechki farq), `totals.zeroSum`, oxirgi kechki tekshiruv (`check`), `type=WHOLESALER\|AFFILIATE\|OPERATOR` bilan — egalar sahifasi (`owners`) |
| `GET /admin/finance/accounts/{type}/{ownerId}/entries?state&journalKind&from&to&search&page&limit` | `FinanceAccountEntryPageDto` — hisob yozuvlari buyurtma raqami bilan, sahifalab; `verification` — shu hisob uchun jonli MOL-1 |
| `GET /admin/finance/elchi-account?from&to` | `ElchiAccountDto` — Elchi’dan kutilayotgan pul yosh guruhlari bilan, ledger ko‘prigi, ELCHI balansi, o‘tkazmalar |
| `GET /admin/finance/elchi-account/parcels?bucket&search&page&limit` [taklif] | `ElchiParcelPageDto` — puli kelmagan posilkalar, eskisi birinchi |
| `GET /admin/finance/elchi-account/tariff-gaps?from&to&state&search&page&limit` [taklif] | `ElchiTariffGapPageDto` — 78-savol: Elchi tarifi va ledger yashirin yetkazish farqi (faqat ko‘rsatiladi) |

Sahifa: `page` ≥ 1 (default 1), `limit` 1–100 (default 20), javob `{items, total, page, limit, totalPages}`.
Noma’lum parametr — 400.

## Qoidalar

### Hisoblar (`/accounts`)

- `types` — doim 8 qator `FinanceAccountType` tartibida: PLATFORM_SERVICE, CALL_CENTER, WHOLESALER, AFFILIATE,
  OPERATOR ([BE-81](BE-81-YATT-OPERATOR-HAQI.md): YaTT operator haqi), ELCHI, TAX, COD_CLEARING. Hisobi yo‘q turda nollar.
- `hold`, `available`, `balance` (= hold + available) — hisob keshidan (`finance.account`).
- `reversed` — qaytarish bilan bekor qilingan **asl** yozuvlar, asl ishorasi bilan; balansga kirmaydi
  («qaytarish bilan bekor qilingan daromad») [taklif]. Σ (holat = REVERSED) doim 0 (asl + ko‘zgu), shuning uchun
  sof yig‘indi faqat `verification.reversedSum` da ko‘rinadi.
- `feeHeld` — sotuvchi hisobida lid to‘lovi ushlangan (fee_hold HELD/CANCELLED) HOLD yozuvlar: ular AVAILABLE ga
  o‘tmaydi.
- **COD_CLEARING** — mijoz puli kliringi, texnik hisob (`technical: true`) [taklif], taklif qilingan nom «Mijoz puli
  (kliring)». Usiz Σ balans 0 bo‘lmaydi (TC3), FE uni alohida tugma ortiga yashirishi mumkin.
- `totals.zeroSum` — jonli: Σ balans = 0 va Σ reversed = 0.
- `check` — oxirgi kechki (03:00 Toshkent) tekshiruv: `ok`, `diffAbsTotal`, farqli hisoblar (≤ 100, `accountDiffs`),
  muvozanatsiz jurnallar va brutto farqlari soni. `stale` — 26 soatdan eski [taklif]. Tekshiruv hali bo‘lmagan
  bo‘lsa `null`.
- `nightlyDiff` (tur va ega qatorida) — kechki tekshiruvdagi farq: ro‘yxatda bo‘lmagan eski hisobda 0; tekshiruv
  bo‘lmasa yoki hisob undan keyin ochilgan bo‘lsa `null`.
- `owners` — faqat `type=WHOLESALER|AFFILIATE|OPERATOR` bilan; balans kamayishi, keyin ID (son sifatida) bo‘yicha [taklif].
  `ownerId` — aniq filtr; noma’lum ega — `total: 0`. Ega ismi yo‘q — FE o‘zi topadi [taklif]. `ownerId` boshqa tur
  bilan — 400 «ownerId faqat WHOLESALER, AFFILIATE yoki OPERATOR bilan».
- FE havolasi `/finance/accounts?sotuvchi=42` → `accounts?type=AFFILIATE&ownerId=42`; qator bosilsa —
  `accounts/{type}/{ownerId}/entries`.

### Yozuvlar (`/accounts/{type}/{ownerId}/entries`)

- `ownerId` — optovik/sotuvchi hisobida ega ID si (1–19 raqam), tizim hisobida — **`-`** [taklif]
  (`accounts/AFFILIATE/42/entries`, `accounts/ELCHI/-/entries`). Bo‘sh segment marshrutni buzadi, `-` esa hech
  qachon haqiqiy ID emas. JSON da tizim hisobining `ownerId` si `null`.
- `verification` — **jonli MOL-1**, butun hisob bo‘yicha (filtrlarsiz), yozuvlar bilan bitta snapshotda:
  Σ HOLD = hold, Σ AVAILABLE = available, Σ REVERSED (ko‘zgu bilan) = 0, Σ hammasi = balans.
  `diff = |hold − holdSum| + |available − availableSum| + |reversedSum|`, `ok = diff == 0`.
- Tartib: yaratilgan vaqt kamayishi, keyin ID (indeks tartibi). OFFSET sahifalash (repo odati).
- Filtrlar: `state`, `journalKind`, `from`/`to` — yozuv yaratilgan Toshkent kuni, chegaralar kiradi [taklif:
  ishlov vaqti — indeks bo‘yicha]. `search` — aniq: buyurtma ID si yoki raqami (buyurtmaning hamma jurnallari —
  yetkazildi, hisob-kitob, qaytarish) yoki faqat WITHDRAWAL_PAID / WHOLESALER_PAID / STORAGE_FEE / EARLY_PAYMENT manbasi (`withdrawal:15`,
  `settlement:7`) — qaytarish so‘rovi ID si buyurtma ID si bilan to‘qnashmaydi. `total` — filtrlangan yozuvlar soni.
- `orderNumber` / `leadId` jurnalda bo‘lmasa — o‘sha buyurtmaning boshqa jurnallaridan (MAX); `L-` raqam
  to‘qib chiqarilmaydi.
- Ko‘zgu yozuv (qaytarish) — asl summaning teskarisi, `reversesEntryId` bilan.
- `feeHoldStatus` — faqat AFFILIATE: `HELD` / `CANCELLED` bo‘lsa HOLD yozuv bo‘shamaydi.
- Hali yozuvi yo‘q ega — 200: nollar, `accountId: null`, bo‘sh sahifa, `verification.ok: true` [taklif].

### Elchi hisobi (`/elchi-account`)

- `awaiting` — «Elchi’dan kutilayotgan»: yetkazilgan, puli to‘liq kelmagan, qaytarilmagan posilkalar qoldig‘i
  (kutilgan − o‘tkazilgan), **hamma yoshda**. Hisob sverka (BE-46/FE-19) bilan bir xil mashinadan:
  `boardSql` + `lateCandidatesSql(today, anyAge = true)` (yangi parametr; default chiqishi bayt-bayt o‘zgarmagan).
- Yosh — bugun (Toshkent) − yakunlangan kun (ORDER_DELIVERED `occurred_at`, Toshkent sanasi; Q7). Guruhlar
  **0–2 / 3–7 / 8+ kun** [taklif] — kartadagi «7+» 3–7 bilan ustma-ust tushadi. `D3_7.minDays = LATE_AFTER_DAYS + 1`,
  shuning uchun `late = D3_7 + D8_PLUS` aynan `GET /admin/finance/reconciliation/late` ga teng.
  Kelajak vaqti (soat farqi) — 0 kun, D0_2.
- `notYetDue` — bugun yakunlangan, Elchi qatori hali yo‘q (sverka kuni — ertaga).
- `ledger` — ko‘prik (qabul mezoni 2): ledger tomoni `expected = −COD_CLEARING.hold − ELCHI HIDDEN_DELIVERY HOLD`
  sverka qismlari bilan solishtiriladi: `outstanding` (= `awaiting.amount`) + `partialPaid` + ochiq `mismatch` +
  `resolved` + `other`. **`unexplained` doim 0 bo‘lishi kerak** — 0 emas bo‘lsa kesh siljigan yoki taxtada anomaliya.
  Ochiq farq (MISMATCH) va hal qilinganlar HOLD da qoladi — yopish pul harakati emas.
- `balance` — ELCHI hisobi va qatorlari (`HIDDEN_DELIVERY`, `REFUSAL_FEE`, `ELCHI_KEPT` × holat, buyurtmalar
  soni — alohida jurnallar). `+` — platforma Elchi’ga qarz (yashirin yetkazish, rad to‘lovi — Elchi hali ushlamagan).
- `transfers` — o‘tkazma kunlari (`reconciliation/days` bilan bir xil `daysIn`), yangisi birinchi: `from..to`,
  default oxirgi 30 kun [taklif], ≤ 366 kun.
- `/elchi-account/parcels` [taklif] — `awaiting` posilkalari (qoldiq > 0), eskisi birinchi; holat NOT_REPORTED /
  PENDING / PARTIAL; `sverkaDay` — sverkadagi kun (havola), `lateDays` — sverkadagi kechikish. Alohida yo‘l: sahifa
  almashganda jami qayta hisoblanmaydi.

### 78-savol: Elchi tarifidagi ortiqcha 1 000 so‘m (`/elchi-account/tariff-gaps`) — **ochiq, qaror yo‘q**

Kodda tekshirildi: farq **hech qaysi hisobga yozilmaydi**.

- Katalog va checkout yashirin yetkazishni `hiddenPriceAdd` bilan yaxlitlaydi (`ceil(hidden / 0.9415)` 1 000 ga):
  PARTIAL misolida `split.hiddenDelivery` = 11 000, ledger ELCHI ga +11 000 yozadi.
- Elchi tovar pulidan faqat `tarif − ko‘rinadigan yetkazish` = 40 000 − 30 000 = 10 000 ushlaydi.
- Natija: `remittance_item.diff = +1 000`, holati MATCHED (`olingan ≥ kutilgan`); `ELCHI_SETTLEMENT` faqat ledgerdagi
  yashirin summani ko‘chiradi, kelgan naqd pul jurnalga yozilmaydi — 1 000 hech qayerda yo‘q.
- Farq miqdor bilan o‘sadi (2 dona — 12 000), FREE rejimida 3 000. FE-19 ega savoli 1 bilan bir xil.

Yo‘l faqat ko‘rsatadi: `ledgerHidden`, `codAmount`, `elchiTariff`, `visibleDelivery`, `elchiKeptFromGoods`,
`projectedGap` (ochiq — taxminiy), `actualGap` (MATCHED — olingan − kutilgan), `gap`. `summary.projectionMismatchCount`
— MATCHED da haqiqiy farq taxminiydan farqli («olingan ≥ kutilgan» qoidasi kamomadni yashiradi). Tarif yoki
buyurtma fakti yo‘q — `gap: null` (`unknownCount`). Ledger yozuvlari o‘zgarmaydi; qayerga yozish — ega qarori.

## Tezlik va xatolar

- Har o‘qish moliyada bitta REPEATABLE READ tranzaksiya, JIT o‘chiq, jami 8 s muddat (sverkadagi `readWithTimeout`).
  Oshsa 503 `RECONCILIATION_TIMEOUT`:
  - `/accounts`, `/entries` — «Hisoblar so‘rovi juda uzoq davom etdi — birozdan so‘ng qayta urinib ko‘ring»;
  - `/elchi-account/parcels` — «Sverka so‘rovi juda uzoq davom etdi — birozdan so‘ng qayta urinib ko‘ring»;
  - `/elchi-account`, `/tariff-gaps` — «… — davrni qisqartirib qayta urinib ko‘ring».
- Katta hajmda lokal o‘lchandi (~134 ming yetkazilgan buyurtma, 200 ming jurnal, 960 ming yozuv, 128 ming sverka
  qatori, 350 ega hisobi; 667 MB baza). Mediana 3 marta isitilgandan keyin, qavsda — birinchi (sovuq) chaqiruv:

  | So‘rov | Mediana | Sovuq |
  |---|---|---|
  | `/accounts` | 0,04 s | 0,6 s |
  | `/accounts?type=AFFILIATE` (+ `ownerId`) | 0,05 s | 0,05 s |
  | `/entries` PLATFORM_SERVICE, 1- va 500-sahifa | 0,06–0,07 s | 0,4 s |
  | `/entries` qidiruv (raqam / ID) | 0,08–0,10 s | 0,2 s |
  | `/entries` `journalKind` = ORDER_REFUSED / ORDER_REVERSAL | 0,3–0,4 s | 0,6 s |
  | `/elchi-account`, 30 kun (default) | 1,5 s | 2,5 s |
  | `/elchi-account`, 366 kun | 3,3 s | 5,7 s |
  | `/elchi-account/parcels` (guruh bilan / hammasi) | 0,9–1,9 s | 1,3–1,5 s |
  | `/tariff-gaps`, 30 kun / 366 kun | 0,1 s / 1,3 s | 0,15 s / 2,3 s |
  | `/reconciliation/late` (solishtirish uchun) | 1,2 s | 0,9 s |

  Hammasi 8 s ichida. Eng og‘iri — `/elchi-account` 366 kunlik davr bilan (sovuq 5,7 s): nomzodlar `/late` kabi
  hamma yetkazilganlarni ko‘radi. Hajm o‘ssa — qisman COD indeksi yoki `(account_id, state) INCLUDE (amount)`
  indeksi (migratsiya) taklif qilinadi; hozir kerak emas.
- RabbitMQ navbatdagi vaqt 8 s ga kirmaydi (gateway 10 s), BE-25 dagi kabi.

## Frontend uchun

- FE `/finance/accounts` hozir faqat FINANCE ga ochiq — SUPERADMIN qo‘shilishi kerak (backend ikkalasiga ruxsat
  beradi). ADMIN ga 403.
- Kechki tekshiruv 03:00 holatini ko‘rsatadi: kun davomidagi yozuvlar farq emas. `check.finishedAt` va `stale` ni
  ko‘rsating.
- Guruh kodlari URL uchun xavfsiz: `D0_2`, `D3_7`, `D8_PLUS` (`8+` URL da `"8 "` bo‘lib qoladi).

## Ma’lum cheklovlar (o‘zgartirilmadi, ega savoliga qarang)

- **Hisob-kitobdan keyin qaytarish:** `recordReturn` `ELCHI_SETTLEMENT` ni bekor qilmaydi — ELCHI available −yashirin,
  COD_CLEARING +yashirin bo‘lib qoladi; juftsiz ELCHI_KEPT qatori sifatida ko‘rinadi.
- **Lid haqi HELD/CANCELLED:** AFFILIATE qatorlari HOLD da qoladi (balki abadiy) — TC2 «AVAILABLE ga o‘tdi» ular
  uchun bajarilmaydi; `feeHeld` / `feeHoldStatus` da ko‘rinadi. Global Σ hold ≠ 0, faqat balans 0.
- **Rad etilganlar:** ELCHI REFUSAL_FEE HOLD Elchi to‘lovni ushlaguncha qoladi (Q3); `balance.lines` da, `awaiting` da
  emas (`/late` bilan mos).
- **SITE buyurtmalari:** sotuvchi haqi PLATFORM_SERVICE ga tushadi — hisoblar `journal.affiliate_id` bo‘yicha
  bog‘lanmaydi.
- **Buyurtma fakti yo‘q** (eski buyurtmalar): `projectedGap`, `system*`, `productName`, `shipmentId` — null; pul
  jurnallardan, ta’sir qilmaydi.

## Testlar

- `apps/finance-service/src/ledger/be62-accounts.integration.spec.ts` (haqiqiy Postgres,
  `FINANCE_TEST_DATABASE_URL`): TC1 (QA-01: optovik 140 000, sotuvchi 65 000, call-markaz 12 000, platforma 34 000 —
  HOLD), TC2 (Elchi o‘tkazmasidan keyin AVAILABLE), TC3/MOL-1 (har hisob: kesh = Σ yozuvlar, sahifalar yig‘indisi =
  balans, jami 0; kesh siljishi kechki va jonli tekshiruvda), TC4 (3 kunlik posilka D3_7, Toshkent yarim tuni),
  Elchi ko‘prigi (`unexplained` 0, `late` = `/late`), Q78 farqlari, 400, bitta snapshot, 8 s muddat.
- `finance-accounts.spec.ts`, `elchi-age-buckets.spec.ts`, `libs/common/src/dto/finance-accounts.dto.spec.ts` —
  sof funksiyalar va DTO validatsiyasi.
- `apps/api-gateway/src/admin/admin-finance-accounts.controller.spec.ts` — TC5 (haqiqiy RolesGuard va HTTP: ADMIN,
  AFFILIATE, WAREHOUSE — 403 har 5 yo‘lda, SUPERADMIN/FINANCE — 200), 400 matnlari, 503. `route-roles.spec.ts` —
  FINANCE ro‘yxati va snapshot.

## Ega savollari

1. **Q78:** Elchi tarifidagi farq (1 000 so‘m/posilka, 2 dona — 12 000, FREE — 3 000) qaysi hisobga yozilsin —
   PLATFORM_SERVICE, ELCHI yoki yangi qator? *BE-54 dan beri TZ 2.5-7 bo‘yicha PLATFORM_SERVICE ga `DELIVERY_ROUNDING`
   qatori bilan yoziladi (`docs/BE-54-YETKAZISH-YAXLITLASH.md`); ega javobi hali kutilmoqda.* `olingan ≥ kutilgan = MATCHED` qoidasi «COD − tarif» dan kam to‘lovni
   ham belgilashi kerakmi (`projectionMismatchCount`)? BE-62 ikkalasini faqat ko‘rsatadi.
2. **Hisob-kitobdan keyin qaytarish:** ORDER_REVERSAL `ELCHI_SETTLEMENT` ni ham bekor qilsinmi yoki Elchi qaytaradimi?
3. **CANCELLED lid haqi:** HOLD AFFILIATE qatorlari platformaga o‘tsinmi yoki HOLD da qolsinmi?
4. **Ushlanmagan rad to‘lovlari (Q3):** ELCHI HOLD da qancha tursin?
5. **Yosh guruhlari** 0–2 / 3–7 / 8+ (kartadagi «7+» ustma-ust); yosh checkout yakunlangan vaqtidan (Q7); dam olish
   kunlari hisobga olinmaydi (Q4).
6. **COD_CLEARING:** moliyaga (`technical` sifatida) ko‘rsatilsinmi, nomi tasdiqlansin.
7. **Defaultlar:** `-` belgisi, egalar tartibi (balans kamayishi), o‘tkazmalar va Q78 oynasi 30 kun, yozuvlar kun
   filtri ishlov vaqti bo‘yicha, `stale` 26 soat.
