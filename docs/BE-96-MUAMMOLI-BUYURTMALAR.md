# BE-96: muammoli buyurtmalar — nazoratchiga kunlik ro‘yxat (TZ 6.5 BUY-7)

Trello: [BE-96] Muammoli buyurtmalar: nazoratchiga kunlik ro‘yxat (BUY-7). Bir holatda 3 kundan ortiq turgan, manzili
noto‘g‘ri va mijoz qayta so‘ragan lid buyurtmalari nazoratchi ro‘yxatiga tushadi. Nazoratchi muammoni izoh bilan
«Hal qilindi» qiladi, kim va qachon qilgani tarixda qoladi. Har kuni ertalab nazoratchilarga panel xabari boradi.
`[taklif]` — ega tasdiqlashi kerak bo‘lgan qaror (Uzum Market’ga yaqin variant tanlandi).

## Sabablar va manbalari

| Sabab (`reason`) | Manba (`signal.source`) | Qoida |
|---|---|---|
| `STALE_STATUS` — «3 kundan ortiq bir holatda» | `STATUS_HISTORY` — checkout holat jurnali (`order_status_history`, BE-18) | Joriy holatga o‘tgan vaqt (jurnaldagi shu holatga oxirgi **qabul qilingan** o‘tish; yo‘q bo‘lsa buyurtma yaratilgan vaqt — admin kartasidagi `statusAt` bilan bir xil) dan beri **to‘liq kunlar > 3**, ya’ni ≥ 4 × 24 soat [taklif]: 3 kun 23 soat — kirmaydi. Yopildi (`SETTLED`), Bekor qilindi (`CANCELLED`), Qaytib keldi (`RETURNED_GRADED`) — kirmaydi; qolgan holatlar (yetkazilgan, rad etilgan, qaytayotgan ham) kiradi. |
| `ADDRESS_INVALID` — «Manzil noto‘g‘ri» | `ELCHI` — Elchi posilkani yaratmadi: tuman topilmadi (`elchi.parcel.failed`, xato `DISTRICT_NOT_FOUND:…`) | Posilka **hozir ham** `FAILED` va xato `DISTRICT_NOT_FOUND` bilan boshlanadi (alohida saqlanmaydi — `checkout.parcel` dan o‘qiladi; posilka keyin yaratilsa, qator o‘zi chiqib ketadi). Boshqa Elchi xatolari (tarmoq, tarif) manzil xatosi emas [taklif]. |
| | `OPERATOR` — operator belgisi [taklif, yangi yo‘l] | `POST /operator/orders/{id}/address-problem` (izoh majburiy): operator — faqat o‘zi tasdiqlagan buyurtmaga, nazoratchi/admin — har qandayiga. |
| `CUSTOMER_REASKED` — «Mijoz qayta so‘ragan» | `LEAD` — lead-service: ochiq buyurtmasi bor raqamdan yangi ariza | Sotuvchi sahifasi, sotuvchi API si yoki saytdan yangi ariza (tovari boshqa bo‘lsa ham, dublikat bo‘lsa ham) → `lead.order.reasked` (outbox) → checkout signal yozadi [taklif]. **Kiruvchi qo‘ng‘iroqlar manba emas**: lead-service hozir faqat chiquvchi qo‘ng‘iroqni yozadi (BE-15, `call.direction = 'IN'` yo‘q). |

Signal sabablari (manzil, qayta so‘rov) faqat **yetkazilmagan** buyurtmada: `CONFIRMED`, `PICKING`, `PACKED`,
`HANDED_TO_ELCHI`, `IN_TRANSIT` [taklif] — yetkazilgandan keyin manzil yoki qayta ariza endi amaliy emas.

Bir buyurtma bir nechta sabab bilan bir nechta qatorda chiqadi (tab har sabab uchun); `counts.orders` — buyurtmalar soni
(bir marta).

## Model

checkout-service, migratsiya `1800000009600-problem-orders` (`ProblemOrders1800000009600`, `database.ts` ro‘yxati oxirida):

| Jadval | Ma’nosi |
|---|---|
| `checkout.order_problem_signal` | saqlangan signallar: `OPERATOR` + `ADDRESS_INVALID` (aktor, izoh ≥ 3 — CHECK) va `LEAD` + `CUSTOMER_REASKED` (`lead_id`; `(order_id, lead_id)` noyob — bitta ariza bir marta) |
| `checkout.problem_order_resolution` | «Hal qilindi» tarixi: `reason`, `note` (≥ 3 — CHECK), `order_status` va `status_since` (o‘sha paytdagi holat), `resolved_by`, `resolved_role`, `resolved_at` |
| `checkout.problem_order_run` | kunlik jarayon belgisi: `run_date` (PK, Toshkent kuni), `total`, `counts` — xabar kuniga bir marta |

Qo‘shimcha: ochiq lid buyurtmalari uchun qisman indeks `idx_checkout_sales_order_open_lead`. Ro‘yxat saqlanmaydi —
har so‘rovda hisoblanadi (doim yangi); kunlik jarayon faqat xabar uchun.

**Hal qilinganlar qayta chiqmaydi:**
- `STALE_STATUS` — holat o‘zgarmasa, hisob «Hal qilindi» vaqtidan qayta boshlanadi (yana 4 × 24 soatdan keyin chiqadi);
  holat o‘zgarsa — yangi holat o‘z hisobi bilan.
- `ADDRESS_INVALID`, `CUSTOMER_REASKED` — «Hal qilindi» dan keyin yangi signal kelmaguncha (yangi belgi, yangi ariza,
  Elchi qayta urinib yana xato bersa).

## Yo‘llar

| Yo‘l | Rollar | Ma’nosi |
|---|---|---|
| `GET /supervisor/problem-orders?reason=&page=&limit=` | SUPERVISOR, ADMIN, SUPERADMIN | ro‘yxat (eng eski muammo tepada), `counts` — tablar soni, `asOf` |
| `GET /supervisor/problem-orders/{orderId}/history` | SUPERVISOR, ADMIN, SUPERADMIN | «Hal qilindi» tarixi (kim — ism bilan, qachon, izoh, holat) va signallar |
| `POST /supervisor/problem-orders/{orderId}/resolve` `{reason, note}` | SUPERVISOR, ADMIN, SUPERADMIN | «Hal qilindi»: izoh majburiy (3–1000) — yo‘q bo‘lsa 400; qator ro‘yxatda bo‘lmasa 409 `INVALID_STATE`; audit `order.problem.resolve` |
| `POST /operator/orders/{id}/address-problem` `{note}` | OPERATOR_LEAD (o‘z buyurtmasi, aks holda 404), SUPERVISOR, ADMIN, SUPERADMIN | «Manzil noto‘g‘ri» belgisi [taklif]; yetkazilgan/yopilgan — 409; audit `order.address-problem` |

Sotuvchi (AFFILIATE), operator, omborchi, moliya, optovik — `supervisor/problem-orders` da 403. Kontrollerlar alohida
fayllarda: `apps/api-gateway/src/leads/supervisor-problem-orders.controller.ts`,
`apps/api-gateway/src/leads/operator-order-address.controller.ts`; checkout RPC — `checkout.problem-orders.*`
(`PROBLEM_ORDERS_RPC`).

**Ma’lumot darajasi (BE-28):** mijoz telefoni doim niqoblangan (`phoneMasked`, `****4567`), ism va hudud (SOATO)
ko‘rinadi; manzil satri (`addressLine`) faqat «Manzil noto‘g‘ri» qatorida (tuzatish uchun kerak), boshqa qatorlarda
`null` [taklif]. To‘liq raqam kerak bo‘lsa — buyurtma operatori orqali (mavjud tartib).

## Kunlik xabar [taklif]

Har kuni 08:00 da (Toshkent) checkout-service, bitta nusxada (`runAsLeader`, qulf `checkout-problem-orders-daily`,
BE-03): ro‘yxat sonlari va `problem_order_run` belgisi bitta tranzaksiyada, muammo bo‘lsa — outbox hodisasi
`checkout.problem-orders.daily` (`eventId` = `problem-orders:<kun>`). notification-service har faol nazoratchiga panel
xabari (BE-47 kanali, SMS yo‘q): «Muammoli buyurtmalar: N ta» — sabablar soni bilan, `data.path` —
`/supervisor/problem-orders`. Kuniga bir marta: `problem_order_run` (checkout) + `processOnce` va `dedupeKey`
(notification, BE-68). Muammo yo‘q kun — xabar yo‘q. Shablon — `problem_orders_daily` («Xabar shablonlari» da
o‘zgartiriladi).

Hodisalar — `docs/EVENTS.md`: `lead.order.reasked`, `checkout.problem-orders.daily`.

## Testlar

- `apps/checkout-service/src/problem-orders.integration.spec.ts` (PostgreSQL, 10 ta): **TC1** (4 kun «Yo‘lda»; 3 kun
  23 soat — yo‘q, 4 × 24 soat — bor), istisno holatlar va rad etilgan o‘tish, Elchi manzil xatosi, operator belgisi
  (404/409/400), **TC2** (yangi ariza → «Mijoz qayta so‘ragan», takror hodisa bir marta), **TC3** (izohsiz 400, tarix,
  takroriy 409), hal qilingani qayta chiqmasligi, tablar/sahifalash, kunlik xabar bir marta (ikki nusxa parallel, qayta
  urinish, bo‘sh kun), migratsiya qaytariladi.
- `apps/api-gateway/src/leads/supervisor-problem-orders.http.spec.ts` (HTTP, 5 ta): **TC4** (AFFILIATE va boshqa rollar
  403, checkout ga so‘rov ketmaydi), **TC3** (izohsiz, bo‘sh, qisqa izoh — 400), aktor tokendan, audit, 409 o‘tkazilishi,
  operator belgisi rollari.
- `apps/lead-service/src/order-reasked.integration.spec.ts` (PostgreSQL, 4 ta): ariza (sahifa va sayt) → outbox
  hodisasi, yopilgan/yetkazilgan — yo‘q, relay checkout ga beradi.
- `apps/notification-service/src/problem-orders-messages.integration.spec.ts` (PostgreSQL, 4 ta): har nazoratchiga bitta
  panel xabari, SMS yo‘q, takror hodisa — xabar yo‘q, identity ishlamasa qayta urinish.
- `apps/api-gateway/src/auth/route-roles.spec.ts` va snapshot — 4 ta yangi yo‘l.

## Test serverda qo‘lda tekshirish

Oldin: checkout (migratsiya `1800000009600` o‘tgan), lead (`LEAD_OUTBOX_RELAY=on`), notification va api-gateway
yangilangan. Nazoratchi (SUPERVISOR) va sotuvchi (AFFILIATE) tokeni; lid buyurtmasi O (operator tasdiqlagan).

1. **TC1** — O ni «Yo‘lda» (`IN_TRANSIT`) ga o‘tkazing (Elchi webhooki yoki admin). Bazada vaqtni suring:
   `UPDATE checkout.order_status_history SET created_at = now() - interval '4 days' WHERE order_id = {O} AND to_status = 'IN_TRANSIT';`
   `GET /supervisor/problem-orders?reason=STALE_STATUS` — O bor, `daysInStatus: 4`. `interval '3 days 23 hours'` bilan
   — yo‘q.
2. **TC2** — O mijozining raqami bilan sotuvchi sahifasidan (istalgan tovar) yangi ariza qoldiring. 10–20 s dan keyin
   `GET /supervisor/problem-orders?reason=CUSTOMER_REASKED` — O bor, `signal.leadId` — yangi ariza.
3. **TC3** — `POST /supervisor/problem-orders/{O}/resolve` `{"reason":"STALE_STATUS"}` — 400; `"note":"  "` — 400;
   `{"reason":"STALE_STATUS","note":"Elchi bilan gaplashildi"}` — 200. Ro‘yxatda O endi bu tabda yo‘q, xuddi shu so‘rov
   yana — 409. `GET /supervisor/problem-orders/{O}/history` — nazoratchi ismi, vaqt, izoh, holat.
4. **TC4** — AFFILIATE tokeni bilan `GET /supervisor/problem-orders` — 403 (resolve va history ham); OPERATOR_LEAD — 403.
5. **Manzil** — operator tokeni bilan `POST /operator/orders/{O}/address-problem` `{"note":"Tuman noto‘g‘ri"}` — 200
   (boshqa operatorning buyurtmasi — 404). `?reason=ADDRESS_INVALID` tabida O, `customer.addressLine` bilan.
6. **Kunlik xabar** — ertasi kuni 08:00 dan keyin nazoratchi `GET /notifications` — «Muammoli buyurtmalar: N ta» bitta;
   `SELECT * FROM checkout.problem_order_run` — shu kun bitta qator. Darhol tekshirish uchun: shu kun qatori yo‘qligini
   tekshiring va checkout-service ni 08:00 dan oldin ishga tushiring yoki cron vaqtini kuting (qo‘lda ishga tushirish yo‘li
   yo‘q).

## Ochiq savollar (ega uchun)

1. «3 kundan ortiq» — to‘liq kunlar (≥ 4 × 24 soat) to‘g‘rimi yoki kalendar kunlari (4-kun boshlanishi bilan)?
2. «Mijoz qayta so‘ragan» — faqat yangi ariza; kiruvchi qo‘ng‘iroqlar telefoniyada yozila boshlaganda (IN) ularni ham
   qo‘shish kerakmi? Boshqa tovarga ariza ham hisoblansinmi (hozir — ha)?
3. «Manzil noto‘g‘ri» — Elchi xatolaridan faqat «tuman topilmadi» yetarlimi? Operator belgisi uchun FE tugmasi kerak.
4. Kunlik xabar vaqti (08:00) va muammo yo‘q kunda xabar yubormaslik to‘g‘rimi? Nazoratchiga SMS kerakmi?
5. Nazoratchi faqat o‘z jamoasining buyurtmalarini ko‘rishi kerakmi (hozir — hammasi, «qizil ro‘yxat» kabi)?
6. Yetkazilgan, lekin pul o‘tkazilmagan (`DELIVERED`, `REMITTED`) buyurtmalar ham «3 kundan ortiq» ga kirsinmi (hozir —
   ha, faqat Yopildi/Bekor/Qaytib keldi chiqarilgan)?
