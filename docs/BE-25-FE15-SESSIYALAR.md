# BE-25 (FE-15): xodim sessiyalari, kirishlar tarixi, admin parolni tiklashi, blok va 2FA sababi

FE-15 «admin — foydalanuvchilar» taklifi (`Marketplace-FrontEnd`: `docs/api-taklif/fe-15-admin-foydalanuvchilar.md`)
§5, §6, §7, §9. Frontend bu yo‘llarni mock bilan ishlatyapti (`src/mocks/handlers/staff.ts`, iste’molchi —
`src/features/staff/api/staffApi.ts`); maydon nomlari va javob shakli shu kodga moslangan. `[taklif]` — ega
tasdiqlashi kerak bo‘lgan qaror (Uzum Market’ga yaqin variant tanlandi).

**Qamrovda yo‘q:** §4 welcome-sms (SMS provayderi — EQ-03), §8/§13/§14 jamoalar, blokda operator holatini o‘zgartirish,
§10 status kodlari (mavjud yo‘llardagi 409/404 farqi).

## Model

Migratsiya: identity `1800000010250-session-device-login-attempt` (`SessionDeviceLoginAttempt1800000010250`).

| Joy | Nima |
|---|---|
| `identity.auth_session.family_id` (UUID, NULL) | Bir qurilmaning qatorlari. Har refresh yangi qator ochadi (rotatsiya), shuning uchun qurilma = «oila», ID — birinchi qator ID si. Eski qatorlarda NULL (o‘zi oila) — to‘ldirish (backfill) yo‘q |
| `auth_session.started_at` (NULL) | Kirgan payt — refreshda yangi qatorga ko‘chadi. NULL — `created_at` |
| `auth_session.user_agent` (512), `ip` (64) | Qurilma. Kirishda yoziladi, refreshda yangilanadi |
| `auth_session.ended_at` (NULL) | Admin shu sessiyani tugatgan payt. Qisman indeks `idx_identity_auth_session_family_ended` (`WHERE ended_at IS NOT NULL`) |
| `identity.login_attempt` | Kirish urinishlari jurnali: `user_id`, `at`, `outcome`, `method`, `ip`, `user_agent`. CHECK: outcome/method ro‘yxati. Indekslar `(user_id, at DESC, id DESC)` va `(at)` |

**Access tokenda yangi `sid` claim** — qurilma (oila) ID si. `CurrentRoleGuard` uni `identity.user.authorize-token` ga
uzatadi: oila tugatilgan bo‘lsa — 401 «Token bekor qilingan, qayta tizimga kiring» (blok va rol o‘zgarishidagi bilan
bir xil xabar). Tekshiruv faqat qisman indeksdan o‘qiydi (tugatilgan oilalar — kichik to‘plam). `sid` siz tokenlar
(deploydan oldin berilgan) — avvalgidek, faqat `authVersion` bo‘yicha.

**Qurilma (IP, User-Agent)** gateway’dan `auth.login`, `auth.refresh`, `auth.2fa.enable`, `auth.2fa.verify` va
`auth.otp.verify` RPC lariga `client: {ip, userAgent}` bo‘lib boradi. Identity tozalaydi: IP faqat raqam/nuqta/ikki nuqta
(`::ffff:` olib tashlanadi), User-Agent boshqaruv belgilarisiz va 512 belgigacha. Brauzer va tizim nomi o‘qishda
User-Agent dan chiqariladi (kutubxonasiz): Chrome, Edge, Opera, Yandex, Samsung Internet, Firefox, Safari;
Windows, iPhone, iPad, Android, ChromeOS, macOS, Linux. Aniqlanmasa — bo‘sh qator (FE «—» ko‘rsatadi).

## Yo‘llar va maydonlar (FE uchun)

Hammasi `ADMIN`, `SUPERADMIN`. Javob umumiy qobiqda (`{statusCode, message, data}`) — FE `unwrapApiData` bilan oladi.

| Yo‘l | Javob (`data`) | Izoh |
|---|---|---|
| `GET /admin/users/{id}/sessions` | `[{id, browser, os, ip, createdAt, lastSeenAt, current}]` | Faol (bekor qilinmagan, muddati o‘tmagan, tugatilmagan) qurilmalar, `lastSeenAt` bo‘yicha yangisi tepada, ko‘pi bilan 50. `id` — oila ID si, refreshda o‘zgarmaydi. `createdAt` — kirgan payt, `lastSeenAt` — oxirgi token yangilanishi. `current` — faqat o‘z kartasida, so‘rayotganning joriy qurilmasi |
| `DELETE /admin/users/{id}/sessions/{sessionId}` | `{id, revoked: true}` | Shu qurilma: refresh ishlamaydi, access token keyingi so‘rovda 401. Boshqa qurilmalar ishlayveradi (`authVersion` o‘zgarmaydi). `sessionId` UUID bo‘lmasa — 400; faol sessiya topilmasa (tugagan, boshqa foydalanuvchiniki) — 404. Audit `user.session.revoke` `{all: false, sessionId, session: "Chrome · Windows", sessionIp, ip}` |
| `DELETE /admin/users/{id}/sessions` | `{revoked: true}` | `authVersion`+1 (hamma access token darhol 401), hamma refresh sessiyasi bekor. Audit `user.session.revoke` `{all: true, count, ip}` |
| `GET /admin/users/{id}/logins?limit=5` | `[{at, outcome, method, browser, os, ip}]` | Yangisi tepada. `limit` 1..50 (sukut 5, boshqa qiymat — 400). 90 kundan eskisi ko‘rinmaydi |
| `POST /admin/users/{id}/password/reset` `{delivery: "SMS" \| "SHOW"}` | `{temporaryPassword, smsSent}` | 200. Yangi vaqtinchalik parol (16 belgi, `POST /admin/team` dagidek), eski parol darhol ishlamaydi, `authVersion`+1, hamma sessiya bekor. Hozir har doim `temporaryPassword` (string) va `smsSent: false` — pastdagi 2-qaror. `delivery` yo‘q yoki boshqa — 400. Audit `user.password.reset` `{delivery, smsSent, sessionsRevoked, ip}` — parol yozilmaydi |
| `GET /admin/users`, `GET /admin/users/{id}` | elementda `block: {at, by, reason} \| null` | **Yangi maydon** (§5). Bloklangan bo‘lsa — oxirgi `user.block` audit yozuvi: vaqt, kim (ism), sabab. Bloklangan, lekin yozuv yo‘q (eski blok) — `{at: null, by: null, reason: null}` (FE «Bloklangan» deb ko‘rsatadi). Bloklanmagan — `null` |
| `POST /admin/users/{id}/block` `{reason?}` | o‘zgarmagan | Sabab audit `user.block` `meta.reason` ga (BE-55 dan beri). Endi audit javobdan **oldin** yoziladi — keyingi karta so‘rovi `block.reason` ni ko‘radi (audit xatosi blokni buzmaydi). Blokda hamma refresh sessiyasi bekor (BE-05 QA, 2026-12-16 dan beri) — blokdan chiqqach eski refresh ishlamaydi |
| `POST /admin/users/{id}/2fa/reset` `{reason?}` | o‘zgarmagan | **Yangi:** ixtiyoriy `reason` (500 belgigacha, bo‘shliqlar kesiladi) — audit `user.2fa.reset` `meta.reason` ga. Tanasiz ham ishlaydi |

**`outcome`:** `SUCCESS`; `WRONG_PASSWORD` (parol xato); `WRONG_CODE` (2FA kodi, tiklash kodi yoki SMS kod xato yoki
ishlatilgan); `BLOCKED` (parol yoki kod to‘g‘ri, lekin hisob bloklangan).
**`method`:** `PASSWORD` (2FA siz rol), `PASSWORD_CODE` (parol + ilovadagi kod), `RECOVERY_CODE` (parol + tiklash kodi),
`SMS` (sotuvchi va optovik SMS kodi).

Jurnalga nima tushadi:

| Oqim | Yoziladi |
|---|---|
| `POST /auth/login` | parol xato → `WRONG_PASSWORD`; bloklangan → `BLOCKED`; kirdi (2FA siz) → `SUCCESS` (`PASSWORD`). 2FA bosqichi (challenge) — yozilmaydi, natija kod qadamida |
| `POST /auth/2fa/enable`, `/auth/2fa/verify` | kod xato yoki ishlatilgan → `WRONG_CODE`; kirdi → `SUCCESS` (`PASSWORD_CODE` / `RECOVERY_CODE`); kod qadamida bloklangan → `BLOCKED`. 3 xatodan keyingi 423 — yozilmaydi (kod tekshirilmagan) |
| `POST /auth/otp/verify` (LOGIN) | kod xato → `WRONG_CODE`; bloklangan → `BLOCKED`; kirdi → `SUCCESS` (`SMS`). Muddati o‘tgan kod (410) va blok (423) — yozilmaydi |
| Noma’lum raqam | Yozilmaydi (jurnal foydalanuvchi bo‘yicha) |

Jurnal best-effort: yozilmasa kirish buzilmaydi (xato logga). Har kuni 03:00 (Toshkent) 90 kundan eskisi o‘chiriladi
(`LoginAttemptRetentionService`, `@Cron`); o‘qishda ham 90 kun filtri bor.

## Ruxsatlar [taklif — FE `staffPermissions` bilan bir xil]

| Amal | O‘zi | Admin → oddiy xodim | Admin → admin/superadmin | Superadmin → istalgan | Topilmasa |
|---|---|---|---|---|---|
| Sessiyalar va kirishlar (ko‘rish) | ✅ («shu qurilma» belgisi) | ✅ | ✅ | ✅ | 404 |
| Sessiyani / hammasini tugatish | 403 «Mening profilim»da | ✅ | 403 | ✅ | 404 |
| Parolni tiklash | 403 | ✅ | 403 | ✅ | 404 |

Parolni tiklash sotuvchi va optovikka — 409 («SMS kod bilan kiradi — parol tiklanmaydi»); `SMS_LOGIN=off` rejimda —
tiklanadi ([BE-140](BE-140-PAROL-BILAN-KIRISH.md)). Amal bajaruvchi identity’da
ham tekshiriladi: faol, bloklanmagan ADMIN yoki SUPERADMIN bo‘lmasa — 403.

## Qarorlar [taklif]

1. **Sessiya = qurilma (refresh oilasi).** ID refreshda o‘zgarmaydi — FE ro‘yxat va «Tugatish» orasida refresh bo‘lsa
   ham to‘g‘ri qurilmani tugatadi. `lastSeenAt` — oxirgi token yangilanishi (access token muddati aniqligida, sukut 1
   soat); har so‘rovda yozish — yuklama, qilinmadi.
2. **Parol SMS bilan yuborilmaydi.** Identity → notification kanali faqat 6 xonali kod hodisasi
   (`auth.verification-code.requested`), ixtiyoriy matn yoki parol uchun kanal yo‘q, provayder EQ-03 da kutyapti.
   Shuning uchun `delivery: "SMS"` so‘ralsa ham parol javobda qaytadi va `smsSent: false` — FE uni adminga bir marta
   ko‘rsatadi (`POST /admin/team` bilan bir xil yo‘l). Xato qaytarilmadi: FE sukut tanlovi SMS, xato bo‘lsa xodim
   umuman kira olmasdi. SMS kanali ulanganda: `smsSent: true`, `temporaryPassword: null`; auditda `delivery` allaqachon
   bor.
3. **Bitta sessiyani tugatish darhol** — access tokenga `sid` qo‘shildi va har so‘rovdagi mavjud
   `authorize-token` tekshiruviga qisman indeksli bitta so‘rov qo‘shildi. Muqobili (faqat refreshni bekor qilish) —
   qurilma 1 soatgacha ishlab turardi, dizayn esa «o‘sha qurilma keyingi so‘rovda chiqadi» deydi.
4. **Ko‘rish o‘ziga ham ochiq**, amal — yopiq (FE kartasi o‘z sessiyalarini «shu qurilma» bilan ko‘rsatadi, tugatish
   tugmasi «Mening profilim»da). Admin superadmin sessiyalari va kirishlarini ham ko‘radi (FE kartasi shuni so‘raydi).
5. **Kirishlar jurnali 90 kun**, faqat mavjud foydalanuvchi; jadval o‘zgarmas emas (audit emas — `activity_log` dan
   farqli), tozalanadi.
6. **Sotuvchi va optovikka parol tiklanmaydi** (409): ular SMS kod bilan kiradi; admin bergan parol ularga parol bilan
   kirish yo‘lini ochib, admin ular nomidan iz qoldirmay kira olardi.
7. **Blok sababi kartada auditdan** (`activity_log`, `user.block`) — operatorlar jamoasi va sotuvchilar ro‘yxatidagi
   qoida bilan bir xil; alohida ustun qo‘shilmadi.

## Test serverda qo‘lda tekshirish

`API=https://<test-server>/api/v1`. Admin va operator test hisoblari bilan (`ADMIN_2FA` o‘chiq bo‘lsa oson).

1. Operator ikki brauzerdan (masalan, Chrome va telefon Safari) kiradi; bir marta noto‘g‘ri parol kiritadi.
2. Admin: `GET $API/admin/users/{operatorId}/sessions` — 2 qator, `browser`/`os`/`ip` to‘g‘ri, `current: false`.
   `GET …/logins?limit=5` — `SUCCESS`/`PASSWORD` ikki marta va `WRONG_PASSWORD`.
3. Admin o‘z kartasini ochadi: `GET …/users/{adminId}/sessions` — o‘z qurilmasida `current: true`;
   `DELETE …/users/{adminId}/sessions` — 403.
4. `DELETE …/users/{operatorId}/sessions/{chromeSessionId}` — `{id, revoked: true}`. Chrome’da keyingi so‘rov 401 va
   refresh 401 (kirish sahifasi), telefon ishlayveradi. `GET /admin/audit?action=user.session.revoke` — yozuv bor.
5. `DELETE …/users/{operatorId}/sessions` — telefon ham chiqadi; `sessions` — `[]`.
6. `POST …/users/{operatorId}/password/reset` `{"delivery":"SHOW"}` — `temporaryPassword`; eski parol 401, yangisi
   kiradi. `{"delivery":"SMS"}` — ham parol qaytadi, `smsSent: false`. Admin boshqa admin parolini tiklasa — 403,
   superadmin — 200. Sotuvchi ID si bilan — 409.
7. `POST …/users/{operatorId}/block` `{"reason":"Sinov"}` → `GET …/users/{operatorId}` — `block.reason = "Sinov"`,
   `block.by` — admin ismi. Operator kirmoqchi bo‘lsa — 401, `logins` da `BLOCKED`. Blokdan chiqarilgach eski
   refresh token 401.
8. Superadmin: `POST …/users/{financeId}/2fa/reset` `{"reason":"Telefon yo‘qolgan"}` → auditda `meta.reason`.
9. Ertasi kuni identity logida 03:00 da tozalash xatosiz (yozuv bo‘lsa «N ta eski yozuv»).

## Deploy tartibi

1. identity migratsiyasi (`node scripts/migrate.mjs run identity-service` yoki `migrationsRun`). Faqat ustun qo‘shish
   va yangi jadval — eski kod bilan mos, qulf qisqa (NULL ustunlar, backfill yo‘q).
2. **identity-service**, keyin **api-gateway**. Teskarisida yangi gateway yangi RPC larni eski identity’ga yuboradi
   (javob yo‘q — 5xx). Yangi identity eski gateway bilan ishlaydi (qurilma ma’lumoti bo‘sh, `sid` tekshiruvsiz).
3. Deploydan oldin berilgan access tokenlarda `sid` yo‘q: bunday qurilmani tugatish refresh’da ishlaydi (≤ 1 soat);
   birinchi refreshdan keyin token `sid` bilan. Deploydan oldingi sessiyalarda qurilma va IP bo‘sh — refreshda to‘ladi.
4. Yangi env yo‘q. Frontend o‘zgarishi shart emas (mock shakli bilan bir xil); `contract/openapi.json` ni yangilash va
   `pending-endpoints.json` dan 5 yo‘lni olib tashlash — FE ishi.

## Ega uchun ochiq savollar

1. Vaqtinchalik parolni SMS bilan yuborish (EQ-03 dan keyin) — umuman ruxsatmi yoki bir martalik havola kerakmi? Matn
   `xabar-xodim-hisobi` dizaynidan olinadimi?
2. Kirishlar jurnali 90 kun — yetarlimi (audit uchun uzoqroq kerakmi)?
3. Admin superadmin sessiyalari va kirishlarini ko‘rishi to‘g‘rimi yoki faqat superadmin ko‘rsinmi?
4. Vaqtinchalik parol bilan kirgach majburiy almashtirish (`mustChangePassword`) — `umumiy-parol` taxtasi chizilmagan;
   kerakmi?
5. Noma’lum raqamga parol tanlash urinishlari (brute force) ham kuzatilsinmi? Hozir jurnal faqat mavjud hisob bo‘yicha.
6. O‘z sessiyalari (`GET /auth/sessions`) hali eski shaklda (har refresh — alohida qator, `current` doim false) —
   «Mening profilim» uchun yangi shakl (qurilma, `current`) kerakmi? `POST /auth/logout` ham access tokenni `sid`
   bilan darhol bekor qilishi mumkin.
7. FE-15 §9 kuzatuvi: 2FA tiklashda o‘z hisobi va xodim bo‘lmagan hisob tekshirilmaydi — qamrovdan tashqarida qoldi.

## Testlar

- `apps/identity-service/src/user-security/user-security.integration.spec.ts` (PostgreSQL): jurnal (parol, 2FA kodi va
  tiklash kodi, SMS), 90 kun va tozalash, sessiyalar (oila, refresh, `current`), bittasini tugatish (`sid` bilan 401,
  boshqa qurilma ishlaydi), hammasini tugatish, parol tiklash, ruxsatlar (403/404/409), audit, `block` va blokda
  sessiyalar.
- `client-info.spec.ts` — IP va User-Agent tozalash, brauzer/tizim aniqlash.
- gateway: `admin-user-security.controller.spec.ts` (rollar, pipe’lar, RPC yuklamasi, DTO), `admin-users.controller.spec.ts`
  (blok auditi kutiladi, 2FA sababi), `current-role.guard.spec.ts` (`sid`), `auth.cookies.spec.ts` (refresh’da qurilma),
  `route-roles` snapshoti (+5 yo‘l ADMIN va SUPERADMIN da).
