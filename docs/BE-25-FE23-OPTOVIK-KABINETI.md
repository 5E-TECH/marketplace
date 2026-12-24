# BE-25: optovik kabineti — FE-23 kutayotgan endpointlar

Frontend FE-23 (`docs/api-taklif/fe-23-optovik-kabineti.md`, FrontEnd `dev`) bu yo‘llar va maydonlarni mock bilan
ishlatayotgan edi, backendda yo‘q edi. Har turda ega qarori kerak bo‘lmagan qismi quriladi. Qolgani oxirida, «Qurilmagan»
bo‘limida.

## 10-tur (2026-12-07): postavka amallari, narx hisobi, elektron shartnoma

### Endpointlar

| Amal | Yo‘l | Javob |
|---|---|---|
| «Jo‘natdim» (§6.1) | `POST /wholesaler/shipments/{id}/in-transit` | 200 `InboundShipmentDto`. `DECLARED` → `IN_TRANSIT`, takror — o‘sha holat. Bekor qilingan yoki qabul qilingan — 409 |
| Bekor qilish (§6.2) | `POST /wholesaler/shipments/{id}/cancel` `{reason}` | 200. `DECLARED`, `IN_TRANSIT` → `CANCELLED`; sabab majburiy (1…500). Takror — o‘sha natija. Qabul qilingan — 409 |
| Tahrirlash (§6.3) | `PATCH /wholesaler/shipments/{id}` | 200. Faqat `DECLARED`; tana `POST` bilan bir xil, qatorlar to‘liq almashtiriladi. Boshqa holat — 409 |
| Narx hisobi (§5) | `GET /wholesaler/products/pricing-preview?basePrice&weightGrams&categoryId` | 200, `/{id}/pricing` shakli, `productId: null`. Kategoriya topilmasa — 400 `details[categoryId]` |
| Elektron shartnoma (§3) | `POST /wholesaler/contract/accept` `{contractVersion, consentVersion}` | 200 `WholesalerProfileDto`. Versiya joriy emas — 400 `OFFER_NOT_ACCEPTED`. `REJECTED`, `SUSPENDED` — 403 |

Hammasi faqat o‘z optovigi uchun (ID JWT dan). Boshqa optovik postavkasi — 404 (borligi oshkor qilinmaydi). Postavka
amallari faqat `ACTIVE` optovikka. Audit: `inventory.inbound.update`, `inventory.inbound.in-transit`,
`inventory.inbound.cancel`, `wholesaler.contract.accept`.

### Postavka: yangi maydonlar va qoidalar

- `InboundShipmentStatus.CANCELLED`. Ro‘yxat filtri va `counts.CANCELLED` da bor. Ombordagi «yo‘lda» soni
  (`incoming`), panel va «Diqqat talab qiladi» bekor qilinganni hisoblamaydi (ular `DECLARED`, `IN_TRANSIT` ni oladi).
- Javobda: `inTransitAt`, `inTransitBy`, `inTransitByRole` (optovik yoki xodim), `cancelledAt`, `cancelledBy`,
  `cancelReason`.
- Admin/omborchi `POST /admin/inventory/shipments/{id}/in-transit` ham kim va qachonni yozadi.
- E’lon qatorida ixtiyoriy `batch` (≤ 64) va `expiryDate` (§6.4). Qabulda omborchi kiritmasa, partiyaga e’londagi
  qiymat yoziladi; kiritsa — omborchiniki.
- Optovik kabinetida kelish sanasi bugundan (Toshkent) oldin bo‘lsa — 400, `details: [{field: 'expectedAt'}]`.
  Xodim yo‘lida (`POST /admin/inventory/shipments`) tekshirilmaydi: kelib bo‘lgan tovarni keyin kiritish mumkin.
- Qoldig‘i tugagan (`OUT_OF_STOCK`) sotuvdagi mahsulotga ham postavka ochiq (avval faqat `ACTIVE`).
- Bekor qilingan postavkani ombor qabul qila olmaydi — 409.

Migratsiya: inventory `1799539200000` (ustunlar va `CANCELLED` tekshiruvi). Env yo‘q.

### Xato javobidagi `details`

Servis ichida `BadRequestException({message, details: [{field, error}]})` endi RPC orqali gateway javobigacha yetadi
(`RpcHttpExceptionFilter` → `sendRpc` → `AllExceptionsFilter`). Avval faqat class-validator ro‘yxati `details` ga
aylanardi, servis bergan maydon xatosi yo‘qolardi (masalan, narx qarori `price`).

### Qabul qilingan qarorlar [taklif]

FE-23 «Ochiq savollar» va TZ’da yo‘q joylar. Marketplace odatiy amaliyoti (Uzum Market sotuvchi kabineti kabi) bo‘yicha
tanlandi; ega boshqacha desa — o‘zgartiriladi.

1. «Jo‘natdim» ni optovik ham, ombor ham bosadi (savol 1). Kim bosgani `inTransitByRole` da.
2. `IN_TRANSIT` dagi postavkani optovik bekor qila oladi (savol 2). Omborga alohida xabar yo‘q: ro‘yxatda holat
   `CANCELLED`, qabul 409 bilan yopiq.
3. `OUT_OF_STOCK` mahsulotga postavka ruxsat (savol 3) — qoldiq aynan shunda kerak.
4. Narx hisobida sotuvchi haqi — tavsiya (`recommendedAffiliateFee`), narx — tavsiya narx; mahsulot darajasidagi
   siyosat yo‘q.
5. Elektron imzoda qog‘oz shartnoma (raqam va sana) bo‘lsa — u o‘zgarmaydi; bo‘lmasa `OPT-E-<id>` va bugungi sana
   (o‘zi ro‘yxatdan o‘tgandagi kabi). Shundan keyin mahsulot taklifi ochiladi (FE-23 TC1).

## 11-tur (2026-12-07): profil, mahsulotlar ro‘yxati, qoldiq sahifasi

### Yangi yo‘llar (§8, §9)

Hammasi `WHOLESALER`, optovik JWT dan; har qanday holatdagi optovik o‘qiy oladi (panel kabi). Yozuv yo‘q — 403.

| Yo‘l | Javob |
|---|---|
| `GET /wholesaler/stock/lots?productId=` | `{items}` — qabul qilingan (`RECEIVED`, `DISCREPANCY`) postavka qatorlari, yangisi tepada, 500 tagacha. `productId` noto‘g‘ri — 400 `details[productId]`; boshqa optovik mahsuloti — bo‘sh ro‘yxat |
| `GET /wholesaler/stock/defects` | `{items, returnAct: null}` — qaytarilmagan brak: qabuldagi (`RECEIVING`) va qaytgan posilkadagi (`RETURN`, `act` — BA-…), yangisi tepada, 200 tagacha. Jami panel `stockTotals.defective` bilan bir xil. **BE-57:** son — OT-akt bilan topshirilgani ayirilgan, `returnAct` — imzo kutayotgan OT-akt (`docs/BE-57-OPTOVIKKA-QAYTARISH.md`) |
| `GET /wholesaler/stock/in-progress` | `{returning: [{productId, sorting, atCourier}], receiving: [], reservedOrders: [{productId, orders: ['L-…']}]}` |
| `GET /wholesaler/stock/acts/{BA-000123}.pdf` | Brak akti — faqat shu optovikning qatorlari, fayl `brak-akti_BA-000123.pdf`. Optovikning brak qatori yo‘q, noto‘g‘ri nom, `T-…`, `OT-…` — 404 (**BE-57:** `OT-…` — o‘z akti PDF) |

Partiya maydonlari: `id` (postavka qatori ID si), `number` (postavka raqami, `PS-…`), `stockLotId` (admin «Muddat»
ro‘yxatidagi partiya ID si, muddatsizda null), `shipmentId`, `productId`, `productName`, `receivedAt`, `declared`,
`received`, `defective`, `onHand`, `status` (`ON_SALE` | `WITHDRAWN` | `EMPTY`), `expiryDate`, `daysLeft`,
`saleUntil`, `cell`, `batch`, `expiryWarning`.

### Mavjud yo‘llarga qo‘shilgan maydonlar

**Profil (§1, §2)** — `GET/POST /wholesaler/profile`, `POST /wholesaler/contract/accept`, admin ro‘yxati va kartasi:

- `directorName` — ro‘yxat (`POST /auth/register/wholesaler`), profilni yakunlash, admin yaratish va tahrirlashda
  ixtiyoriy (≤ 255; `''` — tozalash). Omborchi ko‘rinishida yo‘q.
- `statusChangedAt`, `statusChangedBy`, `suspendReason`. `statusChangedBy` — adminda xodim ismi, kabinetda doim null.
- `documentRequest {note, at}` — admin hujjat so‘raganda.
- `cabinet {phone, invitedAt, openedAt, lastActiveAt}` — kabinet profili, admin ro‘yxati (sahifaga bitta so‘rov) va
  kartasi. Identity ishlamasa — null, sahifa ochilaveradi.
- `GET /wholesaler/documents` va admin hujjatlar ro‘yxatida `reviewedAt`.

Admin tomoni:

- `PATCH /admin/wholesalers/{id}` — `reason` (1…500). `SUSPENDED` ga o‘tishda majburiy: 400
  `details[{field: 'reason'}]`. `ACTIVE` ga qaytganda sabab o‘chadi. Holat tarixi faqat haqiqiy o‘tishda yoziladi.
- `POST /admin/wholesalers/{id}/review` — yangi qaror `REQUEST_DOCUMENTS {note}` (majburiy, ≤ 1000). Holat `PENDING`
  da qoladi, takror — almashtiradi. Faqat ko‘rib chiqish mumkin bo‘lgan arizada, aks holda 409. Audit
  `wholesaler.document-request`.
- `POST /admin/wholesalers/{id}/documents/{documentId}/link` — admin yoki superadmin birinchi ochganda hujjatga
  `reviewedAt` yoziladi (keyingilari o‘zgartirmaydi; xatosi havolani to‘smaydi).

**Mahsulotlar (§4, §7)** — `GET /wholesaler/products`, `GET /wholesaler/products/{id}`, `POST /wholesaler/products`:

- So‘rovda `status` (kabinet yorlig‘i: `PENDING_REVIEW`, `ACTIVE` — sotuvda va qoldig‘i tugagan, `REJECTED`,
  `BLOCKED` — admin to‘xtatgan, `DRAFT`, `ARCHIVED`), `q` (nom, SKU — qismi; shtrix-kod — aniq), `categoryId`.
- Javobda `counts {ALL, PENDING_REVIEW, ACTIVE, REJECTED, BLOCKED, DRAFT, ARCHIVED}` — har kalit doim bor, `q` va
  `categoryId` bo‘yicha, yorliqsiz; `ALL` — arxivsiz.
- Qatorda `listPrice {customer, recommended, delivery, deliveryMode}`, `maxSalePrice` (sotuvchi qo‘ya oladigan eng
  yuqori narx; tasdiqlangan narx bo‘lmasa null), `submittedAt`, `statusChangedAt`, `createdByRole`. Hisoblab
  bo‘lmasa — null, ro‘yxat yiqilmaydi.
- Admin ro‘yxati va kartasida (FE-12 §1) ham: `submittedAt`, `statusChangedAt`, `createdByRole`, `statusChangedBy`,
  `createdByName` (xodim ismlari).

**Postavkalar (§6.6)** — `GET /wholesaler/shipments`, `GET /wholesaler/shipments/{id}`:

- `declaredByRole` (avval kabinet optovikning o‘z e’lonini «admin» deb ko‘rsatardi), `actAt` (qabul akti vaqti —
  `RECEIVED`/`DISCREPANCY` da `receivedAt`, aks holda null).
- `receivedByName`, `inTransitByName` — xodim qisqa ismi («Jasur T.»), `declaredByName` — doim null.
- Boshqa optovik postavkasi kartasi va `act.pdf` — endi 404 (avval 403): amallar bilan bir xil, borligi oshkor
  qilinmaydi. Frontend 403 va 404 ni bir xil ko‘radi.

### Qabul qilingan qarorlar [taklif]

1. `expiryWarning` — sotuvdagi partiyaning `saleUntil` iga 14 kun yoki kam qolganda (FE-23 ochiq savol 4; ega savoli
   87 ochiq).
2. Partiya — postavka qatori: muddatsiz qatorga ham ID kerak (kelajakdagi qaytarib olish so‘rovi uchun). `COUNTING`
   qaytmaydi — sanash jarayoni saqlanmaydi.
3. Muddatsiz qator qoldig‘i = ombor qoldig‘i − muddatli partiyalar, eng yangi qatorga birinchi (eskisi oldin chiqadi,
   FIFO). Muddatli partiyada — partiyaning o‘z qoldig‘i. `WITHDRAWN` — sotuvni to‘sadigan shart bilan bir xil.
4. Optovik kabinetida xodim faqat qisqa ism bilan (qabul aktida bosilgani kabi). Xodim ID si va to‘liq ismi
   (`statusChangedBy`, `createdBy*`, `reviewedBy`) kabinetga chiqmaydi.
5. Qaytayotgan: `RETURNING` — omborda saralanmoqda (`sorting`), `REFUSED` — mijoz olmagan, posilka Elchi’da
   (`atCourier`). Jismoniy kelish skan qilinmaydi, shuning uchun tasdiqlangan mijoz qaytarishi darrov «saralanmoqda».
   `receiving` — doim `[]` (FE-16 sanash jarayonini saqlamaydi).
6. Bandni ushlagan buyurtmalar — `HELD` band, mahsulot bo‘yicha 20 tagacha, yangisi tepada, `L-<buyurtma>`.
7. Omborchi izohi posilka bo‘yicha bitta. Buyurtmada boshqa optovik tovari ham bo‘lsa, izoh brak ro‘yxatida ham,
   BA- aktida ham ko‘rsatilmaydi (o‘zganing tovari haqida bo‘lishi mumkin).
8. To‘xtatish sababi majburiy (ega savoli 44). Holat o‘zgarmagan so‘rovdagi sabab e’tiborsiz qoldiriladi.
9. `reviewedAt` — admin yoki superadmin hujjat havolasini birinchi ochgan vaqt; optovikning o‘zi va boshqa rollar
   hisoblanmaydi.
10. `documentRequest` optovik yangi KYC hujjat yuklaganda, tasdiq yoki rad etishda yopiladi. Optovikka SMS yo‘q
    (ko‘rib chiqish qarorlariga bildirishnoma hozir ham yo‘q) — kabinet banneri ko‘rsatadi.
11. `cabinet.invitedAt` — admin taklif qilgan vaqt (`wholesaler.owner.link` auditi); o‘zi ro‘yxatdan o‘tganda null.
    `openedAt`, `lastActiveAt` — birinchi va oxirgi sessiya (aniqligi ~1 soat: sessiya kirish va yangilashda yoziladi).
    Kabinet javobida `cabinet` hozircha faqat `invitedAt` bor bo‘lsa qaytadi — frontend `dev` uni doim sana deb
    o‘qiydi (pastda).
12. Mahsulotlar ro‘yxati `status` siz — avvalgidek hammasi, arxiv ham (frontend shu ro‘yxatdan sertifikat va qoldiq
    sahifasi uchun nom va rasm oladi).
13. Eski qatorlarda `statusChangedAt` — `updated_at` dan (taxminiy); `createdByRole` — null.
14. `in-progress` da checkout yoki inventory ishlamasa — butun so‘rov 5xx (panel kabi): qisman javob «0 qaytmoqda» ni
    haqiqiy son deb ko‘rsatardi.

### Migratsiyalar

- catalog `1800000000100` (optovik: rahbar, holat tarixi, hujjat so‘rovi; hujjat `reviewed_at`),
  `1800000000200` (mahsulot holat tarixi va kim kiritgani; `shop_id` indeksi).
- checkout `1800000000400` — qaytish yo‘lidagi lid buyurtmalari uchun qisman indeks.
- identity `1800000000110` — `auth_session (user_id, created_at)` indeksi (`openedAt`, `lastActiveAt`).

Env yo‘q.

### Frontend (Bahodir) uchun

- `contract/pending-endpoints.json` dan o‘chirish mumkin: `GET /wholesaler/stock/lots`, `GET /wholesaler/stock/defects`,
  `GET /wholesaler/stock/in-progress`, `GET /wholesaler/stock/acts/{}.pdf` (hozircha faqat BA-).
- `AccessSection`: `cabinet?.invitedAt` tekshirilsin (o‘zi ro‘yxatdan o‘tganda null). Shundan keyin backend
  `cabinet` ni hamma optovikka qaytaradi.
- `in-progress` birinchi yuklanishda xato bo‘lsa — KPI «0» emas, «noma’lum» ko‘rsatilsin (backend qisman javob bermaydi).
- `REQUEST_DOCUMENTS` uchun admin tugmasi yo‘q (FE-25) — `documentRequest` shu tugmagacha null.
- Partiya raqami `PS-…`, akt ID — `BA-000123`; `OT-…` hozircha 404 (`T-…` — 12-turda). BE-57 dan keyin `OT-…` — o‘z
  akti PDF (`docs/BE-57-OPTOVIKKA-QAYTARISH.md`).

## 12-tur (2026-12-07): mahsulot kartasi «Sotuv» va «Qaytganlar», harakatlar jurnali, qaytarib olish so‘rovi

### Yangi yo‘llar (§7, §9)

| Yo‘l | Javob |
|---|---|
| `GET /wholesaler/products/{id}/sales?from=YYYY-MM-DD&to=YYYY-MM-DD` | `{from, to, orders, delivered, refused, saleRate, inProgress {warehouse, transit}, cancelled, credited {amount, units, unitPrice, reversedOrders}, lifetime {units, amount}}`. Davr — Toshkent kunlari (ikkalasi ham kiradi), 366 kungacha |
| `GET /wholesaler/products/{id}/returns` | `{items: [{state, orders, at, quantity, amount}], defective}`, `state` — `AT_COURIER`, `SORTING`, `RESTOCKED`, `REFUNDED`; yangisi tepada, 50 tagacha |
| `GET /wholesaler/stock/movements?from&to&type&productId` | `{items, handover {last, openNumber}, truncated}` — HQ ombordagi qoldiq harakatlari, yangisi tepada, 1000 tagacha. Davr 92 kungacha |
| `GET /wholesaler/stock/acts/T-0042.pdf` | Elchi’ga topshirish aktidan ko‘chirma — faqat shu optovik qatorlari, fayl `topshirish-akti_T-0042.pdf` |
| `POST /wholesaler/stock/lots/{id}/return-request` | `{quantity, comment?}` → 201 `{id: 'RR-000001', lotId, quantity, status: 'REQUESTED', createdAt, comment}`. Faqat `ACTIVE` optovik |
| `GET /admin/inventory/lot-return-requests?status&wholesalerId&page&limit` | `{items, total, page, limit}` — ADMIN, WAREHOUSE, SUPERADMIN; yangisi tepada |

Mahsulot kartasi yo‘llarida egalik `GET /wholesaler/products/{id}` bilan bir xil: yo‘q yoki o‘chirilgan — 404, boshqa
optovikniki — 403, arxivdagi va to‘xtatilgan o‘z mahsuloti o‘qiladi. Davr xatosi (`from > to`, chegaradan uzun,
mavjud bo‘lmagan sana) egalik tekshiruvidan oldin — 400 `details[from|to]`.

Mavjud yo‘lga qo‘shilgan maydon: `GET /wholesaler/stock/lots` qatorida `returnRequest {id, quantity, status, createdAt}`
— ochiq (`REQUESTED`, `SCHEDULED`) so‘rov, aks holda null.

### «Sotuv» hisobi

- `orders` — davrda yaratilgan (`sales_order.created_at`, admin buyurtmalar ro‘yxati bilan bir sana) va shu mahsulotning
  shu optovikka tegishli qatori bor lid buyurtmalari. Aralash (upsell) buyurtmada qator optovigi hal qiladi.
- Buyurtma hozirgi holati bo‘yicha bitta guruhga tushadi, guruhlar yig‘indisi `orders` ga teng: `inProgress.warehouse`
  (tasdiqlangan, yig‘ilmoqda, qadoqlangan), `inProgress.transit` (Elchi’ga berilgan, yo‘lda), `delivered` (yetkazilgan,
  pul o‘tkazilgan, qaytarish so‘ralgan), `refused` (mijoz olmagan), `cancelled`. Qaytish yo‘lidagi buyurtma — holat
  jurnalida qabul qilingan `REFUSED` bo‘lsa `refused`, aks holda (mijoz qaytargan) `delivered`.
- `saleRate = round(delivered × 100 / (delivered + refused))`; maxraj 0 bo‘lsa null.
- `credited` — davrda yetkazilgan (`ORDER_DELIVERED` jurnali vaqti) va teskari yozilmagan `WHOLESALER_BASE` qatorlari:
  pul, dona, bir dona narxi (davrda yozuv bo‘lmasa — mahsulot asosiy narxi yoki 0, doim son). `reversedOrders` — davr
  yozuvlaridan teskari yozilganlari, yangisi tepada.
- `lifetime` — panel `soldUnits` bilan aynan bir SQL bo‘lagi (endi umumiy), shu mahsulot bo‘yicha.

### «Qaytganlar» hisobi

- Ochiq holatlar oynasiz, holat bo‘yicha bitta qator: `AT_COURIER` — `REFUSED` (posilka Elchi’da), `SORTING` —
  `RETURNING`. Qoldiq sahifasi «qaytmoqda» bilan bitta qoida va bitta son. `at` — holatga eng oldin kirgan buyurtma,
  `orders` — 50 tagacha, `quantity` — hammasidan.
- Yopilgan voqealar — bugun bilan oxirgi 30 Toshkent kuni: `RESTOCKED` (saralandi, yaroqli qismi omborga qaytdi —
  buyurtma bo‘yicha, faqat shu optovik qatorlari; hammasi brak bo‘lgan buyurtma qator bermaydi) va `REFUNDED` (mijoz
  qaytarishi tasdiqlanib, pul teskari yozildi; `amount` — teskari yozilgan summa).
- `defective` — panel (`stock.defective`) bilan aynan bir hisob, shu mahsulot variantlari bo‘yicha.

### Harakatlar jurnali

- Turlar: `RECEIVED`, `RESERVED`, `RELEASED`, `SHIPPED`, `RETURNED`, `DEFECT`, `WRITTEN_OFF`. Manba: `SHIPMENT`
  (PS-…), `ORDER` va `RETURN` (L-…, `source.id` — buyurtma raqamli ID si), `HANDOVER` (T-…), `ADJUSTMENT` (`#<id>`).
  Hujjat (`act.kind`): `RECEIVING` (`act.id` — postavka ID si, PDF `/wholesaler/shipments/{id}/act.pdf`), `DEFECT`
  (BA-…), `HANDOVER` (T-…) — oxirgi ikkisi `/wholesaler/stock/acts/{act.id}.pdf`.
- Qabuldagi brak harakat yozmaydi — postavka qatoridan sintez qilinadi (`id` — `RCV-…`, manba `SHIPMENT`).
- Buyurtmasi topshirish aktida bo‘lgan chiqim (`SHIPPED`) — manba va hujjat `T-…`, aks holda `L-…`.
- `handover.last` — optovikning eng oxirgi topshirish akti (davr va filtrlarga bog‘liq emas): `{number, at, quantity,
  parcels}` faqat shu optovik qatorlari bo‘yicha. `openNumber` — doim null (ochiq akt tushunchasi yo‘q).
- T- ko‘chirmada: buyurtma L-…, Elchi posilkasi, mahsulot, SKU, dona, jami. QR, boshqa optovik tovari, mijoz ma’lumoti va
  xodimning to‘liq ismi yo‘q. Boshqa optovik akti — yo‘q akt bilan bir xil 404.

### Qaytarib olish so‘rovi

- `{id}` — `GET /wholesaler/stock/lots` dagi partiya `id` si. Tekshirish tartibi (frontend mock bilan bir xil): partiya
  (404 «Partiya topilmadi» — yo‘q, noto‘g‘ri ID, qabul qilinmagan yoki boshqa optovikniki) → qoldiq (409 «Partiyada
  qoldiq yo‘q») → ochiq so‘rov (409 «Bu partiya bo‘yicha so‘rov allaqachon yuborilgan») → `quantity` 1…qoldiq (400
  `details[quantity]`) → `comment` ≤ 500 (400 `details[comment]`).
- Bir vaqtdagi so‘rovlardan bittasi o‘tadi: qator `FOR NO KEY UPDATE` bilan qulflanadi, qisman noyob indeks ikkinchi himoya.
- So‘rov zaxirani o‘zgartirmaydi va hech narsani band qilmaydi — ombor keyin ko‘rib chiqadi (OMB-6, M2). BE-57: admin
  kun belgilaydi yoki rad etadi, ombor OT-akt bilan topshiradi (`docs/BE-57-OPTOVIKKA-QAYTARISH.md`).
- Adminlarga (ADMIN, SUPERADMIN) ilova ichida xabar boradi (`inventory.lot.return-requested`, outbox orqali). Audit
  `inventory.lot.return-request`.
- Admin ro‘yxatida `id` raqamli (kelajakdagi admin amallari uchun), `number` — `RR-…`; `wholesalerName` va
  `requestedByName` — servis javob bermasa null.

### Qabul qilingan qarorlar [taklif]

1. «Sotuv» buyurtmalari yaratilgan kuni bo‘yicha, `credited` esa yetkazilgan kuni bo‘yicha — ikki guruh farq qilishi
   mumkin (davr oxirida tasdiqlanib, keyingi davrda yetkazilgan buyurtma). Yetkazilgandan keyin qaytarilgan buyurtma
   `delivered` da qoladi, puli `reversedOrders` da ko‘rinadi.
2. `RETURN_REQUESTED` — `delivered` (tovar mijozda, pul to‘langan, qaror kutilmoqda). Sanoq — buyurtmalar, dona emas.
3. Qisman javob yo‘q: «Sotuv» yoki «Qaytganlar» manbalaridan biri ishlamasa — 5xx (frontend «qayta urinish»
   ko‘rsatadi). 404 frontendni sezdirmasdan panel raqamlariga qaytarardi.
4. Harakatlar jurnalida checkout (topshirish aktlari) ishlamasa yoki 3 soniyada javob bermasa — jurnal baribir
   qaytadi: chiqimlar `L-…` bilan, `handover.last` null. Inventory ishlamasa — 5xx.
5. Jurnal davri 92 kungacha, 1000 qatorgacha (`truncated`). Kutilmagan harakat turi (tuzatish va h.k.) ishorasi bo‘yicha
   `RECEIVED` yoki `WRITTEN_OFF`, manba `ADJUSTMENT`; tuzatish sababi va xodim chiqmaydi.
6. «Qaytganlar» yopilgan voqealari — 30 kun («Sotuv» 30 kunlik davri bilan bir xil); jami 50 qator, ochiq holat qatori
   doim kiradi. 50 talik chegara hammasi brak buyurtmalar tashlangandan keyin qo‘llanadi.
7. Qaytarib olish so‘rovi qoldig‘i bor har qanday partiyaga (sotuvdagisiga ham) — frontend faqat olib qo‘yilgan va
   muddati yaqinini taklif qiladi. Band qilingan dona ayirilmaydi — ombor olib ketish paytida qayta tekshiradi.
8. So‘rov raqami 6 xonali `RR-000001` (PS-, BA- kabi). Topshirish akti — 4 xonali `T-0042`, admin buyurtma kartasi
   bilan bitta formatlovchi (ID 9999 dan katta bo‘lsa — to‘liq).
9. Xabar faqat ADMIN va SUPERADMIN ga, SMS yo‘q; omborchi va optovikka — yo‘q. (BE-57: kun belgilash, rad etish va
   OT-akt haqida optovikka kabinet xabari boradi — `docs/BE-57-OPTOVIKKA-QAYTARISH.md`.)
10. Qisman mijoz qaytarishi ledgerda hozir teskari yozilmaydi (mavjud ega savoli) — bunday buyurtma `REFUNDED` bermaydi
    va `credited` da qoladi.

### Migratsiyalar

- checkout `1800000000500` — `sales_order_item (product_id)` indeksi («Sotuv», «Qaytganlar», ochiq buyurtmalar soni).
- inventory `1800000000800` — `inventory.lot_return_request` jadvali: ochiq so‘rov uchun qisman noyob indeks
  (`shipment_item_id`, `REQUESTED`/`SCHEDULED`), `(wholesaler_id, id)` va `(status, id)` indekslari.

Env yo‘q. Yangi ichki RPC lar: `checkout.wholesaler.product-orders`, `checkout.wholesaler.product-returns`,
`checkout.wholesaler.handovers`, `checkout.wholesaler.handover-act-pdf`, `finance.wholesaler.product-credited`,
`finance.wholesaler.product-reversals`, `inventory.wholesaler.product-returns`, `inventory.wholesaler.movements`,
`inventory.wholesaler.lot-return-request`, `inventory.admin.lot-return-requests`; hodisa `inventory.lot.return-requested`
(`docs/EVENTS.md`). RPC lar `wholesalerId` + `productId` oladi — FE-25 admin kartasi keyin shularni ishlatishi mumkin.

### Frontend (Bahodir) uchun

- `contract/pending-endpoints.json` dan o‘chirish mumkin: `GET /wholesaler/products/{}/sales`,
  `GET /wholesaler/products/{}/returns`, `GET /wholesaler/stock/movements`,
  `POST /wholesaler/stock/lots/{}/return-request`. `GET /wholesaler/stock/acts/{}.pdf` endi `T-…` ni ham beradi.
- FE-23 §7 misolida yig‘indi mos emas (31+6+3+2+1 = 43, `orders` 42) — backend misolida `transit` 1.
- «Qaytganlar»: `SORTING` qatori `at` — holatga eng oldin kirgan vaqt, bir necha kun oldin bo‘lishi mumkin. Hozir
  faqat soat ko‘rsatiladi (`tashkentClock`) — bugun bo‘lmasa sanani ham ko‘rsatish taklif qilinadi.
- `REFUNDED` badge «Qaytarish so‘raldi» «…teskari yozildi» yonida g‘alati o‘qilishi mumkin — matn frontend qarori.
- Jurnal: `from`, `to` majburiy (92 kungacha); `truncated` bo‘lsa «faqat oxirgi 1000» izohi. `handover.last` checkout
  ishlamaganda null bo‘ladi — jurnal baribir ochiladi.
- `lots[].returnRequest` null bo‘lmasa «so‘rov yuborilgan (RR-…)» ko‘rsatib, «Qaytarib olish» havolasini yashirish
  taklif qilinadi (aks holda 409). So‘rov raqami 6 xonali — mockdagi 4 xonali emas, shaffof qator deb o‘qilsin.
- Topshirish akti raqami `T-0042` (mock bilan bir xil); `source.id` buyurtmada raqamli ID, `L-…` emas (frontend
  o‘qimaydi).

## 13-tur (2026-12-08): rekvizit, bank va kirish raqamini o‘zgartirish, qabul aktiga e’tiroz

### Yangi yo‘llar (§10)

| Yo‘l | Javob |
|---|---|
| `POST /wholesaler/profile/requisites-change` | `{name, directorName, address?, documentId?}` → 201 rekvizit so‘rovi (`PENDING`). Env `WHOLESALER_REQUISITES_CHANGE_ENABLED` o‘chiq bo‘lsa (standart) — 501 «Rekvizitlarni o‘zgartirish hozircha admin orqali — admin bilan bog‘laning» |
| `DELETE /wholesaler/profile/requisites-change/{id}` | 200 `{id, status}` — `PENDING` bekor qilinadi (`CANCELLED`), `REJECTED` yashiriladi (holati `REJECTED` qoladi) |
| `POST /wholesaler/profile/bank-change` | `{bankName, bankMfo, bankAccount, documentId}` → 201 `{requestId, sentTo, expiresAt}` — kod optovikning kirish raqamiga |
| `POST /wholesaler/profile/bank-change/{id}/confirm` | `{code}` → 201 bank so‘rovi (`PENDING`) |
| `DELETE /wholesaler/profile/bank-change/{id}` | 200 `{id, status}` — rekvizit bilan bir xil |
| `POST /wholesaler/profile/phone-change` | `{phone}` → 201 `{requestId, sentTo, expiresAt}` — kod yangi raqamga |
| `POST /wholesaler/profile/phone-change/{id}/confirm` | `{code}` → 200 `{phone}`. Hamma sessiya yopiladi, joriy token ham o‘ladi |
| `POST /admin/wholesalers/{id}/bank-change/{requestId}/review` | `{decision: APPROVE\|REJECT, note?}` → 200 to‘liq optovik (admin ko‘rinishi). ADMIN, SUPERADMIN |
| `POST /admin/wholesalers/{id}/requisites-change/{requestId}/review` | Xuddi shunday, rekvizit uchun |

Mavjud yo‘llarga qo‘shilgan maydonlar: `GET /wholesaler/profile` va admin optovik javoblari (`GET /admin/wholesalers`,
`GET /admin/wholesalers/{id}`, `PATCH`, `review`) — `requisitesChangeRequest` va `bankChangeRequest` (yo‘q bo‘lsa
null, kalit doim bor). Kabinetda `PENDING` yoki 30 kun ichidagi `REJECTED` (`note`, `decidedAt` bilan), adminda faqat
`PENDING`. Omborchi (`WAREHOUSE`) ro‘yxatida bu kalitlar yo‘q.

`PATCH /auth/profile` — WHOLESALER `phone` yuborsa 403 «Kirish raqami profil sahifasida SMS kod bilan almashtiriladi»
(gateway va identity). `name`, `avatar` o‘zgarmadi; `password` — 2026-12-24 dan hamma rolga yopiq
([BE-140](BE-140-PAROL-BILAN-KIRISH.md)). Sotuvchi va YaTT operator ham (2026-12-24): hozirgisidan
boshqa `phone` — 403 «Kirish raqami hozircha almashtirilmaydi — administratorga murojaat qiling», `SMS_LOGIN=off` da 409
`SMS_LOGIN_DISABLED`; o‘sha raqam yuborilsa — xato yo‘q. Xodim (2026-12-24): boshqa `phone` — faqat `currentPassword`
bilan ([BE-140](BE-140-PAROL-BILAN-KIRISH.md)).

### Rekvizit va bank so‘rovi

- Bitta optovikda har tur bo‘yicha bitta ochiq so‘rov (`AWAITING_CODE` yoki `PENDING`) — qisman noyob indeks; yangi
  so‘rov ochiq `PENDING` bo‘lsa 409 `CHANGE_REQUEST_PENDING`. Kod kutayotgan bank so‘rovi ustidan yangisi yuborilsa
  eskisi bekor bo‘ladi (`SUPERSEDED`) — «kodni qayta yuborish» va «Orqaga → Keyingi» 409 bermaydi.
- Yangi so‘rov va bank kodi faqat `ACTIVE` optovikka; bekor qilish har qanday holatda.
- Bank: avval catalog so‘rov yozadi (`AWAITING_CODE`), keyin identity kod yuboradi; kod yuborilmasa so‘rov darhol
  bekor qilinadi (`OTP_NOT_SENT`) va asl xato qaytadi. Tasdiqda avval so‘rov holati tekshiriladi (kod sarflanmaydi),
  keyin kod, keyin `PENDING`. Javob yo‘qolib qayta yuborilgan tasdiq — o‘sha `PENDING` qaytadi.
- Kod xatolari: 400 `OTP_INVALID` (`attemptsLeft`), 410 `OTP_EXPIRED` (muddati o‘tgan yoki so‘rov bekor/almashgan),
  423 `OTP_BLOCKED` (`retryAfterSeconds`). Bir soatda har tur bo‘yicha 5 tagacha so‘rov — 429.
- `PENDING` bo‘lganda optovikning hozirgi qiymatlari (`base`) saqlanadi. Tasdiqlashda optovik kartasi shu orada
  o‘zgargan bo‘lsa — 409 `CHANGE_REQUEST_STALE` «Rekvizit so‘rovdan keyin o‘zgargan — rad eting, optovik qayta
  so‘rasin». Tasdiqlanguncha moliya eski hisobga to‘laydi.
- Rekvizit so‘rovida `address` bo‘sh — hozirgisi qoladi (so‘rov bilan o‘chirib bo‘lmaydi). STIR o‘zgarmaydi (`tin`
  yuborilsa 400). Qiymatlar bir xil va hujjat yo‘q — 400 «Rekvizitlarda o‘zgarish yo‘q».
- Audit: `wholesaler.requisites-change.request`, `wholesaler.requisites-change.cancel`, `wholesaler.bank-change.request`
  (tasdiqdan keyin), `wholesaler.bank-change.cancel`, `wholesaler.bank.review`, `wholesaler.requisites.review`. Hisob
  raqamidan faqat oxirgi 4 raqam. Servis yozib bo‘lgan, lekin javobi kelmagan (500, 504) tasdiq va qaror — audit
  `unknown: true` va gateway logida ogohlantirish (raqam almashtirishda ham); so‘rov qatorining o‘zi to‘liq iz.

### Kirish raqamini almashtirish

- Kod yangi raqamga (bitta kod), `PC:<userId>` maqsadi bilan — ikki optovik bir raqamni so‘rasa bir-birining kodini
  buzmaydi. Yangi raqam boshqa hisobda bo‘lsa (o‘chirilganida ham) — 409 `PHONE_ALREADY_REGISTERED`; tasdiq paytida
  band bo‘lib qolsa ham 409, kod sarflanmaydi.
- Tasdiqdan keyin: `users.phone` yangi, `auth_version` +1, hamma sessiya yopiladi. Do‘kon telefoni (`shop.phone`)
  faqat eski kirish raqamiga teng bo‘lsa yangilanadi. Eski raqamga SMS ogohlantirish boradi (yangi raqamdan faqat oxirgi
  2 raqam). Audit `wholesaler.phone.change` (oxirgi 4 raqam).
- Kirish raqami almashtirilgandan keyin 72 soat bank kodi yuborilmaydi va tekshirilmaydi — 409 `RECENT_PHONE_CHANGE`
  (kod raqam almashishidan oldin olingan bo‘lsa ham). Bank kodi ham foydalanuvchiga bog‘langan (`BC:<userId>`): raqam
  boshqa hisobga o‘tsa, oldingi egasining kodi yangi egasining so‘rovini tasdiqlamaydi; tasdiqda eski raqamdagi
  ishlatilmagan bank kodi bekor qilinadi.
- Raqam almashtirish har qanday do‘kon holatida ishlaydi.

### Xabarlar (§10)

- Yangi so‘rov — hamma faol ADMIN va SUPERADMIN ga ilova ichida (`wholesaler_change_requested`).
- Qaror — optovikka ilova ichida (`wholesaler_change_reviewed`, rad etishda izoh bilan); bank tasdiqlanganda kirish
  raqamiga SMS ham «bank hisobingiz …1234 ga almashtirildi».
- Raqam almashtirildi — eski raqamga SMS va ilova ichida (`account_phone_changed`).
- SMS kodlar: `BANK_CHANGE` (kirish raqamiga), `PHONE_CHANGE` (yangi raqamga). Hisob raqami SMS kodda yo‘q.

### Yangi yo‘llar (§6.5)

| Yo‘l | Javob |
|---|---|
| `POST /wholesaler/shipments/{id}/disputes` | multipart: `text` (1…1000) va 0…5 ta `files` (JPG, PNG, PDF, har biri ≤ 10 MB) → 201 e’tiroz |
| `POST /wholesaler/shipments/{id}/dispute/files/{fileId}/link` | 200 `{url, expiresAt}` — ikkala tomon fayli, 10 daqiqa |
| `GET /admin/inventory/shipment-disputes?status&wholesalerId&page&limit` | `{items, total, page, limit}` — ochiqlari tepada. ADMIN, SUPERADMIN, WAREHOUSE |
| `POST /admin/inventory/shipments/{id}/dispute/answer` | multipart: `text` (1…2000) va 0…5 ta `files` → 200. Faqat ADMIN, SUPERADMIN |
| `POST /admin/inventory/shipments/{id}/dispute/files/{fileId}/link` | 200 `{url, expiresAt}`. ADMIN, SUPERADMIN, WAREHOUSE |

Mavjud yo‘llarga qo‘shilgan maydonlar: `GET /wholesaler/shipments/{id}` — `dispute` (yoki null) va `disputeUntil`
(ISO yoki null); ro‘yxatda faqat `disputeUntil`. Admin postavka kartasida `dispute` to‘liq ismlar bilan.

### E’tiroz qoidalari

- Faqat `RECEIVED` va `DISCREPANCY` aktiga, aktdan (`receivedAt`) keyin 14 kun ichida, bitta aktga bitta e’tiroz.
  Tekshirish tartibi (frontend mock bilan bir xil): 404 «Postavka topilmadi» (boshqa optovikniki ham) → 409 holat →
  409 «Bu aktga e’tiroz allaqachon yuborilgan» → 409 «E’tiroz muddati o‘tgan — akt 14 kun ichida e’tiroz qilinadi» →
  400 `details[text]`.
- Fayl turi bosh baytlardan aniqlanadi; bo‘sh, 10 MB dan katta yoki boshqa turdagi fayl — 400, xabarda fayl nomi
  (««a.jpg» — JPG, PNG yoki PDF emas»). Avval tekshiruv, keyin fayllar saqlanadi, keyin e’tiroz yoziladi; e’tiroz rad
  etilsa saqlangan fayllar o‘chiriladi.
- Matnda qator oxiri `\r\n` → `\n` (brauzer FormData CRLF yuboradi), NUL olib tashlanadi, chetlari kesiladi — keyin
  uzunlik tekshiriladi.
- Takror yetkazilgan so‘rov (servis yozgan, javob yo‘qolgan, navbat qayta bergan): hamma fayl kaliti shu e’tirozniki
  bo‘lsa — o‘sha e’tiroz (yoki javob) qaytadi, 409 emas; aks holda gateway yozilgan e’tiroz fayllarini o‘chirib
  yuborardi. Yangi fayl bilan ikkinchi e’tiroz — 409, uning fayllari o‘chiriladi.
- Kabinetda xodim ID si chiqmaydi: `createdBy`, `createdByName` null, javob muallifi `{id: null, name: 'Nodira K.',
  role}`; identity javob bermasa `name` ham null.
- Javob bitta va yakuniy (`OPEN` → `ANSWERED`), `actChanged` doim false — aktni tuzatish bu turda yo‘q. Omborchi
  ko‘radi, javob bermaydi.
- Xabarlar: e’tiroz — faol ADMIN, SUPERADMIN va WAREHOUSE ga (`inbound_dispute_opened`), javob — optovikka
  (`inbound_dispute_answered`). Xabar matnida e’tiroz va javob matni, xodim ismi yo‘q.
- Audit: `inventory.inbound.dispute`, `inventory.inbound.dispute.answer`, `inventory.inbound.dispute.file.link` (admin).

### Qabul qilingan qarorlar [taklif]

1. Bank va rekvizitni ADMIN yoki SUPERADMIN tasdiqlaydi (ega savollari 37, 118); tasdiqlanguncha eski hisob amal
   qiladi.
2. Rekvizit so‘rovi backendda to‘liq, lekin kabinetdagi POST env bayrog‘i bilan o‘chiq — admin frontendida rekvizit
   so‘rovini ko‘rib chiqish oynasi hali yo‘q; yoqilsa optovik «Tahrirlash» o‘chiq holda qolib ketardi. Bekor qilish va
   admin qarori yo‘li doim ochiq.
3. Kirish raqamini almashtirishda bitta kod — yangi raqamga (frontendda bitta kod qadami; ega savoli 99). Bu ikki kodli
   (eski va yangi raqam) variantdan kuchsizroq: o‘g‘irlangan sessiya bilan raqamni almashtirish mumkin. Jadvalda eski
   raqam kodi uchun ustun bor — keyin qo‘shish buzmaydi. Cheklov: raqam almashtirilgandan keyin 72 soat bank
   o‘zgarmaydi, eski raqamga ogohlantirish SMS boradi.
4. Rad etilgan so‘rov kabinetda 30 kun ko‘rinadi (yashirilmasa yoki yangisi bilan almashtirilmasa).
5. `shop.phone` faqat eski kirish raqamiga teng bo‘lsa yangilanadi — admin kiritgan aloqa raqami o‘zgarmaydi.
6. Kod kutayotgan bank so‘rovini yangisi almashtiradi (409 emas); `PENDING` esa 409.
7. Admin `PATCH /admin/wholesalers/{id}` bilan bank yoki rekvizitni hamon to‘g‘ridan-to‘g‘ri o‘zgartira oladi (kodsiz).
   Shundan keyin ochiq so‘rovni tasdiqlash 409 `CHANGE_REQUEST_STALE` beradi — admin rad etadi, optovik qayta so‘raydi.
8. E’tiroz muddati — aktdan 14×24 soat (ombor video va tovar dalili saqlanish muddati). Eski aktlar uchun imtiyoz yo‘q
   — prodda ma’lumot yo‘q.
9. Bitta aktga bitta e’tiroz: javobdan keyin ikkinchisi, qayta ochish va qaytarib olish yo‘q.
10. Har qanday do‘kon holatidagi optovik (to‘xtatilgani ham) e’tiroz bera oladi va faylini ocha oladi.
11. Yangi `/admin/wholesalers/attention` turlari qo‘shilmadi — frontend noma’lum turda yiqiladi. Admin so‘rovni optovik
    kartasidan va xabardan ko‘radi.

### Migratsiyalar

- catalog `1800000000900` — `catalog.wholesaler_change_request`: tur, holat, so‘ralgan qiymatlar, `base` (JSONB), izoh,
  kod muddati, kim/qachon; holatlar uchun CHECK lar, ochiq so‘rov uchun qisman noyob indeks `(shop_id, kind)`.
- inventory `1800000000950` — `inventory.inbound_dispute` (bitta postavkaga bitta, `OPEN`/`ANSWERED`; `(status, id)`,
  `(wholesaler_id, id)` indekslari) va `inventory.inbound_dispute_file` (ikkala tomon fayllari, kalit noyob).
- identity `1800000001000` — `identity.phone_change_request`: foydalanuvchiga bitta kutayotgan so‘rov (qisman noyob
  indeks), `(user_id, created_at)` indeksi (soatlik chegara va 72 soat tekshiruvi).

Env: `WHOLESALER_REQUISITES_CHANGE_ENABLED` (`on`/`off`, standart `off`) — `.env.example` da. Yangi hodisalar
(`docs/EVENTS.md`): `catalog.wholesaler.change-requested`, `catalog.wholesaler.change-reviewed`,
`identity.phone.changed`, `inventory.inbound.dispute-opened`, `inventory.inbound.dispute-answered`;
`auth.verification-code.requested` ga `PHONE_CHANGE`, `BANK_CHANGE` maqsadlari qo‘shildi.

### Frontend (Bahodir) uchun

- `contract/pending-endpoints.json` dan o‘chirish mumkin: `POST /wholesaler/profile/bank-change`,
  `POST /wholesaler/profile/bank-change/{}/confirm`, `POST /wholesaler/profile/phone-change`,
  `POST /wholesaler/profile/phone-change/{}/confirm`, `DELETE /wholesaler/profile/requisites-change/{}`,
  `DELETE /wholesaler/profile/bank-change/{}`, `POST /wholesaler/shipments/{}/disputes`.
  `POST /wholesaler/profile/requisites-change` bor, lekin hozircha 501 (yuqorida).
- Admin rekvizit so‘rovi oynasi kerak: kartadagi `requisitesChangeRequest` (faqat `PENDING`) →
  `POST /admin/wholesalers/{id}/requisites-change/{requestId}/review {decision, note?}`. Oyna chiqqach bayroq yoqiladi.
  Bank oynasiga `note` maydoni qo‘shish mumkin (rad etishda optovikka ko‘rinadi).
- Xato kodlari mockdagidan farq qiladi: `OTP_INVALID` (400, `attemptsLeft`), `OTP_EXPIRED` (410), `OTP_BLOCKED`
  (423, `retryAfterSeconds`) — frontend status bo‘yicha ajratadi, ishlaydi. Yangi: 409 `RECENT_PHONE_CHANGE` bank
  POST da (alohida izoh yaxshi bo‘lardi), 409 `CHANGE_REQUEST_STALE` admin qarorida.
- Raqam tasdig‘idan keyin token o‘ladi: javob yo‘qolib qayta yuborilgan tasdiq 401 oladi — muvaffaqiyat deb chiqib
  ketish kerak (hozir ham `logout` → `/login`).
- Kirish raqamida eski raqamga ham kod (ikkinchi qadam) qo‘shish tavsiya qilinadi (ega savoli 99).
- `REJECTED` banneri uchun «yopish» tugmasi — `DELETE …/{id}` (ixtiyoriy). `DELETE` javobidagi `status` ni o‘qish
  kerak: admin shu orada rad etgan bo‘lsa javob `{status: 'REJECTED'}` (so‘rov yopildi, rad etilgan), «bekor qilindi»
  emas — bu holda «rad etilgan» xabarini ko‘rsatish taklif qilinadi.
- Tarix (History) tabida yangi audit nomlari xom ko‘rinadi: `wholesaler.bank-change.request`,
  `wholesaler.bank-change.cancel`, `wholesaler.requisites-change.request`, `wholesaler.requisites-change.cancel`,
  `wholesaler.requisites.review`, `wholesaler.phone.change` — matn qo‘shish kerak.
- E’tiroz: tugmani `now ≥ disputeUntil` bo‘lsa yashirish (aks holda 409). Backend `RECEIVED` aktga ham qabul qiladi.
  Endi 404 — haqiqiy «topilmadi»; «backendda yo‘q» faqat 405 da. Bo‘sh (0 bayt) fayl 400 oladi — oldindan
  filtrlash yaxshi. e2e fixture `qopqoq.jpg` (ichida `jpeg` matni) haqiqiy backendda 400 oladi.
- Javob muallifi `{id: null, name: null, role}` bo‘lishi mumkin (identity javob bermasa): `readPerson` hozir id va nom
  bo‘sh bo‘lsa rolni o‘qimasdan null qaytaradi — rolni avval o‘qib, uchalasi ham bo‘sh bo‘lsagina null qaytarish
  taklif qilinadi.
- Matn uzunligi: brauzer FormData da har qator oxirini CRLF qiladi — backend uni LF ga keltirib sanaydi, `maxLength`
  1000 li textarea bilan mos.
- 503 (kech yetgan so‘rov, MinIO ishlamasa) umumiy «Ichki xato…» matni bilan keladi; qayta yuborishda 409 «allaqachon
  yuborilgan» bo‘lsa — e’tiroz yozilgan, karta yangilanadi.
- Fayl yuklab olish: `attachments[].id` → `…/dispute/files/{fileId}/link` → `url` 10 daqiqa ichida ochiladi. Yuklangan
  fayl nomi faqat lotin harflari (kirill nom `hujjat.pdf` bo‘ladi) — ekranda `attachments[].name` ko‘rsatilsin.
- Admin (FE-26) uchun e’tiroz ro‘yxati, javob va fayl havolasi yo‘llari tayyor; WAREHOUSE ga javob tugmasi
  ko‘rsatilmasin (403).

## Qurilmagan (keyingi turlar yoki ega qarori)

Keyingi turlar (ega qarori kerak emas):

- §6.6 `receivingStartedAt` — FE-16 qabul sahifasi bilan birga.
- Rekvizit so‘rovini kabinetda yoqish (`WHOLESALER_REQUISITES_CHANGE_ENABLED=on`) — admin frontendida ko‘rib chiqish
  oynasi chiqqach.
- Admin uchun e’tiroz oynasi (FE-26) — backend yo‘llari tayyor.
- E’tirozdan keyin aktni tuzatish (`actChanged = true`), javob muddati (SLA), egasiz fayllarni tozalash.
- O‘g‘irlangan kirish raqamini admin tiklashi — hozir superadmin hisobni bloklaydi.

Ega qarori yoki M2:

- `defectReturn`, `returnAct`, `OT-…` akt — brakni optovikka qaytarish (OMB-6) M2 da (ega savoli 82). **BE-57 da
  qurildi:** `returnAct`, `OT-…` akt; `defectReturn` — hali yo‘q (`docs/BE-57-OPTOVIKKA-QAYTARISH.md`).
- Qaytarib olish so‘rovini ombor ko‘rib chiqishi (`SCHEDULED`, `DONE`, `REJECTED`, olib ketish, `OT-…` akt), admin
  amallari va optovik bekor qilishi — OMB-6, M2 (ega savoli 82). **BE-57 da qurildi** (optovik bekor qilishidan
  tashqari).
- FE-25 admin kartasi uchun «Sotuv», «Qaytganlar» yo‘llari — ichki RPC lar tayyor, admin yo‘li qurilmagan.
- §4 qoralama (`draft`, `submit`) — ega savoli 43 tavsiyasi: taxtadan olinadi.
- `contractFile` — shartnoma skani saqlanmaydi (ega savoli 35).
- Kirish raqamini almashtirishda eski raqamga ham kod (ega savoli 99) — jadval tayyor (`old_code_verified_at`).
- Sotuvchi va YaTT operator kirish raqamini almashtirishi: kodsiz yo‘l yopildi (2026-12-24), o‘rniga alohida yo‘l **hali
  yo‘q** — o‘zi almashtira olmaydi, adminda ham bunday amal yo‘q. Optovik oqimi aynan ishlatilmadi [taklif]: u kodni
  faqat yangi raqamga yuboradi, o‘g‘irlangan sessiyani to‘xtatmaydi. Ega savoli: eski va yangi raqamga kod (jadval
  tayyor) yoki superadmin almashtiradimi?

Ma’lum cheklov: o‘chirilgan mahsulot braki `/stock/defects` da bor, panel `stockTotals.defective` esa faqat
o‘chirilmagan mahsulotlarni sanaydi — bunday optovikda ro‘yxat jami paneldan ko‘p bo‘lishi mumkin.

Frontend (Bahodir), 10-tur: `contract/pending-endpoints.json` dan o‘chirish mumkin — `PATCH /wholesaler/shipments/{}`,
`POST /wholesaler/shipments/{}/in-transit`, `POST /wholesaler/shipments/{}/cancel`,
`GET /wholesaler/products/pricing-preview`, `POST /wholesaler/contract/accept`.
