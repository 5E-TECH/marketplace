/** Maxfiy qiymat o‘rniga yoziladigan belgi (log niqobi, BE-73). */
export const REDACTED = '[yashirildi]';

/**
 * Imzolangan havolalar (BE-15 yozuv, BE-30 hujjat, BE-25 CSV chiptasi): token yo‘lda — o‘zi ruxsat yoki ichida filtr
 * (mijoz ismi), shuning uchun logga yozilmaydi. BE-108: reklama obunasidan chiqish tokeni,
 * BE-109: kampaniya SMS idagi shaxsiy havola tokeni ham. BE-71:
 * Eskiz callback siri (Eskiz imzo bermaydi, sir yo‘lda). BE-137: buyurtma holati tokeni — API yo‘li (`order-status`) va
 * SMS dagi sayt havolasi (`ORDER_STATUS_URL`, `…/holat/<token>`).
 *
 * `/exports/csv-stream.js:41` — stack’dagi fayl, token emas (qator raqami yo‘qolmasin). Imzosi `js-…` bilan boshlangan
 * token fayl deb olinmaydi.
 *
 * Yangi token yo‘li qo‘shilsa — `deploy/Caddyfile` dagi `log_redacted` ga ham (Caddy jurnali, BE-73).
 */
const SIGNED =
  /(\/(?:call-recordings|signed-files|exports|marketing-consent\/unsubscribe|order-status|holat|repeat-offers|webhooks\/sms\/eskiz)\/)(?![\w.-]{1,100}\.[jt]s(?![\w-]))[^/?#\s"'<>\\]+/gi;

/**
 * BE-73: so‘rov qatoridagi maxfiy yoki shaxsiy qiymatlar — telefon, erkin qidiruv (admin mijoz ismi yoki raqamini
 * yozadi), token, kalit va imzo (MinIO `X-Amz-*` ham). Qolgan filtrlar (sana, holat, sahifa) logda qoladi.
 */
const QUERY =
  /([?&](?:[\w-]{0,40}(?:phone|token|secret|password|signature)|tel|q|query|search|(?:full_?|customer_?)?name|(?:api_?)?key|sig|sign|x-amz-credential)=)[^&#\s"<>\\]+/gi;

export function redactUrl(url: string | undefined): string | undefined {
  return url?.replace(SIGNED, '$1[havola]').replace(QUERY, `$1${REDACTED}`);
}
