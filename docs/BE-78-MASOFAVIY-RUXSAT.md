# BE-78: operatorga masofadan ishlash ruxsati (DZ-11; TZ 6.4, TEL-10)

Admin ruxsat bergan operator telefon yoki planshetdan ishlaydi. Ruxsatsiz operator telefonda ish joyini ocholmaydi.
Ega qarori 2026-12-22 (13-savol): **qisman** — EQ-02 (telefoniya provayderi) ga bog‘liq bo‘lmagan qism shu kartada,
qo‘ng‘iroqni haqiqatda operator mobiliga ulash — EQ-02 dan keyin (pastda «EQ-02 dan keyin»).

## Qisqacha

| Nima | Qanday |
| --- | --- |
| Belgi | `identity.users.remote_allowed`, sukut — `false` (qabul 4). Migratsiya `1800000010780` |
| Kim yoqadi | Admin, superadmin: `PUT /api/v1/admin/operators/{id}/remote-access` `{ "allowed": true }` |
| Kimga | Faqat `OPERATOR_LEAD` [taklif]. Boshqa rolga — 400 |
| Ruxsatsiz telefondan kirish | Kirish (parol, SMS kod, 2FA, refresh) — 403 `REMOTE_ACCESS_DENIED`, sessiya ochilmaydi (TC1, TC5) |
| Ruxsatsiz telefondan so‘rov | Har yopiq yo‘lda — 403 `REMOTE_ACCESS_DENIED` (kompyuterda olingan token bilan ham) |
| Ruxsat olinsa | `auth_version` +1, refresh sessiyalar bekor — keyingi so‘rov 401 (TC3, TC6). Bronlar navbatga, holat «chiqdi» (TC7) |
| Mobil raqam yo‘q | Masofaviy operatorga «Keyingi lid» va «Qo‘ng‘iroq» — 409 `OPERATOR_MOBILE_MISSING` (TC4, ega-savollari 76) |
| YaTT operator | Tasdiqlanmagani arizasini telefondan ham yuboradi; tasdiqdan keyin shu qoida ([BE-80](BE-80-YATT-OPERATOR.md)) |
| Audit | `user.remote-access.update` (`from`, `to`, `sessionsEnded`, `ip`). Bir xil qiymat — yozuvsiz (TC2, TC8) |
| Mijoz raqami | Operator javoblarida faqat `phoneMasked` (`****4567`) — avvaldan shunday (BE-13, BE-15). To‘liq raqam operator API sida yo‘q (DZ-11 2-qaror). Istisno — telefoniyasiz vaqtincha rejim (BE-139): bron davomida `phone`, masofaviy operatorga ham [taklif] ([BE-15](BE-15-TELEFONIYA.md#vaqtincha-rejim-telefoniyasiz-toliq-raqam-be-139)) |

## Qurilma turi — mijoz yuboradi [taklif, BE-94 bilan mos]

So‘rov **masofaviy** deb hisoblanadi, agar:

1. `X-Client-Platform: mobile` sarlavhasi bo‘lsa (katta-kichik harf farqsiz) — **operator mobil ilovasi har so‘rovda,
   kirishda ham shu sarlavhani yuboradi**;
2. yoki User-Agent telefon/planshet brauzeriniki bo‘lsa (`iPhone`, `iPad`, `iPod`, `Android`, `Mobile`).

Sarlavha faqat «masofaviy» tomonga ishlaydi: telefon brauzeri `X-Client-Platform: web` yuborsa ham User-Agent bo‘yicha
masofaviy. `web` — kompyuter paneli (yuborish shart emas). iPadOS 13+ brauzeri o‘zini «Macintosh» deb ko‘rsatadi — uni
faqat ilova sarlavhasi qoplaydi.

Bu mijoz e’loni: atayin soxtalashtirilgan User-Agent ni server farqlay olmaydi. Qurilmani mustahkam bog‘lash («bitta
hisob — bitta qurilma», TEL-10) — BE-94.

Kod: `libs/common/src/dto/operator-remote-access.dto.ts` (`isRemoteClient`).

## API

### `GET /api/v1/admin/operators/{id}/remote-access` — admin, superadmin

```json
{ "operatorId": "41", "allowed": false, "mobileReady": false, "releasedBookings": 0 }
```

`mobileReady` — operatorga `MOBILE` telefon biriktirilgan (`PUT /admin/operators/{id}/phone`, BE-15). Ruxsat
berishdan oldin admin panelda ogohlantirish uchun: ruxsat bor, lekin mobil raqam yo‘q — operator lid ololmaydi.

### `PUT /api/v1/admin/operators/{id}/remote-access` — admin, superadmin

Tana `{ "allowed": true | false }`. Javob — yuqoridagi shakl; `releasedBookings` — navbatga qaytgan bronlar soni.

| Holat | Natija |
| --- | --- |
| `allowed` boolean emas | 400 |
| Foydalanuvchi operator emas | 400 «Masofadan ishlash ruxsati faqat operatorga beriladi» |
| Topilmadi | 404 |
| `true` | Belgi yoqiladi, auditda. Sessiyalarga tegilmaydi |
| `false` | Belgi o‘chadi, `auth_version` +1, refresh sessiyalar bekor, auditda; lead-service bronlarni qaytaradi |
| Bir xil qiymat | Audit yozilmaydi. `false` takror yuborilsa bronlarni qaytarish baribir chaqiriladi (xavfsiz) |

Bronlarni qaytarish — gateway dan lead-service ga alohida chaqiruv (`lead.queue.release-operator`). Lead-service javob
bermasa so‘rov xato bilan qaytadi; belgi esa allaqachon o‘chgan — admin `false` ni qayta yuboradi. Qayta yubormasa ham
bron 10 daqiqada o‘zi qaytadi (5-qoida).

### Operator yo‘llari

| Yo‘l | Yangi javob |
| --- | --- |
| Har yopiq yo‘l (telefondan, ruxsatsiz operator) | 403 `REMOTE_ACCESS_DENIED` |
| `POST /auth/login`, `/auth/otp/verify` (LOGIN), `/auth/2fa/*`, `/auth/refresh` (telefondan, ruxsatsiz) | 403 `REMOTE_ACCESS_DENIED` |
| `POST /operator/leads/next` (telefondan, `MOBILE` telefon yo‘q) | 409 `OPERATOR_MOBILE_MISSING` |
| `POST /operator/leads/{id}/call` (telefondan, `MOBILE` telefon yo‘q) | 409 `OPERATOR_MOBILE_MISSING` |

Tekshiruv tartibi: avval token (401), keyin ruxsat (403), keyin mobil raqam (409).

## Ruxsat olinganda bronlar (BE-13)

Lead-service `OperatorReleaseService` — bron muddati tugagandagi o‘tish (5-qoida), lekin darhol:

- yangi lid — egasiz `NEW`; urinishi bor — egasiz `CALLBACK`;
- mijoz aytgan qayta qo‘ng‘iroq — egasida `CALLBACK` qoladi (4-qoida: 15 daqiqadan keyin boshqalarga ham);
- qo‘shimcha tovar qatorlari olib tashlanadi (BE-45, muddat tugagandagidek);
- lid tarixida `field = release`, `reason = REMOTE_REVOKED`, kim olib qo‘ygani;
- operator holati — «chiqdi» (`OFFLINE`);
- **suhbat ketayotgan lid tegilmaydi** [taklif, BE-15 qoidasi bilan bir xil] — qo‘ng‘iroq tugagach muddati bilan qaytadi.

## [taklif] lar

1. Ruxsat faqat `OPERATOR_LEAD` ga tekshiriladi va beriladi. Nazoratchi, admin, moliya va boshqalar telefondan
   cheklanmaydi.
2. Qurilma turi mijozdan: `X-Client-Platform: mobile` yoki mobil User-Agent (yuqorida). BE-94 qurilma bog‘lashni qo‘shsa
   shu sarlavha nomi saqlanadi.
3. Ruxsat olinganda operatorning **hamma** sessiyalari tugaydi (kompyuterdagisi ham) — `auth_version` bitta. Operator
   kompyuterdan qayta kiradi. Faqat telefon sessiyasini tugatish uchun sessiyada qurilma turi saqlanishi kerak (BE-94).
4. Ruxsat olinganda suhbatdagi lid bronda qoladi (yuqorida).
5. Mijoz aytgan qayta qo‘ng‘iroq egasida qoladi (admin «bo‘shatish» bilan bir xil).
6. Rol almashsa ruxsat o‘chadi — yangi rolga eski ruxsat o‘tmaydi; operatorga qaytsa admin qayta beradi.
7. «Mobil raqam» — BE-15 dagi operator telefoni `MOBILE` turida. Ichki raqam (`EXTENSION`) biriktirilgan operator
   telefondan lid ololmaydi (ofisda ichki raqam bilan ishlaydi). Ikkalasini birga saqlash kerak bo‘lsa — EQ-02 dan keyin
   alohida maydon.
8. Ruxsatsiz telefondan kirish urinishi kirishlar jurnaliga (`login_attempt`) yozilmaydi — jurnal natijalari ro‘yxati
   (`SUCCESS`, `WRONG_PASSWORD`, …) o‘zgarmadi; rad etish faqat 403 bilan.

## EQ-02 dan keyin qoladigan ish

- Provayder adapteri (`apps/lead-service/src/telephony/telephony.provider.ts`) — qayta qo‘ng‘iroq ko‘prigi (T6
  «Qo‘ng‘iroq oqimlari» 3): avval operator mobiliga, u javob bergach mijozga. Kontrakt tayyor: operator telefoni `MOBILE`
  bo‘lsa `POST {URL}/calls` tanasida `operator: { kind: "MOBILE", value: "+998…" }` ketadi va qo‘ng‘iroq kanali
  `APP_BRIDGE` (BE-15). Masofaviy operatorda boshqa tur bo‘lishi mumkin emas — gateway 409 beradi.
- Haqiqiy provayderda TC: masofaviy operator «Qo‘ng‘iroq» → operator mobili jiringlaydi → mijoz; yozuv va natija BE-15
  dagidek.
- Ilova VoIP (`APP_VOIP` kanali) — rejada yo‘q.

## Frontend va mobil ilova uchun

- Operator mobil ilovasi **har so‘rovda** (kirish va refresh ham) `X-Client-Platform: mobile` yuborsin.
- `403` + `errorCode: REMOTE_ACCESS_DENIED` — «Telefondan ishlashga ruxsat yo‘q. Kompyuterdan kiring yoki adminga
  murojaat qiling» ekrani; tokenni o‘chirish shart emas (kompyuterda ishlaydi), lekin ilovada qayta urinish foydasiz.
- `401` — avvalgidek: kirish ekraniga (ruxsat olinganda shunday bo‘ladi).
- `409` + `OPERATOR_MOBILE_MISSING` — «Mobil raqamingiz biriktirilmagan — adminga murojaat qiling»; «Keyingi lid» tugmasi
  o‘chirilsin.
- Admin panel (xodim kartasi): «Masofadan ishlash» almashtirgichi — `GET/PUT /admin/operators/{id}/remote-access`;
  `mobileReady: false` va `allowed: true` bo‘lsa ogohlantirish «Mobil raqam biriktiring»; o‘chirishda tasdiq oynasi
  «Operator sessiyalari tugaydi, bronlari navbatga qaytadi»; javobdagi `releasedBookings` ni ko‘rsatish mumkin.
- Audit jurnalida yangi amal `user.remote-access.update` (`meta.from`, `meta.to`).

## Testlar

- `apps/identity-service/src/remote-access/remote-access.integration.spec.ts` (PostgreSQL) — TC1, TC2, TC3, TC5, TC6,
  TC8, qabul 1–4, ruxsatlar, rol almashishi.
- `apps/lead-service/src/operator-release.integration.spec.ts` (PostgreSQL) — TC7: bronlar navbatga, suhbatdagi lid,
  qo‘shimcha tovar, holat, takror chaqiruv.
- `apps/api-gateway/src/remote-access/remote-access.spec.ts` — 403 ning o‘tishi, TC4 (409), admin yo‘li (TC7).
- `libs/common/src/dto/operator-remote-access.dto.spec.ts` — qurilma turini aniqlash.
