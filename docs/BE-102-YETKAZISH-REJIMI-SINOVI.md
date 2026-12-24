# BE-102: yetkazish rejimi A/B sinovi va statistik hisobot (TZ 2.4, NRX-11)

Trello: [BE-102] Yetkazish rejimi A/B testi va statistik hisobot (NRX-11). Admin bitta mahsulot uchun ikki yetkazish
rejimini (`SEPARATE` / `PARTIAL` / `FREE`) belgilangan muddatga solishtiradi: mahsulotning faol sotuvchi sahifalari ikki
guruhga teng bo‘linadi, har guruh o‘z rejimida narx va yetkazishni ko‘rsatadi, hisobot tasdiq %, sotilish % va platforma
natijasini statistik ishonchlilik bilan beradi. `[taklif]` — ega tasdiqlashi kerak bo‘lgan qaror.

## Model (lead-service, migratsiya `1800000010760-delivery-test`, `DeliveryTest1800000010760`)

| Jadval / ustun | Ma’nosi |
|---|---|
| `lead.delivery_test` | `product_id`, `mode_a`, `mode_b` (har xil — CHECK), `starts_at`, `ends_at` (> starts — CHECK), `stopped_at`, `created_by`, `stopped_by` |
| `lead.delivery_test_page` | `test_id` (FK), `stream_id`, `arm` (`A`/`B`); UNIQUE (`test_id`, `stream_id`) |
| `lead.lead.delivery_test_id`, `delivery_test_mode` | lid qabul qilingan paytdagi sinov va rejim muhri |
| `lead.lead.platform_income` | yetkazilganda kutilgan platforma daromadi (`expectedPlatformIncome`, finance `split.ts` PLATFORM_SERVICE qatorlariga mos) |

Bir mahsulotda vaqti kesishadigan ikki sinov bo‘lmaydi (advisory lock + tekshiruv → 409 `DELIVERY_TEST_OVERLAP`).
Holat vaqtdan hisoblanadi: `SCHEDULED` → `RUNNING` → `FINISHED`, yoki `STOPPED` (admin to‘xtatgan; tugagan/to‘xtagan
sinovni qayta to‘xtatish — 409 `DELIVERY_TEST_CLOSED`).

## Sahifalar bo‘linishi

- Yaratishda mahsulotning `ACTIVE` sahifalari id bo‘yicha navbatma-navbat A, B, A, … ga yoziladi.
- Sinov davomida paydo bo‘lgan sahifa birinchi lidda / ko‘rishda kichik guruhga qo‘shiladi (teng bo‘lsa A) — sinov
  qulfi ostida, shuning uchun guruhlar farqi ko‘pi bilan 1 (`balanced`).
- Sahifa guruhi sinov oxirigacha o‘zgarmaydi. Sinov tugasa yoki to‘xtatilsa sahifalar darhol mahsulotning sukut rejimiga
  qaytadi (rejim har so‘rovda joriy vaqtdan aniqlanadi).

## Narx va oqim

- `[taklif]` Sinov rejimida sahifa narxi rejimlar orasidagi `hiddenPriceAdd` farqiga siljiydi (TZ misoli: PARTIAL →
  FREE +32 000, PARTIAL → SEPARATE −11 000); sotuvchi ustamasi o‘zgarmaydi, tasdiq narxi ham shu farqqa siljiydi.
  Narx tasdig‘i (ruxsat) sukut rejim parametrlari bo‘yicha tekshiriladi.
- Landing javobi `price.deliveryMode` — faqat sinovdagi sahifada; sinovsiz javob avvalgidek.
- Lid rejimi `lead.confirmed` hodisasi orqali checkout ga, u yerdan katalog buyurtma narx nusxasiga (`CATALOG_SNAPSHOT`,
  NRX-10) o‘tadi — buyurtma va moliya taqsimoti lid ko‘rgan rejimda hisoblanadi. Upsell mahsulotlari sukut rejimda.
- Operator kartasidagi narx (`OFFER_QUOTE`) ham lid rejimida. Ko‘p tovarli lidda karta, `/quote` va buyurtma katalogga
  bir xil qatorlarni yuboradi (`parcelSnapshotItems`): rejim faqat lidning o‘z tovarida.

## Yo‘llar (ADMIN, SUPERADMIN)

| Yo‘l | Nima |
|---|---|
| `GET /admin/delivery-tests?productId=` | Sinovlar ro‘yxati |
| `POST /admin/delivery-tests` | Yaratish `{productId, modeA, modeB, startsAt, endsAt}` (audit `delivery-test.create`) |
| `GET /admin/delivery-tests/{id}` | Sinov va holati, guruhlardagi sahifalar soni |
| `GET /admin/delivery-tests/{id}/report` | Hisobot |
| `POST /admin/delivery-tests/{id}/stop` | To‘xtatish (200, audit `delivery-test.stop`) |

## Hisobot

Har guruh (`delivery_test_mode` bo‘yicha): `leads` (yaroqli asosiy lidlar), `confirmRate` = tasdiqlangan / lidlar,
`delivered`, `refused`, `saleRate` = yetkazilgan / (yetkazilgan + rad), `platformResult` = yetkazilgan va qaytarilmagan
lidlar `platform_income` yig‘indisi, `platformResultPerLead`.

`comparison` — A − B farqi, 95% oraliq, p-qiymat va hukm:

- `[taklif]` Ulushlar (tasdiq %, sotilish %): ikki proporsiya z-testi (p — birlashgan ulush bilan, oraliq — Wald).
- `[taklif]` Bir lidga platforma natijasi: Welch normal yaqinlashuvi (yig‘indi va kvadratlar yig‘indisidan).
- p < 0.05 → `SIGNIFICANT`, aks holda `INSUFFICIENT` («ma’lumot yetarli emas, sinovni davom ettiring»); kuzatuv yetmasa
  qiymatlar `null`.

## Testlar

- `delivery-test-stats.spec.ts` — statistika (TC2: p ≈ 0.0015 → farq ishonchli; TC3: kam lid → yetarli emas).
- `delivery-test.integration.spec.ts` (PostgreSQL) — TC1 teng bo‘linish va yangi sahifa, tekshiruvlar va 409, lid muhri
  va landing narxi, TC4 to‘xtatish → sukut rejimga qaytish, TC2/TC3 hisobot.
- `catalog pricing.integration.spec.ts` — rejim bo‘yicha narx/taqsimot siljishi va `deliveryModes`.
- `order-commission.spec.ts` — `expectedPlatformIncome` finance `splitDelivered` bilan mos.
- `admin-delivery-tests.controller.spec.ts` — rollar, RPC uzatish, audit, DTO tekshiruvi.
- `route-roles` snapshotiga 5 ta yangi admin yo‘li qo‘shildi (ko‘rib chiqish uchun).

## Ochiq savollar (ega)

1. Narx siljishi modeli (yuqoridagi `[taklif]`) to‘g‘rimi yoki sinovda narx o‘zgarmay faqat yetkazish ko‘rinishi o‘zgarsinmi?
2. Statistik usul va 0.05 chegarasi; minimal lid soni talab qilinadimi?
3. Platforma natijasi — kutilgan daromad (yetkazilganda yoziladi); finance ledger bilan keyingi solishtiruv kerakmi?
4. Landing kesh (ISR) qayta yangilanishi sinov boshlanish/tugash paytida qilinmadi — frontend kesh muddati ichida eski
   rejim ko‘rinishi mumkin (lid baribir to‘g‘ri rejim bilan muhrlanadi).
