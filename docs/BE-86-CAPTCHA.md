# Lid qabul: shubhali arizaga captcha (BE-86; TZ LID-6)

Captcha faqat shubhali arizada so‘raladi, oddiy mijoz uni ko‘rmaydi. Shubhali ariza — IP (BE-12) yoki qurilma (BE-53)
chegarasidan oshgan ariza (sukut: 10 daqiqada 5 tadan keyingisi).

**Hozir captcha o‘chiq.** Provayder tanlanmagan (EQ-17), shuning uchun sukutda hech narsa o‘zgarmaydi: shubhali ariza
avvalgidek `201` oladi va tekshiruvga tushadi. Bu yerda tayyor: provayderga bog‘lanmagan interfeys, sozlama, `POST /leads`
shartnomasi va testlar.

## API: `POST /leads`

Yangi ixtiyoriy maydonlar:

| Maydon | Turi | Ma’nosi |
| --- | --- | --- |
| `captchaToken` | satr, 4096 belgigacha | Captcha vidjeti bergan token. Bo‘sh — yuborilmagan |
| `captchaUnavailable` | boolean | Captcha’ni ko‘rsatib bo‘lmadi (JS o‘chiq, vidjet yuklanmadi) |

Captcha yoqilgan bo‘lsa:

| Ariza | Javob | Lid |
| --- | --- | --- |
| Oddiy (chegaradan oshmagan), token bo‘lsa ham | `201` | Navbatda. Token provayderga yuborilmaydi |
| Shubhali, tokensiz | `428 CAPTCHA_REQUIRED` | Yozilmaydi |
| Shubhali, to‘g‘ri token | `201` | Navbatda; tarixda «captcha’dan o‘tdi: …» (dublikat — pastda) |
| Shubhali, soxta, eskirgan yoki ishlatilgan token | `400 CAPTCHA_INVALID` | Yozilmaydi |
| Shubhali, tokensiz, `captchaUnavailable: true` | `201` | Tekshiruvda |
| Shubhali, token bor, lekin provayder javob bermadi (3 s) yoki kalitimiz noto‘g‘ri | `201` | Tekshiruvda, logda xato |

Reklama roziligi (`marketingConsent`, BE-108) captcha’dan o‘tgan arizadan yoziladi, tekshiruvga tushganidan — yo‘q.

### Frontend (landing) tartibi

1. Ariza avvalgidek, captcha maydonlarisiz yuboriladi.
2. `428 CAPTCHA_REQUIRED` kelsa, vidjet ko‘rsatiladi va **o‘sha** ariza `captchaToken` bilan qayta yuboriladi.
3. Vidjet yuklanmasa yoki JS o‘chiq bo‘lsa (forma landing serveri orqali ketadi), ariza `captchaUnavailable: true` bilan
   qayta yuboriladi.
4. `400 CAPTCHA_INVALID` kelsa, vidjet yangilanadi: token bir martalik. Takror muvaffaqiyatsiz bo‘lsa — 3-qadam.
5. Yuborish paytida tugma o‘chiriladi: bitta token ikki marta ketsa, ikkinchi so‘rov `400` oladi.

6. `5xx` yoki `504` dan keyin qayta yuborishda yangi token olinadi: eskisi tekshirilgan bo‘lishi mumkin.

Tokensiz va belgisiz qayta yuborish yana `428` oladi: server 428 berganini eslab qolmaydi.

**Dublikat.** To‘g‘ri tokenli ariza shu raqam va mahsulotdagi avvalgi lidga qo‘shilsa (9-qoida), avvalgi lid o‘z holatida
qoladi. Avvalgisi tekshiruvda bo‘lsa, u tekshiruvda qoladi va qarorni admin qiladi — oddiy ariza qo‘shilgandagi bilan bir
xil.

## Sozlama (lead-service)

| Env | Qiymat |
| --- | --- |
| `CAPTCHA_PROVIDER` | `off`, bo‘sh yoki yo‘q — o‘chiq (sukut); `siteverify` — quyidagi adapter |
| `CAPTCHA_VERIFY_URL` | Provayderning tekshirish manzili. `siteverify` da majburiy, prod’da faqat https |
| `CAPTCHA_SECRET_KEY` | Provayderning server kaliti. `siteverify` da majburiy, faqat serverdagi env faylida |

Env sxemasi umumiy: noma’lum provayder yoki yetishmagan qiymat bilan **hamma** servis ishga tushmaydi, faqat lead-service
emas. Deploy oldidan ishlaydigan `scripts/validate-production-env.sh` bu uch kalitni hozircha tekshirmaydi. Migratsiya
yo‘q.

## Kod

- `apps/lead-service/src/captcha/captcha-verifier.ts` — `CaptchaVerifier` interfeysi: `VALID`, `INVALID`, `UNAVAILABLE`;
- `captcha.provider.ts` — adapterni sozlamadan tanlaydi;
- `siteverify-captcha.verifier.ts` — `secret` + `response` → `{success, error-codes}` shaklidagi adapter;
- `captcha-gate.service.ts` — qoida. Lid tranzaksiyasidan oldin, boshqa hamma tekshiruvdan keyin ishlaydi: provayder
  kutilayotganda baza qulfi ushlanmaydi va token boshqa xato uchun sarflanmaydi;
- `lead-rate.ts` — IP va qurilma sanog‘i; captcha qarori va lid tranzaksiyasi bitta hisobdan foydalanadi.

Bir vaqtda kelgan arizalarda oldindan olingan sanoq kechikishi mumkin. Unda tranzaksiyadagi aniq sanoq ishlaydi va ariza
428 siz tekshiruvga tushadi — chegaradan ortig‘i captchasiz navbatga o‘tmaydi.

## [taklif]lar — ega tasdig‘i kerak

1. **Shubhali mezoni** — faqat mavjud IP va qurilma chegaralari, yangi sozlama yo‘q.
2. **`428 CAPTCHA_REQUIRED`** da lid yozilmaydi; tokensiz yo‘l — `captchaUnavailable: true`. Bot ham bu belgini yubora
   oladi, lekin natija hozirgidan yomon emas: lid tekshiruvga tushadi.
3. **Provayder ishlamasa** — `400` emas, tekshiruv.
4. **`siteverify` adapteri** — Turnstile, hCaptcha va reCAPTCHA v2 shu shaklda javob beradi. Haqiqiy provayder bilan
   hali sinalmagan. Ball qaytaradigan reCAPTCHA v3 mos emas.
5. **Mijoz IP si provayderga yuborilmaydi** (maxfiylik).
6. **Captcha’dan o‘tgan arizaga firibgarlik hodisasi ochilmaydi**, chunki lid ushlanmagan; sabab lid tarixida qoladi (dublikatda ham).
7. **Sayt buyurtmasi (`POST /storefront/orders`) captcha so‘ramaydi** — shubhalisi avvalgidek tekshiruvga tushadi.
   `POST /partner/leads` ham o‘zgarmaydi: u sotuvchi serveridan keladi.

## Ma’lum cheklov

`428` olgan urinish lid sifatida yozilmaydi, shuning uchun IP va qurilma hisobiga kirmaydi va firibgarlik markazida
ko‘rinmaydi (faqat lead-service logida). Natijada to‘xtovsiz urinayotgan bot har oraliqda (10 daqiqa) yana 5 tagacha
arizani navbatga o‘tkaza oladi; captcha o‘chiq bo‘lsa, uning arizalari hisobni to‘ldirib turadi. **Captcha yoqilishidan
oldin** ega hal qiladi: shunday qoldirilsinmi yoki `428` urinishlari ham sanalsinmi (alohida jadval yoki Redis).

## EQ-17 dan keyin qoladigan ish

1. Provayderni tanlash. Shakli `siteverify` bo‘lsa — faqat env; boshqacha bo‘lsa — yangi adapter va
   `CAPTCHA_PROVIDER` ga yangi qiymat.
2. Tanlangan provayder bilan sinov: haqiqiy va soxta token, xato kodlari ro‘yxati. Javobdagi domenni (`hostname`)
   tekshirish kerakmi — shu paytda hal qilinadi.
3. Landing: yuqoridagi tartib, vidjet, ochiq sayt kaliti (frontend env), CSP va maxfiylik matni.
4. **Yoqish tartibi: avval landing, keyin backend.** Landing `428` ni bilmasa, shubhali ariza yo‘qoladi.
5. Yoqishdan oldin ega qarori: `428` urinishlari sanalsinmi («Ma’lum cheklov»).
6. Yoqishdan oldin `scripts/validate-production-env.sh` ga captcha kalitlari tekshiruvi (deploy egasi): hozir yetishmagan
   kalit deploy oldidan emas, servislar ko‘tarilayotganda ma’lum bo‘ladi.
7. Sayt buyurtmasiga ham captcha kerakmi — ega qarori.
