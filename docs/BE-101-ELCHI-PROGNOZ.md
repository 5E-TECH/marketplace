# BE-101: Elchi quvvat prognozi — viloyatlar bo‘yicha kunlik posilka soni (ELC-7)

TZ: 6.7 ELC-7 (01:348), 11-bo‘lim (Elchi quvvat rejasi). Trello: https://trello.com/c/ZVdUhkSX.
Ega qarori (2026-12-22, https://trello.com/c/Y1uRhzgd, 13-savol): **QISMAN** — qarorga bog‘liq bo‘lmagan qism hozir;
Elchi’ga haqiqiy yuborish kanali EQ-06 dan keyin.

## Nima qilindi

| Qism | Joyi |
| --- | --- |
| Prognoz hisobi, kunlik yuborish, qayta urinish, tarix | `apps/checkout-service/src/elchi-forecast.service.ts` |
| Kanal adapteri (interfeys, `off`, `stub`) | `apps/checkout-service/src/elchi-forecast.channel.ts` |
| Yuborish tarixi jadvali | migratsiya `1800000010100-elchi-forecast.ts` → `checkout.elchi_forecast_dispatch` |
| Adminga xabar (kanal xatosi) | outbox `checkout.elchi-forecast.failed` → `apps/notification-service/src/elchi-forecast-messages.controller.ts` |
| Admin API | `GET /api/v1/admin/elchi-forecast`, `GET /api/v1/admin/elchi-forecast/dispatches` |
| Umumiy DTO va qoidalar | `libs/common/src/dto/elchi-forecast.dto.ts` (`ELCHI_FORECAST_RULES`) |

Prognoz checkout-service da: buyurtmalar (holat, viloyat SOATO, tasdiqlangan vaqt) shu servis bazasida. Viloyat
nomlari — elchi-integration geo keshi (`integration.geo.region-tree`, 3 s); javob bo‘lmasa nom `null`, prognoz baribir
chiqadi.

## Takliflar [taklif] — ega tasdiqlaydi

### 1. Prognoz usuli

Har bir kun `D` (ertadan boshlab) va viloyat uchun:

```
prognoz(D, viloyat) = kutilayotgan(viloyat) [faqat ertangi kunga]
                    + ceil( Σ_{j=1..4} yangi_buyurtmalar(D − 7·j, viloyat) / 4 )
```

- **Kutilayotgan** — tasdiqlangan, hali Elchi’ga topshirilmagan lid buyurtmalari: holat `CONFIRMED`, `PICKING`,
  `PACKED`. Hammasi ertangi kunga qo‘yiladi (18:00 da hali topshirilmagan buyurtma ertaga ketadi deb hisoblanadi).
- **O‘rtacha** — oxirgi 4 hafta haftaning shu kunidagi (Toshkent kuni, `created_at` = operator tasdiqlagan vaqt) yangi
  lid buyurtmalari soni / 4. Buyurtma bo‘lmagan kun 0 hisoblanadi (bo‘luvchi doim 4). Bekor qilingan (`CANCELLED`)
  buyurtmalar kirmaydi — posilka bo‘lmagan; rad etilgan/qaytgan kiradi (posilka Elchi’ga topshirilgan).
- **Yaxlitlash** — yuqoriga (`ceil`): quvvat kam chiqmasin. Javobda `average` (2 xona) ham beriladi.
- Shu sababli TC1: ertangi prognoz hech qachon tasdiqlangan sondan kam emas.
- Faqat `source IS NOT NULL` (lid/sayt buyurtmalari) va viloyati bor buyurtmalar.
- Ehtiyotkorlik: ertangi kun uchun ozgina ortiqcha baho bo‘lishi mumkin (bugun tasdiqlanib ertaga ketadiganlar
  o‘rtachada ham bor). Quvvat rejasi uchun ortiqcha baho kam bahodan xavfsizroq deb tanlandi. Muqobillar: `max(kutilayotgan,
  o‘rtacha)` yoki yig‘ish kuni (`fulfillment_task.pick_date`) bo‘yicha taqsimlash (BE-60 dan keyin bu
  operator tasdiqlagan kun — buyurtma kechikib yaratilgan holatlardan tashqari `created_at` kuni bilan bir xil).
- Usul nomi yuborilgan nusxada: `method = PENDING_PLUS_WEEKDAY_AVG_4W` (usul o‘zgarsa tarixda ko‘rinadi).

### 2. Necha kun

**3 kun**: ertaga + 2 kun. Sozlama `ELCHI_FORECAST_DAYS` (1–6; 7 va undan ko‘pi o‘rtachaga bugungi to‘liq bo‘lmagan kunni
qo‘shib qo‘yardi).

### 3. Yuborish vaqti

**Har kuni 18:00 (Toshkent)** — sozlama `ELCHI_FORECAST_TIME` (`HH:MM`). Elchi kechqurun ertangi
kunni rejalashtira oladi. Yig‘ishda soat chegarasi yo‘q (BE-60); prognoz unga bog‘liq emas — hali topshirilmagan hamma
buyurtma ertangi kunga qo‘yiladi.

Mexanizm: cron har 5 daqiqada uradi; Toshkent vaqti belgilangan vaqtdan o‘tgan bo‘lsa — yetakchi qulf (BE-03,
`runAsLeader`, `checkout-elchi-forecast`) ostida bitta nusxa ishlaydi. Servis o‘sha soatda ishlamay, keyinroq (shu kun)
ko‘tarilsa ham prognoz yuboriladi.

### 4. Bir kunga bir marta (TC3)

- Kalit — kun: `elchi_forecast_dispatch.forecast_date` (PRIMARY KEY, Toshkent kuni). Birinchi urinishda prognoz
  hisoblanib qatorga **muzlatiladi**; qayta urinishlar aynan shu nusxani yuboradi.
- `SENT`, `FAILED`, `SKIPPED` — shu kun boshqa yuborilmaydi. Holat yangilanishi `status = 'PENDING' AND attempts = N`
  sharti bilan (ikki yozuvchi bo‘lsa — bittasi).
- Elchi tomonida takrorni tashlash uchun payloadda `key = elchi-forecast:<YYYY-MM-DD>` — javob yo‘qolib qayta yuborilsa
  qabul qiluvchi shu kalit bilan tashlaydi (haqiqiy kanal kontraktida talab sifatida).

### 5. Kanal xatosi: qayta urinish va adminga xabar (TC2)

- Jami **4 urinish**, orasida **15 daqiqa** (`ELCHI_FORECAST_RULES.maxAttempts`, `retryMinutes`).
- Har xato `last_error`, `attempts`, `next_attempt_at` ga yoziladi.
- 4-urinish ham xato — holat `FAILED`, `alerted_at`; o‘sha tranzaksiyada outbox hodisasi
  `checkout.elchi-forecast.failed` (`eventId = elchi-forecast-failed:<kun>`). notification-service har faol **ADMIN** va
  **SUPERADMIN** ga xabar yaratadi (`elchi_forecast_failed` shabloni, BE-47 kanallari; kuniga bir marta —
  `processOnce` + `dedupeKey`). Shablon matni admin panelida o‘zgartiriladi.
- Adminga har xatoda emas, urinishlar tugagandagina xabar [taklif] — vaqtinchalik uzilish shovqin qilmasin.
- `FAILED` kunini qo‘lda qayta yuborish tugmasi hozir yo‘q (kerak bo‘lsa — alohida karta).

### 6. Kanal o‘chiq (EQ-06 gacha sukut)

`ELCHI_FORECAST_CHANNEL=off` (sukut): prognoz har kuni hisoblanib `SKIPPED` holatda saqlanadi (admin tarixda ko‘radi),
Elchi’ga hech narsa yuborilmaydi, xabar yo‘q. `stub` — `SENT` deb belgilaydi, lekin faqat log yozadi (staging va qo‘lda
sinov uchun; prod da ishlatmang — tarixda «yuborildi» ko‘rinadi).

### 7. Admin yo‘li

Rollar: **ADMIN, SUPERADMIN**.

- `GET admin/elchi-forecast` — hozirgi prognoz (saqlanmaydi, yuborilmaydi).
- `GET admin/elchi-forecast/dispatches?page&limit` — tarix (yangisi tepada): holat, kanal, urinishlar, oxirgi xato,
  keyingi urinish, yuborilgan vaqt, havola, adminga xabar vaqti, ertangi jami va yuborilgan nusxa.
- FE yo‘li (xabardagi havola) — `/admin/elchi-forecast` [taklif].

## EQ-06 dan keyin qoladigan ish

1. Haqiqiy kanal adapteri (`ElchiForecastChannel` ni amalga oshiradi): partner API (elchi-integration orqali RPC — Elchi
   API mijozi shu servisda), e-pochta yoki Telegram. `elchiForecastChannelFactory` ga yangi qiymat qo‘shiladi.
2. Elchi bilan payload formati va idempotent kalit (`key`) kelishiladi; kerak bo‘lsa mapping adapter ichida.
3. Prod `.env` da `ELCHI_FORECAST_CHANNEL` ni yoqish (Dilshod hududi) va haqiqiy kanal bilan qo‘lda sinov (TC2: kanalni
   uzib qayta urinish va adminga xabar).

## Sozlamalar

| O‘zgaruvchi | Sukut | Ma’nosi |
| --- | --- | --- |
| `ELCHI_FORECAST_CHANNEL` | `off` | `off` — yuborilmaydi (saqlanadi); `stub` — faqat log |
| `ELCHI_FORECAST_TIME` | `18:00` | Yuborish vaqti, Toshkent |
| `ELCHI_FORECAST_DAYS` | `3` | Ertadan boshlab kunlar soni (1–6) |

## Migratsiya

Bor: `ElchiForecast1800000010100` — yangi jadval `checkout.elchi_forecast_dispatch` (mavjud jadvallarga tegmaydi;
`down` — jadvalni o‘chiradi).
