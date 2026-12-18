/**
 * BE-57 (R12): erkin matn (vakil F.I.Sh., ishonchnoma №, e’tiroz, rad etish sababi, izoh) — saqlash, xabar va PDF
 * uchun bitta qoida. Finance `pdfText` (remittance-export) ma’nosining nusxasi + yo‘nalish (bidi) belgilari; finance
 * o‘zi o‘zgarmaydi (BE-62 u yerda ishlaydi — keyin shu helperga o‘tkaziladi).
 *
 * - bo‘sh joylar, qator ko‘chishlari va C0/C1 boshqaruv belgilari (U+0085 NEL ham — `\s` uni qamramaydi, pdfkit esa
 *   qator ko‘chishi deb biladi) — bitta probelga;
 * - yo‘nalish belgilari (U+200E/F, U+202A–E, U+2066–9) — olib tashlanadi: matnni ko‘zga boshqacha ko‘rsatib
 *   aldashga ishlatiladi, ko‘rinmaydi;
 * - boshi va oxiri qirqiladi; `max` berilsa — uzuni «…» bilan (jami `max`), surrogat juft buzilmaydi.
 */
// eslint-disable-next-line no-control-regex
const SPACES = /[\s\u0000-\u001f\u007f-\u009f]+/g;
const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

export function plainText(value: string, max?: number): string {
  const flat = String(value).replace(BIDI, '').replace(SPACES, ' ').trim();
  if (max === undefined || flat.length <= max) return flat;
  if (max <= 1) return '…'.slice(0, Math.max(0, max));
  return `${flat
    .slice(0, max - 1)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trimEnd()}…`;
}

/**
 * class-transformer `@Transform` uchun: matn — `plainText` (bo‘sh bo‘lsa `''` — keyingi validator «bo‘sh» deydi),
 * matn emas — o‘z holicha (validator turini tekshiradi).
 */
export const toPlainText = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? plainText(value) : value;

/** Ixtiyoriy maydon uchun: tozalangandan keyin bo‘sh — null; matn emas — o‘z holicha. */
export const toPlainTextOrNull = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? plainText(value) || null : value;
