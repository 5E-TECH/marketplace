# Firibgarlik markazi davomi: chegaralar sozlamasi va avtomatik tekshiruvlar (BE-65; TZ 7-bo‘lim, 6.10 ADM-4)

TZ 7-bo‘lim chegaralari (yaroqli lid < 60%, tasdiq < 25%, kamida 50 lid va boshqalar) endi kodda qotib turmaydi. Ular
`lead.fraud_setting` jadvalida saqlanadi: kalit, qiymat, kuchga kirish vaqti, kim va izoh. Naqsh BE-48 va BE-27 bilan
bir xil. Superadmin qiymatni o‘zgartiradi, har o‘zgarish auditga yoziladi.

Kod qiymatlari (`DEFAULT_FRAUD_RULES` — `apps/lead-service/src/fraud-settings.ts`) sukut bo‘lib qoladi: migratsiya
ularni boshlang‘ich qator sifatida yozadi, qator bo‘lmasa kod qiymati olinadi. Shartnoma — FE-21 taklifi
(Marketplace-FrontEnd `docs/api-taklif/fe-21-sozlamalar.md`); farqlar pastda keltirilgan.

Yangi avtomatik tekshiruvlar:

- soxta tasdiq — operatorning rad foizi;
- bir manzil;
- bir qurilma;
- 30 kundan ortiq ushlangan haq.

Shuningdek, sotuvchi o‘z sifatini `GET /affiliate/quality` da ko‘radi.

EQ-17 ga ega hali javob bermagan. Shuning uchun biznes qoidalari [taklif] sifatida yozildi: Uzum Market’ga o‘xshash,
ehtiyotkor variant tanlandi. Hamma raqam sozlamada; ochiq savollar oxirida.

## API

| Yo‘l | Kim | Nima |
| --- | --- | --- |
| `GET /admin/settings/fraud` | admin, superadmin | 19 kalit (pastdagi jadval), maydonlari quyida |
| `PUT /admin/settings/fraud/{key}` | superadmin | `{value, effectiveFrom?, comment}` → `{key, before, after, effectiveFrom, laterScheduled}` |
| `POST /admin/settings/fraud/{key}/cancel` | superadmin | `{effectiveFrom, comment}` — hali kuchga kirmagan qiymatni bekor qilish → bekor qilingan qiymat + `key`, `restoredValue` |
| `GET /affiliate/quality` | sotuvchi | O‘z sifati: yaroqli %, tasdiq %, ogohlantirishlar va oxirgi choralar (pastda) |

`GET /admin/settings/fraud` dagi har kalit maydonlari:

- `value` — hozir amaldagi;
- `current`;
- `scheduled` — eng yaqini birinchi;
- `history` — ≤ 20;
- `group` — `QUALITY`, `SELF_ORDER`, `FEE_HOLD`, `SPAM_IP`, `BLACKLIST`, `FAKE_CONFIRM`;
- `unit` — `PERCENT`, `COUNT`, `DAYS`, `HOURS`, `MINUTES`, `FLAG`;
- `min`, `max`, `defaultValue`.

`ValueDto` maydonlari: `value`, `effectiveFrom`, `changedBy` (`user:<id>`; boshlang‘ich qatorda `null`), `changedByName`,
`comment`, `createdAt`.

Ruxsatlar: admin `PUT` yoki `cancel` yuborsa — 403, boshqa rollar `GET` da ham 403. `affiliate/quality` — faqat sotuvchi.

Kiritish qoidalari:

- `effectiveFrom` berilmasa — hozirdan kuchga kiradi. Faqat sana (`2027-01-15`) berilsa — Toshkent kuni boshidan.
  O‘tmishdagi vaqt — 400.
- `comment` majburiy, 3–500 belgi (BE-27, BE-48 bilan bir xil). Bir kalitga bir vaqtga ikkinchi qiymat — 409.
- `value` butun son va kalit chegarasida bo‘lishi kerak, aks holda 400. Xabar kalit nomi bilan boshlanadi,
  `details[].field` — kalit. Masalan: `quality_min_valid_percent 0–100 % oralig‘ida butun son bo‘lishi kerak (yuborildi: 101)`.
  Noma’lum kalit — 400.

Audit `GET /admin/audit?entityType=FraudSetting&entityId=<kalit>` da:

- `fraud.setting.update` — `meta {before, after, effectiveFrom, comment, ip}`;
- `fraud.setting.cancel` — `before` = bekor qilingan qiymat, `after` = o‘sha vaqtda endi amal qiladigan qiymat;
- kim — `actorId`/`actorName`, qachon — `createdAt`.

## Kalitlar va chegaralar

Birinchi 9 kalit — FE-21 ekranidagilar. Qolgan 10 tasi — BE-65 detektorlari, ular uchun FE da hali qator yo‘q (ochiq
savol 8). Chegaralar [taklif] — TZ da yo‘q.

| Kalit | Guruh | Birlik | Chegara | Sukut | Qayerda ishlatiladi |
| --- | --- | --- | --- | --- | --- |
| `quality_min_valid_percent` | QUALITY | % | 0–100 | 60 | Sifat tekshiruvi, sotuvchilar ro‘yxati, segmentlar, `affiliate/measures/overview`, `affiliate/quality` |
| `quality_min_confirm_percent` | QUALITY | % | 0–100 | 25 | ↑ |
| `quality_min_leads` | QUALITY | ta | 1–10 000 | 50 | ↑ |
| `quality_window_days` | QUALITY | kun | 1–90 | 7 | Sifat tekshiruvi davri, `affiliate/quality` davri |
| `check_interval_hours` | QUALITY | soat | 1–24 | 1 | Avtomatik tekshiruv oralig‘i |
| `fee_hold_max_days` | FEE_HOLD | kun | 1–365 | 30 | Ushlangan haq muddati |
| `spam_ip_max_leads` | SPAM_IP | ta | 1–1000 | 5 | Lid qabuli: bir IP dan arizalar (landing va sayt buyurtmasi) |
| `spam_ip_window_minutes` | SPAM_IP | daqiqa | 1–1440 | 10 | ↑ oraliq |
| `blacklist_rejections` | BLACKLIST | marta | 1–20 | 2 | Qora ro‘yxat: lid qabuli, sayt buyurtmasi, ro‘yxat va chiqarish, lid kartasi |
| `self_order_lookback_hours` | SELF_ORDER | soat | 1–168 | 24 | «Sotuvchining o‘z raqami» tekshiruvi ko‘radigan lidlar |
| `same_address_min_leads` | SELF_ORDER | ta | 2–100 | 3 | Bir manzil: kamida shuncha xil raqam |
| `same_address_window_days` | SELF_ORDER | kun | 1–90 | 7 | ↑ davr |
| `same_device_min_leads` | SELF_ORDER | ta | 2–100 | 3 | Bir qurilma: kamida shuncha xil raqam |
| `same_device_window_hours` | SELF_ORDER | soat | 1–720 | 24 | ↑ davr |
| `fee_hold_auto_release` | FEE_HOLD | 0/1 | 0–1 | 0 | 1 — muddati o‘tgan haq avtomatik qo‘yib yuboriladi; 0 — faqat eslatma |
| `fake_confirm_window_days` | FAKE_CONFIRM | kun | 1–90 | 30 | Soxta tasdiq davri |
| `fake_confirm_min_orders` | FAKE_CONFIRM | ta | 1–10 000 | 20 | Operatorda va qolganlarda kamida shuncha buyurtma |
| `fake_confirm_ratio_percent` | FAKE_CONFIRM | % | 100–1000 | 150 | Rad foizi o‘rtachaning kamida shuncha foizi |
| `fake_confirm_min_gap_points` | FAKE_CONFIRM | punkt | 0–100 | 10 | va o‘rtachadan kamida shuncha punkt yuqori |

## Qachon kuchga kiradi (TC2)

- Qiymat — `at` paytigacha kuchga kirgan eng so‘nggi qator.
  - Har servis nusxasi 30 soniya keshlaydi; o‘zgartirilgan nusxada yangi qiymat darhol ko‘rinadi.
  - Rejalashtirilgan qiymat keshni kutmaydi — o‘z vaqtida kuchga kiradi.
  - Baza vaqtincha javob bermasa, oxirgi o‘qilgan qiymat ishlatiladi; birinchi o‘qishda ham xato bo‘lsa — kod sukuti.
    Lid qabuli sozlama jadvali tufayli to‘xtamaydi.
- Detektorlar qiymatni tekshiruv paytida oladi, lid qabuli — ariza paytida.
- Ochiq hodisalar va qo‘llangan choralar o‘zgarmaydi: yangi chegara keyingi tekshiruvdan qo‘llanadi.
- Hodisa dalilida (`evidence.thresholds`) o‘sha tekshiruvdagi chegaralar saqlanadi — keyin chegara o‘zgarsa ham qaysi
  qiymat bilan topilgani ko‘rinadi.

## Avtomatik tekshiruvlar

Cron har soatda ishlaydi va faqat bitta nusxada — yetakchi qulfi `lead-fraud-detect`.

- Oxirgi ishga tushish `lead.fraud_check_run` jadvalida saqlanadi.
- Oxirgi tekshiruvdan `check_interval_hours` (−5 daqiqa farq) o‘tmagan bo‘lsa, shu soat o‘tkazib yuboriladi. Bu farq
  cron bir necha soniya kech urganda oraliq butun soatga cho‘zilib ketmasligi uchun.
- Har tekshiruv hamma detektorni bir paytdagi qoidalar bilan yurgizadi.

Har qoida bo‘yicha bitta sub’ektga bitta ochiq hodisa bo‘ladi (`upsertOpen`). Takror topilsa, o‘sha hodisa yangilanadi.
Yopilgan (qaror yoki «Asossiz») hodisadan keyin davr yopilgan vaqtdan boshlanadi — eski lidlar qayta sanalmaydi.

| Tekshiruv | Qoida (`rule`) | Sub’ekt | Shart | Taklif qilinadigan chora |
| --- | --- | --- | --- | --- |
| Sifatsiz trafik (BE-35, endi sozlamadan) | `QUALITY` | sahifa | `quality_*` | Ogohlantirish, ogohlantirilgan sahifaga — to‘xtatish |
| Sotuvchining o‘z raqami (BE-35) | `SELF_ORDER` | lid | `self_order_lookback_hours` | Haqni ushlash |
| **Bir manzil** [taklif] | `SELF_ORDER`, `evidence.match = SAME_ADDRESS` | `address:<sotuvchi>:<md5>` | Bir sotuvchidan `same_address_window_days` ichida bir manzilga kamida `same_address_min_leads` xil raqam | Ogohlantirish (WARN) |
| **Bir qurilma** [taklif] | `SELF_ORDER`, `evidence.match = SAME_DEVICE` | `device:<sotuvchi>:<md5>` | Bir sotuvchining landingidan `same_device_window_hours` ichida bir IP va brauzerdan (User-Agent) kamida `same_device_min_leads` xil raqam | Ogohlantirish (WARN) |
| **Soxta tasdiq** [taklif] (TC1) | `FAKE_CONFIRM` | `operator:<id>` | Pastda | Bonusni qaytarish (REVOKE_BONUS) |
| **Ushlangan haq muddati** (TC3) | — | ushlash | `fee_hold_max_days` | Pastda |

**Bir manzil:**

- Manzil solishtirishdan oldin normallashtiriladi: kichik harf, bo‘shliq, tinish belgilari, o‘zbekcha apostroflar va
  qo‘shtirnoqlar olib tashlanadi. Tuman (`district_soato`) ham hisobga olinadi.
  - Masalan, «Chilonzor 9-kvartal, 12-uy» va «CHILONZOR 9 KVARTAL 12 UY» — bitta manzil.
- Markazdan olib ketish (`where_deliver = CENTER`) va 5 belgidan qisqa manzil sanalmaydi.
- Dalilda (`evidence`) quyidagilar bor: tuman, manzil, raqamlar va lidlar soni, lid ID lari (≤ 20), birinchi va oxirgi
  vaqt, chegaralar. Raqamlarning o‘zi yozilmaydi.

**Bir qurilma:** lidda qurilma ID si yo‘q, shuning uchun qurilma deganda IP + User-Agent tushuniladi. API orqali kelgan
lidlarda IP sotuvchi serverniki, shuning uchun ular sanalmaydi.

**Soxta tasdiq** (TZ 7: operator bonus uchun soxta tasdiqlaydi — rad foizi «o‘rtachadan ancha yuqori»):

- Qaysi buyurtmalar sanaladi: `fake_confirm_window_days` ichida operator qo‘ng‘iroqda tasdiqlagan va natijasi ma’lum
  bo‘lgan (yetkazildi yoki mijoz olmadi) buyurtmalar. SMS tasdig‘i sanalmaydi.
- O‘rtacha — **qolgan operatorlarniki**: platforma jami minus shu operator.
- Hodisa ochiladi, agar:
  - operatorda ham, qolganlarda ham kamida `fake_confirm_min_orders` buyurtma bo‘lsa;
  - rad foizi o‘rtachaning kamida `fake_confirm_ratio_percent` foizi bo‘lsa;
  - rad foizi o‘rtachadan kamida `fake_confirm_min_gap_points` punkt yuqori bo‘lsa.
- Masalan: 20 buyurtmadan 10 tasi rad (50%), qolganlarda o‘rtacha 23% — hodisa ochiladi.
- Dalilda: davr, buyurtmalar, rad etilganlar, yetkazilganlar, rad foizi, o‘rtacha, qolganlar buyurtmasi, chegaralar.
- Operator bonusi (14-qoida) hali hisoblanmaydi. Admin «Bonusni qaytarish» qarorini qabul qilsa, u choralar tarixiga
  yoziladi (BE-35 bilan bir xil).

Bir manzil va bir qurilma hodisalari yangi `FraudRule` emas — `SELF_ORDER` va `evidence.match`. Sabablari:

- FE dagi qoida filtrida noma’lum qiymat chiqmaydi;
- `fraud_incident` dagi CHECK cheklovi o‘zgarmaydi.

Ro‘yxatda ularni `subjectKey` prefiksi (`address:`, `device:`) yoki `evidence.match` bo‘yicha ajratish mumkin.

## Ushlangan haq 30 kun (TC3)

Haq faol ushlangan deb hisoblanadi, agar:

- lidning oxirgi chorasi HOLD_FEE bo‘lsa;
- undan keyin qo‘yib yuborilmagan yoki qayta ushlanmagan bo‘lsa;
- sotuvchi bloklanmagan bo‘lsa.

Faol ushlash `fee_hold_max_days` dan eski bo‘lsa, har soatlik tekshiruvda topiladi. Har ushlash
(`fraud_action` qatori) faqat bir marta qayta ishlanadi (`lead.fraud_hold_overdue`, bir tekshiruvda 100 tagacha).

- **Sukut** (`fee_hold_auto_release = 0`), dizayndagi «o‘zi qaytmaydi — admin qaror qiladi»:
  - haq ushlangan qoladi;
  - `fraud.fee.overdue` (`REMIND`) hodisasi chiqadi va har faol admin va superadminga panel xabari boradi: «N ta lid
    bo‘yicha sotuvchi haqi 30 kundan ortiq ushlab turilibdi — qaror kerak», lid raqamlari bilan.
- **`fee_hold_auto_release = 1`**:
  - tizim haqni qo‘yib yuboradi: choralar tarixida RELEASE_FEE yoziladi, `actorId: null`, sabab «Haq N kun ushlab
    turildi (ko‘pi bilan M kun) — avtomatik qo‘yib yuborildi», dalil `{auto, holdActionId, heldAt, days, maxDays}`;
  - moliyaga `fraud.fee.release` ketadi, sotuvchi buni `affiliate/measures` tarixida ko‘radi;
  - adminga `RELEASED` xabari boradi;
  - hodisa ochiq qoladi, keyingi qaror adminda;
  - hodisasi yo‘q ushlash (eski ma’lumot) avtomatik qo‘yib yuborilmaydi — faqat eslatma.

Hodisa formati — `docs/EVENTS.md`, `fraud.fee.overdue`.

## `GET /affiliate/quality` (TC4)

Sotuvchining hamma sahifalari bo‘yicha. Ta’rif sifat tekshiruvi bilan bir xil:

- faqat natijasi bor lidlar, tekshiruvdagilar kirmaydi;
- yaroqli = lid − yaroqsiz − dublikat (BE-141 «Takror» ham dublikat ichida, dalilda `repeat` alohida);
- tasdiq yaroqlidan hisoblanadi.

| Maydon | Ma’nosi |
| --- | --- |
| `from`, `to` | Davr (`quality_window_days`) |
| `rules` | `{windowDays, minLeads, validPercent, confirmPercent}` — amaldagi chegaralar |
| `leads`, `validLeads`, `confirmed` | Soni |
| `validRate`, `confirmRate` | %, butun |
| `quality` | `NOT_RATED` — lid `minLeads` dan kam; `LOW` — chegaradan past; `OK` |
| `warnings` | `{total, inPeriod, lastAt}` — ogohlantirishlar (WARN choralari) |
| `sanction` | Joriy jazo (`affiliate/measures/overview` bilan bir xil) yoki null |
| `heldFees` | `{count, amount}` — faol ushlangan haqlar |
| `measures`, `measuresTotal` | Oxirgi 10 chora (`GET /affiliate/measures` qatorlari: chora, sahifa kodi, lid ID si, sabab, vaqt) |

Sotuvchi ID si faqat tokendan olinadi, har so‘rovda `affiliate_id = $1`. Javobda mijoz raqami, ismi, manzili, dalil
va admin ID si yo‘q. Sahifalar bo‘yicha tafsilot BE-66 `GET /affiliate/measures/overview` da — qayta yozilmadi.

## Model — migratsiya `1800000010650-fraud-setting` (lead)

- `lead.fraud_setting` — `lead_rule_setting` bilan bir xil:
  - ustunlar: `key`, `value`, `effective_from`, `changed_by`, `comment` (majburiy), `created_at`, `cancelled_at`,
    `cancelled_by`, `cancel_comment`;
  - bir kalitga bir vaqtga bitta amaldagi qator — `uq_lead_fraud_setting_active`;
  - bekor qilingan qator o‘chmaydi;
  - migratsiya 19 boshlang‘ich qator yozadi (kod sukuti).
- `lead.fraud_check_run (job, last_run_at)` — tekshiruv oralig‘i uchun.
- `lead.fraud_hold_overdue`:
  - ustunlar: `hold_action_id` (PK, `fraud_action` ga FK), `lead_id`, `affiliate_id`, `incident_id`, `held_at`,
    `max_days`, `mode` (`REMIND`/`RELEASED`), `created_at`;
  - har muddati o‘tgan ushlash bir marta yoziladi.
- `idx_lead_fraud_action_hold` — HOLD_FEE qatorlari bo‘yicha qisman indeks.

`down` hammasini o‘chiradi. Test bazada `run → revert → run` va `check` o‘tdi.

## [taklif] qarorlar (EQ-17 javobi kutilmoqda)

1. **Izoh majburiy** (BE-27, BE-48 va ADM-6 audit talabi). FE-21 dizaynida u ixtiyoriy — farq quyida.
2. **Sukut qiymatlari — TZ 7 va eski kod.** Xulq migratsiyadan keyin o‘zgarmaydi; yangi detektorlar ehtiyotkor
   chegaralar bilan qo‘shiladi.
3. **Ushlangan haq muddati o‘tsa — sukutda faqat eslatma**, avtomatik qo‘yib yuborish — sozlama bilan (dizayn: «o‘zi
   qaytmaydi»).
4. **Yangi detektorlar pul chorasini o‘zi qo‘llamaydi:**
   - bir manzil va bir qurilmada — faqat ogohlantirish taklifi;
   - soxta tasdiqda — bonusni qaytarish taklifi;
   - qarorni admin qabul qiladi (Uzum’dagidek — avval tekshiruv, keyin jazo).
5. **Soxta tasdiq** — operator qolgan operatorlar o‘rtachasi bilan solishtiriladi: kamida 20 buyurtma, 1,5 baravar va
   +10 punkt, 30 kun.
6. **Bir qurilma = IP + User-Agent**, faqat landing lidlari; bir manzil — normallashtirilgan manzil + tuman,
   markazdan olish kirmaydi.
7. **`spam_ip_*` va `blacklist_rejections` — yagona manba shu sozlama.** BE-48 lid qoidalarida bu kalitlar yo‘q.
8. **`check_interval_hours`** — cron har soatda turadi, oraliq sozlama bilan kattalashtiriladi (1 soatdan kam
   bo‘lmaydi).

## FE-21 taklifidan farqlar

- `comment` majburiy (3–500). Izohsiz `PUT` yoki `cancel` — 400 `details[].field = comment`. FE oynasida izoh maydoni
  majburiy bo‘lishi kerak — yoki ega ixtiyoriy deb javob bersa, backend o‘zgartiriladi (savol 1).
- `GET` javobida FE-21 dagi maydonlarga qo‘shimcha `value`, `group`, `unit`, `min`, `max`, `defaultValue` bor. FE
  chegaralarni ekranda qotirmasdan shulardan olishi mumkin.
- 9 emas, 19 kalit. Qo‘shimcha 10 tasi — yangi detektorlar, FE ularni hozircha ko‘rsatmasa ham bo‘ladi.
- `PUT` javobidagi `before` — `number` (hech qachon `null` emas: qator bo‘lmasa kod sukuti).
- `cancel` javobi `FraudSettingValueDto` ga `key` va `restoredValue` qo‘shilgan holda qaytadi.
- Atomar ko‘p kalitli `PUT` yo‘q — FE-21 dagidek har kalitga ketma-ket `PUT` (BE-48 bilan bir xil).

## Test serverda qo‘lda tekshirish

Tokenlar: superadmin (S), admin (A), sotuvchi (F). Yo‘llar `/api/v1` bilan.

1. `GET /admin/settings/fraud` (A) — 200, 19 kalit, qiymatlar jadvaldagi sukut, `current.changedBy = null`.
   Shu yo‘l sotuvchi tokeni bilan — 403.
2. `PUT /admin/settings/fraud/quality_min_leads` (A) `{value: 10, comment: "Sinov"}` — 403.
3. Shu so‘rov (S) bilan — 200, `before: 50, after: 10`.
   - `GET /admin/audit?entityType=FraudSetting&entityId=quality_min_leads` — yozuv bor: kim, eski, yangi, izoh, IP.
4. `PUT .../quality_min_valid_percent` (S) `{value: 101, comment: "Sinov"}` — 400, xabar
   `quality_min_valid_percent 0–100 % …`, `details[0].field = quality_min_valid_percent`. Izohsiz — 400 `comment`.
5. Rejalashtirish:
   1. `PUT .../fee_hold_max_days` (S) `{value: 14, effectiveFrom: "<ertangi sana>", comment: "Sinov"}` — 200.
      `GET` da `value: 30`, `scheduled[0].value: 14`.
   2. `POST .../fee_hold_max_days/cancel` (S) `{effectiveFrom: "<javobdagi effectiveFrom>", comment: "Bekor"}` — 200,
      `restoredValue: 30`. Takror bekor qilish — 404.
6. TC2:
   1. Sotuvchining faol sahifasida ~10 natijali lid bo‘lsin, yaroqlisi 60% dan kam.
   2. 3-qadamdan keyin (`quality_min_leads = 10`) keyingi soatlik tekshiruvni kuting.
   3. Firibgarlik markazida QUALITY hodisasi paydo bo‘ladi, dalilda `thresholds.minLeads: 10`.
   4. Oxirida qiymatni 50 ga qaytaring.
7. Bir manzil va bir qurilma:
   1. Bitta sahifa landingidan, bitta telefon yoki brauzerdan, bir manzilga (yozilishi biroz farqli) 3 xil raqam bilan
      buyurtma bering.
   2. Keyingi tekshiruvdan keyin `GET /admin/fraud/incidents?rule=SELF_ORDER` da ikki hodisa chiqadi: `subjectKey`
      `address:…` va `device:…`, `evidence.match` = `SAME_ADDRESS`, `SAME_DEVICE`, taklif — WARN.
   3. «Asossiz» bilan yoping — keyingi tekshiruvda qayta ochilmaydi.
8. TC3:
   1. `fee_hold_max_days = 1` qo‘ying.
   2. Biror SELF_ORDER hodisasida «Haqni ushlash» qarorini bering.
   3. Ertasi kungi tekshiruvdan keyin admin va superadmin panelida «Ushlangan haq muddati o‘tdi» xabari chiqadi;
      haq ushlangan qoladi.
   4. `fee_hold_auto_release = 1` bilan takrorlang: choralar tarixida tizim RELEASE_FEE yozadi (admin yo‘q), moliyada
      haq `RELEASED`, sotuvchi tarixida ko‘rinadi.
   5. Oxirida ikkala qiymatni qaytaring.
9. TC4: `GET /affiliate/quality` (F):
   - sotuvchining o‘z soni va foizlari, `rules` amaldagi chegaralar bilan;
   - mijoz raqami yoki ismi yo‘q;
   - boshqa sotuvchi tokeni bilan — o‘sha sotuvchining raqamlari;
   - admin tokeni bilan — 403.
10. TC1 (operator ma’lumoti yetarli bo‘lsa): 30 kunda bir operator tasdiqlaganlarning rad foizi qolganlardan ~2 baravar
    yuqori bo‘lsa, FAKE_CONFIRM hodisasi chiqadi, taklif — REVOKE_BONUS.

## Deploy tartibi

1. **lead-service migratsiyasi:** `node scripts/migrate.mjs run lead-service --dist` (yoki prod konteynerida
   `node dist/apps/lead-service/apps/lead-service/src/migrate.js run`). Eski lead-service yangi jadvallarga tegmaydi —
   migratsiya oldindan xavfsiz.
2. **notification-service** — yangi `fraud.fee.overdue` qabul qiluvchisi. U lead-service dan oldin chiqishi kerak:
   yangi lead-service birinchi tekshiruvdayoq 30 kundan eski hamma faol ushlash bo‘yicha eslatma yuboradi (bir
   tekshiruvda 100 tagacha).
3. **lead-service** — sozlama RPC, detektorlar, `affiliate/quality` RPC.
4. **api-gateway** — yangi yo‘llar (eski lead-service bilan RPC javobsiz qoladi, shuning uchun oxirida).

Yangi env yo‘q. Hodisalar `LEAD_OUTBOX_RELAY=on` bo‘lganda ketadi (BE-35 dan beri shunday).

## Avtomatik testlar

- `apps/lead-service/src/fraud-settings.spec.ts` — kalitlar, sukut, chegara tekshiruvi, vaqt chizig‘i.
- `apps/lead-service/src/fraud-settings.integration.spec.ts` (PostgreSQL):
  - sozlama ro‘yxati, o‘zgartirish, rejalashtirish, bekor qilish, 400, 409, 404;
  - TC2 — chegara va tekshiruv oralig‘i;
  - TC1 — FAKE_CONFIRM, qaror, sozlamadan chegara;
  - bir manzil, bir qurilma;
  - TC3 — eslatma va avtomatik qo‘yib yuborish;
  - lid qabulida bir IP va qora ro‘yxat sozlamadan;
  - TC4 — `quality` faqat o‘z ma’lumoti.
- `apps/api-gateway/src/admin/admin-fraud-settings.http.spec.ts` — HTTP: rollar, 400 `details[].field`, audit,
  rejalashtirish va bekor qilish.
- `apps/api-gateway/src/leads/affiliate-quality.controller.spec.ts`; `apps/api-gateway/src/auth/route-roles.spec.ts`
  (BE-65 yo‘llari va snapshot).
- `apps/notification-service/src/lead-messages.spec.ts`, `lead-messages.controller.spec.ts` — `fraud.fee.overdue`.

## Ochiq savollar (EQ-17, ega uchun)

1. Sozlama o‘zgartirishda izoh majburiymi? (Hozir majburiy — BE-27/BE-48 kabi; FE-21 dizaynida ixtiyoriy.)
2. 30 kundan ortiq ushlangan haq: faqat adminga eslatmami (sukut) yoki avtomatik qo‘yib yuborilsinmi? Yoki avtomatik
   bekor qilinsinmi?
3. Soxta tasdiq chegaralari (30 kun, kamida 20 buyurtma, o‘rtachadan 1,5 baravar va +10 punkt) to‘g‘rimi?
   Solishtirish qolgan operatorlar o‘rtachasi bilanmi yoki jamoa yoki viloyat bo‘yicha? Operator bonusi hisoblanmaguncha
   «Bonusni qaytarish» faqat yozib qo‘yiladi.
4. Bir manzil va bir qurilma — 3 xil raqam / 7 kun va 3 xil raqam / 24 soat yetarlimi? Taklif faqat ogohlantirish —
   yoki haqni ushlash ham taklif qilinsinmi?
5. Qurilma — IP + brauzer. Brauzer barmoq izi (fingerprint) kerakmi? Bu landingda alohida ish (FE va qonuniy rozilik).
6. Bir manzil va bir qurilma alohida qoida turi bo‘lsinmi (filtrda alohida) yoki `SELF_ORDER` ichida qolsinmi?
7. Sotuvchiga `affiliate/quality` da chegaralar (`rules`) va ogohlantirishlar sonini ko‘rsatish kerakmi (SOT-8 dizayni
   yo‘q)?
8. FE-21 ekraniga qo‘shimcha 10 kalit (bir manzil, bir qurilma, soxta tasdiq, avtomatik qo‘yib yuborish,
   `self_order_lookback_hours`) qo‘shiladimi?
9. Tekshiruv oralig‘i 1 soatdan kam bo‘lishi kerakmi (hozir cron soatbay, eng kami 1 soat)?
