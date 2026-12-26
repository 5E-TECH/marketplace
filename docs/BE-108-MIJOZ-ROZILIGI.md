# BE-108 — Mijoz roziligi va obuna (SAYT-4)

Trello: https://trello.com/c/Wv3yi0HC · TZ 6.11 SAYT-4; 8-bo‘lim · Ega qarori 2026-12-22 (Y1uRhzgd, 13-savol): **QISMAN** —
qarorga bog‘liq bo‘lmagan qism hozir; rozilik matni yuristdan (EQ-29) keyin.

**Maqsad:** reklama xabari faqat roziligi bor mijozga va faqat ruxsat etilgan vaqtda ketadi.

## Nima qilindi

| Qism | Joy |
|---|---|
| Rozilik yozuvi telefon bo‘yicha (joriy holat + tarix) | `lead.marketing_consent`, `lead.marketing_consent_event` (migratsiya `1800000010808-be108-marketing-consent`) |
| Matn versiyalari | `libs/common/src/dto/marketing-consent-fields.ts` — `MARKETING_CONSENT_TEXTS`, `MARKETING_CONSENT_CURRENT_VERSION` |
| Sotuvchi sahifasi (`POST /leads`) va sayt (`POST /storefront/orders`) — ixtiyoriy maydon | `marketingConsent?: boolean`, `marketingConsentVersion?: string`; rozilik lid bilan **bitta tranzaksiyada** |
| Obunadan chiqish havolasi (tokenli) | `GET`/`POST /marketing-consent/unsubscribe/{token}` |
| STOP javobi [taklif] | `POST /webhooks/sms/inbound` (HMAC `X-Sms-Signature`) |
| Kabinet [taklif] | RPC `lead.marketing-consent.set` (mijoz kabineti hali yo‘q — gateway yo‘li kabinet bilan) |
| Admin: holat, tarix, bekor qilish | `GET /admin/marketing-consents?phone=`, `POST /admin/marketing-consents/revoke` |
| Server darajasidagi filtr | RPC `lead.marketing-consent.recipients` — faqat `GRANTED` raqamlar |
| Yuborish paytidagi tekshiruv | notification-service: `customer_marketing` SMS har yuborishdan oldin lead-service filtridan so‘raladi (`marketing-consent.gate.ts`) — rozilik yo‘q → `SKIPPED`, lead-service javob bermasa → yuborilmaydi, `RETRY` |
| Yuborish oynasi 09:00–18:00 (Toshkent) | notification-service: `customer_marketing` turi `SMS_QUIET_WINDOWS` da — oynadan tashqarida keyingi 09:00 ga suriladi |

### Qoidalar

- Maydon yuborilmasa yoki `false` — ariza avvalgidek qabul qilinadi, rozilik **yozilmaydi** (mavjud xatti-harakat buzilmagan).
- `marketingConsent: true`, versiyasiz — joriy versiya yoziladi. Noma’lum versiya — **400**, lid ham yozilmaydi.
- Rozilik vaqti = lid qabul qilingan lahza (`granted_at` = `lead.consent_at`), tarixda `lead_id` bilan (TC4).
- Bekor qilingan raqam formada **yana belgilasa** — rozilik qayta beriladi (yangi faol harakat); belgilamasdan yangi ariza
  bekor qilingan holatni o‘zgartirmaydi.
- Bekor qilish manbalari: `UNSUBSCRIBE_LINK`, `SMS_STOP`, `CABINET`, `ADMIN`. Takror bekor qilish — o‘zgarishsiz (tarixga yozilmaydi).
- Tranzaksion SMS (kirish kodi, buyurtma holati, tasdiq havolasi, 13-qoida SMS) bu roziliklarga **bog‘liq emas**.

### Token

`<rozilik id>.<HMAC-SHA256(MARKETING_UNSUBSCRIBE_SECRET, "be108-unsubscribe:<id>"), base64url, 32 belgi>`. Bazada
saqlanmaydi, raqam tokenga kirmaydi, gateway logida yashiriladi (`redactUrl`). Taqqoslash `timingSafeEqual`. Noto‘g‘ri imzo, sozlanmagan kalit va yo‘q rozilik —
bir xil 404. Havola sahifasi avval `GET` (niqoblangan raqam `****4567`, holat), mijoz tugmani bossa `POST` — messenjer yoki
antivirus havolani oldindan ochsa obunadan chiqib ketmaydi.

### Server darajasidagi filtr (qabul mezoni)

Mijozlarga reklamani takroriy xarid kampaniyasi yuboradi ([BE-109](BE-109-TAKRORIY-KAMPANIYA.md), sukutda o‘chiq); C6.8/BE-87
ommaviy xabari — faqat sotuvchilarga. Filtr servisi [taklif]:

```
RPC { cmd: 'lead.marketing-consent.recipients' }  { phones: string[] }   (≤ 5000 bir so‘rovda)
→ { recipients: [{ phone, unsubscribeUrl }], excluded: number }
```

**Ikki qatlam:** (1) kampaniya qabul qiluvchilarni filtrdan oladi; (2) notification-service `customer_marketing` turidagi
har SMS ni **yuborish paytida** (shu jumladan 09:00 ga surilganlarni ham) filtrdan qayta tekshiradi. Kampaniya 1-qadamni
unutsa ham, yoki mijoz SMS navbatda turganda (masalan 18:30 → 09:00) obunadan chiqsa ham reklama ketmaydi (TC1, TC2).
Tekshiruvchi sozlanmagan yoki faqat SMS bo‘lmagan kanal — yuborilmaydi (xavfsiz tomonga).

Mijozga reklama yuboradigan har qanday kelajak yo‘l (kampaniya):
1. qabul qiluvchilarni **faqat** shu RPC dan oladi (roziliksiz/obunadan chiqqan raqam qaytmaydi — TC1, TC2);
2. SMS matniga `unsubscribeUrl` ni qo‘shadi;
3. bildirishnomani `type: CUSTOMER_MARKETING_NOTIFICATION_TYPE` (`'customer_marketing'`) bilan yaratadi —
   notification-service 18:00–09:00 da yubormaydi, keyingi 09:00 ga suradi (TC3).

## Frontend uchun API

| Usul | Yo‘l | Kim | Izoh |
|---|---|---|---|
| GET | `/marketing-consent` | ochiq | `{ version, text, provisional }` — formadagi katakcha matni |
| POST | `/leads` | ochiq | + `marketingConsent?`, `marketingConsentVersion?` |
| POST | `/storefront/orders` | ochiq | + `marketingConsent?`, `marketingConsentVersion?` |
| GET | `/marketing-consent/unsubscribe/{token}` | ochiq | `{ phoneMasked, subscribed }`; 404 — havola noto‘g‘ri |
| POST | `/marketing-consent/unsubscribe/{token}` | ochiq | `{ phoneMasked, subscribed: false, alreadyUnsubscribed }` |
| GET | `/admin/marketing-consents?phone=+998…` | ADMIN, SUPERADMIN | holat, versiya, vaqtlar, tarix (oxirgi 100) |
| POST | `/admin/marketing-consents/revoke` | ADMIN, SUPERADMIN | `{ phone, note? }`; auditda (`lead.marketing-consent.revoke`, raqam niqoblangan) |
| POST | `/webhooks/sms/inbound` | SMS provayderi | `{ from, text }` + `X-Sms-Signature` [taklif] |

Katakcha **oldindan belgilanmagan** va oferta/maxfiylik roziligidan (`consentVersion`) **alohida** bo‘lishi kerak [taklif].

## Sozlamalar (`.env.example`)

- `MARKETING_UNSUBSCRIBE_URL` — sayt sahifasi (https), havola `<url>/<token>`.
- `MARKETING_UNSUBSCRIBE_SECRET` — kamida 32 belgi. O‘zgartirilsa eski havolalar ishlamay qoladi. Biri bo‘sh — havola
  berilmaydi (`unsubscribeUrl: null`), filtr baribir ishlaydi. **Prodda kampaniya boshlanishidan oldin majburiy** [taklif].
- `SMS_INBOUND_WEBHOOK_SECRET` — kamida 16 belgi; bo‘sh — webhook yopiq (401).

## [taklif]lar

1. **Rozilik matni** `marketing-2026-12-22-taklif` — vaqtinchalik (`provisional: true`). Yakuniy matn yuristdan (EQ-29).
2. **STOP so‘zlari**: birinchi so‘z `STOP` yoki `СТОП` (katta-kichik harf, oxiridagi tinish belgisi farqsiz). Provayder
   (kiruvchi SMS shakli, imzo usuli) kelishilgach webhook shu shaklga moslanadi.
3. **Tekshiruvga tushgan ariza** (bir IP/qurilmadan ko‘p ariza — bot gumoni) — rozilik yozilmaydi: begona raqamlarni
   reklamaga yozib qo‘yish yo‘li yopiladi. Nazoratchi lidni chiqarsa ham rozilik avtomatik tiklanmaydi.
4. **Sotuvchi API lidi** (`POST /partner/leads`) — rozilik maydoni yo‘q: mijozning o‘z harakati isbotlanmaydi.
5. **Kabinet manbai** — RPC tayyor, gateway yo‘li mijoz kabineti (login) bilan qo‘shiladi.
6. **Yuborish oynasi** — ommaviy xabar oynasi bilan bir xil (`SMS_QUIET_HOURS` 18:00–09:00); 18:00 ning o‘zi oynaga kiradi.
7. **Kampaniya yo‘li** — BE-109 (yuqoridagi 3 qadam bilan).
8. **Ochiq formadan qayta rozilik**: STOP/admin orqali chiqqan raqam ochiq formada (boshqa odam ham yuborishi mumkin) yana
   belgilasa — rozilik qayta beriladi. Muqobil: `SMS_STOP`/`ADMIN` bekor qilishini faqat tasdiqlangan yo‘l (SMS tasdiq,
   kabinet) qaytarsin — ega/yurist qarori kerak.
9. **Roziligi yo‘q raqamdan STOP** — hech narsa yozilmaydi (bu raqamga reklama baribir ketmaydi).
10. Tekshiruvga tushgan lid nazoratchi tomonidan chiqarilsa rozilikni tiklash (versiyani lidda saqlash) — keyingi ish.

## EQ-29 (yurist matni) kelgach qoladigan ish

1. `MARKETING_CONSENT_TEXTS` ga yangi versiya qo‘shish (masalan `marketing-2027-01-15`, `provisional: false`), eski
   versiyani **o‘chirmaslik** (eski roziliklar matni shu yerdan topiladi).
2. `MARKETING_CONSENT_CURRENT_VERSION` ni yangi versiyaga o‘tkazish; `npm run contract:export`.
3. Yurist talab qilsa: vaqtinchalik versiya bilan olingan roziliklarni qayta so‘rash (masalan, ular uchun filtrga
   `textVersion` sharti) — yurist qaroriga bog‘liq.
4. Frontend formadagi matnni `GET /marketing-consent` dan oladi — kod o‘zgarishi kerak emas.

## Testlar

| TC | Test |
|---|---|
| TC1 Rozilik yo‘q → kampaniya qabul qiluvchilarida yo‘q | `apps/lead-service/src/marketing-consent.integration.spec.ts` — «TC1 / qabul mezoni»; `customer-marketing-sms.integration.spec.ts` — yuborish paytida |
| TC2 Obunadan chiqdi → keyingi kampaniyada yo‘q | o‘sha fayl — «TC2», STOP, admin bekor qilish; `customer-marketing-sms.integration.spec.ts` — navbatdagi SMS 09:00 da ketmaydi |
| TC3 18:30 da yuborish → ertasi 09:00 | `apps/notification-service/src/customer-marketing-sms.integration.spec.ts`, `sms-quiet-hours.spec.ts` |
| TC4 Versiya va vaqt saqlangan | `marketing-consent.integration.spec.ts` — «TC4» |

Qo‘shimcha: token soxtaligi, noma’lum versiya → 400 (lid yozilmaydi), maydonsiz ariza o‘zgarmagan, qayta rozilik,
kabinet RPC, tekshiruvga tushgan ariza, filtr chegarasi; `marketing-consent.spec.ts` (sof funksiyalar);
`sms-inbound-webhook.controller.spec.ts` (imzo, 400).
