# 9-qoida: buyurtmasi yakunlangan liddan keyingi ariza yangi lid ochadi (BE-50; TZ 5-bo‘lim 9-qoida, EQ-04)

> **BE-141 (ega qarori 2026-12-23) dan keyin:** bu hujjatdagi «avvalgi lidga qo‘shiladi» qatorlari faqat **shu sotuvchining**
> takror arizasiga tegishli. Boshqa sotuvchining arizasi doim o‘z lidi; «Rad etildi» dan keyingi ariza darhol yangi lid.
> Joriy qoida — `docs/BE-141-BOGLANGAN-LIDLAR.md`.

## Muammo

9-qoida (BE-12): bir raqam va bir mahsulotdan 30 kun ichida kelgan ariza yangi lid ochmaydi — avvalgi lidga qo‘shiladi
(`MERGED`). Avvalgi lid «Tasdiqlangan» bo‘lsa, operator qo‘ng‘iroq qilmaydi: lid navbatda emas.

Shu sababli posilkasini olgan, rad etgan yoki buyurtmasi bekor bo‘lgan mijoz 30 kun ichida yana ariza qoldirsa, uning
arizasi hech kimga ko‘rinmasdi. Bu — yo‘qotilgan sotuv.

EQ-04 (ega savollari, 2-savol) ga javob yo‘q. Shuning uchun qoida [taklif] sifatida Uzum Market’ga o‘xshash qilindi:
**yakunlangan buyurtma — yopilgan xarid, keyingi ariza — yangi xarid**. Qoidani sozlamada o‘chirish mumkin. Ochiq
savollar oxirida.

## Qoida

Shu raqam va mahsulotdagi avvalgi lid (oyna — oxirgi arizadan 30 kun, faol lid yoshidan qat’i nazar) bo‘yicha qaror
(`apps/lead-service/src/lead-rules.ts`, `duplicateDecision`):

| Avvalgi lid | Yangi ariza |
| --- | --- |
| yo‘q | yangi lid |
| «Yangi», «Bron», «Qayta qo‘ng‘iroq» | avvalgi lidga qo‘shiladi (9-qoida) |
| «Tasdiqlangan», buyurtma **ochiq** | avvalgi lidga qo‘shiladi; BE-96 nazoratchiga «Mijoz qayta so‘ragan» signali |
| «Tasdiqlangan», buyurtma **yakunlangan** | **yangi lid, yangi sotuvchiga** (BE-50) |
| «Rad etildi» | 3 kun ichida qo‘shiladi, keyin yangi lid (10-qoida, o‘zgarmagan) |
| «Aloqa bo‘lmadi», «Yaroqsiz» | avvalgi lid qayta ochiladi (10-qoida, o‘zgarmagan) |

BE-50 faqat «Tasdiqlangan» qatorini o‘zgartirdi. Qolgan qatorlar avvalgidek ishlaydi.

### Buyurtma holatlari — aniq ro‘yxat

Holatlar — `LeadOrderStatus` (`libs/common/src/dto/order-events.dto.ts`, TZ T5 holatlar mashinasi). Nomlar checkout
«Buyurtmalar» ekranidagi bilan bir xil.

**Yakunlangan** (`FINISHED_ORDER_STATUSES`) — yangi lid:

| Holat | Nomi | Guruh |
| --- | --- | --- |
| `DELIVERED` | Yetkazildi | mijoz posilkani oldi |
| `REMITTED` | Pul o‘tkazildi | mijoz posilkani oldi |
| `RETURN_REQUESTED` | Qaytarish so‘raldi | mijoz posilkani oldi |
| `SETTLED` | Yopildi | mijoz posilkani oldi |
| `REFUSED` | Rad etildi | mijoz posilkani olmadi |
| `RETURNING` | Qaytmoqda | posilka qaytmoqda |
| `RETURNED_GRADED` | Qaytib keldi | posilka qaytdi |
| `CANCELLED` | Bekor qilindi | buyurtma bekor |

**Ochiq** — avvalgi lidga qo‘shiladi:

| Holat | Nomi |
| --- | --- |
| `CONFIRMED` | Tasdiqlandi |
| `PICKING` | Yig‘ilmoqda |
| `PACKED` | Qadoqlandi |
| `HANDED_TO_ELCHI` | Elchi’ga topshirildi |
| `IN_TRANSIT` | Yo‘lda |
| holati hali kelmagan (`order_status` bo‘sh) | yangi buyurtma, ochiq deb olinadi |

Ochiq ro‘yxat BE-96 ning «Mijoz qayta so‘ragan» ro‘yxati (`PROBLEM_ORDER_RULES.signalOpen`) bilan aynan bir xil.
Yakunlangan ro‘yxat — uning aynan to‘ldiruvchisi (unit testda tekshiriladi). Natijada har ariza e’tiborsiz qolmaydi:

- buyurtma ochiq — nazoratchiga signal ketadi;
- buyurtma yakunlangan — operatorga yangi lid tushadi.

### Buyurtma holati lead-service’ga qanday yetadi

Yangi maydon va migratsiya kerak bo‘lmadi. Holat lidda allaqachon bor (BE-28):

- checkout (BE-18) har o‘tishda `order.status.changed` hodisasini yuboradi;
- `LeadOrderService` uni qabul qiladi va lidga yozadi: `lead.order_id`, `order_status`, `order_status_at`,
  `delivered_at`, `refused_at`;
- eskirgan hodisa (kichik `occurredAt`) oxirgi holatni bosib ketmaydi, takror hodisa bir marta ishlanadi.

Ariza kelganda qaror shu `order_status` ni o‘qiydi. Qo‘shimcha RPC yo‘q.

## Yangi lid

- **Yangi sotuvchiga** [taklif]: lid arizani yuborgan sahifa (stream) sotuvchisiga yoziladi — 10-qoidaning «3 kundan
  keyin yangi lid» tarmog‘i bilan bir xil. Sayt buyurtmasida sotuvchi yo‘q.
- **Operator navbatida**: holat «Yangi», `next_attempt_at` = hozir, aloqa oynasi (2-qoida) yangidan boshlanadi.
- Odatdagi qoidalar o‘zgarmaydi: IP va qurilma chegarasi (tekshiruvga), qora ro‘yxat belgisi, «lid» postback va Meta
  CAPI hodisasi (yangi sotuvchiga).
- **Avvalgi lid o‘zgarmaydi**: «Tasdiqlangan» qoladi, buyurtmasi, bonuslari va statistikasi o‘z holicha.
- Keyingi ariza endi yangi faol lidga qo‘shiladi. Bitta raqam va mahsulotga ikkita faol lid ochilmaydi (LID-4).

## Lid tarixidagi havola

Mavjud tarix mexanizmi ishlatildi (`lead.lead_history`, dublikat qatoridagi kabi `field` + `new_value`). Ikkala lidga
bittadan yozuv qo‘shiladi, holat o‘zgarmaydi (`from_status` = `to_status`):

| Lid | `field` | `new_value` | Izoh (`note`) |
| --- | --- | --- | --- |
| yangi lid | `previous_lead` | `{leadId, orderId, orderStatus}` | «Avvalgi lid #123 buyurtmasi yakunlangan (Yetkazildi) — yangi ariza yangi lid (9-qoida)» |
| avvalgi lid | `repeat_lead` | `{leadId, streamId}` | «Mijoz yana ariza qoldirdi — yangi lid #456 ochildi: buyurtma yakunlangan (Yetkazildi), 9-qoida» |

API: izoh lid kartasining «Tarix» blokida ko‘rinadi (`GET /operator/leads/{id}`, `GET /admin/leads/{id}` →
`history[].note`). Shu kartaning `previousLeads` ro‘yxatida avvalgi lid buyurtma holati bilan allaqachon bor (BE-42).
Javob sxemasi o‘zgarmadi.

## Sayt buyurtmasi (`POST /storefront/orders`)

Qoida sotuvchi sahifasi bilan bir xil (`site-order.service.ts` → `duplicateDecision`):

- bitta tovar — yuqoridagi jadval;
- ko‘p tovarli savat — har tovar bo‘yicha tekshiriladi. Yakunlangan buyurtmali avvalgi lid «boshqa lid bor» deb
  belgilanmaydi. Har biriga havola yoziladi;
- SMS tasdiq [taklif]: yakunlangan buyurtmadan keyingi buyurtma oddiy yangi buyurtma kabi SMS havola olishi mumkin
  (avvalgi shartlar: SMS kutayotgan buyurtma yo‘q, qora ro‘yxatda emas, tekshiruvda emas). Tasdiqlanmasa, havola
  muddati tugagach operator navbatiga tushadi.

## Sozlama

Kalit lid qoidalari sozlamasida (BE-48, `/admin/settings/leads`), chunki 9-qoida — 5-bo‘lim qoidasi:

| Kalit | Qoida | Birlik | Sukut | Qiymat |
| --- | --- | --- | --- | --- |
| `finished_order_new_lead` | 9 | `FLAG` (yangi birlik) | 1 | 1 — yangi lid (BE-50), 0 — eski tartib (qo‘shiladi) |

- `GET /admin/settings/leads` — 13-kalit. Qatori yo‘q bo‘lsa — kod sukuti (`value: 1`, `current: null`).
  Migratsiya qatori qo‘shilmadi: qoida deploy paytidan ishlaydi.
- `PUT /admin/settings/leads/finished_order_new_lead` (faqat superadmin, izoh majburiy, auditda):
  - `{"value": 0, "comment": "…"}` — qoidani o‘chiradi;
  - `effectiveFrom` bilan rejalashtirish mumkin;
  - 0 va 1 dan boshqa qiymat — `400`, xabar `finished_order_new_lead 0–1 (0 — o‘chiq, 1 — yoqiq) …`.
- Qiymat ariza paytida kuchga kirgan qatordan olinadi (BE-48 vaqt chizig‘i, 30 soniyalik kesh).
- Yo‘l-yo‘lakay tuzatish: `checkSettingValue` endi faqat son yoki sonli matnni qabul qiladi (BE-65 dagi kabi).
  Oldin RPC orqali kelgan `null` va `""` 0 ga, `true` 1 ga aylanib o‘tib ketardi. 0 — qoidani o‘chiradigan qiymat
  bo‘lgani uchun bu muhim.

30 kunlik oyna sozlamaga chiqarilmadi: u 9-qoidaning raqami, EQ-04 javobini kutadi (BE-48 dagi kabi).

## API o‘zgarishi (`docs/openapi.json`)

Faqat qo‘shimcha:

- `LeadRuleSettingKey` enumi: `finished_order_new_lead`;
- `LeadRuleSettingUnit` enumi: `FLAG` (0 yoki 1). FE-14 sozlamalar ekrani buni o‘chirib-yoqish tugmasi qilib ko‘rsatadi.

Yangi endpoint, maydon va xato kodi yo‘q. `POST /leads`, `POST /storefront/orders` va `POST /partner/leads` javobi
o‘zgarmadi: yangi lidda `duplicate: false`.

## [taklif] qarorlar (EQ-04 javobi kutilmoqda)

1. **Yakunlangan buyurtmadan keyingi ariza — yangi lid.** Uzum Market’da har buyurtma alohida: oldingisi yetkazilgan
   yoki bekor bo‘lsa, yangisi yangi xarid sifatida ishlanadi.
2. **«Yakunlangan» — BE-96 ochiq ro‘yxatining to‘ldiruvchisi.** «Qaytarish so‘raldi» ham yakunlangan: mijoz posilkani
   olgan, ochiq buyurtma yo‘q. Qo‘shilsa, hech kim qo‘ng‘iroq qilmasdi (BE-96 bu holatda signal bermaydi).
3. **Faqat «Tasdiqlangan» lidga.** Buyurtma faqat tasdiqlangan liddan yaratiladi. Boshqa holatdagi lidning eski
   buyurtma holati qarorga ta’sir qilmaydi.
4. **Yakunlangandan keyin kutish muddati yo‘q.** Yetkazilgan kuni kelgan ariza ham yangi lid. Oyna 30 kun —
   o‘zgarmagan.
5. **Yangi lid yangi sotuvchiga** — arizani keltirgan sahifa egasiga (10-qoida bilan bir xil).
6. **Havola — tarix yozuvi**, `previous_lead_id` ustuni emas. Migratsiya va API sxemasi o‘zgarmaydi. Karta izohda va
   `previousLeads` ro‘yxatida ko‘rsatadi.
7. **Sozlama sukuti — yoqiq.** Ega eski tartibni tanlasa, superadmin deploysiz o‘chiradi.
8. **Sayt SMS tasdig‘i** — oddiy yangi buyurtma kabi (rad etilgan posilkadan keyin ham).

## Testlar

- `apps/lead-service/src/lead-rules.spec.ts` — BE-50 bloki:
  - yakunlangan ro‘yxat BE-96 ochiq ro‘yxatining to‘ldiruvchisi;
  - TC1 (yetkazildi → yangi lid va havola), TC2 (hamma ochiq holat va holatsiz → qo‘shiladi), TC3 (bekor, rad, qaytish,
    pul o‘tkazildi, yopildi → yangi lid);
  - sozlama o‘chiq → qo‘shiladi; boshqa holatdagi lid — ta’sir yo‘q;
  - izohlar matni.
- `apps/lead-service/src/lead-rule-settings.spec.ts` — kalit (9-qoida, `FLAG`, 0–1), `null`/`""`/`true` → 400,
  vaqt chizig‘i.
- `apps/lead-service/src/lead-finished-order.integration.spec.ts` — haqiqiy PostgreSQL, hamma migratsiya, holat
  haqiqiy `order.status.changed` yo‘li (`LeadOrderService`) bilan. 11 test:
  - `POST /leads`:
    - TC1: «Yetkazildi», 10 kundan keyin boshqa sotuvchidan → yangi lid sotuvchi 43 ga, ikkala tarixda havola,
      «lid» postback; `takeNext` aynan shu lidni beradi; keyingi ariza shu yangi lidga qo‘shiladi;
    - TC2: «Yo‘lda» → qo‘shiladi, BE-96 signali bor, navbat bo‘sh;
    - ochiq holatlar va holatsiz → qo‘shiladi;
    - TC3: bekor, rad + qaytish, pul o‘tkazildi → yangi lid;
    - sozlama 0 → eski tartib, 1 → yangi lid;
    - 30 kundan eski → havolasiz yangi lid;
  - sayt buyurtmasi:
    - TC1: yetkazildi → yangi SITE lid, qo‘ng‘iroq, havola, navbatda;
    - TC2/TC3: yo‘lda → qo‘shiladi, bekor → yangi lid;
    - ko‘p tovarli savat;
    - SMS.
- `apps/lead-service/src/lead-rule-settings.integration.spec.ts` — 13-kalit qatorsiz, kod sukuti.
- `apps/api-gateway/src/admin/admin-lead-settings.http.spec.ts` — `GET` da 13 kalit, `PUT 0` → 200 va audit,
  `PUT 2` → 400.

Ishga tushirish:

```bash
TEST_DATABASE_URL=postgresql://.../marketplace_test npx jest lead-finished-order.integration --runInBand
```

## Test serverda qo‘lda tekshirish

1. Sotuvchi sahifasidan ariza qoldiring, operator tasdiqlasin. Buyurtma «Yetkazildi» gacha borsin (yoki bekor
   qilinsin).
2. Shu raqam bilan shu mahsulotga boshqa sahifadan (yoki saytdan) yana ariza qoldiring. Kutiladi:
   - javobda `duplicate: false`;
   - yangi lid «Keyingi lid» da chiqadi;
   - kartaning «Tarix» blokida «Avvalgi lid #… buyurtmasi yakunlangan (…)» izohi;
   - avvalgi lid tarixida «Mijoz yana ariza qoldirdi — yangi lid #… ochildi».
3. Buyurtma «Yo‘lda» bo‘lsa, ariza avvalgi lidga qo‘shiladi (`duplicate: true`). Nazoratchining muammoli buyurtmalarida
   «Mijoz qayta so‘ragan» chiqadi.
4. `PUT /admin/settings/leads/finished_order_new_lead` `{"value": 0, "comment": "Sinov"}` dan keyin 2-qadam yana
   qo‘shiladi. `{"value": 1, …}` bilan qaytaring.

## Deploy

- Migratsiya yo‘q.
- Xizmatlar: `lead-service` va `api-gateway` (Swagger enumlari). `libs/common` ikkalasida.
- Tartib muhim emas. Gateway oldin chiqsa, `PUT …/finished_order_new_lead` eski lead-service’dan «noma’lum sozlama»
  (400) oladi — zararsiz.

## Ochiq savollar (EQ-04, ega uchun)

1. Posilkasi yetkazilgan, rad etilgan yoki buyurtmasi bekor bo‘lgan mijozning 30 kun ichidagi yangi arizasi yangi
   lidmi? Taklif: ha. Yo‘q bo‘lsa — `finished_order_new_lead` = 0.
2. Qaysi holatlar «yakunlangan»? Xususan:
   - «Qaytarish so‘raldi» — taklif: yakunlangan;
   - «Rad etildi» (mijoz posilkani olmadi) — yangi lid emas, tekshiruvga yoki qora ro‘yxat hisobiga tushsinmi? Taklif:
     yangi lid, operator gaplashadi.
3. Yangi lid kimga — arizani keltirgan yangi sotuvchigami yoki birinchi sotuvchigami? Taklif: yangi sotuvchiga.
4. Yakunlangandan keyin kutish muddati kerakmi? Masalan, yetkazilgan kuni kelgan ariza — adashib bosilgan bo‘lishi
   mumkin. Taklif: yo‘q.
5. Rad etilgan posilkadan keyin saytdan SMS bilan tasdiqlash mumkinmi yoki faqat operator qo‘ng‘irog‘imi? Taklif: SMS
   mumkin (oddiy yangi buyurtma kabi).
6. 9-qoida oynasi (30 kun) va 10-qoidaning 3 kuni sozlamaga chiqarilsinmi?
