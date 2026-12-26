# BE-111: TikTok Events API — server hodisalari (ariza va xarid)

Trello: https://trello.com/c/57E4pIP6 · TZ T7 «TikTok Events API», T3 (stream, click) · Asos: BE-31 (Meta CAPI).
Ega qarori 2026-12-22 (13-savol): **QISMAN** — telefon xeshi EQ-10 (yuridik) dan keyin; hozir bayroq ortida, sukutda
**o‘chiq**.

## Nima ishlaydi

| Voqea | TikTok hodisasi | Qachon |
|---|---|---|
| Sotuvchi sahifasidan yangi lid | `Lead` | Meta `Lead` bilan bir joyda va bir xil shartda: dublikat — yo‘q; tekshiruvga tushgan ariza — navbatga qo‘yilgandan keyin |
| Buyurtma birinchi marta yetkazildi | `Purchase` | `order.status.changed`; summa — mijoz to‘lagan jami (COD), so‘m |

- Shart: sahifada TikTok piksel ID **va** token bor, lid sotuvchi sahifasidan (API lidi — yo‘q, BE-31 dagidek).
- `event_id` = lid ID (`POST /leads` javobidagi `leadId`). Navbatda lid + hodisa unikal — takror yozilmaydi.
- `ttclid` va `_ttp` klikdan (`POST /clicks`), IP va User-Agent — lidning o‘zidan.
- Navbat 30 soniyada bir marta, 5 urinish (1, 2, 4, 8 daqiqa oraliq) — BE-14/BE-31 bilan bir xil.
- 48 soatdan kech `Lead` va 7 kundan eski hodisa yuborilmaydi (jurnalda «O‘tkazib yuborildi», sababi bilan).

### Kod

Navbat, qayta urinish va jurnal BE-31 dan `server-event-delivery.ts` ga ajratildi (nusxalanmadi): `CapiService` va
`TiktokEventsService` shundan voris. Meta xatti-harakati o‘zgarmadi — `capi.integration.spec.ts` testlari o‘zgarmagan
holda o‘tadi (faqat migratsiya ro‘yxatiga qator qo‘shildi). `CapiService.enqueueLead/enqueuePurchase` TikTok navbatiga ham
qo‘yadi: lid qabuli va admin qarori fayllari o‘zgarmadi va shartlar ikki tarmoqda
ajralib ketmaydi.

Migratsiya: `1800000011100-be111-tiktok-events` — `stream.tiktok_token_enc`, `stream.tiktok_token_set_at`,
`click.ttclid`, `click.ttp`, jadval `lead.tiktok_delivery`. `stream.tiktok_pixel_id` BE-10 dan beri bor.

## Env (lead-service)

| Nom | Sukut | Ma’nosi |
|---|---|---|
| `LEAD_TIKTOK` | o‘chiq | `on` — navbat yuboriladi. O‘chiq paytda qatorlar `PENDING` bo‘lib yig‘iladi |
| `LEAD_TIKTOK_SEND_PHONE` | o‘chiq | `on` — xeshlangan telefon ham. **Faqat EQ-10 dan keyin** |
| `LEAD_TIKTOK_TEST_EVENT_CODE` | bo‘sh | Events Manager → Test Events kodi. Faqat QA; prodda bo‘sh |

Token sahifa sozlamasida (`INTEGRATION_CREDENTIAL_SECRET` bilan AES-GCM, BE-31 usuli), env da emas.

## Hodisa nomlari va so‘rov shakli — manbalar

Bu muhitdan `ads.tiktok.com` va `business-api.tiktok.com` ochilmadi (tarmoq siyosati). Quyidagilar 2026-12-22 da qidiruv
natijalaridagi parchalar va npm dagi tayyor integratsiyalar kodi bo‘yicha; **sahifalarning o‘zi o‘qilmagan** — QA da
test kodi bilan tasdiqlanadi.

| Nima | Qiymat | Manba |
|---|---|---|
| Manzil, token | `POST https://business-api.tiktok.com/open_api/v1.3/event/track/`, sarlavha `Access-Token` | [Report App, Web, Offline, or CRM Events v1.3](https://business-api.tiktok.com/portal/docs/report-app-web-offline-or-crm-events/v1.3); npm `@segment/action-destinations` 3.497.0 (`tiktok-conversions`) |
| Hodisa nomlari | `Lead`, `Purchase`. Eski nomlari — `SubmitForm`, `CompletePayment`; yangi piksellarga yangi nom tavsiya etiladi | [How to adopt TikTok’s updated standard events](https://ads.tiktok.com/resources/help/article/how-to-adopt-tiktoks-updated-standard-events) |
| Tana | `event_source`, `event_source_id` (piksel), `test_event_code` (yuqori daraja), `data[]`: `event`, `event_time` (soniya), `event_id`, `user` (`ttclid`, `ttp`, `ip`, `user_agent`, `phone[]`), `page.url`, `properties` (`value`, `currency`, `content_type`, `contents[]`, `order_id`) | [Events API Parameters v1.3](https://business-api.tiktok.com/portal/docs/parameters/v1.3); npm `@segment/action-destinations`, `n8n-nodes-tiktok-events-api` 0.1.0 |
| Takrorni birlashtirish | Piksel ID + hodisa nomi + `event_id` bir xil bo‘lsa; 48 soat ichida | [Event Deduplication v1.3](https://business-api.tiktok.com/portal/docs/event-deduplication/v1.3), [About event deduplication](https://ads.tiktok.com/help/article/event-deduplication) |
| Natija | HTTP 200 xatoda ham keladi; muvaffaqiyat — tanadagi `code = 0` | npm `n8n-nodes-tiktok-events-api` (README, kod) |
| Telefon | E.164, «+» **bilan**, SHA-256 (Meta da «+» siz) | Shu paket TikTok qoidasini so‘zma-so‘z keltiradi |
| Xato kodlari | 40105 — token noto‘g‘ri yoki bekor qilingan; 40100, 40016, 40133 — so‘rov chegarasi | [Airbyte TikTok Marketing](https://docs.airbyte.com/integrations/sources/tiktok-marketing). Rasmiy kodlar ro‘yxati topilmadi, uchinchi tomon manbalari 40001 va 40102 bo‘yicha bir-biriga zid |

**Xato siyosati:** 40001, 40002, 40104, 40105 — darhol `FAILED`; qolgan hammasi (noma’lum kod ham) — qayta urinish, 5
urinishdan keyin `FAILED`. Shu sabab kod ma’nosi boshqacha chiqsa ham natija to‘g‘ri bo‘ladi, faqat 15 daqiqa kechroq.

## ⚠ Ochiq savol: valyuta (yoqishdan oldin)

TikTok hujjatidagi qo‘llab-quvvatlanadigan valyutalar ro‘yxatida (qidiruv parchasi bo‘yicha) **UZS ko‘rinmadi** (KZT bor).
Hozir `Purchase` `currency: "UZS"` bilan ketadi (Meta dagidek). TikTok buni rad etsa — jurnalda `FAILED` va sababi
ko‘rinadi; qabul qilib summani hisobga olmasligi ham mumkin. Haqiqiy javob faqat test kodi bilan bilinadi.
UZS ishlamasa ega qarori kerak: so‘mni USD ga qaysi kurs bilan o‘tkazamiz (qo‘lda sozlama yoki MB kursi). Bu qaror
olinmagani uchun kodga qo‘shilmadi.

## Sotuvchi va frontend uchun API

| Metod | Yo‘l | O‘zgarish |
|---|---|---|
| PATCH | `/affiliate/streams/{id}` | + `tiktokToken` (faqat yoziladi; `""` yoki `null` — o‘chirish; 512 belgigacha, bo‘shliq, `"` va `\` siz). `tiktokPixelId` avvaldan bor |
| GET, PATCH | `/affiliate/streams…` javobi | + `hasTiktokToken`, `tiktokTokenSetAt` |
| GET | `/affiliate/tiktok-deliveries` | Yangi: jurnal. Filtrlar, `items`, `summary` — `/affiliate/capi-deliveries` bilan bir xil |
| GET | `/affiliate/tiktok-deliveries/{id}` | Yangi: tafsilot — urinishlar, so‘rov (tokensiz), javob |
| POST | `/clicks` | + `ttclid` (1024 gacha), `ttp` (255 gacha), ixtiyoriy |

Landing uchun shart (TC4 ning brauzer tomoni):

1. Sahifa havolasidagi `ttclid` va `_ttp` cookie ni `POST /clicks` ga yuborish. `POST /leads` ularni **qabul qilmaydi** (400).
2. Ariza yuborilgach piksel: `ttq.track('Lead', {…}, { event_id: leadId })`. Nom aynan `Lead` bo‘lsin — `SubmitForm` bilan
   takror birlashtirilishi tasdiqlanmagan. `duplicate: true` yoki `leadId = "0"` bo‘lsa piksel yuborilmaydi: server shu
   ID bilan hodisa yubormaydi.
3. `Purchase` ni brauzer yubormaydi — faqat server.

`responseCode` — HTTP kodi, xatoda ham 200 bo‘lishi mumkin; ekranda `status` va `lastError` ga qarang.

## [taklif]lar (ega tasdig‘ini kutadi)

1. Hodisa nomlari — `Lead` va `Purchase` (eski `SubmitForm`/`CompletePayment` emas).
2. `Purchase` valyutasi — UZS (yuqoridagi ochiq savol).
3. 7 kundan eski hodisa TikTok ga ham yuborilmaydi: TikTok ning rasmiy chegarasi topilmadi, Meta qoidasi olindi.
4. Jurnalda telefon xeshi ham `***` (Meta jurnalida xesh ko‘rinadi). Kalitsiz SHA-256 dan raqamni tiklash mumkin; BE-127
   niqoblashi faqat `capi_delivery` ni biladi, bu jadvalda esa niqoblanadigan narsa qolmaydi: telefon ustuni yo‘q,
   `request` da xesh ham, IP ham `***`. Istisno: `LEAD_TIKTOK_SEND_PHONE=on` paytida TikTok xato matnida xeshni o‘zi
   qaytarsa, u `last_error`/`response_body` da qolishi mumkin (Meta jurnalida ham shunday) — EQ-10 dan keyin bayroqni
   yoqishdan oldin ikkalasini birga yopish kerak.
5. Yo‘naltirishga (3xx) ergashilmaydi: token `Access-Token` sarlavhasida, boshqa domenga ketmasin.
6. Telefon bayrog‘i Meta dan alohida (`LEAD_TIKTOK_SEND_PHONE`): yuridik javob har tarmoq uchun boshqacha bo‘lishi mumkin.

## Test

`apps/lead-service/src/tiktok-events.integration.spec.ts` (PostgreSQL, soxta HTTP server — haqiqiy TikTok ga so‘rov yo‘q),
`apps/api-gateway/src/leads/affiliate-tiktok.spec.ts`.

| TC | Holat |
|---|---|
| TC1 Lid → test kodida ariza hodisasi | Avtomat (stub): `Lead`, `test_event_code` so‘rovda |
| TC2 Yetkazildi → xarid summa bilan | Avtomat (stub): `Purchase`, `value` 292000 |
| TC3 Token xato → FAILED, jurnalda | Avtomat (stub): 40105 → `FAILED`, boshqa sotuvchiga ko‘rinmaydi |
| TC4 `event_id` bir xil | Server tomoni avtomat: `event_id` = `POST /leads` dagi `leadId`. Brauzer tomoni — landing repoda |

### QA da qo‘lda (haqiqiy TikTok, prod emas)

1. Test sahifaga TikTok piksel ID va token; QA muhitida `LEAD_TIKTOK=on`, `LEAD_TIKTOK_TEST_EVENT_CODE=<kod>`.
2. Ariza → Events Manager «Test Events» da `Lead`; brauzer hodisasi bilan bitta bo‘lib chiqishini tekshirish.
3. Yetkazildi → `Purchase`: **summa va valyuta qanday ko‘rinishini yozib olish** (UZS savoli).
4. Token oxirini o‘zgartirish → jurnalda `FAILED` va TikTok sababi. Kod 40105 dan boshqa chiqsa — `PERMANENT_CODES` ga.
