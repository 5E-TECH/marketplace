/** Bo‘sh yoki faqat bo‘shliqdan iborat — yuborilmagan (ixtiyoriy maydon shu sabab 400 bermaydi). */
export const blankAsMissing = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || undefined : value;
