# BE-80: YaTT operator — o‘zi ro‘yxatdan o‘tadi, admin tasdiqlaydi

Trello: https://trello.com/c/cmp9JR3r · TZ 1-bo‘lim 7-qaror, 3-bo‘lim (operator). Ega qarori (2026-12-23): uydan ishlaydigan
operator YaTT — o‘zi ro‘yxatdan o‘tadi, admin tasdiqlaydi; sotuvchi o‘z operatorini hozircha ishlata olmaydi (OWN rejimi o‘chiq
qoladi, [BE-82](BE-82-TAQSIMLASH-REJIMLARI.md)).

`SMS_LOGIN=off` da (MVP prod, [BE-140](BE-140-PAROL-BILAN-KIRISH.md)) ro‘yxat yopiq: 409 `SMS_LOGIN_DISABLED`. Shtatdagi operatorni
superadmin avvalgidek `POST /admin/team` bilan qo‘shadi.

## Qanday ishlaydi

`identity.users.employment` — `STAFF` (mavjud hamma operator) yoki `FREELANCE` (YaTT). FREELANCE faqat `OPERATOR_LEAD` da.

1. SMS kod (`REGISTER`) → `POST /auth/register/operator`: operator ofertasi va rozilik versiyasi. Sessiya ochiladi, hisob
   `is_active = false`.
2. `POST /operator/application`: ism, familiya, STIR, guvohnoma fayli → `PENDING` («Tekshiruvda»).
3. Admin tasdiqlaydi → `is_active = true`, o‘sha sessiya bilan ish joyi ochiladi. Keyingi kirish — SMS kod bilan (`LOGIN`).

**Tasdiqlanmagan operator.** Gateway har so‘rovda identity dan holatni o‘qiydi (`AccountGate.OPERATOR_NOT_APPROVED`) va ariza
yo‘llari, `GET /auth/me`, `POST /auth/password/change`, chiqishdan boshqa har yo‘lni 403 `OPERATOR_NOT_APPROVED` qiladi: navbat, bron,
karta (BE-139 to‘liq raqami ham), statistika, qo‘ng‘iroq, holat. Yangi qo‘shilgan yo‘l ham sukutda yopiq — `route-roles.spec.ts`
hammasini tekshiradi. «Faol operator» so‘raydigan joylar (sotuvchi tanlaydigan ro‘yxat, xabarlar) uni ko‘rmaydi; nazoratchi
unga lid o‘tkaza olmaydi: o‘tkazishda hisob faolligi va roli ham tekshiriladi (bloklangan yoki roli lid bilan ishlamaydigan rolga
almashgan operatorga ham 409 `OPERATOR_OFFLINE`). Lid bilan ishlaydigan rollar — `LEAD_WORK_ROLES`, «Keyingi lid» yo‘li bilan bir xil.
Tanlash ro‘yxati (`GET /operator/queue-summary` → `operators`) ham shu qoidadan: sobiq operator chiqmaydi, tanaffusdagi va oflayn chiqadi.
Identity javob bermasa ro‘yxat to‘liq, ismsiz (`#ID`) qaytadi [taklif] — o‘tkazishda qoida baribir tekshiriladi.

| Holat | Ma’nosi | Keyin |
|---|---|---|
| `NOT_SUBMITTED` | ro‘yxatdan o‘tgan, ma’lumot yubormagan | ariza |
| `PENDING` | tekshiruvda | tasdiq, rad; operator qayta yuborsa — eskisi `SUPERSEDED` |
| `APPROVED` | ishlaydi | qaytarib olish |
| `REJECTED`, `REVOKED` | sabab operatorga ko‘rinadi | qayta yuborish |
| `CLOSED` (tarix) | rol almashgan yoki hisob o‘chirilgan | — |

**Har yuborish — alohida, o‘zgarmaydigan qator** (`identity.operator_application`). Qaror aniq ariza ID siga: operator shu orada
qayta yuborgan yoki hujjatni almashtirgan bo‘lsa admin 409 `APPLICATION_CLOSED` oladi va yangisini ochadi. Parallel qarorlardan
bittasi o‘tadi. Ochiq ariza operatorda bitta, bitta STIR bilan bitta tasdiqlangan operator — bazada qisman UNIQUE.

**Rad etilgan yoki tasdig‘i qaytarilgan operator.** Sessiyasi yopilmaydi: sababni ko‘radi va qayta yuboradi, qolgan yo‘llar keyingi
so‘rovdayoq 403. Tasdiq qaytarilganda bronlari navbatga qaytadi, holati «chiqdi» (BE-78 dagi `lead.queue.release-operator`, lid
tarixida `APPROVAL_REVOKED`). Suhbat ketayotgan lid tegilmaydi — bron muddati bilan qaytadi. Mijoz aytgan qayta qo‘ng‘iroq egasida
qoladi va vaqtidan 15 daqiqa keyin boshqalarga beriladi (4-qoida). Hisobni butunlay yopish — admin bloki (hamma token 401) yoki
jamoadan o‘chirish: bronlari shu o‘tish bilan darhol navbatga qaytadi, lid tarixida `ACCOUNT_BLOCKED` yoki `ACCOUNT_DELETED` (shtatdagi
operator va nazoratchida ham). Lead-service javob bermasa hisob baribir yopiladi; blokni takrorlash bronlarni qaytaradi, o‘chirilganda
bron muddati bilan qaytadi.
Lead-service javob bermasa ham tasdiq qaytariladi (`releasedBookings: null`): bron 10 daqiqada o‘zi qaytadi yoki admin so‘rovni
takrorlaydi. Operator yangi ariza bilan tasdiqlangandan keyin eski arizani takror qaytarib olish — 409, hozirgi bronlariga tegilmaydi.

**Oferta e’lon qilinmagan** (`operator-offer` 1.0 bo‘sh keladi) — ro‘yxat 409 `OFFER_NOT_ACCEPTED`, foydalanuvchi yaratilmaydi. Matnni
superadmin e’lon qiladi: `PUT /admin/legal/documents/operator-offer`. Yangi versiya chiqsa: ariza yuborishdan oldin qabul qilinadi,
tasdiqlangan operatorni to‘xtatmaydi (`pendingAgreements` banneri, BE-06 kabi). Arizada qabul qilingan versiya saqlanadi.

**Guvohnoma** — `private/operator-applications/<operator>/…`: PDF, JPG, PNG (baytlardan), 10 MB. Ochiq URL yo‘q: 10 daqiqalik
imzolangan havola (BE-30), imzosiz, buzilgan yoki muddati o‘tgan — 403. Admin har ochganda avval audit yoziladi.

**Audit** (`entityType=User`, qaror bilan bitta tranzaksiyada): `operator.application.submit`, `.document`, `.approve`, `.reject`, `.revoke`.
STIR va fayl kaliti auditda yo‘q.

### BE-81 uchun: buyurtma tasdiqlangan paytda operator FREELANCE bo‘lganmi

`users.employment` — hozirgi holat, buyurtmadan keyin o‘zgarishi mumkin. Lekin o‘zgarish bitta: superadmin rolni almashtirsa FREELANCE → STAFF,
qaytish yo‘q (FREELANCE faqat yangi ro‘yxatda beriladi), va o‘sha payt `users.freelance_ended_at` da qoladi. Kim va qachon tasdiqlagani
`lead.confirmed` hodisasida bor (`confirmedBy`, `confirmedAt`). Demak finance `(confirmedBy, confirmedAt)` ni identity dan so‘raydi (RPC
`identity.operator.employment-at`, [BE-81](BE-81-YATT-OPERATOR-HAQI.md)) va javobni o‘z yozuvida saqlaydi: `employment = 'FREELANCE' OR COALESCE(freelance_ended_at > confirmedAt, false)` → FREELANCE, aks holda STAFF. Tasdiqni
qaytarib olish, blok va hisobni o‘chirish ish turini o‘zgartirmaydi: qaror paytida yo‘lda bo‘lgan buyurtma ham YaTT niki. `confirmedBy` null (mijoz SMS
bilan tasdiqlagan) — operator yo‘q.

## API (frontend uchun)

Javob odatdagi qobiqda; `POST /auth/register/operator` — qobiqsiz `{accessToken}` va cookie, sotuvchi ro‘yxatidagidek.

| Yo‘l | Kim | Kirish → javob |
|---|---|---|
| `GET /legal/documents/operator-offer` (`/pdf`) | ochiq | `effectiveAt: null` — matn yo‘q, ro‘yxat yopiq |
| `POST /auth/otp/send`, `/auth/otp/verify` | ochiq | `purpose: REGISTER` yoki `LOGIN` — avvalgi yo‘llar; 3 xato → 423 `OTP_BLOCKED`, 15 daqiqa |
| `POST /auth/register/operator` | ochiq | `{registrationToken, offerVersion, consentVersion}` → `{accessToken}` |
| `GET /operator/application` | YaTT operator | → `{status, id, firstName, lastName, tin, documentName, offerVersion, submittedAt, decidedAt, reason, pendingAgreements}` |
| `POST /operator/application` | YaTT operator | multipart: `firstName`, `lastName`, `tin` (9 raqam), `file` → 201, shu shakl. Qayta yuborishda `file` berilmasa oldingisi qoladi |
| `POST /operator/application/agreements` | YaTT operator | `{type: "operator-offer" \| "personal-data-consent", version}` → shu shakl |
| `POST /operator/application/document/link` | YaTT operator | → `{url, expiresAt}` |
| `GET /admin/operator-applications` | ADMIN, SUPERADMIN | `?status&search&page&limit` → `{items, counts, total, page, limit, totalPages}` |
| `GET /admin/operator-applications/{id}` | ADMIN, SUPERADMIN | → ariza, `sameTin`, `history`, `isBlocked` |
| `POST …/{id}/document/link` | ADMIN, SUPERADMIN | → `{url, expiresAt}` (auditga yoziladi) |
| `POST …/{id}/approve` | ADMIN, SUPERADMIN | → ariza |
| `POST …/{id}/reject`, `…/{id}/revoke` | ADMIN, SUPERADMIN | `{reason}` (3–500 belgi, majburiy) → ariza; `revoke` da `releasedBookings` |

Yangi maydon `employment` (`STAFF`, `FREELANCE`, operator emas — null): `GET /auth/me`, `/admin/users`, `/admin/team`.

| Status, `errorCode` | Qachon |
|---|---|
| 403 `OPERATOR_NOT_APPROVED` | Tasdiqlanmagan operator boshqa yo‘lda → `/operator/application` sahifasini oching |
| 403 `REMOTE_ACCESS_DENIED` | Arizasi tasdiqlangan, lekin telefon yoki planshetdan ruxsatsiz (BE-78): ariza sahifasi ham shu javobni oladi — «Tasdiqlandingiz, kompyuterdan kiring yoki admindan ruxsat so‘rang» |
| 403 | `/operator/application` ga shtatdagi operator |
| 409 `APPLICATION_CLOSED` | Ariza ko‘rib chiqilgan yoki qayta yuborilgan — ro‘yxatni yangilang |
| 409 `TIN_TAKEN` | Shu STIR bilan boshqa operator tasdiqlangan |
| 409 `ALREADY_VERIFIED` | Tasdiqlangan operator qayta yuboryapti |
| 409 `OFFER_NOT_ACCEPTED` | Oferta e’lon qilinmagan (ro‘yxat) yoki yangi versiyasi qabul qilinmagan (ariza) |
| 400 `FILE_REQUIRED`, `FILE_TYPE_INVALID`, `FILE_TOO_LARGE` | `details[file]` |
| 429 `RATE_LIMITED` | 24 soatda 10 tadan ko‘p ariza |

## Deploy

Migratsiya `1800000140080-be80-yatt-operator` (identity): `users.employment`, `users.freelance_ended_at`, `operator_application`, `operator-offer`
turi. Yangi env yo‘q. Tartib: identity, file, lead, keyin api-gateway.

**Orqaga qaytarish.** Eski identity-service `is_active` ni operator so‘rovida tekshirmaydi: tasdiqlanmagan YaTT operator oddiy operator bo‘lib ishlab
ketardi. YaTT ro‘yxati ishlatilgan bo‘lsa tartib shunday: identity-service ni **to‘xtating** (aks holda shu orada yangi operator ro‘yxatdan o‘tishi
yoki tasdig‘i qaytarilishi mumkin) → pastdagi so‘rov → eski image. Bloklanganlarni faqat yangi image qaytgandan keyin blokdan chiqaring.

```sql
UPDATE identity.users SET is_blocked = true, auth_version = auth_version + 1
 WHERE employment = 'FREELANCE' AND NOT is_active AND NOT is_blocked;
```

Migratsiyaning `down` i ham shu sababdan YaTT operator bor bazada to‘xtaydi (o‘chirilgan hisoblar hisobga olinmaydi).

## Qarorlar [taklif]

1. `employment` = `STAFF` / `FREELANCE`; boshqa rollarda API da null.
2. Tasdiq, rad va qaytarib olish — ADMIN va SUPERADMIN.
3. Bitta STIR — bitta tasdiqlangan operator; tekshiruvdagilarda faqat ogohlantirish (`sameTin`), birov begona STIR ni band qilib qo‘ymasin.
4. Tasdiqlangan operator ma’lumotini o‘zi almashtira olmaydi: admin tasdiqni qaytarib oladi, u qayta yuboradi.
5. Sessiya rad va qaytarib olishda yopilmaydi (yuqorida).
6. Tasdiqlanmagan operator arizani telefondan ham yuboradi. Tasdiqdan keyin telefondan ishlashga alohida ruxsat kerak (BE-78).
7. YaTT operator — SMS bilan kiradigan foydalanuvchi: admin unga parol bermaydi. `SMS_LOGIN=off` da ilgari ro‘yxatdan o‘tgani uchun parol
   tiklanadi va birinchi kirishda almashtiriladi (BE-140).
8. Superadmin rolini almashtirsa ariza yopiladi, hisob STAFF bo‘lib faollashadi. Yangi rol lid bilan ishlamasa (shtatdagi operatorda ham)
   bronlari navbatga qaytadi, holati «chiqdi» — tasdiq qaytarilgandagi o‘tish, lid tarixida `ROLE_CHANGED`: mijoz aytgan qayta
   qo‘ng‘iroq egasida qoladi va vaqtidan 15 daqiqa keyin boshqalarga beriladi. Lead-service javob bermasa rol baribir almashadi —
   shu rol bilan takror so‘rov bronlarni qaytaradi. Tasdiqlanmaganlar `GET /admin/team` da ko‘rinmaydi; ro‘yxatdan o‘tib ariza yubormagani faqat `GET /admin/users` da (`isActive: false`).
9. 24 soatda 10 ta ariza; almashtirilgan guvohnomalar tarix uchun saqlanadi.

## Ega uchun savollar

1. YaTT ni STIR (9 raqam) bilan aniqlash yetadimi? Guvohnomada STIR o‘rniga JShShIR (14 raqam) bo‘lsa, u ham kerakmi? Hozir faqat STIR.
2. Guvohnoma qancha saqlanadi (rad etilgan va o‘chirilganlarniki)? Hozir muddatsiz.
3. Yangi ariza haqida adminga, qaror haqida operatorga xabar (SMS yoki Telegram) kerakmi? Hozir yo‘q — sahifada ko‘rinadi.
4. Operator ofertasi matni (yurist).

## Testlar

- `test/be80-yatt-operator.integration.spec.ts` — gateway HTTP, identity va lead haqiqiy PostgreSQL da: TC1–TC4, mezonlar, parallel qarorlar, qayta
  yuborish, hujjat almashtirish, qaytarib olish, `SMS_LOGIN=off`, telefon, rol almashishi, migratsiya.
- `route-roles.spec.ts` — tasdiqlanmagan operatorga ochiq yo‘llar ro‘yxati; `private-file.service.spec.ts`; `operator-release.integration.spec.ts`.
