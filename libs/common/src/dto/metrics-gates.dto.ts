import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

/**
 * BE-123 (TZ 10-bo‘lim, 01:511, :520, :521): darvozalar kuzatuvi — A va B mezonlari haftalik va necha hafta ketma-ket
 * bajarilayotgani. Mezon qiymatlari kodda bitta joyda: `apps/lead-service/src/gate-criteria.ts`.
 */
export const METRICS_GATES_RPC = 'lead.stats.gates';

/** Darvoza mezoni talab qilinadigan ketma-ket haftalar soni (TZ 10). */
export const GATE_REQUIRED_WEEKS = 4;
/** `weeks` sukutdagi va eng katta qiymati [taklif]. */
export const GATE_DEFAULT_WEEKS = 8;
export const GATE_MAX_WEEKS = 26;

export enum GateCriterionStatus {
  MET = 'MET',
  NOT_MET = 'NOT_MET',
  /** Qiymatni hisoblab bo‘lmaydi (masalan, xarajat kiritilmagan — EQ-21): bajarilmagan deb hisoblanmaydi. */
  NO_DATA = 'NO_DATA',
}

export type GateMetric =
  | 'salesPerDay'
  | 'approveRate'
  | 'saleRate'
  | 'contribution'
  | 'activeAffiliateShare'
  | 'firstCallMedianMinutes'
  | 'repeatPurchaseShare'
  | 'operatingProfit';

/** Bir haftaning hisoblangan qiymatlari (null — ma’lumot yo‘q). */
export type GateWeekValues = Record<GateMetric, number | null>;

export class MetricsGatesQueryDto {
  @ApiPropertyOptional({
    example: GATE_DEFAULT_WEEKS,
    minimum: 1,
    maximum: GATE_MAX_WEEKS,
    description: `Nechta to‘liq hafta (Dush–Yak, Toshkent), sukutda ${GATE_DEFAULT_WEEKS}`,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(GATE_MAX_WEEKS)
  weeks?: number;

  @ApiPropertyOptional({
    example: '2026-12-20',
    description:
      'Oxirgi hafta shu kundan kech tugamaydi (Toshkent kuni). Sukutda — kechagi kun: joriy (tugamagan) hafta kirmaydi',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;
}

/** `lead.stats.gates` yuklamasi. */
export interface MetricsGatesQuery {
  weeks?: number;
  to?: string;
}

export class GateWeekDto {
  @ApiProperty({ example: '2026-12-14', description: 'Dushanba (kiradi)' })
  from: string;
  @ApiProperty({ example: '2026-12-20', description: 'Yakshanba (kiradi)' })
  to: string;
}

export class GateCriterionWeekDto {
  @ApiProperty({ example: '2026-12-14', description: 'Hafta dushanbasi' })
  week: string;
  @ApiProperty({ nullable: true, type: Number }) value: number | null;
  @ApiProperty({ enum: GateCriterionStatus }) status: GateCriterionStatus;
}

export class GateCriterionDto {
  @ApiProperty({ example: 'A_APPROVE_RATE' }) key: string;
  @ApiProperty({ example: 'approveRate' }) metric: GateMetric;
  @ApiProperty({ example: 'Tasdiq foizi' }) title: string;
  @ApiProperty({ enum: ['>=', '<=', '>'] }) operator: '>=' | '<=' | '>';
  @ApiProperty({ example: 45 }) threshold: number;
  @ApiProperty({ example: '%' }) unit: string;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Oxirgi hafta qiymati',
  })
  value: number | null;
  @ApiProperty({
    enum: GateCriterionStatus,
    description: 'Oxirgi hafta holati',
  })
  status: GateCriterionStatus;
  @ApiProperty({
    description:
      'Oxirgi haftadan orqaga ketma-ket bajarilgan haftalar; «ma’lumot yo‘q» haftasi sanalmaydi va ketma-ketlikni buzmaydi [taklif]',
  })
  consecutiveWeeks: number;
  @ApiProperty({ type: [GateCriterionWeekDto], description: 'Eskidan yangiga' })
  history: GateCriterionWeekDto[];
}

export class GateDto {
  @ApiProperty({ enum: ['A', 'B'] }) gate: 'A' | 'B';
  @ApiProperty({
    description:
      'Ketma-ket haftalar: haftada hech bir mezon «bajarilmadi» emas va kamida bittasi bajarilgan («ma’lumot yo‘q» mezon ketma-ketlikni buzmaydi) [taklif]',
  })
  consecutiveWeeks: number;
  @ApiProperty({ example: GATE_REQUIRED_WEEKS }) requiredWeeks: number;
  @ApiProperty({
    description:
      'Darvozadan o‘tildi: ketma-ket haftalar ≥ talab va oxirgi haftada barcha mezonlar o‘lchangan (`missingData` bo‘sh)',
  })
  passed: boolean;
  @ApiProperty({
    type: [String],
    description: 'Oxirgi haftada «ma’lumot yo‘q» mezonlar kalitlari',
  })
  missingData: string[];
  @ApiProperty({ type: [GateCriterionDto] }) criteria: GateCriterionDto[];
}

export class MetricsGatesDto {
  @ApiProperty({ type: [GateWeekDto], description: 'Eskidan yangiga' })
  weeks: GateWeekDto[];
  @ApiProperty({ type: [GateDto] }) gates: GateDto[];
}
