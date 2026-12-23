# BE-109 — Takroriy xarid kampaniyasi: avvalgi mijozga SMS (SAYT-4)

Trello: https://trello.com/c/5mleKsEv · TZ 6.11 SAYT-4; №298, №299 · FE-83. Bog‘liq: [BE-108](BE-108-MIJOZ-ROZILIGI.md)
(rozilik), [BE-110](BE-110-TAKRORIY-XARID.md) (ulush), BE-34 (sayt buyurtmasi), BE-71 (SMS).

**Ega qarori (2026-12-23):** sotuvchi ulushi 3%, birinchi xariddan 12 oy; faqat SMS (Telegram keyin); bitta mijozga oyiga ko‘pi
bilan 2 xabar; yuborish yurist rozilik matnini tasdiqlagach yoqiladi. `[taklif]` — TZ yoki qarorda yo‘q, ega tasdiqlashi kerak.

**Holat: yuborish O‘CHIQ** (`CUSTOMER_MARKETING_SMS_ENABLED`, sukut `off`). Kampaniya yaratish va segment sonini ko‘rish ishlaydi,
«Boshlash» — 409, birorta SMS ketmaydi.

## Oqim

1. Admin segment sonini ko‘radi (`preview`), kampaniya yaratadi (`DRAFT`), boshlaydi (`start`).
2. Boshlashda segment qotiriladi: roziligi borlar qabul qiluvchi bo‘ladi (BE-108 filtri), roziliksizlar — faqat son.
3. lead-service har daqiqada (09:00–18:00, Toshkent) navbatdagi mijozga SMS beradi: matn + shaxsiy havola + obunadan chiqish.
4. Mijoz havolani ochadi (`ochildi`), saytda buyurtma beradi (`buyurtma`) — oddiy sayt lidi, tarixida «Manba: takroriy».
5. Buyurtma tasdiqlangach checkout asl sotuvchini telefon bo‘yicha topadi (BE-110) — 12 oy ichida bo‘lsa.

## Qayerda

| Qism | Joy |
|---|---|
| Kampaniya, segment, natija | lead-service `repeat-campaign/repeat-campaign.service.ts`, `repeat-campaign.sql.ts` |
| Yuborish (har daqiqa, bitta nusxada) | `repeat-campaign/repeat-campaign.sender.ts` |
| Shaxsiy havola va buyurtmani bog‘lash | `repeat-campaign/repeat-offer.service.ts`, `repeat-offer.token.ts`; `site-order.service.ts` |
| SMS yaratish va holati | notification-service `customer-marketing.controller.ts` (RPC), `notification.service.ts` |
| 12 oy chegarasi | checkout-service `repeat-purchase.ts` (`REPEAT_SHARE_MONTHS`) |
| Gateway | `leads/admin-repeat-campaigns.controller.ts`, `storefront/repeat-offer.controller.ts` |
| Migratsiya | lead `1800000109000-be109-repeat-campaign` — 3 yangi jadval, mavjudlariga tegilmaydi |

## Qoidalar

- **Rozilik** uch marta tekshiriladi: boshlashda, SMS berishdan oldin (rozilik qatori qulf ostida) va notification-service da
  yuborish paytida. Navbatda turganda obunadan chiqqan mijozga ham ketmaydi.
- **Oylik chegara**: oxirgi 31 kunda ko‘pi bilan 2 ta reklama SMS, hamma kampaniya bo‘yicha. Joy SMS berilishidan oldin qulf ostida
  band qilinadi — parallel kampaniyalarda ham oshmaydi. Chegaradagi mijoz kutmaydi, `limitReached` ga o‘tadi.
- Xizmat SMS lari (kod, buyurtma holati, 13-qoida, BE-136 «Qaytganda xabar bering») chegarada sanalmaydi.
- **Ikki marta yuborilmaydi**: bir mijoz bir kampaniyada bir marta (unikal indeks); notification-service SMS ni kalit bo‘yicha bir
  marta yaratadi; provayderga berishdan oldin qator yopiladi — jarayon o‘rtada to‘xtasa yoki provayder javob bermasa (tarmoq, 5xx)
  SMS qayta yuborilmaydi (`failed`) va chegarada sanaladi (mijoz uni olgan bo‘lishi mumkin).
- **Provayder rad etsa**: vaqtincha (429, kirish xatosi) — qayta uriniladi; raqam yoki matn (400) — `failed`, chegarada sanalmaydi.
  Partiyadan (5 ta) hech biri ketmasa, kampaniya keyingi daqiqagacha to‘xtaydi.
- **Vaqt**: 18:00–09:00 da navbat to‘xtaydi, 09:00 da davom etadi. Ikkinchi himoya — notification-service dagi oyna (BE-108).
- **Havola**: `<REPEAT_OFFER_URL>/<id>.<imzo>` (HMAC-SHA256, 132 bit), telefon yo‘q; muddati — sukut 14 kun.
- **Telefon** kampaniya jadvallarida saqlanmaydi (rozilik yozuviga havola), javob, audit, log va havolada chiqmaydi. Yuborilgan SMS
  matni (havolalari bilan) va raqam, boshqa SMS lar kabi, notification-service bazasida qoladi.

## Frontend uchun API (FE-83 va sayt)

Admin yo‘llari — ADMIN, SUPERADMIN. Aniq shakllar — `docs/openapi.json`.

| Usul | Yo‘l | Tana → javob |
|---|---|---|
| POST | `/admin/repeat-campaigns/preview` | `{ segment? }` → `{ customers, noConsent, limitReached, willReceive, sendingEnabled, deferredUntil }` |
| POST | `/admin/repeat-campaigns` | `{ name, text, segment?, channel?, linkTtlDays? }` → `201` kampaniya (`DRAFT`) |
| GET | `/admin/repeat-campaigns?page&limit` | `{ items, total, page, limit, sendingEnabled }`, yangisi birinchi |
| GET | `/admin/repeat-campaigns/{id}` | kampaniya |
| POST | `/admin/repeat-campaigns/{id}/start` | kampaniya (`SENDING`) |
| POST | `/admin/repeat-campaigns/{id}/cancel` | kampaniya (`CANCELLED`) [taklif] |
| POST | `/storefront/repeat-offers/{token}/open` | ochiq → `{ expiresAt, categoryId }` |
| POST | `/storefront/orders` | + `repeatOfferToken?` |

- `segment`: `{ categoryId?, purchasedFrom?, purchasedTo? }` — oxirgi xarid kategoriyasi (ichkilari bilan) va yetkazilgan kuni
  (`YYYY-MM-DD`, Toshkent, ikkalasi ham kiradi). Bo‘sh — hamma avvalgi mijoz.
- `channel` — faqat `SMS`. `text` — 300 belgigacha, `name` — 120. `linkTtlDays` — 1…60, sukut 14.
- Kampaniya: `{ id, name, channel, status, segment, text, linkTtlDays, createdBy, createdAt, startedAt, finishedAt, results }`.
  `status`: `DRAFT → SENDING → DONE`, yoki `CANCELLED`.
- `results` (`DRAFT` da `null`): `customers, noConsent, limitReached, pending, sent, failed, cancelled, opened, orders`.
  `customers` = `noConsent + limitReached + pending + sent + failed + cancelled`.
- `sendingEnabled: false` — «Boshlash» tugmasi o‘chiq, izoh bilan. `deferredUntil` — kechqurun boshlansa SMS keta boshlaydigan vaqt.
- Xatolar: `409 REPEAT_CAMPAIGN_SENDING_DISABLED`, `409 REPEAT_CAMPAIGN_INVALID_STATUS`, `404` kampaniya yoki kategoriya yo‘q, `400`.
- Sayt sahifasi (`REPEAT_OFFER_URL`, masalan `/taklif/<token>`): `open` ni chaqiradi; `410 REPEAT_OFFER_EXPIRED` — «Havola muddati
  o‘tgan», `404` — havola noto‘g‘ri. Token brauzerda saqlanib, buyurtmada `repeatOfferToken` bilan yuboriladi. Noto‘g‘ri yoki muddati
  o‘tgan token buyurtmani to‘xtatmaydi, faqat kampaniyada sanalmaydi.
- Sotuvchi «Takroriy xarid ulushi» — tayyor: `GET /affiliate/stats/repeat-share?from&to` (BE-110).

## Yoqish (Dilshod)

**1. SMS yuborish** — hammasi tayyor bo‘lgach:

1. Yurist rozilik matnini tasdiqladi; yangi matn versiyasi chiqarildi (BE-108, «EQ-29 kelgach»). Eski, vaqtinchalik matn bilan
   olingan roziliklarga yuborish mumkinmi — yurist aytadi; hozir kod versiyani farqlamaydi.
2. Kampaniya matni Eskiz kabinetida shablon sifatida tasdiqlangan ([BE-71](BE-71-SMS-ESKIZ.md#matn-shablonlari)):
   `{matn} https://<sayt>/taklif/{…} Obunadan chiqish: https://<sayt>/…/{…}`. Tasdiqlanmagan matnni Eskiz rad etadi. Har yangi matn —
   yana tasdiq.
3. Sayt sahifalari ishlaydi: `/taklif/<token>` va obunadan chiqish.
4. `.env.production` (lead-service va notification-service bir xil fayldan o‘qiydi):

   ```
   SMS_PROVIDER=eskiz
   REPEAT_OFFER_URL=https://<sayt>/taklif
   MARKETING_UNSUBSCRIBE_URL=https://<sayt>/<obunadan chiqish sahifasi>
   MARKETING_UNSUBSCRIBE_SECRET=<kamida 32 belgi>
   CUSTOMER_MARKETING_SMS_ENABLED=on
   ```

5. `npm run ops:env-audit` — biri yetishmasa deploydan oldin to‘xtatadi. Keyin deploy.

Shoshilinch to‘xtatish: kampaniyada «To‘xtatish» yoki `CUSTOMER_MARKETING_SMS_ENABLED=off` va ikkala servisni qayta ishga tushirish.
Qayta yoqilsa navbatdagilar davom etadi; notification-service ga berib bo‘lingan (09:00 ni kutayotgan) SMS lar esa ketmaydi (`failed`).

**2. Sotuvchi ulushi 3%** — SMS dan mustaqil: `REPEAT_PURCHASE_SHARE_PERCENT=3`, catalog-service ni qayta ishga tushirish. Ulush faqat
shundan keyin tasdiqlangan buyurtmalarga yoziladi. **Sukut 0 qoldirildi**: yoqilganda sayt buyurtmasi narxi ham o‘zgaradi (takroriy
narx), sayt va SMS esa hozircha odatiy narxni ko‘rsatadi ([BE-110](BE-110-TAKRORIY-XARID.md), «Ma’lum xavflar» 1–2). Avval shular
hal bo‘lsin. BE-127 niqoblash yoqilsa, birinchi buyurtma raqami yashirinib, 12 oy keyingi xariddan sanalib qolishi mumkin —
[BE-127](BE-127-PII-NIQOBLASH.md) 3-taklifi shundan oldin bajarilishi shart.

## [taklif]lar

1. **«Oy» — oxirgi 31 kun**, kalendar oyi emas: 31-yanvarda 2 ta va 1-fevralda yana 2 ta SMS ketmasin.
2. **Chegaraga yetgan mijoz o‘tkazib yuboriladi**, keyinga surilmaydi.
3. **Xarid** — yetkazilgan va qaytarilmagan (qaytarish so‘ralgani ham kirmaydi) buyurtma; segment oxirgisi bo‘yicha.
4. **Ikki marta yubormaslik muhimroq**: natijasi noma’lum SMS qayta yuborilmaydi, garchi mijoz uni olmagan bo‘lishi mumkin.
5. **«Takroriy» manbasi** — lid tarixida va kampaniya natijasida; `lead.source` `SITE` bo‘lib qoladi (BE-110 va moliya shunga bog‘liq).
6. **Buyurtma havola bo‘yicha sanaladi**: mijoz boshqa telefon yozsa ham kampaniyaga +1, lekin ulush telefon tarixi bo‘yicha.
7. **12 oy** — birinchi yetkazilgan vaqtdan yangi buyurtma tasdiqlangan vaqtgacha; keyin odatiy narx, ulush platformada.
8. **Muddati o‘tgan havola**dan kelgan buyurtma qabul qilinadi, kampaniyada sanalmaydi.
9. **Tezlik**: daqiqasiga 200 SMS gacha; bitta kampaniyada 50 000 mijozgacha. Provayder xato bersa — shu daqiqada to‘xtaydi.
10. **To‘xtatish tugmasi** kartada yo‘q edi — noto‘g‘ri matn ketib qolmasligi uchun qo‘shildi.
11. **Ruxsat** — ADMIN va SUPERADMIN (BE-87 ommaviy xabarini faqat SUPERADMIN yuboradi).
12. **Havola imzosi** `MARKETING_UNSUBSCRIBE_SECRET` bilan (alohida kalit yo‘q). Almashtirilsa, yuborilgan taklif havolalari ham ishlamaydi.

## Testlar

| Talab | Test |
|---|---|
| TC1–TC5, qabul mezonlari | `test/be109-repeat-campaign.integration.spec.ts` — gateway HTTP → lead → notification → checkout, haqiqiy PostgreSQL |
| O‘chiq bayroq, oylik chegara (parallel), qayta ishga tushish, javob yo‘qolishi, segment, rollar, raqam sizmasligi | o‘sha fayl |
| Provayder javobsiz / rad etdi, bayroq navbatdagi SMS da | `apps/notification-service/src/customer-marketing-sms.integration.spec.ts` |
| 12 oy chegarasi (bir soniya oldin va aynan o‘zi) | `apps/checkout-service/src/lead-order.integration.spec.ts` — «BE-109» |
| Token | `apps/lead-service/src/repeat-campaign/repeat-offer.token.spec.ts` |
| Env tekshiruvi | `scripts/tests/production-env-sms.test.mjs` |
