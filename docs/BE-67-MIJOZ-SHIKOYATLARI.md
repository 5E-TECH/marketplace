# BE-67 — Mijoz shikoyatlari: qayd etish, lid/buyurtma, sotuvchi va kreativga bog‘lash, chora

TZ 7-bo‘lim «Aldovli reklama» (01:457); №109, №178. Mijoz aldovli reklama yoki va’da haqida aytsa, operator yoki
nazoratchi shikoyatni yozadi; admin uni sotuvchi sahifasi va kreativga bog‘lab, izoh bilan yopadi va chora ko‘radi.
`[taklif]` — TZ da aniq yozilmagan, Claude tanlagan qaror (ega tasdiqlashi kerak).

## Qayerda

- **lead-service** — `lead.complaint` jadvali (migratsiya `1800000006700-customer-complaint.ts`), `ComplaintService`,
  RPC `LEAD_COMPLAINT_RPC` (`lead.complaint.*`). Sabab: lid, sotuvchi sahifasi (oqim) va firibgarlik markazi
  (`fraud_incident`, `fraud_action`) shu servisda — shikoyat ular bilan bir tranzaksiyada yoziladi.
- **api-gateway** — `AdminComplaintsController` (`/admin/complaints`): rollar, kreativni katalogda o‘chirish,
  akkauntni identity da bloklash, audit (`writeAudit`, BE-27).
- Eski `support/tickets` (identity, xaridor yo‘li) ishlatilmaydi va o‘zgartirilmadi — olib tashlash BE-70 da.

## Model

| Maydon | Izoh |
|---|---|
| `source` | `OPERATOR_CALL` (operator), `SUPERVISOR` (nazoratchi yoki admin), `SITE_FORM` [taklif] |
| `lead_id` | majburiy. `orderId` bilan yozilsa — shu buyurtma yaratilgan lid |
| `order_id` | berilgani yoki lidniki |
| `affiliate_id` | **majburiy** — liddan. Sotuvchisiz lid (sayt buyurtmasi) — 409 `COMPLAINT_NO_AFFILIATE`. Istisno — sayt formasi (BE-137) |
| `stream_id` | sotuvchi sahifasi — liddan (API lidida bo‘sh) |
| `product_id`, `creative_id` | kreativ ixtiyoriy, lid mahsulotining o‘chirilmagan kreativi bo‘lishi kerak (aks holda 400) |
| `status` | `NEW` → `IN_REVIEW` → `CLOSED` |
| `closed_by/at`, `close_comment` | yopilganda majburiy (bazada CHECK ham bor) |
| `measures`, `fraud_incident_id` | choralar va firibgarlik markazidagi hodisa |

## Yo‘llar

| Yo‘l | Rollar | Nima |
|---|---|---|
| `POST /admin/complaints` | OPERATOR_LEAD, SUPERVISOR, ADMIN, SUPERADMIN | Yozish: `leadId` yoki `orderId`, `text`, `creativeId?`, `source?` |
| `GET /admin/complaints` | ADMIN, SUPERADMIN | Ro‘yxat: `status`, `affiliateId`, `verified` (BE-137), `from`/`to` (Toshkent kuni), sahifa |
| `GET /admin/complaints/:id` | ADMIN, SUPERADMIN | Bitta shikoyat |
| `POST /admin/complaints/:id/review` | ADMIN, SUPERADMIN | «Ko‘rilmoqda» (faqat `NEW` dan; aks holda 409) |
| `POST /admin/complaints/:id/close` | ADMIN, SUPERADMIN | `comment` majburiy, `measures[]` |

- Manba rolga qarab: operator — doim `OPERATOR_CALL`, nazoratchi — doim `SUPERVISOR`, admin — `source` (sukut
  `SUPERVISOR`). Operator yozish yo‘li `/admin/` ostida — BE-44 qaytarish so‘rovi (`POST /admin/orders/:id/returns`)
  bilan bir xil: mijoz qo‘ng‘iroq qilganda lid kartasidan ham, buyurtma bo‘yicha ham yozadi [taklif].
- Har javobda mijoz raqami niqoblangan (`****4567`, DZ-11) — ro‘yxatda ham, bitta shikoyatda ham.
- AFFILIATE (va boshqa rollar) — hamma shikoyat yo‘lida 403 (TC3, TC5).

## Yopish va chora

Izohsiz yopish — 400, hech narsa o‘zgarmaydi (TC4). Choralar (bir nechtasi birga; bo‘sh — chorasiz yopish):

| Chora | Nima bo‘ladi | Firibgarlik tarixida |
|---|---|---|
| `REMOVE_CREATIVE` | Gateway avval kreativni katalogda o‘chiradi (offerdan chiqadi) va faylini o‘chiradi — admin kreativlar bo‘limidagi yo‘l (`deleteCreative`). Katalog ishlamasa 502, shikoyat ochiq qoladi. Kreativ allaqachon o‘chirilgan (404) — yopish davom etadi | `fraud_action` `REMOVE_CREATIVE` (nishon `CREATIVE`) |
| `MISLEADING_AD` | Firibgarlik markazida `MISLEADING_AD` hodisasi **ochiq qoladi** (taklif — `WARN`): keyingi jazo (ogohlantirish, to‘xtatish, haqni ushlash) o‘sha yerda | hodisa (`complaint:<id>`), keyingi qarorlar unga bog‘lanadi |
| `BLOCK_AFFILIATE` | Admin qaroridagi bilan **bir yo‘l** (`FraudService.blockAffiliate`, BE-35): hamma sahifasi to‘xtaydi, ushlangan haq bekor, sotuvchiga xabar (`fraud.measure.applied`); keyin gateway akkauntni bloklaydi (`identity.user.set-blocked`, BE-27/BE-55). Identity xatosi — 502 (shikoyat yopilgan, «Foydalanuvchilar» bo‘limida bloklanadi) | `fraud_action` `BLOCK_AFFILIATE` |

- Chora tanlansa, shu shikoyat bo‘yicha `MISLEADING_AD` hodisasi ochiladi (dalil: shikoyat matni, izoh, kreativ,
  buyurtma). `MISLEADING_AD` tanlanmagan yoki blok bo‘lsa — hodisa shu admin nomidan yopiladi (`RESOLVED`).
- Choralar sotuvchining firibgarlik tarixida: `GET /admin/fraud/actions?affiliateId=…` (sotuvchi kartasi ham shundan
  o‘qiydi, BE-55) va `GET /admin/fraud/incidents/:id`.
- Audit (`writeAudit`): `complaint.close` (Complaint; izoh, choralar, sotuvchi, sahifa, kreativ, hodisa, IP),
  `creative.delete` (Product; sabab — shikoyat va izoh), `user.block` (User; sabab).
- `REMOVE_CREATIVE` sotuvchi kabinetidagi choralar ro‘yxatiga chiqmaydi (`AFFILIATE_VISIBLE_MEASURES` — kreativni
  admin yuklaydi).

## Firibgarlik markaziga signal [taklif]

Sotuvchi bo‘yicha **30 kunda 3 ta va undan ko‘p** shikoyat (holatidan qat’i nazar) — firibgarlik markazida bitta
ochiq `MISLEADING_AD` hodisasi (`complaints:affiliate:<id>`, taklif — `WARN`). Har yangi shikoyat dalilni yangilaydi
(son, oxirgi 20 ta shikoyat ID si). Mavjud mexanizm — `FraudService.upsertOpen` (bir qoida + obyekt — bitta ochiq
hodisa). Chegara TZ da yo‘q — `COMPLAINT_SIGNAL` (`complaint.service.ts`).

## Testlar

- `apps/lead-service/src/complaint.integration.spec.ts` (Postgres, `TEST_DATABASE_URL`): TC1 (lid kartasidan, ro‘yxat,
  niqob), buyurtma bo‘yicha, rad etish holatlari, filtrlar, «ko‘rilmoqda», TC2 (kreativ — firibgarlik tarixida), TC4
  (izohsiz — 400, bazada CHECK), MISLEADING_AD, BLOCK_AFFILIATE, signal.
- `apps/lead-service/src/complaint.payload.spec.ts` — RPC yuklamalari (Postgres siz).
- `apps/api-gateway/src/leads/admin-complaints.http.spec.ts` — HTTP: TC1–TC5, manba rolga qarab, kreativ katalogda
  o‘chishi va tartibi, katalog/identity xatolari, audit.
- `route-roles.spec.ts` — OPERATOR_LEAD va SUPERVISOR ga `POST /admin/complaints`; snapshot (ADMIN, SUPERADMIN).

## Test serverda qo‘lda tekshirish

1. Operator (OPERATOR_LEAD) lid kartasidagi lid ID si bilan:
   `POST /api/v1/admin/complaints {"leadId":"<lid>","creativeId":"<kreativ>","text":"Reklamadagi aksiya yo‘q"}` → 201.
2. Admin: `GET /api/v1/admin/complaints?status=NEW` → shikoyat, `stream.code` (sotuvchi sahifasi), `customerPhone`
   `****1234` (TC1). `POST …/:id/review` → `IN_REVIEW`.
3. `POST …/:id/close {"measures":["REMOVE_CREATIVE"]}` (izohsiz) → 400 (TC4).
4. `POST …/:id/close {"comment":"Yozuv tinglandi","measures":["REMOVE_CREATIVE"]}` → 200; mahsulot kreativlari
   (`GET /admin/products/:id/creatives`) va offerda kreativ yo‘q; `GET /admin/fraud/actions?affiliateId=<sotuvchi>`
   da `REMOVE_CREATIVE`; `GET /admin/audit?entityType=Complaint` (TC2).
5. AFFILIATE token bilan `GET /api/v1/admin/complaints` va `POST /api/v1/admin/complaints` → 403 (TC3, TC5).

## Ochiq savollar

- ~~Sayt aloqa formasi (`SITE_FORM`)~~ — BE-137 da qilindi: `POST /storefront/complaints`, lidsiz va sotuvchisiz shikoyat ham
  ro‘yxatga tushadi ([hujjat](BE-137-BUYURTMA-HOLATI.md)). Admin qo‘lda ham `source: SITE_FORM` bilan kiritaveradi.
- Signal chegarasi (30 kunda 3 ta) va operatorga hamma lid bo‘yicha yozish ruxsati — ega tasdiqlashi kerak.
- Shikoyat yozilganini sotuvchiga xabar qilish va shikoyatlar sonini sotuvchilar ro‘yxatida ko‘rsatish — kartada yo‘q.
