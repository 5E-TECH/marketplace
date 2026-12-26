# BE-71 — SMS provayderi: Eskiz (EQ-03)

TZ T7 «SMS provayder» (MVP), T2 notification-service, T9-9. Ega qarori 2026-12-22 (EQ-03): provayder — **Eskiz**, zaxira —
Play Mobile. `[taklif]` — TZ da yoki Eskiz hujjatida aniq yozilmagan, tasdiqlash kerak.

**Shartnoma va kalit hali yo‘q.** Hammasi soxta Eskiz serveri bilan sinalgan (`test/eskiz-mock.ts`); haqiqiy raqamga SMS
yuborilmagan. Birinchi haqiqiy SMS — [quyidagi tekshiruv](#prodda-birinchi-tekshiruv).

## Yoqish (Dilshod)

`.env.production` ga (qiymatlar faqat serverda; chatga, Trello’ga va git ga yozilmaydi):

| Env | Kimga | Qiymat |
|---|---|---|
| `SMS_PROVIDER` | notification-service | `eskiz` |
| `ESKIZ_EMAIL`, `ESKIZ_PASSWORD` | notification-service | Eskiz kabinetidagi API login va paroli. Parolda maxsus belgi bo‘lsa — `'bir tirnoqda'` |
| `ESKIZ_FROM` | notification-service | Yuboruvchi nomi (bo‘shlig‘i bo‘lsa — `'bir tirnoqda'`). **Alpha-name tasdiqlanguncha qatorni yozmang** — SMS Eskizning umumiy `4546` raqamidan ketadi |
| `ESKIZ_CALLBACK_URL` | notification-service | `https://<API domeni>/api/v1/webhooks/sms/eskiz` — **sirsiz** |
| `ESKIZ_CALLBACK_SECRET` | notification-service va api-gateway | `openssl rand -hex 32` (32–128 ta harf, raqam, `_`, `-`) |
| `ESKIZ_API_URL` | notification-service | Yozilmaydi (sukut — `https://notify.eskiz.uz/api`); faqat sinov serveri uchun |

1. Avval Eskiz kabinetida: hisob to‘ldirilgan, [matn shablonlari](#matn-shablonlari) tasdiqlangan bo‘lsin. Aks holda Eskiz SMS
   larni rad etadi va ular `FAILED` bo‘ladi.
2. Caddy yangi `Caddyfile` bilan ishlayotganini tekshiring — callback siri yo‘lda, eski fayl uni jurnalga yozib qo‘yadi.
   `1` chiqishi kerak:

   ```sh
   docker compose --env-file .env.production -f docker-compose.prod.yml exec caddy \
     grep -c 'webhooks/sms/eskiz' /etc/caddy/Caddyfile
   ```

3. `sh scripts/validate-production-env.sh` — chala sozlamani aytadi (nomi bilan, qiymatsiz). Qo‘shtirnoqsiz bo‘shliq yoki
   maxsus belgini ham: deploy va tungi zaxira shu faylni shell bilan o‘qiydi va yiqilardi. **Deploydan oldin** ishlating.
4. `docker compose --env-file .env.production -f docker-compose.prod.yml up -d api-gateway notification-service`.
   Logda: `SMS provayderi: eskiz, yuboruvchi 4546, yetkazish holati callback bilan`.
5. `SMS_WEBHOOK_URL` qolsa ham bo‘ladi — `SMS_PROVIDER=eskiz` ustun.

**Migratsiya bor:** `1800000071000-be71-sms-message.ts` — bitta yangi jadval, eskilari o‘zgarmaydi.

**Callback’ni kabinetda ro‘yxatdan o‘tkazish.** Kerak emas: manzil har SMS bilan so‘rovda (`callback_url`) ketadi. Agar Eskiz
manzilni yoki domenni oldindan kiritishni so‘rasa [taklif — shartnomada aniqlanadi], kabinetga to‘liq manzil yoziladi:
`ESKIZ_CALLBACK_URL` + `/` + `ESKIZ_CALLBACK_SECRET` qiymati. Domen Cloudflare yoki Caddy’da IP bo‘yicha yopilgan bo‘lmasin.

**Alpha-name tasdiqlangach** faqat bitta qator: `ESKIZ_FROM=<tasdiqlangan nom>` (katta-kichik harfi bilan aynan, ko‘pi bilan
11 belgi), keyin `up -d notification-service`. Kod o‘zgarmaydi. Nom noto‘g‘ri yozilsa Eskiz SMS ni rad etadi — bitta
sinov kodi bilan tekshiring.

**Sirni almashtirish.** `ESKIZ_CALLBACK_SECRET` ni almashtirib, ikkala servisni birga ko‘taring: yo‘ldagi SMS larning holati
kelmay qoladi (401), SMS ning o‘ziga ta’siri yo‘q. `ESKIZ_PASSWORD` — kabinetda almashtiriladi, keyin
notification-service.

**O‘chirish.** `SMS_PROVIDER=stub`: SMS ketmaydi, navbatdagilari `SKIPPED` bo‘ladi va keyin qayta yuborilmaydi.

### Prodda birinchi tekshiruv

TC1 va «haqiqiy raqamga boradi» mezoni faqat shu yerda tekshiriladi:

1. Kabinetga o‘z raqamingiz bilan SMS kod so‘rab kiring: kod keldi, yuboruvchi — nom yoki `4546`.
2. Holat keldimi — 1–2 daqiqadan keyin `DELIVERED` bo‘lishi kerak:

   ```sql
   SELECT kind, phone_masked, status, provider_status, status_at FROM notification.sms_message ORDER BY id DESC LIMIT 5;
   ```

   `SENT` da qolsa callback kelmayapti: gateway logida `webhooks/sms/eskiz` qatorini qidiring (`401` — sir mos emas,
   `Eskiz callback’i tushunarsiz` — shakli boshqa, qator yo‘q — Eskiz chaqirmagan).
3. Sinov buyurtmasini tasdiqlang: «tasdiqlandi» SMS i 1 daqiqada keldi (TC5).

## Qanday ishlaydi

`SmsAdapter` hamma SMS uchun bitta: kirish kodi, buyurtma holati, sayt tasdig‘i, pul xabarlari, ommaviy xabar.

| `SMS_PROVIDER` | Nima bo‘ladi |
|---|---|
| `eskiz` | Eskiz API |
| `webhook` | `SMS_WEBHOOK_URL` ga `{recipient, title, body}` JSON, avvalgidek |
| `stub` | O‘chiq; dev va testda kirish kodi logda |
| berilmagan | Avvalgidek: `SMS_WEBHOOK_URL` bor — `webhook`, yo‘q — o‘chiq |

Noma’lum qiymat yoki `eskiz` chala bo‘lsa faqat **notification-service ko‘tarilmaydi** [taklif]: hodisalar RabbitMQ da kutadi va
tuzatilgach yuboriladi (muddati o‘tgan kirish kodlaridan tashqari). Jim o‘chiq qolganda SMS lar `SKIPPED` bo‘lib yo‘qolardi.

**Test muhiti (staging, BE-129).** SMS stubga boradi, `SMS_PROVIDER` yozilmaydi. `eskiz` yoqilsa va `notify.eskiz.uz`
`STAGING_SANDBOX_HOSTS` ga ataylab qo‘shilmagan bo‘lsa, servislar ko‘tarilmaydi: sinov buyurtmasi haqiqiy odamga SMS yubormasin.

**Zaxira (Play Mobile).** Joy tayyor, kod yo‘q: `SmsProvider` interfeysi (`sms/sms-provider.ts`) amalga oshiriladi va
`create-sms-provider.ts` ga bitta `case` qo‘shiladi. Avtomatik o‘tish yo‘q — provayder qo‘lda almashtiriladi [taklif].

### Yuborish

1. `POST /auth/login` (`email`, `password`) → 30 kunlik token, faqat xotirada. Muddati JWT ichidan o‘qiladi va tugashiga
   5 daqiqa qolganda yangilanadi. `PATCH /auth/refresh` ishlatilmaydi [taklif]: u amaldagi token talab qiladi, login esa
   har doim ishlaydi.
2. `POST /message/sms/send`: `mobile_phone` (`+998…` → `998…`), `message`, `from`, `callback_url`. Javobdagi `id` jurnalga.
3. `401` — bir marta qayta login va o‘sha SMS bir marta qayta. Bir vaqtdagi SMS lar bitta loginni kutadi. Login rad etilsa
   (4xx) 30 s qayta login qilinmaydi [taklif] — hisob bloklanib qolmasin.

### Xato va qayta urinish

| Eskiz javobi | Nima qilinadi |
|---|---|
| Tarmoq xatosi, 10 s javob yo‘q, 5xx, 429, 403, ikkinchi 401, JSON bo‘lmagan javob | Qayta uriniladi |
| 2xx JSON, lekin `id` yo‘q | Yuborilgan deb olinadi, logda ogohlantirish: qayta urinish bir xil SMS ni 5 martagacha yuborardi [taklif] |
| 400 yoki 422, yoki 200 ichida `status: error` | Raqam yoki matn rad etilgan — darhol `FAILED` [taklif] |
| O‘shaning o‘zi, lekin sababida «balans», «funds», «средств», «mablag‘», «pul» | Hisobda pul yo‘q — qayta uriniladi, ~13 daqiqada to‘ldirilmasa `FAILED` [taklif] |

Eskiz xato javoblarini hujjatlamagan, shuning uchun jadval — faraz. Sabab matni `last_error` da turadi (telefon va kod
niqoblangan): birinchi haqiqiy xatolardan keyin aniqlashtiriladi.

| SMS | Qayta urinish |
|---|---|
| Kirish kodi | 15 s, 60 s (BE-24 TC5). Kod bazaga yozilmaydi, shuning uchun xotirada |
| Sayt buyurtmasi tasdig‘i | 15 s, 60 s, havola muddati o‘tmasa; keyin DLQ |
| Qolgan hammasi | 15 s, 60 s, 4, 8 daqiqa — jami 5 urinish, keyin `FAILED`. Navbat har 30 s da ko‘riladi, ya’ni 15 s amalda 15–45 s |

Navbat bir vaqtda 10 tadan yuboriladi. Qayta urinish o‘rtasida servis to‘xtasa, SMS 10 daqiqadan keyin navbatga qaytadi.
Buyurtma SMS ini `FAILED` dan keyin admin buyurtma kartasidan qayta yuboradi.

**Ikkilanish xavfi.** Eskiz SMS ni olib, javobi yo‘lda yo‘qolsa (10 s kutish yoki servis to‘xtashi), qayta urinish ikkinchi nusxani yuboradi:
Eskiz so‘rovida takrorni ushlaydigan kalit yo‘q.

### Yetkazish holati

Eskiz → `POST /api/v1/webhooks/sms/eskiz/<sir>` → RabbitMQ (`sms.delivery-status`) → `notification.sms_message`.

**Himoya** [taklif]. Eskiz callback’ni imzolamaydi va IP manzillarini e’lon qilmagan, shuning uchun sir yo‘lda:
`ESKIZ_CALLBACK_SECRET` mos kelmasa — 401. Solishtirish vaqti doimiy; sir gateway va Caddy jurnallarida yashiriladi. Sirni
bilgan odam faqat SMS holatini o‘zgartira oladi, va buning uchun SMS ning Eskizdagi ID sini ham bilishi kerak.

| Jurnal (`status`) | Eskiz holati |
|---|---|
| `SENT` | Hali yakuniy emas: `NEW`, `STORED`, `ACCEPTED`, `ENROUTE`, `PARTDELIVERED`, `UNKNOWN` va boshqa har qanday |
| `DELIVERED` | `DELIVRD`, `DELIVERED` |
| `UNDELIVERED` | `UNDELIV`, `UNDELIVERABLE`, `EXPIRED`, `REJECTD`, `REJECTED`, `DELETED` |

- Yakuniy holat orqaga qaytmaydi. Uzun SMS ning bitta bo‘lagi yetmasa ham — `UNDELIVERED` [taklif].
- Buyurtma kartasidagi SMS jurnalida: «mijozga yetkazildi» yoki `FAILED` va «mijozga yetkazilmadi (UNDELIV)».
- Kirish kodi ham jurnalda: turi (`otp:LOGIN`), raqamning oxirgi 4 xonasi va holati. **Kod, matn va to‘liq raqam yozilmaydi**,
  shuning uchun jadval BE-127 niqoblashiga qo‘shilmaydi.
- Yetkazilmagan SMS avtomatik qayta yuborilmaydi: telefon o‘chiq yoki operator to‘sgan.
- Callback kelmasa holat `SENT` da qoladi; Eskizdan qo‘shimcha so‘rab olinmaydi (`status_by_id`) — kerak bo‘lsa alohida karta.

### Matn

SMS dagi bitta «‘» yoki «—» butun matnni UCS-2 ga o‘tkazadi: bo‘lak 153 o‘rniga 67 belgi. Yuborishdan oldin ‘ ’ ʻ ʼ ` → `'`,
— – − → `-`, « » “ ” → `"`, … → `...`, uzilmas bo‘shliq → oddiy. Bitta buyurtmaning uchta SMS i (tasdiqlandi, yo‘lda,
yetkazildi) **7 o‘rniga 5 bo‘lak**, kirish kodi 2 o‘rniga 1. Kirill matn o‘zgarmaydi va qimmatligicha qoladi: tovar nomi kirillda
bo‘lsa, butun SMS UCS-2 da ketadi.

Faqat Eskizga ketadigan nusxa o‘zgaradi; bazadagi va kabinetdagi matn o‘sha-o‘sha. SMS ga sarlavha qo‘shilmaydi — faqat matn.

## Matn shablonlari

Eskiz hisobi test holatida bo‘lsa faqat `Bu Eskiz dan test` kabi tayyor matnlarni yuboradi, ishchi hisobda esa matnlar
moderatsiyadan o‘tadi. Kabinetga shu shakldagi (oddiy belgilarga keltirilgan) shablonlarni kiriting; `{…}` — o‘zgaruvchi:

- `{kod} - kabinetga kirish kodi. 5 daqiqa amal qiladi. Kodni hech kimga aytmang.`
  Shu shaklda yana: `ro'yxatdan o'tish kodi`, `parolni tiklash kodi`, `yangi raqamni tasdiqlash kodi`,
  `bank hisobini o'zgartirish kodi`, `kirish raqamini almashtirish kodi`, `tovar qaytganda xabar olish kodi`
  (`BACK_IN_STOCK_SMS_ENABLED` yoqilsa), `tasdiqlash kodi`.
- `Elchi Market: "{tovar}" yana sotuvda. Saytdan buyurtma berishingiz mumkin.` (`BACK_IN_STOCK_SMS_ENABLED` yoqilsa)
- `Buyurtmangiz tasdiqlandi: {tovar}, jami {summa} so'm (tovar {summa} + yetkazish {summa}). {joy} yetkaziladi. To'lov tovarni olganingizda. Buyurtma {raqam}.`
  va bepul yetkazishda `…, jami {summa} so'm, yetkazish bepul. …`
- `Posilka yo'lga chiqdi. Trek raqami: {trek}. Buyurtma {raqam}, {tovar}. Elchi Pochta {joy} yetkazadi. To'lov olganingizda: {summa} so'm.`
- `Buyurtma {raqam} yetkazildi: {tovar}. Xaridingiz uchun rahmat!`
- `Elchi Market: {raqam} buyurtmangiz bekor qilindi ({tovar}). Siz hech narsa to'lamaysiz.`
- `Elchi Market: {raqam} buyurtma bo'yicha qaytarish so'rovingiz qabul qilindi ({tovar}). Ko'rib chiqib, siz bilan bog'lanamiz.`
- `Elchi Market: buyurtma {summa} so'm ({tovar}), {tuman}. Tasdiqlash: {havola}` (`SITE_ORDER_CONFIRM_URL` yoqilsa)
- `Elchi Market: Buyurtmangiz bo'yicha qo'ng'iroq qildik, lekin bog'lana olmadik. Tez orada yana qo'ng'iroq qilamiz.`
  (`no_answer_sms` yoqilsa)
- `Operator haqingiz o'tkazildi: {summa} so'm.` va `Operator haqingiz o'tkazildi: {summa} so'm. So'rov {summa} so'm, 1% soliq {summa} so'm.`
  (YaTT operator, BE-81)
- Pul va hisob: `Pul kartangizga o'tkazildi: …`, `… so'm kartangizga o'tmadi. …`, `Elchi Market: … davri uchun … o'tkazildi`,
  `Elchi: kirish raqamingiz … almashtirildi. …`

Aniq matnlar kodda: `otp-sms.controller.ts`, `order-sms.ts`, `customer-order-sms.ts`, `no-answer-sms.ts`,
`cabinet-messages.controller.ts`, `lead-messages.ts` (notification-service), `site-order.service.ts` (lead-service).
**Ommaviy xabar (`POST /admin/broadcast`) matni erkin** — SMS bilan yuborishdan oldin matni ham Eskizda tasdiqlangan bo‘lishi
kerak.

## Eskiz API: nimaga tayanildi

`notify.eskiz.uz` va uning Postman hujjati ish muhitida yopiq edi. Yo‘llar, maydonlar, javob va callback misollari hamda holatlar
ro‘yxati ikki ochiq klientdan olindi: Eskiz OpenAPI sidan yaratilgan
[iota-uz/eskiz](https://github.com/iota-uz/eskiz) va [@joyida/eskiz](https://www.npmjs.com/package/@joyida/eskiz). EQ-03 tayyorgarlik
fayli (`mvp-plan/…/EQ-03-sms.md`) bu repoda yo‘q.

Hujjatlanmagani uchun faraz qilingan — kalit kelgach tekshiriladi [taklif]:

1. Xato javoblari: kod va shakli (yuqoridagi jadval), 401 — token eskirgan.
2. Callback JSON yoki `form-urlencoded` da keladi (ikkalasi ham qabul qilinadi; `multipart` — yo‘q).
3. Callback qayta yuborilishi, imzosi va IP lari yo‘q deb olingan.
4. So‘rovlar chegarasi noma’lum: 429 kelsa oddiy qayta urinish ishlaydi.

## Testlar

| TC | Qayerda |
|---|---|
| TC1 kod ketdi, yuboruvchi nomi bilan | `test/be71-eskiz-sms.integration.spec.ts` — soxta server; haqiqiy raqam — prodda |
| TC2 token eskirgan → yangilandi, SMS ketdi | o‘sha fayl; `sms/eskiz.provider.spec.ts` (parallel SMS, oldindan yangilash, cheksiz emas) |
| TC3 5xx → 15 s va 60 s | o‘sha fayl (kod va buyurtma SMS i); `site-order-sms.controller.spec.ts` |
| TC4 yetkazilmagani jurnalda | o‘sha fayl (callback HTTP orqali); `eskiz-sms-webhook.controller.spec.ts` (sir, shakl, 503) |
| TC5 «tasdiqlandi» 1 daqiqada | o‘sha fayl, bitta 5xx bilan ham |

Sozlama: `sms/create-sms-provider.spec.ts`, `scripts/tests/production-env-sms.test.mjs`; matn: `sms/sms-text.spec.ts`.
