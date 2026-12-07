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
| Elektron shartnoma (§3) | `POST /wholesaler/contract/accept` `{contractVersion, consentVersion}` | 200 `WholesalerProfileDto`. Versiya joriy emas — 400 `OFFER_NOT_ACCEPTED`. `REJECTED`, `SUSPENDED` va superadmin «nomidan kirish» rejimi — 403 |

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
| `GET /wholesaler/stock/defects` | `{items, returnAct: null}` — qaytarilmagan brak: qabuldagi (`RECEIVING`) va qaytgan posilkadagi (`RETURN`, `act` — BA-…), yangisi tepada, 200 tagacha. Jami panel `stockTotals.defective` bilan bir xil |
| `GET /wholesaler/stock/in-progress` | `{returning: [{productId, sorting, atCourier}], receiving: [], reservedOrders: [{productId, orders: ['L-…']}]}` |
| `GET /wholesaler/stock/acts/{BA-000123}.pdf` | Brak akti — faqat shu optovikning qatorlari, fayl `brak-akti_BA-000123.pdf`. Optovikning brak qatori yo‘q, noto‘g‘ri nom, `T-…`, `OT-…` — 404 |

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
- Partiya raqami `PS-…`, akt ID — `BA-000123`; `T-…` va `OT-…` hozircha 404.

## Qurilmagan (keyingi turlar yoki ega qarori)

Keyingi turlar (ega qarori kerak emas):

- §7 `GET /wholesaler/products/{id}/sales` va `/returns`.
- §9 `GET /wholesaler/stock/movements`, kuryerga topshirish akti `T-…` PDF, `POST /wholesaler/stock/lots/{id}/return-request`.
- §10 rekvizit, bank va kirish raqamini o‘zgartirish so‘rovlari va ularni admin ko‘rib chiqishi. 118-savol (bankni kim
  tasdiqlaydi) to‘smaydi: standart — admin tasdiqlaydi, tasdiqlanguncha eski hisob amal qiladi.
- §6.5 qabul aktiga e’tiroz va admin javobi.
- §6.6 `receivingStartedAt` — FE-16 qabul sahifasi bilan birga.

Ega qarori yoki M2:

- `defectReturn`, `returnAct`, `OT-…` akt — brakni optovikka qaytarish (OMB-6) M2 da (ega savoli 82).
- §4 qoralama (`draft`, `submit`) — ega savoli 43 tavsiyasi: taxtadan olinadi.
- `contractFile` — shartnoma skani saqlanmaydi (ega savoli 35).

Ma’lum cheklov: o‘chirilgan mahsulot braki `/stock/defects` da bor, panel `stockTotals.defective` esa faqat
o‘chirilmagan mahsulotlarni sanaydi — bunday optovikda ro‘yxat jami paneldan ko‘p bo‘lishi mumkin.

Frontend (Bahodir), 10-tur: `contract/pending-endpoints.json` dan o‘chirish mumkin — `PATCH /wholesaler/shipments/{}`,
`POST /wholesaler/shipments/{}/in-transit`, `POST /wholesaler/shipments/{}/cancel`,
`GET /wholesaler/products/pricing-preview`, `POST /wholesaler/contract/accept`.
