# Admin: sotuvchilar, sotuvchi kartasi, sahifani to‘xtatish, operatorlar jamoasi (BE-55; FE-35, FE-15, FE-22)

Yo‘l va nomlar [taklif]. Kartadagi `GET admin/affiliates` bandlari `GET admin/sellers` bilan berildi (FE bo‘limi
`/admin/sellers`, FE-35); ikkinchi (alias) yo‘l yo‘q. Har servis o‘z ma’lumotini beradi, gateway birlashtiradi (ADR 0001).

## API

| Yo‘l | Kim | Nima |
| --- | --- | --- |
| `GET /admin/sellers` | admin, superadmin | Ro‘yxat: `search`, `status`, `productId`, `from`/`to`, `page`, `limit` (≤100) |
| `GET /admin/sellers/:id` | admin, superadmin | Karta: sahifalar, ko‘rsatkich, balans, pul yechishlar, choralar, bloklar, JShShIR |
| `GET /admin/streams` | admin, superadmin | Sahifalar: `affiliateId`, `productId`, `status`, `code`, `page`, `limit` |
| `POST /admin/streams/:id/stop` | admin, superadmin | `{reason}` — majburiy (≤500) |
| `POST /admin/streams/:id/resume` | admin, superadmin | `{reason, overrideFraud?}` |
| `GET /admin/teams` | admin, superadmin | Jamoalar: nazoratchi, operatorlar soni va ro‘yxati |
| `POST /admin/teams` | superadmin | `{supervisorId, reason?}` |
| `PATCH /admin/teams/:id` | superadmin | `{supervisorId, reason?}` — nazoratchini almashtirish |
| `PATCH /admin/users/:id/team` | superadmin | `{teamId: string \| null, reason?}` — kalit majburiy, null — jamoadan chiqarish |
| `GET /supervisor/team` | nazoratchi | O‘z jamoasi va operatorlari |
| `GET /supervisor/metrics` | nazoratchi | `from`, `to`, `groupBy=DAY\|OPERATOR` — faqat o‘z jamoasi (BE-46 shakli, `finance: null`) |

Qo‘shimcha: `POST /admin/users/:id/block` endi ixtiyoriy `{reason}` oladi (audit `meta.reason`); `POST /admin/team` va
`PATCH /admin/users/:id/role` — ixtiyoriy `teamId` (faqat OPERATOR_LEAD); `GET /admin/users` va `/admin/users/:id` da
operatorga `team: {id, supervisorId, supervisorName} | null`.

## Sotuvchilar ro‘yxati

- Holat (FE `SellerStatus`): `BLOCKED` (identity `isBlocked`) > `HOLD` (firibgarlik markazida faol haq ushlash bor) >
  `WARNING` (oxirgi `WARN` chorasi 30 kun ichida [taklif]) > `ACTIVE`. `statusSince` — shu holat qachondan.
- Filtr `status`: `BLOCKED` — faqat bloklanganlar (TC5); `WARNING`/`HOLD` — shu jazoli, bloklanmaganlar; `ACTIVE` —
  jazosiz va bloklanmaganlar. Filtrni qurishda lid-servis javob bermasa — 503 (hech qachon filtrsiz ro‘yxat emas).
  Holat yoki mahsulot filtri 10 000 dan ortiq sotuvchiga yoyilsa — 400 (`status`/`productId`, «Filtr juda keng»).
- `search`: ism, telefon raqamlari (kamida 4 ta), `U-123`/`123` ID yoki 6 belgili sahifa kodi. Matnli maydonlarda
  (`search`, `reason`) NUL belgisi — 400.
- Davr: berilmasa Toshkent bo‘yicha bugun va oldingi 29 kun; `from` va `to` birga, ko‘pi bilan 92 kun [taklif].
- Raqamlar (`stats`) — BE-46 `GET /admin/metrics?groupBy=AFFILIATE` qatori bilan aynan bir funksiya (sotuvchi ID si
  filtri bilan), demak BE-28 sotuvchi statistikasi bilan ham bir xil: lid = `leads`, yaroqli % = `validLeadRate`,
  tasdiq % = `approveRate`, sotuv = `delivered`. Ro‘yxatda `affiliateIncome` va `epc` null (daromad ledgerdan
  alohida so‘raladi — BE-46 hisobotida bor).
- Sifat (TZ 7, firibgarlik qoidalari bilan bir xil chegaralar): davrda 50 liddan kam — `NOT_RATED`; yaroqli < 60% yoki
  tasdiq < 25% — `LOW`; aks holda `OK` [taklif]. Foiz yaxlitlanmagan sonlardan (119/200 = 59,5% — `LOW`).
- Telefon faqat `phoneMasked` (`****2233`); to‘liq raqam bu javoblarda yo‘q.
- Balans va JShShIR — moliyadan; moliya javob bermasa `balance: null`, `selfEmployedStatus: null`,
  `unavailable: ['finance']`.

## Sotuvchi kartasi

`seller` (ro‘yxat qatori), `balance` — `finance.withdrawal.balance` aynan (sotuvchi kabinetidagi bilan bir xil, TC7),
`streams` (100 tagacha), `withdrawals` (oxirgi 10), `measures` (firibgarlik markazi va admin to‘xtatish/qayta ochish,
oxirgi 20), `blocks` (bloklash/blokdan chiqarish tarixi, sabab bilan), `selfEmployed`. Identity va lid majburiy; qolgan
manba ishlamasa bloki null va nomi `unavailable` da. Sotuvchi bo‘lmasa — 404 «Sotuvchi topilmadi».

## Sahifani to‘xtatish va qayta ochish

- To‘xtatish: holat `STOPPED`, `lead.stream.admin_stopped_at/by` va sabab saqlanadi; firibgarlik choralari jurnaliga
  `STOP_STREAM` (manba `ADMIN`, hodisasiz) yoziladi; `fraud.measure.applied` hodisasi chiqadi (sotuvchiga xabar uchun).
  Sahifa allaqachon admin tomonidan to‘xtatilgan — 409 `STREAM_ALREADY_STOPPED`.
- Ommaviy holat: landing `GET /landing/:code` → `state: NOT_ACCEPTED` («bu havola orqali qabul qilinmaydi», forma yo‘q);
  `POST /leads` → 409 `LANDING_NOT_OPEN`. Kartadagi TC1 «STOPPED» — admin holati; ommaviy API sababni oshkor qilmaydi.
- Qayta ochish: holat `ACTIVE`, belgilar tozalanadi, jurnalga `RESUME_STREAM`. Sahifa faol — 409 `STREAM_NOT_STOPPED`;
  firibgarlik qarori bilan to‘xtatilgan va `overrideFraud: true` yo‘q — 409 `STREAM_FRAUD_STOPPED`; sotuvchi bloklangan
  yoki o‘chirilgan — 409 `AFFILIATE_BLOCKED`; identity javob bermasa — 503 «Sotuvchi holatini tekshirib bo‘lmadi —
  sahifa o‘zgarmadi…».
- Sotuvchi blokdan chiqarilsa admin to‘xtatgan sahifa ochilmaydi (firibgarlik to‘xtatgani kabi).
- Audit: `stream.stop` / `stream.resume` (entity `Stream`, meta `{reason, code, affiliateId, targetName, before, after,
  ip}`). Asosiy yozuv — choralar jurnali (lid bilan bitta tranzaksiyada); audit yozilmasa javob baribir 200, log.
- Ma’lum chegara: to‘xtatish paytida landing tekshiruvidan o‘tib bo‘lgan bitta ariza kirib qolishi mumkin.

### SF-03 kesh (BE-11 revalidate)

Landing (Storefront `landing/`, Next ISR `revalidate = 60`) da hozircha qabul qiluvchi yo‘q. Gateway tayyor: env
`LANDING_REVALIDATE_URL` va `LANDING_REVALIDATE_SECRET` (≥32 belgi, productionda faqat https) berilsa, to‘xtatish va qayta
ochishdan keyin `POST <URL>` JSON `{codes: [code]}`, sarlavha `x-revalidate-secret`, 2 s, yo‘naltirish taqiqlangan;
istalgan 2xx — yaxshi; xato javobni buzmaydi (logda faqat host va status). Qabul qiluvchi qo‘yilgunga qadar landing
yangi holatni ≤2×60 s ichida ko‘rsatadi; lid esa darhol 409 bilan rad etiladi.

## Operatorlar jamoasi

- Jamoa: bitta nazoratchi (rolini yo‘qotsa null — «Nazoratchisiz jamoa») va N operator (`identity.operator_team`,
  `identity.users.team_id`). Lidlar jamoaga bo‘linmaydi — jamoa faqat nazoratchi kimni kuzatishini belgilaydi.
- O‘zgartirish faqat SUPERADMIN (karta: «superadmin o‘zgartiradi»); identity ichida ham tekshiriladi.
- Xatolar: nazoratchi emas yoki bloklangan — 400 `supervisorId` «Nazoratchi roli bor faol xodimni tanlang»; nazoratchining
  jamoasi bor — 409 «Bu nazoratchining jamoasi bor»; operator emas — 400 `teamId` «Jamoaga faqat operator biriktiriladi»;
  jamoa yo‘q — 400/404 «Jamoa topilmadi».
- Audit (o‘zgarish bilan bitta tranzaksiyada): `team.create`, `team.supervisor.update` (`before/after.supervisorId`),
  `user.team.update` (`before/after.teamId`). Rol o‘zgarsa yoki xodim o‘chirilsa bog‘lanish avtomatik uziladi va
  auditga yoziladi (sabab `role change` / `delete`).
- Nazoratchi ko‘rsatkichi faqat o‘z jamoasi operatorlari bo‘yicha (TC6): jamoa yo‘q yoki bo‘sh — nol javob; lid-servis
  filtrni qo‘llamagan bo‘lsa (masalan, eski versiya) — 503, boshqa jamoa raqami ko‘rinmaydi. Kun kesimida ham yopiq:
  har qator va jami operator rejimida (urinish va ishlagan — son, voronka va daromad — null), kalit davr ichidagi kun
  bo‘lishi shart. Javobda voronka va moliya maydonlari har doim null; `operators` — jamoaning hozirgi a’zolari.
- Kartadagi «nazoratchi boshqa jamoa operatorini ko‘rsatkichda ko‘rmaydi» — `/supervisor/metrics` va `/supervisor/team`.
  `/operator/queue-summary`, `/admin/leads`, `/calls` hozircha butun platforma bo‘yicha (ega qarori kerak, pastda).

## Deploy

Migratsiyalar: lead `1799539200000` (sahifa admin to‘xtatish ustunlari, choralar indeksi), identity `1800000002000`
(jamoa). Env (gateway, ixtiyoriy): `LANDING_REVALIDATE_URL`, `LANDING_REVALIDATE_SECRET`.

## Qo‘lda tekshiruv (test server)

Tokenlar: ADMIN, SUPERADMIN, nazoratchi A va B, operator, ≥2 sahifali sotuvchi.

1. TC1: `POST /admin/streams/:id/stop {reason}` → 200 `STOPPED`; `GET /landing/:code` → `NOT_ACCEPTED`; `POST /leads` →
   409 `LANDING_NOT_OPEN`; ≤120 s da landingda forma yo‘q; `GET /admin/fraud/actions?affiliateId=` da `STOP_STREAM` sabab
   bilan; audit `stream.stop` da `meta.reason`.
2. TC2: `{}` va `{"reason":"  "}` → 400, `details[].field = reason`.
3. TC3: `resume {reason}` → `ACTIVE`, landing `OPEN`, ≤120 s da forma bor, `POST /leads` → 201. Sotuvchini bloklab
   blokdan chiqaring — admin to‘xtatgan sahifa `STOPPED` qoladi.
4. TC4: nazoratchi tokeni bilan `/admin/sellers`, `/admin/sellers/:id`, `/admin/streams`, stop/resume, `/admin/teams` → 403.
5. TC5: bitta sotuvchini bloklang → `GET /admin/sellers?status=BLOCKED` faqat bloklanganlar.
6. TC6: superadmin A va B jamoalarini yaratadi, `PATCH /admin/users/:op/team {teamId: A}`; operator bugun ≥1 qo‘ng‘iroq
   urinishi qiladi; A ning `GET /supervisor/metrics?groupBy=OPERATOR` da operator bor, B da yo‘q; auditda
   `user.team.update`.
7. TC7: kartadagi `balance` = sotuvchining `GET /affiliate/balance` = `finance.account` qatori.
8. Mezon 4: bir xil `from/to` bilan `/admin/sellers` qatori = `/admin/metrics?groupBy=AFFILIATE` qatori = sotuvchining
   `/affiliate/stats` jami (lid, yaroqli, tasdiq, sotuv, rad, klik).

## FE uchun (FE-35, FE-15, FE-22, FE-21)

- Ro‘yxat qatori `affiliate: {streams, stoppedStreams}`, `sanction`, `block {at, by (ism), byId, reason, source}` —
  FE-15 `parseUserAccount` nomlari bilan bir xil.
- Nazoratchi hisobotidagi operatorlar ro‘yxati `operators` (yoki `GET /supervisor/team`) dan olinsin, queue-summary dan emas.
- Jamoa tugmalari faqat SUPERADMIN ga (ADMIN — 403); `supervisor: null` — «Nazoratchisiz jamoa».
- Choralar yorlig‘i: `RESUME_STREAM` — «Sahifa qayta ochildi». Firibgarlik to‘xtatgan sahifani qayta ochish —
  tasdiqlash oynasi va `overrideFraud: true`.

## Ochiq savollar (ega)

1. SF-03: Storefront landingda revalidate qabul qiluvchi (yo‘l, sarlavha) — alohida task.
2. Nazoratchi uchun `/operator/queue-summary` va boshqa ro‘yxatlarni ham jamoaga cheklash kerakmi?
3. «Ogohlantirilgan» holati necha kun turadi (hozir 30 kun)?
4. Firibgarlik qarori bilan to‘xtatilgan sahifani kim qayta ocha oladi (hozir admin va superadmin, `overrideFraud` bilan)?
5. Jamoa o‘zgartirish faqat SUPERADMIN (karta) — FE mockida ADMIN ham bor.
6. Sotuvchilar ro‘yxatida JShShIR maqomi bo‘yicha filtr va `/admin/users` dagi `sanction` filtri (FE-15 §11) — keyingi task.
7. Davr 92 kungacha [taklif] — yetadimi?

Keyingi yaxshilash (texnik): lid `SUMMARY` jami ko‘rsatkichni ikki marta so‘raydi; qayta ochishda sahifa qulfi identity
javobini 3 s gacha kutadi.
