import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum } from 'class-validator';
import { DeliveryDisplayMode } from '../pricing/price-calculator';
import { IsLeadBigintId } from './lead.dto';

/**
 * BE-102 (NRX-11; TZ 11-bo‘lim «Bepul rejim»): yetkazish rejimi sinovi. Admin mahsulot sahifalarini ikki rejimga
 * teng bo‘ladi; hisobot tasdiq %, sotilish % va platforma natijasidagi farqning ishonchliligini ko‘rsatadi.
 */
export enum DeliveryTestState {
  /** Boshlanish vaqti hali kelmagan. */
  SCHEDULED = 'SCHEDULED',
  RUNNING = 'RUNNING',
  /** Tugash vaqti o‘tgan — sahifalar sukut rejimida. */
  FINISHED = 'FINISHED',
  /** Admin muddatidan oldin to‘xtatgan — sahifalar sukut rejimida. */
  STOPPED = 'STOPPED',
}

export enum DeliveryTestVerdict {
  /** p < 0.05 — farq tasodif emas. */
  SIGNIFICANT = 'SIGNIFICANT',
  /** «Yetarli emas»: ma’lumot farqni tasdiqlamaydi (farq yo‘q degani emas). */
  INSUFFICIENT = 'INSUFFICIENT',
}

export class CreateDeliveryTestDto {
  @ApiProperty({ example: '501' })
  @IsLeadBigintId('productId')
  productId: string;

  @ApiProperty({
    enum: DeliveryDisplayMode,
    example: DeliveryDisplayMode.PARTIAL,
  })
  @IsEnum(DeliveryDisplayMode)
  modeA: DeliveryDisplayMode;

  @ApiProperty({ enum: DeliveryDisplayMode, example: DeliveryDisplayMode.FREE })
  @IsEnum(DeliveryDisplayMode)
  modeB: DeliveryDisplayMode;

  @ApiProperty({
    example: '2027-01-10T00:00:00+05:00',
    description: 'Boshlanish (ISO 8601); o‘tgan vaqt — hozirdan boshlanadi',
  })
  @IsDateString()
  startsAt: string;

  @ApiProperty({
    example: '2027-02-10T00:00:00+05:00',
    description:
      'Tugash (ISO 8601); shu vaqtdan sahifalar sukut rejimiga qaytadi',
  })
  @IsDateString()
  endsAt: string;
}

export class DeliveryTestDto {
  @ApiProperty({ example: '7' }) id: string;
  @ApiProperty({ example: '501' }) productId: string;
  @ApiProperty({ enum: DeliveryDisplayMode }) modeA: DeliveryDisplayMode;
  @ApiProperty({ enum: DeliveryDisplayMode }) modeB: DeliveryDisplayMode;
  @ApiProperty() startsAt: Date;
  @ApiProperty() endsAt: Date;
  @ApiProperty({ nullable: true, type: Date }) stoppedAt: Date | null;
  @ApiProperty({ enum: DeliveryTestState }) state: DeliveryTestState;
  @ApiProperty({ example: 5, description: 'A guruhidagi sahifalar' })
  pagesA: number;
  @ApiProperty({ example: 5, description: 'B guruhidagi sahifalar' })
  pagesB: number;
  @ApiProperty() createdAt: Date;
}

export class DeliveryTestListDto {
  @ApiProperty({ type: [DeliveryTestDto] }) items: DeliveryTestDto[];
}

export class DeliveryTestArmDto {
  @ApiProperty({ example: 'A', enum: ['A', 'B'] }) arm: 'A' | 'B';
  @ApiProperty({ enum: DeliveryDisplayMode }) mode: DeliveryDisplayMode;
  @ApiProperty({ example: 5 }) pages: number;
  @ApiProperty({
    example: 500,
    description:
      'Yaroqli asosiy lidlar (dublikat, yaroqsiz, tekshiruvdagi kirmaydi)',
  })
  leads: number;
  @ApiProperty({ example: 250 }) confirmed: number;
  @ApiProperty({
    example: 50,
    nullable: true,
    type: Number,
    description: 'Tasdiq %: tasdiqlangan / lidlar',
  })
  confirmRate: number | null;
  @ApiProperty({ example: 180, description: 'Mijoz olgan (yetkazilgan)' })
  delivered: number;
  @ApiProperty({ example: 40, description: 'Rad etilgan (yetkazilmasdan)' })
  refused: number;
  @ApiProperty({
    example: 81.8,
    nullable: true,
    type: Number,
    description: 'Sotilish %: yetkazilgan / (yetkazilgan + rad), TZ 1-bo‘lim',
  })
  saleRate: number | null;
  @ApiProperty({
    example: 3_600_000,
    description:
      'Platforma natijasi, so‘m: qaytarilmagan yetkazilgan buyurtmalarda platforma xizmati + ustamaning platforma ulushi [taklif]',
  })
  platformResult: number;
  @ApiProperty({
    example: 7200,
    nullable: true,
    type: Number,
    description: 'Bir lidga platforma natijasi, so‘m',
  })
  platformResultPerLead: number | null;
}

export class DeliveryTestDifferenceDto {
  @ApiProperty({
    example: 0.1,
    nullable: true,
    type: Number,
    description: 'A − B (ulushda 0..1, natijada so‘m)',
  })
  difference: number | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: '95% oraliq quyi chegarasi',
  })
  ciLow: number | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: '95% oraliq yuqori chegarasi',
  })
  ciHigh: number | null;
  @ApiProperty({ nullable: true, type: Number }) z: number | null;
  @ApiProperty({ nullable: true, type: Number, example: 0.0015 })
  pValue: number | null;
  @ApiProperty({ enum: DeliveryTestVerdict }) verdict: DeliveryTestVerdict;
}

export class DeliveryTestComparisonDto {
  @ApiProperty({
    type: DeliveryTestDifferenceDto,
    description: 'Ikki proporsiya z-testi',
  })
  confirmRate: DeliveryTestDifferenceDto;
  @ApiProperty({
    type: DeliveryTestDifferenceDto,
    description: 'Ikki proporsiya z-testi',
  })
  saleRate: DeliveryTestDifferenceDto;
  @ApiProperty({
    type: DeliveryTestDifferenceDto,
    description:
      'Bir lidga platforma natijasi — o‘rtachalar farqi (Welch, normal yaqinlashuv)',
  })
  platformResultPerLead: DeliveryTestDifferenceDto;
}

export class DeliveryTestReportDto {
  @ApiProperty({ type: DeliveryTestDto }) test: DeliveryTestDto;
  @ApiProperty({ type: [DeliveryTestArmDto] }) arms: DeliveryTestArmDto[];
  @ApiProperty({ type: DeliveryTestComparisonDto })
  comparison: DeliveryTestComparisonDto;
  @ApiProperty({
    description: 'Sahifalar teng bo‘lingan (guruhlar farqi ko‘pi bilan 1)',
  })
  balanced: boolean;
  @ApiProperty() generatedAt: Date;
  @ApiPropertyOptional({ description: 'Usul izohi' })
  note?: string;
}

/** BE-102: gateway → lead-service RPC lari. */
export const DELIVERY_TEST_RPC = {
  /** { actorId, dto: CreateDeliveryTestDto } → DeliveryTestDto */
  CREATE: 'lead.delivery-test.create',
  /** { query: { productId? } } → DeliveryTestListDto */
  LIST: 'lead.delivery-test.list',
  /** { id } → DeliveryTestDto */
  GET: 'lead.delivery-test.get',
  /** { id, actorId } → DeliveryTestDto */
  STOP: 'lead.delivery-test.stop',
  /** { id } → DeliveryTestReportDto */
  REPORT: 'lead.delivery-test.report',
} as const;
