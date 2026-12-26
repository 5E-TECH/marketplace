import { Injectable } from '@nestjs/common';

/**
 * Raqamni provayderda almashtirish (BE-93; TZ TEL-15) — provayderga bog‘liq bo‘lmagan interfeys. Provayder EQ-02 da
 * tanlanadi: o‘shanda shu interfeysga adapter yoziladi va `PHONE_NUMBER_PROVISIONER` ga ulanadi; tekshiruv, audit va
 * xabar o‘zgarmaydi.
 */
export interface PhoneNumberProvisioner {
  /** false — almashtirish o‘rniga faqat «spam» belgisi va adminga xabar. */
  isConfigured(): boolean;
  /**
   * Eski raqam o‘rniga yangi mahalliy raqam. Adapter shartlari:
   * - `requestId` bo‘yicha idempotent: javob yo‘qolsa keyingi kun xuddi shu kalit bilan qayta so‘raladi va ikkinchi
   *   raqam sotib olinmasligi kerak;
   * - o‘z kutish vaqti bilan (cheksiz kutmaydi);
   * - aniq rad (hech narsa almashtirilmadi) — `PhoneNumberRejectedError`. Boshqa har qanday xato (vaqt tugadi, aloqa
   *   uzildi) — natija noma’lum: provayder raqamni almashtirgan bo‘lishi mumkin, shuning uchun javob aniqlanguncha
   *   admin raqamni navbatga qaytara olmaydi;
   * - xato matni admin xabariga chiqadi: unda token yoki kalit bo‘lmasligi kerak.
   */
  replace(input: ReplaceNumberInput): Promise<ReplacedNumber>;
}

export interface ReplaceNumberInput {
  requestId: string;
  number: string;
  provider: string | null;
}

export interface ReplacedNumber {
  /** +998XXXXXXXXX */
  number: string;
  provider?: string | null;
}

/** Provayder aniq rad etdi: eski raqam o‘zida qoldi (`TelephonyRejectedError` kabi, BE-15). */
export class PhoneNumberRejectedError extends Error {}

export const PHONE_NUMBER_PROVISIONER = Symbol('PHONE_NUMBER_PROVISIONER');

/** EQ-02 gacha: provayder yo‘q — hech qachon almashtirmaydi. */
@Injectable()
export class StubPhoneNumberProvisioner implements PhoneNumberProvisioner {
  isConfigured(): boolean {
    return false;
  }

  replace(): Promise<ReplacedNumber> {
    return Promise.reject(
      new PhoneNumberRejectedError(
        'raqam almashtirish provayderi ulanmagan (EQ-02)',
      ),
    );
  }
}
