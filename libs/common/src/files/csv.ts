/**
 * Formula belgisi (`= + - @`) bo‘lak boshida: katak boshi yoki vergul, «;», tab, CR, LF dan keyin — oradagi bo‘sh
 * joy, tab va qo‘shtirnoqlardan so‘ng. G4 (FE-19 review 2): ajratgichi vergul bo‘lgan Excel «;» bilan yozilgan
 * qatorni vergullardan bo‘ladi, katakning qo‘shtirnog‘i esa maydon o‘rtasida qolib oddiy belgi bo‘ladi — shuning
 * uchun himoya katak boshida emas, har bir bo‘lak boshida.
 */
const FORMULA_START = /(^|[,;\t\r\n])([ \t"]*)(?=[=+\-@])/g;

/**
 * CSV katagi (matn ustunlari) — formula sifatida ochilmasin:
 * - katakning har bir bo‘lagi (katak boshi; vergul, «;», tab, CR yoki LF dan keyingi qism) bo‘sh joy, tab va
 *   qo‘shtirnoqlardan keyin `= + - @` bilan boshlansa — shu belgi oldiga «'»: ajratgichi «;» ham, vergul ham
 *   bo‘lgan Excel’da (va qo‘shtirnoqni hisobga olmaydigan o‘quvchida) hech bir maydon formula bilan boshlanmaydi;
 * - katak tab yoki CR bilan boshlansa — oldiga «'»;
 * - «;», qo‘shtirnoq yoki qator ko‘chishi bo‘lsa — qo‘shtirnoqda (ichki qo‘shtirnoq ikkilanadi).
 * Oddiy matn («Quloqchin, qora», «Simsiz quloqchin +1») o‘zgarmaydi. Mahsulot nomi, izoh kabi matnni foydalanuvchi
 * yozadi.
 *
 * Son ustunlari bu yerdan o‘tkazilmaydi: manfiy summa `'-299000` bo‘lib qolardi — ular xom butun son bo‘lib yoziladi.
 */
export const csvCell = (value: string): string => {
  let v = value.replace(FORMULA_START, "$1$2'");
  if (/^[\t\r]/.test(v)) v = `'${v}`;
  return /[;"\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};
