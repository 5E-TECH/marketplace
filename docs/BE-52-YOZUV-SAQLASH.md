# BE-52: qo‘ng‘iroq yozuvini saqlash muddati (TEL-6)

TZ: TEL-6 (01:295), T4 `call_recording`, 8-bo‘lim «Qo‘ng‘iroq yozuvi», T6 «Yozuv». Bog‘liq: BE-15 (telefoniya
adapteri), BE-44 (qaytarish so‘rovi), BE-21 (Elchi ziddiyati), BE-35 (firibgarlik), BE-03 (yetakchi qulfi).

Ega qarori (2026-12-22, 13-savol): **qisman** — telefoniya provayderiga (EQ-02) bog‘liq bo‘lmagan qism hozir quriladi;
haqiqiy provayderdan yuklab olish EQ-02 dan keyin tekshiriladi.

## Nima qilindi

| Qism | Qayerda |
|---|---|
| Sozlama `recording_retention_days` (sukut 90), superadmin o‘zgartiradi | `lead.call_recording_setting`, `PUT /api/v1/calls/recording-retention` |
| `call.retain_until` — yozuv kelgan paytdagi sozlama bilan, keyin o‘zgarmaydi | `recording.ready` hodisasida |
| Nizo belgisi: `dispute_reason/at/until/note/by`; `dispute_until = nizo vaqti + 1 yil` | `lead.call` |
| Amaldagi muddat — `GREATEST(retain_until, dispute_until)` | ro‘yxatda `retention.keepUntil` |
| Ro‘yxatda «muddati tugagan» — `recording: EXPIRED`; tinglash 404 `RECORDING_EXPIRED` | `GET /api/v1/calls`, `POST /calls/:id/recording-link` |
| Nizoli yozuvning o‘z nusxasi: provayderdan yuklab → sha256 → AES-256-GCM → yopiq MinIO | `lead.call_recording` |
| Tinglash avval o‘z nusxasidan (sha256 tekshirib), bo‘lmasa provayderdan | gateway `call-recordings` |
| Kunlik jarayon (Toshkent 03:20): muddati o‘tgan havola o‘chiriladi, nusxa ham, jurnal + audit | `runAsLeader('lead-call-recording-retention')` |
| Nusxa olish — har 10 daqiqa | `runAsLeader('lead-call-recording-copy')` |
| API: nizo qo‘yish/olish (ADMIN, SUPERADMIN) | `PUT/DELETE /api/v1/calls/:id/dispute` |

### Nizo manbalari

| Manba | Qanday keladi |
|---|---|
| Qaytarish so‘rovi (BE-44) | `order.status.changed` → `RETURN_REQUESTED` (mavjud hodisa, lead-service tranzaksiyasi ichida) |
| Admin buyurtmani «nizoli» belgiladi | checkout `order.dispute.opened` (yangi, outbox, nizo bilan bitta tranzaksiyada) |
| Elchi ziddiyati (BE-21) | mavjud `elchi.status.conflict` endi lead navbatiga ham (lid `lead.order_id` bo‘yicha topiladi) |
| Firibgarlik (BE-35) | `lead.fraud_incident.lead_id` — har 10 daqiqada va kunlik jarayonda tekshiriladi |
| Admin qo‘lda | `PUT /api/v1/calls/:id/dispute` `{ note }` |

Nizo **lidning hamma qo‘ng‘irog‘iga** qo‘yiladi. Takror belgi muddatni faqat uzaytiradi (sabab birinchisi qoladi).
Admin belgini olsa (`DELETE`), muddat yana oddiy; shu paytgacha bo‘lgan firibgarlik hodisasi qayta belgilamaydi.

### Audit

- Tinglash/yuklab olish havolasi va har ijro — avvalgidek (BE-15), ijro auditida endi `source: PROVIDER | OWN_COPY`.
- Admin amallari (nizo qo‘yish/olish, muddat o‘zgarishi — avvalgi va yangi qiymat) — gateway `identity.audit.log`.
- Tizim amallari (muddatda o‘chirish, avtomatik nizo) — `lead.call_recording_log` (amal bilan bitta tranzaksiyada,
  ishonchli iz) va `identity.audit.log` ga ham (yetkazilmasa logda xato, jurnalda bor).

## [taklif]lar (ega tasdiqlashi kerak)

1. **Shifrlash — AES-256-GCM**, fayl shakli `ELCR | v1 | kalit versiyasi | iv(12) | matn | tag(16)`, qo‘shimcha
   autentifikatsiya ma’lumoti — qo‘ng‘iroq ID si (bir qo‘ng‘iroq fayli boshqasi o‘rniga qo‘yilsa ochilmaydi).
2. **Kalit** — env `CALL_RECORDING_ENCRYPTION_KEY` (32 bayt, base64 yoki 64 hex; `openssl rand -base64 32`),
   lead-service va api-gateway ga. Qiymati repoga yozilmaydi. Kalit yo‘q — nusxa olinmaydi (nizo va muddat baribir
   ishlaydi), logda ogohlantirish. Kalit almashtirish: bazada `key_version` saqlanadi — keyingi bosqichda ikkinchi kalit
   (`…_V2`) va qayta shifrlash jarayoni.
3. **Alohida yopiq bucket** `CALL_RECORDING_BUCKET` (sukut `call-recordings`) — ochiq siyosatli media bucketidan
   ajratilgan. «O‘zbekistondagi MinIO» — prod MinIO joylashuvi Dilshod hududi (deploy); kod faqat shu bucketga yozadi.
4. **Sozlama chegarasi** 1–3650 kun; nizoli — 1 yil (TZ), o‘zgarmaydi.
5. **Nizo** — lidning hamma qo‘ng‘irog‘i (faqat buyurtmaga olib kelgan qo‘ng‘iroq emas): nizoda butun suhbat tarixi dalil.
6. **Firibgarlik** — lidga bog‘langan har qanday hodisa (ochiq yoki hal qilingan): dalil saqlanadi. Oqim/sotuvchi
   darajasidagi hodisalar (lid yo‘q) yozuvga ta’sir qilmaydi.
7. **Nusxa urinishlari**: 1, 2, 4 … daqiqa (ko‘pi bilan 6 soat), 20 urinishdan keyin yoki provayder 404 bersa — `FAILED`
   (jurnalda `copy.failed`, logda xato). Hajm chegarasi 200 MB, yuklash kutish vaqti 60 s.
8. **Muddat tugaganda** — bizdagi havola (`recording_ref`) va o‘z nusxasi o‘chiriladi; provayderdagi faylni o‘chirish
   so‘rovi EQ-02 dan keyin (provayder API si ma’lum bo‘lgach).
9. **Kunlik jarayon vaqti** — Toshkent 03:20 (kam yuklama).
10. Muddat yozuv kelgan vaqtdan (`recording_ready_at`) hisoblanadi; mavjud yozuvlarga migratsiyada +90 kun.

## EQ-02 dan keyin qo‘lda tekshiriladi

- Haqiqiy provayderdan `GET {TELEPHONY_API_URL}/recordings/{ref}` yuklash (yo‘l, avtorizatsiya, kodek, hajm) — testlarda
  HTTP stub; provayder boshqa shakl bersa `TelephonyProvider.fetchRecording` moslashtiriladi.
- Provayderning o‘z saqlash muddati va undan keyin o‘z nusxasidan tinglash (TC8) — haqiqiy provayder bilan.
- Provayderdagi faylni muddatda o‘chirish (agar provayder API si bersa).
- MinIO bilan haqiqiy yozish/o‘qish (`MinioRecordingStore`) — CI da MinIO yo‘q, testlar xotira saqlovchisi bilan.

## Testlar

- `apps/lead-service/src/telephony/call-recording-retention.integration.spec.ts` — PostgreSQL, provayder HTTP stubi:
  TC1–TC4, TC6–TC8, nizo manbalari, nusxa xatolari, migratsiya qaytarilishi.
- `apps/api-gateway/src/calls/calls.spec.ts` — o‘z nusxasidan tinglash (Range, HEAD, audit manbai), kalitsiz/buzilgan
  fayl (TC7), provayder o‘chirgandan keyin (TC8), rollar (TC5), audit (TC3).
- `libs/common/src/security/recording-cipher.spec.ts` — shifrlash.
- checkout: `order.dispute.opened` outbox hodisasi, relay yo‘nalishi.
