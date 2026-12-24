# BE-82: Lid taqsimlash rejimlari (TZ 5-bo‘lim 16-qoida, OPR-1)

Trello: https://trello.com/c/hVqsnIYV · Ega qarori 2026-12-22 (https://trello.com/c/Y1uRhzgd, 13-savol): **QISMAN** —
ALL va SELECTED hozir; OWN (sotuvchining o‘z operatori) EQ-23 ga bog‘liq — kodda tayyor, sozlamada **o‘chiq**.

## Rejimlar

| Rejim | Kim oladi | Muddat |
|---|---|---|
| `ALL` (sukut) | Hamma operator — BE-82 gacha bo‘lgan xatti-harakat | — |
| `SELECTED` | Sahifada tanlangan operatorlar (1–20 ta) | `selectedFallbackMinutes` (10 daqiqa [taklif]) o‘tsa — umumiy navbatga |
| `OWN` | Sotuvchining o‘z operatorlari | Xuddi shu muddat [taklif]; OWN o‘chiq bo‘lsa yoki sotuvchida o‘z operatori qolmasa — darhol hamma operatorga |

Navbat (`lead-queue.service.ts` → `pick`) ga faqat `WHERE` sharti qo‘shildi (`lead-distribution.ts`):

- `SKIP LOCKED` va operator advisory qulfi o‘zgarmadi; shart `lead.stream` bilan JOIN emas (`EXISTS` osti so‘rovi) —
  `FOR UPDATE` faqat lid qatorini qulflaydi.
- 7-qoida tartibi (avval vaqti kelgan qayta qo‘ng‘iroq, keyin eng yangi lid) o‘zgarmadi: ruxsatsiz lid shunchaki
  o‘tkazib yuboriladi.
- Mijoz aytgan qayta qo‘ng‘iroq egasi (4-qoida) rejimdan qat’i nazar o‘z lidini oladi.
- Nazoratchi o‘tkazishi (`lead-supervisor.service.ts`) va qizil ro‘yxat `pick` dan foydalanmaydi — rejimdan qat’i
  nazar ishlaydi (testda tekshirilgan).

## [taklif]lar (ega tasdig‘ini kutadi)

1. **SELECTED → umumiy navbat muddati — 10 daqiqa** (superadmin sozlamasi, 1–1440). Bron muddati (5-qoida, 10 daqiqa)
   bilan bir xil tanlandi. Muddat lid navbatga tushgan paytdan: `created_at` yoki undan keyingi `next_attempt_at`
   (qayta qo‘ng‘iroq vaqti). Bron muddati tugab navbatga qaytgan yangi lid uchun hisob `created_at` dan — ya’ni
   odatda darhol umumiy navbatda.
2. **SELECTED da ko‘pi bilan 20 operator**; faqat faol (`isActive`, bloklanmagan, o‘chirilmagan) `OPERATOR_LEAD`.
3. **Rejim o‘zgarishi navbatdagi lidlarga darhol** qo‘llanadi (shart «Keyingi lid» paytida tekshiriladi); bron
   qilingan lid o‘z operatorida qoladi.
4. **Tanlangan operator keyin bloklansa** — tanlovda qoladi, lekin «Ishda» bo‘lolmaydi; muddat o‘tgach lid umumiy
   navbatga o‘tadi (lid yo‘qolmaydi).
5. **OWN ham `selectedFallbackMinutes` dan keyin umumiy navbatga** o‘tadi: o‘z operatorlari oflayn, bloklangan yoki
   o‘chirilgan bo‘lsa ham lid yo‘qolmaydi (identity bilan sinxronlash yo‘q). Qo‘shimcha: OWN sozlamada o‘chirilsa yoki
   sotuvchida o‘z operatori qolmasa — darhol hamma operatorga. EQ-23 «ha» bo‘lsa OWN uchun alohida (uzunroq) muddat
   yoki muddatsizlik qaror qilinadi.
6. **Sotuvchining o‘z operatori faqat o‘z sotuvchisi sahifalaridan** lid oladi (ALL va OWN sahifalar; SELECTED da —
   tanlangan bo‘lsa). Sahifasiz lid (sayt buyurtmasi) va boshqa sotuvchi lidlari unga berilmaydi. **Bu cheklov faqat
   OWN yoqilganda** ishlaydi: bayroq o‘chiq (sukut) bo‘lsa biriktirilgan operator oddiy platforma operatori — bayroq
   funksiyani to‘liq o‘chiradi. Biriktirishni oldindan tayyorlab qo‘yish mumkin.
7. **Operatorni sotuvchiga biriktirish (BE-80 gacha) — superadmin**: `PUT /admin/lead-distribution/own-operators/{id}`.
   Bitta operator — bitta sotuvchi (boshqasiga biriktirilgan — 409). Biriktirilganda boshqa sotuvchilarning SELECTED
   tanlovidan chiqariladi.
8. **Sozlamalar alohida jadvalda** (`lead.lead_distribution_setting`), BE-48 `lead_rule_setting` da emas: kuchga kirish
   vaqti va tarix kerak emas (o‘zgarish darhol, audit gateway da). Ochiq PR #198 `lead-rule-settings.*` fayllarini
   o‘zgartirayotgani uchun ham ajratildi; kerak bo‘lsa keyin BE-48 ga ko‘chiriladi.
9. **Bron muddati tugab qaytgan SELECTED lid** — hisob `created_at` dan bo‘lgani uchun tanlanganlarga yangi oyna
   berilmaydi, odatda darhol umumiy navbatda (tanlanganlar allaqachon imkon olgan).
10. **Navbat hisoblagichlari va o‘rni rejimni hisobga olmaydi**: operator ekranidagi «N yangi lid» (`summary`) va
   qizil ro‘yxatdagi navbat o‘rni umumiy navbat bo‘yicha — operator sonni ko‘rib «Navbat bo‘sh» olishi mumkin. Kerak
   bo‘lsa alohida karta (FE bilan).
11. Sahifa rejimi o‘zgarayotganda sahifa qatori `FOR NO KEY UPDATE` bilan qulflanadi — lid va klik qabuli (FK
   tekshiruvi) kutmaydi.
12. Tanlash ro‘yxati (`GET /affiliate/distribution-operators`) sotuvchiga operatorning faqat ID va ismini beradi
   (telefon yo‘q). Identity `active-by-role` ko‘pi bilan 100 operator qaytaradi — operatorlar soni oshsa sahifalash kerak.

## EQ-23 dan keyin qoladigan ish

- «Ha» bo‘lsa: superadmin `PUT /admin/settings/lead-distribution { "ownModeEnabled": true }`. BE-80 (YaTT operator)
  sotuvchi o‘z operatorini o‘zi qo‘shadigan bo‘lsa — `lead.seller_operator` ga yozadi (hozirgi superadmin yo‘li o‘rniga
  yoki yonida); OWN uchun muddat (fallback) kerakmi — qaror.
- «Yo‘q» bo‘lsa: bayroq o‘chiq qoladi; `OWN` enum qiymati, `seller_operator` jadvali va admin yo‘llari olib tashlanishi
  mumkin (alohida karta).
- Ikkala holda: FE da OWN tugmasi `ownModeEnabled` bo‘yicha ko‘rsatiladi/yashiriladi.

BE-80 (2026-12-24): YaTT operator platforma operatori bo‘lib qo‘shiladi, `lead.seller_operator` ga yozilmaydi — ega qarori: sotuvchi o‘z
operatorini hozircha ishlata olmaydi ([BE-80](BE-80-YATT-OPERATOR.md)).

## API (frontend uchun)

Sotuvchi (`AFFILIATE`, ID tokendan):

| Metod | Yo‘l | Tavsif |
|---|---|---|
| GET | `/affiliate/streams/{id}/distribution` | `{ streamId, mode, operators[{id,name,own}], fallbackMinutes, ownModeEnabled }`; boshqa sotuvchining sahifasi — 404 |
| PUT | `/affiliate/streams/{id}/distribution` | `{ mode, operatorIds? }` — SELECTED: 1–20 faol operator; boshqa sotuvchining operatori / faol emas / OWN yoqilmagan / o‘z operatori yo‘q — 400 (`details[].field`: `operatorIds` yoki `mode`) |
| GET | `/affiliate/distribution-operators` | Tanlanadigan faol operatorlar `[{id,name,own}]` |

Admin (`ADMIN` o‘qiydi, `SUPERADMIN` o‘zgartiradi; audit `entityType=LeadDistribution`):

| Metod | Yo‘l | Tavsif |
|---|---|---|
| GET | `/admin/settings/lead-distribution` | `{ selectedFallbackMinutes, ownModeEnabled, updatedBy, updatedAt }` |
| PUT | `/admin/settings/lead-distribution` | `{ selectedFallbackMinutes?, ownModeEnabled? }` |
| GET | `/admin/lead-distribution/own-operators?affiliateId=` | Sotuvchilarning o‘z operatorlari |
| PUT | `/admin/lead-distribution/own-operators/{operatorId}` | `{ affiliateId }` — biriktirish (409 — boshqasiga biriktirilgan) |
| DELETE | `/admin/lead-distribution/own-operators/{operatorId}` | Olib tashlash (404 — biriktirilmagan) |

## Migratsiya

`apps/lead-service/src/migrations/1800000010915-stream-distribution.ts`:
`stream.distribution_mode` (sukut `ALL`, CHECK), `stream_operator`, `seller_operator`, `lead_distribution_setting`
(boshlang‘ich: `selected_fallback_minutes = 10`, `own_mode_enabled = 0`). `down` bor.

## Testlar

- `apps/lead-service/src/lead-distribution.integration.spec.ts` (PostgreSQL): TC1–TC5, ALL o‘zgarmagan, OWN o‘chirilsa /
  o‘z operatori qolmasa, qayta qo‘ng‘iroq egasi, rejim almashganda tanlov tozalanadi, nazoratchi o‘tkazishi va qizil
  ro‘yxat, sozlama chegaralari.
- `apps/lead-service/src/lead-distribution.spec.ts` — sukutlar va shart parametrlari.
- `apps/api-gateway/src/leads/affiliate-distribution.controller.spec.ts` — rollar, sotuvchi ID tokendan, audit, DTO.
