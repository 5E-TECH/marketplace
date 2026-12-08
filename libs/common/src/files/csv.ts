/**
 * CSV katagi (matn ustunlari): formula sifatida ochilmasin (= + - @ tab CR bilan boshlansa «'»), «;», qo‘shtirnoq,
 * qator ko‘chishi yoki verguldan keyin formula belgisi bo‘lsa qo‘shtirnoqda (ajratgichi vergul bo‘lgan Excel’da ham
 * formula ochilmasin). Mahsulot nomi, izoh kabi matnni foydalanuvchi yozadi.
 *
 * Son ustunlari bu yerdan o‘tkazilmaydi: manfiy summa `'-299000` bo‘lib qolardi — ular xom butun son bo‘lib yoziladi.
 */
export const csvCell = (value: string): string => {
  const v = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[;"\r\n]|,\s*[=+\-@]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};
