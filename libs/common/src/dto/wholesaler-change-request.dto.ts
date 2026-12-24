import {
  ApiHideProperty,
  ApiProperty,
  ApiPropertyOptional,
} from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmpty,
  IsEnum,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateBy,
  ValidationArguments,
} from 'class-validator';
import { isLeadBigintId } from './lead.dto';

/**
 * BE-25 13-tur (FE-23 §10, FE-25 §8): optovik kabinetidan rekvizit va bank hisobini o‘zgartirish so‘rovi (admin
 * tasdiqlaydi; tasdiqlanguncha eskisi amal qiladi) va kirish raqamini almashtirish (SMS kod yangi raqamga).
 *
 * Rekvizit va bank so‘rovlari — catalog (`catalog.wholesaler_change_request`): tasdiq `catalog.shop` ga bitta
 * tranzaksiyada yoziladi. Kirish raqami, OTP va sessiyalar — identity. Bu fayl faqat `lead.dto` dan import qiladi:
 * `wholesaler.dto` shu fayldan ko‘rinish DTO larini oladi (aylana import bo‘lmasin — Swagger dekoratorlari klass
 * e’lon qilinganda turini o‘qiydi).
 */

/** So‘rov turi: kompaniya rekvizitlari (nom, rahbar, manzil) yoki bank hisobi. STIR hech qachon o‘zgarmaydi. */
export enum WholesalerChangeKind {
  REQUISITES = 'REQUISITES',
  BANK = 'BANK',
}

/**
 * Holat. `AWAITING_CODE` — faqat bank: SMS kod kutilmoqda (kabinet va admin ko‘rmaydi). `PENDING` — admin
 * tekshiruvida. `APPROVED` — qiymat `catalog.shop` ga yozildi (kabinetda ko‘rsatilmaydi). `REJECTED` — rad etildi
 * (izoh bilan). `CANCELLED` — optovik qaytarib oldi, yangi kod so‘ralgani sabab almashtirildi yoki SMS yuborilmadi.
 */
export enum WholesalerChangeStatus {
  AWAITING_CODE = 'AWAITING_CODE',
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  CANCELLED = 'CANCELLED',
}

/** Ochiq so‘rov: optovikda tur bo‘yicha bittadan ortiq bo‘lmaydi (jadvaldagi qisman UNIQUE indeks shu ro‘yxat bilan). */
export const WHOLESALER_CHANGE_OPEN_STATUSES: readonly WholesalerChangeStatus[] =
  [WholesalerChangeStatus.AWAITING_CODE, WholesalerChangeStatus.PENDING];

/** Bekor qilish sababi: optovik o‘zi, yangi kod so‘ralgani (oldingisi almashtirildi), SMS yuborilmadi. */
export enum WholesalerChangeCancelReason {
  USER = 'USER',
  SUPERSEDED = 'SUPERSEDED',
  OTP_NOT_SENT = 'OTP_NOT_SENT',
}

export enum WholesalerChangeDecision {
  APPROVE = 'APPROVE',
  REJECT = 'REJECT',
}

/**
 * Hisob o‘zgarishi kodlari (identity `verification_code` / `otp_state` maqsadi). Ochiq `OtpPurpose` ga qo‘shilmaydi —
 * `POST /auth/otp/send` ularni bera olmaydi. Ikkala kod ham foydalanuvchiga bog‘lanadi: bazada maqsad `PC:<userId>`
 * (`phoneChangeOtpPurpose`) va `BC:<userId>` (`bankChangeOtpPurpose`), SMS hodisasida esa `PHONE_CHANGE` va
 * `BANK_CHANGE` (matn uchun).
 */
export const ACCOUNT_OTP_PURPOSE = {
  BANK_CHANGE: 'BANK_CHANGE',
  PHONE_CHANGE: 'PHONE_CHANGE',
} as const;
export type AccountOtpPurpose =
  (typeof ACCOUNT_OTP_PURPOSE)[keyof typeof ACCOUNT_OTP_PURPOSE];

/**
 * Kirish raqamini almashtirish kodi bazada foydalanuvchi bo‘yicha saqlanadi: ikki foydalanuvchi bir xil yangi raqamni
 * so‘rasa, biri ikkinchisining kodini bekor qilmaydi va xato urinishlari bloklamaydi. `PC:` + 19 raqamgacha — 22 belgi
 * (ustun VARCHAR(30)).
 */
export const phoneChangeOtpPurpose = (userId: string | number): string =>
  `PC:${String(userId)}`;

/**
 * Bank hisobi kodi ham foydalanuvchiga bog‘lanadi: bazada maqsad `BC:<userId>`, SMS hodisasida `BANK_CHANGE`. Kod
 * raqam bo‘yicha bo‘lsa, boshqa optovik o‘z raqamiga olgan kod shu raqam keyin boshqa hisobga o‘tganda o‘sha hisobning
 * bank so‘rovini tasdiqlab yuborardi. `BC:` + 19 raqamgacha — 22 belgi (ustun VARCHAR(30)).
 */
export const bankChangeOtpPurpose = (userId: string | number): string =>
  `BC:${String(userId)}`;

/** Admin izohi — eng ko‘p belgi. */
export const WHOLESALER_CHANGE_NOTE_MAX = 1000;
/** Bir optovikdan bir soatda bitta tur bo‘yicha eng ko‘p so‘rov (har qanday holatdagi qator sanaladi). */
export const WHOLESALER_CHANGE_HOURLY_CAP = 5;
/** Bir foydalanuvchidan bir soatda kirish raqamini almashtirish so‘rovi. */
export const PHONE_CHANGE_HOURLY_CAP = 5;
/** Kirish raqami almashtirilgandan keyin bank hisobini o‘zgartirib bo‘lmaydigan muddat, soat [taklif]. */
export const BANK_CHANGE_AFTER_PHONE_COOLDOWN_HOURS = 72;
/** Rad etilgan so‘rov kabinetda qaror vaqtidan shuncha kun ko‘rinadi (yopilmasa va yangisi berilmasa) [taklif]. */
export const WHOLESALER_CHANGE_REJECTED_VISIBLE_DAYS = 30;

/** Xato matnlari (frontend mock va hujjati bilan bir xil). */
export const WHOLESALER_CHANGE_MESSAGES = {
  NOT_FOUND: 'So‘rov topilmadi',
  NAME_REQUIRED: 'Kompaniya nomini yozing',
  NAME_LONG: 'Kompaniya nomi 255 belgidan oshmasin',
  DIRECTOR_REQUIRED: 'Rahbar F.I.Sh. ni yozing',
  DIRECTOR_LONG: 'Rahbar F.I.Sh. 255 belgidan oshmasin',
  ADDRESS_TEXT: 'Manzil matn bo‘lishi kerak',
  ADDRESS_LONG: 'Manzil 1000 belgidan oshmasin',
  BANK_NAME_REQUIRED: 'Bank nomini yozing',
  BANK_NAME_LONG: 'Bank nomi 255 belgidan oshmasin',
  BANK_MFO: 'MFO 5 raqamdan iborat bo‘lishi kerak',
  BANK_ACCOUNT: 'Hisob raqami 20 raqamdan iborat bo‘lishi kerak',
  REQUISITES_PENDING: 'Oldingi so‘rov hali tekshiruvda',
  BANK_PENDING: 'Oldingi bank so‘rovi hali tekshiruvda',
  UNCHANGED: 'Rekvizitlarda o‘zgarish yo‘q',
  SAME_ACCOUNT: 'Bu hozirgi hisob — yangisini yozing',
  REQUISITES_DOCUMENT: 'Asos hujjat topilmadi — qayta yuklang',
  BANK_DOCUMENT_MISSING: 'Bank xatini yuklang',
  BANK_DOCUMENT: 'Bank xati topilmadi — qayta yuklang',
  TIN: 'STIR o‘zgarmaydi — boshqa STIR bilan yangi ariza beriladi',
  RATE_LIMITED: 'So‘rovlar juda ko‘p — 1 soatdan keyin qayta urining',
  CODE_EXPIRED: 'Kod muddati o‘tgan yoki so‘ralmagan — yangi kod so‘rang',
  CLOSED: 'So‘rov allaqachon ko‘rib chiqilgan yoki bekor qilingan',
  APPROVED_CANCEL: 'So‘rov tasdiqlangan — bekor qilib bo‘lmaydi',
  STALE:
    'Rekvizit so‘rovdan keyin o‘zgargan — rad eting, optovik qayta so‘rasin',
  /** 409 `RECENT_PHONE_CHANGE` [taklif]: o‘g‘irlangan sessiya raqamni almashtirib, darhol to‘lovni burib ololmasin. */
  RECENT_PHONE_CHANGE: `Kirish raqami yaqinda almashtirilgan — bank hisobini ${BANK_CHANGE_AFTER_PHONE_COOLDOWN_HOURS} soatdan keyin o‘zgartirish mumkin`,
} as const;

/** Kirish raqamini almashtirish — xato matnlari (identity va gateway; frontend mock bilan bir xil). */
export const PHONE_CHANGE_MESSAGES = {
  FORMAT: 'Raqam +998 va 9 raqam bo‘lishi kerak',
  SAME: 'Bu hozirgi raqam — yangisini yozing',
  TAKEN: 'Bu raqam boshqa hisobga biriktirilgan',
  CONFIRMED: 'Raqam allaqachon almashtirilgan',
  /**
   * `PATCH /auth/profile`: optovik kirish raqamini u yerda o‘zgartira olmaydi — faqat kod bilan (aks holda o‘g‘irlangan
   * sessiya kodsiz raqamni almashtirib, bank hisobini ham o‘zgartirardi; 72 soatlik cheklov chetlab o‘tilardi).
   */
  VIA_PROFILE: 'Kirish raqami profil sahifasida SMS kod bilan almashtiriladi',
  /** `PATCH /auth/profile`: sotuvchi va YaTT operator — SMS bilan kiradi, raqamni tasdiqlab almashtirish yo‘li hali yo‘q. */
  CLOSED:
    'Kirish raqami hozircha almashtirilmaydi — administratorga murojaat qiling',
} as const;

// ------------------------------------------------------------------ RPC va hodisalar

/** catalog: rekvizit va bank so‘rovlari (gateway `wholesaler/profile/*`, `admin/wholesalers/:id/*-change/*`). */
export const WHOLESALER_CHANGE_RPC = {
  /** Rekvizit so‘rovi — darhol `PENDING` (kod yo‘q). */
  REQUISITES_CREATE: 'catalog.wholesaler.requisites-change.create',
  /** Bank: `AWAITING_CODE` qatori (eski kutayotgani almashtiriladi); keyin gateway identity dan kod so‘raydi. */
  BANK_PREPARE: 'catalog.wholesaler.bank-change.prepare',
  /** Bank: kod yuborilmadi — `AWAITING_CODE` → `CANCELLED` (`OTP_NOT_SENT`); boshqa holatda hech narsa qilmaydi. */
  BANK_ABORT: 'catalog.wholesaler.bank-change.abort',
  /** Bank: kod tekshirilishidan oldin (faqat o‘qiydi) — 404 / 410 / 409 yoki `PENDING` ko‘rinishi. */
  BANK_PRE_CONFIRM: 'catalog.wholesaler.bank-change.pre-confirm',
  /** Bank: kod to‘g‘ri (identity) — `AWAITING_CODE` → `PENDING`. */
  BANK_CONFIRM: 'catalog.wholesaler.bank-change.confirm',
  /** Optovik: ochiq so‘rovni qaytarib olish yoki rad etilganini yopish. */
  CANCEL: 'catalog.wholesaler.change-request.cancel',
  /** Admin: tasdiq (qiymat `catalog.shop` ga) yoki rad. */
  REVIEW: 'catalog.wholesaler.change-request.review',
  /**
   * identity da kirish raqami almashgach (gateway, best-effort): `catalog.shop.phone` faqat eski kirish raqamiga teng
   * bo‘lsa yangisiga o‘zgaradi [taklif] — admin alohida yozgan aloqa raqamiga tegilmaydi.
   */
  LOGIN_PHONE_CHANGED: 'catalog.wholesaler.login-phone-changed',
} as const;

/** identity: hisob o‘zgarishi kodlari va kirish raqamini almashtirish. */
export const ACCOUNT_CHANGE_RPC = {
  /** Bank kodi kirish raqamiga (`purpose` faqat `BANK_CHANGE`). */
  OTP_ISSUE: 'identity.account-otp.issue',
  OTP_VERIFY: 'identity.account-otp.verify',
  PHONE_CHANGE_REQUEST: 'identity.phone-change.request',
  PHONE_CHANGE_CONFIRM: 'identity.phone-change.confirm',
} as const;

/** catalog → notification (best-effort): yangi `PENDING` so‘rov — admin va superadminga. */
export const WHOLESALER_CHANGE_REQUESTED_EVENT =
  'catalog.wholesaler.change-requested';
/** catalog → notification (best-effort): admin qarori — optovikka. */
export const WHOLESALER_CHANGE_REVIEWED_EVENT =
  'catalog.wholesaler.change-reviewed';
/** identity → notification: kirish raqami almashdi — eski raqamga SMS va kabinet xabari. */
export const ACCOUNT_PHONE_CHANGED_EVENT = 'identity.phone.changed';

/** Hisob raqami, kod va xodim ID si hodisalarga yozilmaydi. */
export interface WholesalerChangeRequestedEvent {
  /** BE-68: hodisa ID si (outbox) — qabul qiluvchi takrorni shu bo‘yicha tashlaydi. */
  eventId?: string;
  requestId: string;
  wholesalerId: string;
  wholesalerName: string;
  kind: WholesalerChangeKind;
  /** ISO 8601. */
  requestedAt: string;
}

export interface WholesalerChangeReviewedEvent {
  /** BE-68: hodisa ID si (outbox) — qabul qiluvchi takrorni shu bo‘yicha tashlaydi. */
  eventId?: string;
  requestId: string;
  wholesalerId: string;
  /** Kabinet egasi (identity) — xabar oluvchi; egasi yo‘q bo‘lsa null. */
  ownerUserId: string | null;
  kind: WholesalerChangeKind;
  decision: WholesalerChangeDecision;
  note: string | null;
  /** Faqat `BANK` + `APPROVE`: yangi hisobning oxirgi 4 raqami (SMS «…1234 ga almashtirildi»); boshqa holda null. */
  bankAccountLast4: string | null;
  /** ISO 8601. */
  decidedAt: string;
}

export interface AccountPhoneChangedEvent {
  /** BE-68: hodisa ID si (outbox) — qabul qiluvchi takrorni shu bo‘yicha tashlaydi. */
  eventId?: string;
  /** identity `phone_change_request.id` — xabar dedupe kaliti uchun. */
  requestId: string;
  userId: string;
  /** SMS ogohlantirish shu (eski) raqamga. */
  oldPhone: string;
  /** Yangi raqamning oxirgi 2 raqami. */
  newPhoneTail: string;
  /** ISO 8601. */
  changedAt: string;
}

// ------------------------------------------------------------------ kirish DTO lari

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
/** Bo‘sh manzil — o‘zgarmaydi (frontend manzilni o‘chira olmaydi). */
const trimToUndefined = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || undefined : value;
const trimToNull = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || null : value;

/** To‘ldirilgan matn (bo‘shliqsiz) va uzunlik — bitta maydonga bitta xabar (frontend birinchi xabarni ko‘rsatadi). */
function IsFilledText(
  max: number,
  emptyMessage: string,
  longMessage: string,
): PropertyDecorator {
  return ValidateBy({
    name: 'isFilledText',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'string' && value.trim() !== '' && value.length <= max,
      defaultMessage: (args?: ValidationArguments) =>
        typeof args?.value === 'string' && args.value.trim() !== ''
          ? longMessage
          : emptyMessage,
    },
  });
}

/** Hujjat ID si: yo‘q — `missing`, noto‘g‘ri ko‘rinish — `invalid` (bazaga yetmaydi). */
function IsDocumentId(missing: string, invalid: string): PropertyDecorator {
  return ValidateBy({
    name: 'isDocumentId',
    validator: {
      validate: (value: unknown) => isLeadBigintId(value),
      defaultMessage: (args?: ValidationArguments) =>
        args?.value === undefined || args.value === null || args.value === ''
          ? missing
          : invalid,
    },
  });
}

/** Kirish raqami: +998 va 9 raqam (affiliate-auth.dto dagi qoida; o‘sha fayl import qilinmaydi — aylana bo‘ladi). */
const LOGIN_PHONE = /^\+998\d{9}$/;

/** `POST /wholesaler/profile/requisites-change`. STIR o‘zgarmaydi — tanada `tin` bo‘lsa 400. */
export class WholesalerRequisitesChangeDto {
  @ApiProperty({ example: 'Gadget Trade Group MChJ', maxLength: 255 })
  @Transform(trim)
  @IsFilledText(
    255,
    WHOLESALER_CHANGE_MESSAGES.NAME_REQUIRED,
    WHOLESALER_CHANGE_MESSAGES.NAME_LONG,
  )
  name: string;

  @ApiProperty({ example: 'Karimov Akmal Botirovich', maxLength: 255 })
  @Transform(trim)
  @IsFilledText(
    255,
    WHOLESALER_CHANGE_MESSAGES.DIRECTOR_REQUIRED,
    WHOLESALER_CHANGE_MESSAGES.DIRECTOR_LONG,
  )
  directorName: string;

  /** Frontend `tin` yubormaydi; yuborilsa — umumiy «ortiqcha maydon» emas, frontend matni bilan 400. */
  @ApiHideProperty()
  @IsEmpty({ message: WHOLESALER_CHANGE_MESSAGES.TIN })
  tin?: unknown;

  @ApiPropertyOptional({
    example: 'Toshkent, Chilonzor 5',
    maxLength: 1000,
    description:
      'Berilmasa yoki bo‘sh — manzil o‘zgarmaydi (o‘chirib bo‘lmaydi)',
  })
  @Transform(trimToUndefined)
  @IsOptional()
  @IsString({ message: WHOLESALER_CHANGE_MESSAGES.ADDRESS_TEXT })
  @MaxLength(1000, { message: WHOLESALER_CHANGE_MESSAGES.ADDRESS_LONG })
  address?: string;

  @ApiPropertyOptional({
    example: '17',
    description:
      'Asos hujjat — oldin `POST /wholesaler/documents` (KYC) bilan yuklangan o‘z yopiq hujjati; boshqasi — 400 `details[documentId]`',
  })
  @IsOptional()
  @IsDocumentId(
    WHOLESALER_CHANGE_MESSAGES.REQUISITES_DOCUMENT,
    WHOLESALER_CHANGE_MESSAGES.REQUISITES_DOCUMENT,
  )
  documentId?: string;
}

/** `POST /wholesaler/profile/bank-change` — 1-qadam: yangi hisob va bank xati. */
export class WholesalerBankChangeDto {
  @ApiProperty({ example: 'Kapitalbank', maxLength: 255 })
  @Transform(trim)
  @IsFilledText(
    255,
    WHOLESALER_CHANGE_MESSAGES.BANK_NAME_REQUIRED,
    WHOLESALER_CHANGE_MESSAGES.BANK_NAME_LONG,
  )
  bankName: string;

  @ApiProperty({ example: '00873', description: 'Bank MFO, 5 raqam' })
  @Matches(/^\d{5}$/, { message: WHOLESALER_CHANGE_MESSAGES.BANK_MFO })
  bankMfo: string;

  @ApiProperty({
    example: '20208000405128739001',
    description: 'Hisob raqami, 20 raqam; hozirgisi bilan bir xil — 400',
  })
  @Matches(/^\d{20}$/, { message: WHOLESALER_CHANGE_MESSAGES.BANK_ACCOUNT })
  bankAccount: string;

  @ApiProperty({
    example: '18',
    description:
      'Bank xati — oldin `POST /wholesaler/documents` (KYC) bilan yuklangan o‘z yopiq hujjati (majburiy)',
  })
  @IsDocumentId(
    WHOLESALER_CHANGE_MESSAGES.BANK_DOCUMENT_MISSING,
    WHOLESALER_CHANGE_MESSAGES.BANK_DOCUMENT,
  )
  documentId: string;
}

/** Bank va kirish raqami tasdig‘i — SMS kod. */
export class WholesalerChangeCodeDto {
  @ApiProperty({ example: '305918' })
  @Matches(/^\d{6}$/, { message: 'Kod 6 raqamdan iborat' })
  code: string;
}

/** `POST /wholesaler/profile/phone-change` — kod yangi raqamga. */
export class WholesalerPhoneChangeDto {
  @ApiProperty({ example: '+998901234567' })
  @Transform(trim)
  @Matches(LOGIN_PHONE, { message: PHONE_CHANGE_MESSAGES.FORMAT })
  phone: string;
}

/** `POST /admin/wholesalers/{id}/bank-change|requisites-change/{requestId}/review`. */
export class ReviewWholesalerChangeDto {
  @ApiProperty({
    enum: WholesalerChangeDecision,
    example: WholesalerChangeDecision.APPROVE,
    description:
      '`APPROVE` — qiymat optovik yozuviga yoziladi (to‘lovlar shundan keyin yangi hisobga); `REJECT` — eskisi qoladi',
  })
  @IsEnum(WholesalerChangeDecision, {
    message: 'decision — APPROVE yoki REJECT',
  })
  decision: WholesalerChangeDecision;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: 'Bank xatida muhr yo‘q',
    maxLength: WHOLESALER_CHANGE_NOTE_MAX,
    description:
      'Ixtiyoriy; radda optovikka ko‘rinadi. Bo‘shliqlar olib tashlanadi, bo‘sh — null',
  })
  @IsOptional()
  @Transform(trimToNull)
  @IsString({ message: 'Izoh matn bo‘lishi kerak' })
  @MaxLength(WHOLESALER_CHANGE_NOTE_MAX, {
    message: `Izoh ${WHOLESALER_CHANGE_NOTE_MAX} belgidan oshmasin`,
  })
  note?: string | null;
}

// ------------------------------------------------------------------ javob DTO lari

/** So‘rovga biriktirilgan hujjat (KYC yopiq hujjat). */
export class WholesalerChangeFileDto {
  @ApiProperty({ example: '18' }) id: string;
  @ApiProperty({ example: 'bank-xati.pdf' }) fileName: string;
}

/** Kabinetda `PENDING` yoki rad etilgan (`REJECTED`, yopilmagan); admin javobida — faqat `PENDING`. */
export const WHOLESALER_CHANGE_VIEW_STATUSES = [
  WholesalerChangeStatus.PENDING,
  WholesalerChangeStatus.REJECTED,
] as const;
export type WholesalerChangeViewStatus =
  (typeof WHOLESALER_CHANGE_VIEW_STATUSES)[number];

export class WholesalerRequisitesChangeViewDto {
  @ApiProperty({ example: '12' }) id: string;
  @ApiProperty({
    enum: WHOLESALER_CHANGE_VIEW_STATUSES,
    example: WholesalerChangeStatus.PENDING,
    description:
      'Kabinetda `PENDING` yoki `REJECTED` (izoh bilan); admin javobida faqat `PENDING`',
  })
  status: WholesalerChangeViewStatus;
  @ApiProperty({ example: 'Gadget Trade Group MChJ' }) name: string;
  @ApiProperty({ example: 'Karimov Akmal Botirovich' }) directorName: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Toshkent, Chilonzor 5',
    description: 'null — manzil o‘zgarmaydi',
  })
  address: string | null;
  @ApiProperty({ type: WholesalerChangeFileDto, nullable: true })
  file: WholesalerChangeFileDto | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'guvohnoma.pdf',
    description: '`file.fileName` bilan bir xil (kabinet shakli)',
  })
  fileName: string | null;
  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2026-12-07T09:15:00.000Z',
  })
  requestedAt: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description: 'Admin izohi (radda)',
  })
  note: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    example: null,
    description: 'Qaror vaqti (`REJECTED`); `PENDING` da null',
  })
  decidedAt: string | null;
}

export class WholesalerBankChangeViewDto {
  @ApiProperty({ example: '13' }) id: string;
  @ApiProperty({
    enum: WHOLESALER_CHANGE_VIEW_STATUSES,
    example: WholesalerChangeStatus.PENDING,
    description:
      'Kabinetda `PENDING` yoki `REJECTED` (izoh bilan); admin javobida faqat `PENDING`',
  })
  status: WholesalerChangeViewStatus;
  @ApiProperty({ example: 'Kapitalbank' }) bankName: string;
  @ApiProperty({ example: '00873' }) bankMfo: string;
  @ApiProperty({ example: '20208000405128739001' }) bankAccount: string;
  @ApiProperty({ type: WholesalerChangeFileDto, description: 'Bank xati' })
  file: WholesalerChangeFileDto;
  @ApiProperty({ example: 'bank-xati.pdf' }) fileName: string;
  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2026-12-07T09:15:00.000Z',
  })
  requestedAt: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: null,
    description: 'Admin izohi (radda)',
  })
  note: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    example: null,
    description: 'Qaror vaqti (`REJECTED`); `PENDING` da null',
  })
  decidedAt: string | null;
}

/** Kod yuborildi (bank — kirish raqamiga, kirish raqami — yangi raqamga). */
export class WholesalerChangeChallengeDto {
  @ApiProperty({ example: '13' }) requestId: string;
  @ApiProperty({
    example: '+998901234567',
    description: 'Kod yuborilgan raqam (o‘z raqami — to‘liq)',
  })
  sentTo: string;
  @ApiProperty({
    type: String,
    format: 'date-time',
    example: '2026-12-07T09:20:00.000Z',
    description: 'Kod amal qilish muddati (5 daqiqa)',
  })
  expiresAt: string;
}

export class WholesalerPhoneChangeResultDto {
  @ApiProperty({ example: '+998901234567', description: 'Yangi kirish raqami' })
  phone: string;
}

export class WholesalerChangeCancelResultDto {
  @ApiProperty({ example: '13' }) id: string;
  @ApiProperty({
    enum: [WholesalerChangeStatus.CANCELLED, WholesalerChangeStatus.REJECTED],
    example: WholesalerChangeStatus.CANCELLED,
    description:
      '`CANCELLED` — ochiq so‘rov qaytarib olindi; `REJECTED` — rad etilgani kabinetdan yopildi',
  })
  status: WholesalerChangeStatus.CANCELLED | WholesalerChangeStatus.REJECTED;
}

// ------------------------------------------------------------------ ichki RPC kirish/chiqishi

/** gateway → catalog: optovik (JWT foydalanuvchisi) so‘rovi. */
export interface WholesalerRequisitesChangeInput {
  ownerUserId: string;
  dto: WholesalerRequisitesChangeDto;
}

export interface WholesalerBankPrepareInput {
  ownerUserId: string;
  dto: WholesalerBankChangeDto;
}

export interface WholesalerBankPrepareResult {
  requestId: string;
}

/** `BANK_ABORT` javobi: qator bekor qilindimi (`AWAITING_CODE` edi). */
export interface WholesalerBankAbortResult {
  aborted: boolean;
}

/** `BANK_ABORT`, `BANK_PRE_CONFIRM`, `BANK_CONFIRM`. */
export interface WholesalerBankRequestRef {
  ownerUserId: string;
  requestId: string;
}

export type WholesalerBankPreConfirmResult =
  | { state: WholesalerChangeStatus.AWAITING_CODE }
  | {
      state: WholesalerChangeStatus.PENDING;
      view: WholesalerBankChangeViewDto;
    };

export interface WholesalerChangeCancelInput {
  ownerUserId: string;
  kind: WholesalerChangeKind;
  requestId: string;
}

export interface WholesalerChangeReviewInput {
  wholesalerId: string;
  kind: WholesalerChangeKind;
  requestId: string;
  decision: WholesalerChangeDecision;
  note?: string | null;
  actorId?: string | null;
}

/**
 * Audit uchun (gateway `wholesaler.bank.review` / `wholesaler.requisites.review`): to‘liq hisob raqami yo‘q — faqat
 * oxirgi 4 raqam; rekvizitda — o‘zgargan maydon nomlari.
 */
export interface WholesalerChangeReviewAudit {
  requestId: string;
  kind: WholesalerChangeKind;
  decision: WholesalerChangeDecision;
  note: string | null;
  /** Rekvizit: `name`, `directorName`, `address` dan qaysilari so‘rovda boshqacha; bankda — `[]`. */
  fields: string[];
  /** Bank: eski va yangi hisobning oxirgi 4 raqami, yangi MFO; rekvizitda null. */
  fromLast4: string | null;
  toLast4: string | null;
  mfo: string | null;
}

/** `REVIEW` javobi: admin yozuvi (`adminWholesaler` orqali javobga) va audit ma’lumoti. */
export interface WholesalerChangeReviewResult<TRecord = unknown> {
  wholesaler: TRecord;
  audit: WholesalerChangeReviewAudit;
}

export interface WholesalerLoginPhoneChangedInput {
  ownerUserId: string;
  oldPhone: string;
  newPhone: string;
}

/** `LOGIN_PHONE_CHANGED` javobi: `catalog.shop.phone` yangilandimi (eski kirish raqamiga teng edi). */
export interface WholesalerLoginPhoneChangedResult {
  updated: boolean;
}

/** gateway → identity: bank kodi (faqat `BANK_CHANGE`). */
export interface AccountOtpIssueInput {
  userId: string;
  purpose: typeof ACCOUNT_OTP_PURPOSE.BANK_CHANGE;
}

export interface AccountOtpIssueResult {
  sentTo: string;
  /** ISO 8601. */
  expiresAt: string;
}

export interface AccountOtpVerifyInput {
  userId: string;
  purpose: typeof ACCOUNT_OTP_PURPOSE.BANK_CHANGE;
  code: string;
}

/** Kod to‘g‘ri (ishlatildi). Noto‘g‘ri — 400 `OTP_INVALID`, muddati o‘tgan — 410, blok — 423 (xato sifatida). */
export interface AccountOtpVerifyResult {
  ok: true;
}

export interface PhoneChangeRequestInput {
  userId: string;
  phone: string;
}

export interface PhoneChangeConfirmInput {
  userId: string;
  requestId: string;
  code: string;
}

export interface PhoneChangeConfirmResult {
  phone: string;
  previousPhone: string;
}
