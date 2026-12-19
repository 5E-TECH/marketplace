# Lid qabul: bir qurilmadan ko‘p ariza — tekshiruvga (BE-53; TZ LID-5)

Bir qurilmadan qisqa vaqtda ko‘p ariza kelsa, lid IP qoidasidagi (BE-12) kabi tekshiruvga tushadi:

- ariza yo‘qolmaydi — lid yoziladi, lekin operator navbatiga chiqmaydi;
- admin uni «Tekshiruvda» yorlig‘ida sababi bilan ko‘radi va qaror qiladi (`POST /admin/leads/review`).

Qurilma — mijoz brauzeri yuboradigan `deviceId`. Sahifa (landing) yoki sayt uni bir marta yaratib saqlaydi.

EQ-17 ga hali javob yo‘q. Shuning uchun chegara [taklif] sifatida IP qoidasi bilan bir xil olindi: **10 daqiqada 5 tadan
ortiq**, ya’ni 6-ariza tekshiruvga tushadi. Qiymat firibgarlik sozlamasida turadi. Ochiq savollar oxirida.

## API

### `POST /leads` va `POST /storefront/orders` — yangi ixtiyoriy maydon `deviceId`

| Holat | Natija |
| --- | --- |
| Yuborilmagan, `null`, `""` yoki faqat bo‘shliq | Xatosiz qabul qilinadi. Qurilma qoidasi qo‘llanmaydi (TC2), IP qoidasi ishlaydi |
| 8–64 belgi: lotin harfi, raqam, `-`, `_` | Qabul qilinadi. Chetidagi bo‘shliq kesiladi, lidga yoziladi (`lead.device_id`) |
| Boshqa har qanday qiymat (qisqa, uzun, bo‘shliq, nuqta, apostrof, son, massiv) | `400`, xabar maydon nomi bilan (pastda) |

Xato xabarlari:

- format noto‘g‘ri — `deviceId 8–64 belgidan iborat bo‘lishi kerak: lotin harfi, raqam, - yoki _`;
- satr emas — `deviceId satr bo‘lishi kerak`.

Mos keladigan namunalar: `crypto.randomUUID()` (`3f9c2b7e-8d41-4c6a-9e0f-52a1d7b4c3e8`) yoki barmoq izi kutubxonasining
`visitorId` si (`fp_9Kq2LmXo71ZtVb3c`). Yuqori chegara 64 — firibgarlik choralari jurnalidagi `target_id` sig‘imi.

Javob o‘zgarmaydi. Tekshiruvga tushgan ariza ham `201` va `{leadId, duplicate}` qaytaradi — IP qoidasi bilan bir xil.
Sayt buyurtmasida SMS so‘ralgan bo‘lsa ham `confirmMode: CALL` qaytadi: tekshiruvdagi arizaga SMS havola yuborilmaydi.

`POST /partner/leads` (sotuvchi API si, BE-43) da `deviceId` yo‘q. U sotuvchi serveridan keladi, qurilma qoidasi
qo‘llanmaydi (TC2).

### Admin: `GET /admin/leads` qatorida yangi maydonlar

| Maydon | Ma’nosi |
| --- | --- |
| `reviewReason` | `IP_RATE` — bir IP dan, `DEVICE_RATE` — bir qurilmadan ko‘p ariza; tekshiruvda bo‘lmasa — `null` |
| `deviceId` | Qurilma ID si; yuborilmagan bo‘lsa — `null` |

Ikkala maydon ham mavjud `ip` va `device` kabi **faqat adminga va faqat tekshiruvdagi arizada** to‘ldiriladi.
Nazoratchiga tekshiruvdagi ariza umuman ko‘rinmaydi (o‘zgarmagan).

Qaror — mavjud `POST /admin/leads/review` (`QUEUE` — navbatga, `SPAM` — yaroqsiz). Qoida qaysi bo‘lishidan qat’i
nazar bir xil ishlaydi:

- `QUEUE` — belgi o‘chadi, lid darhol navbatga tushadi;
- aloqa oynasi qarordan boshlanadi;
- ushlab turilgan «lid» postback va CAPI hodisalari endi yoziladi (TC3).

## Qoida

Ariza kelganda (sahifa formasi yoki sayt buyurtmasi), bir tranzaksiya ichida ikkita hisob olinadi:

- **IP** (BE-12, o‘zgarmagan): shu IP dan `spam_ip_window_minutes` ichidagi oldingi arizalar soni;
- **qurilma** (BE-53): shu `deviceId` dan `spam_device_window_minutes` ichidagi oldingi arizalar soni. `deviceId` yo‘q
  bo‘lsa, hisob olinmaydi.

Oldingi arizalar soni chegaraga (`spam_*_max_leads`) yetgan bo‘lsa, ariza tekshiruvga tushadi. Ya’ni sukutda 6-ariza
tekshiruvga tushadi. Hisobga hamma qatorlar kiradi:

- sahifa va sayt arizalari birga (bir qurilma — bitta hisob);
- dublikat (MERGED) qatorlar ham — IP qoidasidagidek.

Parallel arizalar uchun ikki qulf olinadi: IP qulfi va qurilma qulfi (advisory lock, `2105`). Tartib doim bir xil — IP,
qurilma, raqam + mahsulot — shuning uchun o‘zaro kutish (deadlock) bo‘lmaydi. Bir qurilmadan bir vaqtda 7 ta ariza
kelsa ham, aniq 5 tasi navbatga, 2 tasi tekshiruvga tushadi (testda tekshirilgan).

### IP va qurilma birga oshsa — sabab qanday yoziladi

`review_reason` — bitta qiymat. Qoida [taklif]:

| IP oshdi | Qurilma oshdi | `review_reason` | Lid tarixidagi izoh | Firibgarlik markazi (`SPAM_IP`) |
| --- | --- | --- | --- | --- |
| yo‘q | yo‘q | `null` | «Sotuvchi sahifasidan ariza» | — |
| ha | yo‘q | `IP_RATE` | «… — tekshiruvga: bir IP dan ko‘p ariza» | `ip:<ip>` hodisasi |
| yo‘q | ha | `DEVICE_RATE` | «… — tekshiruvga: bir qurilmadan ko‘p ariza» | `device:<deviceId>` hodisasi |
| ha | ha | `IP_RATE` | «… — tekshiruvga: bir IP dan ko‘p ariza va bir qurilmadan ko‘p ariza» | ikkala hodisa |

Nega ikkalasi oshganda `IP_RATE`:

- eski qoida ustun turadi — IP bo‘yicha ushlangan lid avvalgidek ko‘rinadi;
- BE-37 yuklama hisoboti `IP_RATE` ga tayanadi;
- qurilma ham oshgani yo‘qolmaydi: u lid tarixida va firibgarlik markazida alohida hodisa bo‘lib qoladi.

Qaror bitta (`QUEUE` yoki `SPAM`) va ikkala holatda bir xil ishlaydi, shuning uchun bitta sabab yetarli.

Sayt buyurtmasida izoh: «Saytdan buyurtma: … tasdiqlash — qo‘ng‘iroq. tekshiruvga: bir qurilmadan ko‘p ariza».

### Tekshiruvdagi ariza

IP qoidasi bilan bir xil:

- navbatga, nazoratchiga, statistikadagi «yaroqli» ga kirmaydi;
- sotuvchiga «lid» postback va Meta CAPI hodisasi qaror qilinmaguncha yuborilmaydi;
- sayt buyurtmasida SMS tasdiqlash yo‘q — operator qo‘ng‘iroq qiladi.

Qayta ochilgan lid (10-qoida) ham yangi ariza sababini oladi: tekshiruvdagi ariza qayta ochilgan lidni ham navbatdan
ushlab turadi.

### Firibgarlik markazi

| Nima | Qiymat |
| --- | --- |
| Qoida | `SPAM_IP` — yangi `FraudRule` emas (sababi pastda) |
| Sub’ekt | `device:<deviceId>`; bir qurilmaga bitta ochiq hodisa, takror arizada yangilanadi |
| Xulosa | «Bir qurilmadan 10 daqiqada 6 ta ariza» |
| `evidence` | `{match: 'DEVICE', deviceId, ip, windowMinutes, leadsInWindow, lastLeadId}` |
| Choralar tarixi | `REVIEW_HOLD`, `targetType: 'DEVICE'`, `target: <deviceId>` — birinchi marta |

Nega yangi `FraudRule` emas, `SPAM_IP`:

- FE-21 da bu bitta qoida: «Bir qurilma yoki IP dan ko‘p lid»;
- FE dagi qoida filtrida noma’lum qiymat chiqmaydi.

IP va qurilma hodisalarini `subjectKey` prefiksi (`ip:` yoki `device:`) yoki `evidence.match` bo‘yicha ajratish mumkin.

Admin qarori (`REVIEW_QUEUE`, `REVIEW_SPAM`) choralar tarixiga yoziladi. Dalilda endi `deviceId` va lid qaysi sabab bilan
ushlangani (`reviewReason`) ham bor.

Sayt buyurtmasi uchun firibgarlik hodisasi ochilmaydi. Bu IP qoidasidagi bilan bir xil (BE-34 dan beri shunday).

## Sozlama — nega firibgarlik sozlamasida (BE-65), BE-48 da emas

Karta «BE-48 sozlamalariga» deydi. Lekin BE-65 IP chegarasini (`spam_ip_max_leads`, `spam_ip_window_minutes`) firibgarlik
sozlamasiga ko‘chirgan va uni yagona manba qilgan. Bu sozlama `lead.fraud_setting` jadvalida turadi va
`GET/PUT /admin/settings/fraud` orqali boshqariladi. Lid qabuli ham shu yerdan o‘qiydi (`fraudRules(now)`).

Qurilma chegarasi IP chegarasi yonida turadi, chunki:

- ikkalasi bitta qoida — FE-21: «Bir qurilma yoki IP dan ko‘p lid»;
- bitta ekranda, bitta audit (`fraud.setting.update`) va bitta vaqt chizig‘i bilan ishlaydi;
- BE-48 lid qoidalarida IP kalitlari yo‘q — qurilmani u yerga qo‘yish ikki manbaga bo‘lib yuborardi.

| Kalit | Guruh | Birlik | Chegara | Sukut [taklif] | Qayerda ishlatiladi |
| --- | --- | --- | --- | --- | --- |
| `spam_device_max_leads` | `SPAM_IP` | ta | 1–1000 | 5 | Lid qabuli va sayt buyurtmasi: bir qurilmadan shuncha arizadan ortig‘i — tekshiruvga |
| `spam_device_window_minutes` | `SPAM_IP` | daqiqa | 1–1440 | 10 | ↑ oraliq |

Chegaralar IP kalitlari bilan bir xil. Endi `GET /admin/settings/fraud` 21 ta kalit qaytaradi (oldin 19 ta). Yangi
kalitlar `spam_ip_window_minutes` dan keyin keladi.

Qolgani BE-65 bilan bir xil:

- o‘zgartirish faqat superadmin, izoh majburiy;
- rejalashtirish va bekor qilish mumkin;
- 30 soniyalik kesh;
- baza javob bermasa — oxirgi o‘qilgan qiymat yoki kod sukuti.

Qiymat ariza paytida o‘qiladi.

## Qo‘shimcha: BE-65 «bir qurilma» detektori `device_id` bilan

Soatlik `SELF_ORDER` detektori (bir sotuvchiga bir qurilmadan 24 soatda 3 xil raqam) qurilmani endi shunday aniqlaydi:

- lidda `device_id` bo‘lsa — shu bo‘yicha. Mijozning IP si yoki brauzer satri o‘zgarsa ham bitta qurilma hisoblanadi;
- `device_id` bo‘lmasa — avvalgidek IP + User-Agent.

Hodisa formati o‘zgarmagan: `device:<sotuvchi>:<md5>`, `evidence.match = SAME_DEVICE`. ID bo‘yicha topilgan guruhda
dalilga `deviceId` qo‘shiladi.

Eski lidlar (ID siz) uchun xesh avvalgisi bilan bir xil. Shuning uchun ochiq va yopilgan hodisalar o‘z kalitini
saqlaydi, «Asossiz» dan keyin qayta ochilmaydi. Bir qurilmaning ID li va ID siz lidlari ikki guruhga bo‘linadi — bu
faqat o‘tish davrida, sahifa `deviceId` yubora boshlagunga qadar.

## Model — migratsiya `1800000010653-lead-device-id` (lead)

- `lead.lead.device_id VARCHAR(64) NULL` va qisman indeks `idx_lead_lead_device_created (device_id, created_at) WHERE
  device_id IS NOT NULL`. Bu IP qoidasidagi `idx_lead_lead_ip_created` ning juftligi. Qurilmasiz qatorlar indeksga
  kirmaydi.
- `chk_lead_lead_review_reason` — `('IP_RATE', 'DEVICE_RATE')`.
- `lead.fraud_setting` — 2 ta boshlang‘ich qator (`changed_by = null`, kod sukuti). Kalit qatori allaqachon bo‘lsa,
  qayta yozilmaydi.
- `down`:
  - `DEVICE_RATE` belgili lidlar `IP_RATE` ga o‘tadi — eski kod faqat shuni biladi, lid tekshiruvdan chiqib navbatga
    tushib ketmaydi;
  - cheklov qaytadi;
  - indeks, ustun va 2 ta sozlama qatori (o‘zgartirishlar tarixi bilan) o‘chadi.

Test bazada `run → revert → run` o‘tdi (`lead-device-rate.integration.spec.ts`, oxirgi test).

O‘z migratsiya ro‘yxati bilan ishlaydigan eski integratsiya speclariga yangi migratsiya qo‘shildi:

- `lead`, `lead-stats`, `lead-fraud`, `capi`, `variant-report` ro‘yxatlariga — `Lead` entity’da ustun bor;
- `lead-stats` dagi `undoLastMigration` zanjiriga +1;
- `operator-sale-bonus` migratsiya testi endi BE-51 migratsiyasini indeks bo‘yicha topadi.

Bu ro‘yxatlarda `fraud_setting` jadvali yo‘q. Shuning uchun seed `to_regclass` bilan himoyalangan: u yerda qator
yozilmaydi, kod sukuti ishlaydi.

## [taklif] qarorlar (EQ-17 javobi kutilmoqda)

1. **Chegara IP qoidasi bilan bir xil:** 10 daqiqada 5 tadan ortiq. Qiymat sozlamada, superadmin o‘zgartiradi.
2. **Ikkalasi oshsa sabab — `IP_RATE`.** Qurilma ham oshgani lid tarixida va firibgarlik markazida yoziladi (yuqorida).
3. **Sahifa va sayt arizalari bitta hisobda.** Bir qurilma — bir hisob, IP qoidasidagidek.
4. **`deviceId` formati:** 8–64 belgi, `[A-Za-z0-9_-]`. Bo‘sh qiymat — yuborilmagan. Noto‘g‘ri format — 400:
   - frontend xatosi testdayoq ko‘rinadi;
   - bot uchun bu ma’lumot foydasiz — u `deviceId` ni umuman yubormasligi mumkin, unda IP qoidasi qoladi.
5. **API lidlarida qurilma qoidasi yo‘q** (TC2) — sotuvchi serveridan keladi. API ning o‘z kalit limiti bor (SOT-6).
6. **Yangi `FraudRule` emas** — `SPAM_IP` ichida `device:` sub’ekti (FE-21 bilan bir xil bitta qoida).
7. **Tekshiruvdagi arizaga SMS yo‘q, postback va CAPI qarorgacha ushlanadi** — IP qoidasi bilan bir xil.

## Frontend uchun (FE repolarga yozilmadi)

Hozir na sotuvchi sahifasi, na sayt `deviceId` yuboradi. Ular yubora boshlamaguncha qoida faqat kod sifatida turadi,
amalda IP qoidasi ishlaydi. Taklif:

- brauzerda birinchi tashrifda `crypto.randomUUID()` yaratiladi va `localStorage` da saqlanadi (masalan
  `elchi.deviceId`);
- har `POST /leads` va `POST /storefront/orders` da `deviceId` sifatida yuboriladi;
- `localStorage` ishlamasa — maydon yuborilmaydi.

Barmoq izi (fingerprint) kerakmi — ochiq savol 3. U alohida ish: kutubxona, maxfiylik matni va rozilik.

`GET /admin/leads` da `reviewReason` va `deviceId` paydo bo‘ldi. FE-26 «Tekshiruvda» yorlig‘ida sababni ko‘rsatishi
mumkin:

- `IP_RATE` — «Bir IP dan ko‘p ariza»;
- `DEVICE_RATE` — «Bir qurilmadan ko‘p ariza».

FE-21 sozlama ekraniga 2 ta yangi kalit qo‘shiladi («Bir qurilmadan arizalar», «Oraliq»).

## Test serverda qo‘lda tekshirish

Yo‘llar `/api/v1` bilan. Sahifa kodi — ochiq sahifa (masalan `k7Qm2x`). Har arizada **telefon raqami boshqa** bo‘lsin,
aks holda dublikat qoidasi aralashadi. Tokenlar: superadmin (S), admin (A).

```bash
# bitta qurilma, har xil IP (X-Forwarded-For — trust-proxy sozlamasiga ko‘ra; bo‘lmasa turli tarmoqdan yuboring)
for i in 1 2 3 4 5 6; do
  curl -s -X POST "$API/api/v1/leads" -H 'Content-Type: application/json' \
    -H "X-Forwarded-For: 198.51.100.$i" \
    -d "{\"code\":\"k7Qm2x\",\"name\":\"Sinov $i\",\"phone\":\"+99890700000$i\",\"regionSoato\":\"1726\",
         \"districtSoato\":\"1726266\",\"addressLine\":\"Sinov ko‘chasi, $i-uy\",\"whereDeliver\":\"ADDRESS\",
         \"consentVersion\":\"2026-11-16\",\"deviceId\":\"be53-sinov-qurilma-0001\"}"
done
```

1. **TC1:**
   - 6 ta javob ham `201`;
   - `GET /admin/leads?tab=REVIEW` (A) da 6-lid chiqadi: `inReview: true`, `reviewReason: "DEVICE_RATE"`,
     `deviceId: "be53-sinov-qurilma-0001"`;
   - lid kartasi tarixida «… — tekshiruvga: bir qurilmadan ko‘p ariza»;
   - `GET /admin/fraud/incidents?rule=SPAM_IP` da `subjectKey: "device:be53-sinov-qurilma-0001"`, xulosa «Bir qurilmadan
     10 daqiqada 6 ta ariza».
2. **TC2:** shu buyruq `deviceId` siz (yoki `"deviceId": ""`) va har xil IP dan — 6 ta lid ham navbatda, `REVIEW` da
   yo‘q.
   - `POST /partner/leads` (API kalit bilan) da `deviceId` — `400` (maydon yo‘q, `forbidNonWhitelisted`); API lidlari
     qurilma qoidasiga tushmaydi.
3. **Format:** `"deviceId": "abc"` yoki `"deviceId": "bir ikki uch to‘rt"` — `400`, xabar `deviceId 8–64 belgidan …`.
4. **TC3:**
   - `POST /admin/leads/review` (A) `{leadIds: ["<6-lid>"], decision: "QUEUE", reason: "Oila a’zolari bitta telefondan"}`
     → `done: 1`;
   - lid «Ishda» yorlig‘ida, navbatda o‘rni bor, operator oladi;
   - `GET /admin/fraud/actions` da `REVIEW_QUEUE`, dalilda `reviewReason: "DEVICE_RATE"`.
5. **IP va qurilma birga:** 6 ta ariza bitta IP va bitta `deviceId` dan:
   - 6-lid `reviewReason: "IP_RATE"`;
   - tarixda «bir IP dan ko‘p ariza va bir qurilmadan ko‘p ariza»;
   - firibgarlik markazida ikkita `SPAM_IP` hodisasi (`ip:…` va `device:…`).
6. **Sozlama:**
   - `PUT /admin/settings/fraud/spam_device_max_leads` (S) `{value: 2, comment: "Sinov"}` → 3-ariza tekshiruvga tushadi;
   - `GET /admin/audit?entityType=FraudSetting&entityId=spam_device_max_leads` da yozuv bor;
   - oxirida qiymatni 5 ga qaytaring.
7. **Sayt buyurtmasi:** bitta `deviceId` bilan 5 ta sahifa arizasidan keyin `POST /storefront/orders` (`confirmMode:
   "SMS"`, shu `deviceId`):
   - javob `confirmMode: "CALL"`;
   - lid `REVIEW` da `DEVICE_RATE` bilan, SMS ketmaydi.

## Deploy tartibi

1. **lead-service migratsiyasi:** `node scripts/migrate.mjs run lead-service --dist` (yoki prod konteynerida
   `node dist/apps/lead-service/apps/lead-service/src/migrate.js run`). Eski lead-service yangi ustunga tegmaydi —
   migratsiya oldindan xavfsiz.
2. **lead-service** — qurilma qoidasi, sozlama kalitlari, admin ro‘yxati maydonlari, detektor.
3. **api-gateway** — `deviceId` maydoni:
   - eski gateway `deviceId` ni `400` bilan rad etadi (`forbidNonWhitelisted`) — shuning uchun FE faqat shundan keyin
     yubora boshlaydi;
   - yangi gateway eski lead-service bilan ham ishlaydi: maydon e’tiborsiz qoladi.
4. **Frontend** (sotuvchi sahifasi, sayt) — `deviceId` yuborish (alohida karta).

Yangi env yo‘q, yangi hodisa yo‘q. Orqaga qaytarish — `node scripts/migrate.mjs revert lead-service`: `DEVICE_RATE` lar
`IP_RATE` bo‘ladi, ya’ni tekshiruvda qoladi.

## Avtomatik testlar

- `apps/lead-service/src/lead-rules.spec.ts` — `leadDeviceId` (format), `deviceWindowStart`, `rateReview` (6-ariza,
  `deviceId` siz, ikkalasi → `IP_RATE`, sozlamadan chegara), `rateReviewNote`.
- `apps/lead-service/src/fraud-settings.spec.ts` — 21 kalit, qurilma kalitlari `SPAM_IP` guruhida, chegaralar (400 kalit
  nomi bilan), vaqt chizig‘idan qiymat.
- `apps/lead-service/src/lead-device-rate.integration.spec.ts` (PostgreSQL, 11 test):
  - boshlang‘ich sozlama;
  - TC1 — 6-ariza `DEVICE_RATE`, postback yo‘q, hodisa va `REVIEW_HOLD`, 7-ariza va boshqa qurilma;
  - oraliqdan eski arizalar sanalmaydi;
  - TC2 — `deviceId` siz, bo‘sh, noto‘g‘ri formatli va API lidi;
  - IP va qurilma birga;
  - chegara sozlamadan (2 ta / 30 daqiqa);
  - sayt buyurtmasi bitta hisobda va SMS o‘rniga qo‘ng‘iroq;
  - 7 ta parallel ariza — qulf;
  - TC3 — admin ro‘yxatida sabab va qurilma, `QUEUE` → navbat, postback, choralar dalilida sabab;
  - BE-65 detektori `device_id` bilan;
  - migratsiya cheklovi va `run → revert → run`.
- `apps/api-gateway/src/leads/lead-device-id.spec.ts` — `CreateLeadDto` va `SiteOrderDto` dagi `deviceId`:
  - ixtiyoriy, bo‘sh — yo‘q, kesish, 400 xabarlari;
  - Swagger;
  - RPC ga o‘tishi;
  - `AdminLeadListItemDto.reviewReason`.
- `apps/api-gateway/src/admin/admin-fraud-settings.http.spec.ts` — 21 kalit, `SPAM_IP` guruhi.

## Ochiq savollar (EQ-17, ega uchun)

1. Bir qurilma chegarasi — 10 daqiqada 5 tadan ortiq (IP bilan bir xil) to‘g‘rimi? Yoki qurilma aniqroq belgi bo‘lgani
   uchun qattiqroq (masalan 10 daqiqada 3 ta) yoki uzunroq oraliq (1 soat) kerakmi?
2. IP va qurilma ikkalasi oshsa, sabab `IP_RATE` qolsinmi? Yoki admin ekranida ikkala sabab ko‘rinsin (alohida
   ro‘yxat maydoni)?
3. `deviceId` qanday yaratiladi: oddiy tasodifiy ID (`localStorage`, maxfiylik matniga o‘zgarish shart emas) yoki
   barmoq izi kutubxonasi? Barmoq izi brauzer tozalansa ham saqlanadi, lekin maxfiylik va rozilik matni kerak.
4. Qurilma qora ro‘yxati (FE-45 dagi `DEVICE` turi) — alohida karta. Backend hozir faqat raqam bo‘yicha qora ro‘yxatni
   biladi. Bu karta qurilma ID sini yig‘a boshlaydi, ro‘yxat keyin shu ustundan foydalanishi mumkin.
5. Sayt buyurtmasi bo‘yicha firibgarlik markazida hodisa ochilsinmi? Hozir IP qoidasidagidek faqat lid tekshiruvga
   tushadi.
6. BE-65 «bir qurilma» detektori `deviceId` bor lidlarda shu ID dan foydalanadi (yuqorida). Bu ega uchun ma’qulmi yoki
   IP + brauzer bilan ham alohida tekshirilsinmi?
