/**
 * BE-71 (EQ-03): SMS matnini GSM-7 ga keltirish. Bitta «‘» yoki «—» butun xabarni UCS-2 ga o‘tkazadi: bo‘lak 153
 * o‘rniga 67 belgi, ya’ni bir xil matn ikki barobar qimmat. Bizning matnlarda bunday belgilar ko‘p («o‘», «—»).
 * Kirill va boshqa yozuvlar o‘zgarmaydi — ular baribir UCS-2 da ketadi.
 */
const GSM_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  // ‘ ’ ‚ ‛ ʻ ʼ ʹ ′ ` ´ — o‘zbekcha «o‘», «g‘» va tutuq belgisi
  [/[\u2018\u2019\u201A\u201B\u02BB\u02BC\u02B9\u2032\u0060\u00B4]/g, "'"],
  // « » “ ” „ ‟ ″
  [/[\u00AB\u00BB\u201C\u201D\u201E\u201F\u2033]/g, '"'],
  // ‐ ‑ ‒ – — ― − • ·
  [/[\u2010-\u2015\u2212\u2022\u00B7]/g, '-'],
  [/\u2026/g, '...'],
  [/\u00D7/g, 'x'],
  [/\u2116/g, 'N'],
  // uzilmas va ingichka bo‘shliqlar, tab
  [/[\t\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' '],
  // ko‘rinmas belgilar
  [/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, ''],
];

export function toGsmText(text: string): string {
  return GSM_REPLACEMENTS.reduce(
    (result, [from, to]) => result.replace(from, to),
    text,
  );
}

const GSM_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
    '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',
);
/** GSM-7 kengaytmasi: har belgi ikki o‘rin oladi. */
const GSM_EXTENDED = new Set('\f^{}\\[~]|€');

/** Matn nechta SMS bo‘lagi bo‘ladi (GSM-7: 160/153, UCS-2: 70/67). */
export function smsParts(text: string): number {
  let septets = 0;
  for (const char of text) {
    if (GSM_BASIC.has(char)) septets += 1;
    else if (GSM_EXTENDED.has(char)) septets += 2;
    else return text.length <= 70 ? 1 : Math.ceil(text.length / 67);
  }
  return septets <= 160 ? 1 : Math.ceil(septets / 153);
}
