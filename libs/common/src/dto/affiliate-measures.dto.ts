import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import {
  AdminSellerQuality,
  AdminSellerSanctionKind,
} from './admin-seller.dto';
import { AffiliateStreamStatus } from './lead-affiliate.dto';
import { FraudActionType } from './lead-fraud.dto';

// BE-66 [taklif]: sotuvchi kabinetida o‘z choralari — tarix, ushlangan haq va sahifalar sifati. Sotuvchi ID si faqat
// tokendan (`sub`): boshqa sotuvchi ma’lumoti ko‘rinmaydi (TC8). Dalil (evidence), admin ID si, hodisa ID si va
// mijoz ma’lumoti berilmaydi.

export const AFFILIATE_MEASURES_RPC = {
  /** Choralar tarixi (sahifalangan). */
  HISTORY: 'lead.affiliate.measures',
  /** Joriy jazo, ushlangan haq va sahifalar sifati. */
  OVERVIEW: 'lead.affiliate.measures-overview',
  /** BE-65: sotuvchi sifati — davr bo‘yicha yaroqli %, tasdiq %, ogohlantirishlar va oxirgi choralar. */
  QUALITY: 'lead.affiliate.quality',
} as const;

/** Sotuvchiga ko‘rinadigan choralar: jazolar va ularning bekor qilinishi (ichki tekshiruvlar — yo‘q). */
export const AFFILIATE_VISIBLE_MEASURES = [
  FraudActionType.WARN,
  FraudActionType.STOP_STREAM,
  FraudActionType.RESUME_STREAM,
  FraudActionType.HOLD_FEE,
  FraudActionType.RELEASE_FEE,
  FraudActionType.BLOCK_AFFILIATE,
] as const;
export type AffiliateVisibleMeasure =
  (typeof AFFILIATE_VISIBLE_MEASURES)[number];

/** Overview ro‘yxatlari chegarasi: sahifalar va ushlangan lidlar. BE-65: `quality` dagi oxirgi choralar. */
export const AFFILIATE_MEASURES_LIMITS = {
  streams: 100,
  heldLeads: 50,
  qualityMeasures: 10,
  /** BE-83: `GET /affiliate/quality` dagi kunlik reyting tarixi, kun [taklif]. */
  ratingHistoryDays: 30,
};

export class AffiliateMeasuresQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class AffiliateMeasureDto {
  @ApiProperty({ example: '31' }) id: string;

  @ApiProperty({
    enum: AFFILIATE_VISIBLE_MEASURES,
    description:
      'WARN — ogohlantirish, STOP_STREAM — sahifa to‘xtatildi, RESUME_STREAM — qayta ochildi, HOLD_FEE — haq ushlandi, RELEASE_FEE — qo‘yib yuborildi, BLOCK_AFFILIATE — hisob bloklandi',
  })
  action: AffiliateVisibleMeasure;

  @ApiProperty({ example: '9', nullable: true, type: String })
  streamId: string | null;

  @ApiProperty({ example: 'k7Qm2x', nullable: true, type: String })
  streamCode: string | null;

  @ApiProperty({
    example: null,
    nullable: true,
    type: String,
    description: 'Haq ushlangan yoki qo‘yib yuborilgan lid',
  })
  leadId: string | null;

  @ApiProperty({ example: '7 kunda yaroqli lid 55% — chegara 60%' })
  reason: string;

  @ApiProperty({ example: '2027-01-11T11:05:00.000Z' }) createdAt: Date;
}

export class AffiliateMeasuresPageDto {
  @ApiProperty({ type: [AffiliateMeasureDto] }) items: AffiliateMeasureDto[];
  @ApiProperty({ example: 4 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 1 }) totalPages: number;
}

export class AffiliateSanctionDto {
  @ApiProperty({
    enum: AdminSellerSanctionKind,
    description:
      'HOLD — kamida bitta lid haqi ushlangan; WARNING — oxirgi 30 kunda ogohlantirish',
  })
  kind: AdminSellerSanctionKind;
  @ApiProperty({ example: '2027-01-11T11:05:00.000Z' }) since: string;
}

export class AffiliateHeldFeeDto {
  @ApiProperty({ example: '1242' }) leadId: string;
  @ApiProperty({ example: 'k7Qm2x', nullable: true, type: String })
  streamCode: string | null;

  @ApiProperty({
    example: 65000,
    nullable: true,
    type: Number,
    description:
      'Lid yozuvidagi kutilgan haq, so‘m (aniq summa — moliya jurnalida)',
  })
  amount: number | null;

  @ApiProperty({ example: '2027-01-12T08:00:00.000Z' }) since: Date;
  @ApiProperty({ example: 'Mijoz raqami sotuvchi raqami bilan bir xil' })
  reason: string;
}

export class AffiliateHeldFeesDto {
  @ApiProperty({ example: 2, description: 'Haqi ushlangan lidlar' })
  count: number;

  @ApiProperty({
    example: 130000,
    description: 'Ushlangan lidlarning kutilgan haqi jami, so‘m',
  })
  amount: number;

  @ApiProperty({
    type: [AffiliateHeldFeeDto],
    description: 'Eng ko‘pi 50 ta, eskisi oldin',
  })
  items: AffiliateHeldFeeDto[];
}

export class AffiliateStreamQualityDto {
  @ApiProperty({ example: '9' }) streamId: string;
  @ApiProperty({ example: 'k7Qm2x' }) code: string;
  @ApiProperty({ example: '501' }) productId: string;
  @ApiProperty({ enum: AffiliateStreamStatus }) status: AffiliateStreamStatus;

  @ApiProperty({
    enum: ['ADMIN', 'FRAUD'],
    nullable: true,
    description:
      'Kim to‘xtatgan: admin («Sahifalar») yoki firibgarlik qarori; faol yoki blok bilan to‘xtagan — null',
  })
  stoppedBy: 'ADMIN' | 'FRAUD' | null;

  @ApiProperty({
    example: '2027-01-08T00:00:00.000Z',
    description:
      'Sifat davri boshi: 7 kun oldin yoki oxirgi sifat qaroridan keyin (kechrog‘i)',
  })
  from: Date;

  @ApiProperty({
    example: 64,
    description: 'Natijasi bor lidlar (tekshiruvdagilar kirmaydi)',
  })
  leads: number;

  @ApiProperty({ example: 34, description: 'Lidlar − yaroqsiz − dublikat' })
  validLeads: number;

  @ApiProperty({ example: 7 }) confirmed: number;

  @ApiProperty({
    example: 53,
    nullable: true,
    type: Number,
    description: 'Yaroqli %, butun; lid yo‘q — null',
  })
  validRate: number | null;

  @ApiProperty({
    example: 21,
    nullable: true,
    type: Number,
    description: 'Tasdiq % (yaroqlidan), butun; yaroqli yo‘q — null',
  })
  confirmRate: number | null;

  @ApiProperty({
    enum: AdminSellerQuality,
    description:
      'NOT_RATED — 50 lidgacha; LOW — yaroqli < 60% yoki tasdiq < 25%; OK',
  })
  quality: AdminSellerQuality;

  @ApiProperty({
    example: null,
    nullable: true,
    type: String,
    description: 'Shu sahifaga oxirgi ogohlantirish',
  })
  warnedAt: Date | null;
}

export class AffiliateQualityRulesDto {
  @ApiProperty({ example: 7 }) windowDays: number;
  @ApiProperty({ example: 50 }) minLeads: number;
  @ApiProperty({ example: 60 }) validPercent: number;
  @ApiProperty({ example: 25 }) confirmPercent: number;

  @ApiProperty({
    example: null,
    nullable: true,
    type: Number,
    description:
      'BE-83: sotilish % chegarasi; null — chegara yo‘q (sukut, superadmin kiritsagina ishlaydi)',
  })
  salePercent: number | null;
}

/** BE-83: kunlik reyting nega past — yaroqli %, tasdiq % yoki sotilish % chegaradan past. */
export enum AffiliateQualityLowReason {
  VALID = 'VALID',
  CONFIRM = 'CONFIRM',
  SALE = 'SALE',
}

/**
 * BE-83 (SOT-8): sotuvchining bir kunlik sifat reytingi (kunlik jarayon yozadi, keyin o‘zgarmaydi). Davr — shu kun
 * oxirigacha `rules.windowDays` kun; lid, yaroqli va tasdiq — `detectQuality` ta’rifi; sotilish % — yetkazilgan /
 * (yetkazilgan + rad), davrdagi yetkazish va rad sanasi bo‘yicha (BE-46 bilan bir xil).
 */
export class AffiliateQualityDayDto {
  @ApiProperty({ example: '2027-01-14', description: 'Kun (Toshkent)' })
  day: string;

  @ApiProperty({ example: '2027-01-07T19:00:00.000Z' }) from: Date;

  @ApiProperty({ example: '2027-01-14T19:00:00.000Z' }) to: Date;

  @ApiProperty({ example: 120, description: 'Natijasi bor lidlar' })
  leads: number;

  @ApiProperty({ example: 80 }) validLeads: number;

  @ApiProperty({ example: 26 }) confirmed: number;

  @ApiProperty({ example: 18, description: 'Davrda yetkazilgan buyurtmalar' })
  delivered: number;

  @ApiProperty({ example: 6, description: 'Davrda rad etilgan buyurtmalar' })
  refused: number;

  @ApiProperty({ example: 67, nullable: true, type: Number })
  validRate: number | null;

  @ApiProperty({ example: 33, nullable: true, type: Number })
  confirmRate: number | null;

  @ApiProperty({
    example: 75,
    nullable: true,
    type: Number,
    description: 'Sotilish %: yetkazilgan / (yetkazilgan + rad); yo‘q — null',
  })
  saleRate: number | null;

  @ApiProperty({
    enum: AdminSellerQuality,
    description:
      'NOT_RATED — «hisoblanmagan» (lid chegaradan kam); LOW — past; OK — yaxshi',
  })
  quality: AdminSellerQuality;

  @ApiProperty({
    enum: AffiliateQualityLowReason,
    isArray: true,
    description: 'Past bo‘lsa — qaysi ko‘rsatkich chegaradan past',
  })
  lowReasons: AffiliateQualityLowReason[];

  @ApiProperty({
    type: () => AffiliateQualityRulesDto,
    description: 'Hisob paytidagi chegaralar',
  })
  rules: AffiliateQualityRulesDto;

  @ApiProperty({ example: '2027-01-15T00:20:00.000Z' }) computedAt: Date;
}

export class AffiliateMeasuresOverviewDto {
  @ApiProperty({ type: () => AffiliateSanctionDto, nullable: true })
  sanction: AffiliateSanctionDto | null;

  @ApiProperty({ type: () => AffiliateHeldFeesDto })
  heldFees: AffiliateHeldFeesDto;

  @ApiProperty({
    type: [AffiliateStreamQualityDto],
    description: 'Sahifalar (o‘chirilmagan, eng ko‘pi 100 ta, yangisi oldin)',
  })
  streams: AffiliateStreamQualityDto[];

  @ApiProperty({ type: () => AffiliateQualityRulesDto })
  rules: AffiliateQualityRulesDto;
}

export class AffiliateQualityWarningsDto {
  @ApiProperty({ example: 2, description: 'Hamma ogohlantirishlar (WARN)' })
  total: number;

  @ApiProperty({
    example: 1,
    description: 'Sifat davri ichidagi ogohlantirishlar (`from` dan)',
  })
  inPeriod: number;

  @ApiProperty({
    example: '2027-01-11T11:05:00.000Z',
    nullable: true,
    type: String,
    description: 'Oxirgi ogohlantirish vaqti',
  })
  lastAt: Date | null;
}

export class AffiliateHeldFeesSummaryDto {
  @ApiProperty({ example: 2, description: 'Haqi ushlangan lidlar' })
  count: number;

  @ApiProperty({
    example: 130000,
    description: 'Ushlangan lidlarning kutilgan haqi jami, so‘m',
  })
  amount: number;
}

/**
 * BE-65 `GET /affiliate/quality`: sotuvchining sifat ko‘rsatkichi (hamma sahifalari birga, firibgarlik qoidasi
 * davri va ta’rifi), ogohlantirishlar va oxirgi choralar. Mijoz raqami, ismi, manzili va dalil yo‘q; sahifalar
 * bo‘yicha tafsilot — `GET /affiliate/measures/overview`, to‘liq tarix — `GET /affiliate/measures`.
 */
export class AffiliateQualityDto {
  @ApiProperty({
    example: '2027-01-08T00:00:00.000Z',
    description: 'Davr boshi: hozirdan `rules.windowDays` kun oldin',
  })
  from: Date;

  @ApiProperty({ example: '2027-01-15T00:00:00.000Z', description: 'Hozir' })
  to: Date;

  @ApiProperty({
    type: () => AffiliateQualityRulesDto,
    description: 'Amaldagi chegaralar (superadmin sozlamasi, BE-65)',
  })
  rules: AffiliateQualityRulesDto;

  @ApiProperty({
    example: 120,
    description: 'Davrdagi natijasi bor lidlar (tekshiruvdagilar kirmaydi)',
  })
  leads: number;

  @ApiProperty({ example: 80, description: 'Lidlar − yaroqsiz − dublikat' })
  validLeads: number;

  @ApiProperty({ example: 26 }) confirmed: number;

  @ApiProperty({
    example: 67,
    nullable: true,
    type: Number,
    description: 'Yaroqli %, butun; lid yo‘q — null',
  })
  validRate: number | null;

  @ApiProperty({
    example: 33,
    nullable: true,
    type: Number,
    description: 'Tasdiq % (yaroqlidan), butun; yaroqli yo‘q — null',
  })
  confirmRate: number | null;

  @ApiProperty({
    enum: AdminSellerQuality,
    description:
      'NOT_RATED — lid chegaradan kam; LOW — yaroqli yoki tasdiq chegaradan past; OK — yaxshi',
  })
  quality: AdminSellerQuality;

  @ApiProperty({ type: () => AffiliateQualityWarningsDto })
  warnings: AffiliateQualityWarningsDto;

  @ApiProperty({ type: () => AffiliateSanctionDto, nullable: true })
  sanction: AffiliateSanctionDto | null;

  @ApiProperty({ type: () => AffiliateHeldFeesSummaryDto })
  heldFees: AffiliateHeldFeesSummaryDto;

  @ApiProperty({
    type: [AffiliateMeasureDto],
    description: 'Oxirgi choralar (yangisi oldin, ko‘pi bilan 10)',
  })
  measures: AffiliateMeasureDto[];

  @ApiProperty({ example: 4, description: 'Hamma choralar soni' })
  measuresTotal: number;

  @ApiProperty({
    type: () => AffiliateQualityDayDto,
    nullable: true,
    description:
      'BE-83: oxirgi kunlik reyting (har kuni yangilanadi); hali hisoblanmagan bo‘lsa — null',
  })
  rating: AffiliateQualityDayDto | null;

  @ApiProperty({
    type: [AffiliateQualityDayDto],
    description: 'BE-83: kunlik reyting tarixi (oxirgi 30 kun, yangisi oldin)',
  })
  ratingHistory: AffiliateQualityDayDto[];
}

/** RPC kirishi (gateway → lead): sotuvchi ID si tokendan. */
export interface AffiliateMeasuresRpcInput {
  affiliateId: string;
  query?: AffiliateMeasuresQueryDto;
}
