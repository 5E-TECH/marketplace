/**
 * C6.8 — avtomatik xabarlar shablonlari. Standart matn shu yerda (avval
 * `notification-events.controller.ts` ichida qattiq yozilgan edi); admin
 * tahrirlagani `notification_template` jadvalida saqlanadi va ustun turadi.
 *
 * O'zgaruvchi `{nomi}` ko'rinishida. Shablonda faqat `variables` dagilari
 * ishlatilishi mumkin — saqlashda tekshiriladi.
 */
export interface TemplateDefinition {
  name: string;
  description: string;
  variables: Record<string, string>;
  title: string;
  body: string;
}

export const NOTIFICATION_TEMPLATES = {
  register: {
    name: 'Sotuvchi arizasi qabul qilindi',
    description: 'Sotuvchi ro‘yxatdan o‘tganda unga yuboriladi',
    variables: { shopName: 'Do‘kon nomi', sellerName: 'Sotuvchi ismi' },
    title: 'Arizangiz qabul qilindi',
    body: '{shopName} do‘koni ro‘yxatdan o‘tdi va tasdiqlash uchun yuborildi.',
  },
  shop_approved: {
    name: 'Do‘kon tasdiqlandi',
    description: 'Admin do‘konni tasdiqlaganda sotuvchiga',
    variables: { shopName: 'Do‘kon nomi' },
    title: 'Do‘kon tasdiqlandi',
    body: '{shopName} do‘koningiz faol holatga o‘tdi.',
  },
  shop_rejected: {
    name: 'Do‘kon rad etildi',
    description: 'Admin do‘konni rad etganda sotuvchiga',
    variables: {
      shopName: 'Do‘kon nomi',
      reason: 'Rad etish sababi (bo‘lmasligi mumkin)',
      reasonSentence: '“ Sabab: …” jumlasi; sabab yo‘q bo‘lsa bo‘sh',
    },
    title: 'Do‘kon rad etildi',
    body: '{shopName} do‘koningiz rad etildi.{reasonSentence}',
  },
  product_hidden: {
    name: 'Mahsulot yashirildi',
    description: 'Admin mahsulotni ko‘rinishdan olganda sotuvchiga',
    variables: { productName: 'Mahsulot nomi', reason: 'Sabab' },
    title: 'Mahsulot yashirildi',
    body: '{productName} mahsulotingiz ko‘rinishdan olib tashlandi. Sabab: {reason}',
  },
  order_created: {
    name: 'Yangi buyurtma',
    description: 'Buyurtma tasdiqlanganda xaridor va sotuvchilarga',
    variables: {
      orderNumber: 'Buyurtma raqami',
      totalAmount: 'Buyurtma summasi',
    },
    title: 'Yangi buyurtma',
    body: '{orderNumber} raqamli buyurtma yaratildi.',
  },
  order_cancelled: {
    name: 'Buyurtma bekor qilindi',
    description: 'Admin buyurtmani bekor qilganda',
    variables: { orderId: 'Buyurtma raqami', reason: 'Sabab' },
    title: 'Buyurtma bekor qilindi',
    body: '#{orderId} buyurtma. Sabab: {reason}',
  },
  order_refunded: {
    name: 'Buyurtma puli qaytarildi',
    description: 'Admin buyurtma pulini qaytarganda',
    variables: { orderId: 'Buyurtma raqami', reason: 'Sabab' },
    title: 'Buyurtma puli qaytarildi',
    body: '#{orderId} buyurtma. Sabab: {reason}',
  },
  cod_reconciliation_mismatch: {
    name: 'Sverka farqi',
    description:
      'BE-21 (TZ ELC-4): kunlik COD sverkasida Elchi o‘tkazmasi buyurtma bilan mos kelmasa — moliya va nazoratchiga',
    variables: {
      date: 'Sana',
      mismatchCount: 'Mos kelmagan buyurtmalar soni',
      diffTotal: 'Farq jami, so‘m (kelgan − kutilgan)',
    },
    title: 'Sverka farqi: {date}',
    body: '{date}: Elchi o‘tkazmasi {mismatchCount} ta buyurtmada mos emas, farq {diffTotal} so‘m. Moliya → kunlik sverka.',
  },
  elchi_status_conflict: {
    name: 'Elchi holati buyurtmaga zid',
    description:
      'BE-21: Elchi xabari buyurtma holatiga zid (yetkazilgan sotuvni bekor qildi, rad etilganini «sotildi» dedi va h.k.) — buyurtma o‘zgarmaydi, moliya va nazoratchiga',
    variables: {
      orderId: 'Buyurtma raqami',
      orderStatus: 'Buyurtma holati',
      elchiStatus: 'Elchi holati',
    },
    title: 'Elchi holati zid: buyurtma {orderId}',
    body: 'Buyurtma {orderId} ({orderStatus}) — Elchi «{elchiStatus}» yubordi. Holat o‘zgarmadi. Pul va holatni qo‘lda tekshiring.',
  },
  elchi_check_mismatch: {
    name: 'Elchi tekshiruvida farq',
    description:
      'BE-46 (TZ ELC-4; ega qarori 2026-11-24 «Avtomatik so‘rov»): kunlik avtomatik Elchi tekshiruvida yangi farq (holat yoki pul) — moliya va nazoratchiga',
    variables: {
      date: 'Sana',
      newDiffCount: 'Yangi farqlar soni',
      openDiffCount: 'Ochiq farqlar jami',
      orders: 'Buyurtmalar (birinchi 20 tasi)',
    },
    title: 'Elchi tekshiruvi: {date} — {newDiffCount} ta yangi farq',
    body: '{date}: Elchi bilan tekshiruvda {newDiffCount} ta posilkada yangi farq (jami ochiq {openDiffCount}): {orders}. Moliya → Elchi sverkasi.',
  },
  balance_check_mismatch: {
    name: 'Kechki balans tekshiruvida farq',
    description:
      'BE-74 (TZ T8 «Pul»: har kecha tekshiruv, farq 0): hisob balansi yozuvlar yig‘indisiga mos emas — moliya va superadminga, kuniga bir marta',
    variables: {
      date: 'Tekshiruv kuni',
      diffTotal: 'Farqlar yig‘indisi, so‘m',
      accountCount: 'Balansi mos kelmagan hisoblar soni',
      journalCount: 'Yig‘indisi noto‘g‘ri jurnallar soni',
    },
    title: 'Balans tekshiruvida farq: {diffTotal} so‘m',
    body: '{date} kechki tekshiruvda farq {diffTotal} so‘m: {accountCount} ta hisob, {journalCount} ta jurnal. To‘lovlarni o‘tkazishdan oldin tekshiring: Moliya → Hisoblar.',
  },
  turnover_threshold: {
    name: 'Yillik tushum QQS chegarasiga yaqin',
    description:
      'BE-104 (TZ MOL-8): platforma ulushi yil boshidan ogohlantirish chegarasiga yetdi — moliya va superadminga, yiliga bir marta',
    variables: {
      year: 'Yil',
      revenue: 'Yil boshidan tushum (platforma ulushi), so‘m',
      percent: 'Tushum chegaraning necha foizi',
      limit: 'QQS chegarasi, so‘m',
    },
    title: '{year}-yil tushumi QQS chegarasining {percent}% iga yetdi',
    body: '{year}-yil boshidan platforma ulushi {revenue} so‘m — {limit} so‘m chegaraning {percent}% i. Chegaradan oshsa QQS kerak: buxgalter bilan oldindan kelishing. Moliya → Soliq hisoboti.',
  },

  withdrawal_payout_failed: {
    name: 'Pul kartaga o‘tmadi (moliya)',
    description:
      'BE-32 (TZ MOL-6): sotuvchi kartasiga yuborilgan pul provayderda rad etildi — pul sotuvchi balansida qoldi; moliyaga',
    variables: {
      withdrawalId: 'So‘rov raqami',
      affiliateId: 'Sotuvchi ID si',
      net: 'Kartaga yuborilgan summa, so‘m',
      cardMask: 'Karta niqobi',
      reason: 'Sabab',
    },
    title: 'Kartaga o‘tmadi: so‘rov {withdrawalId}',
    body: 'So‘rov {withdrawalId} (sotuvchi {affiliateId}): {net} so‘m {cardMask} kartaga o‘tmadi — {reason}. Pul sotuvchi balansida qoldi.',
  },
  withdrawal_payout_conflict: {
    name: 'Kartaga to‘lov: provayder natijasi zid',
    description:
      'BE-32: provayder natijasi so‘rov holatiga zid (masalan «o‘tmadi» deb yopilgandan keyin «o‘tdi») — moliya provayder kabinetida tekshiradi',
    variables: {
      withdrawalId: 'So‘rov raqami',
      affiliateId: 'Sotuvchi ID si',
      net: 'Kartaga yuborilgan summa, so‘m',
      conflict: 'Nima bo‘ldi',
    },
    title: 'Tekshiring: so‘rov {withdrawalId} — provayder natijasi zid',
    body: 'So‘rov {withdrawalId} (sotuvchi {affiliateId}, {net} so‘m): {conflict}',
  },
  withdrawal_overdue: {
    name: 'Pul yechish 24 soatdan oshdi',
    description:
      'BE-32 (TZ T01:498 «so‘rovdan to‘lovgacha ≤ 24 soat», MOL-6): 24 soatdan beri to‘lanmagan so‘rovlar va kartaga yuborilganiga 1 soat bo‘lib natijasi yo‘qlar («javob yo‘q») — moliyaga, har so‘rov bir marta',
    variables: {
      count: 'So‘rovlar soni',
      withdrawals: 'So‘rovlar (raqam — holat)',
    },
    title: 'To‘lanmagan so‘rovlar: {count} ta',
    body: '{count} ta pul yechish so‘rovi 24 soatdan beri to‘lanmagan yoki kartaga yuborilib javob kelmagan: {withdrawals}. Moliya → Pul yechish.',
  },

  lot_blocked: {
    name: 'Partiya sotuvdan chiqdi (muddat)',
    description:
      'BE-17 (TZ OMB-3): yaroqlilik muddatiga 60 kundan kam qolgan partiya sotuvga chiqmaydi — admin va superadminga',
    variables: {
      count: 'Partiyalar soni',
      list: 'Partiyalar (SKU, partiya, muddat, soni)',
    },
    title: 'Muddati yaqin tovar sotuvdan chiqdi: {count} partiya',
    body: '{list}. Optovikka qaytarish yoki hisobdan chiqarishni hal qiling.',
  },
  lot_blocked_wholesaler: {
    name: 'Partiya sotuvdan chiqdi (optovikka)',
    description:
      'BE-58 (TZ OMB-3, 6.12): partiya muddatiga 60 kundan kam qoldi va sotuvdan chiqdi — partiya egasi optovik kabinetiga, har partiyaga bir marta',
    variables: {
      productName: 'Mahsulot nomi',
      sku: 'SKU',
      lotNumber: 'Partiya (postavka raqami, PS-…)',
      batch: '«, seriya …» qismi; seriya yo‘q bo‘lsa bo‘sh',
      expiryDate: 'Yaroqlilik muddati (KK.OO.YYYY)',
      quantity: 'Soni (dona)',
    },
    title: 'Partiya sotuvdan chiqdi',
    body: '«{productName}» ({sku}), partiya {lotNumber}{batch}: yaroqlilik muddati {expiryDate} — 60 kundan kam qoldi, {quantity} dona sotuvdan chiqarildi. Qaytarib olishni so‘rang — Qoldiq → Partiyalar.',
  },
  lot_expiry_warning: {
    name: 'Partiya sotuvdan chiqishi yaqin (optovikka)',
    description:
      'BE-58 (TZ OMB-3, 6.12): sotuvdagi partiyaning sotuvdan chiqishiga 14 kun yoki kam qoldi [taklif] — partiya egasi optovik kabinetiga, har partiyaga bir marta',
    variables: {
      productName: 'Mahsulot nomi',
      sku: 'SKU',
      lotNumber: 'Partiya (postavka raqami, PS-…)',
      batch: '«, seriya …» qismi; seriya yo‘q bo‘lsa bo‘sh',
      expiryDate: 'Yaroqlilik muddati (KK.OO.YYYY)',
      sellableUntil: 'Oxirgi sotuv kuni (KK.OO.YYYY)',
      daysLeft: 'Sotuvdan chiqishiga necha kun qoldi',
      quantity: 'Soni (dona)',
    },
    title: 'Partiya sotuvdan chiqishiga {daysLeft} kun qoldi',
    body: '«{productName}» ({sku}), partiya {lotNumber}{batch}, {quantity} dona: {sellableUntil} dan keyin sotuvdan chiqadi (yaroqlilik muddati {expiryDate}). Sotilmasa, qaytarib olishni so‘rang — Qoldiq → Partiyalar.',
  },
  lot_stale_weekly: {
    name: 'Sotilmayotgan tovar — haftalik ro‘yxat (optovikka)',
    description:
      'BE-98 (TZ OMB-8): 90 kundan beri sotilmagan partiyalar — optovik kabinetiga haftasiga bitta (dushanba) [taklif]; qaytarib olish so‘rovi ochiq partiya kirmaydi',
    variables: {
      lotCount: 'Partiyalar soni',
      quantity: 'Jami dona',
      staleDays: 'Necha kun sotuvsiz (90)',
      list: 'Birinchi partiyalar: «nom» (PS-…, N dona, K kun); ko‘p bo‘lsa «va yana N ta»',
      weekStart: 'Hafta dushanbasi (KK.OO.YYYY)',
    },
    title: 'Sotilmayotgan tovar: {lotCount} ta partiya',
    body: '{staleDays} kundan beri sotilmagan {lotCount} ta partiya, jami {quantity} dona: {list}. Qaytarib olishni so‘rashingiz mumkin — Qoldiq → Sotilmayotgan tovar.',
  },
  problem_orders_daily: {
    name: 'Muammoli buyurtmalar (nazoratchiga, kunlik)',
    description:
      'BE-96 (TZ BUY-7): har kuni 08:00 [taklif] — 3 kundan ortiq bir holatda, manzili noto‘g‘ri va mijoz qayta so‘ragan buyurtmalar soni; nazoratchi paneliga, kuniga bir marta',
    variables: {
      date: 'Kun (KK.OO.YYYY)',
      total: 'Muammoli buyurtmalar soni',
      stale: '3 kundan ortiq bir holatda',
      address: 'Manzil noto‘g‘ri',
      reasked: 'Mijoz qayta so‘ragan',
    },
    title: 'Muammoli buyurtmalar: {total} ta',
    body: '{date}: 3 kundan ortiq bir holatda — {stale}, manzil noto‘g‘ri — {address}, mijoz qayta so‘ragan — {reasked}. Ro‘yxat: Nazoratchi → Muammoli buyurtmalar.',
  },
  call_review_quota_weekly: {
    name: 'Qo‘ng‘iroq baholash kvotasi bajarilmadi (nazoratchi va adminga, haftalik)',
    description:
      'BE-89 (TZ TEL-12): hafta tugadi, ba’zi operatorlarga haftasiga kamida 5 ta qo‘ng‘iroq bahosi yozilmagan — nazoratchi va admin paneliga, haftasiga bir marta',
    variables: {
      weekStart: 'Hafta dushanbasi (KK.OO.YYYY)',
      weekEnd: 'Hafta yakshanbasi (KK.OO.YYYY)',
      count: 'Kvotasi bajarilmagan operatorlar soni',
      required: 'Kvota (haftasiga kamida, 5)',
      list: 'Operatorlar: «ism (4/5)»; ko‘p bo‘lsa «va yana N ta»',
    },
    title: 'Baholash kvotasi bajarilmadi: {count} operator',
    body: '{weekStart}–{weekEnd} haftasida {count} operatorga {required} tadan kam baho yozildi: {list}. Kvota: Nazoratchi → Qo‘ng‘iroq baholari.',
  },
  elchi_forecast_failed: {
    name: 'Elchi prognozi yuborilmadi (adminga)',
    description:
      'BE-101 (TZ ELC-7): kunlik Elchi quvvat prognozi kanal xatosi tufayli yuborilmadi (qayta urinishlar tugadi) — admin va superadminga, kuniga bir marta',
    variables: {
      date: 'Prognoz kuni (KK.OO.YYYY)',
      channel: 'Kanal',
      attempts: 'Urinishlar soni',
      error: 'Oxirgi xato',
    },
    title: 'Elchi prognozi yuborilmadi',
    body: '{date}: Elchi’ga quvvat prognozi yuborilmadi ({channel}, {attempts} urinish). Xato: {error}. Tarix: Admin → Elchi prognozi.',
  },
  price_orange: {
    name: 'To‘q sariq narx tasdiqlandi',
    description:
      'BE-09 (TZ 2.6): admin zararli (to‘q sariq) narxni sabab bilan tasdiqlaganda superadminlarga',
    variables: {
      productName: 'Mahsulot nomi',
      price: 'Tasdiqlangan narx',
      recommended: 'Tavsiya narx',
      reason: 'Sabab',
    },
    title: 'To‘q sariq narx tasdiqlandi',
    body: '{productName}: {price} so‘m (tavsiya {recommended}). Sabab: {reason}',
  },
} satisfies Record<string, TemplateDefinition>;

export type TemplateKey = keyof typeof NOTIFICATION_TEMPLATES;

export const isTemplateKey = (key: string): key is TemplateKey =>
  Object.prototype.hasOwnProperty.call(NOTIFICATION_TEMPLATES, key);

const PLACEHOLDER = /\{(\w+)\}/g;

/** Matndagi `{nomi}` o'zgaruvchilari. */
export function placeholders(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((match) => match[1]);
}

/** `{nomi}` o'zgaruvchilarisiz matn — ortiqcha qavsni topish uchun. */
export function stripPlaceholders(text: string): string {
  return text.replace(PLACEHOLDER, '');
}

/** Qiymati yo'q o'zgaruvchi bo'sh satrga aylanadi. */
export function renderTemplate(
  text: string,
  values: Record<string, unknown>,
): string {
  return text.replace(PLACEHOLDER, (_, name: string) => {
    const value = values[name];
    return value === undefined || value === null ? '' : String(value);
  });
}
