const FREE_TEXT = /\s*(?:Sabab|Izoh): /;

/**
 * Xodim qo‘lda yozgan sabab yoki izohni Telegram matnidan olib tashlaydi: unda mijoz ismi, raqami yoki manzili bo‘lishi
 * mumkin va buni avtomatik aniqlab bo‘lmaydi. Xabarlarning qolgan qismi tizim matni — mijoz ma’lumoti yo‘q (BE-47).
 * `reason` — xabar ma’lumotidagi sabab: admin shablonni «Sabab:» siz qayta yozgan bo‘lsa ham topiladi.
 */
export function withoutFreeText(body: string, reason: string | null): string {
  const marker = body.search(FREE_TEXT);
  const quoted = reason?.trim() ? body.indexOf(reason.trim()) : -1;
  const cuts = [marker, quoted].filter((index) => index >= 0);
  if (!cuts.length) return body;
  return `${body.slice(0, Math.min(...cuts)).trimEnd()} Sabab — kabinetda.`.trim();
}

/** Bot javoblari [taklif]. */
export const BOT_TEXT = {
  linked:
    'Ulandi. Endi kabinet xabarlari shu yerga keladi. Turlarini kabinetda tanlaysiz, uzish — /stop.',
  alreadyLinked: 'Bu chat kabinetingizga allaqachon ulangan.',
  invalidLink:
    'Havola eskirgan yoki ishlatilgan. Kabinetda «Telegramni ulash» ni bosib, yangi havola oling.',
  chatTaken:
    'Bu Telegram boshqa kabinetga ulangan. Avval shu yerda /stop yuboring, keyin havolani qayta oching.',
  stopped:
    'Uzildi — bu chatga boshqa xabar yuborilmaydi. Qayta ulash uchun kabinetdan yangi havola oling.',
  notLinked: 'Bu chat hech qaysi kabinetga ulanmagan.',
  help: 'Bu bot Elchi Market kabineti xabarlarini yuboradi. Ulash uchun kabinetda «Telegramni ulash» ni bosing. Uzish — /stop.',
} as const;
