import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import {
  INBOUND_DISPUTE_ANSWER_MAX,
  INBOUND_DISPUTE_MESSAGES,
  InboundDisputeStatus,
  ShipmentDisputeDto,
} from './inbound-dispute.dto';
import { IsLeadBigintId } from './lead.dto';
import { InboundShipmentStatus } from './warehouse-inbound.dto';

/**
 * BE-25 13-tur (FE-23 §6.5): qabul aktiga e’tiroz — admin va omborchi ko‘rinishi (`GET /admin/inventory/shipment-disputes`,
 * javob). Alohida faylda: postavka holati (`InboundShipmentStatus`) `warehouse-inbound.dto` dan, u esa
 * `inbound-dispute.dto` dan import qiladi — shu fayl ikkalasidan keyin yuklanadi, aylana yo‘q.
 */
export class AdminShipmentDisputeQueryDto {
  @ApiPropertyOptional({
    enum: InboundDisputeStatus,
    description:
      'Faqat shu holatdagi e’tirozlar (berilmasa — hammasi, ochiqlari tepada)',
  })
  @IsOptional()
  @IsEnum(InboundDisputeStatus, {
    message: `status — ${Object.values(InboundDisputeStatus).join(', ')} dan biri`,
  })
  status?: InboundDisputeStatus;

  @ApiPropertyOptional({ example: '15', description: 'Optovik ID si' })
  @IsOptional()
  @IsLeadBigintId('wholesalerId')
  wholesalerId?: string;

  @ApiPropertyOptional({ example: 1, default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ example: 20, default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

/** Admin ko‘rinishi: e’tiroz + postavka ma’lumoti. Ismlar gateway da (katalog, identity); javob bermasa — null. */
export class AdminShipmentDisputeDto extends ShipmentDisputeDto {
  @ApiProperty({ example: '14' }) shipmentId: string;
  @ApiProperty({ example: 'PS-000014', description: 'Postavka va akt raqami' })
  shipmentNumber: string;
  @ApiProperty({
    enum: InboundShipmentStatus,
    example: InboundShipmentStatus.DISCREPANCY,
  })
  shipmentStatus: InboundShipmentStatus;
  @ApiProperty({ example: '15' }) wholesalerId: string;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Gadget Trade MChJ',
    description: 'Katalogdan; javob bermasa — null',
  })
  wholesalerName: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    example: '2027-01-14T06:40:00.000Z',
    description: 'Akt tuzilgan payt (`receivedAt`)',
  })
  actAt: Date | null;
  @ApiProperty({ example: 63, description: 'Postavka qatorlari: e’lon jami' })
  declaredQty: number;
  @ApiProperty({
    example: 63,
    description: 'Kelgan jami (yaroqli = kelgan − brak)',
  })
  receivedQty: number;
  @ApiProperty({ example: 2, description: 'Brak jami' })
  defectiveQty: number;
}

export class AdminShipmentDisputePageDto {
  @ApiProperty({ type: [AdminShipmentDisputeDto] })
  items: AdminShipmentDisputeDto[];
  @ApiProperty({ example: 1 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
}

/** `POST /admin/inventory/shipments/{id}/dispute/answer` (multipart): `actChanged` qabul qilinmaydi — akt o‘zgarmaydi. */
export class AdminShipmentDisputeAnswerCreateDto {
  @ApiPropertyOptional({
    type: String,
    maxLength: INBOUND_DISPUTE_ANSWER_MAX,
    example: 'Video tekshirildi: 2 dona qadog‘i yirtilgan edi.',
    description: `Majburiy: bo‘shliqlar olib tashlanadi, 1…${INBOUND_DISPUTE_ANSWER_MAX} belgi (400 \`details[text]\`)`,
  })
  @IsOptional()
  @IsString({ message: INBOUND_DISPUTE_MESSAGES.ANSWER_REQUIRED })
  text?: string;
}
