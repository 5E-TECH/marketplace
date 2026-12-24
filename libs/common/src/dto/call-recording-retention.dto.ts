import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

/**
 * Qo‘ng‘iroq yozuvini saqlash (BE-52; TZ TEL-6, T4 `call_recording`, T6 «Yozuv»). Oddiy yozuv
 * `recording_retention_days` (sukut 90) saqlanadi va muddatda o‘chiriladi; nizoli buyurtma yozuvi — 1 yil, o‘z
 * shifrlangan nusxasi bilan (provayder o‘chirgandan keyin ham tinglanadi).
 */

/** TZ TEL-6: oddiy yozuv muddati (kun), sukut. */
export const RECORDING_RETENTION_DEFAULT_DAYS = 90;
/** Sozlama chegaralari [taklif]. */
export const RECORDING_RETENTION_MIN_DAYS = 1;
export const RECORDING_RETENTION_MAX_DAYS = 3650;
/** TZ TEL-6: nizoli buyurtma yozuvi — nizo belgilangan paytdan 1 yil. */
export const RECORDING_DISPUTE_KEEP_YEARS = 1;

/** Nizo manbai. */
export enum CallRecordingDisputeReason {
  /** BE-44: mijoz qaytarish so‘radi (buyurtma RETURN_REQUESTED). */
  RETURN_REQUESTED = 'RETURN_REQUESTED',
  /** Admin buyurtmani «nizoli» deb belgiladi (checkout). */
  ORDER_DISPUTE = 'ORDER_DISPUTE',
  /** BE-21: Elchi xabari buyurtma holatiga zid. */
  ELCHI_CONFLICT = 'ELCHI_CONFLICT',
  /** BE-35: lid bo‘yicha firibgarlik hodisasi. */
  FRAUD = 'FRAUD',
  /** Admin qo‘ng‘iroqni qo‘lda belgiladi. */
  ADMIN = 'ADMIN',
}

/** O‘z nusxasi holati: PENDING — yuklanmoqda; FAILED — provayderda yo‘q; DELETED — muddatda o‘chirildi. */
export enum CallRecordingCopyStatus {
  PENDING = 'PENDING',
  STORED = 'STORED',
  FAILED = 'FAILED',
  DELETED = 'DELETED',
}

export class CallRecordingDisputeDto {
  @ApiProperty({ enum: CallRecordingDisputeReason })
  reason: CallRecordingDisputeReason;
  @ApiProperty({ nullable: true, type: String, example: 'Mijoz shikoyati' })
  note: string | null;
  @ApiProperty({ example: '2026-12-22T09:00:00.000Z' })
  at: string;
  @ApiProperty({
    example: '2027-12-22T09:00:00.000Z',
    description: 'Nizo sababli shu vaqtgacha saqlanadi',
  })
  until: string;
}

/** Ro‘yxatda yozuv muddati (TEL-6). */
export class CallRecordingRetentionDto {
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2027-03-22T09:00:00.000Z',
    description:
      'Amaldagi saqlash muddati (oddiy yoki nizo — qaysi kechroq); yozuv yo‘q — null',
  })
  keepUntil: string | null;
  @ApiProperty({ nullable: true, type: CallRecordingDisputeDto })
  dispute: CallRecordingDisputeDto | null;
  @ApiProperty({
    nullable: true,
    enum: CallRecordingCopyStatus,
    description:
      'O‘z shifrlangan nusxasi (faqat nizoli yozuvda); STORED — provayderdan mustaqil tinglanadi',
  })
  copy: CallRecordingCopyStatus | null;
}

export class SetCallDisputeDto {
  @ApiProperty({ example: 'Mijoz operator gapini rad etmoqda', maxLength: 300 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  note: string;
}

export class UpdateRecordingRetentionDto {
  @ApiProperty({
    example: RECORDING_RETENTION_DEFAULT_DAYS,
    minimum: RECORDING_RETENTION_MIN_DAYS,
    maximum: RECORDING_RETENTION_MAX_DAYS,
    description:
      'Yangi yozuvlarga qo‘llanadi; mavjudlarining muddati o‘zgarmaydi',
  })
  @Type(() => Number)
  @IsInt()
  @Min(RECORDING_RETENTION_MIN_DAYS)
  @Max(RECORDING_RETENTION_MAX_DAYS)
  retentionDays: number;
}

export class RecordingRetentionSettingDto {
  @ApiProperty({ example: RECORDING_RETENTION_DEFAULT_DAYS })
  retentionDays: number;
  @ApiProperty({
    example: 365,
    description: 'Nizoli yozuv: 1 yil (TZ, o‘zgarmaydi)',
  })
  disputeKeepDays: number;
  @ApiProperty({ nullable: true, type: String, example: '1' })
  updatedBy: string | null;
  @ApiProperty({ example: '2026-12-22T09:00:00.000Z' })
  updatedAt: string;
}

/** Gateway tinglash oqimi uchun manba: o‘z nusxasi bo‘lsa — undan, aks holda provayderdan. */
export interface CallRecordingSource {
  recordingRef: string | null;
  copy: {
    objectKey: string;
    contentType: string;
    sizeBytes: number;
    sha256: string;
    keyVersion: number;
  } | null;
}

/** checkout → lead: admin buyurtmani «nizoli» deb belgiladi (TEL-6). */
export const ORDER_DISPUTE_OPENED_EVENT = 'order.dispute.opened';

export interface OrderDisputeOpenedEvent {
  eventId: string;
  orderId: string;
  leadId: string | null;
  openedAt: string;
}
