/** Token tekshiruvi natijasi (BE-86). */
export enum CaptchaResult {
  /** Provayder tokenni tasdiqladi. */
  VALID = 'VALID',
  /** Token soxta, muddati o‘tgan yoki ishlatilgan — mijoz captcha’dan qayta o‘tadi (400). */
  INVALID = 'INVALID',
  /** Provayder javob bermadi yoki sozlama noto‘g‘ri — mijoz aybdor emas, lid tekshiruvga tushadi. */
  UNAVAILABLE = 'UNAVAILABLE',
}

/** Captcha provayderi (BE-86): tanlov EQ-17 dan keyin, lid qabuli faqat shu interfeysni biladi. */
export interface CaptchaVerifier {
  verify(token: string): Promise<CaptchaResult>;
}

/** Sozlamadagi adapter; provayder sozlanmagan bo‘lsa — `null` (captcha o‘chiq). */
export const CAPTCHA_VERIFIER = Symbol('CAPTCHA_VERIFIER');
