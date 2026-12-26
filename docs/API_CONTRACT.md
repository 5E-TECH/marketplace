# Elchi Marketplace — API kontrakt (MVP / Faza 1: sotuvchi kabineti)

> **Maqsad.** FE (seller-cabinet) va BE bir xil interfeysga qarab ishlashi uchun har
> endpoint'ning **request/response shakli, validatsiya, rol, xato** aniq belgilangan.
> Bu `archive/MARKETPLACE_PLAN.md` (§5 model, §6 enum, §13 route) ni **to'ldiradi** — ular bilan
> ziddiyat bo'lsa, model/enum manba, bu fayl esa "sim shakli" (wire format).
>
> **Maintenance rule.** Route/DTO/xato o'zgarsa — shu faylni ham yangilang. Swagger shu
> kontraktdan generatsiya qilinadi (C0.3).

> **Eskirgan joylari bor (BE-138).** Yo'llar, so'rov va javoblarning amaldagi ro'yxati — [`openapi.json`](./openapi.json)
> (koddan). Bu fayldan umumiy konvensiyalar (§1), auth cookie'lari (§2.2.1) va BE-87 xabarlari (§8.11) amalda; do'kon
> modeli (`/admin/shops`, `/seller/*`, eski `/admin/finance/*`) BE-29, BE-70 va BE-138 da o'chirilgan.

Holat: **DRAFT** · 2026-07 · Qamrov: **Faza 1 MVP**. Faza 2/3 (storefront/cart/checkout/
payment) — §12 placeholder.

---

## 1. Konvensiyalar

### 1.1 Base URL & versiyalash
```
Prod:  https://api.<domen>/api/v1
Dev:   http://localhost:3000/api/v1
```
- Barcha route `/api/v1` prefiksi bilan. Breaking o'zgarish → `/api/v2`.
- Format: **JSON** (`Content-Type: application/json`). Fayl yuklash — `multipart/form-data` (§6.6).

### 1.2 Autentifikatsiya
```
Authorization: Bearer <access_jwt>
```
- Public route'lardan tashqari hammasi shu header'ni talab qiladi. Yo'q/muddati o'tgan → `401`.
- Rol yetmasa → `403`. O'zganing resursi → `403` (SelfGuard).

### 1.3 Muvaffaqiyatli javob (envelope)
Barcha 2xx javob **bir xil qobiqda**:
```jsonc
{
  "statusCode": 200,
  "message": "OK",
  "data": { /* resurs yoki pagination */ }
}
```
- `data` — obyekt, massiv yoki `null` (masalan 204-ma'noli amallar).
- Yaratish → `201` + `data` = yaratilgan resurs.

### 1.4 Pagination
List endpoint'lar query oladi: `?page=1&limit=20&sort=createdAt:desc&search=...`
- `page` ≥ 1 (default 1), `limit` 1..100 (default 20).
- `sort` = `maydon:asc|desc`. Ruxsat etilgan maydonlar har endpoint'da.
- Javob `data` shakli:
```jsonc
{
  "items": [ /* ... */ ],
  "total": 137,
  "page": 1,
  "limit": 20,
  "totalPages": 7
}
```

### 1.5 Xato formati (barcha 4xx/5xx bir xil)
```jsonc
{
  "statusCode": 400,
  "message": "Validation failed",        // yoki string[] (validatsiya ro'yxati)
  "errorCode": "VALIDATION_ERROR",        // barqaror mashina-o'qiydigan kod
  "details": [                            // ixtiyoriy: maydon bo'yicha
    { "field": "phone", "error": "phone noto'g'ri formatda" }
  ]
}
```

**Barqaror `errorCode` lug'ati:**

| HTTP | errorCode | Qachon |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Body/query validatsiyadan o'tmadi |
| 400 | `BUSINESS_RULE_VIOLATION` | Biznes qoida (masalan manfiy qoldiq) |
| 401 | `UNAUTHENTICATED` | Token yo'q/yaroqsiz/muddati o'tgan |
| 403 | `FORBIDDEN` | Rol yetmaydi yoki o'zganing resursi |
| 404 | `NOT_FOUND` | Resurs topilmadi |
| 409 | `CONFLICT` | Dublikat (unique buzilishi: phone/slug/sku) |
| 409 | `INVALID_STATE` | State machine ruxsat bermaydi (masalan approved shopni qayta approve) |
| 422 | `INSUFFICIENT_STOCK` | Qoldiq yetarli emas (reserve/checkout) |
| 429 | `RATE_LIMITED` | Limit oshdi |
| 500 | `INTERNAL_ERROR` | Kutilmagan xato (batafsil log'da, javobda emas) |

### 1.6 Umumiy maydon qoidalari

| Tur | Qoida |
|---|---|
| `id` | `string` (bigint → JSON'da string, aniqlik yo'qolmasin). Masalan `"1024"`. |
| Pul | `number`, 2 kasr (masalan `149900.00` → `149900`). Valyuta **UZS** (implicit, MVP). Manfiy emas. |
| `phone` | `string`, format **`+998XXXXXXXXX`** (12 belgi, +998 + 9 raqam). |
| `slug` | `string`, `^[a-z0-9]+(-[a-z0-9]+)*$`, avtomat generatsiya (nomdan), tahrir mumkin. |
| Sana | **ISO-8601 UTC**, masalan `"2026-07-21T18:30:00.000Z"`. |
| `enum` | PRD §6 dagi qiymatlar (masalan `ProductStatus`), **UPPERCASE**. |
| Matn | `name` 1..255, `description` ≤ 5000, `sku` 1..100. |

---

## 2. Auth & Identity

### 2.1 JWT struktura
**Access token** (qisqa umr), claim'lar:
```jsonc
{
  "sub": "1024",            // user id
  "role": "SELLER",         // Roles enum
  "shopId": "55",           // faqat SELLER uchun (aks holda yo'q)
  "iat": 1721580000,
  "exp": 1721583600
}
```
- **Access muddati:** 1 soat. **Refresh muddati:** 7 kun.
- Imzo: `HS256`, `JWT_SECRET` (env). Refresh alohida `JWT_REFRESH_SECRET`.

### 2.2 Refresh oqimi (rotation)
- `login`/`register` → `{ accessToken, refreshToken }` qaytaradi.
- Access muddati o'tsa → `POST /auth/refresh {refreshToken}` → **yangi juftlik**; eski refresh **bekor** qilinadi (rotation).
- `POST /auth/logout` → refresh bekor qilinadi.
- FE: access'ni memory/localStorage, refresh'ni saqlaydi; 401 da bir marta refresh, keyin login'ga.

### 2.2.1 HttpOnly cookie rejimi (tavsiya etiladi)
`login`, `register` va `refresh` tokenlarni body'dan tashqari HttpOnly cookie'ga
ham yozadi: `accessToken` (`Path=/api/v1`) va `refreshToken`
(`Path=/api/v1/auth`). JS ularni o'qiy olmaydi — XSS'da token o'g'irlanmaydi.
HTTPS'da `Secure; SameSite=None`, HTTP'da `SameSite=Lax`.

FE cookie rejimiga o'tish uchun:
- Barcha so'rovlar `credentials: 'include'` (axios: `withCredentials: true`) bilan.
- Barcha so'rovlarga `X-Requested-With: XMLHttpRequest` sarlavhasi. Cookie
  bilan kelgan `POST/PUT/PATCH/DELETE` shu sarlavhasiz **`403`** (CSRF
  himoyasi); ochiq (`public`) route'da esa cookie e'tiborsiz qoladi — so'rov
  anonim bajariladi.
- Tokenni localStorage'ga yozmaslik va `Authorization` yubormaslik. Header
  berilsa u cookie'dan **ustuvor**.
- 401 oqimi o'zgarmaydi: muddati o'tgan access cookie ham yuboriladi → `401` →
  bir marta `POST /auth/refresh` (body'siz, cookie'dan o'qiladi). Refresh rad
  etilsa backend ikkala cookie'ni o'zi tozalaydi.
- Chiqish — `POST /auth/logout` (ikkala cookie tozalanadi).

O'tish davrida tokenlar body'da ham qaytadi (`AUTH_TOKENS_IN_BODY=true`,
default). FE to'liq cookie'ga o'tgach serverda `AUTH_TOKENS_IN_BODY=false`
qilinadi: `login`/`refresh` → `{}`, `register` → `{ user }` — tokenlar faqat
cookie'da. Body'da qolgan token XSS'da `POST /auth/refresh` orqali o'qilishi
mumkin, shuning uchun to'liq himoya faqat shu flag o'chgach.

`AUTH_TOKENS_IN_BODY=false` dan OLDIN ikkala frontendda tekshiring (aks holda
kirgan foydalanuvchining `POST/PATCH/DELETE` so'rovlari `403` oladi, ochiq
route'larda esa — savat, checkout — anonim bajariladi):
- barcha so'rovlarda `X-Requested-With: XMLHttpRequest` bor (kabinet axios'i
  va storefront `apiRequest`);
- storefront `/api/backend/*` proksisi `X-Requested-With` ni backendga
  uzatadi va `POST /auth/refresh` ga ruxsat beradi (aks holda access token
  muddati tugagach sessiya tiklanmaydi);
- storefront proksisi `X-Forwarded-Proto` ni ham uzatadi — HTTPS'da cookie
  `Secure` bayrog'i bilan yoziladi.

### 2.2.2 Proksi orqali mijoz IP'si
Rate limit va audit jurnali mijoz IP'si bo'yicha ishlaydi. Storefront
`/api/backend/*` proksisi o'ziga kelgan `X-Forwarded-For` sarlavhasini backendga
**o'zgartirmasdan** uzatadi (qo'shmasdan, kesmasdan, chapdagi qiymatni
tanlamasdan). Backend ichki tarmoq manzillarini (caddy, cloudflared,
storefront) tashlab, birinchi ommaviy manzilni mijozniki deb oladi — mijoz
o'zi yozib yuborgan qiymat Cloudflare qo'shgan haqiqiy IP'dan chapda qoladi va
hisobga olinmaydi. Uzatilmasa barcha xaridorlar storefront konteynerining
bitta IP'si bo'lib ko'rinadi: login limiti hammaga birdan ishlaydi. Batafsil:
`docs/C4.8-TRUST-PROXY.md`.

### 2.3 OTP qarori (MVP)
- **MVP'da telefon OTP YO'Q.** Sabab: sotuvchi baribir **admin approve**'dan o'tadi (soxta ro'yxat bloklanadi), SMS xarajati/murakkabligi keyinga. `phone` **unique** bilan himoyalanadi.
- Mijoz (xaridor) SMS kod bilan kabinetiga kiradi — `/customer/auth/*`, `/customer/orders*` (BE-107): [`BE-107-MIJOZ-KABINETI.md`](./BE-107-MIJOZ-KABINETI.md).

### 2.4 Endpoints

**`POST /auth/register` · public** — sotuvchi ro'yxati (§12).
```jsonc
// Request
{
  "name": "Akmal Karimov",
  "phone": "+998901234567",
  "password": "Secret123",        // min 8, kamida 1 harf + 1 raqam
  "shopName": "Akmal Store",
  "regionId": "12"                // Elchi region (geo)
}
// 201 data
{
  "user": { "id": "1024", "name": "Akmal Karimov", "phone": "+998901234567", "role": "SELLER", "isActive": false },
  "shop": { "id": "55", "name": "Akmal Store", "slug": "akmal-store", "status": "PENDING" },
  "accessToken": "eyJ...", "refreshToken": "eyJ..."
}
```
- Atomik: `user(SELLER,inactive)` + `shop(PENDING)`; biri xato → ikkalasi rollback.
- Xato: `409 CONFLICT` (phone band), `400 VALIDATION_ERROR`.
- **Eslatma:** `isActive=false` — approve'gacha faqat kabinetga kiradi, storefront'da ko'rinmaydi.

**`POST /auth/login` · public**
```jsonc
// Request
{ "phone": "+998901234567", "password": "Secret123" }
// 200 data
{ "user": { "id":"1024","name":"...","role":"SELLER","shopId":"55" }, "accessToken":"...", "refreshToken":"..." }
```
- Xato: `401 UNAUTHENTICATED` (phone/parol noto'g'ri — **bir xil xabar**, foydalanuvchi mavjudligini oshkor qilmaslik uchun).
- Sotuvchi va optovik SMS kod bilan kiradi (BE-06, BE-30); `SMS_LOGIN=off` rejimda (MVP) — shu yo'l bilan, hisobni superadmin
  `POST /admin/users` ochadi: [`BE-140-PAROL-BILAN-KIRISH.md`](./BE-140-PAROL-BILAN-KIRISH.md).
- YaTT operator SMS kod bilan o'zi ro'yxatdan o'tadi, admin tasdiqlaydi: [`BE-80-YATT-OPERATOR.md`](./BE-80-YATT-OPERATOR.md). Haqi va
  pul yechishi: [`BE-81-YATT-OPERATOR-HAQI.md`](./BE-81-YATT-OPERATOR-HAQI.md).

**`POST /auth/refresh` · public** — `{refreshToken}` → `{accessToken, refreshToken}`. Yaroqsiz → `401`.
**`POST /auth/logout` · auth** — `{refreshToken}` → `204`-ma'noli (`data:null`).
**`GET /auth/me` · auth** — joriy user + (seller bo'lsa) shop qisqa profili.

---

## 3. Sellers — shop profil

**`GET /sellers/me` · SELLER** — o'z do'koni to'liq profili (`shop` §5.1).
**`PATCH /sellers/me` · SELLER**
```jsonc
// Request (barcha maydon ixtiyoriy)
{ "name":"...", "description":"...", "phone":"+998...", "logoUrl":"...", "bannerUrl":"...",
  "regionId":"12", "districtId":"140", "address":"..." }
// 200 data: yangilangan shop
```
- `slug`, `status`, `elchiMarketId`, `rating` — **tahrir qilib bo'lmaydi** (server boshqaradi). Yuborilsa — e'tiborsiz yoki `400`.
- Boshqa do'kon → `403 FORBIDDEN` (SelfGuard).

---

## 4. Categories

**`GET /categories` · public** — daraxt (ierarxik).
```jsonc
// 200 data
[ { "id":"1","name":"Elektronika","slug":"elektronika","iconUrl":"...","children":[
      { "id":"7","name":"Telefonlar","slug":"telefonlar","children":[] } ] } ]
```
- Query: `?flat=true` → tekis ro'yxat (`parentId` bilan). `?activeOnly=true` (default true).

**Admin CRUD** (C1.10): `POST/PATCH/DELETE /admin/categories` — `{name, parentId?, iconUrl?, sortOrder?}`. Dublikat slug → `409`.

---

## 5. Products + variants

### 5.1 Ro'yxat
**`GET /products/my` · SELLER** — o'z mahsulotlari, pagination.
- Query: `page, limit, search, status(ProductStatus), categoryId, sort(createdAt|price|name:asc|desc)`.
- `data` = pagination envelope; `items[]` = product qisqa (`id,name,slug,price,status,imageUrl,hasVariants,createdAt`).

**`GET /products/:id` · SELLER** — to'liq product + variants[]. O'zganiki → `403`.

**`GET /storefront/shops/:shopId/products` · PUBLIC** — faol do'konning faol
mahsulotlari. `page, limit, search, categoryId, minPrice, maxPrice, sort`
filtrlari qo'llanadi. Do'kon topilmasa yoki faol bo'lmasa → `404`.

**`GET /storefront/shops/featured` · PUBLIC ✅ C6.6** — bosh sahifa uchun
`isFeatured=true` bo‘lgan faol do‘konlar (`rating DESC`, ko‘pi bilan 20 ta).

### 5.1.1 Hududlar ✅ C1.44

**`GET /regions` · PUBLIC** — Elchi bilan sinxronlangan faol viloyatlar:
`[{ id, name, satoCode }]`.

**`GET /regions/:regionId/districts` · PUBLIC** — tanlangan viloyatning faol
tumanlari: `[{ id, regionId, name, satoCode }]`.

**`POST /admin/integration/geo/sync` · ADMIN / SUPERADMIN** — Elchi region va
tumanlarini darhol sinxronlaydi. Javob:
`{ regions, districts, added, updated, deleted }`. Sinxronlash har kuni soat
02:00 (`Asia/Tashkent`) da avtomatik ham bajariladi; Elchi ro‘yxatidan yo‘qolgan
hududlar soft-delete qilinadi.

### 5.2 Yaratish / tahrir
**`POST /products` · SELLER**
```jsonc
{
  "name":"Adidas krossovka","categoryId":"7","description":"...",
  "price":499000,"oldPrice":599000,
  "images":["https://.../1.jpg","https://.../2.jpg"],   // birinchisi cover
  "attributes":{"brand":"Adidas","material":"charm"},
  "hasVariants":true,
  "status":"DRAFT"                                        // default DRAFT
}
// 201 data: yaratilgan product (slug avtomat: "adidas-krossovka", shop ichida unique)
```
- Validatsiya: `name` 1..255, `price` > 0, `status ∈ ProductStatus`, `categoryId` mavjud bo'lsin.
- `shopId`/`ownerUserId` — **body'dan olinmaydi**, token'dan (`shopId`). Yuborilsa e'tiborsiz.
- Dublikat slug (shop ichida) → `409`.
- `imageUrl` yoki `images[]` ichida kamida bitta rasm bo‘lishi shart; aks holda `400`.

**`POST /admin/products` · ADMIN / SUPERADMIN** — admin tanlangan do‘kon
uchun mahsulot yaratadi. Seller yaratish body’siga qo‘shimcha ravishda `shopId`
majburiy:
```jsonc
{
  "shopId":"15",
  "name":"Adidas krossovka",
  "categoryId":"7",
  "price":499000,
  "images":["https://.../1.jpg","https://.../2.jpg"],
  "status":"ACTIVE"
}
```
- Mahsulot `shopId` dagi do‘kon va uning egasiga biriktiriladi.
- Amalni bajargan admin `product.create` audit yozuvida saqlanadi.
- Seller endpointidagi rasm talabi va qolgan validatsiyalar bunda ham amal qiladi.

**`PATCH /products/:id` · SELLER** — yuqoridagi maydonlar (barchasi ixtiyoriy). O'zganiki → `403`.
**`DELETE /products/:id` · SELLER** — soft-delete (`isDeleted=true`). → `204`-ma'noli.

### 5.3 Variantlar
> Variantsiz mahsulotga ham server **1 ta default variant** yaratadi (sklad `variantId` bo'yicha).

**`POST /products/:id/variants` · SELLER**
```jsonc
{ "sku":"ADI-RED-42","name":"Qizil / 42","attributes":{"rang":"qizil","o'lcham":"42"},
  "price":null,          // null → product.price
  "oldPrice":null,"barcode":"4780000000000","imageUrl":"...","isActive":true }
// 201 data: variant
```
- `sku` **global unique** → dublikat `409`.

**`PATCH /products/:id/variants/:vid`** — tahrir. **`DELETE /.../:vid`** — soft-delete (oxirgi/default variantni o'chirib bo'lmaydi → `409 INVALID_STATE`).

---

## 6. Inventory

### 6.1 Omborlar
**`GET /inventory/warehouses` · SELLER** — o'z omborlari.
**`POST /inventory/warehouses` · SELLER**
```jsonc
{ "name":"Asosiy ombor","regionId":"12","districtId":"140","address":"...","isDefault":true }
// 201 data: warehouse. Birinchi ombor avtomat isDefault=true.
```

### 6.2 Qoldiq
**`GET /inventory/stock` · SELLER** — pagination.
- Query: `warehouseId?, variantId?, productId?, lowOnly?(bool), search?`.
- `items[]`: `{ variantId, productName, variantName, sku, warehouseId, warehouseName, onHand, reserved, available, lowStockThreshold }` (`available = onHand − reserved`).

**`GET /inventory/stock/low` · SELLER** — `available ≤ lowStockThreshold` bo'lganlar (= `?lowOnly=true` qisqartmasi).

### 6.3 Kirim / tuzatish (movement)
**`POST /inventory/stock/inbound` · SELLER**
```jsonc
{ "variantId":"88","warehouseId":"3","quantity":50,"reason":"Yangi partiya",
  "idempotencyKey":"po-2026-07-21-001" }     // ixtiyoriy, takror-himoya
// 200 data: { variantId, warehouseId, onHand, reserved, available }
```
- `quantity` > 0. Yangi (variant,warehouse) juftligi bo'lsa — stock qatori avtomat yaratiladi.

**`POST /inventory/stock/adjust` · SELLER**
```jsonc
{ "variantId":"88","warehouseId":"3","delta":-5,"reason":"Yaroqsiz",
  "idempotencyKey":"adj-..." }               // delta signed (+/−)
// 200 data: yangi holat
```
- **Invariant:** natija `onHand − reserved ≥ 0` bo'lmasa → `422 INSUFFICIENT_STOCK` (holat o'zgarmaydi).
- Har amal `stock_movement` jurnaliga `actorId`(token) bilan yoziladi.

> **Muhim:** `reserve/commit/release` — bu **tashqi API emas**, ichki RMQ pattern (checkout chaqiradi, §8 PRD). Bu yerda faqat **seller qo'lda** ishlatadigan inbound/adjust bor.

### 6.4 Media upload
**`POST /files/upload` · SELLER** · `multipart/form-data`, maydon `file`.
- Ruxsat: `jpeg/png/webp`, ≤ **5 MB**. Aks holda `400 VALIDATION_ERROR`.
- `201 data`: `{ url, size, mime }`. URL'ni product `images[]` ga qo'yasiz.

---

## 7. Seller orders & dashboard

**`GET /seller/orders` · SELLER** — o'z sub-buyurtmalari (`sales_order_seller` + Elchi status), pagination.
**`GET /seller/orders/:id/label` · SELLER / OPERATOR ✅ C1.45** — o‘z
do‘konidagi shipment uchun 100x60 mm `application/pdf` yorliq. QR ichida
Elchi `qr_code_token`; yorliqda jo‘natuvchi do‘kon, qabul qiluvchi, telefon,
viloyat/tuman, manzil, mahsulotlar (4 tagacha, qolgani "+ yana N") va kuryer
oladigan summa (Elchi `to_be_paid`) mavjud. Token bazada bo‘lmasa Elchi’dan
olinib saqlanadi. Shipment yoki (Elchi’da ham) token yo‘q → `409`, begona do‘kon
buyurtmasi → `404`.
**`POST /seller/orders/labels` · SELLER / OPERATOR ✅ C1.45** —
`{ "orderIds":["101","102"] }`; 1–100 ta yorliqni bitta ko‘p sahifali PDF qiladi.
Yorlig‘i chiqmaganlar partiyani yiqitmaydi: ular `X-Labels-Skipped` headerida
(URI-encoded JSON `[{ orderId, sellerOrderId?, reason }]`) qaytadi. Birortasi
ham chiqmasa `409` (sabablar bo‘yicha guruhlangan xabar).
**`GET /admin/orders/:id/label` · ADMIN / SUPERADMIN ✅ C1.45** — `:id` =
**sales_order** id (admin ro‘yxati va `GET /admin/orders/:id` bilan bir xil);
buyurtmaning har bir do‘kon posilkasi alohida sahifa.
**`GET /admin/orders/:id/sellers/:sellerOrderId/label`** — bitta posilka;
posilka shu buyurtmaga tegishli bo‘lmasa `404`.
**`POST /admin/orders/labels`** — `orderIds` = sales_order id’lari, batch PDF
(`X-Labels-Skipped` seller bilan bir xil).
**`POST /admin/orders/shipment-tokens/sync` · SUPERADMIN** —
`{ afterId?, limit?(1–50), dryRun? }`; tokeni yo‘q yoki Elchi’dagidan farq
qiladigan posilkalarni Elchi `GET /partner/shipments/:id` bo‘yicha tuzatadi.
`nextAfterId` null bo‘lguncha takrorlanadi.
Admin ro‘yxati `items[].shipmentsCount` — posilkasi bor sub-buyurtmalar soni
(0 bo‘lsa chop etish belgisi o‘chiriladi).
Elchi `received` webhook statusi seller-order holatini `RECEIVED` ga o‘tkazadi.
- Query: `status(SalesOrderSellerStatus)?, dateFrom?, dateTo?, search?`.
- `items[]`: `{ id, salesOrderId, buyerName, subtotal, codAmount, status, elchiShipmentId, trackingUrl, itemsCount, createdAt }`.
- Buyurtmasiz → bo'sh `items`, `total:0` (xato **emas**).

**`GET /seller/dashboard` · SELLER**
```jsonc
// 200 data
{ "ordersTotal":42, "revenue":5400000, "pendingShipments":3, "delivered":30,
  "lowStockCount":5, "topProducts":[{"productId":"88","name":"...","sold":21}],
  "salesByDay":[{"date":"2026-07-20","amount":320000}] }
```
- Ma'lumot yo'q davr → nol/bo'sh massivlar (xato emas).

### 7.1 Qaytarish so'rovlari (returns) ✅ C4.2

> Biznes qoidalari va qo'lda tekshirish: `C4.2-RETURNS.md`.

Holatlar: `SUBMITTED → IN_REVIEW → APPROVED | REJECTED → REFUNDED`. Har o'tish
`history[]` ga yoziladi (`fromStatus, toStatus, actorRole, comment, createdAt`).
Bitta so'rov = bitta posilka (`sales_order_seller`): uni o'sha do'kon ko'rib chiqadi.

**Xaridor · BUYER (token majburiy)**
- **`POST /orders/:orderId/returns`** —
  `{ items:[{ orderItemId, quantity }], reason, comment? }` → `201 { items: ReturnRequest[] }`.
  `orderItemId` — `GET /orders` dagi `items[].id`. `reason`:
  `DEFECTIVE | DAMAGED | INCOMPLETE | WRONG_ITEM | NOT_AS_DESCRIBED | CHANGED_MIND | OTHER`
  (`OTHER` da `comment` majburiy). Faqat `DELIVERED` posilka, yetkazilgandan
  keyin `RETURN_WINDOW_DAYS` (default **10**) kun ichida. Qisman qaytarish:
  miqdor rad etilmagan boshqa so'rovlar bilan birga buyurtmadagidan oshmaydi.
  Turli do'kon tovarlari → har posilkaga alohida so'rov.
  Xatolar: `400` (yetkazilmagan, muddat o'tgan, miqdor ortiq, tovar begona,
  buyurtma bekor/to'liq qaytarilgan), `403` begona buyurtma, `404`.
- **`GET /returns`** — `status?, page?, limit?` → sahifa. **`GET /returns/:id`** — tarix bilan; begonasi `404`.

**Sotuvchi / operator · SELLER, OPERATOR (o'z do'koni)**
- **`GET /seller/returns?status=`**, **`GET /seller/returns/:id`**.
- **`POST /seller/returns/:id/review`** `{ comment? }` — `SUBMITTED → IN_REVIEW` (tovar qabul qilindi, tekshirilmoqda).
- **`POST /seller/returns/:id/approve`** `{ comment? }` — `SUBMITTED|IN_REVIEW → APPROVED`.
- **`POST /seller/returns/:id/reject`** `{ reason }` — `SUBMITTED|IN_REVIEW → REJECTED`.
  Qaror bir marta beriladi; keyin uni faqat admin o'zgartiradi. Takroriy
  bir xil qaror — yon ta'sirsiz.

**Admin**
- **`GET /admin/returns` · ADMIN** — `status?, shopId?, orderId?, dateFrom?, dateTo?, page?, limit?`. **`GET /admin/returns/:id` · ADMIN**.
- **`POST /admin/returns/:id/approve` · ADMIN** `{ comment? }` — `SUBMITTED|IN_REVIEW|REJECTED → APPROVED`
  (rad etilganni qayta tasdiqlashda tovar boshqa so'rovga band bo'lsa `409`).
- **`POST /admin/returns/:id/reject` · ADMIN** `{ reason }` — `SUBMITTED|IN_REVIEW|APPROVED → REJECTED`.
- **`POST /admin/returns/:id/refund` · SUPERADMIN** `{ amount?, restock?, comment? }` — `APPROVED → REFUNDED`.
  `amount` berilmasa so'rovdagi tovarlar summasi; kichikroq — **qisman refund**.
  Online: provayder to'lovidan shu summa qaytariladi (to'lov `PAID` qoladi, qoldiq
  nolga tushsa `REFUNDED`). COD: pul xaridorga qo'lda qaytariladi, `comment`
  majburiy. Ikkalasida sotuvchi ledgeriga `REFUND` (summa − komissiya ulushi);
  to'lanmagan payout shuncha kamayadi, aks holda keyingi payout'dan netting.
  `restock` default: sifat sababi (`DEFECTIVE/DAMAGED/INCOMPLETE/WRONG_ITEM`) → `false`, qolgani → `true`.
  Idempotent (`return-refund:<id>` kaliti): takror chaqiruv pulni ikkinchi marta qaytarmaydi.

`ReturnRequest`:
```jsonc
{ "id":"3", "orderId":"42", "sellerOrderId":"51", "shopId":"7", "shopName":"Nova",
  "buyerName":"Ali", "status":"APPROVED", "reason":"DEFECTIVE", "comment":"...",
  "paymentMethod":"online", "requestedAmount":99000, "refundedAmount":null,
  "restocked":null, "decisionComment":"Tekshirildi", "decidedAt":"...", "refundedAt":null,
  "createdAt":"...", "updatedAt":"...",
  "items":[{ "id":"5", "orderItemId":"31", "productId":"7", "variantId":"12",
             "productName":"...", "imageUrl":null, "quantity":1, "unitPrice":99000, "lineTotal":99000 }] }
```

Bildirishnoma: har o'tishda `return.status-changed` (yangi so'rov → sotuvchiga,
qaror → xaridorga, refund → ikkalasiga).

### 7.2 Sotuvchi moliyasi ✅ C3.9

Admin §8.9 dagi ma'lumotning o'z do'koni kesimi — yangi hisob-kitob yo'q.
**Faqat SELLER (do'kon egasi)**; OPERATOR → `403`. Do'kon token egasidan
aniqlanadi (`seller.shop.get-me`); query'da `shopId` yuborilsa → `400`.
Biznes qoidalari: `archive/C3.9-SELLER-FINANCE.md` (yo'llar BE-29 va BE-70 da o'chirilgan).

**`GET /seller/finance/ledger`** — query: `page?, limit?(≤100), dateFrom?, dateTo?`
(kun bo'yicha, `dateTo` kuni ham kiradi). Javob `FinanceLedgerPageDto` — admin bilan bir xil.
**`GET /seller/finance/payouts`** — query: `page?, limit?, status?(PENDING|APPROVED|HELD|PAID)`.
**`GET /seller/finance/summary`** — query: `dateFrom?, dateTo?`.
```jsonc
// 200 data
{ "shopId":"7",
  "balance":1180000,            // joriy ledger balansi (davrga bog'liq emas); manfiy = komissiya qarzi
  "pendingPayoutAmount":450000, // PENDING + APPROVED, hozirgi holat
  "heldPayoutAmount":0,         // HELD, hozirgi holat
  "paidPayoutAmount":2300000,   // davr ichida to'langan (paid_at)
  "cod":{ /* GET /admin/finance/reports bilan bir xil, shu do'kon va davr */ },
  "payoutSchedule":"WEEKLY", "nextPayoutDate":"2026-10-05" }
```
**`GET /seller/finance/payout-schedule`** →
`{ "frequency":"WEEKLY", "isDefault":true, "nextPayoutDate":"2026-10-05", "updatedAt":null }`.
**`PUT /seller/finance/payout-schedule`** — `{ "frequency":"DAILY|WEEKLY|MONTHLY" }` → shu shakl.
`nextPayoutDate` — bugungi tushum o'tadigan eng yaqin to'lov kuni (Asia/Tashkent,
doim bugundan keyin): DAILY — ertaga, WEEKLY — dushanba, MONTHLY — oyning 1-kuni.

---

## 8. Admin / Platform Back-office

> **Domen tavsifi va qamrov:** `archive/ADMIN_TZ.md`. Bu yerda **wire format**. Barcha `/admin/*`
> route `ADMIN|SUPERADMIN` rol talab qiladi; **xavfli** amallar (payout, komissiya, provayder
> kaliti, rol/o'chirish, sozlama) faqat **`SUPERADMIN`**. Har yozuv amali **audit'ga** yoziladi.
> Belgilar: ⭐ MVP · ◻︎ keyin.

### 8.2 Accountlar (users) ⭐
**`GET /admin/users` · ADMIN** — pagination. Query: `role(Role)?, status(active|blocked)?, search?`.
- `items[]`: `{ id, name, phone, role, isActive, shopId?, createdAt }`.

**`GET /admin/users/:id` · ADMIN** — to'liq profil + (seller bo'lsa) shop qisqa + oxirgi faoliyat.
**`POST /admin/users/:id/block` · ADMIN** — `{ "reason":"..." }` → `isActive=false` (kira olmaydi). O'zini va oxirgi kira oladigan SUPERADMINni bloklab bo'lmaydi → `409` ([C6.1](C6.1-ADMIN-TEAM.md)). Lid bilan ishlaydigan xodimning (OPERATOR_LEAD, SUPERVISOR, SUPERADMIN) bronlari navbatga qaytadi, holati «chiqdi»; lead-service javob bermasa ham blok saqlanadi — so'rovni takrorlash bronni qaytaradi.
**`POST /admin/users/:id/unblock` · ADMIN** → `isActive=true`.
**`POST /admin/users/:id/reset-password` · ADMIN ◻︎** → vaqtinchalik parol / reset havola.
**`PATCH /admin/users/:id/role` · SUPERADMIN ✅ C6.5** — `{ "role":"ADMIN" }`. `authVersion` oshiriladi, eski access tokenlar va faol refresh sessiyalar darhol bekor qilinadi; oxirgi SUPERADMIN pasaymaydi → `409`; audit atomar yoziladi. Yangi rol lid bilan ishlamasa (OPERATOR_LEAD, SUPERVISOR, SUPERADMIN dan boshqa) bronlari navbatga qaytadi, holati «chiqdi»; lead-service javob bermasa ham `200` — so'rovni shu rol bilan takrorlash bronni qayta qaytaradi.

### 8.3 Do'konlar (shops) ⭐
**`GET /admin/shops` · ADMIN** — pagination. Query: `status(ShopStatus)?, search?`.
**`GET /admin/shops/:id` · ADMIN** — to'liq do'kon + statistikasi (mahsulot/buyurtma/ombor soni, ⭐; moliya ◻︎).
**`POST /admin/shops/:id/approve` · ADMIN**
```jsonc
// Request: bo'sh yoki { "note":"..." }
// 200 data: { shop: {...status:"ACTIVE", elchiMarketId:"9001"} }
```
- Ketma-ketlik (§12): `user.active` + `shop.active` + default warehouse + Elchi `POST /partner/markets` → `elchiMarketId`.
- `PENDING` emas shopni approve → `409 INVALID_STATE`.
- Elchi provision xato → tranzaksiya rollback, `shop` `PENDING` qoladi, `502`-ma'noli xato (`errorCode: BUSINESS_RULE_VIOLATION`, message = sabab).

**`PATCH /admin/shops/:id/tariffs` · ADMIN / SUPERADMIN ✅ C1.46** —
`{ "tariffHome":25000, "tariffCenter":15000 }`; qiymatlar `0` dan katta.
Tariflar do‘konda saqlanadi va approve paytidagi Elchi `POST /partner/markets`
so‘roviga `tariff_home`/`tariff_center` sifatida yuboriladi. Retry snapshot aynan
shu qiymatlarni saqlaydi. Elchi market allaqachon yaratilgan bo‘lsa, idempotent
provisioning shu marketning tariflarini yangilaydi.

Checkout `address.whereDeliver` maydoni `ADDRESS | CENTER` qabul qiladi
(default `ADDRESS`). Qiymat delivery-preview tarif so‘roviga uzatiladi,
`sales_order.where_deliver`da saqlanadi va Elchiga mos ravishda
`where_deliver=address|center` yuboriladi.

**`POST /admin/shops/:id/reject` · ADMIN** — `{ "reason":"..." }` (majburiy) → `shop.REJECTED` + notify.
**`POST /admin/shops/:id/suspend` · ADMIN** — `active → suspended`, mahsulotlari storefront'da yashirinadi.
**`POST /admin/shops/:id/activate` · ADMIN** — `suspended → active`.
**`PATCH /admin/shops/:id` · ADMIN ◻︎** — profil tahrir.
**`POST /admin/shops/:id/feature` · ADMIN / SUPERADMIN ✅ C6.6** —
`{ "featured": true|false }`; faqat faol do‘konni tavsiya etilganga qo‘shadi,
olib tashlash idempotent; amal audit jurnaliga yoziladi.

### 8.4 Katalog / mahsulot moderatsiya
**`GET /admin/products` · ADMIN ⭐** — hamma mahsulot, pagination. Query: `shopId?, categoryId?, status?, search?`.
**`POST /admin/products` · ADMIN ⭐** — tanlangan `shopId` uchun mahsulot yaratadi; admin harakati audit qilinadi.
**`POST /admin/products/:id/hide` · ADMIN / SUPERADMIN ✅ C6.6** —
`{ "reason":"..." }`; mahsulotni storefront va qidiruvdan yashiradi,
sotuvchiga sabab bilan xabar beradi va amalni audit jurnaliga yozadi.
**`.../flag` ◻︎** — belgilaydi.

### 8.5 Kategoriyalar ⭐
**`GET /admin/categories` · ADMIN** — daraxt (yoki `?flat=true`).
**`POST /admin/categories` · ADMIN** — `{ name, parentId?, iconUrl?, sortOrder?, isActive? }`. Dublikat slug → `409`.
**`PATCH /admin/categories/:id` · ADMIN** · **`DELETE /admin/categories/:id` · ADMIN** — bola bo'lsa ogohlantirish/`409`.

### 8.6 Buyurtmalar (butun platforma)
**`GET /admin/orders` · ADMIN ⭐** — hamma buyurtma, pagination. Query: `status?, paymentMethod?, shopId?, dateFrom?, dateTo?, search?`.
- `items[]`: `{ id, buyerName, total, paymentMethod, status, sellersCount, createdAt }`.

**`GET /admin/orders/:id` · ADMIN ⭐** — to'liq: sub-buyurtmalar + itemlar + shipmentlar + to'lov + tarix.
**`POST /admin/orders/:id/cancel` · ADMIN ◻︎** — `{ reason }` → majburiy bekor (reserve release + Elchi cancel).
**`POST /admin/orders/:id/refund` · SUPERADMIN ◻︎** — `{ reason, amount? }` → refund oqimi.
Javob `{ id, status, idempotent }`. Idempotent: takror chaqiriqda provayderga
hech narsa yuborilmaydi, `idempotent: true` qaytadi. Muvaffaqiyatdan keyin
buyurtma `REFUNDED`, sub-buyurtmalar `RETURNED`, `GET /orders` va
`GET /orders/:id/tracking` dagi to'lov holati `REFUNDED` bo'ladi. Hozircha
faqat to'liq summa; COD buyurtma rad etiladi. Buyurtmada `APPROVED`/`REFUNDED`
qaytarish so'rovi bo'lsa `400` — qisman qaytarilgan pul/qoldiq ikkinchi marta
qaytmasligi uchun bunday buyurtma §7.1 orqali yakunlanadi.

### 8.7 Sklad nazorati ◻︎
**`GET /admin/inventory/stock` · ADMIN / SUPERADMIN ✅ C6.7** — barcha
sotuvchilar qoldig‘i, SQL darajasida sahifalangan. Query: `shopId, warehouseId,
variantId, productId, search, lowOnly, warehouseActive, page, limit`.
Javobda `warnings: [{ shopId, reason }]` (katalogi javob bermagan do‘konlar —
qatorlari nomsiz qaytadi) va `searchTruncated`. Katalogda topilmagan variant
qatori `catalogMissing: true` bilan qaytadi (tushib qolmaydi).
**`GET /admin/inventory/movements` · ADMIN / SUPERADMIN ✅ C6.7** — global
qoldiq harakati jurnali (mahsulot nomi/SKU bilan). Query: `shopId, warehouseId,
variantId, type, dateFrom, dateTo, warehouseActive, page, limit`.
`warehouseActive` ikkalasida bir xil: berilmasa barcha omborlar.

### 8.8 To'lovlar ◻︎
**`GET /admin/payments` · ADMIN** — hamma tranzaksiya (query: `provider?, status?, orderId?, dateFrom/To?`).
**`GET /admin/payments/providers/:provider` · SUPERADMIN** — maxfiy kalitsiz sozlanish holati (`configured`, `hasSecret`). **`PUT /admin/payments/providers/:provider` · SUPERADMIN** — `merchantId`, Click uchun alohida `serviceId`, `secret` (AES; javobga kiritilmaydi), `baseUrl`, `isActive`.

### 8.9 Moliya: payout + komissiya ◻︎
**`GET /admin/finance/ledger` · ADMIN** — seller ledger (query: `shopId?, dateFrom?, dateTo?, page?, limit?`).
**`GET /admin/finance/payouts` · ADMIN** — payout ro'yxati (query: `shopId?, status?, page?, limit?`).
Javob shakllari (Swagger): `FinanceLedgerPageDto`, `FinancePayoutPageDto`,
`FinanceReconciliationReportDto`, `FinancePayoutDto` (approve/hold/release), `FinanceCommissionDto`.
Sotuvchi tomoni — §7.2.
**`POST /admin/finance/payouts/:id/approve|hold|release` · SUPERADMIN** — holat o'zgartirish. **Release idempotent** (2x → 1 marta).
**`GET/POST/PATCH /admin/finance/commissions` · SUPERADMIN** — `{ scope:"global|category|shop", refId?, type:(PERCENT|FIXED), value }`.
**`GET /admin/finance/reports` · ADMIN** — daromad, COD vs online reconciliation.

### 8.10 Elchi integratsiya ✅ C6.7
**`GET /admin/integration/shipments` · ADMIN / SUPERADMIN** — Elchi posilkalari
va Elchi’ga topshirilmay qolgan buyurtmalar; `shipmentState (all|created|missing),
shopId, status, shipmentId, dateFrom, dateTo` filtrlari va pagination.
`missing` — tasdiqlangan/to‘langan, sub-buyurtmasi yakunlanmagan, lekin
posilkasi yaratilmagan. Qatorda `orderStatus`, `paymentMethod` bor.
**`GET /admin/integration/webhooks` · ADMIN / SUPERADMIN** — original payload
bilan webhook tarixi; `eventId, shipmentId, sellerOrderId, status, dateFrom,
dateTo` filtrlari va pagination.

### 8.11 Broadcast / bildirishnoma ✅ C6.8, BE-87
**Shablonlar · ADMIN / SUPERADMIN.** Avtomatik xabarlar (ro‘yxatdan o‘tish,
do‘kon tasdiqlandi/rad etildi, mahsulot yashirildi, buyurtma yaratildi/bekor
qilindi/puli qaytarildi) matni. Standart matn kodda, tahrirlangani bazada;
tahrir **keyingi xabardan** ishlatiladi.
- **`GET /admin/notifications/templates`** — `[{ key, name, description,
  variables: { nomi: tavsif }, title, body, customized, defaultTitle,
  defaultBody, updatedAt }]`.
- **`PATCH /admin/notifications/templates/:key`** — `{ title, body }`; faqat
  `variables` dagi `{nomi}` o‘zgaruvchilari, boshqasi `400`; noma’lum key `404`.
- **`POST /admin/notifications/templates/:key/reset`** — standart matnga qaytarish.

**Ommaviy xabar · faqat SUPERADMIN** (ADMIN → `403`). BE-87 (ADM-7) dan — faqat sotuvchilar (AFFILIATE)
segmentiga; `audience` so‘rovda yo‘q (javobda yangi xabar uchun doim `sellers`). Batafsil —
`docs/BE-87-OMMAVIY-XABAR.md`.
- **Segment** `segment?: { activeDays?, categoryId?, quality?, registeredFrom?, registeredTo? }` — VA bilan; bo‘sh —
  hamma faol, bloklanmagan, o‘chirilmagan sotuvchi. `activeDays` 1..90 — oxirgi N×24 soatda lidi bor; `categoryId` —
  shu kategoriya (va ichki kategoriyalari) offeriga o‘chirilmagan sahifasi bor; `quality` `OK|LOW|NOT_RATED` — admin
  «Sotuvchilar» dagi sifat (oxirgi 30 kun); `registeredFrom/To` — Toshkent kuni (kiradi).
- **Offer** `offerId?` — sotuvchilarga ochiq offer (aks holda `400`); kabinet xabari `data`:
  `{ broadcastId, offerId, offerName, action: "CREATE_STREAM" }` — FE «Sahifa yaratish» →
  `POST /affiliate/streams { offerId }`. Offersiz — `{ broadcastId }`. Mijoz ma’lumoti yo‘q.
- **Kanallar** — kabinet xabari doim; `channels: ["sms","email"]` ixtiyoriy (SMS pulli). SMS 18:00–09:00 (Toshkent)
  da yuborilmaydi — ertasi 09:00 ga suriladi (kabinet xabari darhol). Telegramga ketmaydi (BE-84 [taklif]).
- **`POST /admin/broadcast/preview`** — `{ segment?, offerId?, channels?, title, body }` →
  `{ segment, offer, channels, title, body, recipientsCount, previewToken, smsDeferredUntil, smsAvailable }`. Hech
  narsa yuborilmaydi.
- **`POST /admin/broadcast`** — preview bilan bir xil tana + `previewToken` →
  `202 { id, status: "QUEUED", segment, offer, recipientsCount, ... }`. Tokensiz/noto‘g‘ri shakl — `400`; xabar,
  segment, offer yoki segmentdagi sotuvchilar soni preview’dan keyin o‘zgargan bo‘lsa `409`. Bir xil token
  ikkinchi marta yubormaydi (`idempotent: true`); bir xabar bir sotuvchiga bir marta. Yuborish fonda, 50 tadan;
  uzilsa to‘xtagan joyidan davom etadi (5 ketma-ket xatodan keyin `FAILED`).
- **`GET /admin/broadcasts` · ADMIN / SUPERADMIN** — tarix: `status`
  (`QUEUED|SENDING|DONE|FAILED`), `segment`, `offer`, `recipientsCount`, `sentCount`, `lastError`.
Shablon tahriri va yuborish auditga yoziladi.

**Telegram bot (BE-84, SOT-10) · AFFILIATE, WHOLESALER** (boshqa rol → `403`). Batafsil — `docs/BE-84-TELEGRAM-BOT.md`.
- **`GET /notifications/telegram`** — `{ available, status: "NOT_LINKED|ACTIVE|DISCONNECTED", username, linkedAt,
  disconnectedAt, disconnectReason: "CABINET|BOT|BLOCKED"|null, topics: [{ key, title, enabled }] }`. `available: false` —
  bot serverda yoqilmagan, «Telegramni ulash» ko‘rsatilmaydi.
- **`POST /notifications/telegram/link`** — `{ url, expiresAt }`: bir martalik havola (10 daqiqa), daqiqada 5 tagacha.
  `503` — `TELEGRAM_NOT_CONFIGURED` yoki `TELEGRAM_UNAVAILABLE`.
- **`DELETE /notifications/telegram`** — uzish; javob `GET` bilan bir xil.
- **`PATCH /notifications/telegram/topics/:topic`** — `{ enabled }`; javob `GET` bilan bir xil. Rolga tegishli bo‘lmagan
  tur — `404`. Faqat Telegramga ta’sir qiladi.
- **`POST /webhooks/telegram`** — faqat Telegram uchun (`X-Telegram-Bot-Api-Secret-Token`).

**SMS yetkazish holati (BE-71) · `POST /webhooks/sms/eskiz/:secret`** — faqat Eskiz uchun (himoya — yo‘ldagi sir).
Frontend uni chaqirmaydi; natija buyurtma kartasidagi `sms` jurnalida: `detail` — «mijozga yetkazildi» yoki «mijozga
yetkazilmadi (UNDELIV)» (`state: FAILED`). Batafsil — `docs/BE-71-SMS-ESKIZ.md`.

### 8.12 Kontent / bannerlar ✅ C6.9
**`POST /admin/content/banners/image` · ADMIN, SUPERADMIN** · `multipart/form-data`,
maydon `file` (JPEG/PNG/WEBP, 5 MB gacha). Rasmni MinIO'ning ochiq `banners/`
papkasiga yuklaydi va `{ url, objectName, bucket, mimeType, size }` qaytaradi.
`POST /files/upload` bu yerda ishlatilmaydi: u faqat SELLER uchun va rasmni
mahsulotga biriktiradi.
**`GET /admin/content/banners` · ADMIN, SUPERADMIN** — barcha bannerlar,
`sortOrder`, keyin `id` bo'yicha. Nofaol va muddati tugaganlari ham ko'rinadi;
`isVisible` — shu daqiqada storefront'da chiqayotgani.
**`POST /admin/content/banners`** — `{ title, imageUrl, linkUrl?, sortOrder?,
isActive?, startsAt?, endsAt? }`, javob `201`.
- `imageUrl` — faqat platforma media omboridagi rasm
  (`{MINIO_PUBLIC_URL}/{MINIO_BUCKET}/banners/...` yoki `/products/...`).
  Boshqa host `400` — aks holda storefront uni kulrang placeholder bilan
  almashtirardi, admin CSP esa preview'ni bloklardi.
- `linkUrl` — `/` bilan boshlanuvchi sayt yo'li yoki `http(s)://` manzil.
  `//host`, `/\host`, `/api/...`, `/storefront/...` (storefront'da JSON
  qaytaradi) va sxemasiz qiymatlar (`katalog/telefon`) `400`. Bo'sh — havolasiz.
- `sortOrder` `0..2147483647`; `endsAt` `startsAt` dan keyin bo'lishi shart
  (DB'da ham CHECK).
- Jami bannerlar `100` tadan oshmaydi (`400`).

**`PATCH /admin/content/banners/order`** — `{ items: [{ id, sortOrder }] }`
(1..100 element), drag-and-drop tartibi. Bitta tranzaksiyada, qatorlar
qulflangan holda: biri topilmasa hech biri saqlanmaydi.
**`PATCH /admin/content/banners/:id`** — faqat yuborilgan maydonlar o'zgaradi.
Majburiy maydonga (`title`, `imageUrl`, `sortOrder`, `isActive`) `null`
yuborilsa `400`; `linkUrl`/`startsAt`/`endsAt` ga `null` — tozalash.
**`DELETE /admin/content/banners/:id`** — o'chirish; `{ id, deleted }`.
Mavjud bo'lmagan yoki bigint'dan katta id — `404`.
Har o'zgarish auditga yoziladi (`entityType: "Banner"`).

**`GET /storefront/banners` · public** — bosh sahifa uchun faol bannerlar,
eng ko'pi `12` ta: `[{ id, title, imageUrl, linkUrl, sortOrder }]`. Nofaol,
hali boshlanmagan va muddati tugagan banner javobga tushmaydi — filtr SQL'da.
Storefront bu endpointni keshsiz (`no-store`) chaqiradi, shuning uchun muddati
tugagan yoki o'chirilgan banner keyingi sahifa ochilishidayoq yo'qoladi.

#### Sayt to‘plamlari (BE-136)
Bosh sahifadagi mavzuli to‘plamlar: nomi, mahsulotlari, tartibi. Batafsil — `docs/BE-136-TOPLAM-VA-QAYTGANDA-XABAR.md`.
**`GET /admin/content/collections` · ADMIN, SUPERADMIN** — hammasi, `sortOrder`, keyin `id` bo‘yicha: `[{ id, title, sortOrder,
isActive, isVisible, products: [{ id, name, imageUrl, onSite }], createdAt, updatedAt }]`.
**`POST /admin/content/collections`** — `{ title, productIds?, sortOrder?, isActive? }`, `201`. `productIds` — ko‘rsatish
tartibida, 50 tagacha, takrorsiz; topilmagan mahsulot — `400`. Jami to‘plam 50 tagacha.
**`PATCH /admin/content/collections/:id`** — faqat yuborilgan maydonlar; `productIds` — yangi to‘liq ro‘yxat.
**`PATCH /admin/content/collections/order`** — `{ items: [{ id, sortOrder }] }`, biri topilmasa hech biri saqlanmaydi (`404`).
**`DELETE /admin/content/collections/:id`** — `{ id, deleted }`. Har o‘zgarish auditda (`entityType: "Collection"`).

**`GET /storefront/collections` · public** — faol to‘plamlar, 10 tagacha: `[{ id, title, products, total }]`. `products` — faqat
sotuvdagilar (`GET /storefront/products` elementi bilan bir xil), 12 tagacha; `total` — jami. Bo‘sh to‘plam chiqmaydi. Serverda
30 s kesh. «Hammasini ko‘rish» — `GET /storefront/products?collectionId=<id>`.

#### «Qaytganda xabar bering» (BE-136) · public
SMS o‘chiq (sukut) — `{ enabled: false }`, obuna yo‘llari `503 BACK_IN_STOCK_DISABLED`.
- **`GET /storefront/back-in-stock`** — `{ enabled }`.
- **`POST /storefront/back-in-stock/code`** — `{ productId, phone }` → `{ expiresIn, delivery }`.
- **`POST /storefront/back-in-stock`** — `{ productId, phone, code }` → `{ subscribed: true, unsubscribeToken }`.
- **`POST /storefront/back-in-stock/unsubscribe`** — `{ token }` → `{ subscribed: false }`, har doim bir xil javob.
- Xatolar: `409 PRODUCT_IN_STOCK`, `404`, `400 OTP_INVALID`, `410 OTP_EXPIRED`, `423 OTP_BLOCKED`, `429 RATE_LIMITED`.

#### Buyurtma holati va shikoyat (BE-137) · public
Batafsil — `docs/BE-137-BUYURTMA-HOLATI.md`.
- **`GET /storefront/order-status/:token`** — SMS dagi havola: `{ orderNumber, createdAt, status, statusText, phoneMasked, items,
  itemsAmount, deliveryFee, totalAmount, parcels }`. Begona, buzilgan yoki eskirgan token — bir xil `404`.
- **`POST /storefront/complaints`** — `{ text, orderToken }` yoki `{ text, phone, name?, orderNumber?, captchaToken? }` → `201
  { accepted: true }`, har doim bir xil. Admin ro‘yxatida `source: SITE_FORM`. Xatolar: `400`, `404` (`orderToken`),
  `428 CAPTCHA_REQUIRED`, `429 RATE_LIMITED` (IP dan 10 daqiqada 5).

#### Takroriy xarid kampaniyasi (BE-109)
Roziligi bor avvalgi mijozga shaxsiy havolali SMS. Yuborish sukutda o‘chiq. Batafsil — `docs/BE-109-TAKRORIY-KAMPANIYA.md`.
- **`POST /admin/repeat-campaigns/preview` · ADMIN, SUPERADMIN** — `{ segment? }` → segment sonlari, hech narsa yuborilmaydi.
- **`POST /admin/repeat-campaigns`** (`DRAFT`), **`GET /admin/repeat-campaigns`**, **`GET /admin/repeat-campaigns/:id`** — natija sonlari bilan.
- **`POST /admin/repeat-campaigns/:id/start`**, **`…/cancel`** — `409 REPEAT_CAMPAIGN_SENDING_DISABLED`, `409 REPEAT_CAMPAIGN_INVALID_STATUS`.
- **`POST /storefront/repeat-offers/:token/open` · public** — `{ expiresAt, categoryId }`; `410 REPEAT_OFFER_EXPIRED`, `404`.
- `POST /storefront/orders` — ixtiyoriy `repeatOfferToken`.

### 8.13 Platforma sozlamalari ✅ C6.2
**`GET /admin/settings` · ADMIN, SUPERADMIN** — joriy `{ commissionPercent, minimumOrderAmount, supportPhone, updatedBy, updatedAt }`.
**`PUT /admin/settings` · SUPERADMIN** — to'liq `{ commissionPercent, minimumOrderAmount, supportPhone }`; komissiya `0..100`, summa manfiy emas, telefon bo'sh yoki `+998XXXXXXXXX`. O'zgarish eski/yangi qiymatlar va IP bilan auditga atomar yoziladi. Oddiy ADMIN uchun `403`.
Bu qiymatlarni hozir hech qaysi servis hisobda ishlatmaydi (`BE-138-ESKI-KOD.md`).

### 8.14 Admin jamoa ✅ C6.1
**`GET /admin/team` · SUPERADMIN** · **`POST /admin/team` · SUPERADMIN** — `{ name, phone, role, password? }`. Parol berilmasa bir martalik `temporaryPassword` yaratiladi.
**`PATCH /admin/team/:id/role` · SUPERADMIN** · **`DELETE /admin/team/:id` · SUPERADMIN** — oxirgi SUPERADMIN himoyalangan. O'chirilgan a'zo lid bilan ishlagan bo'lsa bronlari navbatga qaytadi, holati «chiqdi».
Rol o'zgartirish va o'chirish faol refresh sessiyalarni bekor qiladi. Rol o'zgarganda bronlar — 8.2 dagi `PATCH /admin/users/:id/role` bilan bir xil. Har o'zgarish oldingi/yangi qiymat va IP bilan auditga shu DB tranzaksiyasida yoziladi.

### 8.15 Audit log
- ⭐ **Yozish:** har xavfli admin amali `activity-log` (libs/common) ga yoziladi (kim, nima, resurs, eski→yangi, IP, vaqt).
- ✅ **`GET /admin/audit` · ADMIN, SUPERADMIN (C6.3)** — audit jurnali, filtr va sahifalash. Yozuvlar **immutable** (tahrir/o'chirish yo'q).
  - Query: `actorId` (musbat bigint, string), `action` (aniq moslik), `dateFrom`, `dateTo` (ISO sana/vaqt), `page` (default 1), `limit` (default 20, maksimum 100).
  - Sana vaqt ko'rsatilmasdan berilsa UTC hisoblanadi; `dateTo=2026-09-07` shu kunning barcha yozuvlarini qamrab oladi. Teskari sana oralig'i va noto'g'ri filtrlar → `400`.
  - Javobning `data` qismi: `{ items, total, page, limit, totalPages }`. Bo'sh ro'yxatda `totalPages: 1`. Tartib: `createdAt DESC, id DESC`.
  - Har yozuv: `id`, `actorId` (tizim amali uchun `null`), `createdAt`, `action`, `entityType`, `entityId`, `meta`, `updatedAt`, `isDeleted`.
  - Tokensiz → `401`; qolgan rollar → `403`. Qidiruv/eksport C6.3 doirasiga kirmaydi.

---

## 9. Webhook receiver (Elchi → Marketplace)

**`POST /webhooks/elchi` · public (imzo bilan himoyalangan)**
- Header: `X-Elchi-Signature: <hmac_sha256(body, WEBHOOK_SECRET)>`.
- Server **HMAC'ni tekshiradi** → mos emas `401`. **Timestamp oynasi** (masalan ±5 daqiqa) — replay himoya.
- **Idempotent:** `eventId` bo'yicha 2x kelsa — 1 marta qayta ishlanadi, ikkinchisi `200` (dedup).
```jsonc
// Elchi yuboradigan body (namuna)
{ "eventId":"evt_123","type":"shipment.status_changed","shipmentId":"77012",
  "externalOrderId":"55-3","status":"sold","codCollected":499000,"occurredAt":"2026-07-21T..." }
```
- Ta'sir: `sales_order_seller.status` mirror; `returned` → `inventory.inbound`; `delivered`+online → finance payout trigger (§9/§11 PRD).
- Javob: `200 { "received": true }` (envelope shart emas — Elchi sodda 2xx kutadi).

---

## 10. Rol → route matritsasi (qisqa)

| Route guruhi | public | SELLER | ADMIN | SUPERADMIN |
|---|:--:|:--:|:--:|:--:|
| `/auth/*` (register,login,refresh) | ✅ | — | — | — |
| `/categories` GET, `/storefront/banners` GET, `/storefront/collections` GET, `/storefront/back-in-stock*`, `/storefront/order-status/:token` GET, `/storefront/complaints` POST | ✅ | ✅ | ✅ | ✅ |
| `/sellers/me`, `/products/*`, `/inventory/*`, `/seller/*`, `/files/upload` | — | ✅ | — | — |
| `/admin/*` (shops, users, orders ko'rish, kategoriya, `/admin/content/banners*` shu jumladan rasm yuklash) | — | — | ✅ | ✅ |
| `/admin/finance/*`, `/admin/settings` PUT, `/admin/team/*`, `/admin/payments/providers`, `/admin/returns/:id/refund`, rol | — | — | ❌ | ✅ |
| `/webhooks/elchi` | ✅(HMAC) | — | — | — |

---

## 11. Rate-limit (default)
- Auth (`/auth/login`,`/register`,`/refresh`): **10 / daqiqa / IP** → oshsa `429 RATE_LIMITED`.
- Boshqa auth'li route: **120 / daqiqa / user**.
- Webhook: partner kaliti bo'yicha (Elchi tomon boshqaradi).

---

## 12. Payme Merchant API

**`POST /payments/payme/callback` · public (Basic auth bilan himoyalangan)**
- Header: `Authorization: Basic base64(Paycom:<provider-secret>)`.
- `account.order_id` — marketplace `payment.id` (salesOrderId emas).
- JSON-RPC 2.0 metodlari: `CheckPerformTransaction`, `CreateTransaction`,
  `PerformTransaction`, `CancelTransaction`, `CheckTransaction`, `GetStatement`.
- Summa Payme talabi bo‘yicha tiyinlarda yuboriladi; marketplace payment summasi
  bilan mos kelmasa `-31001` qaytariladi.
- `CreateTransaction`, `PerformTransaction` va `CancelTransaction` takroriy
  chaqirilganda ikki marta hisoblanmaydi. Create takrorida account/summa tekshiriladi;
  faqat pending tranzaksiyaga Create qayta muvaffaqiyatli javob beradi.
- Pending tranzaksiya Payme yuborgan `time` dan 12 soat o'tganda `state=-1, reason=4`;
  GetStatement ham shu provider vaqti bo'yicha filtrlanadi.
- Javob oddiy JSON-RPC formatida va har doim HTTP `200`; standart marketplace
  response envelope qo‘shilmaydi.

## 13. Click Merchant API

**`POST /payments/click/prepare` · public**
**`POST /payments/click/complete` · public**
- Click callback maydonlari `application/x-www-form-urlencoded` yoki JSON body orqali
  qabul qilinadi.
- `sign_string` Click protokoli bo‘yicha MD5 bilan tekshiriladi; `service_id`
  provider konfiguratsiyasidagi `serviceId`ga teng bo‘lishi kerak.
- `merchant_trans_id` sifatida marketplace `payment.id`
  yuboriladi. Click summasi so‘mda va marketplace payment summasiga aynan teng
  bo‘lishi kerak.
- Prepare muvaffaqiyatli bo‘lsa `merchant_prepare_id`, Complete muvaffaqiyatli
  bo‘lsa `merchant_confirm_id` qaytariladi va payment `PAID` holatiga o‘tadi.
- Prepare va Complete takroriy chaqiriqlari idempotent; javob har doim HTTP `200`.

Callback biznes javoblari HTTP 200; transport/infratuzilma xatolari 5xx bo'lishi mumkin.
Payment + tranzaksiya + paid outbox yozuvi bitta DB tranzaksiyasida saqlanadi.
Checkout RPC muvaffaqiyatli javob bergach outbox processed bo'ladi; xatoda qayta yuboriladi.
`POST /payments` buyurtma egasi, online/pending holati va summasini checkout orqali tekshiradi.
So'rovga ixtiyoriy `returnUrl` qo'shiladi (to'lovdan keyin brauzer qaytadigan sahifa) —
uning origin'i `CORS_ORIGINS` ro'yxatida bo'lishi shart, aks holda 400. Javobdagi
`redirectUrl` — provayderning to'lov sahifasi; provayder kaliti hali kiritilmagan
bo'lsa `null` (xato emas).
Sozlash, sandbox va Done checklisti: [PAYMENT_INTEGRATION.md](PAYMENT_INTEGRATION.md).

To'lov holati (`payment.status`) tashqi kontraktda: `PENDING | PAID |
CANCELLED | FAILED | REFUNDED`. Yangi yozuv darhol `PENDING` bo'ladi; eski
qatorlardagi `CREATED` ham tashqariga `PENDING` bo'lib chiqadi.

Xaridor tomoni:
- **`GET /orders`** har bandda `paymentMethod` (`online`/`cod`),
  `paymentProvider` (`PAYME`/`CLICK`/`null`) va `paymentStatus` qaytaradi.
  COD'da yoki to'lov hali boshlanmagan bo'lsa `paymentProvider`/`paymentStatus`
  — `null`. Har mahsulot qatorida `id` — `sales_order_item` ID; sharh
  yozishda (`POST /products/:productId/reviews`) aynan shu qiymat
  `orderItemId` sifatida yuboriladi. `sellerOrderStatus` — shu mahsulot
  sotuvchisi sub-buyurtmasining holati; sharh faqat `DELIVERED` bo'lganda
  qabul qilinadi (ko'p sotuvchili buyurtmada `orderStatus` farq qilishi
  mumkin). Takroriy sharh → `409`.
- **`GET /orders/:id/tracking`** javobida
  `payment: { id, provider, amount, status, failureReason, updatedAt }`;
  COD'da yoki to'lov yozuvi yo'q bo'lsa `null`. `failureReason` faqat
  `CANCELLED`/`FAILED` holatida to'ladi.
- **`POST /orders/:id/refund`** — xaridor o'z buyurtmasini qaytaradi:
  to'lanmagan bo'lsa bekor qilinadi (rezerv bo'shaydi, ochiq to'lov yopiladi),
  to'langan-u posilka hali chiqmagan bo'lsa to'liq refund. Posilka yo'lga
  chiqqach 400 — operator `POST /admin/orders/:id/refund` bilan hal qiladi.
- **`DELETE /cart`** — savatni bo'shatadi, idempotent: faol savat bo'lmasa ham
  200 va bo'sh savat qaytaradi.
- **Savat qatori** (`GET /cart` va savatni o'zgartiruvchi barcha javoblar,
  `items[]`) `productName` va `imageUrl` ni ham qaytaradi — katalogga har qator
  uchun alohida so'rov kerak emas. `productName` — savatga qo'shilgan paytdagi
  nom (narx kabi surat; buyurtmaga aynan shu nom o'tadi). `imageUrl` — variant
  rasmi, u bo'lmasa mahsulotning asosiy rasmi, katalogdan jonli olinadi;
  rasm umuman yo'q bo'lsa `null`.
- **`POST /checkout`** va **`POST /checkout/delivery-preview`** ixtiyoriy
  `cartItemIds: string[]` (savat qatori `items[].id`, 1..100 ta, takrorsiz)
  qabul qiladi. Berilsa faqat shu qatorlar buyurtmaga o'tadi va savatdan
  o'chadi; belgilanmagan qatorlar faol savatda qoladi (frontend ularni
  vaqtincha o'chirib, qayta qo'shishi shart emas). Berilmasa — butun savat,
  savat avvalgidek yopiladi. Savatda yo'q id → `404`, hech narsa
  yaratilmaydi. Minimal buyurtma summasi tanlangan qatorlar bo'yicha
  tekshiriladi. Tanlov o'zgarsa yangi `Idempotency-Key` yuboring.
