# BE-25 (10-tur): optovik kabineti — FE-23 kutayotgan endpointlar

Frontend FE-23 (`docs/api-taklif/fe-23-optovik-kabineti.md`, FrontEnd `dev` 7c159ff) bu yo‘llarni mock bilan ishlatayotgan
edi, backendda yo‘q edi. Bu turda ega qarori kerak bo‘lmagan qismi qurildi. Qolgani pastda «Qurilmagan» bo‘limida.

## Endpointlar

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

## Postavka: yangi maydonlar va qoidalar

- `InboundShipmentStatus.CANCELLED`. Ro‘yxat filtri va `counts.CANCELLED` da bor. Ombordagi «yo‘lda» soni
  (`incoming`), panel va «Diqqat talab qiladi» bekor qilinganni hisoblamaydi (ular `DECLARED`, `IN_TRANSIT` ni oladi).
- Javobda: `inTransitAt`, `inTransitBy`, `inTransitByRole` (optovik yoki xodim), `cancelledAt`, `cancelledBy`,
  `cancelReason`. `inTransitByName` — faqat xodimlar panelida (optovik kabineti xodim ismini ko‘rmaydi).
- Admin/omborchi `POST /admin/inventory/shipments/{id}/in-transit` ham kim va qachonni yozadi.
- E’lon qatorida ixtiyoriy `batch` (≤ 64) va `expiryDate` (§6.4). Qabulda omborchi kiritmasa, partiyaga e’londagi
  qiymat yoziladi; kiritsa — omborchiniki.
- Optovik kabinetida kelish sanasi bugundan (Toshkent) oldin bo‘lsa — 400, `details: [{field: 'expectedAt'}]`.
  Xodim yo‘lida (`POST /admin/inventory/shipments`) tekshirilmaydi: kelib bo‘lgan tovarni keyin kiritish mumkin.
- Qoldig‘i tugagan (`OUT_OF_STOCK`) sotuvdagi mahsulotga ham postavka ochiq (avval faqat `ACTIVE`).
- Bekor qilingan postavkani ombor qabul qila olmaydi — 409.

Migratsiya: inventory `1799539200000` (ustunlar va `CANCELLED` tekshiruvi). Env yo‘q.

## Xato javobidagi `details`

Servis ichida `BadRequestException({message, details: [{field, error}]})` endi RPC orqali gateway javobigacha yetadi
(`RpcHttpExceptionFilter` → `sendRpc` → `AllExceptionsFilter`). Avval faqat class-validator ro‘yxati `details` ga
aylanardi, servis bergan maydon xatosi yo‘qolardi (masalan, narx qarori `price`).

## Qabul qilingan qarorlar [taklif]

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

## Qurilmagan (keyingi turlar yoki ega qarori)

- §1 profil maydonlari (`directorName`, `cabinet`, `suspendReason`), §2 «Hujjat so‘raldi».
- §4 qoralama (`draft`, `submit`) — ega savoli 43 tavsiyasi: admin qoralamasi va sertifikati taxtadan olinadi.
- §6.5 qabul aktiga e’tiroz (fayllar bilan), §6.6 `receivingStartedAt`, `defectReturn`, `dispute`.
- §7 mahsulot sotuvi va qaytganlari, §8 partiyalar, §9 harakatlar, brak, jarayon, qaytarib olish, aktlar PDF.
- §10 rekvizit, bank va kirish raqamini o‘zgartirish so‘rovlari — bank o‘zgarishini kim tasdiqlashi (118-savol).

Frontend (Bahodir): `contract/pending-endpoints.json` dan o‘chirish mumkin — `PATCH /wholesaler/shipments/{}`,
`POST /wholesaler/shipments/{}/in-transit`, `POST /wholesaler/shipments/{}/cancel`,
`GET /wholesaler/products/pricing-preview`, `POST /wholesaler/contract/accept`.
