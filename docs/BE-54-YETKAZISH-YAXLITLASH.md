# BE-54: Elchi o‘tkazmasidagi yetkazish yaxlitlash qoldig‘i → platforma xizmati

TZ 2.4 (01:101-102), 2.5-7 (01:120). Qisman va bepul rejimda narxga qo‘shimcha (yashirin yetkazish) yaxlitlanadi:
Elchi tarifining mijozga ko‘rinmagan 10 000 i o‘rniga narxga 11 000 qo‘shiladi. Elchi esa faqat o‘z tarifini
ushlaydi, shuning uchun har posilkadan +1 000 so‘m (2 dona — 12 000, FREE — 3 000; BE-62 Q78) ortiqcha keladi.
Ilgari bu pul hech bir hisobga yozilmasdi (COD_CLEARING kelgan puldan 1 000 kam qolardi). Endi 2.5-7 («qoldiq
platforma xizmatiga») bo‘yicha PLATFORM_SERVICE ga alohida qator turi bilan yoziladi.

## Qoida

Elchi «to‘landi» o‘tkazmasi buyurtmani hisob-kitob qilganda (BE-22 `applyRemittance`, holat MATCHED):

```
kutilgan   = sotuv − yashirin yetkazish          (buyurtma qatorlari bo‘yicha, o‘zgarmadi)
o‘tkazma   = min(Elchi o‘tkazgani, yig‘ilgan − Elchi haqi)
qoldiq     = max(0, o‘tkazma − kutilgan)
```

`ELCHI_SETTLEMENT` jurnaliga (ELCHI_KEPT juftidan keyin) ikki qator, holati AVAILABLE:

| Hisob | Qator turi | Summa |
|---|---|---|
| PLATFORM_SERVICE | `DELIVERY_ROUNDING` | +qoldiq |
| COD_CLEARING | `DELIVERY_ROUNDING` | −qoldiq |

Natija: buyurtma bo‘yicha COD_CLEARING = −kelgan pul (kliring + kelgan = 0), ELCHI 0, platforma qatori +qoldiq.
Jurnal `gross_amount` — harakatdagi pul (Σ musbat qatorlar: yashirin yetkazish + qoldiq).

- **Alohida rejim / yaxlitlashsiz** (yig‘ilgan − Elchi haqi = kutilgan) — qoldiq 0, qo‘shimcha yozuv yo‘q (TC2).
- **Takror** (o‘sha yoki yangi eventId, parallel, «yetkazildi» qayta, o‘tkazma «yetkazildi» dan oldin) — bir marta (TC3):
  jurnal (kind, reference_id) unikal, MATCHED dan keyingi o‘tkazmalar yozuvga tegmaydi, buyurtma qulfi.
- **Qisman o‘tkazma** (`partly_paid`) va kam to‘lov (MISMATCH) — hisob-kitob yo‘q, qoldiq ham yo‘q.
- **Rad etilgan** buyurtma — qoldiq yo‘q (rad to‘lovi o‘zgarmadi).
- **Elchi «yig‘ilgan − haqi» dan kam, lekin kutilgandan ko‘p o‘tkazsa** — faqat kelgan qismi qoldiq (kliring = kelgan).
- **Elchi «yig‘ilgan − haqi» dan ko‘p o‘tkazsa** (hisoblanmagan ortiqcha) — ortiqcha qoldiqqa kirmaydi, kliringda yo‘q,
  sverkada `diff` bo‘lib ko‘rinadi (MATCHED qoidasi BE-22 dagidek).

## Sverka va hisobotlar

- Sverka (BE-21 kunlik COD, FE-19 taxtasi, BE-46) o‘zgarmadi: holat MATCHED — «mos», ochiq farq va xabar yo‘q;
  `remittance_item.diff` (kelgan − kutilgan) = qoldiq bo‘lib ko‘rinadi.
- BE-62 Elchi ko‘prigi (`unexplained`) — qoldiq qatorlari AVAILABLE, ta’sir qilmaydi; Q78 `tariff-gaps` MATCHED farqi
  yozilgan qoldiqqa teng (ko‘rsatish o‘zgarmadi).
- BE-46 `platformShare` endi ELCHI_SETTLEMENT jurnalidagi PLATFORM_SERVICE qatorlarini (faqat qoldiq) ham qo‘shadi —
  o‘tkazma kelgan kuni.
- Kechki tekshiruv (BE-22): jurnal muvozanatda, kesh = yozuvlar.

## Migratsiya

`finance` `1799452800000-add-delivery-rounding-line-kind` — `chk_finance_entry_line_kind` ga `DELIVERY_ROUNDING`
(`lock_timeout` 5 s). `down` — qoldiq yozuvlari bor bo‘lsa to‘xtaydi (pul yozuvlari o‘chirilmaydi). API:
`LedgerLineKind.DELIVERY_ROUNDING` (`/admin/finance/accounts/.../entries` va `lineKind` filtri), `docs/openapi.json`
qayta yaratildi.

## Frontend uchun

`/finance/accounts` yozuvlarida yangi `lineKind: DELIVERY_ROUNDING` (jurnal `ELCHI_SETTLEMENT`) — taklif qilingan
yorliq «Yetkazish yaxlitlash qoldig‘i».

## Test serverda qo‘lda tekshirish

1. Qisman rejimdagi buyurtma (ko‘rinadigan yetkazish 30 000, Elchi tarifi 40 000, narxga qo‘shimcha 11 000;
   COD 292 000) — Elchi’da «to‘landi» (yig‘ilgan 292 000, haq 40 000, o‘tkazilgan 252 000).
2. `GET /admin/finance/accounts/PLATFORM_SERVICE/-/entries?journalKind=ELCHI_SETTLEMENT` — buyurtma bo‘yicha
   `DELIVERY_ROUNDING` +1 000.
3. `GET /admin/finance/accounts/COD_CLEARING/-/entries?search=<buyurtma raqami>` — Σ = −252 000 (kelgan pul).
4. `GET /admin/finance/reconciliation/items?search=<buyurtma raqami>` — `state: MATCHED`, `diff: 1000`;
   `POST /admin/finance/cod-reconciliation/run` (o‘sha kun) — `mismatch: 0`, xabar yo‘q.
5. Elchi webhookini o‘sha ma’lumot bilan qayta yuborish — yozuv ikkinchi marta paydo bo‘lmaydi.
6. Alohida rejimdagi buyurtma (COD 291 000, o‘tkazma 251 000) — `DELIVERY_ROUNDING` yo‘q.

## Testlar

- `apps/finance-service/src/ledger/be54-delivery-rounding.integration.spec.ts` (haqiqiy Postgres,
  `FINANCE_TEST_DATABASE_URL`): TC1 (qatorlar, kliring = kelgan, platforma hisobi, kechki tekshiruv), TC1 sverka
  (taxta, kunlik COD, Elchi ko‘prigi, Q78, platforma ulushi), TC2 (alohida va yaxlitlashsiz qisman), TC3 (takrorlar,
  parallel), tartib, `partly_paid`, kam/ko‘p to‘lov, rad, migratsiya down/up.
- `split.spec.ts` — `deliveryRounding` sof funksiyasi.

## Ochiq savollar

1. **Ega savoli 78** (tavsiya — platformaga) hali javobsiz; TZ 2.5-7 bo‘yicha qurildi. Javob boshqacha bo‘lsa
   (ELCHI yoki alohida hisob) — faqat qator hisobi o‘zgaradi, qator turi qoladi.
2. **Hisob-kitobdan keyin qaytarish** (BE-62 savol 2): ORDER_REVERSAL `ELCHI_SETTLEMENT` ni bekor qilmaydi — qoldiq
   ham platformada qoladi (ELCHI_KEPT kabi).
3. **Elchi «yig‘ilgan − haqi» dan ko‘p o‘tkazsa** — ortiqcha hozir faqat sverkada `diff` (MATCHED); uni ham MISMATCH
   deb belgilash kerakmi (BE-62 Q78 `projectionMismatchCount` bilan bir savol).
