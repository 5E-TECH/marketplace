# BE-123 — Darvozalar kuzatuvi API si (TZ 10-bo‘lim)

Trello: https://trello.com/c/lqjZd5Jq · TZ 10-bo‘lim (01:511, :520, :521) · Bog‘liqlik: BE-46, BE-56.
Ega qarori 2026-12-22 (https://trello.com/c/Y1uRhzgd, 2-savol): EQ-21 kutilmaydi — mezonlar TZ 10-bo‘limidagidek;
xarajat kiritilmaguncha (EQ-21) «hissa» va «foyda» — «ma’lumot yo‘q».

## API

`GET /admin/metrics/gates?weeks=8&to=YYYY-MM-DD` — faqat **SUPERADMIN**.

- `weeks` — 1..26, sukutda 8 [taklif]. Haftalar — to‘liq Dush–Yak (Toshkent), eskidan yangiga.
- `to` — oxirgi hafta shu kundan kech tugamaydi; sukutda va kelajak sanada — kecha (joriy, tugamagan hafta kirmaydi).
- Javob: `weeks[]` va `gates[]` (A, B). Har darvoza: `consecutiveWeeks`, `requiredWeeks` (4), `passed`, `missingData`
  (oxirgi haftada «ma’lumot yo‘q» mezonlar), `criteria[]`. Har mezon: `key`, `metric`, `operator`, `threshold`,
  `unit`, oxirgi hafta `value` va `status` (`MET` / `NOT_MET` / `NO_DATA`), `consecutiveWeeks`, `history[]`.

Yo‘l: gateway `AdminGatesController` → RMQ `lead.stats.gates` → lead-service `GateStatsService`.

## Mezonlar (kodda bitta joyda: `apps/lead-service/src/gate-criteria.ts`)

| Kalit | Darvoza | Ko‘rsatkich | Shart |
|---|---|---|---|
| `A_SALES_PER_DAY` | A | Sotuv/kun (haftalik o‘rtacha) | ≥ 300 |
| `A_APPROVE_RATE` | A | Tasdiq % | ≥ 45 |
| `A_SALE_RATE` | A | Sotilish % | ≥ 70 |
| `A_CONTRIBUTION` | A | Hissa | > 0 — hozir `NO_DATA` (EQ-21) |
| `A_ACTIVE_AFFILIATES` | A | Faol sotuvchilar ulushi (4 haftadan keyin) | ≥ 40% |
| `B_SALES_PER_DAY` | B | Sotuv/kun | ≥ 2 500 |
| `B_SALE_RATE` | B | Sotilish % | ≥ 74 |
| `B_FIRST_CALL` | B | Birinchi qo‘ng‘iroq, median | ≤ 5 daq |
| `B_REPEAT_PURCHASE` | B | Takroriy xarid ulushi | ≥ 10% |
| `B_OPERATING_PROFIT` | B | Oylik operatsion foyda | > 0 — hozir `NO_DATA` (EQ-21) |

Eslatma: qiymatlar karta matnidan (TZ 10 ko‘chirmasi) olindi — repo’dagi `docs/archive/TZ.md` 10-bo‘limi «Non-funksional
talablar», «01:511» manbasi repo’da yo‘q. B dagi «≥ 74%» — sotilish foizi (TZ 01:521 «Sotilish ≥ 74%»; QA 2026-12-26 tuzatishi,
avval xato bilan tasdiq % edi).

## Ta’riflar (koddagi hisob)

BE-46 kodi qayta ishlatiladi: har hafta uchun `PlatformStatsService.platform({ from, to, groupBy: DAY, income: 'skip' })`
jami qatori (takror yozilmagan).

- **Sotuv/kun** — BE-46 `delivered` (mijoz olgan buyurtmalar, yetkazilgan kunida) / 7, 1 kasr.
- **Tasdiq %** — BE-46 `approveRate`: haftada tasdiqlangan (tasdiq kunida) / haftada kelgan yaroqli lidlar (yaroqsiz,
  dublikat va tekshiruvdagi emas), butun % (BE-28 bilan bir xil).
- **Sotilish %** — BE-46 `saleRate`: olgan / (olgan + rad), hodisa kunida, butun %.
- **Birinchi qo‘ng‘iroq** — BE-46 `firstCallMedianMinutes`: haftada kelgan lid → birinchi urinishgacha, median, daqiqa.
  Urinish yo‘q bo‘lsa — `null` → `NO_DATA`.
- **Faol sotuvchilar ulushi** — [taklif] maxraj: birinchi oqimi (stream) hafta oxiridan kamida 28 kun oldin yaratilgan
  sotuvchilar («4 haftadan keyin»); surat: ulardan haftada kamida bitta lid kelganlari (BE-87 «faol» = lidi bor).
  Maxraj 0 — `NO_DATA`. Bloklangan sotuvchilar ajratilmaydi (identity ma’lumoti lead-service da yo‘q).
- **Takroriy xarid ulushi** — [taklif; yakuniy ta’rif EQ-21 da, TC3 ochiq] haftada yetkazilgan buyurtmalardan shu
  telefon raqami (`phone_e164`) ilgari ham yetkazilgan buyurtma olganlari, butun %. Ilgari rad etgan/olmagan lid
  sanalmaydi; bir hafta ichidagi ikkinchi xarid takroriy. Yetkazilgan yo‘q — `NO_DATA`.
- **Hissa** va **oylik operatsion foyda** — xarajat kiritilmaguncha `null`, `NO_DATA` (ega qarori). BE-46 dagi
  `contributionPerSale` (platforma ulushi / sotuv) xarajatsiz bo‘lgani uchun hissa sifatida ishlatilmadi.

## Ketma-ketlik qoidalari [taklif]

- Mezon: oxirgi haftadan orqaga `MET` +1, `NOT_MET` — to‘xtaydi, `NO_DATA` — sanalmaydi va **buzmaydi**.
- Darvoza haftasi: biror mezon `NOT_MET` → `NOT_MET`; aks holda kamida bitta `MET` → `MET`; hammasi `NO_DATA` → `NO_DATA`.
  Shunda hissa/foyda «ma’lumot yo‘q» bo‘lsa ham A/B ketma-ketligi qolgan mezonlar bo‘yicha sanaladi (TC1: «4 hafta»).
- `passed` = ketma-ket ≥ 4 **va** oxirgi haftada `missingData` bo‘sh — ya’ni EQ-21 gacha darvoza «o‘tildi» deb
  belgilanmaydi (ma’lumot yo‘q — bajarildi ham emas).
- Ketma-ketlik so‘ralgan `weeks` oynasi ichida sanaladi (8 haftalik oynada ko‘pi bilan 8).
- Gateway RPC muddati 30 s (umumiy 10 s o‘rniga): 26 hafta = 26 × BE-46 jami hisobi.

## Testlar

- `apps/lead-service/src/gate-stats.service.spec.ts` — qabul mezoni 1, TC1, TC2, chegaralar, NO_DATA qoidasi.
- `apps/lead-service/src/gate-stats.integration.spec.ts` (PostgreSQL, BE-46 bilan haqiqiy) — TC1 (4 × 2 170 sotuv),
  TC2 (3-hafta 44%), takroriy xarid va faol sotuvchilar ta’riflari.
- `apps/api-gateway/src/metrics/admin-gates.controller.spec.ts` — SUPERADMIN, RPC uzatish.

## EQ-21 dan keyin qoladigan ish

1. Xarajat ma’lumoti manbai (finance) paydo bo‘lgach — `contribution` (haftalik hissa) va `operatingProfit` (oylik
   operatsion foyda; haftaga qaysi oy qo‘llanishi — hafta tugagan oy [taklif]) ni `GateStatsService.week` ga ulash.
2. Takroriy xarid ta’rifini EQ-21 dagi yakuniy ta’rif bilan solishtirish (TC3) va kerak bo‘lsa SQL ni almashtirish.
3. Faol sotuvchi ta’rifini tasdiqlash (lid yoki sotuv; bloklanganlarni chiqarish).
