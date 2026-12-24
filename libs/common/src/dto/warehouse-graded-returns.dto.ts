import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, Matches } from 'class-validator';

/**
 * BE-25 (FE-18 §3.2–§3.4, dizayn `ombor-qaytganlar`): saralangan qaytishlar — kun bo‘yicha ro‘yxat, optovikka hali
 * topshirilmagan brak aktlari va brak rasmlari. Saralash natijasi inventory `return_inspection` da (BE-17), buyurtma
 * ma’lumoti (QR, Elchi raqami, sabab, qabul akti) — checkout dan.
 */
export const RETURN_INSPECTION_RPC = {
  /** inventory: shu kuni (Toshkent) saralangan qatorlar. */
  GRADED: 'inventory.return.graded',
  /** inventory: brakli saralashlar va ularning OT-akt holati. */
  DEFECT_ACTS: 'inventory.return.defect-acts',
  /** inventory: brakli saralash bormi va rasm uchun joy bormi (fayl saqlanishidan oldin). */
  PHOTO_CHECK: 'inventory.return.photo-check',
  PHOTO_ADD: 'inventory.return.photo-add',
  /** file: yopiq saqlash va o‘chirish. */
  PHOTO_STORE: 'file.return-defect-photo.store',
  PHOTO_REMOVE: 'file.return-defect-photo.remove',
} as const;

/** FE-18 §3.3: brak aktiga 2 tagacha rasm, har biri 5 MB gacha (JPG, PNG, WEBP). */
export const RETURN_DEFECT_PHOTO_MAX = 2;
export const RETURN_DEFECT_PHOTO_MAX_BYTES = 5 * 1024 * 1024;
/** Kunlik ro‘yxat chegarasi [taklif]: bir kunda shuncha saralash qatori. */
export const GRADED_RETURNS_LIMIT = 500;
/** Brak aktlari chegarasi [taklif]: topshirilmaganlar, eskisi birinchi. */
export const DEFECT_ACTS_LIMIT = 300;

export enum DefectActHandoverState {
  /** OT-aktga kiritilgan, vakil imzosi kutilmoqda. */
  AWAITING_SIGNATURE = 'AWAITING_SIGNATURE',
  /** Optovik vakiliga topshirildi (bugun — ro‘yxatda qoladi). */
  HANDED = 'HANDED',
  /** Hali OT-aktga kiritilmagan — navbatdagi topshirishda. */
  NEXT = 'NEXT',
}

export class GradedReturnsQueryDto {
  @ApiPropertyOptional({
    example: '2026-12-20',
    description: 'Saralangan kun (Toshkent); berilmasa — bugun',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date YYYY-MM-DD bo‘lishi kerak' })
  date?: string;
}

/** inventory → gateway: saralash qatori. */
export interface GradedInspectionRow {
  inspectionId: string;
  orderId: string;
  variantId: string;
  sellable: number;
  defective: number;
  inspectedBy: string;
  inspectedAt: string;
}

/** inventory → gateway: brakli saralash qatori va uning OT-akti. */
export interface DefectInspectionRow {
  inspectionId: string;
  orderId: string;
  variantId: string;
  defective: number;
  inspectedAt: string;
  actId: string | null;
  actStatus: 'AWAITING_SIGNATURE' | 'HANDED' | null;
}

export class WarehouseGradedReturnDto {
  @ApiProperty({ example: '1284' }) orderId: string;
  @ApiPropertyOptional({ type: String, nullable: true, example: 'b8c1f0e2a7' })
  qrCodeToken: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, example: '5512093' })
  shipmentId: string | null;
  @ApiProperty({ example: '901' }) variantId: string;
  @ApiProperty({ example: 'Bolalar konstruktori 120 detal' })
  productName: string;
  @ApiProperty({
    example: 2,
    description: 'Saralangan jami dona (yaroqli + brak)',
  })
  quantity: number;
  @ApiProperty({ enum: ['REFUSED', 'CUSTOMER_RETURN'], example: 'REFUSED' })
  reason: 'REFUSED' | 'CUSTOMER_RETURN';
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '2026-12-18T09:20:00.000Z',
  })
  reasonAt: string | null;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '2026-12-20T09:41:00.000Z',
    description:
      'Qabul aktida skanerlangan payt; akt ishlatilmagan bo‘lsa null',
  })
  arrivedAt: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, example: 'QQ-0020' })
  receiptId: string | null;
  @ApiProperty({ example: 1 }) sellable: number;
  @ApiProperty({ example: 1 }) defective: number;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: null,
    description:
      'Yacheyka — saralash natijasiga yozilmaydi (BE-59 yacheykalari SKU va partiyada), hozircha doim null',
  })
  cell: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, example: 'BA-001284' })
  defectAct: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, example: 'Otabek N.' })
  inspectedBy: string | null;
  @ApiProperty({ example: '2026-12-20T10:05:00.000Z' }) inspectedAt: string;
}

export class GradedReturnsDto {
  @ApiProperty({ type: [WarehouseGradedReturnDto] })
  items: WarehouseGradedReturnDto[];
  @ApiProperty({
    example: false,
    description: `Kunda ${GRADED_RETURNS_LIMIT} dan ko‘p qator — qolgani chiqmadi`,
  })
  truncated: boolean;
}

export class WarehouseDefectActDto {
  @ApiProperty({ example: 'BA-001284' }) number: string;
  @ApiProperty({ example: '1284' }) orderId: string;
  @ApiProperty({ example: '901' }) variantId: string;
  @ApiProperty({ example: 'Bolalar konstruktori 120 detal' })
  productName: string;
  @ApiProperty({ example: 1, description: 'Brak dona' }) quantity: number;
  @ApiProperty({
    example: '2026-12-20T10:05:00.000Z',
    description: 'Saralangan payt',
  })
  createdAt: string;
  @ApiPropertyOptional({ type: String, nullable: true, example: 'OT-000003' })
  wholesalerActId: string | null;
  @ApiProperty({
    enum: DefectActHandoverState,
    example: DefectActHandoverState.NEXT,
  })
  handoverState: DefectActHandoverState;
}

export class WarehouseDefectActsDto {
  @ApiProperty({ type: [WarehouseDefectActDto] })
  items: WarehouseDefectActDto[];
  @ApiProperty({ example: false }) truncated: boolean;
}

export interface StoredReturnDefectPhoto {
  objectKey: string;
  contentType: string;
  size: number;
}

export class ReturnDefectPhotoDto {
  @ApiProperty({ example: '4' }) id: string;
  @ApiProperty({ example: 'image/jpeg' }) contentType: string;
  @ApiProperty({ example: 245678 }) size: number;
  @ApiProperty({ example: '2026-12-20T10:07:00.000Z' }) createdAt: string;
}

export class ReturnDefectPhotosResultDto {
  @ApiProperty({ example: '1284' }) orderId: string;
  @ApiProperty({ example: 'BA-001284' }) defectAct: string;
  @ApiProperty({ example: 2, description: 'Aktdagi jami rasm' }) count: number;
  @ApiProperty({ type: [ReturnDefectPhotoDto] }) photos: ReturnDefectPhotoDto[];
}
