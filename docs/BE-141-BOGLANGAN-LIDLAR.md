# 9 va 10-qoidalar qayta: har sotuvchining arizasi o‘z lidi, «Takror» natijasi (BE-141; TZ 5-bo‘lim, EQ-04)

Ega qarori (2026-12-23):

> «oluvchi kimni mahsulotidan buyurtma bergan bo‘lsa va qaysini olsa bu o‘shaning o‘ziga yozilishi kerak»
>
> «Yangi lid ochilaversin, balki fikri darhol o‘zgargandur! Yangi ariza yangi lid bo‘lib chiqaversin, faqat tarixida bu
> qachon nimaga buyurtma bergan va nimaga bekor qilgani ko‘rinib tursin!»

Oldin (BE-12) bir raqam va bir tovarga 30 kun ichida kelgan boshqa sotuvchining arizasi birinchi lidga qo‘shilardi va haq
birinchi sotuvchiga yozilardi; «Rad etildi» dan 3 kun ichida yangi lid ochilmasdi. Shartnoma — FE-108
(Marketplace-FrontEnd `docs/api-taklif/fe-108-boglangan-ariza-takror.md`).

## Qoida

«Sotuvchi» — lidning `affiliate_id` si. Asosiy sayt (BE-34) — o‘zi alohida «sotuvchi» (`affiliate_id` bo‘sh) [taklif].

**Shu sotuvchining avvalgi lidi** (shu raqam va tovar; `lead-rules.ts`, `duplicateDecision`):

| Avvalgi lid | Yangi ariza |
| --- | --- |
| yo‘q yoki «Takror» bilan yopilgan | yangi lid |
| «Yangi», «Bron», «Qayta qo‘ng‘iroq» | o‘sha lidga qo‘shiladi (`MERGED`, «Dublikat») |
| «Tasdiqlangan», buyurtma ochiq | o‘sha lidga qo‘shiladi; BE-96 signali |
| «Tasdiqlangan», buyurtma yakunlangan | yangi lid (BE-50, `finished_order_new_lead`) |
| «Rad etildi» | **darhol yangi lid** (10-qoida) |
| «Aloqa bo‘lmadi», «Yaroqsiz» | o‘sha lid qayta ochiladi |

**Boshqa sotuvchining lidi** (`lead-links.ts`) — ariza doim o‘z sotuvchisiga alohida lid:

| Boshqa sotuvchining lidi | Yangi lid |
| --- | --- |
| ochiq (yoshidan qat’i nazar) | bog‘lanadi, bitta operatorga birga beriladi |
| «Tasdiqlangan», buyurtma ochiq, 30 kun ichida | bog‘lanadi: operator «yangi buyurtma» yoki «Takror» ni tanlaydi |
| «Tasdiqlangan», buyurtma yakunlangan | bog‘lanmaydi — yopilgan xarid (BE-50): tarixda havola, `previousLeads` da buyurtma holati |
| «Rad etildi», «Aloqa bo‘lmadi», «Yaroqsiz» | bog‘lanmaydi; `previousLeads` da |

«Oldingi lidlar» (`previousLeads`) shakli o‘zgarmadi: sana, tovar, natija, rad sababi, buyurtma holati.

## Bog‘langan guruh

`lead.link_group_id` — guruhdagi eng birinchi lid ID si. Guruh bitta mijoz bilan bitta suhbat, shuning uchun uning ochiq
lidlari operatordan operatorga ajralmaydi [taklif]:

| Hodisa | Guruhda |
| --- | --- |
| «Keyingi lid» | hammasi shu operatorga, bir xil `bookedUntil`; bitta bron sanaladi (6-qoida) |
| ariza guruh operatorda ekan keldi | darhol shu bronga (yoki mijoz aytgan o‘sha vaqtga) qo‘shiladi |
| «javob bermadi», «band», «o‘chiq», «o‘ylab ko‘radi», «keyinroq» | hammasi bir vaqtga birga rejalanadi; urinish hammasida sanaladi, `lead_attempt` yozuvi bitta |
| 2-qoida (6 urinish yoki 3 kun) | har lidning o‘z hisobi: eskisi «Aloqa bo‘lmadi» bo‘lsa ham yangisi davom etadi |
| 1-qoida zinapoyasi, 13-qoida SMS i, 8-qoida eslatmasi | guruhga bitta |
| bron muddati, admin «bo‘shatish», hisobi yopilgan operator (BE-78, #241) | birga navbatga; birida suhbat ketayotgan bo‘lsa — hech biri |
| o‘tkazish (transfer) | birga, bitta bron |
| «Rad etildi», «Yaroqsiz», «Takror» | faqat shu lid; qolgani operatorda qoladi va broni shu paytdan yangilanadi |
| qo‘ng‘iroq (BE-15) | birinchi operator hali gaplashayotgan bo‘lsa, guruhning hech bir kartasidan ikkinchi qo‘ng‘iroq boshlanmaydi |
| «Tasdiqlandi» | boshqa sotuvchilarning ochiq lidlari «Takror» bilan yopiladi |

- **Taqsimlash (BE-82):** guruh bitta lidi orqali olinadi — `SELECTED` sahifadagi bog‘langan lid ham birga beriladi. OWN
  rejimida (sukutda o‘chiq) sotuvchining o‘z operatoriga boshqa sotuvchining lidi berilmaydi, kartada ko‘rsatilmaydi va u
  tasdiqlaganda yopilmaydi (platforma operatori hal qiladi): tanlovni o‘z sotuvchisi foydasiga hal qilib qo‘ymasin.
- **Tekshiruvdagi ariza (LID-5)** guruhga kiradi, lekin operatorga berilmaydi, `linkedLeads` da ko‘rinmaydi va «Takror»
  uchun asosiy lid bo‘lolmaydi (400). Admin navbatga qo‘ysa — guruhga qo‘shiladi; guruhdan biri tasdiqlansa — u ham
  «Takror».
- **Ko‘p tovarli savat (BE-34)** avtomatik yopilmaydi, agar unda tasdiqlangan buyurtmada yo‘q tovar bo‘lsa — operator hal qiladi.

## «Takror»

Yangi natija kodi yo‘q: `DUPLICATE` → `MERGED`. Ma’nosini `lead.closed_as_repeat` ajratadi:

| `status` | `closed_as_repeat` | Ma’nosi |
| --- | --- | --- |
| `MERGED` | `false` | shu sotuvchining takror arizasi («Dublikat»); BE-141 dan oldingi hamma `MERGED` |
| `MERGED` | `true` | «Takror»: mijoz boshqa sotuvchining arizasini tanladi |

Buyurtma, haq (`lead.confirmed` → checkout → ledger), «tasdiqlandi» postback va CAPI Purchase — faqat tasdiqlangan lid
sotuvchisiga. «Takror» lid sotuvchisiga «lid» hodisasi ariza kelganda ketgan (u haqiqiy ariza edi), yopilgani haqida
postback yo‘q (hozirgi «Dublikat» va «Yaroqsiz» kabi).

Buyurtma yaratilmasa (`order.create-failed`) tasdiqlangan lid navbatga qaytadi, «Takror» lidlar yopiq qoladi — mijoz
tanlovini aytgan.

## API (FE-108)

- `LeadCardDto.streamCode`, `LeadCardDto.linkedLeads[]` (`id`, `createdAt`, `status`, `streamCode`, `productName`,
  `quantity`, `salePrice`) — vaqt bo‘yicha, bog‘lanmagan lidda `[]`.
- `LeadResultAcceptedDto.closedAsDuplicate: string[]` — hamma natijada bor, tasdiqdan boshqasida `[]`.
- `POST /operator/leads/{id}/result` `DUPLICATE`: `duplicateOfLeadId` boshqa sotuvchining lidi ham; tanlangan bog‘langan lid
  shu operatorda bo‘lsa — bron yangilanadi. Boshqa sotuvchining yopilgan (rad etilgan, «Aloqa bo‘lmadi», «Yaroqsiz») lidiga
  «Takror» — 400: mijoz navbatdan jim yo‘qolardi.
- `409 LINKED_LEAD_CONFIRMED` + `confirmedLeadId` — faqat shu lid yopilganda uni ushlab turgan operatorga; boshqaga — 404.
- `GET /affiliate/stats`: `repeatLeads`; `GET /affiliate/leads`: `repeat`.

FE-108 taklifidan farqi (shakl bir xil, tarkibi):

1. Rad etilgan guruh a’zosi `linkedLeads` da emas, `previousLeads` da chiqadi: `linkedLeads` da rad sababi yo‘q, kartada esa
   sabab ko‘rinishi shart (qabul mezoni 2).
2. Buyurtmasi yakunlangan tasdiqlangan lid bog‘lanmaydi: `previousLeads` da buyurtma holati («Yetkazildi», «Bekor
   qilindi») bor, `linkedLeads` da faqat «Tasdiqlandi» ko‘rinardi.
3. Tekshiruvdagi lid `linkedLeads` da yo‘q (yuqorida).

## Statistika va pul

- **Sotuvchi statistikasi (BE-28):** «Takror» `leads` da bor, `validLeads` da yo‘q, `repeatLeads` da alohida. Oldin ikkinchi
  sotuvchining arizasi `MERGED` edi — endi u yaroqli lid bo‘lishi mumkin. Sotuvchiga qaysi sotuvchi, sahifa yoki narx
  tanlangani aytilmaydi.
- **Operator (BE-28, OPR-7):** bitta suhbat — bitta urinish; «Takror» ishlangan yaroqli lidga kirmaydi, tasdiq foizi tushmaydi.
- **S1/S3 (BE-39):** «Takror» o‘z sahifasi variantida (dublikat ustunida); tasdiq va summa — tanlangan lid variantida. Dublikat
  zanjiri «Takror» da to‘xtaydi. Eski `MERGED` qatorlar avvalgidek — birinchi arizaning variantida.
- **Platforma hisoboti, offer foizlari, sifat reytingi (BE-83):** «Takror» — dublikat ichida, yaroqli emas (o‘zgarmagan ta’rif).
- **Firibgarlik (BE-35, BE-65):** sifat hodisasi dalilida `repeat` alohida va matnda «shundan N ta «Takror»» — admin sababni
  ko‘rib qaror qiladi. Bir manzil va bir qurilma qoidalari sotuvchi bo‘yicha sanaydi — ikki sahifadagi bitta mijoz ularni
  oshirmaydi.
- **Qora ro‘yxat (BE-12, BE-64):** ikki sotuvchi arizasini bitta suhbatda rad etish — bitta rad, aks holda mijoz darhol qora
  ro‘yxatga tushardi. Guruhda har sotuvchining nechanchi radi ekani sanaladi: bir sotuvchidan uch marta rad — uch marta.
- **Qo‘ng‘iroq yozuvi (BE-52):** buyurtma nizosida «Takror» bilan yopilgan bog‘langan ariza kartasidan qilingan qo‘ng‘iroq ham
  1 yil saqlanadi — suhbat bitta.

## Spam

- Bir raqam, tovar va sotuvchiga bir vaqtda bitta ochiq lid (LID-4) — yangisi faqat operator avvalgisini yopgandan keyin.
- IP va qurilma chegarasi (BE-12, BE-53), captcha (BE-86), qora ro‘yxat belgisi — har ariza qatori sanaladi, o‘zgarmagan.
- Yangi to‘siq [taklif]: 24 soatda shu raqam, tovar va sotuvchiga ochilgan 3 lid rad etilgan bo‘lsa
  (`LEAD_RULES.rejectedDailyMax`), keyingi ariza oxirgisiga qo‘shiladi, qo‘ng‘iroq qilinmaydi; admin qayta ocha oladi.
  Mijoz kabinetidagi «Qayta buyurtma» shu holatda `409 ORDER_RECENTLY_REJECTED` beradi (oldin — 3 kun ichidagi bitta rad).

## Sozlamalar (BE-48)

Yangi kalit yo‘q, eskisi o‘chirilmadi. `finished_order_new_lead` endi faqat **shu sotuvchining** takror arizasiga ta’sir qiladi:
0 bo‘lsa ham boshqa sotuvchining arizasi o‘z lidi bo‘ladi. `rejectedReopenDays` (3 kun) koddan olib tashlandi — u sozlamada
bo‘lmagan.

## Parallellik

Qulf tartibi: operator → «raqam + mahsulot» (advisory) → lid qatorlari ID bo‘yicha. Guruh faqat «raqam + mahsulot» qulfi ostida
o‘zgaradi. «Keyingi lid» hech qaysi qulfni kutmaydi: band mijozni o‘tkazib yuboradi. Ikki operator ikki bog‘langan lidni
bo‘lib ololmaydi; ikkalasini bir vaqtda tasdiqlashda bitta buyurtma, ikkinchisi — `409 LINKED_LEAD_CONFIRMED`.

## Migratsiya va deploy

- `1800000141000-be141-lead-links`: `lead.link_group_id` (NULL), `lead.closed_as_repeat` (NOT NULL, sukut `false`), CHECK va
  qisman indeks. Faqat qo‘shadi; mavjud lidlar, shu jumladan `MERGED`, o‘zgarmaydi.
- Env yo‘q. Tartib: migratsiya → `lead-service` va `api-gateway` → frontend (FE-108 eski server bilan ham ishlaydi).
- Orqaga: eski kod yangi ustunlar bilan ishlaydi (sukutli). `down` faqat guruh va «Takror» belgisini yo‘qotadi.

## [taklif] qarorlar

1. Guruh ochiq lidlari doim birga yuradi (jadval), bitta bron sanaladi.
2. Sayt — alohida «sotuvchi»; sotuvchi lidi bilan bog‘langan sayt buyurtmasiga SMS tasdiq yo‘q, operator so‘raydi.
3. «Rad etildi» / «Yaroqsiz» bog‘langan lidga o‘tmaydi — har sotuvchining natijasi o‘ziniki.
4. Ko‘p tovarli savat avtomatik «Takror» bo‘lmaydi.
5. Bitta suhbatdagi radlar qora ro‘yxatda bitta.
6. 24 soatda 3 rad — spam to‘sig‘i.
7. «Takror» sifat reytingida dublikat kabi (yaroqli emas), dalilda alohida.
8. Rad etilgan va yakunlangan lidlar `linkedLeads` da emas, `previousLeads` da.
9. Guruhning bir lidiga yakuniy natija kiritilsa, qolganlarining broni yangilanadi (FE-108 da faqat «Takror» uchun edi).

## Ma’lum chegaralar

- Buyurtma yaratilmasa va sabab tanlangan sahifaga xos bo‘lsa (`PRICE_CHANGED`), «Takror» lid o‘zi qayta ochilmaydi.
- Avvalgi buyurtma yo‘lda ekan kelgan boshqa sotuvchi arizasi operatorga ham, BE-96 bo‘yicha nazoratchiga ham ko‘rinadi.
- Savatning ikkinchi va keyingi tovarlari bo‘yicha guruh ochilmaydi — tarixda «dublikatni operator belgilaydi» (BE-34).
- Bog‘langan lidga urinish yozuvi yozilmaydi (faqat soni) — kartada tarix izohi bor, «birinchi qo‘ng‘iroq» medianasi
  bunday lidda kechroq ko‘rinishi mumkin.

## Egaga savollar

1. «Takror» sotuvchining sifat foizini tushirsinmi? Hozir tushiradi (dublikat kabi). Mijoz boshqa sotuvchini tanlagani —
   sotuvchining aybi emas, lekin birovning mijoziga ariza yuborishni ham shu ko‘rsatadi.
2. Spam to‘sig‘i 24 soatda 3 rad — to‘g‘rimi?
3. Mijoz sotuvchi sahifasidan ariza qoldirib, keyin saytdan buyurtma bersa — hozir operator so‘raydi va saytni tanlasa haq
   platformada qoladi. Shundaymi?

## Testlar

- `apps/lead-service/src/lead-links.integration.spec.ts` (35) — TC1–TC5, guruh, parallel holatlar, spam va qora ro‘yxat, sayt,
  API, statistika, S1/S3, eski ma’lumot.
- `lead-rules.spec.ts`, `lead.integration.spec.ts`, `lead-finished-order.integration.spec.ts`,
  `test/be107-customer-cabinet.integration.spec.ts` — eski 9/10-qoida kutilmalari yangilandi.
- `telephony/call.integration.spec.ts`, `telephony/call-recording-retention.integration.spec.ts` — guruhda qo‘ng‘iroq dalili,
  ikkinchi qo‘ng‘iroq to‘sig‘i, nizoli yozuv.

```bash
TEST_DATABASE_URL=postgresql://.../marketplace_test npx jest lead-links.integration --runInBand
```

## Test serverda qo‘lda tekshirish

1. TC1: ikki sotuvchi sahifasidan bir raqam bilan bir tovarga ariza. Operator «Keyingi lid» — «Bronlarim» da ikkala lid,
   kartada «Mijozning arizalari».
2. TC2: B ni tasdiqlang → A «Takror»; `GET /affiliate/leads` (A) — `repeat: true`, haq «Yozilmaydi»; buyurtma faqat B da.
3. TC3: A sahifasidan yana ariza → `duplicate: true`, yangi lid yo‘q.
4. TC4: lidni «Rad etildi» qiling, yana ariza → `duplicate: false`; kartada «Oldingi lidlar» — sana, tovar, «Rad etildi», sabab.
5. TC5: A ni tasdiqlang, B dan ariza → yangi lid, kartada A buyurtmasi; «Takror» yoki tasdiq.
