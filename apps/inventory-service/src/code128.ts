/**
 * BE-59: Code128 shtrix-kodi (ISO/IEC 15417) — SKU yorlig‘i uchun, tashqi kutubxonasiz.
 * Belgi — 6 ta element (chiziq, bo‘shliq, …) kengligi modullarda, jami 11; STOP — 7 element, 13 modul.
 * Raqamlar (juft uzunlik, ≥ 4) — C to‘plami (ikki raqam bitta belgi, kalta chiziq), qolgani — B to‘plami
 * (ASCII 32–126). Nazorat belgisi: (start + Σ qiymat × o‘rin) mod 103.
 */
export const CODE128_PATTERNS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
]; // prettier-ignore

export const CODE128_START_B = 104;
export const CODE128_START_C = 105;
export const CODE128_STOP = 106;
/** Bir yorliqqa sig‘adigan kod uzunligi chegarasi [taklif]. */
export const CODE128_MAX_LENGTH = 48;

export interface Code128 {
  /** Belgilar qiymatlari: start, ma’lumot, nazorat, stop. */
  codes: number[];
  /** Chiziq/bo‘shliq kengliklari (modul), birinchisi — chiziq; sokin zona kirmaydi. */
  widths: number[];
  /** Jami modul (sokin zonasiz). */
  modules: number;
}

/** Code128 ga sig‘adimi: bo‘sh emas, ASCII 32–126, uzunlik chegarasida. */
export function code128Encodable(text: string): boolean {
  return (
    text.length > 0 &&
    text.length <= CODE128_MAX_LENGTH &&
    /^[\x20-\x7e]+$/.test(text)
  );
}

export function encodeCode128(text: string): Code128 {
  if (!code128Encodable(text))
    throw new Error(
      `Code128: kod 1–${CODE128_MAX_LENGTH} belgi, faqat lotin harf, raqam va ASCII belgilar bo‘lishi kerak`,
    );
  const numeric = /^\d+$/.test(text) && text.length >= 4 && !(text.length % 2);
  const start = numeric ? CODE128_START_C : CODE128_START_B;
  const data = numeric
    ? Array.from({ length: text.length / 2 }, (_, i) =>
        Number(text.slice(i * 2, i * 2 + 2)),
      )
    : Array.from(text, (char) => char.charCodeAt(0) - 32);
  const checksum =
    data.reduce((sum, value, index) => sum + value * (index + 1), start) % 103;
  const codes = [start, ...data, checksum, CODE128_STOP];
  const widths = codes.flatMap((code) =>
    Array.from(CODE128_PATTERNS[code], Number),
  );
  return {
    codes,
    widths,
    modules: widths.reduce((sum, width) => sum + width, 0),
  };
}
