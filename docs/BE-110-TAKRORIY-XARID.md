# BE-110 — Takroriy xarid narxi va olib kelgan sotuvchiga ulush (SAYT-5)

Trello: https://trello.com/c/5HcHFSFh · M3 · TZ 6.11 SAYT-5 (01:405). Bog‘liq: BE-09 (narx kalkulyatori),
BE-22 (moliya taqsimoti).

**Ega qarori 2026-12-22** (https://trello.com/c/Y1uRhzgd, 13-savol): QISMAN. EQ-29 (ulush 2% yoki 3%) hali
tanlanmagan, shuning uchun foiz sozlamada va **sukutda O‘CHIQ** (`0`): takroriy rejim yoqilmaydi, eski xatti-harakat
o‘zgarmaydi. Testlar 3% sinov qiymati bilan yozilgan.

**Yangi ega qarori 2026-12-23** ([BE-109](BE-109-TAKRORIY-KAMPANIYA.md)): ulush **3%**, birinchi yetkazilgan xariddan **12 oy**. 12 oy
chegarasi BE-109 da qo‘shildi (`REPEAT_SHARE_MONTHS`): undan keyingi buyurtma odatiy narxda, asl sotuvchisiz. Sukut hali `0` —
yoqish tartibi BE-109 hujjatida.

## Qisqacha

| Qism | Qayerda | Nima qiladi |
| --- | --- | --- |
| Narx: «takroriy» rejim | `libs/common/src/pricing/repeat-price.ts` | BE-09 hisobi ustida: haq va reklamasiz + ulush; qizil — taklif yo‘q |
| Sozlama | `REPEAT_PURCHASE_SHARE_PERCENT` (catalog-service env), sukut `0` | Ulush %, 0 — o‘chiq |
| Katalog | `catalog.order.snapshot*` → `repeat: true` so‘rovda | Javobda `repeat` (taklif yoki null) |
| Belgilash nuqtasi | checkout `lead-order.service.ts` → `repeat-purchase.ts` | SITE + birinchi yetkazilgan buyurtma sotuvchisi |
| Buyurtma belgisi | `checkout.order_repeat_purchase` (migratsiya) | `order.status.changed.repeat` |
| Moliya | `split.ts`, `repeat-share.ts`, `finance.repeat_purchase_share` (migratsiya) | AFFILIATE ulushi HOLD, qaytarilsa teskari |
| Statistika | `GET /affiliate/stats/repeat-share` | Sotuvchi «Takroriy xarid ulushi» |

## Oqim

1. Mijoz asosiy saytdan buyurtma beradi (lead-service `site-order.service.ts`, `source = SITE`; narx — tasdiqlangan
   narx). Lid tasdiqlanadi (operator yoki SMS) → `lead.confirmed`.
2. checkout liddan buyurtma yaratishda (`LeadOrderService.process`) manba `SITE` bo‘lsa, shu telefonning **birinchi
   yetkazilgan** lid buyurtmasini topadi (`findRepeatSeller`). Uning sotuvchisi (`affiliate_id`) bo‘lsa — buyurtma
   takroriy nomzodi, katalogga `repeat: true` yuboriladi.
3. Katalog (`PricingService.orderPricing`) sozlamadagi foiz > 0 bo‘lsa «takroriy» narxni hisoblaydi va javobga
   `repeat` qo‘shadi (taklif yoki `null`). Foiz 0 bo‘lsa `repeat` maydoni umuman yo‘q — javob eskisidek.
4. Taklif bo‘lsa checkout qatorni takroriy narxga o‘tkazadi (`applyRepeatQuotes`): sotuv = tasdiqlangan = takroriy
   narx (ustama 0), `affiliate_fee` = ulush, `platform_service` = takroriy narxdagi qoldiq; COD shu narxdan.
   `checkout.order_repeat_purchase` ga belgi (asl sotuvchi, birinchi buyurtma, foiz) yoziladi.
5. `order.status.changed` da `repeat: { affiliateId, firstOrderId, sharePercent }` (faqat shunday buyurtmada).
6. Yetkazilganda moliya (`splitDelivered`) SITE buyurtmasida `repeat` bo‘lsa qatordagi haqni (= ulush) asl sotuvchining
   AFFILIATE hisobiga **HOLD** bilan yozadi (mavjud qoida: Elchi o‘tkazmasidan keyin AVAILABLE). Belgi
   `finance.repeat_purchase_share` ga. Qaytarilsa — mavjud teskari yozuv (ORDER_REVERSAL) ulushni ham bekor qiladi.
7. Sotuvchi `GET /affiliate/stats/repeat-share?from&to` da buyurtmalar soni, jami, HOLD, AVAILABLE, REVERSED ni ko‘radi.

## Narx formulasi [taklif]

```
takroriy narx = ⌈(tasdiqlangan − sotuvchi haqi) / (1 − ulush%)⌉ → 1 000 ga yuqoriga
ulush         = ⌊takroriy narx × ulush%⌋ (butun so‘m, pastga — split.ts ustama ulushi kabi)
```

- «Reklama va sotuvchi haqisiz»: sotuvchi haqi (u reklama xarajatini qoplaydi, NRX-3) narxdan chiqariladi; optovik,
  qo‘ng‘iroq markazi, yashirilgan yetkazish va platforma qoldig‘i tasdiqlangan narxdagidek qoladi (platforma faqat
  yaxlitlashdan oshadi).
- Holat BE-09 `evaluatePrice` bilan, sotuvchi haqi o‘rnida ulush va `adCost = 0` (sotuvchi zarari — to‘q sariq — qoidasi
  bu rejimda yo‘q, chunki reklama yo‘q). **Qizil bo‘lsa taklif yuborilmaydi** (TC3) — buyurtma odatiy narxda.
- Takroriy narx tasdiqlangandan past bo‘lmasa (haq juda kichik) — taklif yo‘q (qabul mezoni 2 buzilmasin).
- Misol (TZ sukut, qisman rejim, B = 140 000, A = 65 000, tasdiqlangan 262 000, sinov 3%):
  (262 000 − 65 000) / 0.97 = 203 092,8 → **204 000**, ulush **6 120**, platforma 34 880 (odatiyda 34 000).
- Qo‘shimcha tovar (BE-45) qatori takroriy narxga o‘tmaydi.

## [taklif]lar (ega yoki keyingi karta tasdiqlashi kerak)

1. **«Takroriy» deb belgilash nuqtasi** — checkout, liddan buyurtma yaratilayotganda (`lead.confirmed` qabul
   qilinganda), faqat `source = SITE` uchun. Sababi: telefon tarixi (yetkazilgan buyurtmalar, sotuvchi) checkout
   bazasida; narx nusxasi (NRX-10) shu paytda muhrlanadi. Mavjud kodda takroriy buyurtma faqat **asosiy sayt** orqali
   keladi (BE-34 `site-order`); alohida «qayta buyurtma» (reorder) oqimi yo‘q. Sotuvchi sahifasi (LANDING) va API lidi
   takroriy rejimga o‘tmaydi — u yerda sotuvchi o‘zi reklama qilgan.
2. **Asl sotuvchi** — shu telefonning birinchi yetkazilgan lid buyurtmasi (`order_status_history` da birinchi qabul
   qilingan `→ DELIVERED`) sotuvchisi. Birinchi yetkazilgani asosiy saytdan (sotuvchisiz) bo‘lsa — takroriy emas.
   Birinchi buyurtma keyin qaytarilgan bo‘lsa ham «yetkazilgan» hisoblanadi (ega boshqacha desa — `findRepeatSeller`
   ga qaytarilganlarni chiqarish qo‘shiladi).
3. **Ulush bazasi** — tovar narxi (yashirilgan yetkazish ichida), ko‘rinadigan yetkazishsiz; har dona uchun
   butun so‘mga pastga. TC1: 200 000 × 3% = 6 000.
4. **Pul yozuvi turi** — mavjud `AFFILIATE / AFFILIATE_FEE` qatori (yangi `line_kind` yo‘q): balans, HOLD/AVAILABLE,
   pul yechish, firibgarlik tekshiruvi (BE-35 — lid bo‘yicha, SITE lidiga taalluqli emas), teskari yozuv va
   «Balans harakatlari» o‘zgarishsiz ishlaydi. Takroriy ekanini `finance.repeat_purchase_share` (jurnal bo‘yicha)
   belgilaydi. Jadvalda `finance.journal` ga tashqi kalit yo‘q — mavjud integratsiya testlari jurnalni `TRUNCATE`
   qiladi.
5. **Sozlama joyi** — catalog-service muhit o‘zgaruvchisi (`REPEAT_PURCHASE_SHARE_PERCENT`, Joi: 0 ≤ x < 100).
   EQ-29 bir martalik qaror bo‘lgani uchun ADM-2 narx sozlamalariga (versiyali `price_policy`) qo‘shilmadi; admin
   panelidan o‘zgartirish kerak bo‘lsa — keyingi karta.
6. **Statistika** — alohida endpoint `GET /affiliate/stats/repeat-share` (finance ledgeridan). Sotuvchining umumiy
   daromad statistikasi (BE-28, `finance.affiliate.income`) hisob bo‘yicha bo‘lgani uchun ulushni allaqachon o‘z ichiga
   oladi (lid ustuni — SITE lidi).

7. **Aralash savat** (review, tuzatildi): takroriy xarid buyurtmasida taklifsiz qator (qizil yoki arzon emas) odatiy
   narxda qoladi, uning sotuvchi haqi asl sotuvchiga emas, platformaga (`applyRepeatQuotes`: `affiliate_fee = 0`,
   platforma xizmatiga qo‘shiladi). Takroriy buyurtmada ustama bo‘lsa (saytda odatda 0) — u ham platformaga
   (`split.ts`): asl sotuvchiga faqat ulush.

## Ma’lum xavflar (adversarial review, yoqishdan oldin hal qilish)

1. **Firibgarlik tekshiruvi (BE-35)** lid bo‘yicha ishlaydi: takroriy jurnal lidi — SITE lidi, shuning uchun sotuvchi
   lidlari HELD/CANCELLED (bloklangan) bo‘lsa ham ulush odatiy HOLD → AVAILABLE yo‘lidan o‘tadi. Taklif: ulush
   yozishda sotuvchida `fee_hold` CANCELLED/HELD bo‘lsa ulushni platformaga yoki HOLD da ushlash; birinchi buyurtma
   qaytarilgan yoki firibgarlik lidi bo‘lsa asl sotuvchi deb hisoblamaslik.
2. **Mijoz tasdiqlagan narx ≠ buyurtma narxi** — quyidagi 2-band (yoqishdan oldin saytda takroriy narx).
3. Sozlama 0 bo‘lsa ham checkout SITE buyurtmasida telefon tarixini so‘raydi va katalogga `repeat: true` yuboradi
   (foiz faqat katalogda) — natija, hodisa va ledger o‘zgarmaydi, faqat bitta SQL va RPC maydoni.

## Yoqishdan oldin qoladigan ish

1. Foiz tanlandi — 3: prod `.env` da `REPEAT_PURCHASE_SHARE_PERCENT=3` va catalog-service ni qayta ishga tushirish (deploy — Dilshod). Kod o‘zgarishi kerak emas.
2. **Yoqishdan oldin** — mijozga takroriy narxni ko‘rsatish: hozir sayt (lead-service `site-order`, savat va SMS
   matni) odatiy tasdiqlangan narxni ko‘rsatadi, buyurtma esa checkout’da arzonroq narxda yaratiladi (kuryer kamroq
   oladi). Keyingi kartada: saytda telefon kiritilgach takroriy narxni so‘rash (checkout tarixi + katalog), SMS va
   operator kartasida takroriy narx. Shungacha sozlama 0 da qolishi tavsiya etiladi.
3. FE: sotuvchi statistikasida «Takroriy xarid ulushi» bloki (`/affiliate/stats/repeat-share`), admin buyurtma
   kartasida «takroriy» belgisi (hozir `order_repeat_purchase` faqat hodisaga chiqadi).
4. Agar ega asl sotuvchini boshqacha belgilasa (masalan oxirgi sotuvchi yoki qaytarilganlarsiz) — `findRepeatSeller`.

## Testlar

- `libs/common/src/pricing/repeat-price.spec.ts` — formula, TC1 (200 000 × 3% = 6 000), TC3 (qizil → null), sozlama 0.
- `apps/catalog-service/src/pricing.integration.spec.ts` — `orderSnapshot*` `repeat` javobi; sozlama 0/yo‘q — eski javob.
- `apps/checkout-service/src/repeat-purchase.spec.ts`, `lead-order.integration.spec.ts` («BE-110») — takroriy buyurtma
  yaratish, belgi, hodisa, TC3, sotuvchisiz birinchi buyurtma, LANDING lidi.
- `apps/finance-service/src/ledger/split.spec.ts`, `repeat-share.integration.spec.ts` — TC1 (6 000 HOLD), AVAILABLE,
  TC2 (qaytarildi → teskari yozuv, REVERSED), belgisiz SITE — eski xatti-harakat, statistika.

## Migratsiyalar

- checkout `1800000011810-be110-repeat-purchase` — `checkout.order_repeat_purchase`, telefon indeksi.
- finance `1800000011811-be110-repeat-purchase-share` — `finance.repeat_purchase_share`.
