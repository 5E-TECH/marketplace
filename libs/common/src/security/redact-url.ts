/** Maxfiy qiymat o‘rniga yoziladigan belgi (log niqobi, BE-73). */
export const REDACTED = '[yashirildi]';

/**
 * Imzolangan havolalar (BE-15 yozuv, BE-30 hujjat, BE-25 CSV chiptasi): token yo‘lda — o‘zi ruxsat yoki ichida filtr
 * (mijoz ismi), shuning uchun logga yozilmaydi. BE-108: reklama obunasidan chiqish tokeni ham.
 *
 * Yangi token yo‘li qo‘shilsa — `deploy/Caddyfile` dagi `log_redacted` ga ham (Caddy jurnali, BE-73).
 */
const SIGNED =
  /(\/(?:call-recordings|signed-files|exports|marketing-consent\/unsubscribe)\/)[^/?#\s"'<>\\]+/gi;

/**
 * BE-73: so‘rov qatoridagi maxfiy yoki shaxsiy qiymatlar — telefon, erkin qidiruv (admin mijoz ismi yoki raqamini
 * yozadi), token, kalit va imzo (MinIO `X-Amz-*` ham). Qolgan filtrlar (sana, holat, sahifa) logda qoladi.
 */
const QUERY =
  /([?&](?:[\w-]*phone|tel|q|query|search|(?:full_?|customer_?)?name|[\w-]*token|(?:api_?)?key|[\w-]*secret|[\w-]*password|sig|sign|[\w-]*signature|x-amz-credential)=)[^&#\s"'<>\\]+/gi;

export function redactUrl(url: string | undefined): string | undefined {
  return url?.replace(SIGNED, '$1[havola]').replace(QUERY, `$1${REDACTED}`);
}
