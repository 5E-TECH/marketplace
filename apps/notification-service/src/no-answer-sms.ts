/**
 * BE-49 (TZ 5-bo‘lim 13-qoida; 6.12 «Javob bermadi (13-qoida) — Mijoz — SMS»): javob bermagan mijozga SMS matni.
 * Asosiy gap TZ dan («Buyurtmangiz bo‘yicha qo‘ng‘iroq qildik»); brend va aloqa telefoni (EQ-05) — [taklif].
 */
export const NO_ANSWER_SMS = {
  type: 'lead_no_answer',
  title: 'Buyurtmangiz bo‘yicha qo‘ng‘iroq qildik',
} as const;

const CONTACT_PHONE = /^\+998\d{9}$/;

/** «+998712000000» → «+998 71 200 00 00». */
function formatPhone(phone: string): string {
  return `${phone.slice(0, 4)} ${phone.slice(4, 6)} ${phone.slice(6, 9)} ${phone.slice(9, 11)} ${phone.slice(11)}`;
}

/**
 * SMS matni [taklif]: «Elchi Market: Buyurtmangiz bo‘yicha qo‘ng‘iroq qildik, lekin bog‘lana olmadik. Tez orada yana
 * qo‘ng‘iroq qilamiz. Aloqa: +998 71 200 00 00». Aloqa telefoni (`CUSTOMER_SUPPORT_PHONE`) berilmasa yoki noto‘g‘ri
 * bo‘lsa — oxirgi gapsiz.
 */
export function noAnswerSmsText(contactPhone?: string | null): string {
  const phone = String(contactPhone ?? '').trim();
  const contact = CONTACT_PHONE.test(phone)
    ? ` Aloqa: ${formatPhone(phone)}`
    : '';
  return (
    'Elchi Market: Buyurtmangiz bo‘yicha qo‘ng‘iroq qildik, lekin bog‘lana olmadik. ' +
    `Tez orada yana qo‘ng‘iroq qilamiz.${contact}`
  );
}
