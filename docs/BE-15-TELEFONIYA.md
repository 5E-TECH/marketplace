# BE-15: telefoniya (TZ 6.4 TEL-1–5, TEL-7; OPR-6)

Provayder EQ-02 da tanlanadi. Bu yerda provayderga bog‘liq bo‘lmagan yadro va unga ulanadigan umumiy HTTP shakl.
`TELEPHONY_API_URL` bo‘sh bo‘lsa hammasi o‘chiq: «Qo‘ng‘iroq» tugmasi ishlamaydi, natija BE-13 dagidek qo‘lda. Provayder
ulanguncha operator o‘z telefonidan qo‘ng‘iroq qilishi uchun — [vaqtincha rejim](#vaqtincha-rejim-telefoniyasiz-toliq-raqam-be-139).

## Yoqish (deploy, Dilshod)

1. `.env.production`: `TELEPHONY_API_URL`, `TELEPHONY_API_TOKEN`, `TELEPHONY_WEBHOOK_SECRET` (kamida 16 belgi),
   `TELEPHONY_CALLER_ID` (+998…; berilmasa provayder o‘zi tanlaydi; raqamlar to‘plami bo‘lsa — undan navbat bilan, BE-93). URL bo‘lib kalit bo‘lmasa servislar ishga tushmaydi. O‘zgaruvchilar `lead-service` va `api-gateway` ga kerak.
2. Provayderda webhook: `https://<api>/api/v1/webhooks/telephony`.
3. Admin har operatorga telefon biriktiradi: `PUT /api/v1/admin/operators/{id}/phone` (`EXTENSION` 2–10 raqam yoki
   `MOBILE` +998XXXXXXXXX). Telefoni yo‘q operatorda tugma o‘chiq, natija qo‘lda.
4. Panel CSP `media-src` ga API domeni (yozuv gateway orqali keladi, provayder hosti kerak emas).

**Provayder ishlamay qolsa:** «javob bermadi», «band», «o‘chiq» faqat qo‘ng‘iroq holatidan qabul qilinadi (TEL-4), shuning
uchun operator bu natijalarni kirita olmaydi. `TELEPHONY_API_URL` ni bo‘shatib lead-service va gateway qayta ishga
tushiriladi (yoki operator telefoni olib tashlanadi) — natija yana qo‘lda.

## Vaqtincha rejim: telefoniyasiz to‘liq raqam (BE-139)

Ega qarori (2026-12-23): «Hozircha MVP uchun raqamlarni ochamiz, keyinchalik telefoniyaga ulaymiz, hozir tezroq sinashimiz
muhim!»; ko‘radigan — «lidni bron qilgan operator va nazoratchi» (50-javob). DZ-11 dagi «raqam yashirin» qarori provayder
(EQ-02) ulangach yana to‘liq kuchga kiradi.

**Yoqish (Dilshod):** `.env.production` da `OPERATOR_PHONE_REVEAL=on`, `compose up -d lead-service`. Sukut — `off`.
`TELEPHONY_API_URL` berilgan bo‘lsa sozlama e’tiborsiz. **Provayder ulangach `off` qiling:** aks holda telefoniya uzilib,
manzil bo‘shatilganda raqamlar yana ochiladi (`validate-production-env.sh` ogohlantiradi). Stagingda telefoniya stubi ulangan —
sinash uchun `.env.staging` da `TELEPHONY_API_URL=` ni bo‘shatish kerak.

Lid kartasida yangi `phone` (E.164) maydoni, `phoneMasked` o‘zgarmaydi. `phone` quyidagi hollarda to‘ladi, aks holda `null`:

| Kim | Qayerda | Shart |
| --- | --- | --- |
| Operator | `POST /operator/leads/next`, `GET /operator/leads/{id}`, `PATCH …/address`, `POST …/items`, `DELETE …/items/{itemId}` | Lid o‘zining bronida, muddati o‘tmagan |
| Nazoratchi | Yuqoridagilar | Lidni o‘zi bron qilgan |
| Nazoratchi | `GET /admin/leads/{id}` | Lid **o‘z jamoasi** operatorining (BE-55 qoidasi, hozirgi jamoa) yoki nazoratchining o‘zining bronida |

- **Nazoratchi va jamoa [taklif]:** boshqa jamoa operatorining lidi kartasi avvalgidek ochiladi, lekin raqam yashirin. Jamoasi
  yo‘q nazoratchi faqat o‘zi bron qilgan lidning raqamini ko‘radi.
- Admin va superadmin ko‘rmaydi — superadmin lidni o‘zi bron qilgan bo‘lsa ham [taklif]: qarorda faqat operator va nazoratchi.
- Masofadan ishlovchi operatorlar (BE-78) ham ko‘radi [taklif]; mobil raqam sharti (409 `OPERATOR_MOBILE_MISSING`) o‘zgarmagan.
- Rejalashtirilgan qo‘ng‘iroq (`CALLBACK`) — bron emas: raqam lid «Keyingi lid» bilan qayta olinganda ochiladi.
- Ro‘yxatlar, CSV eksport, buyurtma kartasi, sotuvchi va boshqa javoblar o‘zgarmagan.

**Rejim belgisi:** `GET /operator/state` va `PUT /operator/state` javobida `phoneReveal: boolean` — sozlama yoqilgan va telefoniya
ulanmagan (yuqoridagi shartning o‘zi). Operatorga, lidga va bronga bog‘liq emas, raqam ham, ruxsat ham bermaydi, auditga
yozilmaydi. Telefon va planshetda «Keyingi lid» `callEnabled` yoki `phoneReveal` bo‘yicha ochiladi: bu rejimda `callEnabled`
doim `false` (ma’nosi o‘zgarmagan — telefoniya ulangan va operatorga telefon biriktirilgan).

**Audit:** har berilish — `lead.phone.reveal`, obyekt `Lead` + lid ID si, kim va qachon; `meta`: `role`, `operatorId` (bron egasi),
`ip`. Raqamning o‘zi auditda ham, logda ham yo‘q. Ko‘rish: `GET /admin/audit?action=lead.phone.reveal`. Audit yozilmasa yoki
jamoa olinmasa (identity 2 s ichida javob bermasa [taklif]) karta `phone: null` bilan ochiladi, sababi lead-service logida —
operator kartani qayta ochadi. Identity sekinlashsa yozuv keyinroq, o‘sha paytdagi vaqt bilan tushishi mumkin — ya’ni auditda
raqam yetib bormagan so‘rov ham bo‘ladi, teskarisi (raqam berildi, yozuv yo‘q) bo‘lmaydi.

**Frontend (FE-106):** `phone` bor — raqam va `tel:` havolasi, yo‘q — `phoneMasked`. Kartani fonda takror so‘ramang (har so‘rov —
auditda bitta yozuv) va raqamni brauzer xotirasida saqlamang. Bron tugagach (`bookedUntil`) raqamni ekrandan oling.

**Xavf:** operator raqamlarni ko‘chirib olishi mumkin; bitta operator qancha raqam ko‘rgani auditdan bilinadi. Qo‘ng‘iroq
operatorning o‘z telefonidan bo‘ladi: yozuv, davomiylik va TEL-4 tekshiruvi yo‘q, bron esa odatdagidek 10 daqiqa.

Kod: `apps/lead-service/src/telephony/phone-reveal.service.ts`; testlar yonidagi `phone-reveal.integration.spec.ts` da.

## Provayder shakli (bitta adapter — `apps/lead-service/src/telephony/telephony.provider.ts`)

Provayder tanlangach yo shu klass uning API siga yoziladi, yo oraliq ko‘prik quyidagini gapiradi. Kirish —
`Authorization: Bearer <TELEPHONY_API_TOKEN>`.

| So‘rov | Tana | Javob |
| --- | --- | --- |
| `POST {URL}/calls` | `{callRef, operator: {kind, value}, customer, callerId, announceRecording: true}` | 2xx `{providerCallId}`; 4xx — boshlanmadi; 5xx yoki 3 s (TEL-2) javobsiz — natija noma’lum, hodisa kutiladi |
| `POST {URL}/calls/{callRef}/hangup` | `{}` | 2xx |
| `GET {URL}/recordings/{recordingRef}` | `Range` mumkin | 200/206 `audio/*`; 404 — saqlash muddati tugagan |

Tartib: avval operator telefoni, u javob bergach mijoz (ega qarori 2026-11-23); suhbat boshida «yozib olinadi» xabari
(TEL-5); mijozga mahalliy +998 raqam (TEL-1). Yozuv provayderda saqlanadi (TEL-6, EQ-02), bizda faqat kaliti.

## Webhook

`POST /api/v1/webhooks/telephony`, sarlavha `X-Telephony-Signature` — xom tananing HMAC-SHA256 i (`signHmacSha256`
shakli). 503 — provayder qayta yuboradi; takror `eventId` bir marta ishlanadi. Ortiqcha maydonlar tashlanadi.

| `type` | Maydonlar |
| --- | --- |
| `status` | `eventId, callRef, at` (zonali ISO: `…Z` yoki `…+05:00`)`, status` — `RINGING_OPERATOR`, `RINGING_CUSTOMER`, `CONNECTED` |
| `completed` | `eventId, callRef, at, endReason` — `ANSWERED`, `NO_ANSWER`, `BUSY`, `UNREACHABLE`, `OPERATOR_NO_ANSWER`, `CANCELLED`, `FAILED`; `ANSWERED` da `answeredAt`, `durationSeconds` |
| `recording` | `eventId, callRef, at, recordingRef` (URL emas) |

## API

| Yo‘l | Kim | Nima |
| --- | --- | --- |
| `POST /operator/leads/{id}/call` | operator, nazoratchi, superadmin | Qo‘ng‘iroq (lid shu odamning bronida) |
| `GET /operator/calls/{id}`, `POST …/hangup`, `GET /operator/calls` | o‘ziniki | Bosqich, taklif qilingan natija, tugatish, ro‘yxat |
| `GET /calls` | nazoratchi, admin, superadmin | Hisobot; `recording=MISSING` va `missingRecordings` — yozuvsizlar (TEL-3) |
| `POST /calls/{id}/recording-link` | operator (o‘ziniki), nazoratchi, admin, superadmin | Vaqtli havola; `DOWNLOAD` — admin, superadmin |
| `GET /call-recordings/{token}` | havola egasi | Audio oqimi (`Range`) |
| `GET/PUT/DELETE /admin/operators/{id}/phone` | admin, superadmin | Operator telefoni |

Audit: `call.recording.listen`, `call.recording.download` (yozilmasa havola berilmaydi), `call.recording.play` (har ijro
boshlanishi, havola egasi nomidan), `call.recording.denied` (har rol), `operator.phone.set`, `operator.phone.delete`.

Havola tokeni gateway logida yashiriladi (`redactUrl`); Caddy jurnalida ham (`deploy/Caddyfile`, `log_redacted` — BE-73).

**Suhbat va bron [taklif]:** suhbat ketayotganda bron muddati tugasa lid navbatga qaytmaydi (qo‘ng‘iroq tugagach yoki
operator «Tugatish» bosgach qaytadi); lid boshqa operatorga o‘tgan bo‘lsa ham suhbat tugamaguncha o‘sha mijozga ikkinchi
qo‘ng‘iroq boshlanmaydi. Hech qanday hodisasi kelmagan qo‘ng‘iroq muddatdan keyin hisobotda xato (webhook ishlamayapti).

## Xatolar

`CALL_REQUEST_EXPIRED` 409 (so‘rov 10 s dan eski), `TELEPHONY_NOT_CONFIGURED` 503, `TELEPHONY_FAILED` 502, `OPERATOR_PHONE_MISSING` 409, `CALL_ACTIVE` 409,
`CALL_REQUIRED` 409, `CALL_OUTCOME_MISMATCH` 409, `RECORDING_NOT_READY` 404.
