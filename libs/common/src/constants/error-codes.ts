import { HttpStatus } from '@nestjs/common';

/**
 * Barqaror mashina-o'qiydigan xato kodlari — API_CONTRACT.md §1.5.
 * Frontend shu kodlarga qarab ish ko'radi (matn o'zgarishi mumkin, kod — yo'q).
 */
export enum ErrorCode {
  VALIDATION_ERROR = 'VALIDATION_ERROR',
  BUSINESS_RULE_VIOLATION = 'BUSINESS_RULE_VIOLATION',
  UNAUTHENTICATED = 'UNAUTHENTICATED',
  FORBIDDEN = 'FORBIDDEN',
  NOT_FOUND = 'NOT_FOUND',
  CONFLICT = 'CONFLICT',
  INVALID_STATE = 'INVALID_STATE',
  INSUFFICIENT_STOCK = 'INSUFFICIENT_STOCK',
  /** BE-19: omborda skanerlangan tovar buyurtmadagisi emas (OMB-2). */
  WRONG_ITEM = 'WRONG_ITEM',
  RATE_LIMITED = 'RATE_LIMITED',
  /** BE-06 (SOT-1, FE-04): SMS kod va sotuvchi ro‘yxati. */
  PHONE_OPERATOR_INVALID = 'PHONE_OPERATOR_INVALID',
  PHONE_ALREADY_REGISTERED = 'PHONE_ALREADY_REGISTERED',
  ACCOUNT_NOT_FOUND = 'ACCOUNT_NOT_FOUND',
  OTP_INVALID = 'OTP_INVALID',
  OTP_EXPIRED = 'OTP_EXPIRED',
  OTP_BLOCKED = 'OTP_BLOCKED',
  OFFER_NOT_ACCEPTED = 'OFFER_NOT_ACCEPTED',
  REGISTRATION_EXPIRED = 'REGISTRATION_EXPIRED',
  /** BE-25 5-tur (FE-04): JShShIR arizasi. */
  PINFL_INVALID = 'PINFL_INVALID',
  PROFILE_NAME_REQUIRED = 'PROFILE_NAME_REQUIRED',
  DOCUMENT_NOT_FOUND = 'DOCUMENT_NOT_FOUND',
  /** BE-142: pul izi — bunday buyurtma yo‘q (FE-42 §5). */
  ORDER_NOT_FOUND = 'ORDER_NOT_FOUND',
  ALREADY_PENDING = 'ALREADY_PENDING',
  ALREADY_VERIFIED = 'ALREADY_VERIFIED',
  NAME_CHANGED = 'NAME_CHANGED',
  /**
   * BE-25 13-tur (FE-23 §10): optovik rekvizit/bank so‘rovi — ochiq so‘rov bor (409), so‘rov yopilgan (409), so‘rovdan
   * keyin rekvizit o‘zgargan (409, tasdiqlab bo‘lmaydi), kirish raqami yaqinda almashgan — bank o‘zgarmaydi (409).
   */
  CHANGE_REQUEST_PENDING = 'CHANGE_REQUEST_PENDING',
  CHANGE_REQUEST_CLOSED = 'CHANGE_REQUEST_CLOSED',
  CHANGE_REQUEST_STALE = 'CHANGE_REQUEST_STALE',
  RECENT_PHONE_CHANGE = 'RECENT_PHONE_CHANGE',
  /**
   * BE-25 14-tur (FE-19, F4): sverka o‘qishi (kunlar, posilkalar, kechikkanlar, kun eksporti) umumiy muddatdan oshdi —
   * 503; gateway foydalanuvchiga «davrni qisqartirib qayta urinib ko‘ring» deydi.
   */
  RECONCILIATION_TIMEOUT = 'RECONCILIATION_TIMEOUT',
  FILE_REQUIRED = 'FILE_REQUIRED',
  FILE_TOO_LARGE = 'FILE_TOO_LARGE',
  FILE_TYPE_INVALID = 'FILE_TYPE_INVALID',
  PAYLOAD_TOO_LARGE = 'PAYLOAD_TOO_LARGE',
  /** BE-84: Telegram bot serverda sozlanmagan (503); Telegram javob bermadi (503). */
  TELEGRAM_NOT_CONFIGURED = 'TELEGRAM_NOT_CONFIGURED',
  TELEGRAM_UNAVAILABLE = 'TELEGRAM_UNAVAILABLE',
  /** BE-136: «Qaytganda xabar bering» o‘chiq (503); mahsulot hozir omborda bor — obuna kerak emas (409). */
  BACK_IN_STOCK_DISABLED = 'BACK_IN_STOCK_DISABLED',
  PRODUCT_IN_STOCK = 'PRODUCT_IN_STOCK',
  /**
   * BE-109: reklama SMS i o‘chiq yoki havola sozlanmagan — kampaniya boshlanmaydi (409); kampaniya holati bu amalga
   * mos emas (409); SMS dagi shaxsiy havola muddati o‘tgan (410).
   */
  REPEAT_CAMPAIGN_SENDING_DISABLED = 'REPEAT_CAMPAIGN_SENDING_DISABLED',
  REPEAT_CAMPAIGN_INVALID_STATUS = 'REPEAT_CAMPAIGN_INVALID_STATUS',
  REPEAT_OFFER_EXPIRED = 'REPEAT_OFFER_EXPIRED',
  /**
   * BE-140: SMS kod vaqtincha o‘chiq — SMS bilan kirish, ro‘yxat va tiklash yopiq (409); SMS yoqiq — parol bilan hisob
   * ochilmaydi (409); vaqtinchalik parol hali almashtirilmagan — boshqa yo‘llar yopiq (403).
   */
  SMS_LOGIN_DISABLED = 'SMS_LOGIN_DISABLED',
  SMS_LOGIN_ENABLED = 'SMS_LOGIN_ENABLED',
  PASSWORD_CHANGE_REQUIRED = 'PASSWORD_CHANGE_REQUIRED',
  /**
   * BE-80: YaTT operator tasdiqlanmagan — ariza sahifasidan boshqa yo‘llar yopiq (403); ariza allaqachon ko‘rib
   * chiqilgan yoki yangisi bilan almashtirilgan (409); shu STIR bilan boshqa operator tasdiqlangan (409).
   */
  OPERATOR_NOT_APPROVED = 'OPERATOR_NOT_APPROVED',
  APPLICATION_CLOSED = 'APPLICATION_CLOSED',
  TIN_TAKEN = 'TIN_TAKEN',
  INTERNAL_ERROR = 'INTERNAL_ERROR',
}

/** HTTP status → standart errorCode (custom kod berilmasa shu ishlatiladi). */
export const STATUS_TO_ERROR_CODE: Record<number, ErrorCode> = {
  [HttpStatus.BAD_REQUEST]: ErrorCode.VALIDATION_ERROR,
  [HttpStatus.UNAUTHORIZED]: ErrorCode.UNAUTHENTICATED,
  [HttpStatus.FORBIDDEN]: ErrorCode.FORBIDDEN,
  [HttpStatus.NOT_FOUND]: ErrorCode.NOT_FOUND,
  [HttpStatus.CONFLICT]: ErrorCode.CONFLICT,
  [HttpStatus.UNPROCESSABLE_ENTITY]: ErrorCode.INSUFFICIENT_STOCK,
  [HttpStatus.TOO_MANY_REQUESTS]: ErrorCode.RATE_LIMITED,
  [HttpStatus.PAYLOAD_TOO_LARGE]: ErrorCode.PAYLOAD_TOO_LARGE,
  [HttpStatus.INTERNAL_SERVER_ERROR]: ErrorCode.INTERNAL_ERROR,
};
