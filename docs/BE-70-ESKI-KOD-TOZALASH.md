# BE-70 — Eski marketplace kodi, jadval va yo‘llarini tozalash

TZ: T2 (checkout-service «Buyurtma yadrosi qayta yoziladi», finance-service «Qayta yoziladi», payment-service),
T9-12, BE-19 izohi («`sales_order_seller` view BE-29 da o‘chiriladi»), 00-manba «Yopishdan oldingi qadamlar» 7,
BE-40. Bog‘liqlik: BE-29. Davomi — `docs/BE-138-ESKI-KOD.md` (5-taklifning Elchi marketi qismi o‘sha yerda bajarildi).

`[taklif]` — TZ da aniq yozilmagan, Claude tanlagan qaror (ega tasdiqlashi kerak).

Qoida: har bir nomzodning ishlatilishi `git grep` bilan tekshirildi (gateway yo‘li, RPC/hodisa chaqiruvchisi, SQL).
Chaqiruvchisi yo‘q yoki faqat o‘lik koddan chaqiriladigan qism o‘chirildi; tirik yoki aniq bo‘lmagan qism qoldi va
pastda sababi bilan yozildi.

## ⚠️ Prod: migratsiyadan oldin zaxira SHART

Uchta yangi migratsiya bor. Ikkitasi jadvallarni **ma’lumoti bilan** o‘chiradi (down jadvalni bo‘sh holda qayta
yaratadi — ma’lumot faqat zaxiradan qaytadi):

1. Deploydan oldin: `npm run ops:backup` (yoki serverda `scripts/db-backup.sh`) va zaxirani tekshirish
   (`npm run ops:restore-test`).
2. Ixtiyoriy, lekin tavsiya [taklif]: o‘chadigan jadvallarda nima borligini yozib qo‘yish —
   ```sql
   SELECT 'finance.seller_ledger', count(*) FROM finance.seller_ledger
   UNION ALL SELECT 'finance.payout', count(*) FROM finance.payout
   UNION ALL SELECT 'finance.commission', count(*) FROM finance.commission
   UNION ALL SELECT 'finance.cod_reconciliation', count(*) FROM finance.cod_reconciliation
   UNION ALL SELECT 'finance.payout_schedule', count(*) FROM finance.payout_schedule
   UNION ALL SELECT 'catalog.favorite', count(*) FROM catalog.favorite
   UNION ALL SELECT 'catalog.review', count(*) FROM catalog.review;
   ```
3. Checkout migratsiyasi ustun nomlarini almashtiradi (`sales_order_seller_id` → `parcel_id`). Eski kod yangi
   sxemada ishlamaydi va aksincha: migratsiya va yangi konteynerlar **bir deployda** chiqishi kerak (servislar
   migratsiyani ishga tushishda yurgizadi — `shouldRunMigrations`). Deploy paytida checkout bir necha soniya xato
   berishi mumkin.

Deploy va prod server — Dilshod hududi; bu kartada ularga tegilmadi.

## Migratsiyalar

| Servis | Migratsiya | Nima qiladi | Ma’lumot |
|---|---|---|---|
| checkout | `1800000011700-drop-legacy-seller-order` | `DROP VIEW checkout.sales_order_seller`; `sales_order_seller_history` → `parcel_history` (sequence bilan); `sales_order_item`, `return_request`, `elchi_webhook_event`, `parcel_history` da `sales_order_seller_id` → `parcel_id` | **Saqlanadi** (faqat nom almashadi, FK va indekslar ergashadi) |
| finance | `1800000011701-drop-legacy-finance` | `DROP TABLE` `seller_ledger`, `payout`, `commission`, `cod_reconciliation`, `payout_schedule` | **O‘chadi** |
| catalog | `1800000011702-drop-legacy-favorite-review` | `DROP TABLE` `catalog.favorite`, `catalog.review` | **O‘chadi** |

Down: checkout — eski nomlar va ko‘rinish (`SELECT * FROM parcel`) qaytadi; finance va catalog — jadvallar aynan
avvalgi migratsiyalar (`CreateFinanceTables…`, `CreateCodReconciliation…`, `CreatePayoutSchedule…`,
`CreateFavorites…`, `AddGuestFavorites…`, `CreateReviews…`) bilan bo‘sh holda qayta yaratiladi. Tekshirildi:
revert → run dan keyin `pg_dump -s` farqi yo‘q.

`identity.support_ticket`, `identity.support_message` **o‘chirilmadi** (pastda).

## O‘chirildi

### checkout-service

- `sales_order_seller` ko‘rinishiga murojaat — hamma tirik kod `checkout.parcel` / `checkout.parcel_history` /
  `parcel_id` bilan ishlaydi: `admin-integration-query.service.ts` (C6.7 — admin integratsiya sahifasi endi
  `parcel` dan o‘qiydi), `confirm-sales-order.service.ts` (:127, :170, :210, :223), `elchi-webhook.service.ts`,
  `seller-orders.service.ts`, fulfillment, lid buyurtmasi, qaytarish, optovik servislari va testlar.
- `review-eligibility.service.ts` va `checkout.review.verify` RPC — faqat o‘chirilgan `catalog.review` chaqirardi.
- Eski moliyaga ketadigan hamma hodisa/RPC (oluvchisi o‘chirildi, [taklif] — pastda):
  - eski Elchi webhook yo‘li (`source IS NULL`): `finance.payout.requested` (online yetkazildi),
    `finance.cod.settled` 1-versiya (COD `settled`/`paid`), `finance.refund.requested` (online qaytarildi);
  - `return-refund.service.ts` va admin `order-refund` (`seller-orders.service.ts`) dagi `finance.refund` RPC.
  Pul provayderga qaytarish (`payment.refund`), ombor (`inventory.return-order-items`) va holatlar o‘zgarmadi.

### finance-service

- `finance.service.ts`, `seller-finance.service.ts`, `finance-query.util.ts`, `payout-schedule.util.ts` (+ testlar),
  entitylar `SellerLedger`, `Payout`, `Commission`, `CodReconciliation`, `PayoutSchedule`.
- RPC/hodisalar: `finance.payout.requested`, `finance.refund.requested`, `finance.refund`,
  `finance.reconciliation.report`, `finance.ledger.list`, `finance.seller.summary`, `finance.payout-schedule.get|update`,
  `finance.payouts.list`, `finance.payout.approve|hold|release`, `finance.commissions.list`,
  `finance.commission.upsert|update`.
- `finance.cod.settled` qoldi, faqat 2-versiya (BE-22) → `LedgerService.onRemittance`. Versiyasiz (eski) hodisani
  endi hech kim yubormaydi; kelib qolsa ogohlantirish bilan tashlanadi.
- BE-22 ledger (`account`, `journal`, `ledger_entry`, …), sverka, yechib olish, `payout_card` — tegilmadi (eski
  jadvallarga bog‘liq emas, tekshirildi).

### api-gateway

- `admin/finance`: `GET ledger`, `GET payouts`, `GET reports`, `GET reports/reconciliation`,
  `POST payouts/:id/approve|hold|release`, `GET|POST commissions`, `PATCH commissions/:id` — **404**.
  `GET admin/finance/cod-reconciliation` va `POST …/run` (BE-21, yangi) qoldi.

### catalog-service

- `favorite.*` (`favorite.add|remove|check|list|merge`) va `review.*` (`review.create|list`) RPC lari, servislari,
  entitylari — gateway yo‘llari BE-29 da o‘chgan, chaqiruvchi yo‘q. `product.rating` ustuni qoldi (DTO va
  qidiruvda bor, sukut 0).
- `catalog.shop.publish-approved`, `catalog.shop.reject` RPC lari — `shop.approved`/`shop.rejected` hodisalarining
  yagona manbasi edi; gateway `admin/shops` BE-29 da o‘chgan, chaqiruvchi yo‘q.

### notification-service va elchi-integration

- Handlerlar `seller.registration.created` (manbasi yo‘q), `shop.approved`, `shop.rejected` (manbasi yuqorida
  o‘chirildi) va ularning hodisa turlari.
- elchi-integration: `shop.approved` tinglovchisi. `onShopApproved` metodi qoldi — u ichkarida
  (`resolveElchiMarketId`, `admin/integration/shops/{id}/reprovision`) ishlatiladi.

### libs/common

- `dto/finance.dto.ts`, `dto/finance-response.dto.ts` (eski moliya DTO lari), `dto/favorite.dto.ts`,
  `dto/review.dto.ts`; enumlar `CommissionType`, `FinanceLedgerEntryType`, `FinancePayoutStatus`,
  `PayoutScheduleFrequency`.
- `legacyBuyer()` va `LegacyOnly()` — ishlatilmasdi.

## Qoldi va nega

| Nima | Nega | Keyin |
|---|---|---|
| `payments.controller.ts` (`POST /payments`, `@Roles(LegacyRole.BUYER)`) | **EQ-19 ochiq** — kartaga ko‘ra bu faylga tegilmaydi | EQ-19 «yo‘q» — o‘chiriladi, «ha» — BE-72 da qayta yoziladi |
| `LegacyRole` enum (`libs/common/src/enums`, `roles.decorator`, `roles.guard`, testlar) | Yagona foydalanuvchisi — yuqoridagi `payments.controller.ts`. Uni o‘chirish shu faylni tahrirlashni talab qiladi. **TC2 / qabul mezoni 2 shu sababli bajarilmadi** | EQ-19 bilan birga o‘chadi (grep: 3 fayl + 2 test) |
| `confirm-sales-order.service.ts` (`payment.paid` → buyurtmani tasdiqlash, `order.created`), `checkout.payment-context` | Onlayn to‘lov zanjiri — `POST /payments` bilan bitta qaror (EQ-19). Faqat `parcel` ga o‘tkazildi | EQ-19 |
| `order.created` bildirishnoma handleri | Manbasi — `confirm-sales-order` (EQ-19) | EQ-19 |
| `order.cancelled`, `order.refunded`, `return.status-changed`, `product.hidden` handlerlari | Tirik: admin buyurtmani bekor qilish/qaytarish, qaytarish so‘rovlari, admin mahsulotni yashirish | — |
| Eski do‘kon buyurtmalari (`sales_order.source IS NULL`): eski Elchi webhook yo‘li, admin `order-cancel`/`order-refund`, `return_request` (C4.2) | Gateway’da tirik admin yo‘llari bor va prodda bunday buyurtmalar bo‘lishi mumkin — ishlatilmasligi isbotlanmadi | [taklif] pastda |
| `support/tickets` (gateway) + identity `support.ticket.*` + `identity.support_ticket`, `identity.support_message` | BE-67 hujjati «xaridor yo‘li ishlatilmaydi» deydi va shikoyatlar uni ishlatmaydi, **lekin** yo‘l har qanday kirgan foydalanuvchiga ochiq «murojaat» (`ANY_SIGNED_IN`: sotuvchi, optovik ham) — FE ishlatishini backenddan tekshirib bo‘lmaydi, jadvalda foydalanuvchi yozganlari bo‘lishi mumkin. Kartaga ko‘ra aniq bo‘lmasa tegilmaydi | [taklif] pastda |
| Bildirishnoma shablonlari `register`, `shop_approved`, `shop_rejected` | Admin shablonlar ro‘yxatida (C6.8) ko‘rinadi va tahrirlanadi; o‘chirish admin sozlamalarini o‘zgartiradi | [taklif] pastda |
| catalog `AdminShopController` ning qolgan RPC lari (`catalog.shop.admin-list`, `approve`, `admin-detail`, `suspend`, `activate`, `feature`) | Kartadagi ro‘yxatda yo‘q; chaqiruvchisi topilmadi (faqat `count-by-status` — admin dashboard — tirik) | [taklif] pastda |
| `SalesOrderSellerStatus` enum, `sellerOrderId` maydon nomlari | `parcel.status` qiymatlari va API maydon nomlari — o‘zgartirish API shartnomasini buzadi | — |
| `docs/` dagi eski TZ/PLAN matnlarida `sales_order_seller` | Tarixiy hujjat | — |

## [taklif] lar (ega tasdiqlashi kerak)

1. **Eski moliya hodisalari to‘xtatildi.** Eski do‘kon buyurtmasi (`source IS NULL`) yetkazilsa/qaytarilsa yoki
   admin uni qaytarsa, endi `seller_ledger`/`payout`/`cod_reconciliation` ga yozuv tushmaydi (jadvallar yo‘q).
   Sabab: bu yozuvlarni hech qayerda o‘qib bo‘lmasdi — sotuvchi moliya API si BE-29 da, admin API si shu kartada
   o‘chdi; yangi model pulni faqat BE-22 ledgerda hisoblaydi. Provayderga pul qaytarish va ombor o‘zgarmadi.
2. **Eski do‘kon buyurtmalari yo‘llarini to‘liq o‘chirish** — keyingi kartada, EQ-19 dan keyin. Avval prodda:
   ```sql
   SELECT status, count(*) FROM checkout.sales_order WHERE source IS NULL GROUP BY status;
   ```
   Yakunlanmagan eski buyurtma bo‘lmasa: eski Elchi webhook yo‘li (`ElchiWebhookService` dagi `source IS NULL`
   qismi), admin `order-cancel`/`order-refund` ning eski qismi, `return_request` (C4.2) va `parcel_history`
   o‘chiriladi.
3. **`support/tickets`** — FE (sotuvchi/optovik kabineti) uni ishlatmasligi tasdiqlansa, gateway yo‘li, identity
   RPC lari va ikki jadval alohida migratsiya bilan (zaxiradan keyin) o‘chiriladi.
4. **`register`/`shop_approved`/`shop_rejected` shablonlari** — admin shablonlar ro‘yxatidan olib tashlash
   (`notification-templates.ts` va bazadagi tahrirlangan qatorlar).
5. **Catalog `AdminShopController` o‘lik RPC lari** va elchi-integration market provisioning (`elchi_market_provision`)
   — yangi modelda optovik/do‘kon Elchi marketi qanday ochilishi aniqlangach.

## Tekshirish

Natijalar PR tavsifida va yakuniy hisobotda.

| TC | Qanday |
|---|---|
| TC1 | `git grep sales_order_seller apps` — faqat `apps/*/src/migrations/` |
| TC2 | `git grep LegacyRole` — **natija bor** (EQ-19, yuqorida) |
| TC3 | toza bazada `node scripts/migrate.mjs check --dist` — hamma servis «entity’lar talab qiladigan hamma jadval va ustun migratsiyada bor» |
| TC4 | `admin-integration-query.integration.spec.ts` — `parcel` dan o‘qiydi; `admin/integration/shipments` javobi posilka maydonlari bilan |
| TC5 | `docs/openapi.json` — faqat o‘chirilgan yo‘llar va ularning sxemalari (`contract:export`) |
| TC6 | toza bazada `catalog.favorite`, `catalog.review`, `finance.payout` va boshqa eski jadvallar yo‘q (`to_regclass` → NULL) |
| TC7 | `migrate.mjs run` qayta — «yangi migratsiya yo‘q»; revert → run dan keyin `pg_dump -s` farqsiz |
| TC8 | `route-roles.spec.ts` «BE-70 TC8» — `GET /admin/finance/ledger` ro‘yxatda yo‘q (404) |

## 2026-12-27: QA qaytargan qism (EQ-19 «hozir yo‘q, faqat naqd», ega 2026-12-22)

Yuqoridagi «Qoldi» jadvalidagi uch qator endi o‘chirildi:

- `POST /payments` (`@Roles(LegacyRole.BUYER)`) va uning `returnUrl` tekshiruvi, testlari (`payments.return-url.spec.ts`,
  `payments.http.spec.ts` dagi summa testi). Payme va Click callback lari hamda admin provayder sozlamasi qoldi.
- `LegacyRole` enum — `libs/common/src/enums`, `roles.decorator`, `roles.guard`, testlar. `git grep LegacyRole` — natija yo‘q
  (TC2). `route-roles.spec.ts` TC6 endi har yo‘lning roli amaldagi `Role` ekanini va `POST /payments` yo‘qligini tekshiradi.
- `support/tickets` (gateway `SupportController`, identity `support.ticket.*` RPC lari, `support.dto.ts`) va jadvallar —
  migratsiya `1800000140700-be70-drop-support-ticket`. [taklif] Jadvallarda qator bo‘lsa o‘chirilmaydi (NOTICE), ma’lumot
  yo‘qolmasin; bo‘sh bo‘lsa DROP. `down` jadvallarni bo‘sh holda qayta yaratadi.

Qoldi (QA so‘ramagan, EQ-19 zanjirining ichki qismi): checkout `checkout.payment-context`, `payment.paid` →
`confirm-sales-order`, payment-service `payment.create` — gateway yo‘lisiz endi chaqirilmaydi; keyingi tozalashda.
`docs/openapi.json` — `npm run contract:export` (TC5: eski yo‘llar yo‘q).
