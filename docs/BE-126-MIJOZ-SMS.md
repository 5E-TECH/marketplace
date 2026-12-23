# Mijoz SMS lari: bekor qilindi, olish punktida, qaytarish qabul qilindi, tovar yana sotuvda (BE-126)

TZ: 6.5 BUY-3, BUY-6 (01:317), T5, 1-bo‘lim 5-qaror, MOL-4, 7-bo‘lim; №293–296, №326.
Bog‘liqlik: BE-24 (mijoz SMS yo‘li), BE-71 (SMS adapteri), BE-25 (SMS jurnali va qayta yuborish), BE-44 (qaytarish
so‘rovi), BE-49 (13-qoida SMS uslubi).

Ega qarori (2026-12-22, 13-savol): **QISMAN** — qarorga bog‘liq bo‘lmagan qism hozir; provayder va yakuniy matnlar
(EQ-36, EQ-06) keyin.

## Holat

| SMS | Holat | Hodisa | Shablon (`notification.type`) |
| --- | --- | --- | --- |
| Tasdiqlandi | BE-24 | `order.status.changed` → `CONFIRMED` | `order_confirmed` |
| Yo‘lga chiqdi (trek) | BE-24 | `→ IN_TRANSIT` | `order_in_transit` |
| Yetkazildi | BE-24 | `→ DELIVERED` | `order_delivered` |
| **Bekor qilindi** (BUY-3) | **BE-126, qilindi** | `→ CANCELLED` (oldingi holati bor) | `order_cancelled` |
| **Qaytarish qabul qilindi** (MOL-4) | **BE-126, qilindi** | `→ RETURN_REQUESTED` | `order_return_requested` |
| Olish punktida | ochiq — Elchi hodisasi yo‘q | — | (`order_at_pickup_point` [taklif]) |
| Tovar yana sotuvda | **BE-136, qilindi** (sukutda o‘chiq) — [hujjat](BE-136-TOPLAM-VA-QAYTGANDA-XABAR.md) | `inventory.offer.restocked` | `back_in_stock` |
| Yetkazish pulini oldindan to‘lash havolasi | ochiq — savol 6, 45 | — | — |
| Chek (№297) | ochiq — EQ-36 / EQ-09 | — | — |

## Qanday ishlaydi

1. checkout-service har holat o‘tishida (operator, ombor, Elchi webhooki, BE-44 qaytarish so‘rovi) outbox’ga
   `order.status.changed` yozadi — `LeadOrderStatusService` orqali, bitta tranzaksiyada. checkout’da o‘zgarish yo‘q.
2. Relay (`CheckoutOutboxRelayService`, har 10 s) hodisani notification-service ga beradi.
3. `OrderSmsController.customerSms` (BE-24 yo‘li) holat `CUSTOMER_SMS_STATUSES` da bo‘lsa, matnni
   `customerSmsText` dan oladi (yangi holatlar — `apps/notification-service/src/customer-order-sms.ts`) va
   `NotificationService.create` bilan SMS kanalida yuboradi (`SmsAdapter`, BE-71). Provayder javob
   bermasa — qayta urinish navbati (24 soatgacha, `DeliveryRetryService`).
4. Mijoz telefoni — `event.recipient.phone` (operator tasdiqlagan, BE-38). Telefon yo‘q — SMS yo‘q.

### Bir holat — bitta SMS (TC2)

Idempotent kalit — **buyurtma + holat**: `dedupeKey = order:<orderId>:<status>` (BE-24 dagi bilan bir xil). Takror hodisa
(outbox «kamida bir marta»), DLQ dan qayta ishlash yoki boshqa `eventId` bilan kelgan o‘sha holat — ikkinchi SMS
bermaydi. `notification.notification.dedupe_key` noyob indeksi parallel takrorni ham ushlaydi.

Natija: qaytarish so‘rovi rad etilib, mijoz **yana** so‘rov yuborsa (`RETURN_REQUESTED` ikkinchi marta), ikkinchi SMS
ketmaydi. Bu «bir holat — bitta SMS» qoidasidan kelib chiqadi [taklif]; kerak bo‘lsa xodim jurnaldan qo‘lda qayta
yuboradi. `processOnce` (`eventId`) qo‘shilmadi: kalit buyurtma+holat bo‘yicha allaqachon qat’iy, BE-24 ning mavjud
handleri bilan bir xil yo‘l qoldi.

### «Bekor qilindi» faqat tasdiqlangandan keyin (BUY-3)

Lid buyurtmasi `CONFIRMED` dan boshlanadi va bekor qilish faqat `CONFIRMED / PICKING / PACKED` dan
(`LEAD_ORDER_CANCELLABLE`; operator, admin yoki Elchi `cancelled`). Himoya: `previousStatus` yo‘q (null) hodisa SMS
bermaydi. Elchi yetkazilgan sotuvni bekor qilsa — bu `REFUSED`/ziddiyat (BE-21), «Bekor qilindi» SMS i emas.

### 1 daqiqa ichida (BUY-6, qabul mezoni)

Holat o‘tishi commit → relay (≤ 10 s) → notification-service darhol yuboradi (navbat kutmaydi). Tranzaksion SMS —
tinch oyna yo‘q: `SMS_QUIET_WINDOWS` da faqat `broadcast` (18:00–09:00) va `lead_no_answer` (21:00–09:00); buyurtma
holati SMS lari kechasi ham darhol ketadi. Integratsion test: hodisadan SMS gacha < 60 s.

### SMS jurnali va qayta yuborish (BE-25, 8-tur)

`ORDER_SMS_TYPES` (`libs/common/src/dto/order-sms.dto.ts`) ga `order_cancelled`, `order_return_requested` qo‘shildi —
buyurtma kartasidagi SMS jurnali (`GET /admin/orders/{id}`, `sms` maydoni) va qo‘lda qayta yuborish
(`POST /admin/orders/{id}/sms/resend`, `template`) ularni ham ko‘radi. Mexanizm o‘sha (yangi kod yo‘q). OpenAPI
`template` enumi `npm run contract:export` bilan yangilandi. Frontend (FE-26) jurnal sarlavhasini `title` dan oladi —
yangi shablon uchun frontend o‘zgarishi shart emas.

## [taklif] SMS matnlari

Brend («Elchi Market:») va buyurtma raqami bilan, o‘zbekcha. Tovar nomi — BE-24 dagi kabi («A», «A va B», «A va yana
N ta tovar»); tovar yo‘q bo‘lsa — qavssiz. Narx yo‘q: SMS qisqa. Yakuniy matnlar — EQ-36 / EQ-06 dan keyin.

1. **Bekor qilindi** (`order_cancelled`, sarlavha «Buyurtma bekor qilindi»):

   > Elchi Market: L-1284 buyurtmangiz bekor qilindi (Simsiz quloqchinlar). Siz hech narsa to‘lamaysiz.

   Sabab SMS ga qo‘shilmaydi (operator izohi ichki matn).

2. **Qaytarish qabul qilindi** (`order_return_requested`, sarlavha «Qaytarish so‘rovi qabul qilindi»):

   > Elchi Market: L-1284 buyurtma bo‘yicha qaytarish so‘rovingiz qabul qilindi (Simsiz quloqchinlar). Ko‘rib chiqib,
   > siz bilan bog‘lanamiz.

   Bu — so‘rov **qayd etildi** (MOL-4, BE-44 `RETURN_REQUESTED`). Qaror (tasdiq/rad) SMS i bu kartada yo‘q.

3. **Olish punktida** (`order_at_pickup_point`, hali kodda yo‘q):

   > Elchi Market: L-1284 buyurtmangiz olish punktiga yetib keldi (Simsiz quloqchinlar). To‘lov olganingizda:
   > 292 000 so‘m.

Matnlar kodda: `apps/notification-service/src/customer-order-sms.ts`.

«Tasdiqlandi» va «Yo‘lda» SMS iga buyurtma holati havolasi qo‘shilishi mumkin — sukutda o‘chiq
([BE-137](BE-137-BUYURTMA-HOLATI.md)).

## Ochiq bandlar

1. **«Olish punktida» — Elchi hodisasi yo‘q.** Elchi webhook holatlari (`ELCHI_WEBHOOK_STATUSES`):
   `shipment_created, received, on_the_road, delivered, sold, cancelled, canceled, returned, settled, paid,
   partly_paid, closed` — «punktga yetdi» yo‘q. T5 grafida ham bunday buyurtma holati yo‘q. Kerak bo‘ladigan narsa:
   - Elchi’dan webhook holati, masalan `at_pickup_point` (yoki `arrived_at_branch`) — `shipment.status_changed`
     turida, `shipmentId`, `externalOrderId = mp-order:<id>` va vaqt bilan. Nomi va semantikasi Elchi bilan
     kelishiladi (EQ — Elchi API, BE-71).
   - Buyurtma holati o‘zgarmaydi [taklif]: `IN_TRANSIT` da qoladi (T5 ni o‘zgartirmaslik uchun). checkout webhookda
     bu holatni NOOP qiladi va outbox’ga alohida hodisa yozadi, masalan `order.parcel.at-pickup-point`
     (`eventId, orderId, orderNumber, recipient.phone, items, codAmount, at`).
   - notification-service: shu hodisaga SMS, `dedupeKey = order:<id>:AT_PICKUP_POINT`, `processOnce` (`eventId`).
   Faqat «olish punktigacha» (`whereDeliver = CENTER`) buyurtmalarga; eshikkacha yetkazishda SMS yo‘q [taklif].
2. ~~«Tovar yana sotuvda»~~ — BE-136 da qilindi (mijoz SMS kod bilan o‘zi so‘raydi, 09:00–18:00). Avvalgi izoh: reklama roziligi va 18:00–09:00 cheklovi (savol 60). Reklama SMS i: tinch oyna
   (`SMS_QUIET_WINDOWS`, `broadcast` mexanizmi) va mijoz roziligi bayrog‘i kerak — javobdan keyin.
3. **«Yetkazish pulini oldindan to‘lash» havolasi** — qora ro‘yxat qarori (savol 6, 45).
4. **«Chek» SMS (№297)** — EQ-36 / EQ-09 (fiskal chek havolasi).
5. **Provayder va yakuniy matnlar** — EQ-36, EQ-06. Adapter — [BE-71](BE-71-SMS-ESKIZ.md); matnlar [taklif].

## Testlar

- `apps/notification-service/src/customer-order-sms.spec.ts` — matnlar va holatlar ro‘yxati.
- `apps/notification-service/src/order-sms.integration.spec.ts`, «BE-126» bloki (PostgreSQL):
  - TC1: tasdiqlangan buyurtma bekor qilindi → bitta «Bekor qilindi» SMS, < 60 s;
  - TC2: takror holat hodisasi (o‘sha va boshqa `eventId`) → ikkinchi SMS yo‘q, bitta `order:1284:CANCELLED`;
  - TC3: qaytarish so‘rovi qayd etildi → SMS ketdi, SMS jurnalida `order_return_requested`, qayta yuborish ishlaydi;
  - oldingi holatsiz «bekor» hodisasi → SMS yo‘q.

Migratsiya yo‘q (`notification.type` — matn ustuni).
