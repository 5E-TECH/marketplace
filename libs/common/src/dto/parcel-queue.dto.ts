import { ApiProperty } from '@nestjs/swagger';

/**
 * BE-142 (FE-37 §1.4): posilka navbatidagi so‘rov holati admin ro‘yxati uchun.
 * Navbat (`integration.parcel_request`) integratsiya bazasida, posilkalar ro‘yxati esa checkout da —
 * gateway sahifadagi posilkalar uchun bitta RPC bilan holatni olib, har qatorga `queue` qo‘shadi.
 */
export const PARCEL_QUEUE_RPC = {
  /** `{ parcels: [{ orderId, parcelSeq }] }` → `ParcelQueueState[]` (bir chaqiruvda ≤ 100 ta). */
  STATE: 'integration.parcel-queue.state',
} as const;

/** Bir chaqiruvda so‘raladigan posilkalar chegarasi (ro‘yxat sahifasi ≤ 100). */
export const PARCEL_QUEUE_MAX = 100;

export interface ParcelQueueKey {
  orderId: string;
  /** Bo‘lingan buyurtmada posilka tartib raqami (BE-95); bo‘linmagan — 1. */
  parcelSeq: number;
}

export interface ParcelQueueState extends ParcelQueueKey {
  status: string;
  attempts: number;
  lastError: string | null;
  lastErrorCode: string | null;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
}

/** Ro‘yxat qatoridagi `queue` (Swagger va frontend shartnomasi). */
export class ParcelQueueDto {
  @ApiProperty({
    description:
      'Navbatdagi so‘rov holati: PENDING (yuborilmoqda yoki qayta urinadi), CREATED, FAILED, CANCEL_PENDING, CANCELLED',
    example: 'PENDING',
  })
  status!: string;

  @ApiProperty({ description: 'Elchi’ga urinishlar soni', example: 4 })
  attempts!: number;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Oxirgi xato matni (≤ 300 belgi); xato bo‘lmasa null',
    example: 'Elchi API POST /partner/orders → 503: Service Unavailable',
  })
  lastError!: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Xato matnidan olingan kod: Elchi HTTP holati (masalan "503", "400") yoki "TIMEOUT"; aniqlanmasa null',
    example: '503',
  })
  lastErrorCode!: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description:
      'Oxirgi urinish vaqti (qator oxirgi o‘zgargan vaqt); urinish bo‘lmagan bo‘lsa null',
  })
  lastAttemptAt!: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description:
      'Keyingi urinish vaqti — faqat navbatda turgan so‘rovda (PENDING, CANCEL_PENDING)',
  })
  nextAttemptAt!: string | null;
}
