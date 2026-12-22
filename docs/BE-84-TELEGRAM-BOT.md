# BE-84 — Telegram bot: sotuvchi va optovikka kabinet xabarlari (SOT-10)

TZ SOT-10 (01:239), 6.12 «Yuqoridagilarning hammasi Telegram’da» (01:423), T7 «Telegram Bot API», T2. Ega qarori
2026-12-22 (10-savol): bot kerak, EQ-24 kutilmaydi; bot akkauntini ega ochadi, token faqat serverda. `[taklif]` — TZ da
aniq yozilmagan, ega tasdiqlashi kerak.

**Sukutda o‘chiq.** Uchala sozlama berilmaguncha havola berilmaydi, Telegramga birorta so‘rov ketmaydi, servislar
odatdagidek ko‘tariladi. Kabinet xabarlari va SMS bunga bog‘liq emas.

## Yoqish (serverda, Dilshod)

| Env | Kimga | Ma’no |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | notification-service | BotFather bergan token. Faqat serverdagi env faylda |
| `TELEGRAM_WEBHOOK_URL` | notification-service | `https://<API domeni>/api/v1/webhooks/telegram` (Telegram faqat https qabul qiladi) |
| `TELEGRAM_WEBHOOK_SECRET` | api-gateway va notification-service | 32–256 belgi, faqat harf, raqam, `_`, `-`; masalan `openssl rand -hex 32` |
| `TELEGRAM_API_URL` | notification-service | Ixtiyoriy: soxta Bot API (sinov). Bo‘sh — `https://api.telegram.org` |

0. **Avval Caddy jurnali.** Webhook kaliti `X-Telegram-Bot-Api-Secret-Token` sarlavhasida keladi; uni bilgan odam soxta
   `/stop` yuborib sotuvchini uzib qo‘yishi mumkin (o‘zini ulay olmaydi: havola tokeni kerak). BE-73 dan beri
   `deploy/Caddyfile` (`log_redacted`) uni jurnaldan o‘chiradi. Yoqishdan oldin serverda shu versiya ishlayotganini
   tekshiring — `1` yoki undan katta son chiqishi kerak:

   ```sh
   docker compose --env-file .env.production -f docker-compose.prod.yml exec caddy \
     grep -c 'X-Telegram-Bot-Api-Secret-Token delete' /etc/caddy/Caddyfile
   ```

1. Uch qiymatni env faylga qo‘shing, `api-gateway` va `notification-service` ni qayta ishga tushiring.
2. notification-service o‘zi `setWebhook` qiladi; logda «Telegram bot webhooki ro‘yxatdan o‘tdi». Telegram javob bermasa
   har 5 daqiqada qayta urinadi.
   Sozlama chala yoki noto‘g‘ri bo‘lsa faqat bot o‘chiq qoladi, logda «Telegram bot o‘chiq — yo‘q yoki noto‘g‘ri: …»
   (nomi, qiymatsiz); boshqa servislar ko‘taraveradi.
3. Kabinetda havola oling, botda «Start» ni bosing — «Ulandi» javobi keladi.

O‘chirish: `TELEGRAM_BOT_TOKEN` ni bo‘shating. Ulanishlar bazada qoladi, qayta yoqilsa davom etadi (o‘chiq paytdagi
1 soatdan eski xabarlar yuborilmaydi).

## Oqim

1. **Ulash.** Kabinet `POST /notifications/telegram/link` → `https://t.me/<bot>?start=<token>`. Token — 32 bayt
   tasodifiy, bir martalik, 10 daqiqa [taklif]; bazada faqat SHA-256 xeshi. Yangi havola eskisini bekor qiladi.
2. **`/start <token>`.** Telegram → gateway webhooki (kalit tekshiriladi) → notification-service: chat foydalanuvchiga
   bog‘lanadi. Ishlatilgan, eskirgan yoki begona token — rad. Faqat shaxsiy chat; guruh e’tiborsiz.
3. **Xabar.** Hodisa → kabinet xabari (`notification`, avvalgidek) → har 5 soniyada `TelegramDispatchService` ulangan
   foydalanuvchining yangi xabarlarini navbatga (`telegram_delivery`) oladi va yuboradi.
4. **Uzish.** Kabinetdan, botda `/stop`, yoki foydalanuvchi botni bloklasa (Telegram `my_chat_member` yangilanishi yoki
   yuborishda 403). Navbatda kutayotgan xabarlar ham yuborilmaydi.

**Vaqt.** Outbox relay (≤ 10 s) + navbat (≤ 5 s) + Telegram so‘rovi — odatda 15 soniyagacha. Telegram chegarasi ~30
xabar/s, biz 25 tadan yuboramiz: bir vaqtda ~1 000 dan ko‘p xabar yig‘ilsa, oxirgilari bir daqiqadan kech ketadi.

**Bir hodisa — bitta xabar.** Takror hodisani kabinet xabari ushlaydi (`eventId`, `dedupeKey`), Telegram navbatida esa
kabinet xabari ID si — birlamchi kalit. Istisno: Telegram xabarni olib, javobi yo‘lda yo‘qolsa (tarmoq uzilishi, 10 s
kutish), qayta urinish ikkinchi nusxani yuborishi mumkin — Bot API da buni oldini oladigan kalit yo‘q.

**Qayta urinish** [taklif]: Telegram yoki tarmoq javob bermasa — 10 s, 30 s, keyin har daqiqada; 24 soatdan keyin
FAILED. Telegram so‘rovni noto‘g‘ri desa (400) — darhol FAILED. 429 — Telegram aytgan vaqtdan keyin; bitta chat
cheklansa faqat o‘sha chat kutadi, ikki va undan ko‘p chat birdan cheklansa — hamma kutadi. Bir foydalanuvchi xabarlari
tartib bilan: birinchisi ketmaguncha keyingisi kutadi.

## Xabar turlari

Faqat `telegram-topics.ts` dagi turlar ketadi — yangi kabinet xabari o‘z-o‘zidan Telegramga tushmaydi. Sukutda hammasi
yoqiq [taklif]; o‘chirilgan tur kabinetda qoladi.

| Kalit | Kimga | Xabarlar |
|---|---|---|
| `new_sale` | sotuvchi | Yangi sotuv |
| `delivered` | sotuvchi | Yetkazildi |
| `refused` | sotuvchi | Rad etildi |
| `payout` | ikkalasi | Pul o‘tkazildi, kartaga o‘tmadi |
| `offer` | sotuvchi | Offer qoldig‘i tugadi, offer narxi o‘zgardi |
| `measure` | sotuvchi | Ogohlantirish, sahifa to‘xtatildi, bloklandi |
| `inbound` | optovik | Postavka qabul qilindi, brak topildi, e’tirozga javob |
| `stock` | optovik | Partiya sotuvdan chiqdi yoki chiqishi yaqin, sotilmayotgan tovar |
| `lot_return` | optovik | Qaytarib olish kuni yoki radi, topshirish akti |
| `product` | optovik | Bazaviy narx qarori, mahsulot yashirildi |
| `account` | optovik | Rekvizit va bank so‘rovi qarori, kirish raqami almashdi |

**Mijoz ma’lumoti.** Bu xabarlarning tizim matnida mijoz ismi, raqami va manzili yo‘q (BE-47). Xodim qo‘lda yozgan
sabab yoki izohda bo‘lishi mumkin — shuning uchun u Telegramga umuman ketmaydi: «Sabab — kabinetda.» Kabinet xabarida
to‘liq matn qoladi.

**Ataylab yo‘q:** xodim xabarlari, mijoz SMS lari, ommaviy xabar (`broadcast`, BE-87) va eski do‘kon buyurtmalari
(`order_*`, `return_*` — lid-sotuvga tegishli emas, matnida xaridor izohi bo‘lishi mumkin).

## Baza

Migratsiya `1800000084000-be84-telegram-bot.ts` (`Be84TelegramBot1800000084000`) — ikki yangi jadval, eskilari
o‘zgarmaydi:

- `notification.telegram_connection` — foydalanuvchiga bitta qator: chat, havola xeshi va muddati, o‘chirilgan turlar.
  Uzilganda chat ID si va Telegram nomi o‘chiriladi.
- `notification.telegram_delivery` — navbat va jurnal: `PENDING`, `SENT`, `SKIPPED` (uzilgan yoki tur o‘chiq), `FAILED`.

Navbat `notification_delivery` dan alohida: chat yuborish paytida olinadi, 429 va bloklash boshqacha ishlanadi, SMS
navbati Telegram tufayli kechikmaydi.

**Shaxsiy ma’lumot va BE-127 (niqoblash).** Bu ikki jadvalda mijoz ma’lumoti yo‘q, shuning uchun BE-127 jarayoniga
qo‘shilmaydi: navbatda xabar matni emas, faqat kabinet xabari ID si, foydalanuvchi ID si, holat va Telegram xatosi matni
turadi. `chat_id` va `username` — sotuvchi yoki optovikning o‘ziniki, uzilganda o‘chadi. SMS va kabinet xabari matnlari
(`notification.notification`) bu kartada o‘zgarmadi — ularni niqoblash BE-127 dan keyingi alohida karta.

## [taklif]lar — ega tasdiqlaydi

1. Webhook (long polling emas): server manzili ochiq, bir nechta nusxada ham ishlaydi.
2. Havola muddati — 10 daqiqa.
3. Bir foydalanuvchiga bitta Telegram: yangisi ulansa, avvalgisining o‘rnini oladi. Bir Telegram — bitta kabinet;
   ikkinchi kabinetga ulash uchun avval `/stop`.
4. Hamma tur sukutda yoqiq; xavfsizlik xabarlarini ham (rekvizit, kirish raqami, choralar) o‘chirish mumkin — ular
   kabinetda baribir bor.
5. Tungi cheklov yo‘q: Telegram xabari kechasi ham darhol ketadi (SOT-10 «1 daqiqa»).
6. Ommaviy xabar (BE-87) Telegramga ketmaydi — kanal sifatida alohida karta kerak.
7. Xodimlar (admin, moliya, operator) botga ulanmaydi.
8. Qayta urinish oraliqlari va bot javoblari matni.
9. Hozir yo‘q, kerak bo‘lsa alohida karta: Telegram almashganda eski chatga va kabinetga ogohlantirish; kirish raqami
   yoki parol almashganda, hisob bloklanganda yoki o‘chirilganda Telegramni avtomatik uzish. Hozir kim ulangani
   kabinetda ko‘rinadi (`username`).
