# BE-60: yig‘ishda 14:00 chegarasi yo‘q — tasdiqlangan buyurtma darhol ro‘yxatda (TZ 6.6 OMB-4)

Trello: https://trello.com/c/tASM7CuL. Bog‘liq: BE-19 (yig‘ish ro‘yxati). `[taklif]` — ega tasdiqlashi kerak bo‘lgan qaror.

Ega qarori (2026-12-23): «Hozircha bu muhim emas, chunki ombor Elchi omboridan foydalanadi, ular istagan vaqtida
tasdiqlangan buyurtmani yig‘ib qabul qilib qo‘yishi mumkin bo‘lsin!». Olib ketish to‘lqinlari qurilmaydi.

## Nima o‘zgardi

| | Avval | Endi |
| --- | --- | --- |
| Yig‘ish kuni (`pickDateFor`) | 14:00 gacha tasdiqlangan — shu kun, keyin — ertasi kun | tasdiqlangan Toshkent kuni, soat farqsiz |
| 16:30 da tasdiqlangan buyurtma | ertangi ro‘yxatda | shu zahoti bugungi ro‘yxatda, `overdue: false` |
| Kechikkan (`overdue`) | yig‘ish kuni so‘ralgan kundan oldin | o‘zgarmadi |

- Qoida bitta joyda: `libs/common/src/dto/fulfillment.dto.ts` (`pickDateFor`). `PICK_CUTOFF_HOUR` olib tashlandi; o‘rniga
  sozlama yo‘q — to‘lqin ham, olib ketish vaqti ham sozlanmaydi.
- Kun Toshkent yarim tunida almashadi: 23:59 dagi tasdiq — shu kun, 00:00 dagisi — yangi kun.
- Ro‘yxat so‘rovi (`pick_date <= kun`, ochiq vazifalar) o‘zgarmadi.

## Migratsiya

`1800000060000-be60-pick-date-today` (checkout, faqat ma’lumot): ertangi sanali **ochiq** vazifalar (`TO_PICK`, `PICKED`,
`PACKED`) bugungi (Toshkent) sanaga ko‘chadi — bu ularning tasdiqlangan kuni. Topshirilgan (`HANDED_OVER`) va bekor
qilingan (`CANCELLED`) vazifalar, bugungi va kechikkanlar o‘zgarmaydi. Takror ishga tushsa hech narsa o‘zgarmaydi. `down` —
bo‘sh: eski sana kerak emas, eski kod bugungi sanali vazifani ham ko‘rsatadi.

**Deploy oralig‘i.** Migratsiya yurgandan keyin eski checkout-service hali ishlab tursa (migratsiya alohida qadam bo‘lsa —
`DB_AUTO_MIGRATE=false` yoki servis rollari yoqilgan, BE-36; yoki eski nusxa hali to‘xtamagan bo‘lsa), 14:00 dan keyin
tasdiqlangan buyurtma yana ertangi sana oladi. U yo‘qolmaydi — ertasi kuni ro‘yxatga chiqadi, lekin bugun ko‘rinmaydi;
migratsiya esa ikkinchi marta o‘zi yurmaydi. Shuning uchun: deployni 14:00 dan oldin qiling yoki eski nusxalar to‘xtagach
pastdagi tekshiruvni (4-qadam) bajaring; son 0 bo‘lmasa — o‘sha amalni qo‘lda takrorlang (takror xavfsiz):

```sql
UPDATE checkout.fulfillment_task
   SET pick_date = (now() AT TIME ZONE 'Asia/Tashkent')::date, updated_at = now()
 WHERE status IN ('TO_PICK', 'PICKED', 'PACKED')
   AND pick_date > (now() AT TIME ZONE 'Asia/Tashkent')::date;
```

**O‘tish kuni.** Deploydan bir kun oldin 14:00 dan keyin tasdiqlangan ochiq vazifalar allaqachon bugungi sanali — ular shu
kuni `overdue: false` bo‘lib turadi (eski qoida bo‘yicha), ertasidan boshlab hamma vazifa yangi qoidada.

## 14:00 ga tayangan boshqa joylar

| Joy | Holat |
| --- | --- |
| Admin buyurtmalari: `statusDetail` («Tasdiqlandi» ostidagi izoh) | «bugungi to‘lqin» / «ertangi to‘lqin» / «16.01 to‘lqini» → «bugungi yig‘ish» / «16.01 yig‘ishi» |
| Admin buyurtma kartasi: `shipDate`, `picking.wave` | nom va shakl o‘zgarmadi; qiymat — yig‘ish kuni: yangi buyurtmalarda tasdiqlangan kun, BE-60 dan oldin 14:00 dan keyin tasdiqlangan va migratsiya tegmaganlarida — ertasi kun |
| OpenAPI: `GET /warehouse/pick-list` tavsifi, admin buyurtma misollari | yangilandi |
| `scripts/staging/qa01-chain.mjs` | ertangi sana o‘rniga bugungi ro‘yxatni so‘raydi |
| BE-101 (Elchi prognozi) | hisobi `pick_date` ga tayanmaydi — kod o‘zgarmadi; hujjatdagi 14:00 izohlari yangilandi |
| BE-95 (ikki posilka) | ikkala posilka vazifasi shu funksiyadan sana oladi — alohida o‘zgarish yo‘q |
| BE-96 (muammoli buyurtmalar), BE-74 (metrikalar), BE-79 (eksportlar) | yig‘ish kunidan foydalanmaydi |

BE-19 migratsiyasidagi (`1796428800000`) 14:00 hisobi tegilmadi — eski migratsiya o‘zgartirilmaydi. TZ matni bu repoda yo‘q:
OMB-4 dagi 14:00 qoidasini TZ da yangilash — EQ-16.

## Qarorlar [taklif]

1. Yig‘ish kuni — operator **tasdiqlagan** Toshkent kuni (buyurtma yaratilgan vaqt emas); `PICK_CUTOFF_HOUR` o‘chirildi.
2. Kechqurun tasdiqlanib shu kuni yig‘ilmagan buyurtma ertalab `overdue: true` bo‘ladi (avval 14:00 dan keyingilar ertasi
   kuni «bugungi» edi). Bu TC3 qoidasining natijasi; ombor kechasi ishlamasa, ertalab ro‘yxatda kechikkanlar ko‘proq ko‘rinadi.
3. Admin matni «to‘lqin» emas, «yig‘ish»: to‘lqin tushunchasi qolmadi.
4. `picking.wave` maydonining nomi saqlandi — frontend shartnomasi buzilmasin.

## Frontend uchun

- `GET /warehouse/pick-list` shakli o‘zgarmadi. `date` bermasdan so‘rash kifoya; `date` ga ertangi kun berilsa, bugungi ochiq
  vazifalar `overdue: true` bilan qaytadi — «ertangi ro‘yxat» degan ko‘rinish kerak emas.
- `statusDetail` — tayyor matn, yuqoridagi yangi ko‘rinishda. `picking.wave` yonidagi «To‘lqin» yozuvi «Yig‘ish kuni» bo‘lsin.

## Test serverda qo‘lda tekshirish

1. **TC1** — 14:00 dan keyin lidni tasdiqlang; shu zahoti `GET /warehouse/pick-list` (kun bermasdan) da buyurtma bor,
   `pickDate` — bugun, `overdue: false`.
2. **TC2** — 14:00 gacha tasdiqlangan buyurtma — avvalgidek bugungi ro‘yxatda.
3. **TC3** — kecha tasdiqlanib yig‘ilmagan buyurtma — ro‘yxat boshida, `overdue: true`.
4. Migratsiya o‘tib, eski nusxalar to‘xtagach (0 bo‘lishi kerak; bo‘lmasa — «Deploy oralig‘i» dagi amal):
   `SELECT count(*) FROM checkout.fulfillment_task WHERE status IN ('TO_PICK','PICKED','PACKED') AND pick_date > (now() AT TIME ZONE 'Asia/Tashkent')::date;`
