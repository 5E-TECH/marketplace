# BE-25 (FE-07): sotuvchi «Balans va pul yechish» — harakatlar, xato kodlari, rad vaqti, kvitansiya, «Tekshiruvda»

FE-07 taklifi (`Marketplace-FrontEnd`: `docs/api-taklif/fe-07-sotuvchi-balans.md`) §2–§5 va §7. Frontend bu yo‘llarni
mock bilan ishlatyapti (`src/mocks/handlers/sellerFinance.ts`), iste’molchi — `src/features/sellerFinance/*`,
`contract/pending-endpoints.json`; maydon nomlari va javob shakli shu kodga moslangan. `[taklif]` — ega tasdiqlashi
kerak bo‘lgan qaror (Uzum Market’ga yaqin variant tanlandi). Asos: BE-23 (pul yechish), BE-35 (`fee_hold`), FE-19
(`order_fact.product_name`), EQ-05 (to‘lovchi rekvizitlari).

**Qamrovda yo‘q:** §6 provayderdan qaytish (bor), pul hisoblash formulalari (o‘zgarmadi — faqat o‘qish).

## Model

Migratsiya: finance `1800000010407-balance-movements` (`BalanceMovements1800000010407`), `database.ts` ro‘yxati oxirida.
Faqat indekslar — jadval va ustun o‘zgarmadi, backfill yo‘q.

| Indeks | Nima uchun |
|---|---|
| `idx_finance_entry_affiliate_movement` `ledger_entry (account_id, journal_id) INCLUDE (state, line_kind, reverses_entry_id) WHERE line_kind IN ('AFFILIATE_FEE','AFFILIATE_MARKUP','WITHDRAWAL')` | §2 ro‘yxatning kalitlari — sotuvchi hisobi yozuvlari jurnal bo‘yicha, jadvalga qaytmasdan (index-only) |
| `idx_finance_entry_affiliate_reversal` `ledger_entry (account_id, journal_id) WHERE reverses_entry_id IS NOT NULL AND line_kind IN ('AFFILIATE_FEE','AFFILIATE_MARKUP')` | §7 «qaytarilganlar soni» |
| `idx_finance_fee_hold_affiliate` `fee_hold (affiliate_id, status)` | §7 «Tekshiruvda» |

`SET LOCAL lock_timeout = '5s'` — `ledger_entry` band bo‘lsa migratsiya uzoq kutmaydi, xato bilan to‘xtaydi (qayta
ishga tushiriladi). Indeks oddiy `CREATE INDEX` (yozish qisqa vaqtga to‘xtaydi; jadval juda katta bo‘lsa — oynada).

## Yo‘llar va maydonlar (FE uchun)

Hammasi faqat `AFFILIATE`; sotuvchi ID si tokendan. Javob umumiy qobiqda (`{statusCode, message, data}`).

| Yo‘l | Javob (`data`) | Izoh |
|---|---|---|
| `GET /affiliate/balance/movements?page&limit&state&streamCode&from&to` | `BalanceMovementPageDto` `{items: BalanceMovementDto[], total, page, limit, totalPages}` | §2. Yangisi birinchi (`at` kamayishi, teng bo‘lsa `id`). `page` ≥ 1 (sukut 1), `limit` ≥ 1 (sukut 10, 100 dan kattasi 100 ga tushiriladi — javobdagi `limit`). `state`: `HOLD`, `AVAILABLE`, `REVERSED`, `REVIEW`, `CANCELLED`; boshqa qiymat (`PAID` ham) — 400 `VALIDATION_ERROR`. `from`/`to` — `YYYY-MM-DD`, `at` ning Toshkent kuni, ikkala chet ham kiradi; noto‘g‘ri sana yoki `from > to` — 400. `streamCode` — o‘z sahifasi (o‘chirilgani ham); boshqa sotuvchiniki yoki yo‘q — bo‘sh ro‘yxat (200) |
| `POST /affiliate/withdrawals` | o‘zgarmagan | §3. Qoida xatolari endi alohida `errorCode` bilan (pastda). Matnlar o‘zgarmadi — eski FE (matn bo‘yicha) ishlayveradi |
| `GET /affiliate/withdrawals`, `POST /affiliate/withdrawals` (va admin ro‘yxati) | `WithdrawalDto` + `rejectedAt`, `rejectedBy` | §4. `REJECTED` da rad etilgan vaqt va moliya xodimi ID si (`paidAt`/`paidBy` kabi); boshqa holatda `null` |
| `GET /affiliate/withdrawals/{id}/receipt` | `application/pdf`, `Content-Disposition: attachment; filename="kvitansiya_<id>.pdf"` | §5. Faqat o‘z `PAID` so‘rovi. Boshqa holat (`REQUESTED`, `APPROVED`, `PAYING`, `REJECTED`, `FAILED`), boshqa sotuvchiniki, yo‘q yoki noto‘g‘ri ID — bir xil 404 «Kvitansiya topilmadi» (FE «Kvitansiya hali tayyor emas») |
| `GET /affiliate/balance` | `AffiliateBalanceDto` + `review`, `reviewLeads`, `returnedOrders` | §7, pastda |

### `BalanceMovementDto` (§2)

Bitta harakat — ledgerdagi bitta jurnal (sotuvchi hisobi yozuvlari yig‘indisi). `id` — jurnal ID si.

| `kind` | Qachon | `state` | `amount` | To‘ldiriladigan maydonlar |
|---|---|---|---|---|
| `FEE` | Yetkazilgan buyurtma haqi (`ORDER_DELIVERED`) | `HOLD`, `AVAILABLE`, `REVIEW` (BE-35 tekshiruvda), yoki `REVERSED` (keyin qaytarilgan) | + asosiy haq + ustama ulushi | `leadId` (`L-<lid ID>`), `streamCode`, `productName`, `baseFee`, `markup` (ustama yo‘q — 0), `pagePrice`, `approvedPrice`, `releasedAt` (HOLD da null), `reason` (REVIEW da) |
| `FEE_CANCELLED` | BE-35 tekshiruvi bekor qilgan haq (`fee_hold` CANCELLED, yozuv HOLD) | `CANCELLED` | + (yozuvdagi summa) | `FEE` dagidek + `reason` |
| `REVERSAL` | Qaytarishdagi teskari yozuv (`ORDER_REVERSAL`) | `REVERSED` | − | `leadId`, `streamCode`, `productName` (asl buyurtmadan), `originalAmount` (asl haq, +), `originalAt` (asl yetkazilgan vaqt) |
| `WITHDRAWAL` | To‘langan pul yechish so‘rovi (`WITHDRAWAL_PAID`) | `PAID` | − so‘ralgan summa | `withdrawalId`, `cardMask` (qo‘lda to‘langan — null), `taxAmount`, `netAmount`; lid/sahifa/tovar — null |

`at` — yetkazilgan (haq), qaytarilgan (teskari yozuv) yoki to‘langan (yechish) vaqt. `pagePrice` — buyurtma bo‘yicha
sahifa narxi (jurnal `gross_amount`), `approvedPrice = pagePrice − ustama` (ustama — sotuvchi + platforma ulushi).
`productName` — buyurtmaning birinchi tovari, bir nechta qator bo‘lsa « +N» (FE-19 `order_fact`; eski buyurtmada
yo‘q bo‘lsa katalogdan, o‘chirilgan tovar ham). Sahifa kodi va katalog nomi gateway da bitta so‘rov bilan to‘ldiriladi
(3 s); lead yoki katalog javob bermasa — `null`, ro‘yxat baribir chiqadi.

Tengliklar: `Σ AVAILABLE + Σ PAID = balance.available`, `Σ (HOLD + REVIEW + CANCELLED) = balance.hold`, teskari
yozilgan haq va uning teskari yozuvi (ikkalasi `REVERSED`) yig‘indisi 0.

### §3 xato kodlari

| `errorCode` | Matn (o‘zgarmagan) |
|---|---|
| `WITHDRAWAL_BELOW_MIN` | «Eng kam so‘rov — … so‘m» |
| `WITHDRAWAL_NOT_SELF_EMPLOYED` | «O‘zini o‘zi band qilganlik maqomi tasdiqlanmagan …» |
| `WITHDRAWAL_DAILY_LIMIT` | «Bugun so‘rov yuborilgan: kuniga bitta so‘rov» (bir vaqtda kelgan ikki so‘rovning ikkinchisi ham) |
| `WITHDRAWAL_OVER_AVAILABLE` | «Yechish mumkin bo‘lgan summa … — so‘ralgani …» |

HTTP 400 o‘zgarmagan. «amount: butun so‘m bo‘lishi kerak» — avvalgidek `VALIDATION_ERROR` (FE `INVALID_AMOUNT` ni
matndan oladi). Blok sababi (`blockReason`, karta talabi va h.k.) — avvalgidek `BUSINESS_RULE_VIOLATION`.

### §7 `AffiliateBalanceDto` ga qo‘shilgan

| Maydon | Ma’no |
|---|---|
| `review` | «Tekshiruvda»: BE-35 tekshiruvidagi (`fee_hold` HELD) haq yozuvlari summasi. `hold` ning bir qismi (`review ≤ hold`) [taklif] |
| `reviewLeads` | Shu tekshiruvdagi lidlar soni |
| `returnedOrders` | «N tasi qaytarildi»: haqi teskari yozilgan (qaytarilgan) buyurtmalar soni, butun davr [taklif — nom va davr] |

«Bloklangan hisob» — qo‘shilmadi (ochiq savol 1).

RPC (gateway → finance): `finance.affiliate.movements`, `finance.withdrawal.receipt`; gateway → lead:
`lead.stream.id-by-code` (yangi), `lead.stream.codes` (bor); gateway → catalog: `catalog.display.lookup` (bor). Yangi
RabbitMQ hodisasi yo‘q (`docs/EVENTS.md` o‘zgarmadi). Yangi env yo‘q.

## Tezlik

Ro‘yxat ikki so‘rov: (1) kalitlar — yangi qisman indeks bo‘yicha sotuvchi jurnallari, filtr, `count(*) OVER ()` va
`LIMIT/OFFSET`; (2) sahifadagi ≤ 100 jurnal tafsiloti bitta so‘rovda (PK/indeks bo‘yicha LATERAL) — N+1 yo‘q. Lokal
o‘lchov (postgres 16, bitta sotuvchida 100 000 harakat, jami 200 000 jurnal): 1-sahifa ~150 ms, 500-sahifa (100 talik)
~150 ms, `state=HOLD` ~100 ms, sahifa + 30 kun ~35 ms, kichik sotuvchi ~35 ms, `GET /affiliate/balance` ~5 ms.

## Qarorlar [taklif]

1. **Qaytarilgan buyurtmaning asl haqi ham `REVERSED`** (mockda `AVAILABLE`): ledgerda asl yozuv REVERSED ga o‘tadi;
   aks holda «Mavjud» filtri hamyondagi summadan ko‘p ko‘rsatardi. Asl haq va teskari yozuv yonma-yon, yig‘indisi 0.
2. **`PAID` filtrda yo‘q** (taklifdagi ro‘yxat) — pul yechishlar o‘z tabida (`GET /affiliate/withdrawals?status=PAID`).
3. **`leadId` = `L-<lid ID>`** — «Lidlar» sahifasidagi ID bilan bir xil (alohida buyurtma raqami sotuvchiga ko‘rinmaydi).
4. **`pagePrice`/`approvedPrice` — buyurtma bo‘yicha jami** (soni × narx), dona narxi emas: ustama hisobi
   `pagePrice − approvedPrice` aynan sotuvchi + platforma ustamasiga teng chiqadi.
5. **`limit` 100 dan katta bo‘lsa 100** (400 emas) — ro‘yxat yo‘llaridagi odatiy cheklov; javobdagi `limit` haqiqiysi.
6. **Begona yoki yo‘q `streamCode` — bo‘sh ro‘yxat**, 404/400 emas (sahifa borligi oshkor bo‘lmaydi; FE filtr
   sifatida ishlatadi). O‘chirilgan sahifa kodi ishlaydi — eski haq yozuvlari unga bog‘langan.
7. **`streamCode` filtrida pul yechishlar chiqmaydi** — ular sahifaga bog‘lanmagan.
8. **Tekshiruv sababi (`reason`) sotuvchiga ko‘rinadi** — BE-35 bildirishnomalari sababni allaqachon sotuvchiga
   yuboradi; faqat `REVIEW`/`CANCELLED` da.
9. **`rejectedBy` — xodim ID si** (`paidBy` kabi), ism emas; FE «moliya bo‘limi» deb yozadi.
10. **Kvitansiya har safar qayta yasaladi** (fayl saqlanmaydi): summa, vaqt va karta niqobi so‘rovdan, to‘lovchi
    (platforma nomi, STIR) — to‘lov kunidagi EQ-05 sozlamasidan, qabul qiluvchi — tasdiqlangan o‘zini o‘zi band
    qilganlik arizasidagi ism va JShShIR oxirgi 4 raqami. To‘liq karta raqami va JShShIR yozilmaydi. A5, bitta bet.
11. **Kvitansiya 404 lari bir xil** — begona so‘rov borligi oshkor bo‘lmaydi.

## Test serverda qo‘lda tekshirish

`API=https://<test-server>/api/v1`. Sotuvchi test hisobi (SMS kod bilan): o‘zini o‘zi band qilganligi tasdiqlangan,
kamida bitta yetkazilgan va bitta qaytarilgan buyurtmasi bor; moliya xodimi hisobi.

1. `GET $API/affiliate/balance/movements` → `items` yangisi birinchi; haq `FEE`, qaytarilgani — `FEE`/`REVERSED` va
   `REVERSAL` (−), to‘langan yechish — `WITHDRAWAL`/`PAID` (−, `taxAmount`, `netAmount`). `streamCode`, `productName`
   to‘lgan.
2. `?state=HOLD`, `?state=AVAILABLE`, `?state=REVERSED` — faqat shu holat; `?state=PAID` va `?state=foo` → 400
   `VALIDATION_ERROR`. `?from=2027-01-14&to=2027-01-14` — shu Toshkent kuni (00:00–23:59, +05). `?from=2027-02-01&to=2027-01-01` → 400.
3. `?streamCode=<o‘z kodi>` — faqat shu sahifa; boshqa sotuvchining kodi → `items: []`, `total: 0`.
4. `?limit=3&page=2`, `?limit=500` → javobda `limit: 100`.
5. Hamyon bilan solishtirish: `GET $API/affiliate/balance` — `available = Σ AVAILABLE + Σ PAID`, `hold = Σ (HOLD + REVIEW + CANCELLED)`;
   `returnedOrders` — qaytarilgan buyurtmalar soni; firibgarlik tekshiruvidagi lid bo‘lsa `review > 0`, `reviewLeads ≥ 1`.
6. `POST $API/affiliate/withdrawals {"amount": 1}` → 400, `errorCode: "WITHDRAWAL_BELOW_MIN"`, matn o‘zgarmagan.
   Mavjuddan ko‘p → `WITHDRAWAL_OVER_AVAILABLE`; o‘sha kuni ikkinchi so‘rov → `WITHDRAWAL_DAILY_LIMIT`; maqomi
   tasdiqlanmagan sotuvchi → `WITHDRAWAL_NOT_SELF_EMPLOYED`.
7. Moliya so‘rovni rad etsin (`POST /admin/withdrawals/{id}/reject`) → sotuvchi `GET $API/affiliate/withdrawals` da
   `rejectedAt` (vaqt), `rejectedBy` (xodim ID si).
8. To‘langan so‘rov: `GET $API/affiliate/withdrawals/{id}/receipt` → PDF yuklanadi (`kvitansiya_<id>.pdf`): to‘lovchi,
   qabul qiluvchi (ism, JShShIR ****1234), so‘ralgan summa, soliq 1%, kartaga o‘tgani. Rad etilgan / ochiq so‘rov,
   boshqa sotuvchining so‘rovi → 404.
9. Admin yoki boshqa rol tokeni bilan ikkala yangi yo‘l → 403.

## Deploy tartibi

1. finance migratsiyasi (`node scripts/migrate.mjs run finance-service` yoki `migrationsRun`) — faqat indekslar, eski
   kod bilan mos.
2. **finance-service** (yangi RPC lar, `errorCode`, `rejectedAt`, `review` maydonlari — eski gateway ortiqcha
   maydonlarni o‘tkazib yuboradi).
3. **lead-service** (`lead.stream.id-by-code`).
4. **api-gateway**. Teskarisida yangi gateway yangi RPC larni eski servisga yuboradi — faqat yangi yo‘llar 5xx/504
   beradi (FE 404 bo‘lmagani uchun «hali ulanmagan» o‘rniga xato ko‘rsatadi); eski yo‘llar ishlayveradi.

Yangi env yo‘q. Orqaga qaytarish: kod — oldingi versiya; migratsiya `revert` indekslarni o‘chiradi (ma’lumot
yo‘qolmaydi).

## Ochiq savollar (ega uchun)

1. **«Bloklangan hisob»** — bloklangan sotuvchi tokeni hamma yopiq yo‘lda 401 oladi (BE-05 `authVersion`), shu
   sababli `GET /affiliate/balance` ga u hech qachon yetib bormaydi va `blockReason: BLOCKED` ni ko‘rsatib bo‘lmaydi.
   Bu holat kerak bo‘lsa — kirish sahifasida (identity) ko‘rsatish kerak; balans API sida qo‘shilmadi.
2. **Bekor qilingan haq (`FEE_CANCELLED`) «Ushlab turilgan» da qoladi** — BE-35 ning mavjud savoli: ledgerda yozuv
   HOLD da turadi (teskari yozuv yo‘q). Ega qaror qilsa — teskari yozuv bilan hamyondan chiqariladi (pul hisobi
   o‘zgaradi, bu taklif qamrovida emas).
3. **`returnedOrders` davri** — butun davr. Dizayndagi «jami ostidagi izoh» FE «Jami» davri bilan (`from=2026-01-01`)
   bir xil; boshqa davr kerak bo‘lsa — `from/to` parametri qo‘shiladi.
4. **FE uchun:** mock va tiplarni yangilash — `rejectedAt`/`rejectedBy`, `review`/`reviewLeads`/`returnedOrders`,
   §3 kodlari (FE allaqachon `errorCode` ni birinchi tekshiradi), asl haq qaytarilganda `REVERSED` (qaror 1).
