# BE-136 — Sayt to‘plamlari va «Qaytganda xabar bering»

TZ 6.11 SAYT-1, SAYT-2; DZ-09 (bosh-1, bosh-3, mahsulot holatlari); SF-11, SF-05, FE-55. Ega qarori (2026-12-23, 6-savol): banner,
to‘plamlar va «Qaytganda xabar bering» — hammasi quriladi. `[taklif]` — TZ da yo‘q, ega tasdiqlashi kerak.

| Qism | Holat |
|---|---|
| Bannerlar | C6.9 dan tayyor (`GET /storefront/banners`, `admin/content/banners`) — o‘zgarmadi |
| To‘plamlar: admin va ochiq yo‘l | qilindi, SMS ga bog‘liq emas |
| «Qaytganda xabar bering» | qilindi, **sukutda o‘chiq** (MVP da SMS yo‘q) |

## Frontend uchun

### Admin «Sayt kontenti» (FE-55) — ADMIN, SUPERADMIN

| Yo‘l | Tana | Javob |
|---|---|---|
| `GET /admin/content/collections` | — | hamma to‘plam; `products[].onSite`, `isVisible` |
| `POST /admin/content/collections` | `title`, `productIds?`, `sortOrder?`, `isActive?` | 201, to‘plam |
| `PATCH /admin/content/collections/order` | `items: [{id, sortOrder}]` | yangi ro‘yxat |
| `PATCH /admin/content/collections/:id` | faqat o‘zgargan maydonlar | to‘plam |
| `DELETE /admin/content/collections/:id` | — | `{id, deleted}` |

`productIds` — ko‘rsatish tartibida; tahrirda ro‘yxat to‘liq yuboriladi. `onSite: false` mahsulot saqlanadi, saytda chiqmaydi: uni
belgilab ko‘rsating. Mahsulot tanlash — mavjud `GET /admin/products`.

### Bosh sahifa (SF-11)

- `GET /storefront/banners` — avvalgidek.
- `GET /storefront/collections` — `[{id, title, products, total}]`. Bo‘sh ro‘yxat — blok ko‘rsatilmaydi.
- «Hammasini ko‘rish» — `GET /storefront/products?collectionId=<id>`; qolgan katalog filtrlari, saralash va sahifalash bilan birga.

### «Qaytganda xabar bering» (SF-05)

1. `GET /storefront/back-in-stock` → `{enabled}`. `false` — tugma ko‘rsatilmaydi. Tugma `inStock: false` mahsulotda.
2. `POST /storefront/back-in-stock/code` `{productId, phone}` → `{expiresIn, delivery}`.
3. `POST /storefront/back-in-stock` `{productId, phone, code}` → `{subscribed: true, unsubscribeToken}`. Token brauzerda saqlanadi.
4. `POST /storefront/back-in-stock/unsubscribe` `{token}` → `{subscribed: false}`.

| Kod | Qachon |
|---|---|
| 503 `BACK_IN_STOCK_DISABLED` | SMS o‘chiq |
| 409 `PRODUCT_IN_STOCK` | tovar hozir bor — savatga taklif qiling |
| 404 | mahsulot yo‘q yoki sotuvda emas |
| 400 `PHONE_OPERATOR_INVALID` | O‘zbekiston mobil raqami emas |
| 400 `OTP_INVALID`, 410 `OTP_EXPIRED`, 423 `OTP_BLOCKED`, 429 `RATE_LIMITED` | mijoz kabinetidagi (BE-107) kabi |

## To‘plamlar qanday ishlaydi

- Jadvallar: `catalog.collection`, `catalog.collection_item`.
- Saytga faqat sotuvdagi mahsulot chiqadi — katalog bilan bitta qoida (`isOnSite`): faol, bloklanmagan, narxi tasdiqlangan. Tugagan
  mahsulot (`inStock: false`) **qoladi** [taklif]: «Qaytganda xabar bering» shu kartada.
- **Kesh:** `GET /storefront/collections` javobi catalog-service xotirasida 30 soniya [taklif]. Admin o‘zgarishi shu nusxada darhol
  ko‘rinadi; sotuvdan olingan mahsulot va boshqa nusxadagi o‘zgarish — ko‘pi bilan 30 soniyada. Bannerlar keshlanmaydi: bitta
  yengil so‘rov, muddati tugagan banner darhol yo‘qolishi kerak (C6.9).

## «Qaytganda xabar bering» qanday ishlaydi

```
sayt → kod so‘rash → identity (OtpGuard) → SMS kod
sayt → kod → identity: kod to‘g‘ri → identity.back-in-stock.confirmed (outbox) → notification: obuna ACTIVE
ombor: qoldiq 0 dan ko‘tarildi → inventory.offer.restocked (outbox) → notification: katalogdan hozirgi holat → SMS → NOTIFIED
```

- **Tasdiqsiz obuna yo‘q.** Obuna hodisasi kodni ishlatish bilan bitta tranzaksiyada yoziladi, boshqa yo‘l yo‘q. Kod maqsadi alohida
  (`BACK_IN_STOCK`): kirish kodi bu yerda, bu kod kirishda ishlamaydi. `OtpGuardService` o‘zgarmadi.
- **Bir obunaga bitta SMS.** Obuna yopilishi va xabar bitta tranzaksiyada yoziladi. Takror va parallel hodisa, tez tugab-qaytish,
  servisning o‘rtada to‘xtashi va yuborish davomida bekor qilish test bilan tekshirilgan. Istisnolar hamma SMS dagidek (BE-71):
  provayder SMS ni olib, javobi yo‘qolsa — ikkinchi nusxa ketishi mumkin; 5 urinish ham o‘tmasa (~13 daqiqa) yoki provayder
  matn yo raqamni rad etsa — `FAILED`, obuna ochilmaydi.
- **Provayder uzilsa** qolgan obunalar sarflanmaydi: shu turdagi SMS qayta urinishda tursa yoki oxirgi soatda rad etilgan bo‘lsa,
  yangilari kutadi. Ya’ni uzilish yoki Eskizda tasdiqlanmagan matn ko‘pi bilan bitta partiyani (10 ta) yo‘qotadi, soatiga bir marta.
- **Hodisa — faqat turtki.** SMS oldidan mahsulot saytda sotuvda va qoldig‘i borligi qayta tekshiriladi. Har 5 daqiqada hamma faol
  obuna ham tekshiriladi: yo‘qolgan hodisa, sotuvga keyin qaytgan mahsulot, kechqurun kelgan postavka.
- **Vaqt.** 18:00–09:00 (Toshkent) da SMS yo‘q. 09:00 da qoldiq qayta tekshiriladi: tunda sotilib ketgan tovar haqida SMS ketmaydi,
  obuna kutishda qoladi. 18:00 dan oldin yuborilib, xato bergan SMS esa 09:00 da qayta tekshiruvsiz ketadi (kam uchraydi).
- SMS yoki sozlama o‘chirilsa obunalar sarflanmaydi, yoqilganda davom etadi.

### Shaxsiy ma’lumot

- Raqam `notification.back_in_stock_subscription` da faqat kutish davrida turadi: SMS yaratilgach, bekor qilinganda yoki 90 kundan
  keyin `NULL` bo‘ladi (bazada CHECK). BE-127 niqobidan qat’iyroq, shuning uchun u yerga qo‘shilmadi.
- Logga raqam yozilmaydi. Raqamning obunasi borligi hech bir javobda aytilmaydi: kod har raqamga ketadi, noma’lum token ham `200`.
- Token bazada faqat SHA-256 ko‘rinishida va URL da emas, so‘rov tanasida.
- Qolgan nusxalar hamma SMS dagidek: `identity.verification_code`, `identity.outbox_event`, `notification.notification_delivery`
  va `notification_queue_v2.dlq`. BE-127 ularni hali tozalamaydi (o‘sha hujjat, «EQ-35 dan keyin qoladigan ish», 3-band).

## Yoqish (Dilshod)

SMS ishlagandan **keyin** (`docs/BE-71-SMS-ESKIZ.md`), `.env.production` ga:

```sh
BACK_IN_STOCK_SMS_ENABLED=on
```

va `up -d api-gateway identity-service notification-service`. SMS siz yoqilsa `scripts/validate-production-env.sh` to‘xtatadi.

**Yoqishdan oldin** Eskiz kabinetida ikki matn tasdiqlangan bo‘lsin:
- `{kod} - tovar qaytganda xabar olish kodi. 5 daqiqa amal qiladi. Kodni hech kimga aytmang.`
- `Elchi Market: "{tovar}" yana sotuvda. Saytdan buyurtma berishingiz mumkin.`

Kirish kodi (BE-140) bilan bog‘liq emas: kirish login-parol bo‘lib qolsa ham bu bayroq alohida yoqiladi.

**Migratsiyalar** (faqat yangi jadvallar): `1800000136000-be136-collections` (catalog), `1800000136001-be136-back-in-stock` (notification).

## [taklif]lar

1. **To‘plam chegaralari**: jami 50 ta, bittasida 50 mahsulot; saytda 10 ta to‘plam, blokda 12 mahsulot.
2. **To‘plamda muddat yo‘q** (bannerdagi `startsAt`/`endsAt` kabi): kartada faqat nomi, mahsulotlar va tartib. Yashirish — `isActive`.
3. **Kesh 30 soniya.**
4. **Reklama roziligi so‘ralmaydi** (BE-126 dagi 60-savol): mijoz aynan shu xabarni o‘zi so‘ragan va SMS kod bilan tasdiqlagan. Vaqti esa
   reklama oynasi bilan bir xil, 09:00–18:00. Yurist boshqacha desa — `SMS_QUIET_WINDOWS` da bitta qator.
5. **Obuna 90 kun.** Qayta obuna bo‘lsa muddat yangilanadi.
6. **Bitta raqamga kod** — daqiqasiga 1 ta, sutkasiga 10 ta; IP bo‘yicha 3 ta (kod) va 5 ta (tekshirish) daqiqasiga.
7. **Bekor qilish — token bilan.** Token yo‘qolsa, kod bilan qayta obuna bo‘lganda o‘sha token yana beriladi. SMS dan bekor qilish
   kerak emas: SMS ning o‘zi obunani tugatadi.
8. **SMS matni** yuqorida; sayt havolasi yo‘q — mahsulot sahifasi manzili uchun alohida env kerak bo‘lardi.
9. **Hamma kutganlarga birdan SMS.** 1 dona qaytsa ham hamma obunachi xabar oladi (navbat tartibi yo‘q).

## Testlar

`test/be136-storefront-content.integration.spec.ts` — gateway HTTP, identity, catalog, inventory va notification haqiqiy servislari,
PostgreSQL; RabbitMQ o‘rniga to‘g‘ridan-to‘g‘ri yo‘naltirish, SMS provayderi — namuna.

| TC | Test |
|---|---|
| TC1 | «TC1: admin to‘plam yaratdi → ochiq yo‘lda ko‘rindi; sotuvdan chiqqan mahsulot ko‘rinmaydi» |
| TC2 | «TC2: tugagan mahsulotga obuna → postavka qabul qilindi → bitta SMS…» va «takror va parallel hodisa…» |
| TC3 | `docs/openapi.json` — `npm run contract:export`; CI solishtiradi |

Haqiqiy raqamga SMS yuborilmagan — SMS yoqilgach prodda tekshiriladi.
