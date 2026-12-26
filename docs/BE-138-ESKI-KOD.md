# BE-138 — Eski kodning qolgani

Davomi: `docs/BE-70-ESKI-KOD-TOZALASH.md`. TZ: 1-bo‘lim 3-qaror (eski platforma yopiladi), BE-20 (bitta platforma
marketi), BE-46 (`admin/metrics`). Ega qarori: **EQ-40 (2026-12-22)** — impersonatsiya «O‘chirilsin».

`[taklif]` — TZ da aniq yozilmagan, Claude tanlagan qaror (ega tasdiqlashi kerak).

Qoida (BE-70): ishlatilishi tekshirilmagan qism o‘chirilmaydi. Har qism uchun chaqiruvchi qidirildi: gateway yo‘llari,
servislararo RPC va hodisalar, cronlar, `scripts/`, `deploy/`, CI, `docs/openapi.json` va FrontEnd kodi
(`5E-TECH/Marketplace-FrontEnd`, `dev`, 2026-12-22, commit `01d30e4` — faqat o‘qildi).

## Kim chaqirardi

| Qism | Chaqiruvchi | Natija |
|---|---|---|
| `search.products` RPC | Yo‘q. Gateway da qidiruv yo‘li yo‘q; sayt qidiruvi — catalog `storefront/products` | O‘chirildi |
| `catalog.product.changed` hodisasi | Yuboruvchi — catalog `ProductService`; yagona tinglovchi — `search-service` | Ikkalasi o‘chirildi (tinglovchisiz navbat cheksiz to‘lardi) |
| `GET admin/dashboard` | FE yo‘q (FE `/admin/dashboard` — sahifa manzili, ma’lumoti `GET /admin/metrics`) | O‘chirildi |
| `POST admin/integration/shops/:id/reprovision`, `POST …/markets/sync-tariffs` | FE yo‘q | O‘chirildi |
| `integration.market.update-tariffs`, `integration.tariff.get` RPC | Hech kim | O‘chirildi |
| Cronlar `elchi-market-provision-retry` (30 s), `elchi-market-tariff-daily-sync` (02:30) | O‘zi yurardi: eski do‘konlar uchun Elchi’ga har kuni `POST /partner/markets` | O‘chirildi |
| `POST admin/users/:id/impersonate` | **FE ishlatadi** (pastda) — ega qarori EQ-40 bilan | O‘chirildi |

## O‘chirildi

**1. `search-service`** — `apps/search-service`, nest-cli, `build:all`, compose konteyneri, gateway mijozi va
`health/readiness` dagi tekshiruvi, `RmqQueue.SEARCH`/`RmqClient.SEARCH`, `search.dto.ts`, monitor va migratsiya CLI
ro‘yxatlari, `mkt_search` roli va `search` sxemasi (`docs/schema/00-bootstrap.sql`). CI faylida alohida qadam yo‘q
edi (`build:all` va `migrate.mjs` orqali yurardi) — `.github/workflows` o‘zgarmadi.
- Mahsulotni yashirish, to‘xtatish, arxivlash va tasdiqlash o‘zgarmadi: sayt va offerlar holatni katalogdan o‘qiydi.

**2. Do‘kon bo‘yicha Elchi marketi** — ikki admin yo‘li, to‘rt RPC, ikki cron, `onShopApproved`,
`resolveElchiMarketId`, Elchi klientidagi `POST /partner/markets` va `GET /partner/tariff`,
`catalog.shop.set-elchi-market-id`, `elchi_market_provision` jadvali (migratsiya). BE-20 posilkalari
`ELCHI_PLATFORM_MARKET_ID` bilan ketadi — tegilmadi.

**3. `GET admin/dashboard`** — controller, DTO va faqat u chaqirgan `catalog.shop.count-by-status`,
`identity.user.count-by-role`.

**4. Impersonatsiya (EQ-40)** — yo‘l, `identity.user.impersonate`, `JwtUser.impersonatedBy` va `tokenType`,
gateway kontrollerlaridagi hamma «nomidan kirish» tekshiruvi, audit `meta.impersonatedBy`.
- **`JwtAuthGuard` endi `impersonatedBy` li tokenni 401 qiladi.** Tekshiruvlar olib tashlangani uchun shart: aks holda
  deploydan oldin berilgan 15 daqiqalik token bilan parol almashtirish yoki shartnoma imzolash mumkin bo‘lib qolardi.
- Audit jurnalidagi eski `user.impersonate` yozuvlari qoladi (jurnal o‘zgarmas).

**5. Eski hujjatlar** — `docs/archive/` (ro‘yxat va o‘rniga nima: `docs/archive/README.md`). README da TZ v2 ga havola.

## Migratsiya

| Servis | Migratsiya | Nima qiladi | Ma’lumot |
|---|---|---|---|
| elchi-integration | `1800000138001-drop-elchi-market-provision` | `DROP TABLE integration.elchi_market_provision` | **O‘chadi** (down — bo‘sh jadval, asl ko‘rinishida) |

⚠️ **Prod: deploydan oldin zaxira** (`npm run ops:backup`, `npm run ops:restore-test`) — deploy skripti zaxirani
migratsiyadan **keyin** oladi. Do‘kon market ID lari `catalog.shop.elchi_market_id` da qoladi. Faqat o‘chadigan jadvalda
qolgan ID bor-yo‘qligi (0 bo‘lishi kerak; ko‘p bo‘lsa — deploydan oldin shu ID larni
`catalog.shop.elchi_market_id` ga ko‘chiring):

```sql
SELECT count(*) FROM integration.elchi_market_provision p
  LEFT JOIN catalog.shop s ON s.id = p.shop_id
 WHERE p.elchi_market_id IS NOT NULL AND s.elchi_market_id IS NULL;
```

## Qoldi va nega

| Nima | Nega | Keyin |
|---|---|---|
| `search` sxemasi va `search_document` jadvali (prod bazada) | Servis o‘chgach uning migratsiyasi yurmaydi; boshqa servis birovning sxemasini o‘chirmaydi (har servis faqat o‘z sxemasida) | [taklif] qo‘lda SQL, pastda |
| `integration.shipment.create`, `catalog.shop.elchi_market_id` | `confirm-sales-order` (onlayn to‘lov, **EQ-19 ochiq**) o‘qiydi. **Ustunni endi hech kim yozmaydi**: ID si yo‘q do‘konning onlayn buyurtmasi 400 «Elchi bilan bog‘lanmagan» beradi | EQ-19 «ha» bo‘lsa — BE-72 da platforma marketiga o‘tkazish |
| `checkout.admin.stats` RPC (`seller-orders.service.ts` `adminStats`) | Yagona chaqiruvchisi `GET admin/dashboard` edi — endi o‘lik. Lekin checkout-service da hozir BE-107 ishlayapti (fayl chegarasi) | [taklif] BE-107 dan keyin o‘chirish |
| Platforma sozlamalari `commissionPercent`, `minimumOrderAmount` | Birinchisini faqat `checkout.admin.stats` o‘qirdi, ikkinchisini hech kim o‘qimaydi (avvaldan); `PUT /admin/settings` da qabul qilinadi (FE yubormaydi) | [taklif] ega bilan: olib tashlash |
| catalog `AdminShopController` ning qolgan RPC lari (`admin-list`, `approve`, `admin-detail`, `suspend`, `activate`, `feature`) | Karta ro‘yxatida yo‘q; backendda chaqiruvchisi topilmadi (BE-70, 5-taklif) | [taklif] keyingi tozalashda |
| `scripts/verify-elchi-integration.sh` | 2-qadami BE-29 da o‘chgan `/cart/items`, `/checkout/delivery-preview` ni chaqiradi; imzo tekshiruvi (3-qadam) ishlaydi. Deploy vositasi — Dilshod hududi | [taklif] 2-qadamni olib tashlash |
| `docs/API_CONTRACT.md` | Kod va Swagger §1, §2.2.1, §8.11 ga havola qiladi. Boshiga «eskirgan joylari bor» yozildi | — |
| `docs/C*.md` ning qolgani | Tirik funksiyalar va runbook’lar | — |

## Deploy (Dilshod)

1. **Zaxira** — yuqorida.
2. **`search-service` konteyneri** — deploy `up -d --remove-orphans` bilan yuradi, shuning uchun compose’dan olingan
   konteyner o‘zi to‘xtab o‘chadi. Tekshirish: `docker compose … ps` da yo‘q. Qolsa:
   `docker ps -aq --filter label=com.docker.compose.service=search-service | xargs -r docker rm -f`.
   Alohida volume’i yo‘q.
3. **RabbitMQ** — `search_queue_v2`, `.retry`, `.dlq` navbatlari qoladi. Yangi xabar tushmaydi, lekin `.dlq` da xabar
   bo‘lsa monitor 14 kungacha DLQ ogohlantirishini beradi. Konteyner to‘xtagach serverda (yo‘q navbatga «Queue not
   found» — normal holat):
   ```sh
   for q in search_queue_v2 search_queue_v2.retry search_queue_v2.dlq; do
     docker compose --env-file .env.production -f docker-compose.prod.yml \
       exec -T rabbitmq rabbitmqctl delete_queue "$q" --if-unused
   done
   ```
   `scripts/rmq-migrate-v2.mjs` ham shu navbatlarni o‘chiradi, lekin u prod image’ga kirmaydi va brokerning porti
   ochiq emas — faqat dev uchun.
4. **`.env.production`** — `DB_USERNAME_SEARCH`/`DB_PASSWORD_SEARCH` bo‘lsa olib tashlang (deploy to‘xtamaydi, faqat
   ogohlantiradi).
5. [taklif] **Baza** — zaxiradan keyin, bir marta (indeks katalogdan hosil bo‘lgan nusxa, yangi ma’lumot yo‘q):
   `DROP SCHEMA IF EXISTS search CASCADE;`, rollar yoqilgan bo‘lsa `DROP ROLE IF EXISTS mkt_search;`.
6. **Orqaga qaytarish** kerak bo‘lsa: `migrate.mjs revert --dist elchi-integration` (yangi image bilan), keyin eski
   image; jadval ma’lumoti — zaxiradan.

## FrontEnd

O‘chgan API: `GET /admin/dashboard`, `POST /admin/users/{id}/impersonate`,
`POST /admin/integration/markets/sync-tariffs`, `POST /admin/integration/shops/{id}/reprovision`.

**Impersonatsiyani FE hali ishlatadi** — «Nomidan kirish» / «Nomidan ko‘rish» tugmalari backend chiqqach 404 beradi, FE
`contract:check` esa yangi `openapi.json` bilan yiqiladi. FE da olib tashlanadi: `staffApi.impersonateUser`,
`ImpersonateDialog`, `AccountRowMenu`, `SellersTab`, `WholesalerAccountsTab`, `AdminUsersPage`, `AdminSellerPage`,
`SellerDialogs`, `ImpersonationBanner`, `ProtectedRoute`, `useLogoutMutation`, `useChangeLanguage`, `authStorage`,
`authTypes`, `authSlice`/`store`/`main.tsx` dagi holat, i18n matnlari, mock (`mocks/handlers/staff.ts`) va testlar
(`staffApi.test.ts`, `e2e/admin-impersonation.spec.ts`, `e2e/admin-users-accounts.spec.ts`). Audit matni `user.impersonate` qolsin — eski yozuvlar jurnalda bor.
Boshqa uchta yo‘lni FE chaqirmaydi.

## Tekshirish

| TC | Natija |
|---|---|
| TC1 `git grep search-service` | faqat `docs/archive/` va shu hujjat |
| TC2 | `route-roles.spec.ts` «BE-138 TC2»: to‘rt yo‘l yo‘q (404), admin panel yo‘llari bor |
| TC3 | `openapi.json`: 4 yo‘l va 7 sxema o‘chdi, 11 yo‘lda faqat tavsif matni («nomidan kirish — 403» olindi). FE `contract:check`: **bitta farq — impersonatsiya** (EQ-40, yuqorida) |
| Migratsiya | toza bazada `check --dist`; revert → run dan keyin `pg_dump -s` farqsiz; down jadvali asli bilan bir xil |
