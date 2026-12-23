# BE-118: Pullik saqlash — sekin tovar uchun optovik hisobidan to‘lov (TZ 6.6 OMB-9)

Ega qarori (2026-12-23): sotilmay 90 kundan ko‘p turgan tovar uchun bir dona, kuniga so‘mda; summa superadmin
sozlamasida, kiritilmaguncha o‘chiq. `[taklif]` — ega yoki buxgalter tasdiqlashi kerak.

## Qanday ishlaydi

1. **inventory** har soat 20-daqiqada bugungi (Toshkent) kun sanalganini tekshiradi. Sanalmagan bo‘lsa, sotilmayotgan
   partiyalarni BE-98 hisobi (`StaleLotsService.staleLots`) bilan sanab, optovik bo‘yicha bitta
   `inventory.storage.daily` hodisasini outboxga yozadi. Hodisada partiya va dona bor, narx yo‘q.
2. **finance** kun narxini topadi va optovik hisobidan yechadi: `STORAGE_FEE` jurnali (`WHOLESALER` −summa,
   `PLATFORM_SERVICE` +summa) va partiya qatorlari (`finance.storage_charge`) bitta tranzaksiyada.
3. **Dushanbalik akt** (BE-33) davr oxirigacha yozilgan, hali aktga kirmagan kunlarni biriktiradi. Akt, PDF, kabinet
   ro‘yxati va paneldagi jami shu bitta jadvaldan, shuning uchun summa hamma joyda bir xil.

## Hisob qoidalari

- **90 kun — BE-98 ta’rifi bilan aynan bir xil:** `bugun − max(qabul kuni, SKU ning oxirgi sotuvi) ≥ 90`, holati
  `ON_SALE`. 90-kun kiradi. Kabinetdagi «Sotilmayotgan tovar» ro‘yxatidagi partiyalar — haq olinadigan partiyalar.
- **Sotuv SKU bo‘yicha.** SKU dan bitta dona sotilsa ham uning hamma partiyasi 90 kunga hisobdan chiqadi (BE-98 qoidasi).
- **Kun narxi — o‘sha kun boshida (00:00 Toshkent) amaldagi sozlama.** Kun o‘rtasida kiritilgan narx ertangi kundan.
  Sozlamaga o‘tmish sanasi kiritib bo‘lmaydi, shuning uchun orqaga hisoblanmaydi va yozilgan kun o‘zgarmaydi.
- **O‘chirish** — 0 kiritish. Yozilgan haq qoladi.
- **Bir kun bir marta:** inventory da (kun, optovik) kaliti hodisa bilan bitta tranzaksiyada; finance da `processOnce`,
  jurnalning `storage:<optovik>:<kun>` kaliti va `storage_charge` ning (optovik, kun, partiya) kaliti.
- **O‘tkazib yuborilgan kun** (inventory butun kun ishlamagan) keyingi ishga tushishda to‘ldiriladi, 31 kungacha. 90 kun
  o‘sha kunga nisbatan sanaladi; dona — hozir ham turgani, o‘sha kundan beri qo‘shilgani (qaytgan posilka, qo‘lda kirim)
  ayirilgan. Hisob faqat kam chiqishi mumkin, ortiq emas.
- **finance yoki RabbitMQ to‘xtasa** hodisa navbatda (outboxda) kutadi. finance ishlab, bazasi 30 soniyadan ko‘p javob
  bermasa — hodisa DLQ ga tushadi va o‘zi qaytmaydi: `finance_queue_v2.dlq` ni qayta yuborish kerak
  ([NAVBATCHI 4.4](runbooks/NAVBATCHI.md#44-dlq-osdi)). Takror yuborish xavfsiz.

| Dona | Haq | Sabab |
| --- | --- | --- |
| Band qilingan (buyurtma, hali topshirilmagan) | olinadi | Omborda turibdi, BE-98 `onHand` ga kiradi |
| Qaytarib olish so‘ralgan yoki kuni belgilangan | olinadi, OT-akt bilan topshirilguncha | Joy band |
| Topshirilgan, hisobdan chiqarilgan | olinmaydi | Omborda yo‘q |
| Brak (qabulda yoki saralashda) | olinmaydi | Sotuv qoldig‘ida emas |
| Muddati sabab sotuvdan chiqqan (`WITHDRAWN`) | olinmaydi | BE-98 ro‘yxatiga kirmaydi |
| Mijozdan qaytayotgan posilka | olinmaydi | Omborda yo‘q; sotuvi SKU ni 90 kunga chiqargan |

## Akt, bank fayli, qarz

- `O‘tkaziladi = tovarlar jami − oldingi qarz − saqlash xizmati`, 0 dan kam emas (oxirida erta to‘lov ham ayriladi —
  [BE-120](BE-120-ERTA-TOLOV.md)). PDF da saqlash qatorlari
  (partiya, kunlar, dona × kun × narx) va jami alohida.
- **Haq to‘lovdan katta bo‘lsa** — BE-33 dagi qaytarish qarzi qoidasi: akt `NETTED`, o‘tkazma yo‘q, yopilmagan qismi
  (`carriedDebt`) balansda qarz bo‘lib qoladi va keyingi aktdan ushlanadi. Avval eski qarz, keyin saqlash yopiladi.
- **Sotuvi yo‘q optovikka** ham akt tuziladi: tovarlar 0, faqat saqlash. Bank rekviziti bo‘lmasa ham boshqalarning bank
  fayli to‘silmaydi, davr ham yopilmaydi. Shu hafta qayta ishga tushirilsa, kechikkan sotuv shu aktga qo‘shiladi.
- **Eski haftaning fayli olinmagan bo‘lsa** (faqat saqlash bo‘lgani uchun bo‘sh), uning akti keyingi bank fayli paytida
  `NETTED` bo‘ladi va qarzi o‘sha to‘lovdan ushlanadi. O‘tkaziladigan puli bor eski aktga tegilmaydi.
- **Bank faylida** saqlash alohida to‘lov qatori emas: har qator — pul o‘tkazmasi, bank uni optovikka to‘lov deb
  bajarardi. Summa ayirilgan holda chiqadi, to‘lov maqsadida «saqlash xizmati N so‘m ushlangan» yoziladi [taklif].
- Akt tuzilgandan keyin yozilgan (kechikkan) kun keyingi aktga tushadi. Qaytarish muddati (EQ-10) sozlanmagan bo‘lsa akt
  tuzilmaydi, haq esa hisobda yig‘ilib turadi.
- Komissioner hisobotida (BE-125) saqlash ustuni faqat haq bo‘lganda chiqadi; `outstandingDebt` saqlash qarzini ham
  o‘z ichiga oladi.

## API

| Yo‘l | Kim | Nima |
| --- | --- | --- |
| `GET /wholesaler/services?settlementId=&from=&to=&page=&limit=` | optovik (faqat o‘ziniki) | Kunlar ro‘yxati: `type: STORAGE`, `day`, `quantity`, `unitPrice`, `amount`, `settlement {id, number}` yoki null, `lots[]`. Yuqorida `unitPrice` (bugungi narx, null — o‘chiq), `amount` (filtr jami), `notInActAmount` |
| `GET /wholesaler/settlements`, `/{id}`, admin `/admin/finance/settlements`, `/{id}` | avvalgidek | Yangi maydonlar: `storageAmount`, `storage[]`, `payoutAmount`, `carriedDebt` |
| `GET /wholesaler/stock/stale-lots`, `GET /admin/inventory/stale-lots` | avvalgidek | Yangi `totalOnHand` — haq olinadigan dona. Partiya bir necha yacheykaga bo‘lingan bo‘lsa `onHand` dan katta |
| `GET /wholesaler/dashboard` | optovik | `money.storageFees` — jami yechilgan; `payable` dan ayirilgan, manfiy bo‘lishi mumkin |
| `GET/PUT /admin/finance/settings` | o‘zgartirish — SUPERADMIN | Yangi kalit `storage_fee_per_unit_day` |
| `GET /admin/finance/legal/commission-report` (va PDF) | avvalgidek | `acts[].storageAmount`, `totals.storageAmount`, `debtIncludesStorage` |

Tekshirish: `GET /wholesaler/services?settlementId=<akt>` dagi `amount` = aktdagi `storageAmount`.

Frontend uchun: `totalAmount` — tovarlar jami; o‘tkaziladigan summani o‘zi hisoblamasin, `payoutAmount` ni olsin.
`debtDeducted` endi faqat qaytarish qarzi emas — yorliq «Oldingi qarz».

## Sozlama

`storage_fee_per_unit_day` — butun so‘m, 0–100 000 (yuqori chegara ortiqcha noldan himoya [taklif]). Seed yo‘q. Izoh va
audit bilan, boshqa moliya sozlamalari kabi (BE-27). Yangi env yo‘q.

## Soliq (BE-104) [taklif — buxgalter tasdiqlaydi]

Saqlash haqi — platforma o‘z xizmati uchun olgan daromad, shuning uchun **aylanma solig‘i bazasiga va 5 mlrd chegarasi
hisobiga kiradi**. Tan olinadigan kun — saqlangan kun (pul ushlangan yoki o‘tkazilgan kun emas). Hisobotda alohida qator:
«Saqlash xizmati (optoviklardan)». Bazaga kirmasin desa: `TURNOVER_BASE_LINES` dan `STORAGE_FEE` ni olib, `platform`
solishtiruviga alohida qo‘shish kerak (rad to‘lovi kabi), aks holda solishtiruvda farq chiqadi.

BE-46 `platformShare` (bir sotuvga hissa) ga kirmaydi: u sotuvga bog‘liq emas.

## [taklif]lar

1. 90-kun kiradi (≥ 90), ta’rif BE-98 bilan bir xil; bitta sotuv SKU ni 90 kunga chiqaradi.
2. Band qilingan va qaytarib olish so‘ralgan dona uchun haq olinadi; brak va `WITHDRAWN` uchun — yo‘q.
3. Narx o‘zgarishi ertangi kundan; orqaga hisob yo‘q.
4. Yetmagan haq — keyingi aktga qarz; sotuvi yo‘q optovikka ham haftalik akt.
5. Avval eski qarz, keyin saqlash yopiladi (jami summaga ta’sir qilmaydi, faqat ko‘rinishga).
6. Bank faylida alohida qator emas, to‘lov maqsadida matn.
7. O‘tkazib yuborilgan kun 31 kungacha to‘ldiriladi, shubhali dona optovik foydasiga.
8. Soliq bazasiga kiradi, saqlangan kunda.

## Ochiq savollar

- **Ega:** bitta dona sotilishi SKU ning hamma qoldig‘ini 90 kunga bepul qiladi. Haq faqat sotilgan donaga
  kamaysinmi? Bunda ta’rif BE-98 dan ajraladi.
- **Ega:** qaytarib olish so‘ralgandan keyin haq to‘xtasinmi (masalan, ombor kunni kechiktirsa)?
- **Ega:** sotuvi to‘xtagan optovikda qarz yig‘ilib boradi. Tovarni topshirishdan oldin qarzni talab qilish kerakmi?
- **Yurist:** komissiya shartnomasida saqlash haqi va narx o‘zgarishi haqida band bormi. Narx kiritilishidan oldin
  optoviklarni ogohlantirish kerak bo‘lishi mumkin — hozir alohida xabar yo‘q.
- **Buxgalter:** saqlash xizmati uchun optovikka alohida hisob-faktura (ESF) kerakmi. BE-125 ESF ma’lumotida yo‘q.
- Yacheykalarga bo‘lingan partiyada (BE-59) `GET /wholesaler/stock/lots` va qaytarib olish so‘rovi faqat bitta bo‘lakni
  ko‘radi — bu kartadan oldingi kamchilik, bu yerda tuzatilmadi. Saqlash haqi hamma bo‘lakni sanaydi.
- Xato hisoblangan kunni qaytarish (storno) yo‘li yo‘q: e’tiroz (BE-46) matn bilan hal qilinadi, summa o‘zgarmaydi.

## Baza va deploy

- finance `1800000118000-be118-storage-fee`: `finance.storage_charge`; `wholesaler_settlement.storage_amount`,
  `carried_debt`; ledger CHECK lariga `STORAGE_FEE`. Haq yozilgan bo‘lsa `down` to‘xtaydi.
- inventory `1800000118000-be118-storage-day`: `inventory.storage_day`, `inventory.storage_day_count`.
- **finance-service inventory-service bilan birga yoki oldin yangilansin:** eski finance bu hodisani tashlab yuboradi.
  Narx kiritilmagan paytda buning zarari yo‘q. api-gateway ham birga (akt summasi `payoutAmount` dan).
- Narxni hamma servis yangilangandan keyin kiriting.

## Test serverda qo‘lda tekshirish

TC1 ni 10 kun kutmasdan tekshirish — o‘tkazib yuborilgan kunlar yo‘li bilan (faqat test bazasida, `psql`):

```sql
-- partiya 200 kun oldin qabul qilingan (100 dona, sotuvi yo‘q)
UPDATE inventory.inbound_shipment SET received_at = now() - interval '200 days' WHERE id = <postavka ID>;
-- narx 50 so‘m, 30 kun oldindan
INSERT INTO finance.setting (key, value, effective_from, changed_by)
VALUES ('storage_fee_per_unit_day', 50, now() - interval '30 days', 'test');
-- «oxirgi marta 10 kun oldin sanalgan»: keyingi ish (har soat 20-daqiqada) bugun va oldingi 9 kunni sanaydi
DELETE FROM inventory.storage_day;
DELETE FROM inventory.storage_day_count;
INSERT INTO inventory.storage_day (day) VALUES ((now() AT TIME ZONE 'Asia/Tashkent')::date - 10);
```

Qaytarish muddati (Moliya → Hisob-kitob sozlamalari) kiritilgan bo‘lsin, aks holda akt tuzilmaydi.

1. **TC1:** keyingi soat 20-daqiqadan keyin optovik `GET /wholesaler/services` — 10 kun, `amount` 50 000. Moliya
   `POST /admin/finance/settlements/run` (dushanbadan keyin) — aktdagi `storageAmount` shu akt bo‘yicha
   `GET /wholesaler/services?settlementId=<akt>` dagi `amount` ga teng, PDF da «Saqlash xizmati». Joriy hafta kunlari
   keyingi aktga tushadi, shuning uchun 50 000 ikki aktga bo‘linishi mumkin.
2. **TC2:** shu SKU dan bittasini Elchi’ga topshiring — ertasi kuni ro‘yxatda bu tovar yo‘q. OT-akt bilan 40 dona
   topshirilsa — ertadan 60 dona uchun.
3. **O‘chiq:** `PUT /admin/finance/settings/storage_fee_per_unit_day` ga 0 — ertadan yangi qator yo‘q.

## Testlar

- `apps/finance-service/src/ledger/storage-fee.integration.spec.ts` (PostgreSQL): TC1, TC2, o‘chiq holat, narx
  o‘zgarishi, takror va parallel, qarz, akt tartibi, sotuvsiz optovik, qayta ishga tushirish, kabinet, BE-104, migratsiya.
- `apps/inventory-service/src/storage-day.integration.spec.ts` (PostgreSQL): 90-kun chegarasi, TC2, bron, qaytarish, brak,
  takror, yarim yiqilgan va o‘tkazib yuborilgan kun, bo‘lingan partiya.
- `apps/api-gateway/src/wholesaler-cabinet/wholesaler-services.spec.ts`: kirish huquqi va filtr.
