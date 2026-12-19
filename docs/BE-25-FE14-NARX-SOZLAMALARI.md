# BE-25 (FE-14): «Sozlamalar» (ADM-2) — narx sozlamasini rejalashtirish, ta’sir hisobi, kelgusi Elchi tarifi

Frontend spetsifikatsiyasi: `Marketplace-FrontEnd` → `docs/api-taklif/fe-14-sozlamalar.md` §1–§3. Ekran (narx
kalkulyatori, yetkazish, pul qoidalari) bu yo‘llarni mock bilan ishlatyapti (`src/mocks/handlers/platformSettings.ts`,
`contract/pending-endpoints.json`). Maydon nomlari va javob shakli FE iste’molchi kodiga
(`src/features/platformSettings/api/platformSettingsApi.ts`, `lib/settingsHistory.ts`, `lib/deliveryRules.ts`) mos.

Qamrovda: §1 rejalashtirish, §2 ta’sir hisobi, §3 kelgusi Elchi tarifini tuzatish va bekor qilish.
Qamrovda **emas**: §4 lid qoidalari (BE-48 da bor), §5 moliya sozlamalarining yangi kalitlari (pul hisobini
o‘zgartiradi — pastda savol), `admin-yetkazish` da ADMIN ga yozish ruxsati (ega savoli).

## Model

**Hisob faqat o‘qishda — fon jarayoni yo‘q.** `PricingService.context(now)` (narx hisobi, offer maydonlari, operator
yetkazish narxi, buyurtma narx nusxasi BE-18, posilka BE-34, narx navbati, ro‘yxat narxi — hammasi shu kontekstdan)
global sozlama ustiga vaqti kelgan rejalashtirilgan qatorlarni vaqt tartibida qo‘yadi. Shuning uchun rejalashtirilgan
qiymat aynan `effectiveFrom` lahzasidan kuchga kiradi, yetakchi qulf yoki cron kerak emas. Elchi tarifi avvaldan shunday
ishlaydi (`currentTariff(now)`).

- `catalog.price_policy_schedule` — rejalashtirilgan sozlama: `values` (JSONB, faqat o‘zgargan maydonlar,
  `PricePolicyDto` nomlari), `effective_from`, `changed_by`, `comment`, `applied_at`, `cancelled_at/by`,
  `cancel_comment`. Bir darajada bir vaqtga bitta amaldagi yozuv — qisman UNIQUE indeks (poygada ham 409).
  `scope` ustuni FE-48 (kategoriya/mahsulot rejalashtirish) uchun tayyor, hozir faqat `GLOBAL` yoziladi.
- **Darhol o‘zgarish** (`PUT …/policy` `effectiveFrom` siz) global qulf ichida avval vaqti kelgan, hali qo‘llanmagan
  qatorlarni `price_policy` ga yozadi (`applied_at`) — aks holda ular darhol o‘zgarish ustidan qayta qo‘yilardi.
  Audit `before` — effektiv qiymat.
- Global sozlamaga hamma yozuv (rejalashtirish, bekor qilish, darhol) `pg_advisory_xact_lock('catalog.price_policy:GLOBAL')`
  bilan ketma-ket.
- Effektiv global qatorning `updatedAt`/`updatedBy` — oxirgi kuchga kirgan rejalashtirilganniki: narx navbati
  (`queuedAt`) «tasdiq eskirgan» vaqtini shundan oladi.
- `catalog.elchi_tariff` + `updated_by` (kelgusi tarifni oxirgi tuzatgan), `cancelled_at/by`, `cancel_comment`
  (bekor qilingan — `is_deleted = true`). Yangi ustunlar `select: false` — `GET …/elchi-tariffs` javobi o‘zgarmagan.

Migratsiya: catalog `1800000010350-price-policy-schedule` (`database.ts` ro‘yxati oxirida).

## Yo‘llar va maydonlar (FE uchun)

Hamma yo‘l `/api/v1` ostida, javob `{statusCode, message, data}` qobig‘ida (204 — tanasiz). O‘zgartirish — faqat
SUPERADMIN (mavjud qoida), boshqa rol — 403.

| Yo‘l | Rol | Javob | Xatolar |
| --- | --- | --- | --- |
| `GET /admin/pricing/policy` | ADMIN, SUPERADMIN | effektiv global + `scheduled[]` | — |
| `PUT /admin/pricing/policy` (+ `effectiveFrom?`) | SUPERADMIN | global ko‘rinish (`scheduled[]` bilan) | 400, 409 |
| `POST /admin/pricing/policy/scheduled/cancel` | SUPERADMIN | 204 | 400, 404 |
| `POST /admin/pricing/policy/preview` | ADMIN, FINANCE, SUPERADMIN | `{ items }` (200) | 400 |
| `PUT /admin/pricing/elchi-tariffs/{id}` | SUPERADMIN | 204 | 400, 404, 409 |
| `POST /admin/pricing/elchi-tariffs/{id}/cancel` | SUPERADMIN | 204 | 400, 404, 409 |

### §1 Rejalashtirish

`PUT /admin/pricing/policy` — `GlobalPricePolicyDto` = `PricePolicyDto` + `effectiveFrom?: string` (ISO; faqat sana —
Toshkent kuni boshi):
- berilmasa yoki hozirdan ko‘pi bilan 1 daqiqa oldin — **darhol** (avvalgidek);
- o‘tgan (1 daqiqadan ko‘p) — 400 «Kuchga kirish vaqti o‘tmishda bo‘lmaydi…»;
- kelajak — **rejalashtiriladi**: faqat berilgan maydonlar saqlanadi (kamida bitta, `null` — 400); shu vaqtga
  bor — 409 «Shu vaqtga allaqachon sozlama rejalashtirilgan»;
- tekshiruv `effectiveFrom` paytidagi sozlama (joriy + undan oldingi rejalashtirilganlar + yangisi) va **o‘sha
  paytdagi Elchi tarifi** bilan: soliq + to‘lov < 50%, NRX-8 («Ko‘rinadigan yetkazish (markazgacha|eshikkacha) Elchi
  tarifidan (N) oshmaydi»), qisman rejimda yuborilgan `visibleAddress` = tarif eshikkacha − (tarif markazgacha −
  `visibleCenter`). Keyinroq rejalashtirilganlar ham yangi qiymat ustida qayta tekshiriladi (buzilsa — 400
  «Keyingi rejalashtirilgan sozlama (…) bilan: …»); darhol o‘zgarishda ham shunday («Rejalashtirilgan sozlama (…)
  bilan: …»);
- kategoriya darajasida `effectiveFrom` — 400 (`PricePolicyDto` da maydon yo‘q; FE-48 alohida).
- izoh: avvalgidek majburiy (BE-27). Rejalashtirilganda izoh qatorda ham saqlanadi (`scheduled[].comment`); darhol
  o‘zgarishda — faqat auditda.

`GET /admin/pricing/policy` — qiymatlar **hozir amaldagi** (vaqti kelgan rejalashtirilganlar bilan) va:

```
scheduled: PolicyScheduledDto[]   — hali kuchga kirmagan, eng yaqini birinchi; bo‘sh ro‘yxat ham bo‘ladi
PolicyScheduledDto = { values: Partial<PolicyValues>, effectiveFrom, changedBy: "1", changedByName: string | null,
                       comment: string | null, createdAt }
```

`changedByName` — gateway identity’dan oladi (`identity.user.names`, 1,5 s); javob bermasa `null`, ekran ochiladi.
`changedBy` — xodim ID si (narx sozlamasidagi `updatedBy` kabi, `user:` prefiksisiz).

`POST /admin/pricing/policy/scheduled/cancel` `{ effectiveFrom, comment (3–500) }` → **204**. Topilmasa, allaqachon
kuchga kirgan yoki bekor qilingan — 404 «Rejalashtirilgan sozlama topilmadi yoki allaqachon kuchga kirgan». `effectiveFrom`
— `scheduled[].effectiveFrom` dagi aynan shu lahza. Qator o‘chmaydi (`cancelled_*`), o‘sha vaqtga qayta rejalashtirish
mumkin.

Audit (`entityType=PricePolicy`, `entityId=GLOBAL`):
- `pricing.policy.update` — darhol: `{ scope, before, after, comment }` (avvalgidek, to‘liq ko‘rinish);
  rejalashtirilgan: `{ scope, before, after, effectiveFrom, comment }`, `before`/`after` — faqat o‘zgargan maydonlar
  (`before` — o‘sha paytgacha amalda bo‘ladigan qiymat). FE `settingsHistory` `meta.before/after/effectiveFrom` ni
  o‘qiydi.
- `pricing.policy.cancel` — `{ scope, cancelled: { values, effectiveFrom, changedBy, comment, createdAt },
  effectiveFrom, comment }`. FE `meta.cancelled.values` va `meta.cancelled.effectiveFrom` ni o‘qiydi.

### §2 Ta’sir hisobi

`POST /admin/pricing/policy/preview` (ADMIN, FINANCE, SUPERADMIN) — **hech narsa saqlanmaydi, auditga yozilmaydi**.

```
{ params?: Partial<PolicyValues>,   — global (amaldagi) sozlama ustiga; null maydon — globaldagi
  samples: [{ basePrice (≥1), affiliateFee?, weightGrams? (1–1 000 000), deliveryMode? }]   — 1–20 ta }
→ { items: [{ basePrice, affiliateFee, weightGrams, deliveryMode,
              calculation: { recommended, recommendedBase, breakevenBase, hardFloorBase, platformSharePercent,
                             delivery: { tariffCenter, tariffAddress, visibleCenter, visibleAddress, hidden,
                                         hiddenPriceAdd },
                             maxSalePrice },
              evaluation: { split: { wholesaler, affiliate, callCenter, platformService, hiddenDelivery },
                            platformResult70, platformResult100 },
              modes: [{ mode, goodsPrice, delivery, customerTotal, platformResult70, platformResult100 }] }] }
```

Hisob — BE-09 kalkulyatori (`calculatePrice`, `evaluatePrice`, `maxSalePriceFor`, `pricingModes`) joriy Elchi tarifi
bilan; yig‘uvchi — `libs/common/src/pricing/policy-preview.ts` (`policyPreviewItem`), formula takrorlanmaydi. Sukutlar
(mock bilan bir xil): `affiliateFee` — tavsiya (reklama × koeffitsient, namuna rejimi bilan), `weightGrams` — tarifning
bazaviy og‘irligi (3 kg), `deliveryMode` — sozlamadagi. `maxSalePrice` — tavsiya narxdan, ustama chegarasi bilan
(bozor narxisiz). Tekshiruv: namuna 0 yoki 21 — 400; noma’lum maydon — 400 (`forbidNonWhitelisted`);
soliq + to‘lov ≥ 50% — 400 (hisoblab bo‘lmaydi). Misol: B = 140 000, A = 65 000, 3 kg, alohida — tavsiya 251 000,
zararsizlik 240 561, chegara 225 206; qisman — 262 000, ustama bilan 287 000.

### §3 Kelgusi Elchi tarifi

`PUT /admin/pricing/elchi-tariffs/{id}` — `UpdateElchiTariffDto` = `ElchiTariffDto`, `effectiveFrom` **majburiy**
(kelajak), izoh majburiy (BE-27, `POST` dagi kabi) → **204**. Tartib: topilmasa yoki bekor qilingan — 404; kuchga
kirgan — 409 «Kuchga kirgan tarif o‘zgartirilmaydi — yangi tarif kiriting»; yangi `effectiveFrom` o‘tgan — 400 «Kuchga
kirish vaqti kelajakda bo‘lsin». Qator qulf bilan o‘qiladi (kuchga kirish chegarasida poyga yo‘q). Audit
`pricing.elchi-tariff.update`, `ElchiTariff/{id}` — `{ before, after, fields, effectiveFrom, comment }`
(`fields` — o‘zgargan maydon nomlari).

`POST /admin/pricing/elchi-tariffs/{id}/cancel` `{ comment? }` (FE `{}` yuboradi; berilsa 3–500) → **204**; kuchga
kirgan — 409, topilmasa — 404. Tarif `is_deleted` bo‘ladi: `GET …/elchi-tariffs` ro‘yxatida va hisobda yo‘q. Audit
`pricing.elchi-tariff.cancel` — `{ centerBase, baseWeightGrams, perExtraKg, addressExtra, effectiveFrom, comment }`
(tekis — FE `tariffHistory` shu maydonlarni o‘qiydi).

`POST /admin/pricing/elchi-tariffs` [taklif]: o‘tgan `effectiveFrom` (1 daqiqadan ko‘p) — 400; berilmasa yoki
1 daqiqagacha orqada — hozirdan (avvalgidek). Pastda savol bor.

## Qarorlar [taklif]

1. **O‘qishda hisoblash** (fon jarayoni o‘rniga): kuchga kirish millisekundigacha aniq, servis ishlamay qolsa ham
   kechikmaydi, bir nechta nusxada qulf kerak emas. Narxi — har `context()` da bitta kichik so‘rov (qisman indeks).
2. **Rejalashtirilganda faqat o‘zgargan maydonlar** saqlanadi (Uzum kabi «shu maydon shu sanadan»): oraliqdagi darhol
   o‘zgarish boshqa maydonlarni bosib ketmaydi.
3. **1 daqiqa chidamlilik** (BE-27 `PAST_TOLERANCE_MS` kabi): «hozir» deb yuborilgan vaqt bir necha soniya orqada
   bo‘lsa — darhol; undan eski — 400.
4. **Keyingi rejalashtirilganlarni qayta tekshirish** (soliq + to‘lov, NRX-8): yangi qiymat kelajakdagi holatni buzsa —
   400. Eshikkacha tenglik qoidasi faqat `visibleAddress` yuborilgan yozuvga (mavjud BE-09 qoidasi).
5. **Bekor qilish izi**: rejalashtirilgan sozlama va tarif o‘chmaydi (`cancelled_*`) — audit yozilmasa ham kim, qachon,
   nega qoladi (BE-27 moliya sozlamasidagi kabi).
6. **204** — spetsifikatsiyadagidek (bekor qilish, tarifni tuzatish/bekor qilish). FE javob tanasini o‘qimaydi.
7. **Ta’sir hisobi FINANCE ga ham ochiq** (vazifa bo‘yicha; mock faqat ADMIN, SUPERADMIN). Faqat hisob, yozish yo‘q.
8. **Yangi tarif — o‘tgan sana 400**, «hozir» ruxsat (pastda savol).

## FE bilan farqlar (mock ↔ backend)

- **Izoh majburiy** (BE-27, QA 2026-12-16): `PUT /admin/pricing/policy`, `POST` va `PUT /admin/pricing/elchi-tariffs`
  izohsiz — 400. Mock va FE (`useSettingsEditor`, tarif oynasidagi «Asos» maydoni) izohni ixtiyoriy deb yuboradi
  (`...(basis ? { comment } : {})`). FE da izoh maydonini majburiy qilish kerak — yoki ega BE-27 qoidasini
  yumshatadi (pastda savol). Bekor qilish: narx sozlamasida majburiy (FE yuboradi), tarifda ixtiyoriy (FE `{}`).
- Mock bekor qilish/tuzatishda tana qaytaradi; backend — 204 (spetsifikatsiya). FE tanani o‘qimaydi.
- `scheduled[].changedBy` — ID (`"1"`), mock’da `U-0008` kabi; `changedByName` ikkalasida bor.

## Test serverda qo‘lda tekshirish

SUPERADMIN tokeni bilan (`$T`), `API=https://<test>/api/v1`:

1. Rejalashtirish: `PUT $API/admin/pricing/policy` `{"targetMargin":10000,"effectiveFrom":"<+5 daqiqa ISO>","comment":"QA rejalashtirish"}`
   → 200, `data.targetMargin` eski, `data.scheduled[0].values.targetMargin = 10000`, `changedByName` bor.
   `GET $API/admin/audit?entityType=PricePolicy&entityId=GLOBAL` — `meta.effectiveFrom`, `before/after` faqat `targetMargin`.
2. Vaqtida kuchga kirishi: 5 daqiqadan keyin `GET …/policy` → `targetMargin = 10000`, `scheduled = []`; biror
   mahsulotning `GET /admin/products/{id}/pricing` — `params.targetMargin = 10000`, tavsiya qayta hisoblangan.
3. Bir xil vaqtga ikkinchi `PUT` — 409; o‘tgan vaqt — 400; ADMIN tokeni bilan — 403.
4. NRX-8: kelgusi tarif (`POST …/elchi-tariffs` `centerBase: 45000`, ertaga) dan **oldingi** vaqtga
   `{"visibleCenter":43000,"visibleAddress":63000}` — 400 «… Elchi tarifidan (40000) oshmaydi»; tarifdan **keyingi**
   vaqtga — 200.
5. Bekor qilish: `POST …/policy/scheduled/cancel` `{"effectiveFrom":"<scheduled[0].effectiveFrom>","comment":"QA bekor"}`
   → 204; qayta — 404; audit `pricing.policy.cancel`.
6. Ta’sir hisobi: `POST …/policy/preview` `{"samples":[{"basePrice":140000,"affiliateFee":65000,"weightGrams":3000,"deliveryMode":"SEPARATE"},{"basePrice":140000}]}`
   → `items[0].calculation.recommended = 251000`, `items[1].calculation.recommended = 262000`, `maxSalePrice = 287000`
   (TZ sukut sozlamasida). `GET …/policy` o‘zgarmagan. FINANCE tokeni bilan — 200, OPERATOR — 403.
7. Kelgusi tarif: `PUT …/elchi-tariffs/{kelgusi id}` (yangi qiymat, kelajak vaqt, izoh) → 204, ro‘yxatda yangilangan;
   amaldagi tarif id si bilan — 409; o‘tgan `effectiveFrom` — 400. `POST …/{id}/cancel` `{}` → 204, ro‘yxatda yo‘q;
   amaldagisi — 409. Audit `entityType=ElchiTariff`.
8. FE ekranida (`mockSettingsApi` cookie’siz, haqiqiy API): «Belgilangan vaqtda» saqlash, «Kelgusi» kartasida
   «Tahrirlash»/«Bekor qilish», «Ta’sir» jadvali qiymatlari «—» emas.

## Deploy tartibi

1. catalog migratsiyasi (`node scripts/migrate.mjs run catalog-service` yoki `migrationsRun`): yangi jadval va
   `elchi_tariff` ga 4 ta bo‘sh ustun + CHECK — eski kod bilan mos.
2. **catalog-service**, keyin **api-gateway**. Teskarisida yangi gateway yangi RPC larni (`catalog.pricing.policy-cancel`,
   `policy-preview`, `tariff-update`, `tariff-cancel`) eski katalogga yuboradi — javob yo‘q (5xx); eski katalog
   `effectiveFrom` ni e’tiborsiz qoldirib **darhol** yozib yuboradi. Yangi catalog eski gateway bilan ishlaydi (eski
   `PricePolicyDto` `effectiveFrom` ni o‘tkazmaydi).
3. Orqaga qaytarish: `migrate.mjs revert catalog-service` jadvalni o‘chiradi — **kuchga kirgan, lekin hali
   `price_policy` ga yozilmagan** rejalashtirilganlar yo‘qoladi. Avval catalog-service’ni eski versiyaga qaytarishdan
   oldin bitta darhol `PUT …/policy` (yoki SQL) bilan ularni yozdiring; kelgusi rejalashtirilganlar baribir yo‘qoladi.
4. Yangi env yo‘q. Yangi hodisa yo‘q (`docs/EVENTS.md` o‘zgarmagan). Frontend: `contract/openapi.json` ni yangilash va
   `pending-endpoints.json` dan 4 yo‘lni (`policy/preview`, `policy/scheduled/cancel`, `elchi-tariffs/{}` PUT,
   `elchi-tariffs/{}/cancel`) olib tashlash; izoh maydonini majburiy qilish (yuqorida) — FE ishi.

## Ega uchun ochiq savollar

1. **Yangi Elchi tarifi faqat kelajak sanadanmi?** Hozir: o‘tgan sana — 400, «hozir» (sana berilmasa) — ruxsat.
   Qat’iy «faqat kelajak» mavjud xatti-harakatni buzadi (sanasiz `POST` hozirdan kuchga kiradi — integratsiya testlari
   va qo‘lda kiritish shunday ishlaydi). Qat’iylashtiraylikmi?
2. **Izoh majburiymi?** BE-27 (QA 2026-12-16) narx sozlamasi va tarifda izohni majburiy qilgan, FE-14 spetsifikatsiyasi
   va ekran — ixtiyoriy. Qaysi biri qoladi? (Hozir backend — majburiy; FE izohsiz yuborsa 400.)
3. **§5 moliya kalitlari** (`markup_affiliate_share` 85%, `withdrawal_dual_approval_above` 5 000 000): sozlamaga
   chiqarish pul hisobini (ustama taqsimoti, ikki xodim tasdig‘i) o‘zgartiradi — bu kartada qilinmadi. Kerakmi va
   o‘tgan hisoblar eski qiymat bilan qolsinmi (versiyali, BE-27 naqshi)?
4. **ADMIN yetkazish ko‘rinishini o‘zgartira oladimi** (`deliveryMode`, `visibleCenter`, `visibleAddress`)? Hozir —
   faqat SUPERADMIN (o‘zgarmagan).
5. **Kelgusi tarif rejalashtirilgan sozlamadan kichik bo‘lsa**: tarif qo‘shish/tuzatish rejalashtirilgan
   `visibleCenter` ni tekshirmaydi (BE-09 dagi kabi hisob `min(ko‘rinadigan, tarif)` bilan himoyalangan). Tarif
   saqlashda ogohlantirish yoki 400 kerakmi?
6. **Kategoriya va mahsulot darajasini rejalashtirish** (FE-48 taklifi) — jadval tayyor (`scope`), alohida karta.

## Testlar

- `apps/catalog-service/src/pricing-settings.integration.spec.ts` (PostgreSQL, 13 ta): vaqtida kuchga kirishi — narx
  hisobi, yetkazish, buyurtma nusxasi; darhol o‘zgarish va `applied_at`; bir nechta rejalashtirilgan tartibi va
  «oldin»; NRX-8 o‘sha paytdagi tarif bilan; keyingi rejalashtirilganni buzish — 400; 400/409/404; bekor qilish izi;
  ta’sir hisobi (nazorat qatori, `params`, saqlanmasligi, vaqti kelgan rejalashtirilgan asos); tarifni tuzatish/bekor
  qilish (404/409/400, `updated_by`, `cancelled_*`, hisobdan chiqishi); o‘tgan sanali yangi tarif — 400.
- `apps/api-gateway/src/admin/admin-pricing-settings.http.spec.ts` (HTTP, 14 ta): rollar (403), 204, katalog
  yuklamasi (izoh faqat rejalashtirilganda), audit `meta` shakli, `changedByName` (identity yo‘q — null), validatsiya,
  katalog 404/409 auditsiz.
- `libs/common/src/pricing/policy-preview.spec.ts` (3 ta): `policyPreviewItem` kalkulyator bilan bir xil, sukutlar.
- `route-roles.spec.ts`: FINANCE ro‘yxatiga `POST /admin/pricing/policy/preview`; ADMIN/SUPERADMIN snapshot +4 qator.
