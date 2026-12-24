# BE-140: SMS kod vaqtincha o‘chiq — hamma rollar telefon va parol bilan kiradi

Ega qarori (2026-12-23): «sms orqali kod borishlarni hozircha o‘chirib turamiz, barchaga login parolni adminlar berib
turadi MVP da, keyingi bosqichda bu ishlarni rejadagidek qilib yakunlaymiz». `[taklif]` — ega hali tasdiqlamagan qaror.

## Rejim: `SMS_LOGIN` [taklif: env]

| Qiymat | Sotuvchi va optovik | Hisob |
|---|---|---|
| `on`, bo‘sh yoki yo‘q (**sukut**) | SMS kod bilan (BE-06, BE-30) — hech narsa o‘zgarmagan | o‘zi ro‘yxatdan o‘tadi |
| `off` (MVP) | `POST /auth/login` — telefon va parol | superadmin ochadi: `POST /admin/users` |

Faqat **identity-service** o‘qiydi. Xodimlar doim parol bilan kiradi; 2FA (`ADMIN_2FA`, BE-26) o‘zgarmagan. Mijoz kirishi
(BE-107), mijoz SMS lari, BE-109, BE-136 va BE-137 ga ta’siri yo‘q.

### Yoqish tartibi (Dilshod)

1. Deploy: migratsiya `1800000140000-be140-password-login` (identity, uchta ustun), identity-service, keyin api-gateway.
   Rejim sukutda yoqiq — xulq o‘zgarmaydi.
2. Oferta va rozilikning «0.9 — sinov» matni e’lon qilingan bo‘lsin (`PUT /admin/legal/documents/affiliate-offer` va
   `…/personal-data-consent`, superadmin). Matn yo‘q bo‘lsa sotuvchi hisobi ochilmaydi (409 `OFFER_NOT_ACCEPTED`).
3. FE-107 chiqqach `.env.production` da `SMS_LOGIN=off`, `sh scripts/validate-production-env.sh .env.production`,
   `docker compose … up -d identity-service`.
4. Tekshirish: `GET /api/v1/auth/login-methods` → `{"smsLogin": false}`.

Qaytarish: `SMS_LOGIN=on` va identity-service ni qayta ko‘tarish. SMS provayderi (BE-71) ulanmagan bo‘lsa sotuvchi va optovik
umuman kira olmaydi — validator shuni ogohlantiradi.

## API (FE-107)

Javob odatdagi qobiqda (`{statusCode, message, data}`), faqat `POST /auth/login` va `POST /auth/password/change` — qobiqsiz.
Xato: `{statusCode, message, errorCode, details?}`.

| Yo‘l | Kim | Kirish → javob |
|---|---|---|
| `GET /auth/login-methods` | ochiq | → `{smsLogin}`. `false` — SMS kod formasi va ro‘yxat havolasi yashiriladi |
| `POST /admin/users` | SUPERADMIN | `{role: "AFFILIATE" \| "WHOLESALER", phone, name, wholesalerId?}` → 201 `{id, role, name, phone, createdAt, temporaryPassword, mustChangePassword: true, wholesaler: {id, name, status} \| null}`. `wholesalerId` — WHOLESALER da majburiy, AFFILIATE da yuborilmaydi (400) |
| `POST /admin/users/{id}/password/reset` | ADMIN, SUPERADMIN | `{delivery}` → `{temporaryPassword, smsSent: false}` — avvalgi yo‘l, endi sotuvchi va optovikka ham. Hali ochilmagan hisobga (pastda) birinchi parol — faqat SUPERADMIN (403) |
| `POST /auth/login` | ochiq | `{phone, password}` → `{accessToken?, mustChangePassword?: true}` (`mustChangePassword` faqat true bo‘lsa keladi) |
| `POST /auth/password/change` | xodim — ikkala rejimda; AFFILIATE, WHOLESALER, YaTT operator ([BE-80](BE-80-YATT-OPERATOR.md)) — faqat `off` da | `{currentPassword, newPassword}` (8–72 belgi) → 200 `{accessToken?}` va yangi cookie. Boshqa qurilmalar chiqadi, shu qurilma ishlayveradi — qayta kirish shart emas |
| `GET /auth/me`, admin foydalanuvchi kartasi va ro‘yxati | — | yangi maydon `mustChangePassword` |
| `GET /affiliate/profile`, `POST /affiliate/agreements` | AFFILIATE | avvalgi yo‘llar: `pendingAgreements` dagi har hujjat `{type, version}` bilan qabul qilinadi |

**Birinchi kirish.** Token darhol beriladi, lekin gateway qolgan qadam yo‘llaridan boshqasini 403 qiladi:

| 403 `errorCode` | Ochiq yo‘llar | Keyin |
|---|---|---|
| `PASSWORD_CHANGE_REQUIRED` — vaqtinchalik parol (sotuvchi, optovik) | `GET /auth/me`, `POST /auth/password/change`, `POST /auth/logout` | sotuvchi — oferta; optovik — kabinet |
| `OFFER_NOT_ACCEPTED` — oferta va rozilik (faqat sotuvchi) | yana `GET /affiliate/profile`, `POST /affiliate/agreements` | kabinet |

`@Public` yo‘llar (refresh, hujjat matni) doim ochiq. Optovik shartnomani avvalgidek kabinetda imzolaydi
(`POST /wholesaler/contract/accept`).

**Xato kodlari:**

| Status, `errorCode` | Qachon |
|---|---|
| 409 `SMS_LOGIN_DISABLED` | SMS o‘chiq: `auth/otp/send`, `auth/otp/verify`, `auth/register/affiliate`, `auth/register/wholesaler`, `auth/register/operator` (BE-80), `auth/forgot-password`, `auth/reset-password`, `wholesaler/profile/phone-change`, `wholesaler/profile/bank-change`; `PATCH /auth/profile` — sotuvchi yoki YaTT operator boshqa `phone` yuborsa |
| 409 `SMS_LOGIN_ENABLED` | SMS yoqiq: `POST /admin/users`; `POST /auth/password/change` — sotuvchi, optovik, YaTT operator |
| 409 `PHONE_ALREADY_REGISTERED` | Raqam band (o‘chirilgan foydalanuvchiniki ham) yoki shu raqamga hisob allaqachon ochilgan |
| 409 `OFFER_NOT_ACCEPTED` | `POST /admin/users`: oferta yoki rozilik matni e’lon qilinmagan |
| 409 `CONFLICT` | `PATCH /auth/profile`: yangi raqam band; yoki raqam, parol, rol shu orada o‘zgargan — sahifani yangilab, qayta urinish. Optovikning egasi bor; foydalanuvchi boshqa optovikka bog‘langan yoki bloklangan; SMS yoqiq rejimda sotuvchi parolini tiklash (avvalgidek) |
| 404 | Optovik topilmadi |
| 400 `PHONE_OPERATOR_INVALID` | Raqam O‘zbekiston mobil operatoriniki emas (keyin SMS shu raqamga boradi) |
| 400 `details[currentPassword]`, `details[newPassword]` | Hozirgi parol noto‘g‘ri; yangisi qisqa, uzun yoki hozirgisi bilan bir xil |
| 400 `details[currentPassword]` (`PATCH /auth/profile`) | Xodim boshqa `phone` yuborgan, `currentPassword` esa yo‘q yoki noto‘g‘ri; so‘rovdagi boshqa maydonlar ham saqlanmaydi |
| 400 `details[password]` | `PATCH /auth/profile` da `password` — hamma rol, ikkala rejim; so‘rovdagi boshqa maydonlar ham saqlanmaydi. Bo‘sh qiymat e’tiborsiz |
| 401 | Raqam yoki parol noto‘g‘ri — raqam ro‘yxatda bo‘lmasa ham bir xil matn; `POST /auth/password/change` va `PATCH /auth/profile` da boshqa `phone` — 2FA yoqiq (`ADMIN_2FA=on`), sessiya esa 2FA siz ochilgan («2FA kerak — qayta kiring») |
| 429 `RATE_LIMITED` | IP dan daqiqada 5 urinish (avvalgidek); 10 xato → 15 daqiqa (`retryAfterSeconds`, `Retry-After`): kirishda raqam bo‘yicha, faqat SMS o‘chiq rejimda; `POST /auth/password/change` va `PATCH /auth/profile` (boshqa `phone`) da foydalanuvchi bo‘yicha — hisob umumiy, ikkala rejimda |

## Qanday ishlaydi

- **Hisob ochish.** Sotuvchi — bitta tranzaksiyada. Optovik: catalog (egasi yo‘qmi) → identity (parolsiz foydalanuvchi) →
  catalog (BE-30 bog‘lashi, qator qulfi va `owner_user_id` unikal) → identity (parol). O‘rtada to‘xtasa parolli, lekin
  bog‘lanmagan hisob qolmaydi; o‘sha raqam va optovik bilan takror so‘rov qolgan joyidan davom etadi.
- **Bitta hisob — bitta parol javobi.** Hisob ochilgach takror yoki parallel so‘rov 409 (parolsiz). Javob yo‘qolsa —
  parolni tiklash.
- **Ochilmagan hisob** — superadmin ochmagan va egasi SMS kod bilan hech kirmagan (masalan admin
  `POST /admin/wholesalers/{id}/owner` bilan bog‘lagan). Unga ADMIN parol bera olmaydi; superadmin `POST /admin/users`
  (o‘sha raqam va optovik) yoki parolni tiklash bilan ochadi.
- **Parol** — `crypto.randomBytes(12)` (96 bit, 16 belgi), bazada bcrypt xeshi. Javobdan boshqa joyda yo‘q: audit, log, outbox.
- **Parolni tiklash** eski parolni, hamma token va sessiyani bekor qiladi, noto‘g‘ri parollar blokini ham ochadi. Shu
  paytda profil saqlansa ham eski parol qaytmaydi (profil endi qator qulfi ostida saqlanadi — avval qaytarib qo‘yardi).
- **Audit:** `user.account.open` (kim ochdi, rol, raqam oxiri, optovik ID), `wholesaler.owner.link`, `user.password.reset`,
  `user.password.change`, `user.phone.change` (eski va yangi raqamning faqat oxirgi 4 raqami). Hammasi amal bilan bitta
  tranzaksiyada (`wholesaler.owner.link` — avvalgidek alohida).
- **Ustunlar** (`identity.users`): `must_change_password`; `sms_off_password_at` — parol SMS o‘chiq paytda berilgan;
  `account_opened_at` — hisobni superadmin ochgan.

### Parol faqat hozirgi parol bilan almashadi (2026-12-24)

Avval `PATCH /auth/profile {password}` hozirgi parolni so‘ramasdi: o‘g‘irlangan sessiya xodim hisobini egallardi, SMS yoqiq
rejimda sotuvchi, optovik va YaTT operatorga ham parol qo‘yardi — egasi SMS bilan qayta kirgach ham u ishlayverardi. Endi
bu yo‘l hammaga yopiq (400), parolni egasi faqat `POST /auth/password/change` bilan almashtiradi. Parol yozadigan qolgan
yo‘llar:

| Yo‘l | Nima tasdiqlaydi |
|---|---|
| `POST /auth/reset-password` (faqat rejim `on`) | hisob raqamiga kelgan SMS kod |
| `POST /admin/users/{id}/password/reset` | ADMIN yoki SUPERADMIN, boshqa odamga; o‘ziga 403 |
| `POST /admin/team`, `POST /admin/users` | SUPERADMIN, faqat yangi (hali ochilmagan) hisob |
| SMS kod bilan ro‘yxat va birinchi kirish, `POST /admin/wholesalers/{id}/owner` | parol tasodifiy, uni hech kim bilmaydi |
| `SEED_ADMIN_*` (identity ishga tushganda) | faqat birinchi superadmin (bazada superadmin yo‘q bo‘lsa); bor foydalanuvchiga tegmaydi |

**Frontend (majburiy):** «Mening profilim» parolni `PATCH /auth/profile` bilan yuborsa, endi 400 oladi. O‘tish kerak:
`POST /auth/password/change` `{currentPassword, newPassword}` — «hozirgi parol» maydoni qo‘shiladi, yangi parol kamida 8 belgi.
Javobda yangi `accessToken` (va cookie): eski token darhol 401, qayta kirish shart emas.

- **Paroli yo‘q foydalanuvchi** (faqat SMS bilan ro‘yxatdan o‘tgan): sessiyaning o‘zi bilan parol qo‘ya olmaydi. Rejim `off` da
  parolni admin tiklaydi, `on` da kerak emas (xohlasa — `forgot-password`, SMS kod bilan).
- **Xodim hozirgi parolini unutgan**, lekin sessiyasi ochiq: endi o‘zi almashtira olmaydi — admin yoki superadmin tiklaydi
  (rejim `on` da SMS kod ham bor). Yagona superadmin rejim `off` da unutsa, ilova ichida yo‘l yo‘q — ikkinchi superadmin bo‘lsin.
- **2FA:** 2FA dan o‘tgan sessiya parol almashgach ham shunday qoladi. 2FA siz ochilgan (bayroqdan oldingi) admin, superadmin
  va moliya sessiyasi parol almashtira olmaydi — `refresh` dagi kabi 401, qayta kiradi.
- **Urinishlar** foydalanuvchi bo‘yicha sanaladi: raqamni almashtirish blokni ochmaydi, admin parolni tiklasa — ochiladi.
  Raqam almashtirishdagi xatolar ham shu hisobda. O‘g‘irlangan sessiya 10 xato bilan egasini ham 15 daqiqa to‘sa oladi —
  bunda parolni admin tiklaydi (sessiyalar ham yopiladi).

### Xodim kirish raqami — faqat hozirgi parol bilan (2026-12-24)

Avval xodim `PATCH /auth/profile {phone}` bilan raqamini parolsiz almashtirardi. Rejim `on` da o‘g‘irlangan sessiya raqamni
o‘ziniki qilib, `forgot-password` kodi bilan yangi parol qo‘yardi va hisobni egallardi; rejim `off` da egasi eski raqami bilan
kira olmay qolardi. Endi ikkala rejimda hozirgi parol so‘raladi (ega tasdiqladi).

| `PATCH /auth/profile` (xodim) | Natija |
|---|---|
| `phone` yo‘q yoki hozirgisi bilan bir xil (butun forma) | 200, parol so‘ralmaydi; `currentPassword` kelsa ham tekshirilmaydi |
| boshqa `phone` + to‘g‘ri `currentPassword` | 200 — raqam va qolgan maydonlar saqlanadi, audit `user.phone.change` |
| boshqa `phone`, `currentPassword` yo‘q yoki bo‘sh | 400 `details[currentPassword]`, urinish sanalmaydi |
| boshqa `phone`, `currentPassword` noto‘g‘ri | 400 `details[currentPassword]`; 10 xato → 429 |

Rad etilganda hech narsa saqlanmaydi. Raqam bandligi parol tasdiqlangandan keyin aytiladi.

**Frontend (majburiy):** «Mening profilim» da xodim raqamni o‘zgartirsa «hozirgi parol» maydoni chiqadi va `currentPassword`
shu so‘rovda ketadi. Qolgan saqlashlar o‘zgarmaydi. Token va cookie o‘zgarmaydi; keyingi kirish — yangi raqam, o‘sha parol.

- **Sessiyalar yopilmaydi** [taklif]. Parol almashganda ular yopiladi, chunki eski parol bilan ochilgan; raqam almashganda parol
  o‘sha-o‘sha va hozirgina tasdiqlangan. Sessiya o‘g‘irlangan deb gumon qilinsa — parolni almashtirish (hamma qurilma chiqadi).
  Eski raqamga ogohlantirish SMS ham ketmaydi (optovikda bor).
- **Hozirgi parolini unutgan** xodim: admin (admin va superadminnikini — superadmin) parolni tiklaydi, xodim eski raqam va yangi
  parol bilan kirib, raqamni almashtiradi.
- **Poyga:** tekshiruv bilan saqlash orasida admin parolni tiklasa, rol yoki blok o‘zgarsa, hamma sessiya tugatilsa — 409.
- **Yangi raqam SMS bilan tasdiqlanmaydi** (avvalgidek): xato yozilsa, rejim `on` da o‘sha raqam egasi parolni tiklay oladi.
- **Optovikda** (`on`) kod faqat yangi raqamga boradi — tegilmagan ([BE-25](BE-25-FE23-OPTOVIK-KABINETI.md), ega savoli 99).

### Rejimlar orasida

| Holat | Natija |
|---|---|
| Ilgari SMS bilan ochilgan hisob, rejim `off` | Ochiq sessiyasi ishlayveradi. Paroli yo‘q — admin tiklaydi. Oferta qayta so‘ralmaydi |
| Ofertani hech qachon qabul qilmagan sotuvchi (rol almashtirilgan), rejim `off` | 403 `OFFER_NOT_ACCEPTED` — tasdiqlaydi |
| Rejim yana `on` | `off` paytda berilgan yoki almashtirilgan parol ishlamaydi (401), kirish SMS kod bilan. Almashtirilmagan vaqtinchalik parol bilan ochilgan sessiya darhol 401. Birinchi SMS kirishda bunday parol (va raqami SMS bilan tasdiqlanmagan hisobniki) o‘chadi, eski sessiyalar yopiladi. Admin ochgan sotuvchidan oferta baribir so‘raladi |

### SMS kod kerak bo‘lgan boshqa joylar (rejim `off`)

- **Optovik bank hisobi** — 409, kod kutib qolinmaydi, so‘rov bekor bo‘ladi. Yo‘li bor: admin `PATCH /admin/wholesalers/{id}`.
- **Optovik kirish raqami** — 409. Admin uchun raqam almashtirish yo‘li **yo‘q** (ega savoli 4). Eski raqam va parol
  ishlayveradi: SMS kerak emas.
- **Sotuvchi va YaTT operator kirish raqami** — `PATCH /auth/profile` da boshqa `phone` ham 409 (2026-12-24, avval kodsiz va
  parolsiz almashardi). Rejim `on` da — 403: tasdiqlab almashtirish yo‘li hali yo‘q (ega savoli 4).
- **Pul yechish, karta ulash, JShShIR arizasi** — bizda SMS kod yo‘q (karta tasdig‘i provayder sahifasida).
- `auth/resend-code`, `auth/verify-phone` (telefonni tasdiqlash) — o‘zgarmagan, kirishga ta’sir qilmaydi.

## Qarorlar [taklif]

1. Alohida `POST /admin/users`, `POST /admin/team` kengaymadi: jamoa ro‘yxati va roli faqat xodimlar uchun.
2. Birinchi kirishda parolni almashtirish **majburiy**: uni admin ham biladi. Avval parol, keyin oferta — ofertani egasi
   qabul qilsin. Xodimlarga talab qo‘yilmadi (ularning tartibi o‘zgarmasin).
3. Raqam bo‘yicha 10 xato → 15 daqiqa. Ro‘yxatda yo‘q raqam ham xuddi shunday bloklanadi. Xodim blokda ham to‘g‘ri parol bilan
   kiradi — begona odam adminni raqami bilan qulflab qo‘ymasin.
4. Parolni o‘zi almashtirishda hozirgi parol so‘raladi — hamma rol, ikkala rejim; `PATCH /auth/profile` bilan yopiq.
   Xodimga `POST /auth/password/change` ochildi, qoidasi hammaniki bilan bir xil: yangi parol kamida 8 belgi (profilda 4
   edi), 10 xato → 15 daqiqa, boshqa qurilmalar chiqadi, audit `user.password.change`.
5. `auth/forgot-password` va `auth/reset-password` `off` rejimda **hammaga** (xodimga ham) yopiq: SMS kelmaydi, faqat
   sotuvchiga yopilsa javobdan raqam kimniki ekani bilinardi. Xodim parolini admin yoki superadmin tiklaydi.
6. SMS yoqiq rejimda faqat `off` paytda berilgan parol yopiladi. Sotuvchi SMS kod bilan o‘zi qo‘ygan parol (`forgot-password`)
   avvalgidek ishlaydi — bu yo‘l oldindan bor edi, tegilmadi.

## Ega uchun savollar

1. Ochilgan hisob parolini ADMIN ham tiklay oladi (xodimniki kabi). Shundaymi yoki faqat superadminmi?
2. Vaqtinchalik parolga muddat (masalan 7 kun) kerakmi? Hozir muddatsiz, almashtirilguncha.
3. 10 xato va 15 daqiqa — to‘g‘rimi? Raqamni bilgan begona odam sotuvchining **yangi** kirishini shu bilan to‘sib turishi
   mumkin (SMS kodda ham shunday: 3 xato). Ochiq sessiyalarga ta’siri yo‘q.
4. Kirish raqamini (optovik, sotuvchi, YaTT operator) superadmin almashtirishi kerakmi? Hozir SMS siz yo‘l yo‘q, sotuvchi va
   YaTT operatorda — SMS bilan ham yo‘q.
5. Xodim kirish raqamini almashtirganda hozirgi parol so‘ralsinmi? — **Ha** (2026-12-24), bajarildi. Qolgani: bunda boshqa
   qurilmalar ham chiqarilsinmi va eski raqamga ogohlantirish ketsinmi (optovikdagi kabi)? Hozir yo‘q [taklif].

## Testlar

- `test/be140-password-login.integration.spec.ts` — gateway HTTP, identity, catalog va lead haqiqiy PostgreSQL da: TC1–TC5,
  band raqam, poyga, ruxsatlar, blok, urinish chegarasi, rejim almashishi, parol sizmasligi; har rolda va ikkala rejimda
  parol va xodim kirish raqami faqat hozirgi parol bilan almashishi.
- `route-roles.spec.ts` — har qadamda ochiq yo‘llar ro‘yxati; `production-env-sms.test.mjs` — `SMS_LOGIN` tekshiruvi.
