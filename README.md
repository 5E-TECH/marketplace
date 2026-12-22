# Elchi Marketplace

Ko'p sotuvchili (multi-vendor) marketplace — istalgan odam ro'yxatdan o'tib, sotuvchi
kabinetida mahsulot joylaydi, ko'p omborli sklad boshqaradi, online sotadi. Yetkazib
berish **Elchi pochta** bilan Partner API orqali integratsiya qilingan.

> **Bu alohida, mustaqil loyiha.** Elchi pochta (`Elchi-Backend`) monorepo'sidan
> ajratilgan: o'z serveri, o'z DB'si, o'z git repo'si. Elchi'ga faqat toza HTTP
> kontrakt (Partner API + webhook) orqali ulanadi.

## Holat

🟢 **Faza 0 — poydevor qurilmoqda.** Backend skeleti ishga tushdi (monorepo, gateway, identity).

- **Texnik topshiriq — TZ v2 (lid-sotuv modeli):** private repo
  [`Shodiyor-Ergashev/elchi-lid-sotuv`](https://github.com/Shodiyor-Ergashev/elchi-lid-sotuv) (kirish — egadan).
  Kod izohlari va `docs/BE-*.md` dagi `T9-12`, `OPT-1`, `LID-6` kabi raqamlar shu hujjatdan.
- Karta bo'yicha qarorlar: [`docs/`](./docs/) dagi `BE-*.md`; hodisalar — [`docs/EVENTS.md`](./docs/EVENTS.md)
- Eski TZ, PRD va Trello skriptlari (2026-07, ko'p sotuvchili model) — [`docs/archive/`](./docs/archive/), amalda emas
- API kontrakt: [`docs/openapi.json`](./docs/openapi.json) (koddan, `contract:export`); umumiy konvensiyalar — [`docs/API_CONTRACT.md`](./docs/API_CONTRACT.md)
- DB: sxema va rollar — [`docs/schema/00-bootstrap.sql`](./docs/schema/00-bootstrap.sql), jadvallar — migratsiyalarda · Hissa qo'shish: [`CONTRIBUTING.md`](./CONTRIBUTING.md)
- Elchi integratsiya kontrakti: `../Elchi-Backend/docs/PARTNER_API.md`
- Sotuvchi kabineti (frontend): [`Marketplace-FrontEnd`](https://github.com/5E-TECH/Marketplace-FrontEnd)

## Ishga tushirish (dev)

Talab: **Node 20+**, **Docker**.

```bash
npm install
cp .env.example .env          # qiymatlarni to'ldiring (.env git'ga tushmaydi)
npm run infra:up              # postgres / rabbitmq / minio / adminer (docker)

npm run start:dev             # api-gateway   → http://localhost:3000/api/v1
npm run start:identity:dev    # identity-service (RMQ)
npm run start:payment:dev     # payment-service (RMQ)
```

Tekshirish: `http://localhost:3000/api/v1/health` · Swagger: `http://localhost:3000/api/docs`
Bog'liqliklar bilan birga: `http://localhost:3000/api/v1/health/readiness` (barcha servis + DB)

### Foydali buyruqlar

| Buyruq               | Vazifa                        |
| -------------------- | ----------------------------- |
| `npm run build:all`  | Barcha app'ni build qilish    |
| `npm test`           | Unit testlar (Jest)           |
| `npm run lint`       | ESLint tekshiruvi             |
| `npm run format`     | Prettier bilan formatlash     |
| `npm run infra:down` | Docker xizmatlarni to'xtatish |
| `npm run contract:export` | Swagger'ni `docs/openapi.json` ga chiqarish |

> `contract:export` dan oldin `npm run build:all` bajarilgan bo'lishi kerak.
> Natijani frontend repo'siga ko'chiring — u shu faylga qarab kontrakt
> mosligini tekshiradi:
> `cp docs/openapi.json ../Marketplace-FrontEnd/contract/openapi.json`

## Monorepo tuzilishi

```
apps/
  api-gateway/      HTTP kirish nuqtasi (JWT, Swagger, RMQ client)
  identity-service/ foydalanuvchi + auth (register/login)
  payment-service/ online to'lovlar va provider konfiguratsiyasi
libs/
  common/           umumiy kod (BaseEntity, guards, filter, outbox, ...)
docs/               karta qarorlari (BE-*), API kontrakt, hodisalar, DB bootstrap; archive/ — eski hujjatlar
```

## Xavfsizlik

| Qatlam            | Nima qilingan                                                        |
| ----------------- | -------------------------------------------------------------------- |
| Rate limiting     | Umumiy `RATE_LIMIT_MAX`/daqiqa; login va parol tiklash 3–5 so'rov/daqiqa |
| Sarlavhalar       | `helmet` (API) + Caddy'da HSTS, CSP, `X-Frame-Options`               |
| CORS              | `CORS_ORIGINS` — productionda aniq domenlar, `credentials: true`     |
| Kuzatuv           | Har so'rovga `X-Request-Id`; xato javobida ham qaytadi               |
| Migratsiya        | `DB_AUTO_MIGRATE=false` bilan nazoratli rollout qilish mumkin        |

### Migratsiyalar (BE-04)

Sxema faqat migratsiyadan: `synchronize` hech qayerda yo‘q, dev da ham. Entity o‘zgarsa, migratsiya yozing.
- Servis ro‘yxati `apps/<servis>/src/database.ts` da: sxema, entity va migratsiyalar. Modul ham, CLI ham shuni ishlatadi. Yangi migratsiya shu ro‘yxatga qo‘shiladi.
- CLI buyruqlari (ulanish servis bilan bir xil `DB_*` yoki `MIGRATE_DATABASE_URL`, servis berilmasa — hammasi):
  - `npm run db:migrate [-- <servis>]` — yangi migratsiyalarni yurgizadi;
  - `npm run db:migrate:show` — yurgizilmaganlarini ko‘rsatadi;
  - `npm run db:migrate:revert -- <servis>` — oxirgisini qaytaradi; faqat aniq bitta servis uchun (down migratsiya ma’lumotni o‘chirishi mumkin);
  - `npm run db:migrate:check` — yurgizib, sxema entity’larga yetishini tekshiradi. Bo‘sh bazada ishlating (`MIGRATE_DATABASE_URL`): eski dev bazasida `synchronize` yaratgan ustunlar farqni yashiradi.
- `check` jadval, ustun, tur, NULL va oddiy sukut qiymatini solishtiradi. Indeks, unique, CHECK va FK solishtirilmaydi; bazadagi ortiqchalari xato emas.
- Prod (`DB_AUTO_MIGRATE=false`) da konteyner ichida: `node scripts/migrate.mjs run --dist` yoki `node dist/apps/<servis>/apps/<servis>/src/migrate.js run`.
- CI toza bazada `check --dist` ni yurgizadi.
- Integratsion testlar CI da Postgres bilan ishlaydi: `TEST_DATABASE_URL`, moliya — `FINANCE_TEST_DATABASE_URL` (`_finance_test`), to‘lov — `PAYMENT_TEST_DATABASE_URL`.

Rate limiting va audit jurnalidagi IP `X-Forwarded-For` bo'yicha aniqlanadi.
api-gateway ichki tarmoqdagi proksilarga (caddy, cloudflared, storefront)
ishonadi va birinchi ommaviy manzilni mijozniki deb oladi — zanjir uzunligi
(tunnel bor-yo'qligi, storefront proksisi) ahamiyatsiz, sozlash kerak emas.
Storefront proksisi kelgan `X-Forwarded-For` ni o'zgartirmay uzatishi shart.
Batafsil: `docs/C4.8-TRUST-PROXY.md`.

## Stack (rejalashtirilgan)

- **Backend:** NestJS mikroservis monorepo (RabbitMQ, Postgres schema-per-service) — Elchi patterni
- **Storefront:** Next.js (SSR/SEO)
- **Seller cabinet:** React SPA
- **To'lov:** Payme / Click (escrow) + COD (Elchi orqali)
- **Sklad:** ko'p ombor + rezervatsiya

## Asosiy qarorlar

| Qaror         | Tanlov                                                |
| ------------- | ----------------------------------------------------- |
| Model         | Umumiy katalog + har sotuvchi alohida do'kon          |
| To'lov        | Online (Payme/Click) + COD                            |
| MVP           | Sotuvchi kabineti birinchi                            |
| Sklad         | Ko'p ombor + rezervatsiya                             |
| Pul           | Aralash: online→escrow, COD→sotuvchiga (Elchi orqali) |
| Elchi ulanish | Partner API + outbound webhook                        |
