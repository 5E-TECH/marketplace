# BE-59 — Ombor: SKU va yacheykalar (TZ 6.6 OMB-2)

Omborchi tovar yoki yacheyka kodini skanerlab qoldiq, band, partiya va joyini ko‘radi, tovarni yacheykalar orasida
ko‘chiradi, shtrix-kodi yo‘q tovarga o‘zimizning SKU yorlig‘ini (Code128) chop etadi.

Ega qarori (2026-12-22): yorliq 100×60 mm termo, shtrix-kod Code128; o‘lcham sozlamada, printer EQ-07 da tanlansa
o‘zgaradi.

## Endpointlar (gateway, `ADMIN`, `WAREHOUSE`, `SUPERADMIN`)

| Yo‘l | Nima |
| --- | --- |
| `GET /warehouse/sku/{code}?type=sku\|cell` | Kod skani. `type` berilmasa — avval yacheyka, keyin SKU / shtrix-kod (aniq moslik). |
| `POST /warehouse/sku/{variantId}/move` | `{ fromCell, toCell, quantity, lotId? }` — yacheykadan yacheykaga. Javob — SKU ning yangi holati. |
| `GET /warehouse/sku/{variantId}/label?copies=&cell=` | SKU yorlig‘i PDF (har nusxa — bet). |
| `GET /warehouse/cells?search=&zone=&active=&page=&limit=` | Yacheyka ma’lumotnomasi: jami dona va SKU soni. |
| `POST /warehouse/cells` | `{ code, zone? }`. Takror kod (katta-kichik harf farqsiz) — 409 `CELL_EXISTS`. |
| `PATCH /warehouse/cells/{id}` | `{ code?, zone?, isActive? }`. Kod o‘zgarsa — SKU larning asosiy yacheykasi ham. |
| `GET /warehouse/settings/sku-label` | Yorliq o‘lchami (mm). |
| `PUT /warehouse/settings/sku-label` | `{ widthMm, heightMm }` (30–150) — faqat `ADMIN`, `SUPERADMIN`. |

Boshqa rollar (masalan `AFFILIATE`) — 403 (global `RolesGuard`, `route-roles.spec.ts`).

### Xato kodlari

- 404 `CODE_NOT_FOUND` — «Kod topilmadi: «X» — bunday SKU, shtrix-kod yoki yacheyka yo‘q».
- 409 `AMBIGUOUS_CODE` — shtrix-kod bir nechta tovarda (SKU lari aytiladi; SKU ni skanerlash kerak).
- 404 `SKU_NOT_IN_STOCK`, `CELL_NOT_FOUND`, `LOT_NOT_FOUND`, `SKU_NOT_FOUND`.
- 409 `INSUFFICIENT_IN_CELL` (yacheykada nechta borligi aytiladi), `CELL_INACTIVE`, `LOT_NOT_IN_CELL`,
  `INSUFFICIENT_IN_LOT`, `CELL_EXISTS`.
- 400 `CODE_NOT_ENCODABLE` — kod Code128 ga sig‘maydi (1–48 belgi, ASCII).

## Ma’lumot modeli (inventory, migratsiya `1800000010700-warehouse-cells`)

- `warehouse_cell` — yacheyka ma’lumotnomasi: `code` (katta harfda; ombor ichida `upper(code)` noyob), `zone`,
  `is_active`.
- `stock.cell` — SKU ning **asosiy** yacheykasi (BE-17 qabulida yoziladi, yig‘ish ro‘yxatida chiqadi). Endi qabulda
  yacheyka ma’lumotnomaga bog‘lanadi: yo‘q bo‘lsa yaratiladi (zona — kod prefiksi), nofaol bo‘lsa — 400.
- `stock_cell` — SKU ning asosiydan **boshqa** yacheykalardagi donasi. Asosiy yacheykadagi dona = omborda − boshqa
  yacheykalar. Shuning uchun jami joylashuv doim `quantity_on_hand` ga teng.
- `stock_lot.cell_id` — partiya yacheykasi (qabulda — qabul yacheykasi; `null` — asosiy yacheykada).
- `warehouse_setting` — `sku_label` = `{ widthMm, heightMm }` (sukut 100×60).
- Migratsiya mavjud `stock.cell` va postavka qatorlaridagi yacheykalarni ma’lumotnomaga ko‘chiradi va partiyalarga o‘z
  qabul qatorining yacheykasini yozadi.

## Qoidalar

- **Ko‘chirish qoldiqni o‘zgartirmaydi** (mezon 2): `stock` ga tegilmaydi; jurnalda `TRANSFER`, `quantity` — ko‘chgan
  dona, `on_hand_after` — o‘zgarmagan qoldiq, `reference_type = CELL_MOVE`, `reference_id` — qabul qilgan yacheyka,
  sabab «Yacheyka A-01 → B-02». Optovik kabineti jurnaliga (`wholesaler/stock/movements`) chiqmaydi.
- **Partiya yacheykasi yo‘qolmaydi** (mezon 4): `lotId` siz ko‘chirishda partiyalar o‘z yacheykasida qoladi; `lotId`
  bilan — partiya ham ko‘chadi, qisman bo‘lsa partiya ikkiga bo‘linadi (partiya raqami, muddat, postavka qatori,
  `notified_at` saqlanadi). Yangi postavka boshqa yacheykaga qabul qilinsa — eski asosiy yacheykadagi dona va partiyalar
  o‘z joyida qoladi (`stock_cell` ga yoziladi), yangi yacheyka asosiy bo‘ladi.
- **Bo‘lingan partiya optovik uchun — bitta partiya.** `lotId` bilan qisman ko‘chirilgan partiya bir necha `stock_lot`
  qatorida (bo‘lakda) turadi, postavka qatori esa bitta. `GET /wholesaler/stock/lots`, qaytarib olish so‘rovi, OT-akt,
  90 kunlik ro‘yxat (BE-98) va saqlash soni (BE-118) bitta hisobdan (`WholesalerStockService.lotItems`) oladi:

  | Maydon | Qoida |
  | --- | --- |
  | `onHand` | Hamma bo‘laklar yig‘indisi; so‘rov chegarasi (`1..onHand`) va akt tekshiruvi ham shu |
  | `status` | Yig‘indi 0 — `EMPTY`; partiya sotuvdan chiqqan — `WITHDRAWN`; aks holda `ON_SALE`. Bitta bo‘lak bo‘shasa — partiya bo‘sh emas |
  | `expiryDate`, `saleUntil`, `daysLeft`, `expiryWarning` | Partiyaniki: bo‘linishda ko‘chiriladi, hamma bo‘lakda bir xil (farq qilib qolsa — eng yaqini) |
  | `stockLotId` | Qoldig‘i bor eng eski bo‘lak; hammasi bo‘sh — asl bo‘lak. So‘rovga ham shu yoziladi (faqat ma’lumot uchun) |
  | `cell` | Qabuldagi yacheyka — ko‘chirishda o‘zgarmaydi. Bo‘laklarning hozirgi joyi — `GET /warehouse/sku/{code}` |

  `LIMIT` (500) partiyalarni sanaydi, bo‘laklarni emas. Admin `GET /admin/inventory/lots` avvalgidek — har bo‘lak alohida.
- **Bo‘lingan partiyani topshirish** (BE-57): dona asl bo‘lakdan boshlab, `stock_lot.id` tartibida hamma bo‘laklardan
  kamayadi (so‘rov yozilgandan yoki akt tuzilgandan keyin bo‘lingan bo‘lsa ham). Bo‘lak asosiydan boshqa yacheykada
  bo‘lsa, olingan dona `stock_cell` dan ham chiqadi; yozuvda kam bo‘lsa (`lotId` siz ko‘chirilgan) — qolgani asosiy
  yacheykadan. Partiya, `stock_cell` va joylashuv manfiy bo‘lmaydi, jami joylashuv = omborda.
- **Yig‘ish ro‘yxati** (BE-19, `inventory.variant-cells`): yacheyka ma’lumotnomadan (kod va `zone`); asosiy yacheykada
  dona bo‘lsa — u, bo‘lmasa eng ko‘p dona turgan yacheyka.
- **SKU yorlig‘i** (mezon 3): Code128 ga yig‘ish skaneri (BE-19 `POST /warehouse/tasks/{id}/scan`) taniydigan kod
  yoziladi — bo‘sh bo‘lmagan shtrix-kod, bo‘lmasa SKU (skaner qoidasi bilan bir xil). Yorliqda: nom (+ variant), Code128
  va uning matni, SKU, yacheyka. Uslub — posilka yorlig‘i (C1.45): ramka, DejaVu shrift. Modul kengligi termo printer
  nuqtasiga (203 dpi) karrali. Raqamli juft uzunlikdagi kod — C to‘plami, qolgani — B.

## [taklif]lar (ega tasdiqlaydi)

1. Joylashuv modeli: asosiy yacheyka + boshqa yacheykalar (`stock_cell`). Chiqim, tuzatish, hisobdan chiqarish va
   qaytish joyni bilmaydi — o‘zgarish asosiy yacheykaga tushadi; boshqa yacheykalar jami qoldiqdan oshsa, `cell_id`
   tartibida oxirgilari kesiladi (o‘qishda va keyingi ko‘chirish/qabulda bazada).
2. Bir xil kod ham yacheyka, ham SKU bo‘lsa — `type` siz skanda yacheyka ustun; `?type=sku` bilan SKU.
3. Qabulda noma’lum yacheyka avtomatik ma’lumotnomaga qo‘shiladi (BE-17 oqimi buzilmasin); zona — kod prefiksi
   (`A-01` → `A`). Nofaol yacheykaga qabul — 400.
4. Yacheyka o‘chirilmaydi — `isActive: false` (tarix va partiya havolalari saqlanadi); nofaol yacheykadagi tovar joyida
   qoladi, unga ko‘chirish va qabul yo‘q.
5. Yacheyka CRUD va yorliq — omborchi ham (`WAREHOUSE`); yorliq o‘lchamini o‘zgartirish — faqat admin, superadmin.
6. Yorliq o‘lchami chegarasi 30–150 mm; nusxa 1–100; kod 48 belgigacha; skanda oxirgi 10 harakat.
7. Mahsulotda shtrix-kod bo‘lsa ham yorliq chiqadi — Code128 da o‘sha shtrix-kod (aks holda yig‘ish skaneri SKU ni
   tanimaydi: BE-19 shtrix-kod bo‘lsa faqat uni qabul qiladi).
8. Band qilish yacheyka bo‘yicha emas (SKU bo‘yicha) — ko‘chirishda band dona ham ko‘chishi mumkin.
9. Bo‘lingan partiya topshirilganda dona asl (eng eski) bo‘lakdan boshlab olinadi. Omborchi amalda boshqa
   yacheykadan olsa, keyin ko‘chirish bilan to‘g‘rilaydi.
10. Bo‘lingan partiyada `stockLotId` — qoldig‘i bor eng eski bo‘lak, `cell` — qabuldagi yacheyka.

## Qolgan ishlar va xavflar

- Frontend (FE-17 ombor ekrani): skan, ko‘chirish, yorliq, yacheykalar sahifasi — alohida karta.
- Printer modeli (EQ-07) tanlangach — o‘lchamni `PUT /warehouse/settings/sku-label` bilan o‘rnatish va haqiqiy printerda
  sinov (Code128 modul kengligi 203 dpi ga moslangan; 300 dpi printerda ham o‘qiladi, lekin tekshirish kerak).
- Asosiy yacheykasi yozilmagan qoldiq (admin `POST /admin/inventory/inbound` BE-16 kirimi) yacheykada ko‘rinmaydi va
  ko‘chirilmaydi — qabul orqali yacheyka yozilgach ishlaydi.
- Katalog shtrix-kodi noyob emas — bir nechta tovarda bo‘lsa skan 409 qaytaradi.
- **Bo‘linmagan** partiya asosiydan boshqa yacheykada tursa (butunlay ko‘chirilgan yoki keyingi postavka boshqa
  yacheykaga qabul qilingan), topshirishda `stock_cell` kamaymaydi: 10 dona topshirilsa ham o‘sha yacheykada 10 dona
  ko‘rinib turadi, asosiysida 10 dona kam. Jami to‘g‘ri. Avvaldan bor kamchilik, xulqi ataylab o‘zgartirilmadi; tuzatish —
  `writeOffShipmentLot` dagi `parts.length > 1` shartini olib tashlash.
- Bo‘lingan partiyaga muddat xabari har bo‘lak uchun alohida boradi: bo‘linishda `expiry_warned_at` ko‘chirilmaydi
  (BE-58 — ogohlantirish berilgan partiya bo‘linsa, ertasi kuni yangi bo‘lak uchun yana xabar), «sotuvdan chiqdi»
  xabarida ham bo‘laklar alohida qator.
- Partiyani qisman ko‘chirish bir vaqtda shu partiyaga qaytarib olish so‘rovi yoki (qabuldagi braki ham bor aktda)
  topshirish bilan to‘qnashsa, PostgreSQL bittasini `40P01` (deadlock) bilan bekor qilishi mumkin: dona yo‘qolmaydi,
  amalni takrorlash kerak. Sabab — postavka qatori va partiya qulflari teskari tartibda (BE-59 dan beri). Taklif —
  `LotReturnRequestService.create` va `lockSourceRows` da `FOR NO KEY UPDATE`.
- Sotuv (`consumeLots`) va kesish (`trimLots`) muddati bir xil partiyalarni ID ning matn tartibida oladi (10 — 9 dan
  oldin): faqat qaysi biri avval kamayishiga ta’sir qiladi, jami to‘g‘ri.

## Testlar

- `warehouse-sku.integration.spec.ts` — skan, ko‘chirish, ma’lumotnoma, yorliq.
- `split-lot.integration.spec.ts` — bo‘lingan partiya: ro‘yxat, `LIMIT`, so‘rov, akt, topshirish va joylashuv, 90 kunlik
  ro‘yxat, haftalik xabar, saqlash soni.
