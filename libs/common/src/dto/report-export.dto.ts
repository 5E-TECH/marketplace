import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsObject, IsOptional, ValidateNested } from 'class-validator';
import { AdminAuditQueryDto } from './admin-audit.dto';
import { PlatformMetricsQueryDto } from './platform-metrics.dto';
import { IsSalesDay } from './wholesaler-sales.dto';

/**
 * BE-79: hisobot eksportlari — rahbariyat paneli (TZ 9, ADM-5), audit jurnali (ADM-6), operatorlar KPI (OPR-7) va
 * optovik sotuvi (OPT-5). Fayl ekran ishlatadigan so‘rov va filtrdan tuziladi (qiymatlar ekrandagi bilan bir xil),
 * har eksport audit jurnaliga yoziladi; mijoz telefoni faylga to‘liq chiqmaydi.
 */
export const REPORT_EXPORT_RPC = {
  /** identity: audit filtriga tushgan yozuvlar soni (`GET /admin/audit` bilan bir filtr). */
  AUDIT_COUNT: 'identity.audit.export-count',
  /** identity: audit CSV bo‘lagi (yangisidan eskisiga). */
  AUDIT_CHUNK: 'identity.audit.export-chunk',
  /** finance: optovikning davrda yetkazilgan sotuv qatorlari soni. */
  WHOLESALER_SALES_COUNT: 'finance.wholesaler.sales-export-count',
  /** finance: optovik sotuv qatorlari bo‘lagi. */
  WHOLESALER_SALES_CHUNK: 'finance.wholesaler.sales-export-chunk',
} as const;

/** Audit yozuvidagi eksport amallari (TC3). */
export const REPORT_EXPORT_ACTION = {
  AUDIT: 'audit.export',
  METRICS: 'metrics.export',
  OPERATOR_KPI: 'operator-kpi.export',
  WHOLESALER_SALES: 'wholesaler.sales.export',
} as const;

export enum ReportExportFormat {
  CSV = 'csv',
  PDF = 'pdf',
}

/** Audit eksport filtri — `GET /admin/audit` filtrlari, sahifalashsiz (TC1). */
export class AuditExportFilterDto extends OmitType(AdminAuditQueryDto, [
  'page',
  'limit',
] as const) {}

export class AuditExportRequestDto {
  @ApiProperty({
    type: AuditExportFilterDto,
    description:
      'Audit ekranidagi filtrlar (`GET /admin/audit` bilan bir xil, sahifalashsiz). Bo‘sh obyekt — hamma yozuvlar',
  })
  @IsObject()
  @ValidateNested()
  @Type(() => AuditExportFilterDto)
  filters: AuditExportFilterDto;
}

/** Rahbariyat paneli eksporti: `GET /admin/metrics` so‘rovi + fayl turi. */
export class MetricsExportQueryDto extends PlatformMetricsQueryDto {
  @ApiPropertyOptional({
    enum: ReportExportFormat,
    default: ReportExportFormat.CSV,
  })
  @IsOptional()
  @IsEnum(ReportExportFormat)
  format?: ReportExportFormat;
}

/** Operatorlar KPI eksporti: davr + fayl turi (kesim doim operator). */
export class OperatorKpiExportQueryDto extends OmitType(MetricsExportQueryDto, [
  'groupBy',
] as const) {}

/** Optovik sotuv eksporti: davr — Toshkent kunlari (ikkalasi ham kiradi), ko‘pi bilan 366 kun. */
export class WholesalerSalesExportRequestDto {
  @ApiProperty({
    example: '2027-01-01',
    description: 'Davr boshi — Toshkent kuni (kiradi)',
  })
  @IsSalesDay('from')
  from: string;

  @ApiProperty({
    example: '2027-01-31',
    description:
      'Davr oxiri — Toshkent kuni (kiradi); `from ≤ to`, ko‘pi bilan 366 kun',
  })
  @IsSalesDay('to')
  to: string;
}

/** Ichki: CSV bo‘lagi (servis → gateway); `nextAfterId` bo‘sh — tugadi. */
export interface ReportCsvChunk {
  lines: string[];
  nextAfterId: string | null;
}

/** Audit filtri (ichki RPC) — `ActivityLogService` filtri bilan bir shakl. */
export interface AuditExportFilter {
  actorId?: string;
  action?: string;
  entityType?: string;
  entityId?: string;
  dateFrom?: string;
  dateTo?: string;
}

/** gateway → identity: eksport so‘ralgan vaqt (`until`) dan keyingi yozuv (eksportning o‘z audit yozuvi ham) kirmaydi. */
export interface AuditExportInput {
  query: AuditExportFilter;
  until: string;
  afterId?: string | null;
}

/** gateway → finance: optovik ID si foydalanuvchidan (catalog egasi) olinadi, so‘rovdan emas (TC2). */
export interface WholesalerSalesExportInput {
  wholesalerId: string;
  from: string;
  to: string;
  until: string;
  afterId?: string | null;
}

/** Optovik bazaviy qatori holati: ushlab turilgan, to‘lanadigan (yoki to‘langan) va teskari yozilgan. */
export type WholesalerSaleState = 'HOLD' | 'AVAILABLE' | 'REVERSED';

/** finance → gateway: bitta sotuv qatori (moliya hisobi — mahsulot kartasi «Sotuv» bilan bir manba). */
export interface WholesalerSaleRow {
  entryId: string;
  orderNumber: string;
  deliveredAt: string;
  productId: string;
  quantity: number;
  amount: number;
  state: WholesalerSaleState;
  reversedAt: string | null;
  /** Haftalik hisob-kitob to‘langan vaqti (akt «To‘landi»); to‘lanmagan — null. */
  paidAt: string | null;
  /** Akti o‘tkazmasiz yopilgan (NETTED): puli qarz, saqlash haqi yoki erta to‘lovga (BE-120) hisoblangan. */
  netted: boolean;
}

export interface WholesalerSalesChunk {
  rows: WholesalerSaleRow[];
  nextAfterId: string | null;
}
