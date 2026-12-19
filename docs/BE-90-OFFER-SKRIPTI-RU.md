# BE-90: offer skripti rus tilida va operator tili (TZ OPR-10)

Trello: [BE-90] Offer skripti rus tilida va operator tili (OPR-10). Har offerda o‘zbek va rus suhbat skripti; operator
profilida o‘z tilini tanlaydi, lid kartasi shu tildagi skriptni beradi. `[taklif]` — ega tasdiqlashi kerak bo‘lgan qaror
(Uzum Market’ga yaqin variant tanlandi).

## Model

| Joy | Nima |
|---|---|
| `lead.offer_content.call_script_ru` (TEXT, NULL) | Rus skripti. Migratsiya `1800000010090-offer-script-ru` (`OfferScriptRu1800000010090`). Mavjud `call_script` — o‘zbekcha (nomi o‘zgarmadi: FE va API `callScript` ni ishlatadi) |
| `identity.users.language` (VARCHAR(2), NOT NULL, sukut `'uz'`, CHECK `uz`/`ru`) | Profil tili. Migratsiya `1800000010090-user-language` (`UserLanguage1800000010090`). Eski foydalanuvchilar — `uz` |
| `UserLanguage` (`libs/common`, `user-names.dto.ts`) | `uz` \| `ru`; `DEFAULT_USER_LANGUAGE = uz` |

Ism RPC si (`identity.user.names`, BE-25) endi `language` ham qaytaradi — lead-service lid kartasini qurganda operator
tilini ismlar bilan **bitta** so‘rovda oladi (qo‘shimcha RPC yo‘q, kesh yo‘q — til o‘zgarishi keyingi kartadayoq ko‘rinadi).

## Yo‘llar va maydonlar (FE uchun)

| Yo‘l | Kim | O‘zgarish |
|---|---|---|
| `GET/PUT /admin/offer-content/{productId}` | ADMIN, SUPERADMIN | `callScriptRu` (string \| null; PUT da ixtiyoriy — berilmasa o‘zgarmaydi, `""`/`null` — o‘chiriladi, 5000 gacha). Javobda `bothScriptsRequired` (OPR-10 bayrog‘i yoqilganmi). `callScript` — o‘zbekcha |
| `PATCH /auth/profile` | har kim (o‘z profili) | `language: "uz" \| "ru"` (ixtiyoriy). Boshqa qiymat — 400 |
| `GET /auth/me`, login javobidagi `user`, `GET /admin/users[/{id}]` | — | `language` maydoni |
| `PATCH /admin/users/{id}/language` | ADMIN, SUPERADMIN | **Yangi.** `{ "language": "ru" }` → qisqa foydalanuvchi ko‘rinishi + `language`. Audit `user.language.update` (`{from, to, ip}`); bir xil til — yozuvsiz. Boshqa rol — 403, yo‘q foydalanuvchi — 404 |
| `POST /operator/leads/next`, `GET /operator/leads/{id}`, manzil, quote, upsell javoblari (`LeadCardDto`) | OPERATOR_LEAD | `callScript` — lid operatorining tilida; yangi `callScriptLanguage` (`uz`/`ru`/`null` — qaysi tilda qaytdi) va `operatorLanguage` (operator profil tili) |
| `GET /admin/leads/{id}` (`AdminLeadCardDto`) | ADMIN, SUPERADMIN, SUPERVISOR | Xuddi shu uch maydon — lid operatorining tilida (operatorsiz lid — `uz`) |

FE: `callScriptLanguage !== operatorLanguage` (va `callScript` bor) — «Rus tilidagi skript yozilmagan, o‘zbekchasi
ko‘rsatildi» deb belgilash mumkin.

## OPR-10 bayrog‘i

`OFFER_SCRIPTS_REQUIRED` (`.env`, `on`/`true` — yoqilgan; sukut `off`). Bitta env faylidan ikki servis o‘qiydi:

- **lead-service** — `PUT /admin/offer-content/{productId}`: offer faol (katalogda `cpaAvailable` — CPA yoqilgan,
  tasdiqlangan, bloklanmagan, optovigi faol) bo‘lsa va natijada o‘zbek yoki rus skripti bo‘sh qolsa — **400**
  («Faol offerda o‘zbek va rus suhbat skripti majburiy (OPR-10): rus skripti kiritilmagan»), hech narsa saqlanmaydi.
  Faol bo‘lmagan offerga skriptlar bosqichma-bosqich yoziladi.
- **catalog-service** — offer faollashganda: `POST /admin/products/{id}/approve` (CPA mahsulot) va sotuvdagi mahsulotda
  `PATCH /admin/products/{id}` `{"cpaEnabled": true}` — skriptlar lead-service dan (`lead.offer-content.get`) o‘qiladi;
  biri bo‘sh — **400**, mahsulot o‘zgarmaydi. Bayroq yoqilgan, lead-service javob bermasa — **503**. Bayroq o‘chiq —
  so‘rov ham yuborilmaydi (xatti-harakat avvalgidek).

Catalog endi lead navbatiga (`lead_queue_v2`) RPC yuboradi — `catalog.module.ts` ga `RmqClient.LEAD` qo‘shildi.

## Qarorlar [taklif]

1. Rus skripti bo‘sh bo‘lsa ru operator o‘zbekchasini oladi (bo‘sh karta emas); o‘zbek operatorga rus skripti hech
   qachon berilmaydi (o‘zbekcha bo‘sh bo‘lsa — `null`).
2. Til — `identity.users` da hamma rol uchun bitta maydon; o‘zi `PATCH /auth/profile` bilan, admin
   `PATCH /admin/users/{id}/language` bilan almashtiradi (admin istalgan foydalanuvchining tilini, nafaqat operatorning).
   Impersonation rejimida ham til o‘zgaradi (parol/telefon kabi xavfli emas).
3. Lid kartasi skriptni **lid operatorining** tilida beradi — admin/nazoratchi kartasida ham (operator nimani ko‘rsa,
   o‘shani ko‘radi); operatorsiz lid — o‘zbekcha. Identity javob bermasa (1,5 s) — o‘zbekcha, karta baribir ochiladi.
4. OPR-10 yoqilganda eskidan faol, lekin rus skriptsiz offerlar avtomatik to‘xtatilmaydi — ru operator o‘zbekchasini
   oladi; ularda skriptni o‘zgartirish ikkalasi bilan saqlanadi. Bloklangan mahsulotni qayta yoqish (`reactivate`) va
   optovikni qayta faollashtirish tekshirilmaydi — offer avval faol bo‘lgan.
5. Lead-service skriptni saqlashda katalog javob bermasa — saqlanadi (matn yo‘qolmasin; ru operator baribir
   o‘zbekchasini oladi); catalog faollashtirishda lead javob bermasa — 503 (majburiy qoida tekshiruvsiz o‘tib ketmasin).

## Testlar

- `apps/lead-service/src/offer-script-language.integration.spec.ts` (PostgreSQL, 11 ta): ikki skript saqlanadi
  (`callScriptRu` berilmasa o‘zgarmaydi, bo‘sh — o‘chiriladi), **TC1** (ru operator — rus matni), uz operator — o‘zbekcha,
  **TC2** (ru bo‘sh — uz; skript yo‘q — `null`), **TC3** (til o‘zgardi — keyingi karta yangi tilda), identity yo‘q — uz,
  admin kartasi, OPR-10: faol offerda ru/uz bo‘sh — 400 va saqlanmaydi, ikkalasi bilan — 200, faol emas yoki katalog
  yo‘q — saqlanadi, bayroq o‘chiq — saqlanadi.
- `apps/lead-service/src/offer-script.spec.ts`: skript tanlash, bayroq qiymatlari, yetishmayotgan skriptlar xabari.
- `apps/identity-service/src/auth/user-language.integration.spec.ts` (PostgreSQL, 6 ta): sukut `uz` (`auth.me`, ism RPC),
  operator o‘zi `ru` tanlaydi, noto‘g‘ri til 400 va baza CHECK, admin almashtiradi (audit), **begona rol** (operator,
  nazoratchi, sotuvchi, bloklangan admin) — 403, yo‘q foydalanuvchi — 404.
- `apps/catalog-service/src/product.service.spec.ts` «BE-90 (OPR-10)» (4 ta): bayroq yoqilganda ru bo‘sh offerni
  tasdiqlash — 400 (saqlanmaydi, qidiruvga chiqmaydi), sotuvdagida CPA yoqish — 400 / ikkala skript bilan — 200, CPA siz
  mahsulot va boshqa tahrir — skript so‘ralmaydi, bayroq o‘chiq — RPC yo‘q.
- `apps/catalog-service/src/offer-scripts.gate.spec.ts`: bayroq o‘chiq, 400, offer matni yo‘q, lead javob bermasa 503.
- `apps/api-gateway/src/admin/admin-users.controller.spec.ts`: yangi yo‘l rollari va ID pipe, RPC yuklamasi, DTO (faqat
  `uz`/`ru`).
- `apps/api-gateway/src/auth/route-roles.spec.ts` snapshoti — `PATCH /admin/users/:id/language` (ADMIN, SUPERADMIN).

## Test serverda qo‘lda tekshirish

Oldin: lead va identity migratsiyalari (`1800000010090`) o‘tgan; lead-service, identity-service, catalog-service va
api-gateway yangilangan. P — sotuvdagi CPA offer, operator O (OPERATOR_LEAD), admin A.

1. **Til** — O tokeni bilan `GET /auth/me` — `"language": "uz"`. `PATCH /auth/profile` `{"language":"ru"}` — 200,
   `language: "ru"`; `{"language":"en"}` — 400. O tokeni bilan `PATCH /admin/users/{O}/language` — 403.
2. **TC1** — A: `PUT /admin/offer-content/{P}` `{"callScript":"Assalomu alaykum…","callScriptRu":"Здравствуйте…",
   "highlights":[],"boxContents":[]}` — 200, `callScriptRu` bor. O (til `ru`): `POST /operator/leads/next` (yoki
   `GET /operator/leads/{id}`) — `callScript` rus matni, `callScriptLanguage: "ru"`, `operatorLanguage: "ru"`.
3. **TC2** — A: xuddi shu PUT `"callScriptRu": null` bilan. O ning P lidi kartasi — o‘zbekcha matn,
   `callScriptLanguage: "uz"`, `operatorLanguage: "ru"`.
4. **TC3** — A: `PATCH /admin/users/{O}/language` `{"language":"uz"}` — 200 (auditda `user.language.update`). O ning
   keyingi lid kartasi — o‘zbekcha, `operatorLanguage: "uz"`. O o‘zi `PATCH /auth/profile` `{"language":"ru"}` — keyingi
   karta yana ruscha (rus skripti bo‘lsa).
5. **OPR-10** (ixtiyoriy) — test serverda `.env` ga `OFFER_SCRIPTS_REQUIRED=on`, lead-service va catalog-service ni qayta
   ishga tushiring. A: P da `callScriptRu: null` bilan PUT — 400. Yangi CPA mahsulot (moderatsiyada) Q uchun rus skriptisiz
   `POST /admin/products/{Q}/approve` — 400 «… rus skripti kiritilmagan»; ikkala skriptni yozib, qayta — 200. Tekshiruvdan
   keyin bayroqni `off` ga qaytaring.

## Ochiq savollar (ega uchun)

1. OPR-10 qachon yoqiladi va eskidan faol, rus skriptsiz offerlar bilan nima qilinadi (avtomatik to‘xtatish kerakmi)?
2. Til faqat operator uchunmi yoki interfeys tili sifatida boshqa rollarga ham kerakmi (hozir hamma rolda maydon bor,
   faqat lid kartasi ishlatadi)?
3. Nazoratchi/admin lid kartasida ikkala skriptni yonma-yon ko‘rsatish kerakmi (hozir — operator tilidagisi)?
4. Rus skripti bo‘lmaganda ru operatorga o‘zbekcha berish to‘g‘rimi yoki «skript yo‘q» deb ko‘rsatish kerakmi?
