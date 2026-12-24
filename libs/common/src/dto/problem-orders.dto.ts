import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { NoNulChar } from './admin-stream.dto';
import { trimLeadText } from './lead.dto';
import { LeadOrderStatus } from './order-events.dto';

/**
 * BE-96 (TZ 6.5 BUY-7): muammoli buyurtmalar — nazoratchiga kunlik ro‘yxat. Sabablar, manbalar va qarorlar —
 * docs/BE-96-MUAMMOLI-BUYURTMALAR.md. Ro‘yxat checkout-service da (holat jurnali shu yerda) hisoblanadi.
 */

/** Muammo sababi — nazoratchi panelidagi tab. */
export enum ProblemOrderReason {
  /** Bir holatda 3 kundan ortiq (to‘liq kunlar soni > 3); Yopildi, Bekor qilindi, Qaytib keldi — kirmaydi. */
  STALE_STATUS = 'STALE_STATUS',
  /** Manzil noto‘g‘ri: Elchi posilkani yaratmadi (tuman topilmadi) yoki operator belgisi [taklif]. */
  ADDRESS_INVALID = 'ADDRESS_INVALID',
  /** Mijoz qayta so‘radi: ochiq buyurtmasi bor raqamdan yangi ariza [taklif]. */
  CUSTOMER_REASKED = 'CUSTOMER_REASKED',
}

/** Sabab qayerdan aniqlandi. */
export enum ProblemOrderSource {
  /** checkout holat jurnali (`order_status_history`) — oxirgi qabul qilingan o‘tish. */
  STATUS_HISTORY = 'STATUS_HISTORY',
  /** `elchi.parcel.failed` DISTRICT_NOT_FOUND — posilka yaratilmadi, holati hozir ham FAILED. */
  ELCHI = 'ELCHI',
  /** Operator (yoki nazoratchi) «Manzil noto‘g‘ri» belgisi (`POST operator/orders/:id/address-problem`). */
  OPERATOR = 'OPERATOR',
  /** lead-service: shu raqamdan yangi ariza (`lead.order.reasked`). */
  LEAD = 'LEAD',
}

/**
 * Qoidalar [taklif, ega tasdiqlaydi]. `staleDays` — to‘liq kunlar: `floor((hozir − holat boshlangan) / 24 soat) > 3`,
 * ya’ni 4×24 soatdan keyin ro‘yxatda (3 kun 23 soat — hali yo‘q). «Hal qilindi» shu hisobni qayta boshlaydi: holat
 * o‘zgarmasa, buyurtma keyingi 3 kun ro‘yxatga qaytmaydi.
 */
export const PROBLEM_ORDER_RULES = {
  staleDays: 3,
  /** Yopildi, Bekor qilindi, Qaytib keldi — «3 kundan ortiq» ga kirmaydi (TZ BUY-7). */
  staleExcluded: [
    LeadOrderStatus.SETTLED,
    LeadOrderStatus.CANCELLED,
    LeadOrderStatus.RETURNED_GRADED,
  ] as readonly LeadOrderStatus[],
  /**
   * Ochiq (hali yetkazilmagan) buyurtma — manzil va qayta so‘rov sabablari faqat shu holatlarda [taklif]: yetkazilgan,
   * rad etilgan yoki yopilgan buyurtmada manzil endi ahamiyatsiz, yangi ariza esa yangi xarid.
   */
  signalOpen: [
    LeadOrderStatus.CONFIRMED,
    LeadOrderStatus.PICKING,
    LeadOrderStatus.PACKED,
    LeadOrderStatus.HANDED_TO_ELCHI,
    LeadOrderStatus.IN_TRANSIT,
  ] as readonly LeadOrderStatus[],
  /** «Hal qilindi» va «Manzil noto‘g‘ri» izohi chegaralari. */
  noteMin: 3,
  noteMax: 1000,
} as const;

/** gateway → checkout. */
export const PROBLEM_ORDERS_RPC = {
  LIST: 'checkout.problem-orders.list',
  RESOLVE: 'checkout.problem-orders.resolve',
  HISTORY: 'checkout.problem-orders.history',
  FLAG_ADDRESS: 'checkout.problem-orders.flag-address',
} as const;

/** checkout → notification (outbox): kunlik ro‘yxat tayyor — nazoratchilarga panel xabari (BE-47 kanali). */
export const PROBLEM_ORDERS_DAILY_EVENT = 'checkout.problem-orders.daily';

export interface ProblemOrdersDailyEvent {
  /** `problem-orders:<YYYY-MM-DD>` — kunga bitta (notification `processOnce`). */
  eventId: string;
  /** Toshkent kuni, YYYY-MM-DD. */
  date: string;
  /** Muammoli buyurtmalar soni (bir nechta sababli buyurtma bir marta). */
  total: number;
  counts: Record<ProblemOrderReason, number>;
  /** ISO 8601. */
  occurredAt: string;
}

/**
 * lead-service → checkout (outbox, `lead.order.reasked`): ochiq buyurtmasi bor raqamdan yangi ariza keldi. Checkout
 * buyurtma holatini o‘zi tekshiradi (lid servisidagi holat kechikishi mumkin).
 */
export interface LeadOrderReaskedEvent {
  /** `order-reasked:<orderId>:lead:<leadId>` — barqaror. */
  eventId: string;
  orderId: string;
  /** Yangi ariza (lid, dublikat bo‘lsa ham). */
  leadId: string;
  /** Buyurtma yaratilgan lid. */
  orderLeadId: string;
  /** Ariza vaqti, ISO 8601. */
  occurredAt: string;
}

const NOTE_DESCRIPTION = `Izoh: ${PROBLEM_ORDER_RULES.noteMin}–${PROBLEM_ORDER_RULES.noteMax} belgi`;

export class ProblemOrdersQueryDto {
  @ApiPropertyOptional({
    enum: ProblemOrderReason,
    description: 'Sabab tabi; berilmasa — hammasi',
  })
  @IsOptional()
  @IsEnum(ProblemOrderReason)
  reason?: ProblemOrderReason;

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

export class ResolveProblemOrderDto {
  @ApiProperty({
    enum: ProblemOrderReason,
    description: 'Qaysi sabab hal qilindi',
  })
  @IsEnum(ProblemOrderReason)
  reason: ProblemOrderReason;

  @ApiProperty({
    example: 'Mijozga qo‘ng‘iroq qilindi, Elchi kuryeri ertaga olib boradi',
    minLength: PROBLEM_ORDER_RULES.noteMin,
    maxLength: PROBLEM_ORDER_RULES.noteMax,
    description: NOTE_DESCRIPTION,
  })
  @Transform(trimLeadText)
  @IsString({ message: 'note izoh majburiy' })
  @MinLength(PROBLEM_ORDER_RULES.noteMin, { message: 'note izoh majburiy' })
  @MaxLength(PROBLEM_ORDER_RULES.noteMax)
  @NoNulChar('note')
  note: string;
}

export class AddressProblemDto {
  @ApiProperty({
    example: 'Mijoz boshqa tumanda yashaydi, manzilni o‘zgartirish kerak',
    minLength: PROBLEM_ORDER_RULES.noteMin,
    maxLength: PROBLEM_ORDER_RULES.noteMax,
    description: NOTE_DESCRIPTION,
  })
  @Transform(trimLeadText)
  @IsString({ message: 'note izoh majburiy' })
  @MinLength(PROBLEM_ORDER_RULES.noteMin, { message: 'note izoh majburiy' })
  @MaxLength(PROBLEM_ORDER_RULES.noteMax)
  @NoNulChar('note')
  note: string;
}

export class ProblemOrderCustomerDto {
  @ApiProperty({ example: 'Aziza Karimova' }) name: string;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '****4567',
    description: 'Ro‘yxatda telefon niqoblangan (ega qarori 2026-11-23)',
  })
  phoneMasked: string | null;
  @ApiProperty({ type: String, nullable: true, example: '1726' })
  regionSoato: string | null;
  @ApiProperty({ type: String, nullable: true, example: '1726266' })
  districtSoato: string | null;
  @ApiProperty({
    type: String,
    example: 'Navoiy ko‘chasi 12-uy',
    nullable: true,
    description:
      'Faqat «Manzil noto‘g‘ri» qatorida [taklif]; boshqa sabablarda null (to‘liq ma’lumot — buyurtma kartasida)',
  })
  addressLine: string | null;
}

export class ProblemOrderSignalDto {
  @ApiProperty({ enum: ProblemOrderSource }) source: ProblemOrderSource;
  @ApiProperty({ example: '2027-01-08T07:12:00.000Z' }) at: string;
  @ApiProperty({
    type: String,
    example: 'DISTRICT_NOT_FOUND: Tuman topilmadi: SOATO 1726266',
    nullable: true,
  })
  note: string | null;
  @ApiProperty({
    type: String,
    example: '9120',
    nullable: true,
    description: 'Qayta so‘rov — yangi ariza (lid) ID si',
  })
  leadId: string | null;
  @ApiProperty({
    type: String,
    example: '41',
    nullable: true,
    description: 'Belgini qo‘ygan xodim',
  })
  actorId: string | null;
}

export class ProblemOrderDto {
  @ApiProperty({ example: '1183' }) orderId: string;
  @ApiProperty({ example: 'L-1183' }) orderNumber: string;
  @ApiProperty({ enum: ProblemOrderReason }) reason: ProblemOrderReason;
  @ApiProperty({ enum: LeadOrderStatus, description: 'Hozirgi holat' })
  status: LeadOrderStatus;
  @ApiProperty({
    example: '2027-01-04T09:00:00.000Z',
    description:
      'Shu holatga o‘tgan vaqt (holat jurnalidagi oxirgi qabul qilingan o‘tish; yo‘q bo‘lsa — yaratilgan vaqt)',
  })
  statusSince: string;
  @ApiProperty({ example: 4, description: 'Shu holatda to‘liq kunlar' })
  daysInStatus: number;
  @ApiProperty({
    example: '2027-01-04T09:00:00.000Z',
    description:
      'Muammo boshlangan vaqt: «3 kundan ortiq» — holat (yoki oxirgi «Hal qilindi») vaqti; boshqalar — hal qilinmagan birinchi signal',
  })
  problemSince: string;
  @ApiProperty({
    type: ProblemOrderSignalDto,
    description:
      'Manba: «3 kundan ortiq» — STATUS_HISTORY; boshqalar — hal qilinmagan oxirgi signal',
  })
  signal: ProblemOrderSignalDto;
  @ApiProperty({
    example: 1,
    description: 'Oxirgi «Hal qilindi» dan keyingi signallar soni',
  })
  signalCount: number;
  @ApiProperty({ type: ProblemOrderCustomerDto })
  customer: ProblemOrderCustomerDto;
  @ApiProperty({ type: String, nullable: true, example: '5001' })
  leadId: string | null;
  @ApiProperty({ example: 'LANDING', enum: ['LANDING', 'SITE', 'API'] })
  source: string;
  @ApiProperty({
    type: String,
    example: '41',
    nullable: true,
    description: 'Tasdiqlagan operator',
  })
  confirmedById: string | null;
  @ApiProperty({ example: '2027-01-02T10:00:00.000Z' }) createdAt: string;
}

export class ProblemOrderCountsDto {
  @ApiProperty({ example: 3 }) STALE_STATUS: number;
  @ApiProperty({ example: 1 }) ADDRESS_INVALID: number;
  @ApiProperty({ example: 2 }) CUSTOMER_REASKED: number;
  @ApiProperty({
    example: 5,
    description: 'Muammoli buyurtmalar (bir nechta sababli buyurtma bir marta)',
  })
  orders: number;
}

export class ProblemOrdersPageDto {
  @ApiProperty({ type: [ProblemOrderDto] }) items: ProblemOrderDto[];
  @ApiProperty({ example: 6, description: 'Tanlangan tabdagi qatorlar' })
  total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 1 }) totalPages: number;
  @ApiProperty({ type: ProblemOrderCountsDto, description: 'Tablar soni' })
  counts: ProblemOrderCountsDto;
  @ApiProperty({
    example: '2027-01-08T03:00:00.000Z',
    description: 'Ro‘yxat hisoblangan vaqt',
  })
  asOf: string;
}

export class ProblemOrderResolutionDto {
  @ApiProperty({ example: '12' }) id: string;
  @ApiProperty({ example: '1183' }) orderId: string;
  @ApiProperty({ enum: ProblemOrderReason }) reason: ProblemOrderReason;
  @ApiProperty({ example: 'Mijozga qo‘ng‘iroq qilindi' }) note: string;
  @ApiProperty({
    enum: LeadOrderStatus,
    description: 'Hal qilingandagi holat',
  })
  orderStatus: LeadOrderStatus;
  @ApiProperty({ example: '9' }) resolvedBy: string;
  @ApiProperty({ example: 'Nodira S.' }) resolvedByName: string;
  @ApiProperty({ type: String, example: 'SUPERVISOR', nullable: true })
  resolvedRole: string | null;
  @ApiProperty({ example: '2027-01-08T06:30:00.000Z' }) resolvedAt: string;
}

export class ProblemOrderSignalRowDto extends ProblemOrderSignalDto {
  @ApiProperty({ enum: ProblemOrderReason }) reason: ProblemOrderReason;
  @ApiProperty({
    type: String,
    example: 'Nodira S.',
    nullable: true,
    description: 'Belgini qo‘ygan xodim ismi',
  })
  actorName: string | null;
}

export class ProblemOrderHistoryDto {
  @ApiProperty({ example: '1183' }) orderId: string;
  @ApiProperty({ example: 'L-1183' }) orderNumber: string;
  @ApiProperty({ enum: LeadOrderStatus }) status: LeadOrderStatus;
  @ApiProperty({
    type: [ProblemOrderResolutionDto],
    description: '«Hal qilindi» tarixi (kim, qachon, izoh) — yangisi tepada',
  })
  resolutions: ProblemOrderResolutionDto[];
  @ApiProperty({
    type: [ProblemOrderSignalRowDto],
    description: 'Manzil va qayta so‘rov signallari — yangisi tepada',
  })
  signals: ProblemOrderSignalRowDto[];
}

export class AddressProblemResultDto {
  @ApiProperty({ example: '1183' }) orderId: string;
  @ApiProperty({ enum: ProblemOrderReason, example: 'ADDRESS_INVALID' })
  reason: ProblemOrderReason;
  @ApiProperty({ enum: ProblemOrderSource, example: 'OPERATOR' })
  source: ProblemOrderSource;
  @ApiProperty({ example: '2027-01-08T06:30:00.000Z' }) at: string;
}
