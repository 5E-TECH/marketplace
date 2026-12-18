# Hisobot eksportlari: rahbariyat paneli, audit, operatorlar KPI, optovik sotuvi (BE-79)

TZ: 9-bo‘lim (ko‘rsatkichlar), ADM-5 (rahbariyat paneli), ADM-6 (audit), OPR-7 (operator statistikasi), OPT-5
(optovik sotuvi), T8 «eksport faqat admin». Yo‘l va nomlar [taklif]. Avval CSV faqat lidlar, buyurtmalar, sverka va
aktlarda edi; endi panel, audit, operatorlar KPI va optovik sotuvi ham faylga chiqadi.

## API

| Yo‘l | Kim | Nima |
| --- | --- | --- |
| `GET /admin/metrics/export?from&to&groupBy&format` | admin, superadmin | Rahbariyat paneli: `GET /admin/metrics` qatorlari va jami; `format=csv\|pdf` (sukut csv) |
| `GET /admin/metrics/operators/export?from&to&format` | admin, superadmin | Operatorlar KPI: operator kesimi + upsell foizi va bonusi |
| `POST /admin/audit/export` | admin, superadmin | `{filters}` — audit ekrani filtrlari; javob `{id, rows, file, expiresAt}` (202) |
| `GET /admin/audit/exports/:id` | admin, superadmin (so‘ragan admin o‘zi) | Audit CSV fayli |
| `POST /wholesaler/sales/export` | optovik | `{from, to}` — faqat o‘z sotuvlari; javob `{id, rows, file, expiresAt}` (202) |
| `GET /wholesaler/sales/exports/:id` | optovik (so‘ragan foydalanuvchi o‘zi) | Sotuvlar CSV fayli |

Ikki naqsh, ikkalasi ham avval bor edi:

- **Kichik, darhol tuziladigan fayl** (panel, operatorlar KPI) — sverka eksporti (FE-19) kabi bitta `GET`, CSV yoki
  PDF. Fayl GET da tuziladi va auditga yoziladi, shuning uchun faqat API mijozidan: `Authorization` yoki
  `X-Requested-With: XMLHttpRequest` (cookie bilan oddiy havola — 403). `fromApiClient` umumiy faylga ko‘chirildi
  (`apps/api-gateway/src/exports/from-api-client.ts`), sverka ham shundan foydalanadi. 10 so‘rov/daqiqa.
- **Katta, oqim bilan beriladigan fayl** (audit, optovik sotuvi) — lidlar va buyurtmalar eksporti kabi: `POST` soni,
  audit va imzolangan chipta (`ExportLinkService`, tur `audit` / `wholesaler-sales`) → `GET exports/:id` CSV oqimi
  (`csv-stream.ts`, bo‘laklab, xato bo‘lsa oqim uziladi — chala fayl to‘liq bo‘lib ko‘rinmaydi). Chipta faqat
  so‘ragan foydalanuvchiga va o‘z turiga amal qiladi; muddati — boshqa imzolangan havolalar bilan bir xil.

CSV: UTF-8 BOM, «;», CRLF; matn kataklari formula sifatida ochilmaydi (`csvCell`); son — xom (kasr vergul bilan).
PDF: A4 albom, har betda ustun sarlavhasi va «sahifa k/n»; ko‘pi bilan 1 000 qator (oshsa 400 — CSV tanlanadi)
[taklif, sverka PDF chegarasi bilan bir xil].

## Qiymatlar ekrandagi bilan bir xil (qabul mezoni 1)

- **Panel va KPI:** ekran (`GET /admin/metrics`) va eksport bitta funksiyadan — `loadPlatformMetrics`
  (`apps/api-gateway/src/metrics/platform-metrics.load.ts`): bir xil RPC, bir xil javob. Faylda shu kesimda null
  bo‘lgan ustunlar yo‘q (voronka kesimida urinishlar/ishlagan, operator kesimida kliklar…); kun kesimida moliya
  ustunlari (hissa, platforma ulushi, sverka farqi, pul yechish medianasi) shu kun qatorida. Oxirgi qator — `Jami`
  (`totals`). Sotuvchi va operator kesimida ism (identity), offer kesimida mahsulot nomi (catalog, o‘chirilgani ham);
  topilmasa `#ID`.
- **Operatorlar KPI (OPR-7):** qatorlar — `GET /admin/metrics?groupBy=OPERATOR` (urinishlar, ishlagan yaroqli lidlar,
  tasdiq, sotuv, rad, tasdiq va sotilish foizi, birinchi qo‘ng‘iroq medianasi); upsell foizi va bonusi — operatorning
  o‘z ekrani (`GET /operator/stats`, `lead.stats.operator`) bilan bir RPC. Jami qatorda upsell foizi bo‘sh (operator
  foizlaridan to‘g‘ri chiqmaydi), bonus — yig‘indi. Biror operator statistikasi olinmasa — fayl berilmaydi.
  Davomat (ish vaqti) — 2-bosqich, ustuni yo‘q.
- **Audit (TC1):** ekran (`identity.audit.list`) va eksport filtri bitta joyda — `ActivityLogService.filtered()`
  (`libs/common/src/activity-log/activity-log.service.ts`). `POST /admin/audit/export` javobidagi `rows` — shu filtr
  bilan ekrandagi `total`; fayl qatorlari soni va tartibi ham shu (yangisi tepada: vaqt, keyin ID). So‘rov vaqtidan
  (`until`) keyin yozilgan yozuv — eksportning o‘z `audit.export` yozuvi ham — faylga kirmaydi. Bo‘lak kursori —
  yozuvning bazadagi aniq vaqti (mikrosekund) va ID si, bir xil vaqtli yozuvlar yo‘qolmaydi. Bo‘sh matn filtri
  ekrandagi kabi hisobga olinmaydi.
- **Optovik sotuvi:** moliya hisobidan (`finance.ledger_entry` `WHOLESALER_BASE`), mahsulot kartasi «Sotuv» `credited`
  bilan aynan bir filtr (`BASE_WHERE` + `ORDER_DELIVERED` + Toshkent kunlari). Qatori «Qaytarilgan» bo‘lmaganlar
  summasi mahsulot bo‘yicha = shu davrdagi `credited.amount`. Ustunlar: buyurtma, yetkazilgan vaqt, mahsulot ID si va
  nomi, dona, bir dona narxi, summa, holat (ushlab turilgan / to‘lanadigan / to‘langan / qaytarilgan), qaytarilgan va
  to‘langan (haftalik hisob-kitob «To‘landi») vaqti.

## Ruxsat (qabul mezoni 2, T8, TC2)

- Panel, KPI va audit eksporti — faqat `ADMIN` va `SUPERADMIN` (route-roles testi va snapshot). Nazoratchi, moliya
  va boshqalar — 403.
- Optovik — faqat `WHOLESALER`. Optovik ID si so‘rovdan olinmaydi (body da `wholesalerId` — 400,
  `forbidNonWhitelisted`): kabinetdagi boshqa yo‘llar kabi `ownWholesaler` (catalog `owner_user_id`). Chipta shu
  foydalanuvchiga imzolanadi; yuklashda optovik yana aniqlanadi va chiptadagi bilan solishtiriladi — boshqa
  foydalanuvchi yoki boshqa optovik chiptasi 404 (TC2). Admin optovik sotuvini bu yo‘l bilan ololmaydi.

## Audit (TC3)

Har eksport audit jurnaliga yoziladi; audit yozilmasa — 503, fayl (chipta) berilmaydi:

| Amal | entityType / entityId | meta |
| --- | --- | --- |
| `metrics.export` | `PlatformMetrics` / — | `from`, `to`, `groupBy`, `format`, `rows`, `ip` |
| `operator-kpi.export` | `OperatorKpi` / — | `from`, `to`, `format`, `rows`, `ip` |
| `audit.export` | `ActivityLog` / — | `filters`, `rows`, `ip` |
| `wholesaler.sales.export` | `Wholesaler` / optovik ID si | `from`, `to`, `rows`, `ip` |

Superadmin «nomidan kirish» rejimida `meta.impersonatedBy` ham yoziladi.

## Mijoz telefoni

Panel, KPI va optovik sotuvi faylida mijoz ma’lumoti (ism, telefon) umuman yo‘q — faqat yig‘ma ko‘rsatkichlar va
buyurtma raqami. Audit faylida `meta` JSON matni niqoblanadi: kaliti `phone` ni o‘z ichiga olgan maydon (ichma-ich
ham) — `****1234`; matn ichidagi O‘zbekiston raqami (`+998 90 123 45 67`, `901234567` …) ham — `****4567`. Sana,
vaqt tamg‘asi, IP va ID lar o‘zgarmaydi (`apps/identity-service/src/audit/audit-export.ts`).

## Testlar

- gateway: `apps/api-gateway/src/exports/*.spec.ts` — ekran bilan bir RPC va bir qiymat, rollar, audit (TC3) va 503,
  API mijozi sharti, PDF va uning chegarasi, KPI upsell va jami, optovik TC2 (body dagi `wholesalerId` — 400, boshqa
  foydalanuvchi va boshqa optovik chiptasi — 404).
- identity: `audit-export.spec.ts` (niqoblash, qator), `audit.controller.spec.ts` (soni, bo‘laklar),
  `audit-export.integration.spec.ts` (PostgreSQL: oltita filtrda `list.total` = `exportCount` = bo‘laklardagi
  yozuvlar va tartib, `until` dan keyingisi kirmaydi).
- libs: `activity-log.service.spec.ts` — eksport filtri ekrandagi bilan aynan bir xil shartlar + `until`.
- finance: `wholesaler-sales-export.integration.spec.ts` (PostgreSQL: qaytarilmaganlar summasi = karta `credited`,
  boshqa optovik qatorlari yo‘q, `until`, kursor, noto‘g‘ri kirish — 400).

## Test serverda qo‘lda tekshiriladi

1. TC1: admin audit ekranida filtr (masalan, amal + kunlar) → `POST /admin/audit/export` shu filtr bilan → `rows` =
   ekrandagi jami; faylni ochib qatorlar soni tekshiriladi.
2. TC2: optovik A `POST /wholesaler/sales/export` → `file`; shu havolani optovik B tokeni bilan ochish — 404; body ga
   `wholesalerId` qo‘shish — 400. Nazoratchi/moliya bilan `GET /admin/metrics/export` — 403.
3. TC3: har to‘rt eksportdan keyin `GET /admin/audit?action=…` da yozuv bor (kim, qatorlar soni).
4. Panel CSV/PDF qiymatlari FE-22 ekranidagi (shu davr va kesim) bilan solishtiriladi; KPI faylidagi upsell foizi
   operatorning «Mening statistikam» sahifasidagi bilan.

## Ochiq savollar [taklif]

- PDF faqat panel va KPI da; audit va optovik sotuvi — faqat CSV (katta hajm, oqim bilan). Audit PDF kerakmi?
- Nazoratchiga o‘z jamoasi KPI eksporti berilmadi (T8 «eksport faqat admin»). Kerak bo‘lsa — alohida yo‘l.
- Admin uchun tanlangan optovik sotuvi eksporti (FE-25 kartasi) — bu kartada yo‘q.
- Davomat (operator ish vaqti) — 2-bosqich.
