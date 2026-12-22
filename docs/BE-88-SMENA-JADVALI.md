# BE-88 — Smena jadvali va ish vaqti hisobi (TZ OPR-9)

Trello: https://trello.com/c/yuIAm5SI · M3 · Bog‘liqlik: BE-13 (operator navbati, `operator_state`).
Ega qarori 2026-12-22 (https://trello.com/c/Y1uRhzgd, 6-savol): EQ-25 kutilmaydi — kechikish chegarasi 10 daqiqa
[taklif], superadmin sozlamasida o‘zgaradi.

## Nima qilindi

- **Smena jadvali** — `lead.operator_shift`: operator, Toshkent kuni, boshlanish/tugash lahzasi, izoh, kim qo‘shdi/o‘zgartirdi.
  CRUD — SUPERVISOR (faqat o‘z jamoasi), ADMIN, SUPERADMIN. Har o‘zgarish auditda (`operator.shift.create|update|delete`).
- **Holat jurnali** — `lead.operator_state_log`: `operator_state` faqat joriy holatni saqlardi, tarix yo‘q edi. Endi har
  o‘zgarish (BE-13 `PUT /operator/state`, BE-78 masofaviy ruxsat olinganda OFFLINE) shu tranzaksiyada bir qator yozadi.
  Migratsiya mavjud operatorlarning joriy holatini boshlang‘ich qator qiladi (`state_since`, bo‘lmasa `updated_at`).
- **Kechikish chegarasi** — mavjud sozlamalar mexanizmi (BE-48 `lead_rule_setting`), yangi kalit
  `late_threshold_minutes` (0–120 daqiqa, sukut 10). Superadmin: `PUT /admin/settings/leads/late_threshold_minutes`
  (kuchga kirish vaqti, izoh, audit — BE-48 bilan bir xil). Har smena o‘z boshlanishida amaldagi qiymat bilan hisoblanadi
  (keyingi o‘zgarish eski smenalarni o‘zgartirmaydi). `rule: 0` — TZ 5-bo‘lim navbat qoidasi emas.
- **Hisobot** — operator, davr: kelish, kechikish, kelmagan, tanaffuslar soni va jami, «Ishda» vaqti; CSV.
- **Operator** faqat o‘z jadvali va hisobotini ko‘radi — ID tokendan; boshqa `operatorId` — 403 (TC3).

## Hisob qoidalari

| Ko‘rsatkich | Qoida |
|---|---|
| Kelish | Smena kunidagi birinchi «Ishda» (ONLINE) lahzasi. Oyna: `max(Toshkent 00:00, oldingi smena tugashi)` dan smena oxirigacha — tungi smenadan qolgan ONLINE keyingi smenaga kelish bo‘lib o‘tmaydi |
| Kechikish | `kelish − smena boshi` (butun daqiqa, pastga), faqat chegaradan **oshsa**; oshsa — to‘liq farq (TC1: 09:00/09:12, chegara 10 → 12) |
| Kelmadi | Smena tugagan, kelish yo‘q |
| Tanaffus | Smena oralig‘i ichidagi «Tanaffus» (BREAK) oraliqlari, chetlari kesiladi; tugamagan — hozirgacha (TC2: 15 + 20 → 35) |
| Ishda | Smena oralig‘i ichidagi ONLINE vaqti |
| Holat | `PLANNED` (boshlanmagan), `ACTIVE` (davom etmoqda — ko‘rsatkichlar hozirgacha), `FINISHED` |

## [taklif]lar (ega tasdig‘i kerak)

1. Kechikish chegarasi **10 daqiqa**, sozlama chegarasi 0–120 daqiqa.
2. Aynan chegarada kelish (09:10, chegara 10) — kechikish **emas**; chegaradan oshsa — to‘liq farq (chegara ayirilmaydi).
3. Bir operatorga **bir kunda bitta smena**; davomiyligi **1–16 soat**; tugash ≤ boshlanish bo‘lsa — ertasi kuni (tungi smena).
   Bir operator smenalari **vaqt bo‘yicha kesishmaydi** (409) — aks holda tanaffus va ish vaqti ikki marta hisoblanardi.
4. Kelish oynasi boshida operator allaqachon «Ishda» bo‘lsa (oflayn qilmay ketgan) — kelish oyna boshi deb olinadi (kun boshi
   yoki oldingi smena tugashi).
5. Smenadan oldin/keyin olingan tanaffus hisobga kirmaydi (faqat smena ichidagi qismi).
6. Hisobot/ro‘yxat davri ko‘pi bilan **62 kun**.
7. Nazoratchi faqat **o‘z jamoasi** operatorlari smenasini ko‘radi va rejalashtiradi (BE-55 qoidasi); jamoa olinmasa — 503.
   ADMIN va SUPERADMIN — hammasini. Doira — **hozirgi** jamoa: operator boshqa jamoaga o‘tsa, uning eski smenalari ham yangi
   nazoratchiga o‘tadi (tarixiy jamoa a’zoligi saqlanmaydi) — ega tasdig‘i kerak.
8. Smena o‘chirilsa — qattiq o‘chiriladi; auditda o‘chirilgan smena (operator, kun, vaqt) qoladi. O‘zgartirish auditida — oldin/keyin.
9. Operator mavjudligi/roli smena qo‘shilganda tekshirilmaydi (identity ga qo‘shimcha so‘rov yo‘q) — ekran ro‘yxatni
   jamoadan (`GET /supervisor/team`) yoki foydalanuvchilar ro‘yxatidan oladi.
10. Holat jurnali bu PR dan boshlab yoziladi — undan oldingi kunlar uchun tarix yo‘q (faqat joriy holat boshlang‘ich qator).

## Frontend uchun API

| Metod va yo‘l | Rol | Izoh |
|---|---|---|
| `GET /supervisor/shifts?from&to&operatorId` | SUPERVISOR, ADMIN, SUPERADMIN | Jadval (`OperatorShiftDto[]`) |
| `POST /supervisor/shifts` | — " — | `{ operatorId, date, start: "09:00", end: "18:00", comment? }`; 409 — shu kunga bor |
| `PATCH /supervisor/shifts/:id` | — " — | `{ date?, start?, end?, comment? }` |
| `DELETE /supervisor/shifts/:id` | — " — | `{ id, deleted: true }` |
| `GET /supervisor/shifts/report?from&to&operatorId` | — " — | `OperatorShiftReportDto` (operator jami + `items` smenalar) |
| `GET /supervisor/shifts/report/csv?from&to&operatorId` | — " — | CSV (UTF-8 BOM, «;»), `X-Requested-With` yoki `Authorization`; audit `operator.shift.export` |
| `GET /operator/shifts?from&to` | OPERATOR_LEAD | O‘z smenalari |
| `GET /operator/shifts/report?from&to` | OPERATOR_LEAD | O‘z hisoboti; boshqa `operatorId` — 403 |
| `GET/PUT /admin/settings/leads/late_threshold_minutes` | SUPERADMIN (o‘zgartirish) | BE-48 mexanizmi |

## Migratsiya

`apps/lead-service/src/migrations/1800000010880-operator-shift.ts` — `lead.operator_shift`, `lead.operator_state_log`
(+ joriy holatlardan boshlang‘ich qatorlar). `down` — ikkala jadvalni tashlaydi.

## Review (adversarial) dan keyingi tuzatishlar

- Ketma-ket tungi smenada kechikish yashirilardi (kelish 00:00 deb olinardi) — kelish oynasi oldingi smena tugashidan.
- `PUT /operator/state` operator qulfi (`operator:<id>`, «Keyingi lid» va BE-78 bilan bir) ostida — holat va jurnal
  tartibi buzilmaydi, birinchi holatdagi parallel so‘rov 500 bermaydi.
- Bir operator smenalari vaqt bo‘yicha kesishmaydi (409).
- Audit: o‘zgartirishda oldingi qiymat, o‘chirishda o‘chirilgan smena.
