/**
 * Matndagi telefon raqamini yashiradi (`+998 90 123-45-67`, `998901234567`, `901234567`, `90 123 45 67`). Telegramga
 * boradigan xabarlar tuzilishida mijoz raqami yo‘q (BE-47); bu — admin qo‘lda yozgan sabab yoki izohga raqam tushib
 * qolgan holat uchun ikkinchi himoya. Summalar («1 250 000»), sana va hujjat raqamlari o‘zgarmaydi.
 */
const PHONE =
  /(?<![\d-])(?:\+?998[\s().-]*)?\d{2}[\s().-]*\d{3}[\s.-]*\d{2}[\s.-]*\d{2}(?!\d)/g;

export function hidePhones(text: string): string {
  return text.replace(PHONE, '***');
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
