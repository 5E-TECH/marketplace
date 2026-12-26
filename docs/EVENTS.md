# Lid-sotuv hodisalari (RabbitMQ)

BE-25, TC4. Lid-sotuv modelidagi RabbitMQ hodisalari: nomi, qachon yuboriladi, maydonlari, kim yuboradi va kim qabul
qiladi. Hamma ma’lumot `dev` dagi koddan olingan (2026-11-23, `211f6c4`; PR 127–149 `dev` da). BE-32 hodisalari —
`dev` `4a7b767` (PR 165) dan, 2026-11-27. BE-68 (2026-12-19): notification-service ga ketadigan hodisalar outbox orqali
va har birida `eventId` — «Outbox» bo‘limi va «Istisnolar». BE-58 (2026-12-19): partiya muddati — optovik kabinetiga
(`inventory.lot.blocked` ning ikkinchi qabul qiluvchisi, yangi `inventory.lot.expiry-warning`). BE-100 (2026-12-19):
bazaviy narx so‘rovi qarori — `catalog.base-price.reviewed` (outbox). BE-98 (2026-12-19): 90 kun sotilmagan
partiyalar — `inventory.lot.stale-weekly` (outbox, haftalik). BE-96 (2026-12-19): muammoli buyurtmalar —
`lead.order.reasked` (lead → checkout) va `checkout.problem-orders.daily` (checkout → notification), ikkalasi outbox.
BE-118 (2026-12-24): pullik saqlash uchun kunlik son — `inventory.storage.daily` (outbox, finance ga).
BE-136 (2026-12-24): «Qaytganda xabar bering» — `inventory.offer.restocked` va `identity.back-in-stock.confirmed`, ikkalasi outbox.
Yo‘llar repo ildizidan.

Bu yerda faqat **hodisalar** bor: yuboruvchi `emit` qiladi, qabul qiluvchida `@EventPattern` turadi, javob kutilmaydi.
So‘rov-javob chaqiriqlari (`send` → `@MessagePattern`, masalan `catalog.pricing.*`, `checkout.warehouse.*`) hodisa
emas va bu ro‘yxatga kirmaydi. Outbox orqali ketadigan ombor buyruqlari ham so‘rov — ular alohida bo‘limda.

## Qisqa ro‘yxat

| Hodisa | Konstanta | Yuboruvchi | Qabul qiluvchi |
|---|---|---|---|
| `lead.confirmed` | `LEAD_EVENTS.CONFIRMED` | lead-service (outbox) | checkout-service |
| `order.create-failed` | `LEAD_EVENTS.ORDER_CREATE_FAILED` | checkout-service (outbox) | lead-service |
| `order.status.changed` | `ORDER_EVENTS.STATUS_CHANGED` | checkout-service (outbox) | finance-service, lead-service, elchi-integration, notification-service |
| `elchi.parcel.created` | `ORDER_EVENTS.PARCEL_CREATED` | elchi-integration (outbox) | checkout-service |
| `elchi.parcel.failed` | `ORDER_EVENTS.PARCEL_FAILED` | elchi-integration (outbox) | checkout-service |
| `elchi.parcel.cancelled` | `ORDER_EVENTS.PARCEL_CANCELLED` | elchi-integration (outbox) | checkout-service |
| `elchi.parcel.cancel-failed` | `ORDER_EVENTS.PARCEL_CANCEL_FAILED` | elchi-integration (outbox) | checkout-service |
| `fraud.fee.hold` | `LEAD_EVENTS.FRAUD_FEE_HOLD` | lead-service (outbox) | finance-service |
| `fraud.fee.release` | `LEAD_EVENTS.FRAUD_FEE_RELEASE` | lead-service (outbox) | finance-service |
| `fraud.fee.cancel` | `LEAD_EVENTS.FRAUD_FEE_CANCEL` | lead-service (outbox) | finance-service |
| `fraud.measure.applied` | `LEAD_EVENTS.FRAUD_MEASURE` | lead-service (outbox) | notification-service (sotuvchi kabineti, BE-66) |
| `fraud.fee.overdue` | `LEAD_EVENTS.FRAUD_FEE_OVERDUE` | lead-service (outbox) | notification-service (admin va superadmin paneli, BE-65) |
| `lead.callback.reminder` | `LEAD_EVENTS.CALLBACK_REMINDER` | lead-service (outbox) | notification-service (operator paneli, BE-66) |
| `order.returned` | `ORDER_EVENTS.RETURNED` | checkout-service (outbox, BE-44) | finance-service |
| `finance.cod.settled` | — (satr) | 2-versiya: checkout `ElchiLeadWebhookService` (outbox, BE-21). 1-versiya BE-70 da o‘chirildi | finance-service |
| `inventory.lot.blocked` | `LOT_BLOCKED_EVENT` | inventory-service (to‘g‘ridan-to‘g‘ri, `eventId` bilan — istisno, BE-68) | notification-service (admin; BE-58 dan partiya egasi optovik kabineti ham) |
| `inventory.lot.expiry-warning` | `LOT_EXPIRY_WARNING_EVENT` | inventory-service (kunlik va qabulda, outbox, BE-58) | notification-service (optovik kabineti) |
| `inventory.lot.stale-weekly` | `STALE_LOTS_WEEKLY_EVENT` | inventory-service (haftalik, outbox, BE-98) | notification-service (optovik kabineti) |
| `inventory.storage.daily` | `STORAGE_DAILY_EVENT` | inventory-service (kunlik, outbox, BE-118) | finance-service (saqlash haqi) |
| `price.decision.orange` | `PRICE_ORANGE_EVENT` | catalog-service (outbox, BE-68) | notification-service |
| `elchi.status.conflict` | `ELCHI_STATUS_CONFLICT_EVENT` | checkout-service (outbox, BE-21 → BE-68) | notification-service |
| `finance.cod.reconciliation.mismatch` | `COD_RECONCILIATION_MISMATCH_EVENT` | finance-service (outbox, BE-21 → BE-68) | notification-service |
| `finance.elchi.check.mismatch` | `ELCHI_CHECK_MISMATCH_EVENT` | finance-service (outbox, BE-46 → BE-68) | notification-service |
| `finance.balance-check.mismatch` | `BALANCE_CHECK_MISMATCH_EVENT` | finance-service (kechki, outbox, BE-74) | notification-service (moliya va superadmin paneli) |
| `finance.tax.turnover-threshold` | `TURNOVER_THRESHOLD_EVENT` | finance-service (kunlik, outbox, BE-104) | notification-service (moliya va superadmin paneli) |
| `inventory.inbound.received` | `INBOUND_RECEIVED_EVENT` | inventory-service (outbox, BE-47) | notification-service |
| `inventory.offer.out-of-stock` | `STOCK_DEPLETED_EVENT` | inventory-service (outbox, BE-47) | notification-service |
| `inventory.offer.restocked` | `STOCK_RESTOCKED_EVENT` | inventory-service (outbox, BE-136) | notification-service (mijozga SMS) |
| `inventory.lot.return-requested` | `LOT_RETURN_REQUESTED_EVENT` | inventory-service (outbox, BE-25) | notification-service |
| `inventory.lot.return-scheduled` | `LOT_RETURN_SCHEDULED_EVENT` | inventory-service (outbox, BE-57) | notification-service |
| `inventory.lot.return-rejected` | `LOT_RETURN_REJECTED_EVENT` | inventory-service (outbox, BE-57) | notification-service |
| `inventory.wholesaler-return.act-ready` | `WHOLESALER_RETURN_ACT_READY_EVENT` | inventory-service (outbox, BE-57) | notification-service |
| `inventory.wholesaler-return.act-handed` | `WHOLESALER_RETURN_ACT_HANDED_EVENT` | inventory-service (outbox, BE-57) | notification-service |
| `inventory.wholesaler-return.act-cancelled` | `WHOLESALER_RETURN_ACT_CANCELLED_EVENT` | inventory-service (outbox, BE-57) | notification-service |
| `inventory.inbound.dispute-opened` | `INBOUND_DISPUTE_OPENED_EVENT` | inventory-service (outbox, BE-25 13-tur) | notification-service |
| `inventory.inbound.dispute-answered` | `INBOUND_DISPUTE_ANSWERED_EVENT` | inventory-service (outbox, BE-25 13-tur) | notification-service |
| `catalog.wholesaler.change-requested` | `WHOLESALER_CHANGE_REQUESTED_EVENT` | catalog-service (outbox + darhol yuborish, BE-25 13-tur → BE-68) | notification-service |
| `catalog.wholesaler.change-reviewed` | `WHOLESALER_CHANGE_REVIEWED_EVENT` | catalog-service (outbox + darhol yuborish, BE-25 13-tur → BE-68) | notification-service |
| `catalog.base-price.reviewed` | `BASE_PRICE_REVIEWED_EVENT` | catalog-service (outbox, BE-100) | notification-service (optovik kabineti; narx o‘zgarsa — offer sotuvchilari) |
| `lead.order.reasked` | `LEAD_EVENTS.ORDER_REASKED` | lead-service (outbox, BE-96) | checkout-service (muammoli buyurtma signali) |
| `checkout.problem-orders.daily` | `PROBLEM_ORDERS_DAILY_EVENT` | checkout-service (kunlik, outbox, BE-96) | notification-service (nazoratchilar paneli) |
| `identity.phone.changed` | `ACCOUNT_PHONE_CHANGED_EVENT` | identity-service (outbox + darhol yuborish, BE-25 13-tur → BE-68) | notification-service |
| `identity.back-in-stock.confirmed` | `BACK_IN_STOCK_CONFIRMED_EVENT` | identity-service (outbox + darhol yuborish, BE-136) | notification-service (obuna) |
| `finance.withdrawal.paid` | `WITHDRAWAL_PAID_EVENT` | finance-service (outbox, BE-68: qo‘lda «To‘landi» va kartaga avtomatik — ikkalasi ham `WithdrawalService.writePaid`) | notification-service |
| `finance.withdrawal.failed` | `WITHDRAWAL_FAILED_EVENT` | finance-service (outbox, BE-32 → BE-68) | notification-service (sotuvchiga SMS va kabinet, moliyaga kabinet) |
| `finance.withdrawal.overdue` | `WITHDRAWAL_OVERDUE_EVENT` | finance-service (soatlik, outbox, BE-32 → BE-68) | notification-service (moliya) |
| `finance.withdrawal.conflict` | `WITHDRAWAL_CONFLICT_EVENT` | finance-service (outbox, BE-32 → BE-68) | notification-service (moliya) |
| `finance.payout.card-bound`, `finance.payout.status` | `PAYOUT_EVENTS` | api-gateway (provayder webhooki, to‘g‘ridan-to‘g‘ri — istisno, BE-32; token shifrlangan) | finance-service |
| `finance.wholesaler.paid` | `SETTLEMENT_PAID_EVENT` | finance-service (outbox, BE-47 → BE-68) | notification-service |
| `lead.site.confirm-sms` | `LEAD_EVENTS.SITE_CONFIRM_SMS` | lead-service (outbox, BE-34) | notification-service |
| `lead.no-answer.sms` | `LEAD_EVENTS.NO_ANSWER_SMS` | lead-service (outbox, BE-49) | notification-service (mijozga SMS) |
| `lead.call-review.quota-shortfall` | `LEAD_EVENTS.CALL_REVIEW_QUOTA_SHORTFALL` | lead-service (haftalik, outbox, BE-89) | notification-service (nazoratchi va admin paneli) |
| `call.status`, `call.completed`, `recording.ready` | `CALL_EVENTS` | api-gateway (provayder webhooki, to‘g‘ridan-to‘g‘ri — istisno, BE-15) | lead-service |
| `auth.verification-code.requested` | `VERIFICATION_CODE_EVENT` | identity-service (outbox + darhol yuborish, BE-06 → BE-68) | notification-service |
| `telephony.number.alert` | `PHONE_NUMBER_ALERT_EVENT` | lead-service (kunlik, outbox, BE-93) | notification-service (admin va superadmin paneli) |
| `sms.delivery-status` | `SMS_DELIVERY_STATUS_EVENT` | api-gateway (Eskiz callback’i, to‘g‘ridan-to‘g‘ri — istisno, BE-71) | notification-service (SMS jurnali) |

Konstantalar: `LEAD_EVENTS` — `libs/common/src/dto/lead-events.dto.ts`, `ORDER_EVENTS` —
`libs/common/src/dto/order-events.dto.ts`, `LOT_BLOCKED_EVENT` va `LOT_EXPIRY_WARNING_EVENT` —
`libs/common/src/dto/warehouse-inbound.dto.ts`,
`WHOLESALER_CHANGE_*_EVENT` va `ACCOUNT_PHONE_CHANGED_EVENT` — `libs/common/src/dto/wholesaler-change-request.dto.ts`,
`BASE_PRICE_REVIEWED_EVENT` — `libs/common/src/dto/base-price-change.dto.ts`,
`PROBLEM_ORDERS_DAILY_EVENT` — `libs/common/src/dto/problem-orders.dto.ts`,
`PRICE_ORANGE_EVENT` — `apps/catalog-service/src/pricing.service.ts`, `VERIFICATION_CODE_EVENT` —
`apps/identity-service/src/verification-code-outbox.ts`, `WITHDRAWAL_*_EVENT` — `libs/common/src/dto/payout-card.dto.ts`,
`SMS_DELIVERY_STATUS_EVENT` — `libs/common/src/dto/sms-delivery.dto.ts`, `STOCK_RESTOCKED_EVENT` —
`libs/common/src/dto/warehouse-inbound.dto.ts`, `BACK_IN_STOCK_CONFIRMED_EVENT` — `libs/common/src/dto/back-in-stock.dto.ts`.

## Yetkazish qoidalari

### Navbatlar

Har servis o‘z navbatini tinglaydi (`RmqQueue`, `libs/common/src/messaging/rmq.util.ts`). Hodisa kerakli navbatga
alohida yuboriladi: bitta hodisa uch servisga kerak bo‘lsa, uch marta `emit` qilinadi.

| Servis | Navbat |
|---|---|
| checkout-service | `checkout_queue_v2` |
| lead-service | `lead_queue_v2` |
| finance-service | `finance_queue_v2` |
| elchi-integration | `integration_queue_v2` |
| notification-service | `notification_queue_v2` |
| inventory-service | `inventory_queue_v2` |
| catalog-service | `catalog_queue_v2` |

`_v2` qo‘shimchasi BE-02 da paydo bo‘lgan: mavjud navbatga dead-letter argumentini qo‘shib bo‘lmaydi, shuning uchun
navbatlar yangi nom bilan ochilgan. Eski navbatdagi xabarlar `npm run ops:rmq-migrate-v2` bilan ko‘chiriladi
(`scripts/rmq-migrate-v2.mjs`).

### Outbox

Hodisa biznes o‘zgarishi bilan bitta tranzaksiyada `outbox_event` jadvaliga yoziladi (`OutboxService.record`,
`libs/common/src/outbox/outbox.service.ts`). Relay uni commitdan keyin RabbitMQ ga yuboradi. Kafolat — kamida bir
marta: hodisa takror kelishi mumkin.

| Relay | Qachon ishlaydi | Qaysi hodisa → qaysi navbat |
|---|---|---|
| checkout `CheckoutOutboxRelayService` (`apps/checkout-service/src/checkout-outbox-relay.service.ts`) | har 10 s, doim | `finance.*` → finance; `order.status.changed` → finance, lead, integration, notification (ketma-ket); `order.returned` → finance; `order.create-failed` → lead; `elchi.status.conflict` → notification (BE-68); `checkout.problem-orders.daily` → notification (BE-96); boshqa nom — `FAILED` |
| lead `LeadOutboxRelayService` (`apps/lead-service/src/lead-outbox-relay.service.ts`) | har 10 s, faqat `LEAD_OUTBOX_RELAY=on` | `lead.confirmed`, `lead.order.reasked` (BE-96) → checkout; `lead.callback.reminder`, `fraud.measure.applied`, `fraud.fee.overdue` (BE-65), `lead.site.confirm-sms`, `lead.no-answer.sms` (BE-49), `lead.call-review.quota-shortfall` (BE-89) → notification; `fraud.fee.hold|release|cancel` → finance |
| inventory `InventoryOutboxRelayService` (`apps/inventory-service/src/inventory-outbox-relay.service.ts`) | har 10 s, doim | `inventory.inbound.received`, `inventory.offer.out-of-stock`, `inventory.lot.return-requested`, `inventory.inbound.dispute-opened`, `inventory.inbound.dispute-answered`, `inventory.lot.return-scheduled`, `inventory.lot.return-rejected`, `inventory.wholesaler-return.act-ready`, `inventory.wholesaler-return.act-handed`, `inventory.wholesaler-return.act-cancelled`, `inventory.lot.expiry-warning` (BE-58), `inventory.lot.stale-weekly` (BE-98), `inventory.offer.restocked` (BE-136) → notification; `inventory.storage.daily` (BE-118) → finance; boshqalari → catalog |
| elchi `ElchiOutboxRelayService` (`apps/elchi-integration/src/elchi-outbox-relay.service.ts`) | har 10 s, faqat `ELCHI_OUTBOX_RELAY=on` | `elchi.parcel.*` → checkout; boshqa nom — `FAILED` |
| catalog `CatalogOutboxRelayService` (`apps/catalog-service/src/catalog-outbox-relay.service.ts`, BE-68) | har 10 s, doim | `price.decision.orange`, `catalog.wholesaler.change-requested`, `catalog.wholesaler.change-reviewed`, `catalog.base-price.reviewed` (BE-100) → notification; boshqa nom — `FAILED` |
| identity `IdentityOutboxRelayService` (`apps/identity-service/src/identity-outbox-relay.service.ts`, BE-68) | har 10 s, doim | `auth.verification-code.requested` (kod yuborishda ochiladi; muddati o‘tgan — `FAILED`), `identity.phone.changed`, `identity.back-in-stock.confirmed` (BE-136) → notification; boshqa nom — `FAILED` |
| finance `FinanceOutboxRelayService` (`apps/finance-service/src/finance-outbox-relay.service.ts`, BE-68) | har 10 s, doim | `finance.withdrawal.paid`, `.failed`, `.conflict`, `.overdue`, `finance.wholesaler.paid`, `finance.elchi.check.mismatch`, `finance.cod.reconciliation.mismatch`, `finance.balance-check.mismatch` (BE-74), `finance.tax.turnover-threshold` (BE-104) → notification; boshqa nom — `FAILED` |

- checkout, elchi, catalog, identity va finance relaylari `OutboxService.relayPending` dan foydalanadi: bitta agregat
  hodisalari tartib bilan ketadi (oldingisi `PENDING` bo‘lsa keyingisi kutadi), `emit` 5 s da tugamasa qayta urinish.
  Bir nechta nusxada ham bir marta: qatorlar `FOR UPDATE SKIP LOCKED` bilan olinadi.
- lead relay o‘z so‘rovi bilan ishlaydi: `id` tartibida 20 tadan, agregat tartibisiz, `FAILED` holati yo‘q.
- `order.status.changed` qabul qiluvchilardan biriga yetmasa, hodisa keyingi safar hammasiga qayta yuboriladi.
- `LEAD_OUTBOX_RELAY` `.env.example` va `.env.production.example` da bo‘sh, `ELCHI_OUTBOX_RELAY` u yerda yo‘q. Ikkalasi
  ham sukutda o‘chiq: yoqilmaguncha lid va posilka hodisalari `PENDING` da qoladi.

Qabul qiluvchi takrorni `eventId` bo‘yicha tashlaydi. Ko‘p handler `processOnce` dan foydalanadi
(`libs/common/src/outbox/processed-event.ts`): `<sxema>.processed_event` jadvaliga `(consumer, event_id)` handler
bilan bitta tranzaksiyada yoziladi. Ba’zilari holat bo‘yicha takrorga chidamli — har hodisada yozilgan.

**BE-68 (TZ T5 «Qoidalar»).** catalog, identity va finance da ham `outbox_event` jadvali bor (migratsiya
`1800000006800-<servis>-outbox`, jadval checkout va inventory dagi bilan bir xil). Hodisa xom SQL bilan yoziladi —
`recordOutboxEvent(manager, '<sxema>', …)` (`libs/common/src/outbox/outbox-sql.ts`), biznes tranzaksiyasi ichida:
rollback bo‘lsa hodisa ham yo‘q. Payloadda `eventId` bo‘lmasa — yangi UUID qo‘shiladi; aniq hodisalarda barqaror ID
(`price-decision:<qaror ID>`, `wholesaler-change:<so‘rov ID>:requested|reviewed`, `phone-change:<so‘rov ID>`,
`stale-lots:<optovik>:<hafta dushanbasi>` — BE-98).
Foydalanuvchi kutadigan xabarlar (SMS kod, rekvizit/bank so‘rovi, raqam almashgani) commitdan keyin darhol ham
yuboriladi — `publishOutboxEventSoon` (qator relay bilan bir xil qulf bilan olinadi, ikki marta ketmaydi); navbat
javob bermasa (3–5 s) so‘rov xatosiz qaytadi, qator `PENDING` da qoladi va relay yuboradi.

notification-service da BE-68 hodisalari `NotificationService.createForEvent` orqali: `eventId` bor — `processOnce`
(`notification.processed_event`; belgi, xabarlar va yetkazish qatorlari bitta tranzaksiyada), yo‘q (eski xabar) — avvalgi
`dedupeKey` yo‘li. Bir hodisani ikki handler olsa — har biri o‘z nomi bilan (`EVENT_CONSUMERS`,
`apps/notification-service/src/notification.service.ts`): masalan `finance.withdrawal.failed` —
`notification.withdrawal-failed.seller` va `notification.withdrawal-failed.finance`. SMS kod jurnalga yozilmaydi —
faqat belgi (`NotificationService.claimEvent`, consumer `notification.verification-code`).

**Istisnolar (outboxsiz, asosi bilan).**
- `finance.payout.card-bound`, `finance.payout.status`, `call.status`, `call.completed`, `recording.ready` — api-gateway
  provayder webhookini navbatga uzatadi; gatewayda baza yo‘q. Navbatga yozilmasa provayderga 503 — provayder qayta
  yuboradi (yo‘qolmaydi); `eventId` — provayder hodisasi, qabul qiluvchi idempotent (`finance.processed_event`,
  `lead.call_event`).
- `sms.delivery-status` (BE-71) — o‘sha yo‘l, Eskiz callback’i. Eskiz 503 dan keyin qayta yuborishi hujjatlanmagan: yo‘qolsa faqat
  SMS ning yetkazilgan-yetkazilmagani bilinmay qoladi.
- `inventory.lot.blocked` — to‘g‘ridan-to‘g‘ri `emit`, lekin yo‘qolmaydi: yuborilmasa partiyaning «xabar berildi»
  belgisi olib tashlanadi va hodisa keyingi kunlik tekshiruvda qayta ketadi. BE-68 dan `eventId` bor (UUID), qabul
  qiluvchilar `processOnce` (`notification.lot-blocked`; BE-58 — `notification.lot-blocked.wholesaler`). Qayta
  yuborilgan hodisaning `eventId` si yangi — optovik xabarini partiya bo‘yicha `dedupeKey` ushlaydi. Yangi
  `inventory.lot.expiry-warning` (BE-58) — istisno emas, outbox orqali.
- BE-87 ommaviy xabar (ADM-7) — servislararo hodisa emas: admin `POST /admin/broadcast` → notification-service RPC,
  qabul qiluvchilar notification-service ning o‘z bazasida (`broadcast_recipient`), segment catalog/lead/identity dan
  RPC bilan olinadi. Outbox kerak emas; har sotuvchiga xabar baribir `processOnce` bilan — consumer
  `notification.broadcast`, `eventId` = `broadcast:<xabar id>:<sotuvchi id>` (uzilgan bo‘lak qayta ishlansa ikkinchi
  xabar yo‘q). Batafsil — `docs/BE-87-OMMAVIY-XABAR.md`.
- Eski marketplace hodisalari (`payment.paid`, `order.created`, `return.status-changed`,
  `product.hidden`, `catalog.product.changed` va boshqalar) — lid-sotuvga tegishli emas, bu hujjatga kirmaydi.

### Qabul qilish: `ReliableRmqServer`

Hamma servis `rmqServer(...)` orqali `ReliableRmqServer` ni ishga tushiradi
(`libs/common/src/messaging/reliable-rmq.server.ts`).

- **Tasdiq (ack) handler muvaffaqiyatli tugagandan keyin.** Server `noAck: false` bilan ishlaydi.
- **Xatoda qayta urinish.** Xabar nusxasi `<navbat>.retry` ga yoziladi va urinish soni `x-elchi-attempt` sarlavhasida
  oshadi. Retry navbatining TTL i 10 s (`RMQ_DEFAULT_RETRY_DELAY_MS`); TTL tugagach xabar asosiy navbatga qaytadi.
  Asl xabar broker nusxani tasdiqlagandan keyin ack qilinadi.
- **3 urinishdan keyin DLQ.** `RMQ_DEFAULT_MAX_ATTEMPTS = 3`, birinchi urinish ham hisobga kiradi. Keyin xabar
  `requeue: false` bilan rad etiladi va `<navbat>.dlq` ga tushadi. DLQ da xabar 14 kun turadi (`RMQ_DLQ_TTL_MS`).
  Qaytarish — `npm run ops:rmq-dlq-replay`.
- **notification-service — 1 urinish** (`apps/notification-service/src/main.ts`, `{ maxAttempts: 1 }`). Sababi: qayta
  urinishda SMS yoki email ikki marta ketishi mumkin. Birinchi xatoda xabar `notification_queue_v2.dlq` ga tushadi.
- **Handleri yo‘q hodisa** logga yoziladi va ack qilinadi — xabar tashlanadi, DLQ ga tushmaydi.
- **O‘qib bo‘lmaydigan xabar** to‘g‘ridan-to‘g‘ri DLQ ga tushadi.
- **Iste’molchi o‘lib, xabar qayta yetkazilsa**, bu urinish hisoblanmaydi: sanoq faqat sarlavhada.
- **Kanal yopiq bo‘lsa**, ack xatosi ushlanadi va logga yoziladi. Jarayon yiqilmaydi, broker xabarni qayta yetkazadi.
- **So‘rov (RPC)** javob yuborilgandan keyin ack qilinadi; xato javob ham javob hisoblanadi.
- Navbatlar `durable`, xabarlar `persistent`, prefetch 200 (`RMQ_PREFETCH_COUNT`).

## Hodisalar

### `lead.confirmed`

**Qachon:** operator lidga «Tasdiqlandi» natijasini yozdi. Checkout shu liddan buyurtma yaratadi.

**Yuboruvchi:** lead-service, `LeadQueueService.enqueueConfirmed` (`apps/lead-service/src/lead-queue.service.ts`).
Outbox, agregat `lead`; lead relay orqali `checkout_queue_v2` ga.

**Maydonlar** — `LeadConfirmedEvent` (`libs/common/src/dto/lead-events.dto.ts`):

| Maydon | Turi | Ma’nosi |
|---|---|---|
| `eventId` | string | Hodisa ID si (takrorni tashlash uchun) |
| `leadId` | string | Lid |
| `source` | `LeadSource` | Manba: `LANDING` (sotuvchi sahifasi), `SITE` (asosiy sayt), `API` (sotuvchi lid API si) |
| `streamId` | string \| null | Sotuvchi sahifasi |
| `affiliateId` | string \| null | Sotuvchi |
| `productId` | string | Mahsulot |
| `quantity` | number | Soni |
| `salePrice` | number | Mijozga aytilgan tovar narxi, butun so‘m (sahifadagi narx) |
| `customerName` | string | Mijoz ismi |
| `customerPhone` | string | Telefon, `+998XXXXXXXXX` |
| `regionSoato` | string | Viloyat SOATO kodi |
| `districtSoato` | string | Tuman SOATO kodi |
| `addressLine` | string | Ko‘cha va uy (telefonsiz) |
| `whereDeliver` | `ADDRESS` \| `CENTER` | Eshikkacha yoki markazgacha |
| `confirmedBy` | string | «Tasdiqlandi» ni yozgan operator |
| `addressConfirmedBy` | string \| null | Manzilni tasdiqlagan operator (BE-38) |
| `confirmedAt` | string | Tasdiq vaqti, ISO 8601 |

**Qabul qiluvchi:** checkout-service, `LeadOrderController.onLeadConfirmed`
(`apps/checkout-service/src/lead-order.controller.ts`) → `LeadOrderService.onLeadConfirmed`. So‘rov
`checkout.lead_order_request` ga takrorsiz yoziladi (`ON CONFLICT DO NOTHING`) va checkoutning o‘z cronida qayta
urinish bilan ishlanadi. Buyurtma yaratilmasa — `order.create-failed`.

### `order.create-failed`

**Qachon:** checkout `lead.confirmed` dan buyurtma yarata olmadi. Lid yo‘qolmaydi: operator navbatiga qaytadi.

**Yuboruvchi:** checkout-service, `LeadOrderService.recordCreateFailed`
(`apps/checkout-service/src/lead-order.service.ts`). Outbox, agregat `lead`; checkout relay orqali `lead_queue_v2` ga.

**Maydonlar** — `OrderCreateFailedEvent` (`libs/common/src/dto/lead-events.dto.ts`):

| Maydon | Turi | Ma’nosi |
|---|---|---|
| `eventId` | string | Hodisa ID si |
| `leadId` | string | Lid |
| `reason` | `OrderCreateFailedReason` | `OUT_OF_STOCK` (band qilinmadi), `OFFER_UNAVAILABLE`, `PRICE_CHANGED`, `INVALID_ORDER` |
| `at` | string | Vaqt, ISO 8601 |

**Qabul qiluvchi:** lead-service, `LeadQueueController.orderCreateFailed`
(`apps/lead-service/src/lead-queue.controller.ts`) → `LeadQueueService.onOrderCreateFailed`. Holat bo‘yicha takrorga
chidamli: lid «Tasdiqlandi» da va buyurtmasiz bo‘lsagina o‘zgaradi.

### `order.status.changed`

**Qachon:** lid buyurtmasi yaratildi (`CONFIRMED`) yoki holati T5 bo‘yicha o‘zgardi. Hodisada iste’molchiga kerakli
hamma ma’lumot bor — ular checkout bazasiga murojaat qilmaydi.

**Yuboruvchi:** checkout-service, `LeadOrderStatusService.emit`
(`apps/checkout-service/src/lead-order-status.service.ts`). Outbox, agregat `sales_order`; checkout relay orqali
`finance_queue_v2`, `lead_queue_v2`, `integration_queue_v2`, `notification_queue_v2` ga. `dev` dagi yuborish joylari:

- buyurtma yaratilganda — `CONFIRMED` (`LeadOrderService.create`);
- ombor: birinchi to‘g‘ri skaner — `PICKING`, qadoq — `PACKED`, topshirish akti — `HANDED_TO_ELCHI`
  (`apps/checkout-service/src/fulfillment.service.ts`);
- bekor qilish — `CANCELLED` (RPC `checkout.order.cancel`);
- qaytganni saralash — `RETURNED_GRADED` (RPC `checkout.order.transition`, gateway `warehouse/returns/:orderId/grade`).

Elchi holatlari (`IN_TRANSIT`, `DELIVERED`, `REMITTED`, `REFUSED`, `RETURNING`) — Elchi webhooki (BE-21), pastda.
Qaytarish so‘rovi (`RETURN_REQUESTED` → `RETURNING` yoki `DELIVERED`) — BE-44.
«Yopildi» (`REMITTED` → `SETTLED`) — qaytarish muddati (`RETURN_WINDOW_DAYS`) tugagach checkout’ning soatlik jarayoni
(BE-69, `LeadOrderSettleService`, aktor `SYSTEM`; `docs/BE-69-YOPILDI.md`).

**Maydonlar** — `OrderStatusChangedEvent` (`libs/common/src/dto/order-events.dto.ts`):

| Maydon | Turi | Ma’nosi |
|---|---|---|
| `eventId` | string | Hodisa ID si |
| `orderId` | string | Lid buyurtmasi ID si |
| `orderNumber` | string | Odamga ko‘rinadigan raqam, masalan `L-1183` |
| `leadId` | string \| null | Lid; liddan bo‘lmagan buyurtmada `null` |
| `source` | `LANDING` \| `SITE` \| `API` | Manba |
| `streamId` | string \| null | Sotuvchi sahifasi |
| `affiliateId` | string \| null | Sotuvchi |
| `wholesalerId` | string \| null | Optovik |
| `status` | `LeadOrderStatus` | Yangi holat |
| `previousStatus` | `LeadOrderStatus` \| null | Oldingi holat; yaratilganda `null` |
| `recipient` | obyekt | Operator tasdiqlagan qabul qiluvchi: `name`, `phone` (`+998XXXXXXXXX`), `regionSoato`, `districtSoato`, `addressLine`, `whereDeliver` |
| `items[]` | massiv | Tovar qatorlari, pastda |
| `delivery.mode` | `SEPARATE` \| `PARTIAL` \| `FREE` | Yetkazishni ko‘rsatish rejimi |
| `delivery.cost` | number | Mijozga ko‘rsatilgan yetkazish, so‘m (to‘liq Elchi’ga ketadi) |
| `delivery.elchiTariff` | number, ixtiyoriy | Jami og‘irlik bo‘yicha Elchi tarifi — platforma Elchi’ga to‘laydi |
| `codAmount` | number | Kuryer mijozdan oladigan summa, butun so‘m |
| `parcel` | obyekt \| null | Elchi posilkasi: `shipmentId`, `trackingUrl`; yaratilguncha `null` |
| `confirmedBy` | string \| null, ixtiyoriy | BE-81: lidni tasdiqlagan operator (YaTT operator haqi uchun); mijoz SMS bilan tasdiqlagan — `null`; eski hodisada yo‘q |
| `confirmedAt` | string \| null, ixtiyoriy | BE-81: lid tasdiqlangan vaqt, ISO 8601 |
| `occurredAt` | string | Vaqt, ISO 8601 |

`items[]` qatori:

| Maydon | Turi | Ma’nosi |
|---|---|---|
| `productId` | string | Mahsulot |
| `wholesalerId` | string \| null, ixtiyoriy | Shu tovar optovigi; bo‘lmasa buyurtmadagi |
| `sku` | string \| null | SKU |
| `name` | string | Nomi |
| `quantity` | number | Soni |
| `weightGrams` | number \| null | Bir dona og‘irligi, gramm |
| `approvedPrice` | number | Tasdiqlangan narx, bir dona |
| `basePrice` | number | Optovik bazaviy narxi, bir dona |
| `salePrice` | number | Sotuv narxi, bir dona (ustama = sotuv − tasdiqlangan) |
| `split.affiliateFee` | number | Sotuvchi haqi, qator uchun jami |
| `split.callCenterFee` | number | Qo‘ng‘iroq markazi, qator uchun jami |
| `split.hiddenDelivery` | number | Narxga yashirilgan yetkazish, qator uchun jami |
| `split.platformService` | number, ixtiyoriy | Tekshiruv uchun; berilsa moliya hisoblagan qoldiqqa teng bo‘lishi kerak |

`LeadOrderStatus`: `CONFIRMED`, `PICKING`, `PACKED`, `HANDED_TO_ELCHI`, `IN_TRANSIT`, `DELIVERED`, `REMITTED`,
`RETURN_REQUESTED`, `SETTLED`, `REFUSED`, `RETURNING`, `RETURNED_GRADED`, `CANCELLED`.

**Qabul qiluvchilar:**

| Servis | Handler | Nima qiladi |
|---|---|---|
| finance-service | `LedgerController.orderStatusChanged` (`apps/finance-service/src/ledger/ledger.controller.ts`) → `LedgerService.onOrderStatusChanged` | Faqat `DELIVERED` va `REFUSED` da moliya jurnaliga yozadi; `processOnce`, consumer `finance.order-status` |
| lead-service | `LeadStatsController.orderStatusChanged` (`apps/lead-service/src/lead-stats.controller.ts`) → `LeadOrderService.onOrderStatusChanged` | Lidda buyurtma holatini yangilaydi (statistika, postback, Meta CAPI); `processOnce`, consumer `lead.order-status` |
| elchi-integration | `ElchiIntegrationController.onOrderStatusChanged` (`apps/elchi-integration/src/elchi-integration.controller.ts`) → `ParcelService.onOrderStatusChanged` | `CONFIRMED` — posilka so‘rovini navbatga qo‘yadi, `CANCELLED` — Elchi’da bekor qiladi; `processOnce`, consumer `elchi-parcel` |
| notification-service | `OrderSmsController.onOrderStatus` (`apps/notification-service/src/order-sms.controller.ts`) | Mijozga SMS (tasdiqlandi; yo‘lga chiqdi — trek bilan; yetkazildi) va sotuvchi kabinetiga xabar (BE-24, BE-47); bir hodisaga bitta xabar (`dedupeKey`) |

### `elchi.parcel.created`

**Qachon:** Elchi’da posilka yaratildi va QR token qaytdi.

**Yuboruvchi:** elchi-integration, `ParcelService.finishCreate` (`apps/elchi-integration/src/parcel.service.ts`).
Outbox, agregat `order`; `eventId` = `elchi.parcel.created:<orderId>` (bitta buyurtmaga bitta). Elchi relay orqali
`checkout_queue_v2` ga.

**Maydonlar** — `ElchiParcelCreatedEvent` (`libs/common/src/dto/order-events.dto.ts`):

| Maydon | Turi | Ma’nosi |
|---|---|---|
| `eventId` | string | Hodisa ID si |
| `orderId` | string | Lid buyurtmasi |
| `shipmentId` | string | Elchi posilka raqami |
| `qrCodeToken` | string \| null | Yorliqdagi QR |
| `trackingUrl` | string \| null | Kuzatish havolasi |
| `toBePaid` | number \| null | Elchi `to_be_paid`, butun so‘m |
| `createdAt` | string | Vaqt, ISO 8601 |

**Qabul qiluvchi:** checkout-service, `FulfillmentController.parcelCreated`
(`apps/checkout-service/src/fulfillment.controller.ts`) → `ElchiParcelEventsService.onCreated`: posilkaga Elchi
raqami, QR, kuzatish havolasi va `to_be_paid` yoziladi. `processOnce`, consumer `checkout.elchi-parcel`.

### `elchi.parcel.failed`

**Qachon:** posilka yaratilmadi — qo‘lda ko‘rish kerak.

**Yuboruvchi:** elchi-integration, `ParcelService.recordFailed` (`apps/elchi-integration/src/parcel.service.ts`).
Outbox, agregat `order`; Elchi relay orqali `checkout_queue_v2` ga.

**Maydonlar** — `ElchiParcelFailedEvent` (`libs/common/src/dto/order-events.dto.ts`):

| Maydon | Turi | Ma’nosi |
|---|---|---|
| `eventId` | string | Hodisa ID si |
| `orderId` | string | Lid buyurtmasi |
| `reason` | `DISTRICT_NOT_FOUND` \| `ELCHI_REJECTED` \| `INVALID_EVENT` | Sabab: tuman topilmadi, Elchi rad etdi, `order.status.changed` to‘liq emas |
| `message` | string | Tafsilot |
| `at` | string | Vaqt, ISO 8601 |

**Qabul qiluvchi:** checkout-service, `FulfillmentController.parcelFailed` → `ElchiParcelEventsService.onFailed`:
posilka holati `FAILED`, xato matni «sabab: xabar» ko‘rinishida (yig‘ish ro‘yxatida `parcel.error`). Bekor qilingan
posilkaga tegmaydi.

### `elchi.parcel.cancelled` va `elchi.parcel.cancel-failed`

**Qachon:** buyurtma bekor qilingandan keyin Elchi posilkani bekor qildi (`cancelled`) yoki bekor qilmadi, masalan
yetkazilgan (`cancel-failed`).

**Yuboruvchi:** elchi-integration, `ParcelService.recordCancelResult` (`apps/elchi-integration/src/parcel.service.ts`).
Outbox, agregat `order`; Elchi relay orqali `checkout_queue_v2` ga. Elchi’ga murojaatsiz bekor qilinganda hodisa
yo‘q.

**Maydonlar** — `ElchiParcelCancelResultEvent` (`libs/common/src/dto/order-events.dto.ts`), ikkalasida bir xil:

| Maydon | Turi | Ma’nosi |
|---|---|---|
| `eventId` | string | Hodisa ID si |
| `orderId` | string | Lid buyurtmasi |
| `shipmentId` | string \| null | Elchi posilka raqami |
| `message` | string \| null | `cancel-failed` da Elchi javobi |
| `at` | string | Vaqt, ISO 8601 |

**Qabul qiluvchi:** checkout-service, `FulfillmentController.parcelCancelled` / `parcelCancelFailed` →
`ElchiParcelEventsService.onCancelled` / `onCancelFailed`: posilka holati `CANCELLED` yoki `CANCEL_FAILED`.

### `fraud.fee.hold`, `fraud.fee.release`, `fraud.fee.cancel`

**Qachon** (BE-35):

- `hold` — admin «haqni ushlash» qarori yoki soatlik tekshiruv sotuvchining o‘z raqamidan buyurtmani topdi; sotuvchi
  haqi tekshiruvgacha ushlanadi;
- `release` — admin haqni qo‘yib yubordi yoki hodisani yopdi; BE-65: `fee_hold_auto_release = 1` bo‘lsa — tizim haqni
  `fee_hold_max_days` (sukut 30) kundan keyin avtomatik qo‘yib yuboradi (choralar tarixida RELEASE_FEE, `actorId: null`);
- `cancel` — sotuvchi bloklandi; ushlangan hamma haq bekor qilinadi.

**Yuboruvchi:** lead-service, `FraudService` (`holdFee`, `releaseFee`, `decide`; `apps/lead-service/src/fraud.service.ts`).
Outbox, agregat `fraud`; lead relay orqali `finance_queue_v2` ga.

**Maydonlar** — `FraudFeeEvent` (`libs/common/src/dto/lead-events.dto.ts`):

| Maydon | Turi | Ma’nosi |
|---|---|---|
| `eventId` | string | Hodisa ID si |
| `incidentId` | string \| null | Firibgarlik hodisasi |
| `affiliateId` | string | Sotuvchi |
| `leadIds` | string[] | Lidlar; `cancel` da — sotuvchining ushlangan hamma lidi |
| `reason` | string | Sabab |
| `at` | string | Vaqt, ISO 8601 |

**Qabul qiluvchi:** finance-service, `LedgerController.feeHold` / `feeRelease` / `feeCancel`
(`apps/finance-service/src/ledger/ledger.controller.ts`) → `LedgerService.onFeeHold` (holat `HELD`, `RELEASED`,
`CANCELLED`; `CANCELLED` — yakuniy). `processOnce`, consumer `finance.fraud-fee-held|released|cancelled`.

### `fraud.measure.applied`

**Qachon:** admin sotuvchiga chora qo‘lladi: ogohlantirish, sahifani to‘xtatish yoki bloklash. Sotuvchiga xabar
borishi kerak. BE-55: admin sahifani firibgarlik hodisasisiz, «Sahifalar» ro‘yxatidan to‘xtatganda ham
(`incidentId: null`, `action: STOP_STREAM`); qayta ochishda hodisa chiqmaydi.

**Yuboruvchi:** lead-service, `FraudService.measure` (`apps/lead-service/src/fraud.service.ts`) va
`AdminStreamService.stop` (`apps/lead-service/src/admin-stream.service.ts`, agregat ID — sahifa ID si). Outbox, agregat
`fraud`; lead relay orqali `notification_queue_v2` ga.

**Maydonlar** — `FraudMeasureEvent` (`libs/common/src/dto/lead-events.dto.ts`): `eventId`, `incidentId` (string \|
null), `affiliateId`, `streamId` (string \| null), `streamCode` (string \| null, BE-66; eski hodisalarda yo‘q),
`action` (`WARN`, `STOP_STREAM` yoki `BLOCK_AFFILIATE`), `reason`, `at` (ISO 8601).

**Qabul qiluvchi:** notification-service, `LeadMessagesController.onFraudMeasure`
(`apps/notification-service/src/lead-messages.controller.ts`, BE-66). `processOnce` (`notification.processed_event`,
consumer `notification.fraud-measure`): takror hodisa ikkinchi xabar yaratmaydi.
- Sotuvchiga (`affiliateId`) kabinet xabari, tur `fraud_measure`: sarlavha — chora («Ogohlantirish», «Sahifa
  to‘xtatildi», «Hisobingiz bloklandi»), matnda sahifa kodi (bo‘lsa) va admin yozgan sabab; `data` — `action`,
  `streamId`, `streamCode`. Matnlar — `apps/notification-service/src/lead-messages.ts` [taklif].
- SMS — faqat `STOP_STREAM` va `BLOCK_AFFILIATE` da va `FRAUD_MEASURE_SMS=on` bo‘lsa (ega hali tasdiqlamagan [taklif],
  sukut o‘chiq). Sotuvchining kirish raqamiga (identity `identity.user.admin-get`), qisqa matn, sababsiz; alohida
  xabar `user_id` siz (tur `fraud_measure_sms`) — kabinet ro‘yxatida ikki marta chiqmaydi. Raqam olinmasa SMS ketmaydi,
  kabinet xabari baribir yoziladi.
- Boshqa `action` yoki noto‘g‘ri `eventId`/`affiliateId` — logga yoziladi va tashlanadi.

Sotuvchi o‘z choralarini kabinetda ham ko‘radi: `GET /affiliate/measures` (tarix) va
`GET /affiliate/measures/overview` (joriy jazo, ushlangan haq, sahifalar sifati) — BE-66.

### `fraud.fee.overdue`

**Qachon** (BE-65, TC3; EQ-17 [taklif]): sotuvchi haqi `fee_hold_max_days` (sukut 30) kundan ortiq ushlab turildi.
Soatlik firibgarlik tekshiruvi (`FraudService.checkOverdueHolds`) topadi; har ushlash (`fraud_action` dagi HOLD_FEE
qatori) bir marta — `lead.fraud_hold_overdue`. Bir tekshiruvda topilganlar bitta hodisaga yig‘iladi (rejim bo‘yicha).

- `REMIND` (sukut, `fee_hold_auto_release = 0`) — haq qo‘yib yuborilmaydi, adminga qaror kerakligi eslatiladi;
- `RELEASED` (`fee_hold_auto_release = 1`) — haq avtomatik qo‘yib yuborildi (shu tranzaksiyada `fraud.fee.release`
  ham moliyaga ketadi). Hodisasiz (hodisa ID si yo‘q) ushlash avtomatik qo‘yib yuborilmaydi — eslatma bo‘ladi.

**Yuboruvchi:** lead-service, `FraudService.checkOverdueHolds` (`apps/lead-service/src/fraud.service.ts`). Outbox, agregat
`fraud`; lead relay orqali `notification_queue_v2` ga.

**Maydonlar** — `FraudFeeOverdueEvent` (`libs/common/src/dto/lead-events.dto.ts`):

| Maydon | Turi | Ma’nosi |
|---|---|---|
| `eventId` | string | Hodisa ID si (UUID) |
| `mode` | `REMIND` \| `RELEASED` | Eslatma yoki avtomatik qo‘yib yuborildi |
| `maxDays` | number | Amaldagi `fee_hold_max_days` |
| `holds` | object[] | `leadId`, `affiliateId`, `incidentId` (string \| null), `heldAt` (ISO 8601), `days` |
| `at` | string | Tekshiruv vaqti, ISO 8601 |

**Qabul qiluvchi:** notification-service, `LeadMessagesController.onFeeOverdue`
(`apps/notification-service/src/lead-messages.controller.ts`). `processOnce` (consumer `notification.fraud-fee-overdue`):
har faol ADMIN va SUPERADMIN ga (identity `identity.user.active-by-role`) panel xabari, tur `fraud_fee_overdue`;
matnda lid raqamlari (ko‘pi bilan 10 ta, qolgani «yana N ta») va kunlar, mijoz ma’lumoti yo‘q; `data` — `mode`,
`maxDays`, `leadIds`. Faol admin yo‘q — logda; noto‘g‘ri hodisa — logga yoziladi va tashlanadi.

### `lead.callback.reminder`

**Qachon:** rejalashtirilgan qayta qo‘ng‘iroqqa 5 daqiqadan kam qoldi (8-qoida). Har daqiqadagi cron tekshiradi.

**Yuboruvchi:** lead-service, `LeadQueueService.sweep` (`apps/lead-service/src/lead-queue.service.ts`). Outbox, agregat
`lead`; lead relay orqali `notification_queue_v2` ga.

**Maydonlar** — `CallbackReminderEvent` (`libs/common/src/dto/lead-events.dto.ts`, BE-66): `eventId`, `leadId`,
`operatorId`, `callbackAt` (ISO 8601).

**Qabul qiluvchi:** notification-service, `LeadMessagesController.onCallbackReminder`
(`apps/notification-service/src/lead-messages.controller.ts`, BE-66). `processOnce` (`notification.processed_event`,
consumer `notification.callback-reminder`). Operatorga (`operatorId`) panel xabari, tur `lead_callback_reminder`:
«Qayta qo‘ng‘iroq vaqti yaqin» — lid raqami va qo‘ng‘iroq vaqti (Toshkent, `HH:mm`; boshqa kun bo‘lsa `dd.MM HH:mm`);
`data` — `leadId`, `callbackAt`. Mijoz ismi va raqami yo‘q. Operator xabarni `GET /notifications` da ko‘radi.

### `order.returned`

**Qachon:** yetkazilgandan keyin qaytarish tasdiqlandi — moliya yozuvlarini qaytaradi (BE-44 → BE-22). Bir qaytarish
so‘roviga bir marta.

**Yuboruvchi:** checkout-service, `LeadReturnService` (`apps/checkout-service/src/lead-return.service.ts`). Outbox,
holat bilan bitta tranzaksiyada; checkout relay `finance_queue_v2` ga yuboradi.

**Maydonlar** — `OrderReturnedEvent` (`libs/common/src/dto/order-events.dto.ts`): `eventId`, `orderId`,
`returnRequestId`, `items[]` (`productId`, `quantity` — to‘liq qaytgan qatorlar), `occurredAt` (ISO 8601).

**Qabul qiluvchi:** finance-service, `LedgerController.orderReturned` → `LedgerService.onOrderReturned`;
`processOnce`, consumer `finance.order-returned`.

### `finance.cod.settled`

**Qachon:** Elchi buyurtma pulini o‘tkazdi. Moliya yozuvlari `HOLD` dan `AVAILABLE` ga o‘tadi va sverka qilinadi.

Qabul qiluvchi faqat `schemaVersion: 2` ni ishlaydi:

- **1-versiya** (eski marketplace, `cod_reconciliation`) — BE-70 da yuboruvchi ham, qabul qiluvchi ham o‘chirildi;
  versiyasiz hodisa kelib qolsa finance-service ogohlantirish yozib tashlaydi (`docs/BE-70-ESKI-KOD-TOZALASH.md`).
- **2-versiya** — lid-sotuv. `FinanceRemittanceEvent` (`libs/common/src/dto/order-events.dto.ts`):

| Maydon | Turi | Ma’nosi |
|---|---|---|
| `schemaVersion` | `2` | Versiya |
| `eventId` | string | Hodisa ID si |
| `orderId` | string | Lid buyurtmasi |
| `shipmentId` | string \| null | Elchi posilka raqami |
| `elchiStatus` | `paid` \| `partly_paid` \| `closed` | To‘liq, qisman o‘tkazildi yoki yopildi |
| `collectedFromCustomer` | number | Mijozdan yig‘ilgan summa |
| `elchiFee` | number | Elchi haqi |
| `marketPaidAmount` | number | Marketga to‘langan summa |
| `refusalFee` | number \| null, ixtiyoriy | Rad etilgan posilka uchun Elchi ushlagan summa |
| `occurredAt` | string | Vaqt, ISO 8601 |

2-versiyani yuboruvchi — checkout `ElchiLeadWebhookService` (BE-21, pastda).

**Qabul qiluvchi:** finance-service, `FinanceController.codSettled` (`apps/finance-service/src/finance.controller.ts`):
`schemaVersion === 2` — `LedgerService.onRemittance` (`processOnce`, consumer `finance.remittance`), aks holda eski
`FinanceService.processCodSettled`.

### `inventory.lot.blocked`

**Qachon:** partiya muddatiga 60 kundan kam qoldi va sotuvdan chiqdi. Qabulda va har kuni 08:00 da (Toshkent)
tekshiriladi.

**Yuboruvchi:** inventory-service, `InboundService.notifyBlocked` (`apps/inventory-service/src/inbound.service.ts`).
**Outboxsiz (istisno, BE-68)**, `notification_queue_v2` ga to‘g‘ridan-to‘g‘ri `emit` (5 s kutish). Avval partiyaga
«xabar berildi» belgisi qo‘yiladi; `emit` yiqilsa belgi olib tashlanadi va hodisa keyingi kunlik tekshiruvda qayta
yuboriladi — yo‘qolmaydi.

**Maydonlar** — `LotBlockedEvent` (`libs/common/src/dto/warehouse-inbound.dto.ts`): `eventId` (UUID, BE-68), `lots[]` —
`lotId` (ombor partiyasi, `stock_lot`), `sku`, `productName`, `batch` (string \| null), `expiryDate`, `sellableUntil`
(muddat − 60 kun), `quantity`. Yacheykalarga bo‘lingan partiya (BE-59) — bitta element, jami dona bilan. BE-58 dan har partiyada yana: `wholesalerId` (partiya egasi), `wholesalerLotId` (kabinet
partiyasi — postavka qatori, `GET /wholesaler/stock/lots` dagi `id`), `lotNumber` (`PS-…`), `productId`. Eski hodisada
ular yo‘q — faqat admin xabari.

**Qabul qiluvchilar** (notification-service, bitta hodisa ikkala handlerga):
- `NotificationEventsController.lotBlocked` (`apps/notification-service/src/notification-events.controller.ts`) — admin
  va superadminlarga bitta ro‘yxat xabari (`lot_blocked`); bir hodisaga bir marta (`processOnce`, consumer
  `notification.lot-blocked`).
- `LotExpiryMessagesController.onLotBlocked` (`apps/notification-service/src/lot-expiry-messages.controller.ts`, BE-58) —
  partiyalar optovik bo‘yicha guruhlanadi, har optovik kabineti egasiga (katalog `catalog.shop.get-by-id`) faqat o‘z
  partiyalari, partiyaga bitta xabar (`lot_blocked_wholesaler`, shablon, faqat kabinet). `processOnce` (consumer
  `notification.lot-blocked.wholesaler`) va `dedupeKey` `lot:<stockLotId>:blocked:user:<egasi>`. Egasi yo‘q yoki optovik
  topilmadi — o‘sha optovikka xabar yo‘q (log); katalog ishlamasa — xato, hodisa qayta urinishga (admin xabari
  takrorlanmaydi — o‘z belgisi bor).

### `inventory.lot.expiry-warning`

**Qachon:** sotuvdagi partiyaning sotuvdan chiqishiga `LOT_EXPIRY_WARNING_DAYS` (14 [taklif], ega savoli 87) kun yoki
kam qoldi: `bugun ≤ sellable_until ≤ bugun + 14`, qoldig‘i > 0 (Toshkent kuni). Har kuni 08:00 da (Toshkent), bir
nusxada (`runAsLeader`, qulf `inventory-lot-expiry-warning`); qabuldayoq shunday partiya — qabul tranzaksiyasida
(`InboundService.receive`, kunlik ishni kutmaydi). Partiyaga bir marta.

**Yuboruvchi:** inventory-service, `recordLotExpiryWarnings` (`apps/inventory-service/src/lot-expiry-warning.service.ts`;
kunlik `LotExpiryWarningService.warnExpiring` va qabul). **Outbox** (BE-68 tartibi): partiyaga
`stock_lot.expiry_warned_at` belgisi va hodisa bitta tranzaksiyada (migratsiya `1800000005800-lot-expiry-warning`),
agregat `stock_lot`; `InventoryOutboxRelayService` `notification_queue_v2` ga yuboradi. Rollback bo‘lsa belgi ham yo‘q —
keyingi ishga tushishda qayta tanlanadi; belgi bor partiya qayta tanlanmaydi (ertasi kuni ham). Sotuvdan chiqqan partiya
ogohlantirilmaydi — uning xabari `inventory.lot.blocked`.

**Maydonlar** — `LotExpiryWarningEvent` (`libs/common/src/dto/warehouse-inbound.dto.ts`):

| Maydon | Tur | Izoh |
|---|---|---|
| `eventId` | string | `lot-expiry-warning:<stockLotId>` — barqaror, partiyaga bitta |
| `wholesalerId` | string | Partiya egasi optovik |
| `lotId` | string | Kabinet partiyasi — postavka qatori ID si (`GET /wholesaler/stock/lots` dagi `id`) |
| `stockLotId` | string | Ombor partiyasi (`stock_lot`, admin «Muddat» ro‘yxati) |
| `lotNumber` | string | Postavka raqami `PS-…` |
| `productId`, `productName`, `sku` | string | Tovar |
| `batch` | string \| null | Seriya |
| `expiryDate`, `sellableUntil` | string | `YYYY-MM-DD`; `sellableUntil` — oxirgi sotuv kuni (muddat − 60 kun) |
| `daysLeft` | number | `sellableUntil` − bugun, 0…14 |
| `quantity` | number | Partiya qoldig‘i (yacheykalarga bo‘lingan bo‘lsa — hamma bo‘laklar, BE-59) |

**Qabul qiluvchi:** notification-service, `LotExpiryMessagesController.onLotExpiryWarning`
(`apps/notification-service/src/lot-expiry-messages.controller.ts`) — optovik kabineti egasiga xabar
(`lot_expiry_warning`, shablon, faqat kabinet); `processOnce` (consumer `notification.lot-expiry-warning`) va `dedupeKey`
`lot:<stockLotId>:expiry-warning:user:<egasi>`. Egasi yo‘q, optovik topilmadi yoki hodisa buzilgan — xabar yo‘q (log);
katalog ishlamasa — xato (qayta urinish, keyin DLQ).

Ikkala optovik xabarining `data` si: `lotId` (kabinet partiyasi), `stockLotId`, `lotNumber`, `productId`, `expiryDate`,
`sellableUntil`, `quantity` (ogohlantirishda `daysLeft` ham) va `returnRequest {label: 'Qaytarib olishni so‘rash',
method: 'POST', path: '/wholesaler/stock/lots/<lotId>/return-request'}` — BE-25/BE-57 dagi qaytarib olish so‘rovi.

### `inventory.lot.stale-weekly`

**Qachon:** har dushanba 09:00 (Toshkent) [taklif], bir nusxada (`runAsLeader`, qulf `inventory-stale-lots-weekly`);
admin `POST /admin/inventory/stale-lots/notify` bilan ham (o‘sha qulf ostida). Har optovikka — uning 90 kundan beri
sotilmagan partiyalari (BE-98, TZ 6.6 OMB-8): `RECEIVED`/`DISCREPANCY` postavka qatori, sotuvda (`ON_SALE`) va qoldig‘i
bor, `bugun − max(qabul kuni, SKU ning oxirgi COMMIT kuni) ≥ 90` (Toshkent kuni) [taklif]. Ochiq qaytarib olish so‘rovi
(`REQUESTED`/`SCHEDULED`) bor partiya kirmaydi. Optovikka haftasiga bitta: shu hafta xabar olgan optovik qayta
tanlanmaydi (takroriy ishga tushirish ikkinchi xabar bermaydi).

**Yuboruvchi:** inventory-service, `recordStaleLotsWeekly` (`apps/inventory-service/src/stale-lots.service.ts`; ish —
`StaleLotsService.notifyNow`). **Outbox** (BE-68 tartibi): optovik bo‘yicha alohida tranzaksiya — `stale_lot_notice`
qatorlari (partiya + hafta, UNIQUE; migratsiya `1800000009800-stale-lot-notice`) va hodisa birga, agregat `wholesaler`;
`InventoryOutboxRelayService` `notification_queue_v2` ga yuboradi. Rollback bo‘lsa belgi ham yo‘q — keyingi ishga
tushishda qayta tanlanadi.

**Maydonlar** — `StaleLotsWeeklyEvent` (`libs/common/src/dto/stale-lots.dto.ts`):

| Maydon | Tur | Izoh |
|---|---|---|
| `eventId` | string | `stale-lots:<wholesalerId>:<weekStart>` — barqaror, optovikka haftasiga bitta |
| `wholesalerId` | string | Partiyalar egasi optovik |
| `weekStart` | string | Hafta dushanbasi `YYYY-MM-DD` (Toshkent) |
| `staleDays` | number | 90 (`STALE_LOT_DAYS`) |
| `lotCount`, `quantity` | number | Xabardagi jami partiya va dona |
| `lots[]` | array | Eng uzoq sotilmagani avval, ko‘pi bilan 50 ta (`STALE_LOTS_EVENT_LINES`) |
| `lots[].lotId` | string | Kabinet partiyasi — postavka qatori ID si (`return-request` yo‘li) |
| `lots[].lotNumber` | string | Postavka raqami `PS-…` |
| `lots[].productId`, `productName`, `sku` | string | Tovar |
| `lots[].batch` | string \| null | Seriya |
| `lots[].onHand` | number | Partiya qoldig‘i |
| `lots[].receivedOn`, `lastSaleOn` | string, string \| null | `YYYY-MM-DD`; SKU sotilmagan — `lastSaleOn` null |
| `lots[].daysWithoutSale` | number | Sotuvsiz kunlar (≥ 90) |

**Qabul qiluvchi:** notification-service, `StaleLotsMessagesController.onStaleLotsWeekly`
(`apps/notification-service/src/stale-lots-messages.controller.ts`) — optovik kabineti egasiga bitta xabar
(`lot_stale_weekly`, shablon, faqat kabinet); `processOnce` (consumer `notification.lot-stale-weekly`) va `dedupeKey`
`stale-lots:<optovik>:<hafta>:user:<egasi>`. `data`: `weekStart`, `staleDays`, `lotCount`, `quantity`, `listPath`
(`/wholesaler/stock/stale-lots`) va `lots[]` (`lotId`, `lotNumber`, `productId`, `onHand`, `daysWithoutSale`,
`lastSaleOn`, `returnRequest {label, method: 'POST', path: '/wholesaler/stock/lots/<lotId>/return-request'}`). Egasi
yo‘q, optovik topilmadi yoki hodisa buzilgan — xabar yo‘q (log); katalog ishlamasa — xato (qayta urinish, keyin DLQ).

### `inventory.storage.daily`

**Qachon:** har Toshkent kuni, 90 kundan beri sotilmagan partiyasi bor har optovikka bitta (BE-118, TZ 6.6 OMB-9). Ish har
soat 20-daqiqada uyg‘onadi (`runAsLeader`, qulf `inventory-storage-day`), kun sanalgan bo‘lsa chiqib ketadi. O‘tkazib
yuborilgan kunlar 31 kungacha to‘ldiriladi. Saqlash narxi kiritilmagan bo‘lsa ham yuboriladi.

**Yuboruvchi:** inventory-service, `recordStorageDay` (`apps/inventory-service/src/storage-day.service.ts`). **Outbox:**
`storage_day_count` (kun + optovik) bilan bitta tranzaksiyada, agregat `wholesaler_storage`; `InventoryOutboxRelayService`
`finance_queue_v2` ga yuboradi.

**Maydonlar** — `StorageDailyEvent` (`libs/common/src/dto/storage-fee.dto.ts`): `eventId` (`storage:<optovik>:<kun>`),
`wholesalerId`, `day` (`YYYY-MM-DD`), `staleDays`, `lots[]` — hammasi, chegarasiz: `lotId`, `lotNumber`, `productId`,
`productName`, `sku`, `quantity`. Narx va summa yo‘q — moliyada.

**Qabul qiluvchi:** finance-service, `StorageFeeController.daily` → `StorageFeeService.onDaily`: kun boshidagi narx bilan
`STORAGE_FEE` jurnali va `storage_charge` qatorlari; narx yo‘q yoki 0 — yozuv yo‘q. `processOnce` (consumer
`finance.storage-daily`) va jurnal manbasi `storage:<optovik>:<kun>`. Buzilgan hodisa — `finance.event_failure`.

### `price.decision.orange`

**Qachon:** admin «to‘q sariq» narxni tasdiqladi (platforma yoki sotuvchi zarar ko‘radi, sabab majburiy).

**Yuboruvchi:** catalog-service, `PricingService.recordDecision` (`apps/catalog-service/src/pricing.service.ts`) — narx
qarori (`decide`) va BE-100 bazaviy narx so‘rovi tasdig‘i (`BasePriceRequestService.approve`). **Outbox**
(BE-68): qaror bilan bitta tranzaksiyada `catalog.outbox_event` ga, agregat `product`; `CatalogOutboxRelayService`
`notification_queue_v2` ga yuboradi. RabbitMQ yoki notification-service ishlamasa hodisa `PENDING` da kutadi.

**Maydonlar** (umumiy interfeys yo‘q): `eventId` (`price-decision:<qaror ID>`), `productId`, `productName`, `price`
(tasdiqlangan narx), `recommended` (tavsiya narx), `reason` (string \| null), `decidedBy` (admin).

**Qabul qiluvchi:** notification-service, `NotificationEventsController.priceOrange`
(`apps/notification-service/src/notification-events.controller.ts`) — faol superadminlarga xabar; bir hodisaga bir
marta (`processOnce`, consumer `notification.price-orange`).

### `inventory.inbound.received`

**Qachon:** omborchi postavkani qabul qildi (BE-17) — optovik kabinetiga xabar, brak bo‘lsa soni bilan (BE-47, TZ 6.12).

**Yuboruvchi:** inventory-service, `recordInboundReceived` (`apps/inventory-service/src/inventory.helpers.ts`). Outbox,
qabul bilan bitta tranzaksiyada, agregat `inbound_shipment`; `InventoryOutboxRelayService` `notification_queue_v2` ga.

**Maydonlar** — `InboundReceivedEvent` (`libs/common/src/dto/warehouse-inbound.dto.ts`): `shipmentId`, `number`
(postavka raqami), `wholesalerId`, `status` (`InboundShipmentStatus`), `declaredQty`, `receivedQty` (kelgan, brak bilan
birga), `defectiveQty`. Xabarda «qabul» = `receivedQty − defectiveQty` (qabul akti bilan bir xil).
`eventId` yo‘q — takror xabarni `dedupeKey` ushlaydi.

**Qabul qiluvchi:** notification-service, `CabinetMessagesController.onInboundReceived`
(`apps/notification-service/src/cabinet-messages.controller.ts`) — optovik kabinetiga xabar; bir postavkaga bitta
(`dedupeKey` = `inbound:<shipmentId>:received`).

### `inventory.offer.out-of-stock`

**Qachon:** HQ dagi sotuvga yaroqli bo‘sh qoldiq 0 bo‘ldi — band qilish, tuzatish, hisobdan chiqarish yoki partiya
muddati bloki (BE-47, TZ 6.12). (`inventory.stock_depleted` — boshqa hodisa, katalogga.)

**Yuboruvchi:** inventory-service, `recordOfferOutOfStock` (`apps/inventory-service/src/inventory.helpers.ts`). Outbox,
qoldiqni kamaytirgan amal bilan bitta tranzaksiyada, agregat `offer_stock_notice`; relay `notification_queue_v2` ga.

**Maydonlar** — `StockDepletedEvent` (`libs/common/src/dto/warehouse-inbound.dto.ts`): `variantIds[]`, `at` (ISO 8601).

**Qabul qiluvchi:** notification-service, `CabinetMessagesController.onStockDepleted` — adminlarga va shu offerda
sahifasi bor sotuvchilarga (RPC `lead.offer.affiliates`); bir kunda bir variantga har qabul qiluvchiga bitta [taklif]
(`dedupeKey` = `stock:<variantId>:<kun>:user:<userId>`).

### `inventory.offer.restocked`

**Qachon:** HQ dagi sotuvga yaroqli bo‘sh qoldiq 0 dan ko‘tarildi — postavka qabuli, qaytgan tovar, musbat tuzatish yoki
bandning bekor bo‘lishi (BE-136). `inventory.offer.out-of-stock` ning aksi.

**Yuboruvchi:** inventory-service, `recordOfferRestocked` (`apps/inventory-service/src/inventory.helpers.ts`). Outbox,
qoldiqni oshirgan amal bilan bitta tranzaksiyada, agregat `offer_stock_notice`; relay `notification_queue_v2` ga.

**Maydonlar** — `StockRestockedEvent` (`libs/common/src/dto/warehouse-inbound.dto.ts`): `variantIds[]`, `at` (ISO 8601).

**Qabul qiluvchi:** notification-service, `BackInStockController.onRestocked` — shu mahsulotni kutayotgan mijozlarga SMS.
Hodisa faqat turtki: hozirgi holat katalogdan olinadi. Takrorni obuna kaliti ushlaydi (`back-in-stock:<obuna ID>`), ya’ni
`eventId` kerak emas. Ishlanmay qolsa — 5 daqiqalik tekshiruv oladi. Batafsil — `docs/BE-136-TOPLAM-VA-QAYTGANDA-XABAR.md`.

### `inventory.lot.return-requested`

**Qachon:** optovik kabinetdan partiyani qaytarib olishni so‘radi (`POST /wholesaler/stock/lots/{id}/return-request`,
BE-25, FE-23 §9). Qoldiq o‘zgarmaydi — ishlov OMB-6 (M2).

**Yuboruvchi:** inventory-service, `recordLotReturnRequested` (`apps/inventory-service/src/inventory.helpers.ts`).
Outbox, so‘rov bilan bitta tranzaksiyada, agregat `lot_return_request`; relay `notification_queue_v2` ga.

**Maydonlar** — `LotReturnRequestedEvent` (`libs/common/src/dto/lot-return-request.dto.ts`): `requestId`, `number`
(`RR-000001`), `lotId` (postavka qatori), `lotNumber` (`PS-…`), `wholesalerId`, `productId`, `productName`, `sku`,
`quantity`, `createdAt` (ISO 8601). Izoh hodisaga kirmaydi (admin ro‘yxatida bor). `eventId` yo‘q — takrorni
`dedupeKey` ushlaydi.

**Qabul qiluvchi:** notification-service, `CabinetMessagesController.onLotReturnRequested` — admin va superadminlarga
kabinet xabari (SMS yo‘q), optovik nomi katalogdan (javob bermasa `Optovik #<id>`); bir so‘rovga har qabul qiluvchiga
bitta (`dedupeKey` = `lot-return-request:<requestId>:user:<userId>`).

### `inventory.lot.return-scheduled`, `inventory.lot.return-rejected`

**Qachon (BE-57, OMB-6):** admin yoki superadmin qaytarib olish so‘roviga qaror qildi —
`POST /admin/inventory/lot-return-requests/{id}/schedule` (olib ketish kuni; `REQUESTED` yoki `SCHEDULED` →
`SCHEDULED`) yoki `…/reject` (sabab 3…500 belgi; → `REJECTED`). O‘sha kun qayta belgilansa — o‘zgarish va hodisa yo‘q.
Ombor `REQUESTED` so‘rovni OT-aktga kiritganda ham u `SCHEDULED` bo‘ladi (kun — bugun), lekin alohida
`return-scheduled` hodisasi yozilmaydi — kun `act-ready` da.

**Yuboruvchi:** inventory-service, `LotReturnDecisionService.schedule` / `.reject`
(`apps/inventory-service/src/lot-return-decision.service.ts`) → `recordOutboxEvent` (`inventory.helpers.ts`). Outbox,
qaror bilan bitta tranzaksiyada, agregat `lot_return_request`; relay `notification_queue_v2` ga.

**Maydonlar** — `LotReturnScheduledEvent` / `LotReturnRejectedEvent` (`libs/common/src/dto/lot-return-request.dto.ts`):
umumiy `requestId`, `number` (`RR-000007`), `lotId`, `lotNumber` (`PS-…`), `wholesalerId`, `productName`, `sku`,
`quantity`; kun belgilashda `pickupDate` (`YYYY-MM-DD`, Toshkent), `rescheduled` (kun avval ham bor edi),
`scheduledAt`; rad etishda `reason` (tozalangan), `rejectedAt`. Xodim ismi kirmaydi.

**Qabul qiluvchi:** notification-service, `WholesalerReturnMessagesController.onLotReturnScheduled` /
`.onLotReturnRejected` (`apps/notification-service/src/wholesaler-return-messages.controller.ts`) — optovik kabineti
egasiga (`catalog.shop.get-by-id` → `ownerUserId`; yo‘q yoki 4xx — log, xabarsiz) kabinet xabari, SMS yo‘q [taklif]:
`lot_return_scheduled` — «Olib ketish kuni belgilandi» (kun o‘zgarsa «… o‘zgardi»): «Vitamin D3 (VIT-D3-60), partiya
PS-000098, 5 dona — olib ketish kuni 20.12.2026 (RR-000007). Vakilingiz ishonchnoma bilan omborga kelsin.»;
`lot_return_rejected` — «Qaytarib olish so‘rovi rad etildi»: «… — so‘rov RR-000007 rad etildi, partiya sotuvda qoladi.
Sabab: …». `dedupeKey` = `lot-return-request:<requestId>:scheduled:<kun>:user:<userId>` /
`lot-return-request:<requestId>:rejected:user:<userId>`. Katalog ishlamasa — xato (DLQ, `ops:rmq-dlq-replay`).

### `inventory.wholesaler-return.act-ready`, `…act-handed`, `…act-cancelled`

**Qachon (BE-57, OMB-6):** ombor optovik bo‘yicha OT-akt tuzdi (`POST /warehouse/wholesaler-returns/acts`), vakilga
topshirdi (`…/acts/{id}/handover`, faqat holat `AWAITING_SIGNATURE` → `HANDED` o‘tganda; takroriy chaqiruv —
hodisasiz) yoki imzo kutayotgan aktni bekor qildi (`…/acts/{id}/cancel`, faqat o‘tishda).

**Yuboruvchi:** inventory-service — `WholesalerReturnService.createAct` / `.cancelAct`
(`wholesaler-return.service.ts`) va `handOverAct` (`wholesaler-return-handover.ts`) → `recordOutboxEvent`. Outbox,
o‘zgarish bilan bitta tranzaksiyada, agregat `wholesaler_return_act` (akt ID si); relay `notification_queue_v2` ga.

**Maydonlar** (`libs/common/src/dto/wholesaler-return.dto.ts`): hammasida `actId`, `number` (`OT-000001`),
`wholesalerId`. `WholesalerReturnActReadyEvent` — `totalQuantity`, `defectQuantity` (RCV + RET), `lotReturnQuantity`
(RR), `pickupDate` (aktdagi eng erta olib ketish kuni yoki null), `createdAt`; `WholesalerReturnActHandedEvent` — o‘sha
sonlar, `requestIds` (yopilgan so‘rovlar), `handedAt`; `WholesalerReturnActCancelledEvent` — `cancelledAt`. Xodim,
vakil va ishonchnoma kirmaydi.

**Qabul qiluvchi:** notification-service, `WholesalerReturnMessagesController.onActReady` / `.onActHanded` /
`.onActCancelled` — optovik kabineti egasiga kabinet xabari, SMS yo‘q [taklif]: `wholesaler_return_ready` «Topshirish
akti tayyor» — «OT-000001: 8 dona (brak 3, qaytarib olish 5) topshirishga tayyor, olib ketish kuni 20.12.2026. Vakilingiz
ishonchnoma bilan omborga kelsin — akt kabinetda (Qoldiq → Brak).»; `wholesaler_return_handed` «Tovar optovikka
topshirildi»; `wholesaler_return_cancelled` «Topshirish akti bekor qilindi». `dedupeKey` =
`wholesaler-return:<actId>:ready|handed|cancelled:user:<userId>`. Egasi yo‘q yoki 4xx — log; katalog 5xx — xato (DLQ).

### `inventory.inbound.dispute-opened`

**Qachon:** optovik qabul aktiga e’tiroz bildirdi (`POST /wholesaler/shipments/{id}/disputes`, BE-25 13-tur, FE-23
§6.5): `RECEIVED`/`DISCREPANCY` postavka, bitta aktga bitta, akt tuzilganidan 14 kun ichida [taklif]. Akt o‘zgarmaydi.

**Yuboruvchi:** inventory-service, `recordInboundDisputeOpened` (`apps/inventory-service/src/inventory.helpers.ts`).
Outbox, e’tiroz bilan bitta tranzaksiyada (`InboundDisputeService.create`), agregat `inbound_dispute`; relay
`notification_queue_v2` ga.

**Maydonlar** — `InboundDisputeOpenedEvent` (`libs/common/src/dto/inbound-dispute.dto.ts`): `disputeId`, `number`
(`E-000012`), `shipmentId`, `shipmentNumber` (`PS-…`), `wholesalerId`, `files` (ilova soni), `createdAt` (ISO 8601).
E’tiroz matni hodisaga kirmaydi (kartada va admin ro‘yxatida bor). `eventId` yo‘q — takrorni `dedupeKey` ushlaydi.

**Qabul qiluvchi:** notification-service, `CabinetMessagesController.onInboundDisputeOpened`
(`apps/notification-service/src/cabinet-messages.controller.ts`) — hamma faol ADMIN, SUPERADMIN va WAREHOUSE
foydalanuvchilariga (`identity.user.active-by-role`, rollar birlashmasi takrorsiz) kabinet xabari, SMS yo‘q [taklif:
«E’tiroz admin va omborga boradi»]: tur `inbound_dispute_opened`, «Gadget Trade MChJ: PS-000014 qabul aktiga e’tiroz
bildirdi (E-000012), 2 ta ilova. Ombor → Postavkalar → PS-000014.» (ilovasiz — «, N ta ilova» qismi yo‘q); optovik nomi
katalogdan (`catalog.shop.get-by-id`), javob bermasa `Optovik #<id>`. Har qabul qiluvchiga alohida dedupe kaliti
(`inbound-dispute:<disputeId>:opened:user:<userId>`), `data` — `{disputeId, number, shipmentId, wholesalerId}`. Faol
xodim yo‘q — log.

### `inventory.inbound.dispute-answered`

**Qachon:** admin yoki superadmin qabul aktiga e’tirozga javob berdi (`POST /admin/inventory/shipments/{id}/dispute/answer`,
BE-25 13-tur, FE-23 §6.5). Javob bitta va yakuniy (`OPEN` → `ANSWERED`), `actChanged` doim false.

**Yuboruvchi:** inventory-service, `recordInboundDisputeAnswered` (`apps/inventory-service/src/inventory.helpers.ts`).
Outbox, javob bilan bitta tranzaksiyada (`InboundDisputeService.answer`), agregat `inbound_dispute`; relay
`notification_queue_v2` ga.

**Maydonlar** — `InboundDisputeAnsweredEvent` (`libs/common/src/dto/inbound-dispute.dto.ts`): `disputeId`, `number`,
`shipmentId`, `shipmentNumber`, `wholesalerId`, `answeredAt` (ISO 8601). Javob matni va xodim ismi hodisaga kirmaydi.

**Qabul qiluvchi:** notification-service, `CabinetMessagesController.onInboundDisputeAnswered` — optovik kabineti
egasiga (`catalog.shop.get-by-id` → `ownerUserId`; yo‘q — xabar yo‘q, log) kabinet xabari, SMS yo‘q: tur
`inbound_dispute_answered`, «E’tirozingizga javob keldi» — «Postavka PS-000014: qabul aktiga e’tirozingizga (E-000012)
javob berildi — postavka kartasida.» Javob matni va xodim ismi xabarga kirmaydi. `dedupeKey` =
`inbound-dispute:<disputeId>:answered:user:<userId>`, `data` — `{disputeId, number, shipmentId}`. Katalog ishlamasa —
xato (hodisa DLQ ga, `ops:rmq-dlq-replay`).

### `catalog.wholesaler.change-requested`

**Qachon:** optovik kabinetdan rekvizit (nom, rahbar, manzil) yoki bank hisobini o‘zgartirishni so‘radi va so‘rov
admin tekshiruviga tushdi (`PENDING`; BE-25 13-tur, FE-23 §10): rekvizit — `POST /wholesaler/profile/requisites-change`
da darhol, bank — SMS kod tasdiqlanganda (`POST /wholesaler/profile/bank-change/{id}/confirm`). Kod kutilayotgan
(`AWAITING_CODE`) so‘rov va takroriy tasdiq hodisa bermaydi.

**Yuboruvchi:** catalog-service, `WholesalerChangeRequestService` (`apps/catalog-service/src/wholesaler-cabinet/
wholesaler-change-request.service.ts`). **Outbox** (BE-68): so‘rov bilan bitta tranzaksiyada `catalog.outbox_event` ga
(agregat `wholesaler_change_request`), commitdan keyin darhol yuboriladi (3 s kutish); navbat javob bermasa so‘rov
baribir o‘tadi va `CatalogOutboxRelayService` keyin yuboradi.

**Maydonlar** — `WholesalerChangeRequestedEvent`: `eventId` (`wholesaler-change:<requestId>:requested`), `requestId`, `wholesalerId`, `wholesalerName`, `kind`
(`REQUISITES` | `BANK`), `requestedAt` (ISO 8601). Hisob raqami, hujjat va so‘ragan foydalanuvchi ID si yo‘q.

**Qabul qiluvchi:** notification-service, `CabinetMessagesController.onWholesalerChangeRequested`
(`apps/notification-service/src/cabinet-messages.controller.ts`) — hamma faol admin va superadminlarga kabinet xabari
(`identity.user.active-by-role`; SMS yo‘q) [taklif]: «Gadget Trade MChJ bank hisobini (rekvizitlarini) o‘zgartirishni
so‘radi. Optovik kartasida ko‘rib chiqing…»; nom bo‘sh bo‘lsa `Optovik #<id>`. Har qabul qiluvchiga alohida dedupe
kaliti (`wholesaler-change:<requestId>:requested:user:<userId>` — umumiy kalitda faqat birinchi admin olardi), `data` —
`{wholesalerId, requestId, kind}` (optovik kartasiga havola uchun). Admin «Diqqat» ro‘yxatiga yangi tur qo‘shilmaydi
(frontend noma’lum turda yiqiladi) — so‘rovni shu xabar va optovik kartasidan ko‘radi. Faol admin yo‘q — log.

### `catalog.wholesaler.change-reviewed`

**Qachon:** admin (ADMIN, SUPERADMIN) rekvizit yoki bank so‘rovini tasdiqladi yoki rad etdi
(`POST /admin/wholesalers/{id}/bank-change|requisites-change/{requestId}/review`). Tasdiqda qiymat optovik yozuviga shu
hodisadan oldin, bitta tranzaksiyada yozilgan.

**Yuboruvchi:** catalog-service, `WholesalerChangeRequestService.review` — outbox va darhol yuborish (yuqoridagi kabi).

**Maydonlar** — `WholesalerChangeReviewedEvent`: `eventId` (`wholesaler-change:<requestId>:reviewed`), `requestId`, `wholesalerId`, `ownerUserId` (kabinet egasi, yo‘q — null),
`kind`, `decision` (`APPROVE` | `REJECT`), `note` (admin izohi yoki null), `bankAccountLast4` (faqat bank tasdig‘ida —
yangi hisobning oxirgi 4 raqami, SMS uchun; boshqa holda null), `decidedAt` (ISO 8601). To‘liq hisob raqami va qaror
qilgan xodim yo‘q.

**Qabul qiluvchi:** notification-service, `CabinetMessagesController.onWholesalerChangeReviewed` — kabinet egasiga
(`ownerUserId`; yo‘q — xabar yo‘q, log) kabinet xabari: tasdiq yoki rad, radda admin izohi bilan («… Izoh: …»);
`dedupeKey` = `wholesaler-change:<requestId>:<decision>:user:<userId>`, `data` — `{wholesalerId, requestId, kind,
decision}`. SMS faqat bank hisobi tasdiqlanganda [taklif] — xavfsizlik xabari «Elchi: bank hisobingiz …1234 ga
almashtirildi. Siz so‘ramagan bo‘lsangiz, qo‘llab-quvvatlashga yozing.» kabinet egasining KIRISH raqamiga
(`identity.user.admin-get`), optovik yozuvidagi aloqa raqamiga emas (u eski yoki boshqa odamniki bo‘lishi mumkin).
Foydalanuvchi topilmasa (4xx) — faqat kabinet xabari; identity ishlamasa — xato (hodisa DLQ ga, `ops:rmq-dlq-replay`).

### `catalog.base-price.reviewed`

**Qachon:** admin (ADMIN, SUPERADMIN) optovikning bazaviy narx so‘rovini tasdiqladi yoki rad etdi
(`POST /admin/moderation/base-prices/{requestId}/approve|reject`, BE-100). Tasdiqda yangi bazaviy narx, yangi narx
qarori va mahsulot narxi shu hodisa bilan bitta tranzaksiyada yozilgan.

**Yuboruvchi:** catalog-service, `BasePriceRequestService` (`apps/catalog-service/src/base-price-request.service.ts`) —
**outbox** (BE-68), agregat `base_price_request`; `CatalogOutboxRelayService` `notification_queue_v2` ga yuboradi.
To‘q sariq tasdiqda shu tranzaksiyada `price.decision.orange` ham yoziladi (mavjud mexanizm).

**Maydonlar** — `BasePriceReviewedEvent`: `eventId` (`base-price-request:<requestId>`; so‘rov bir marta yopiladi),
`requestId`, `productId`, `productName`, `wholesalerId`, `ownerUserId` (kabinet egasi, yo‘q — null), `decision`
(`APPROVED` | `REJECTED`), `currentBasePrice`, `newBasePrice`, `note` (rad sababi yoki tasdiq izohi, null bo‘lishi
mumkin), `previousApprovedPrice` va `approvedPrice` (mijoz narxi qarordan oldin va keyin; radda bir xil), `at` (ISO 8601).
Qaror qilgan xodim yo‘q.

**Qabul qiluvchi:** notification-service, `BasePriceMessagesController.onReviewed`
(`apps/notification-service/src/base-price-messages.controller.ts`) — faqat kabinet xabari (SMS yo‘q) [taklif]:
- optovikka (`ownerUserId`; yo‘q — log): `base_price_approved` («Bazaviy narx o‘zgardi … yangi buyurtmalarga») yoki
  `base_price_rejected` (sabab bilan); consumer `notification.base-price-reviewed.wholesaler`, `dedupeKey`
  `base-price-request:<requestId>:user:<userId>`;
- tasdiqda mijoz narxi o‘zgargan bo‘lsa (ikkalasi ham bor va farq qiladi) — shu mahsulotda sahifasi bor sotuvchilarga
  (`lead.offer.affiliates`, BE-47) `offer_price_changed`; consumer `notification.base-price-reviewed.sellers`,
  `dedupeKey` `base-price-request:<requestId>:seller:<userId>`. lead-service javob bermasa — xato (hodisa qayta
  uriniladi, keyin DLQ); optovik xabari qayta yozilmaydi (o‘z consumer belgisi).

### `lead.order.reasked`

**Qachon:** shu telefon raqamida hali yetkazilmagan lid buyurtmasi bor ekan, yangi ariza keldi [taklif, TZ 6.5 BUY-7
«Mijoz qayta so‘ragan»]: sotuvchi sahifasi (`LeadIntakeService.create`), sotuvchi API si (`createFromApi`) yoki sayt
(`SiteOrderService.create`); tovari boshqa bo‘lsa ham, dublikat (`MERGED`) bo‘lsa ham — har ariza. «Ochiq» — lidning
`order_status` i (`order.status.changed` dan, BE-28) `CONFIRMED`…`IN_TRANSIT` yoki hali kelmagan (null). Bir arizada bir
nechta ochiq buyurtma bo‘lsa — har biriga alohida hodisa. Kiruvchi qo‘ng‘iroqlar hozir manba emas: lead-service faqat
chiquvchi qo‘ng‘iroqni yozadi (BE-15).

**Yuboruvchi:** lead-service, `recordOrderReasked` (`apps/lead-service/src/order-reasked.ts`) — **outbox**, ariza
tranzaksiyasida (rollback bo‘lsa hodisa ham yo‘q), agregat `lead` (yangi ariza lidi). `LeadOutboxRelayService` checkout
navbatiga yuboradi (faqat `LEAD_OUTBOX_RELAY=on`).

**Maydonlar** — `LeadOrderReaskedEvent` (`libs/common/src/dto/problem-orders.dto.ts`): `eventId`
(`order-reasked:<orderId>:lead:<leadId>` — barqaror, bitta ariza buyurtmaga bir marta), `orderId` (checkout lid
buyurtmasi), `leadId` (yangi ariza), `orderLeadId` (buyurtma lidi), `occurredAt` (ISO 8601).

**Qabul qiluvchi:** checkout-service, `ProblemOrdersController.onReasked` → `ProblemOrdersService.onReasked`
(`apps/checkout-service/src/problem-orders.service.ts`): `processOnce` (consumer `checkout.order-reasked`); holat shu
yerda qayta tekshiriladi — buyurtma topilmadi, ariza buyurtmaning o‘z lidi yoki buyurtma yetkazilgan/yopilgan — signal
yo‘q. Aks holda `order_problem_signal` ga `CUSTOMER_REASKED` (manba `LEAD`; `(order_id, lead_id)` noyob).

### `checkout.problem-orders.daily`

**Qachon:** har kuni 08:00 da (Toshkent) [taklif], bitta nusxada (`runAsLeader`, qulf `checkout-problem-orders-daily`,
BE-03): muammoli buyurtmalar ro‘yxati (BE-96, `GET /supervisor/problem-orders`) bo‘sh emas. Kuniga bir marta:
`problem_order_run` (kun — PK) va hodisa bitta tranzaksiyada; qayta ishga tushsa yoki boshqa nusxa — hech narsa yozilmaydi.
Muammo yo‘q kun — hodisa yo‘q [taklif].

**Yuboruvchi:** checkout-service, `ProblemOrdersService.runDaily` — **outbox**, agregat `problem_orders` (kun);
`CheckoutOutboxRelayService` `notification_queue_v2` ga yuboradi.

**Maydonlar** — `ProblemOrdersDailyEvent` (`libs/common/src/dto/problem-orders.dto.ts`): `eventId`
(`problem-orders:<YYYY-MM-DD>`), `date` (Toshkent kuni), `total` (muammoli buyurtmalar, bir nechta sababli — bir marta),
`counts` (`STALE_STATUS`, `ADDRESS_INVALID`, `CUSTOMER_REASKED` — tablar soni), `occurredAt`.

**Qabul qiluvchi:** notification-service, `ProblemOrdersMessagesController.onDaily`
(`apps/notification-service/src/problem-orders-messages.controller.ts`) — har faol nazoratchiga
(`identity.user.active-by-role`, SUPERVISOR) panel xabari `problem_orders_daily` (BE-47 kanali; SMS va e-mail yo‘q);
`processOnce` (consumer `notification.problem-orders-daily`), `dedupeKey` `problem-orders:<kun>:user:<userId>`; `data` —
`date`, `total`, `counts`, `path: '/supervisor/problem-orders'`. Faol nazoratchi yo‘q yoki hodisa buzilgan — xabar yo‘q
(log); identity javob bermasa — xato (qayta urinish, keyin DLQ).

### `identity.phone.changed`

**Qachon:** optovik kabinetda kirish raqamini almashtirdi — yangi raqamga kelgan SMS kod to‘g‘ri
(`POST /wholesaler/profile/phone-change/{id}/confirm`; BE-25 13-tur, FE-23 §10). Shu paytda `users.phone` yangi,
`auth_version` +1 va foydalanuvchining hamma sessiyalari yopilgan.

**Yuboruvchi:** identity-service, `AccountChangeService.confirmPhoneChange`
(`apps/identity-service/src/account-change/account-change.service.ts`). **Outbox** (BE-68): raqam almashishi bilan bitta
tranzaksiyada `identity.outbox_event` ga (agregat `phone_change_request`), commitdan keyin darhol yuboriladi (3 s
kutish); navbat javob bermasa raqam baribir almashgan, `IdentityOutboxRelayService` keyin yuboradi.

**Maydonlar** — `AccountPhoneChangedEvent`: `eventId` (`phone-change:<requestId>`), `requestId` (`phone_change_request.id`, dedupe uchun), `userId`, `oldPhone`
(eski kirish raqami — ogohlantirish SMS i shu raqamga), `newPhoneTail` (yangi raqamning oxirgi 2 raqami), `changedAt`
(ISO 8601). Yangi raqam to‘liq va kod yo‘q.

**Qabul qiluvchi:** notification-service, `CabinetMessagesController.onAccountPhoneChanged` — ESKI raqamga SMS va
foydalanuvchiga kabinet xabari [taklif, 99-savol]: «Elchi: kirish raqamingiz …67 ga almashtirildi. Siz bo‘lmasangiz,
darhol qo‘llab-quvvatlashga yozing.» (hisob o‘g‘irlangan bo‘lsa egasi darhol bilsin). `dedupeKey` =
`phone-change:<requestId>:user:<userId>` (identity so‘rov ID si), `data` — `{requestId, kind: 'PHONE'}`. Eski raqam
yaroqsiz — faqat kabinet xabari.

### `identity.back-in-stock.confirmed`

**Qachon:** mijoz tugagan mahsulotga obuna bo‘lishda SMS kodni to‘g‘ri kiritdi (`POST /storefront/back-in-stock`, BE-136).
Kodsiz bu hodisa yozilmaydi.

**Yuboruvchi:** identity-service, `BackInStockOtpService.confirm`
(`apps/identity-service/src/back-in-stock/back-in-stock-otp.service.ts`). Outbox, kodni ishlatish bilan bitta tranzaksiyada
(agregat `back_in_stock`), commitdan keyin darhol yuboriladi; navbat javob bermasa — `IdentityOutboxRelayService`.

**Maydonlar** — `BackInStockConfirmedEvent` (`libs/common/src/dto/back-in-stock.dto.ts`): `eventId`, `productId`, `phone`,
`tokenHash` (bekor qilish tokenining SHA-256 si).

**Qabul qiluvchi:** notification-service, `BackInStockController.onConfirmed` → `notification.back_in_stock_subscription`.
`processOnce` (`notification.back-in-stock.subscribe`): SMS ketgandan keyin takror kelsa yangi obuna ochilmaydi.

### `finance.withdrawal.paid`

**Qachon:** sotuvchining pul yechish so‘rovi «To‘landi» bo‘ldi — sotuvchiga «Pul o‘tkazildi» SMS i (BE-24, TC4). Uch
yo‘l: moliya qo‘lda «To‘landi» bosdi (BE-23); kartaga yuborilgan pul provayderda o‘tdi (BE-32: webhook `payout.status`
`SUCCESS`, holat so‘rovi yoki yuborish javobi); moliya kartaga yuborilgan so‘rov natijasini qo‘lda `PAID` deb kiritdi
(BE-32, `POST /admin/withdrawals/:id/payout-result`).

**Yuboruvchi:** finance-service, `WithdrawalService.writePaid` (`apps/finance-service/src/ledger/withdrawal.service.ts`)
— «To‘landi» jurnali va holati bilan bitta tranzaksiyada `finance.outbox_event` ga (agregat `withdrawal_request`);
`FinanceOutboxRelayService` `notification_queue_v2` ga yuboradi. **Outbox** (BE-68), ikkala yo‘lda bir xil:
- qo‘lda — `WithdrawalService.markPaid` (gateway `AdminWithdrawalsController.paid` RPC si; ilgari gateway commitdan
  keyin o‘zi yuborardi — endi faqat RPC, BE-27 auditi gatewayda qoladi). «To‘landi» ni qayta bosish hodisa bermaydi;
- kartaga — `PayoutService.markPaid` (`apps/finance-service/src/payout/payout.service.ts`). Provayder «o‘tdi» degan,
  so‘rov esa `FAILED` yoki `APPROVED` bo‘lsa ham — yonida `finance.withdrawal.conflict`.

RabbitMQ uzilgan paytda «To‘landi» bosilsa — hodisa `PENDING` da kutadi, broker qaytgach sotuvchiga SMS ketadi (TC1).

**Maydonlar** (`WithdrawalPaidEvent`, `libs/common/src/dto/payout-card.dto.ts`): `eventId` (UUID), `withdrawalId`,
`affiliateId`, `amount`, `tax`, `net` (so‘m). BE-81: `ownerType` — `AFFILIATE` yoki `OPERATOR` (YaTT operator; `affiliateId` —
uning ID si, SMS matni boshqa); yo‘q bo‘lsa — sotuvchi.

**Qabul qiluvchi:** notification-service, `OrderSmsController.onWithdrawalPaid`
(`apps/notification-service/src/order-sms.controller.ts`) — telefon identity dan (RPC), SMS; bir hodisaga bir marta
(`processOnce`, consumer `notification.withdrawal-paid`) va bir so‘rovga bitta (`dedupeKey` =
`withdrawal:<withdrawalId>:PAID`).

### `finance.withdrawal.failed`

**Qachon:** kartaga yuborilgan pul o‘tmadi (BE-32, TZ MOL-6) — so‘rov `PAYING` → `FAILED`; ledgerga yozuv yo‘q, pul
sotuvchining «Mavjud» balansida qoladi, sotuvchi yangi so‘rov yuboradi. Uch yo‘l: provayder yuborish so‘rovini aniq rad
etdi; provayder `FAILED` dedi (webhook `payout.status` yoki holat so‘rovi); moliya natijani qo‘lda `FAILED` deb kiritdi
(`POST /admin/withdrawals/:id/payout-result`).

**Yuboruvchi:** finance-service, `PayoutService.markFailed` (`apps/finance-service/src/payout/payout.service.ts`) —
holat bilan bitta tranzaksiyada `finance.outbox_event` ga (agregat `withdrawal_request`). **Outbox** (BE-68):
`FinanceOutboxRelayService` yuboradi, navbat ishlamasa kutadi.

**Maydonlar** — `WithdrawalFailedEvent` (`libs/common/src/dto/payout-card.dto.ts`):
- `eventId` (UUID, BE-68);
- `withdrawalId`, `affiliateId`;
- `amount` — so‘ralgan summa, so‘m;
- `net` — kartaga yuborilgan summa (so‘rov − 1% soliq), so‘m;
- `cardMask` — `8600 **** **** 1234` yoki null;
- `reason` — sotuvchiga ko‘rinadigan sabab: provayder sababi yoki umumiy matn («Provayder to‘lovni rad etdi» / «To‘lov
  kartaga o‘tmadi»); texnik matn va moliya izohi kirmaydi; 500 belgigacha.

**Qabul qiluvchi:** notification-service, ikki handler (Nest bitta hodisaga ikkalasini ham chaqiradi):
- `OrderSmsController.onWithdrawalFailed` (`apps/notification-service/src/order-sms.controller.ts`) — sotuvchiga SMS
  va kabinet xabari «Pul kartaga o‘tmadi» (summa va karta oxirgi 4 raqami, sababsiz); bir hodisaga bir marta
  (`processOnce`, consumer `notification.withdrawal-failed.seller`) va bir so‘rovga bitta (`dedupeKey` =
  `withdrawal:<withdrawalId>:FAILED`) — hodisa ikki marta kelsa ham bitta SMS (TC3).
- `NotificationEventsController.withdrawalPayoutFailed` (`apps/notification-service/src/notification-events.controller.ts`)
  — faol moliya xodimlariga, sabab bilan (shablon `withdrawal_payout_failed`); consumer
  `notification.withdrawal-failed.finance`, har xodimga bitta (`withdrawal:<withdrawalId>:FAILED:<userId>`).

### `finance.withdrawal.overdue`

**Qachon:** har soat (hh:05, Toshkent; bitta nusxa — `runAsLeader`; kartaga to‘lov o‘chiq bo‘lsa ham ishlaydi):
1. 24 soatdan beri to‘lanmagan ochiq so‘rovlar — `REQUESTED`, `APPROVED`, `PAYING`, qo‘lda yo‘l ham (TZ T01:498
   «so‘rovdan to‘lovgacha ≤ 24 soat»);
2. kartaga yuborilganiga 1 soat bo‘lib provayderdan natija kelmagan `PAYING` so‘rovlar [taklif].

Har so‘rov har tur bo‘yicha bir marta (`overdue_notified_at`, `payout_stuck_notified_at`); bir yurishda so‘rov faqat
bitta turda.

**Yuboruvchi:** finance-service, `PayoutService.overdue` (`apps/finance-service/src/payout/payout.service.ts`) —
belgilar bilan bitta tranzaksiyada `finance.outbox_event` ga (agregat `withdrawal_overdue`). **Outbox** (BE-68):
navbat ishlamasa hodisa kutadi, belgilar qaytarilmaydi.

**Maydonlar** — `WithdrawalOverdueEvent` (`libs/common/src/dto/payout-card.dto.ts`): `eventId` (UUID), `withdrawals[]`
(ID bo‘yicha) — `id`, `affiliateId`, `amount` (so‘m), `status` (`WithdrawalStatus`), `createdAt` (ISO 8601), `kind`
(`OVERDUE` — 24 soatdan oshdi; `NO_RESULT` — kartaga yuborilganiga 1 soat, natija yo‘q).

**Qabul qiluvchi:** notification-service, `NotificationEventsController.withdrawalOverdue` — faol moliya xodimlariga
bitta xabar (shablon `withdrawal_overdue`: soni va birinchi 20 tasi «raqam — holat», `NO_RESULT` da «(javob yo‘q)»);
qayta kelsa — bitta (`processOnce`, consumer `notification.withdrawal-overdue`; eski xabarda `dedupeKey` = ro‘yxat xeshi
+ `userId`).

### `finance.withdrawal.conflict`

**Qachon:** provayder natijasi so‘rov holatiga zid (BE-32). Ikki holat:
- provayder «o‘tdi» dedi, so‘rov esa `FAILED` yoki `APPROVED` edi («o‘tmadi» deb yopilgan yoki «yuborilmadi» deb
  qaytarilgan) — so‘rov «To‘landi» qilinadi (jurnal yoziladi), `finance.withdrawal.paid` ham ketadi;
- provayder «o‘tmadi» dedi, so‘rov esa kartaga «To‘landi» (`PAID`, `CARD`) — holat o‘zgarmaydi, pul avtomatik
  qaytarilmaydi, moliya hal qiladi.

Matn so‘rovga yoziladi (`payout_conflict`, `payout_conflict_at`).

**Yuboruvchi:** finance-service, `PayoutService.conflict` (`apply` → `onSuccess`/`onFailure`,
`apps/finance-service/src/payout/payout.service.ts`) — holat bilan bitta tranzaksiyada `finance.outbox_event` ga (agregat
`withdrawal_request`). **Outbox** (BE-68).

**Maydonlar** — `WithdrawalConflictEvent` (`libs/common/src/dto/payout-card.dto.ts`): `eventId` (UUID), `withdrawalId`, `affiliateId`, `net` (so‘m), `status` (ziddiyatdan keyingi holat — hozir ikkala holatda `PAID`),
`conflict` (moliya uchun matn: nima bo‘ldi va nimani tekshirish kerak).

**Qabul qiluvchi:** notification-service, `NotificationEventsController.withdrawalPayoutConflict` — faol moliya
xodimlariga (shablon `withdrawal_payout_conflict`); consumer `notification.withdrawal-conflict`, har xodimga bitta
(`withdrawal:<withdrawalId>:CONFLICT:<userId>`).

### `finance.payout.card-bound`, `finance.payout.status`

**Qachon:** kartaga to‘lov provayderi (EQ-08) imzoli webhook yubordi (BE-32): `card.bound` — sotuvchi kartani
provayder sahifasida uladi; `payout.status` — to‘lov natijasi.

**Yuboruvchi:** api-gateway, `PayoutWebhookController` (`apps/api-gateway/src/webhooks/payout-webhook.controller.ts`),
`POST /api/v1/webhooks/payout`:
- avval imzo (`X-Payout-Signature`, xom tananing HMAC-SHA256 i, `PAYOUT_WEBHOOK_SECRET`) va `PayoutWebhookDto`
  tekshiriladi;
- keyin `toPayoutEvent` faqat kerakli maydonlarni oladi, karta tokenini `PAYOUT_SECRET_KEY` bilan shifrlaydi va
  `finance_queue_v2` ga to‘g‘ridan-to‘g‘ri `emit` qiladi (5 s);
- provayderga javob: navbatga yozilmasa yoki kalit sozlanmagan bo‘lsa — 503 (provayder qayta yuboradi); imzo yo‘q yoki
  noto‘g‘ri — 401; tana noto‘g‘ri — 400;
- provayder yuborgan ortiqcha maydonlar (masalan, to‘liq karta raqami) navbatga tushmaydi;
- outboxsiz — istisno (BE-68): gatewayda baza yo‘q, 503 da provayder qayta yuboradi, takror `eventId` bo‘yicha
  tashlanadi.

**Maydonlar** — `PayoutCardBoundEvent`, `PayoutStatusEvent` (`libs/common/src/dto/payout-card.dto.ts`):

| Maydon | Turi | Ma’nosi |
|---|---|---|
| `eventId` | string (`[A-Za-z0-9._:-]`, 1–200) | Provayder hodisasi; takror — bir marta (`finance.processed_event`, consumer `payout-webhook`) |
| `sessionRef` | UUID | faqat `card-bound`; karta ulash sessiyasi (`finance.payout_card_session.ref`) |
| `tokenCipher` | string | faqat `card-bound`; provayder karta tokeni, gateway `PAYOUT_SECRET_KEY` bilan shifrlagan — navbatda va DLQ da ochiq token yo‘q |
| `mask` | `8600 **** **** 1234` | faqat `card-bound`; birinchi 4 va oxirgi 4 raqam |
| `system` | `UZCARD`, `HUMO` yoki null | faqat `card-bound` |
| `holderName` | string yoki null | faqat `card-bound`; 120 belgigacha |
| `payoutRef` | `wd-<so‘rov ID>-<8 hex>` | faqat `status`; so‘rov kaliti |
| `status` | `SUCCESS`, `PENDING`, `FAILED` | faqat `status` |
| `reason` | string yoki null | faqat `status`; provayder sababi (finance 300 belgigacha qisqartiradi) |

**Qabul qiluvchi:** finance-service, `PayoutController` → `PayoutService` (`apps/finance-service/src/payout`):
- `onCardBound`:
  - maydonlar yoki token noto‘g‘ri bo‘lsa — log va tashlanadi; sessiya topilmasa yoki ishlatilgan bo‘lsa — log;
  - aks holda bitta tranzaksiyada: eski faol karta `REMOVED`, yangi karta `finance.payout_card` ga, sessiya ishlatilgan;
  - sessiya muddati (15 daqiqa) hodisada tekshirilmaydi — kech kelgan hodisa ham qabul qilinadi [taklif];
  - `PAYOUT_SECRET_KEY` sozlanmagan bo‘lsa xato tashlanadi — RMQ qayta urinadi, keyin DLQ.
- `onStatus`:
  - noma’lum `payoutRef` — log va ack;
  - `SUCCESS` — «To‘landi» (`finance.withdrawal.paid`); `FAILED` — `FAILED` (`finance.withdrawal.failed`); zid natija —
    `finance.withdrawal.conflict`; `PENDING` — o‘zgarmaydi;
  - bir martalik belgi holat bilan bitta tranzaksiyada.

### `finance.wholesaler.paid`

**Qachon:** moliya optovik aktini «To‘landi» qildi (BE-33) — optovikka «Pul o‘tkazildi» (BE-47, TC3).

**Yuboruvchi:** finance-service, `SettlementService.markPaid` (`apps/finance-service/src/ledger/settlement.service.ts`)
— akt «To‘landi» bilan bitta tranzaksiyada `finance.outbox_event` ga (agregat `wholesaler_settlement`). **Outbox**
(BE-68; ilgari api-gateway `AdminSettlementsController` commitdan keyin yuborardi — endi faqat RPC).

**Maydonlar** — `SettlementPaidEvent` (`libs/common/src/dto/wholesaler-settlement.dto.ts`): `eventId` (UUID),
`settlementId`, `number` (akt raqami), `wholesalerId`, `amount` (bankka o‘tkazilgan summa, so‘m), `periodStart`,
`periodEnd`.

**Qabul qiluvchi:** notification-service, `CabinetMessagesController.onSettlementPaid` — optovik kabineti va SMS; bir
hodisaga bir marta (`processOnce`, consumer `notification.settlement-paid`), bir aktga bitta (`dedupeKey` =
`settlement:<settlementId>:PAID`).

### `lead.site.confirm-sms`

**Qachon:** saytdagi mehmon buyurtmasida mijoz «SMS bilan tasdiqlash» ni tanladi (BE-34) — tasdiq havolasi bilan SMS.

**Yuboruvchi:** lead-service, `SiteOrderService` (`apps/lead-service/src/site-order.service.ts`). Outbox, lid bilan
bitta tranzaksiyada, agregat `lead`; `LeadOutboxRelayService` (`LEAD_OUTBOX_RELAY=on`) `notification_queue_v2` ga.

**Maydonlar** — `SiteConfirmSmsEvent` (`libs/common/src/dto/lead-events.dto.ts`): `eventId`, `leadId`, `phone`
(`+998XXXXXXXXX`), `text` (tayyor matn: summa, tovarlar, tuman, havola — mijoz yozgan matnsiz), `expiresAt` (havola
muddati, ISO 8601).

**Qabul qiluvchi:** notification-service, `SiteOrderSmsController.send`
(`apps/notification-service/src/site-order-sms.controller.ts`) — SMS adapteri orqali; bir hodisaga bitta.

### `sms.delivery-status`

**Qachon:** Eskiz yuborilgan SMS holatini `callback_url` ga yozdi (BE-71): qabul qilindi, yetkazildi, yetkazilmadi.

**Yuboruvchi:** api-gateway, `EskizSmsWebhookController`
(`apps/api-gateway/src/webhooks/eskiz-sms-webhook.controller.ts`), `POST /api/v1/webhooks/sms/eskiz/<sir>`. Sir
(`ESKIZ_CALLBACK_SECRET`) tekshiriladi, `notification_queue_v2` ga to‘g‘ridan-to‘g‘ri `emit` (5 s); yozilmasa — 503.
Outboxsiz — istisno: gatewayda baza yo‘q.

**Maydonlar** — `SmsDeliveryStatusEvent` (`libs/common/src/dto/sms-delivery.dto.ts`): `provider` (`eskiz`), `messageId`
(yuborishda Eskiz bergan `id`), `status` (Eskiz holati: `DELIVRD`, `UNDELIV`, …), `receivedAt` (ISO 8601). Telefon raqami
navbatga tushmaydi.

**Qabul qiluvchi:** notification-service, `SmsDeliveryController` → `notification.sms_message`. Takror va kechikkan hodisa
xavfsiz: yakuniy holat oraliqqa qaytmaydi, shuning uchun `eventId` yo‘q.

### `lead.no-answer.sms`

**Qachon:** operator lidga ikkinchi marta muvaffaqiyatsiz urinish yozdi («javob bermadi», «band», «telefon o‘chiq»;
TZ 5-bo‘lim 13-qoida, BE-49) va lid qoidalari sozlamasida `no_answer_sms = 1` (sukutda 0 — hodisa yozilmaydi). Bir
lidga bitta: urinishlar lidning butun tarixi bo‘yicha sanaladi. Sayt SMS tasdig‘idagi (`confirm_mode = SMS`),
tekshiruvdagi (`review_reason`) va dublikat sifatida qo‘shilgan lidga yozilmaydi [taklif].

**Yuboruvchi:** lead-service, `LeadQueueService.submitResult` → `enqueueNoAnswerSms`
(`apps/lead-service/src/no-answer-sms.event.ts`). Outbox, natija bilan bitta tranzaksiyada, agregat `lead`; commitdan
keyin relay darhol chaqiriladi (cron 10 s — zaxira).

**Maydonlar** — `LeadNoAnswerSmsEvent` (`libs/common/src/dto/lead-events.dto.ts`): `eventId`, `leadId`, `phone`
(`+998XXXXXXXXX`), `at` (ikkinchi urinish vaqti, ISO 8601).

**Qabul qiluvchi:** notification-service, `NoAnswerSmsController.onNoAnswer`
(`apps/notification-service/src/no-answer-sms.controller.ts`) — `NotificationService` (BE-24 mijoz SMS yo‘li: qayta
urinish 24 soatgacha), tur `lead_no_answer`. Bir hodisaga bir marta (`processOnce`, consumer
`notification.lead-no-answer-sms`), bir lidga bitta SMS (`dedupeKey` = `lead-no-answer:<leadId>`). 21:00–09:00
(Toshkent) da yuborilmaydi — ertasi 09:00 ga suriladi (`sms-quiet-hours.ts`). Matn — `docs/BE-49-13-QOIDA-SMS.md`.

### `lead.call-review.quota-shortfall`

**Qachon:** Toshkent haftasi (dushanba–yakshanba) tugadi va ba’zi operatorlarga qo‘ng‘iroq baholari haftalik kvotadan
(kamida 5, TZ TEL-12) kam yozilgan (BE-89). Haftada suhbat bo‘lgan qo‘ng‘irog‘i yoki bahosi bor operatorlar
hisoblanadi [taklif]. Hamma bajargan bo‘lsa — hodisa yo‘q.

**Yuboruvchi:** lead-service, `CallReviewScheduler` → `CallReviewService.runWeekly`
(`apps/lead-service/src/call-review/`). Har soat :15 da (Toshkent), bitta nusxada (`runAsLeader`, qulf
`lead-call-review-quota-weekly`, BE-03): o‘tgan hafta belgisi (`lead.call_review_quota_run`, hafta bir marta) va
outbox hodisasi bitta tranzaksiyada, agregat `call_review_quota` / hafta dushanbasi.

**Maydonlar** — `CallReviewQuotaShortfallEvent` (`libs/common/src/dto/call-review.dto.ts`): `eventId`
(`call-review-quota:<dushanba>`), `weekStart`, `weekEnd` (`YYYY-MM-DD`), `required` (5), `operators`
(`[{operatorId, reviews}]`), `at`.

**Qabul qiluvchi:** notification-service, `CallReviewMessagesController.onShortfall`
(`apps/notification-service/src/call-review-messages.controller.ts`) — har faol nazoratchi va adminga panel xabari
(SMS yo‘q), shablon `call_review_quota_weekly`, operator ismlari identity dan (olinmasa `#ID`). Bir marta:
`processOnce` (consumer `notification.call-review-quota`) va `dedupeKey` `call-review-quota:<hafta>:user:<userId>`.

### `auth.verification-code.requested`

**Qachon:** SMS kod so‘raldi — sotuvchi va optovik ro‘yxati, kirish (BE-06), eski parolni tiklash va telefon kodi,
optovik kirish raqamini almashtirish (BE-25 13-tur — kod YANGI raqamga) va bank hisobini o‘zgartirish (BE-25 13-tur —
kod optovikning kirish raqamiga, `POST /wholesaler/profile/bank-change`).

**Yuboruvchi:** identity-service, `AffiliateAuthService` (`apps/identity-service/src/affiliate-auth/affiliate-auth.service.ts`),
`AuthService` (`apps/identity-service/src/auth/auth.service.ts`) va `AccountChangeService`
(`apps/identity-service/src/account-change/account-change.service.ts`). **Outbox** (BE-68,
`apps/identity-service/src/verification-code-outbox.ts`): kod bilan bitta tranzaksiyada `identity.outbox_event` ga
(agregat `verification_code`, har kod alohida). Kod outboxda ochiq emas — `codeCipher` (AES-256-GCM, kalit OTP
sirining hosilasi), yuborishda ochiladi. Kod kechikmasin: commitdan keyin darhol yuboriladi (5 s kutish, TC5 —
SMS adapteriga 5 s ichida); navbat ishlamasa so‘rov xatosiz qaytadi va `IdentityOutboxRelayService` 10 s da qayta
yuboradi. Kod muddati (5 daqiqa) o‘tgan hodisa yuborilmaydi — `FAILED` [taklif]. Blokdagi raqamga kod yuborilmaydi:
BE-06 `AffiliateAuthService.sendOtp` 423 (`OTP_BLOCKED`) qaytaradi, eski `AuthService` yo‘li — raqam holati bilinmasin
uchun oddiy javob.

**Maydonlar** (`VerificationCodeRequestedEvent`, `apps/notification-service/src/otp-sms.controller.ts`): `eventId`
(UUID, BE-68), `phone`
(`+998XXXXXXXXX`), `code` (6 raqam), `purpose` (`REGISTER`, `LOGIN`, `PASSWORD_RESET`, `PHONE_VERIFY`, `PHONE_CHANGE`,
`BANK_CHANGE`). `PHONE_CHANGE` va `BANK_CHANGE` — faqat SMS matni uchun: bazada bu kodlar foydalanuvchiga bog‘langan
maqsad bilan (`PC:<userId>`, `BC:<userId>`) saqlanadi, hodisaga u yozilmaydi. `BANK_CHANGE` kodi kirish raqamiga; SMS
matni «bank hisobini o‘zgartirish kodi», hisob raqami SMS ga yozilmaydi. `expiresAt` (ISO 8601, BE-71) — kod muddati:
notification-service to‘xtab turgan paytda eskirgan kod yuborilmaydi.

**Qabul qiluvchi:** notification-service, `OtpSmsController.onCode` — noto‘g‘ri telefon yoki kod tashlanadi; bir hodisaga
bitta SMS (`claimEvent`, consumer `notification.verification-code`; kod bazaga yozilmaydi); SMS adapteri orqali, provayder javob bermasa 15 s va 60 s dan keyin qayta urinadi (BE-24 TC5). Adapter sozlanmagan bo‘lsa:
production’da xato logi (kod yuborilmaydi), boshqa muhitda kod logga yoziladi (test stub).

### `call.status`, `call.completed`, `recording.ready`

**Qachon:** telefoniya provayderi (EQ-02) webhook yubordi: qo‘ng‘iroq bosqichi, tugashi yoki yozuv tayyorligi (BE-15; TZ T4, T6).

**Yuboruvchi:** api-gateway, `TelephonyWebhookController` (`apps/api-gateway/src/webhooks/telephony-webhook.controller.ts`).
Imzo tekshirilgach to‘g‘ridan-to‘g‘ri `lead_queue_v2` ga; yozilmasa provayderga 503. Outboxsiz — istisno (BE-68):
gatewayda baza yo‘q, provayder 503 da qayta yuboradi, takror `eventId` bo‘yicha tashlanadi.

**Maydonlar** — `CallStatusEvent`, `CallCompletedEvent`, `RecordingReadyEvent` (`libs/common/src/dto/lead-telephony.dto.ts`):

| Maydon | Turi | Ma’nosi |
|---|---|---|
| `eventId` | string | Provayder hodisasi; takror — bir marta (`lead.call_event`) |
| `callRef` | UUID | Qo‘ng‘iroq kaliti (`lead.call.ref`) |
| `at` | ISO 8601 | Provayderdagi vaqt |
| `status` | `RINGING_OPERATOR`, `RINGING_CUSTOMER`, `CONNECTED` | faqat `call.status`; holat orqaga qaytmaydi |
| `endReason`, `answeredAt`, `durationSeconds` | | faqat `call.completed`; suhbat bo‘lmasa ikkisi null |
| `recordingRef` | string | faqat `recording.ready`; provayderdagi kalit |

**Qabul qiluvchi:** lead-service, `CallController` → `CallService` (`apps/lead-service/src/telephony`). Noma’lum `callRef` —
log va ack. Mijoz raqami hodisada yo‘q.

### `telephony.number.alert`

**Qachon:** kunlik tekshiruvda chiquvchi raqamning javob foizi chegaradan past chiqdi (BE-93, TEL-15): `SPAM` — spam
deb belgilandi (almashtirish ulanmagan, EQ-02 gacha); `REPLACED` — provayder yangi raqam berdi; `REPLACE_FAILED` —
provayder xatosi, raqam o‘zgarmadi (`newNumber` bor bo‘lsa — provayder raqam berdi, lekin saqlanmadi).

**Yuboruvchi:** lead-service, `PhoneNumberCheckService` (`apps/lead-service/src/telephony/`) — holat o‘zgarishi bilan
bitta tranzaksiyada `lead.outbox_event` ga, agregat `phone_number`. Yuborish — `PhoneNumberScheduler.relayAlerts`: har
10 s, faqat `LEAD_OUTBOX_RELAY=on`.

**Maydonlar** — `PhoneNumberAlertEvent` (`libs/common/src/dto/phone-number.dto.ts`): `eventId`, `kind`,
`phoneNumberId`, `number`, `newNumber`, `reason`, `error`, `usable` (qolgan ishlatiladigan raqamlar), `at`. Mijoz
ma’lumoti yo‘q.

**Qabul qiluvchi:** notification-service, `PhoneNumberMessagesController.onAlert`
(`apps/notification-service/src/phone-number-messages.controller.ts`) — har faol ADMIN va SUPERADMIN ga panel xabari, tur
`phone_number_alert`. Bir marta: `processOnce` (consumer `notification.phone-number-alert`).

### `finance.cod.reconciliation.mismatch`

**Qachon:** kunlik COD sverkasi (finance, 09:00 Toshkent [taklif], BE-21) Elchi o‘tkazgan pul bilan kutilgan summa
orasida farq topdi.

**Yuboruvchi:** finance-service, `CodDailyCheckService` (`apps/finance-service/src/ledger/cod-daily-check.service.ts`) —
kunga `alerted_at` belgisi bilan bitta tranzaksiyada `finance.outbox_event` ga (agregat `cod_daily_check`). **Outbox**
(BE-68): navbat ishlamasa hodisa kutadi, belgi qaytarilmaydi; kun qayta hisoblansa ikkinchi xabar yo‘q.

**Maydonlar** — `CodReconciliationMismatchEvent` (`libs/common/src/dto/cod-daily-check.dto.ts`): `eventId` (UUID), `date`,
`mismatchCount`, `diffTotal` (kelgan − kutilgan, so‘m), `orders[]` (`orderId`, `expected`, `received`, `diff`; birinchi
bir nechtasi).

**Qabul qiluvchi:** notification-service, `NotificationEventsController.codMismatch`
(`apps/notification-service/src/notification-events.controller.ts`) — faol moliya xodimlari va nazoratchilarga; bir
hodisaga bir marta (`processOnce`, consumer `notification.cod-mismatch`).

### `finance.elchi.check.mismatch`

**Qachon:** kunlik avtomatik Elchi tekshiruvi (finance, 10:00 Toshkent [taklif], `ELCHI_STATUS_CHECK=on`; BE-46 TC3 —
ega qarori 2026-11-24 «Avtomatik so‘rov») yangi farq topdi: Elchi partner API sidagi posilka holati yoki puli bizdagi
bilan mos emas. «Yangi» — posilkaning oldingi tekshiruvdagi farqidan boshqacha (o‘zgarmagan farq qayta xabar
qilinmaydi).

**Yuboruvchi:** finance-service, `ElchiCheckService` (`apps/finance-service/src/ledger/elchi-check.service.ts`) —
tekshiruvga `alerted_at` belgisi bilan bitta tranzaksiyada `finance.outbox_event` ga (agregat `elchi_check_run`).
**Outbox** (BE-68).

**Maydonlar** — `ElchiCheckMismatchEvent` (`libs/common/src/dto/elchi-check.dto.ts`): `eventId` (UUID), `date`, `runId`, `newDiffCount`,
`openDiffCount`, `orders[]` (`orderId`, `orderNumber`, `reasons`; birinchi 20 tasi).

**Qabul qiluvchi:** notification-service, `NotificationEventsController.elchiCheckMismatch` — faol moliya xodimlari va
nazoratchilarga (shablon `elchi_check_mismatch`); bir hodisaga bir marta (`processOnce`, consumer
`notification.elchi-check-mismatch`).

**RPC (bu tekshiruv uchun):** finance → checkout `checkout.elchi-check.parcels` (Elchi’ga topshirilgan lid
posilkalari); finance → elchi-integration `integration.shipments.status` (100 tagacha, Elchi
`POST /partner/shipments/status`).

### `finance.balance-check.mismatch`

**Qachon:** kechki balans tekshiruvi (finance, 03:00 Toshkent [taklif], BE-22) farq topdi: hisobdagi balans yozuvlar
yig‘indisiga teng emas, jurnal yig‘indisi 0 emas yoki jurnal qatorlari sotuv summasiga mos emas (BE-74, T8 «Pul»).

**Yuboruvchi:** finance-service, `BalanceCheckService` (`apps/finance-service/src/ledger/balance-check.service.ts`) —
`finance.balance_check` qatori bilan bitta tranzaksiyada `finance.outbox_event` ga (agregat `balance_check`). **Outbox**.

**Maydonlar** — `BalanceCheckMismatchEvent` (`libs/common/src/dto/balance-check.dto.ts`): `eventId`
(`balance-check:<tekshiruv ID>`), `checkId`, `date`, `diffAbsTotal` (so‘m), `accountCount`, `unbalancedJournalCount`,
`grossMismatchCount`.

**Qabul qiluvchi:** notification-service, `NotificationEventsController.balanceCheckMismatch` — faol moliya xodimlari va
superadminlarga (shablon `balance_check_mismatch`); `processOnce` (consumer `notification.balance-check-mismatch`) va
kuniga bir marta (`dedupeKey` `balance-check:<kun>:<xodim>`). Navbatchiga xabar hodisadan emas — monitor
`GET /health/ops` dan o‘qiydi (`docs/BE-74-METRIKALAR.md`).

### `finance.tax.turnover-threshold`

**Qachon:** kunlik tekshiruvda (finance, 08:30 Toshkent [taklif]) yil boshidan platforma ulushi QQS chegarasining
ogohlantirish foiziga yetdi (sukut: 5 mlrd ning 80% i). Bitta yilda bir marta (BE-104, MOL-8).

**Yuboruvchi:** finance-service, `TurnoverTaxService` (`apps/finance-service/src/ledger/turnover-tax.service.ts`) —
`finance.turnover_alert` qatori (yil — kalit) bilan bitta tranzaksiyada `finance.outbox_event` ga. **Outbox**.

**Maydonlar** — `TurnoverThresholdEvent` (`libs/common/src/dto/turnover-tax.dto.ts`): `eventId`
(`turnover-threshold:<yil>`), `year`, `revenue` (so‘m), `limit` (so‘m), `warningPercent`.

**Qabul qiluvchi:** notification-service, `TurnoverThresholdMessagesController` — faol moliya xodimlari va superadminlarga
(shablon `turnover_threshold`); `processOnce` (consumer `notification.turnover-threshold`) va `dedupeKey`
`turnover-threshold:<yil>:user:<xodim>`.

## Elchi webhooki (BE-21, PR 128 — `dev` da)

PR 128 2026-11-22 da `dev` ga tushdi. Undagi hodisalar:

- **Elchi webhooki lid buyurtmasi holatini o‘zgartiradi.** `ElchiLeadWebhookService`
  (`apps/checkout-service/src/elchi-lead-webhook.service.ts`) `LeadOrderStatusService.applyTransition` orqali
  `IN_TRANSIT`, `DELIVERED`, `REMITTED`, `REFUSED`, `RETURNING` ga o‘tkazadi. Har o‘tishda `order.status.changed`
  ketadi; moliya `DELIVERED` va `REFUSED` ni shu yo‘l bilan oladi.
- **`finance.cod.settled` 2-versiya yuboruvchisi** — o‘sha servis. Outbox, agregat `sales_order`; checkout relay
  `finance.` qoidasi bilan `finance_queue_v2` ga yuboradi.
- **`elchi.status.conflict`** (`ELCHI_STATUS_CONFLICT_EVENT`, `libs/common/src/dto/elchi-webhook.dto.ts`) — Elchi
  xabari buyurtma holatiga zid. Masalan, yetkazilgan sotuvni bekor qildi yoki rad etilgan posilkani «sotildi» dedi.
  Buyurtma o‘zgarmaydi; moliya va nazoratchi qo‘lda hal qiladi. Bir buyurtma uchun bir marta.
  - Yuboruvchi: checkout `ElchiLeadWebhookService` — webhook bilan bitta tranzaksiyada `checkout.outbox_event` ga
    (agregat `elchi_status_conflict`, buyurtma ID si), checkout relay `notification_queue_v2` ga (BE-68; ilgari
    commitdan keyin to‘g‘ridan-to‘g‘ri `emit`).
  - Maydonlar — `ElchiStatusConflictEvent`: `orderId`, `shipmentId`, `orderStatus` (bizdagi holat), `elchiStatus`
    (Elchi holati), `eventId` (Elchi webhook hodisasi), `occurredAt`.
  - Qabul qiluvchi: notification-service, `NotificationEventsController.elchiStatusConflict` — moliya xodimlari va
    nazoratchilarga xabar (`elchi_status_conflict` shabloni); bir hodisaga bir marta (`processOnce`, consumer
    `notification.elchi-status-conflict`).

## Outbox orqali yuboriladigan ombor buyruqlari (RPC)

Bular hodisa emas, lekin checkout outboxi orqali ketadi. Buyurtma holati bilan bitta tranzaksiyada agregat
`inventory_command` bilan yoziladi (`inventoryCommand`, `apps/checkout-service/src/lead-order-status.service.ts`):

| Buyruq | Qachon | Idempotent kalit |
|---|---|---|
| `inventory.release` | buyurtma `CANCELLED` — band bo‘shaydi | `lead-order-cancel:<orderId>` |
| `inventory.commit` | buyurtma `HANDED_TO_ELCHI` — band chiqimga aylanadi | `lead-order-handover:<orderId>` |

Commitdan keyin buyruq darhol yuboriladi (`sendInventoryNow`, xato e’tiborsiz). Checkout relay ham uni
`inventory.send({ cmd })` bilan 5 s kutish bilan qayta yuboradi. Ombor 4xx qaytarsa (408 va 429 dan tashqari),
qator `FAILED` bo‘ladi va qo‘lda ko‘riladi. Qabul qiluvchi — inventory-service `@MessagePattern`
(`apps/inventory-service/src/inventory-operations.controller.ts`).

## Kuzatilgan bo‘shliqlar (`dev`, 2026-11-23; BE-32 — 2026-11-27)

1. `LEAD_OUTBOX_RELAY` va `ELCHI_OUTBOX_RELAY` sukutda o‘chiq. Yoqilmasa `lead.confirmed`, `fraud.*`, `elchi.parcel.*`
   yuborilmaydi.
2. ~~`fraud.measure.applied` va `lead.callback.reminder` ning qabul qiluvchisi yo‘q~~ — yopildi (BE-66): sotuvchiga
   kabinet xabari, operatorga panel xabari, `processOnce` bilan bir marta. Ikkalasi ham lead relay orqali ketadi —
   `LEAD_OUTBOX_RELAY=on` bo‘lmasa yetib bormaydi (1-band).
3. ~~Outboxsiz hodisalar yo‘qolishi mumkin (yuborish xatosi logga): `price.decision.orange`,
   `finance.withdrawal.paid` (gateway va finance), `finance.withdrawal.failed`, `finance.withdrawal.conflict`,
   `finance.wholesaler.paid`, `auth.verification-code.requested`, `elchi.status.conflict`; `eventId` yo‘q:
   `inventory.lot.blocked`, `price.decision.orange`, `finance.withdrawal.*`~~ — yopildi (BE-68): ular, shuningdek
   `finance.cod.reconciliation.mismatch`, `finance.elchi.check.mismatch`, `finance.withdrawal.overdue`,
   `catalog.wholesaler.change-*` va `identity.phone.changed` — outbox orqali, har birida `eventId`, notification-service
   da `processOnce`. Outboxsiz qolganlari — «Outbox» bo‘limidagi «Istisnolar» (asosi bilan).

Eski marketplace hodisalari (`payment.paid`, `order.created`, `return.status-changed` va boshqalar; `shop.approved`,
`shop.rejected`, `seller.registration.created`, `finance.payout.requested`, `finance.refund.requested` — BE-70 da o‘chirildi)
lid-sotuvga tegishli emas va bu ro‘yxatga kiritilmadi.
