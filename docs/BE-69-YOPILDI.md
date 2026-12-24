# Buyurtmani «Yopildi» (SETTLED) holatiga o‘tkazish (BE-69; TZ T5, EQ-18 [taklif])

## Qisqacha

- «Pul o‘tkazildi» (`REMITTED`) buyurtma **qaytarish muddati tugagach** «Yopildi» (`SETTLED`) bo‘ladi va o‘tishlar
  jurnaliga yoziladi. Bu — EQ-18 ning **B varianti** [taklif]. Ega javobi yo‘q, shuning uchun Uzum Market’ga o‘xshash
  qilindi: muddat ichida mijoz qaytara oladi, muddat tugagach buyurtma yopiladi.
- Shartni checkout-service o‘zi tekshiradi: `LeadOrderSettleService` har soatda bir marta, bitta nusxada ishlaydi.
- Muddat — mavjud `RETURN_WINDOW_DAYS` (sukut 10 kun). Qaytarish so‘rovi tekshiruvi ham aynan shu qiymat va shu
  ta’rifdan foydalanadi (`apps/checkout-service/src/return-window.ts`).
- `SETTLED` T5 da avvalgidek yakuniy holat: undan chiqish yo‘q, Elchi webhooki uni o‘zgartirmaydi.
- Pul harakati yo‘q. Migratsiya, yangi env va API o‘zgarishi yo‘q (`docs/openapi.json` qayta eksport — farq yo‘q).

## EQ-18: variantlar va tanlov

Kod o‘rganildi: moliyada pul qachon «ushlab turish»dan chiqadi va bu checkout holatlari bilan qanday bog‘liq.

| | A: moliya yozuvlari AVAILABLE bo‘lganda | **B: qaytarish muddati tugaganda** [taklif] |
| --- | --- | --- |
| Qachon | Elchi `paid` xabari moliya kutgan summaga teng kelganda (`ledger.service.ts`, `recordRemittance` → `makeAvailable`). Checkout’da **aynan shu xabar** `REMITTED` qo‘yadi | Elchi pulni o‘tkazgan (`REMITTED`) va birinchi yetkazilgandan `RETURN_WINDOW_DAYS` o‘tgan |
| `REMITTED` qancha turadi | Deyarli nol — holat ma’nosini yo‘qotadi | Qaytarish muddati tugaguncha |
| Qaytarish | Muddat hali ochiq — `SETTLED → RETURN_REQUESTED` o‘tishi kerak, «Yopildi» yakuniy bo‘lmaydi | Muddat tugagan — qaytarish mumkin emas, `SETTLED` yakuniy |
| Pul farqi | Summa mos kelmasa (`MISMATCH`, `PARTIAL`) pul HOLD da qoladi — buyurtma hech qachon yopilmaydi (FE-19 farqni izoh bilan yopish ham HOLD da qoldiradi) | Holat pul farqiga bog‘liq emas; farq moliyada alohida hal qilinadi (BE-46, FE-19) |
| T5 jadvali | O‘zgaradi | O‘zgarmaydi (`REMITTED → SETTLED` bor edi) |

**B tanlandi.** Sabablari:

1. A amalda `REMITTED` bilan bir lahzada yopardi: ikki holat bir xil ma’noga ega bo‘lib qolardi.
2. A da «Yopildi» buyurtmani yana qaytarish mumkin bo‘lardi — «yopildi» degan so‘zga zid.
3. Optovik akti (BE-33, `settlement.service.ts`) ham xuddi shu mantiq bilan ishlaydi: aktga «Elchi puli kelgan
   (AVAILABLE) **va** qaytarish muddati o‘tgan» tovar kiradi. B — shu ma’noning buyurtma holatidagi ko‘rinishi.
4. Uzum Market’da ham buyurtma yetkazilgandan keyin qaytarish muddati o‘tgach yakunlanadi.

### Nega `finance.order.settled` hodisasi yo‘q

Kartada A uchun moliyadan hodisa taklif qilingan edi. B da shartning ikkala qismi checkout’da:

- holat (`REMITTED`) va qaytarish so‘rovi (`RETURN_REQUESTED`) — checkout’da;
- muddat va uning boshlanishi (birinchi yetkazilish) — checkout holat jurnalida.

Moliyadan hodisa kutish ortiqcha bog‘liqlik bo‘lardi (va moliyaning muddat sozlamasi boshqa — pastda). Shuning uchun
servislar orasida yangi hodisa qo‘shilmadi. Takrorga qarshi himoya hodisa jadvali bilan emas: buyurtma qatori qulfi va
holatni qayta tekshirish bilan (TC3).

## Shart (aniq)

Buyurtma «Yopildi» bo‘ladi, agar hammasi bajarilsa:

1. Lid buyurtmasi (`source IS NOT NULL`) va holati `REMITTED`.
2. Hozirgi vaqt `birinchi yetkazilish + RETURN_WINDOW_DAYS × 24 soat` dan **keyin**. Aynan shu lahzada buyurtma hali
   muddat ichida — qaytarish so‘rovi qabul qilinadi.
3. Birinchi yetkazilish — holat jurnalidagi birinchi qabul qilingan `DELIVERED`. Rad etilgan qaytarish so‘rovidan
   `DELIVERED` ga qaytish muddatni yangilamaydi (`firstDeliveredAtSql`, BE-44 dagi ta’rif).

Shart bajarilmaydigan holatlar:

| Holat | Natija |
| --- | --- |
| `DELIVERED` — Elchi hali pul o‘tkazmagan | Yopilmaydi. Elchi to‘lagach `REMITTED`; muddat o‘tgan bo‘lsa — navbatdagi soatda «Yopildi» |
| `RETURN_REQUESTED` — qaytarish so‘rovi ochiq | Yopilmaydi. Rad etilsa `REMITTED` ga qaytadi va muddat o‘tgan bo‘lsa navbatdagi soatda yopiladi |
| Eski do‘kon buyurtmasi (`source IS NULL`) | Tegilmaydi |

## Muddat manbai

- **Yagona manba checkout’da:** `RETURN_WINDOW_DAYS` (env, 1–365, sukut 10; `libs/common/src/config/env.validation.ts`).
  `apps/checkout-service/src/return-window.ts` dan foydalanadi:
  - `LeadReturnService` — BE-44 qaytarish so‘rovi (muddat ichida);
  - `ReturnRequestService` — eski xaridor so‘rovlari;
  - `LeadOrderSettleService` — BE-69 «Yopildi» (muddat tugagach).

  Natija: muddat ichida so‘rov qabul qilinadi va buyurtma yopilmaydi; muddat tugagach so‘rov rad etiladi va buyurtma
  yopiladi. Oraliq holat yo‘q (integratsion testda tekshirilgan).
- **Moliyadagi `finance.setting.return_window_days`** (BE-33, optovikning haftalik akti) — alohida sozlama. Uni
  superadmin kiritadi, sukut qiymati yo‘q. BE-69 uni o‘qimaydi, chunki `SETTLED` pul harakati qilmaydi.

  Ikki qiymat farq qilsa, pulda xato bo‘lmaydi: faqat «Yopildi» vaqti va optovik aktiga kirish vaqti farqlanadi. Ularni
  bitta qilish — ega uchun 2-savol. Hozircha ikkalasini **bir xil** qo‘yish kerak (10 kun).

## Jarayon

`apps/checkout-service/src/lead-order-settle.service.ts`:

- Cron `0 5 * * * *` — har soat hh:05 da. Ish nomi va yetakchi qulf kaliti — `checkout-lead-order-settle`
  (`runAsLeader`, BE-03). Servis bir necha nusxada ishlasa, faqat bittasi ishlaydi.
- Nomzodlar id tartibida, 200 tadan olinadi. Bir ishga tushishda ko‘pi bilan 5 000 ta, qolgani keyingi soatda.
  So‘rov BE-96 dagi `idx_checkout_sales_order_open_lead` qisman indeksidan foydalanadi. Yopilgan buyurtma bu indeksdan
  chiqadi, shuning uchun indeks kichik qoladi.
- Har buyurtma o‘z tranzaksiyasida ishlanadi:
  1. qator `FOR UPDATE` bilan qulflanadi;
  2. holat va muddat qulf ostida qayta tekshiriladi (shu orada qaytarish so‘rovi ochilgan yoki boshqa nusxa yopgan
     bo‘lishi mumkin);
  3. `applyTransition` chaqiriladi — holat jurnali (aktor `SYSTEM`, sabab «Qaytarish muddati (10 kun) tugadi —
     avtomatik yopildi») va `order.status.changed` outbox orqali.
- Bitta buyurtmada kutilmagan xato bo‘lsa, u logga yoziladi. Qolganlari davom etadi, xatoli buyurtma keyingi soatda
  qayta uriniladi.
- **Mavjud `REMITTED` buyurtmalar** uchun alohida skript yoki migratsiya yo‘q. Deploydan keyingi birinchi ishga
  tushishda (≤ 1 soat) muddati o‘tganlarning hammasi shu jarayon bilan yopiladi. Ular ko‘p bo‘lsa — har soatda 5 000
  tadan.
- «Yopildi» vaqti: muddat tugagandan keyin ko‘pi bilan bir soat ichida. Ya’ni muddat tugagan kuni (TC2).

## `order.status.changed` (SETTLED) iste’molchilari

| Servis | Nima qiladi |
| --- | --- |
| lead-service | `lead.order_status = SETTLED` — BE-50 dagi yakunlangan holat. Yetkazilgan kun, statistika va operator bonusi o‘zgarmaydi. CAPI va postback qayta yuborilmaydi (unikal kalit bilan) |
| finance-service | E’tiborsiz qoldiradi (pul yozmaydi). `return_pending` belgisi oldinroq, `REMITTED` da olingan |
| elchi-integration | E’tiborsiz qoldiradi (faqat `CONFIRMED` va `CANCELLED` ga ishlaydi) |
| notification-service | Mijozga SMS ham, kabinet xabari ham yo‘q |

## Elchi webhooki va avtomatik tekshiruv (BE-46)

Webhook `SETTLED` ni o‘zi qo‘ymaydi va undan chiqarmaydi (`elchi-lead-webhook.service.ts`). «Yopildi» buyurtmaga
xabar kelsa:

| Elchi xabari | Natija |
| --- | --- |
| `sold`, `delivered`, `paid`, `partly_paid` (kech yoki takror) | `NOOP` — holat o‘zgarmaydi, ziddiyat xabari yo‘q. Pul moliyaga yoziladi: bir xil summa takrori moliyada «mos» bo‘ladi, boshqa summa — farq |
| `cancelled`, `returned` | `REJECTED`, jurnalga «rad etildi». Yopilgan sotuvni bekor qilish — ziddiyat, moliya va nazoratchiga bir marta xabar |
| `on_the_road` | `REJECTED`, jurnalga «rad etildi» |

BE-46 avtomatik tekshiruvi (`elchi-check.compare.ts`): Elchi `paid` va `closed` holatlari `SETTLED` bilan mos keladi
(bu oldin ham bor edi). To‘lov summasi baribir solishtiriladi. Yopilgan buyurtma tekshiruvda yana 14 kun qoladi
(`ELCHI_CHECK_RECENT_DAYS`), chunki `SETTLED` ga o‘tish `updated_at` ni yangilaydi.

## Qabul mezonlari (test)

| TC | Natija |
| --- | --- |
| TC1 (A) | **Qo‘llanmaydi**: Elchi to‘lovi faqat «Pul o‘tkazildi» qo‘yadi. Test: muddat ichida to‘langan buyurtma `REMITTED` qoladi; muddat o‘tgandan keyin kelgan to‘lov — navbatdagi ishga tushishda «Yopildi» |
| TC2 (B) | Muddat tugagan kuni «Yopildi». Aynan tugash lahzasida va muddat ichida — «Pul o‘tkazildi». Jurnalda `REMITTED → SETTLED`, aktor `SYSTEM`, sabab bilan; `order.status.changed` (`previousStatus: REMITTED`) |
| TC3 | Uchta parallel ishga tushish va takror ishga tushish — har buyurtmaga bitta o‘tish va bitta hodisa. Qulf band bo‘lsa soatlik ish o‘tkazib yuboriladi |
| TC4 | «Yopildi» dan keyin webhook holatni o‘zgartirmaydi (yuqoridagi jadval) |
| TC5 | Admin buyurtmalar ro‘yxatida holat `SETTLED`, holat filtri va soni ishlaydi, CSV da «Yopildi». Sotuvchi lidlarida `orderStatus: SETTLED`; yetkazilgan soni va daromad o‘zgarmaydi |

Testlar:

- `apps/checkout-service/src/lead-order-settle.integration.spec.ts` — PostgreSQL: TC1–TC5, shart va istisnolar,
  qaytarish so‘rovi bilan bitta muddat, yetakchi qulf, partiya chegarasi;
- `apps/checkout-service/src/return-window.spec.ts` — muddat qiymati va chegarasi;
- `apps/finance-service/src/ledger/elchi-check.compare.spec.ts` — BE-46: `SETTLED`;
- `apps/lead-service/src/lead-stats.integration.spec.ts` — `SETTLED` hodisasi va sotuvchi statistikasi.

## Qo‘lda tekshirish (test server)

1. **Tez yo‘l.** checkout-service’ni `RETURN_WINDOW_DAYS=1` bilan qayta ishga tushiring. Buyurtmani Elchi’da «to‘landi»
   qiling — holat «Pul o‘tkazildi» bo‘ladi. Yetkazilgandan 24 soat o‘tgach, keyingi hh:05 da holat «Yopildi» bo‘ladi.
2. **Faqat test bazasida.** Buyurtma jurnalidagi `DELIVERED` vaqtini orqaga suring
   (`checkout.order_status_history.created_at`). Keyingi hh:05 da buyurtma yopiladi.

## Ega uchun ochiq savollar (EQ-18)

1. B variantni tasdiqlaysizmi: «Yopildi» = Elchi pulni o‘tkazgan **va** qaytarish muddati tugagan? A varianti (pul
   kelishi bilan yopish) `SETTLED → RETURN_REQUESTED` o‘tishini talab qiladi.
2. Ikki muddat sozlamasini bitta qilamizmi? Hozir ular:
   - mijoz qaytarish muddati — `RETURN_WINDOW_DAYS`, 10 kun, env;
   - optovik akti muddati — `finance.setting.return_window_days`, superadmin kiritadi.

   Taklif: optovik akti buyurtmaning «Yopildi» lahzasiga bog‘lansin (moliya `order.status.changed` SETTLED ni allaqachon
   oladi). Unda moliya sozlamasi kerak bo‘lmaydi. Muqobili — checkout muddatini admin sozlamasiga ko‘chirish. Qaror
   chiqquncha ikkalasi bir xil bo‘lishi kerak.
3. Moliyada pul farqi bo‘lsa ham (summa mos emas, pul HOLD da) buyurtma yopilsinmi? Hozir — ha: holat Elchi va
   qaytarish muddatiga qarab belgilanadi, pul farqi BE-46 va FE-19 da alohida hal qilinadi.
4. Elchi pulni muddat tugaguncha o‘tkazmasa, buyurtma «Yetkazildi» da qoladi va yopilmaydi. U BE-96 muammoli
   buyurtmalar ro‘yxatida ko‘rinadi. Shunday qolsinmi?
5. BE-96 ning 6-savoli bilan bog‘liq: «Pul o‘tkazildi» endi qaytarish muddati davomida (~10 kun) kutish holati. Uni
   «3 kundan ortiq bir holatda» ro‘yxatidan chiqaramizmi? Hozir kiradi — BE-96 qoidasi o‘zgartirilmadi.
6. Jadval chastotasi: har soat [taklif]. Kuniga bir marta yetarlimi?
7. «Yopildi» ga o‘tganda sotuvchiga yoki optovikka xabar kerakmi? Hozir — yo‘q.

## Merge va deploy

- Faqat checkout-service kodi o‘zgardi. finance-service va lead-service’da faqat testlar qo‘shildi.
- Migratsiya, yangi env va yangi endpoint yo‘q.
- Deploydan keyingi birinchi soatda eski `REMITTED` buyurtmalar ommaviy yopiladi. Har biri uchun bitta
  `order.status.changed` chiqadi (relay har 10 s, iste’molchilar takrorni `eventId` bo‘yicha tashlaydi).
