import {
  ApiProperty,
  ApiPropertyOptional,
  IntersectionType,
  PickType,
} from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString, Length } from 'class-validator';
import {
  BalanceMovementDto,
  BalanceMovementKind,
  BalanceMovementQueryDto,
  BalanceMovementState,
} from './balance-movement.dto';
import { trimLeadText } from './lead.dto';
import { OperatorEmployment } from './operator-application.dto';
import {
  AffiliateBalanceDto,
  CreateWithdrawalDto,
  WithdrawalBlockReason,
} from './withdrawal.dto';

// BE-81 (TZ 1-bo‘lim 7-qaror; ega qarori 2026-12-23): YaTT operatorga yetkazilgan har buyurtma uchun haq — narxdagi
// «Qo‘ng‘iroq markazi» qatoridan, OPERATOR hisobida; pulni sotuvchi kabi yechadi. docs/BE-81-YATT-OPERATOR-HAQI.md.

export const OPERATOR_FEE_RPC = {
  /** gateway → finance */
  BALANCE: 'finance.operator.balance',
  MOVEMENTS: 'finance.operator.movements',
  WITHDRAWAL_CREATE: 'finance.operator.withdrawal.create',
  WITHDRAWAL_LIST: 'finance.operator.withdrawal.list',
  RECEIPT: 'finance.operator.withdrawal.receipt',
  /** finance, lead → identity: `OperatorEmploymentQuery[]` → `OperatorEmploymentAnswer[]`. */
  EMPLOYMENT_AT: 'identity.operator.employment-at',
  /** gateway → identity: `{ operatorId }` → `OperatorPayee`. */
  PAYEE: 'identity.operator.payee',
} as const;

/** Bir so‘rovda ko‘pi bilan shuncha juftlik so‘raladi. */
export const OPERATOR_EMPLOYMENT_BATCH = 200;

export interface OperatorEmploymentQuery {
  operatorId: string;
  /** ISO 8601 — lid tasdiqlangan payt. */
  at: string;
}

export interface OperatorEmploymentAnswer extends OperatorEmploymentQuery {
  /** O‘sha paytdagi ish turi; bunday foydalanuvchi yo‘q — null. */
  employment: OperatorEmployment | null;
}

/** Operatorning pul olish huquqi: kim va o‘zi so‘rov yubora oladimi. */
export interface OperatorPayee {
  operatorId: string;
  /** Hozir tasdiqlangan YaTT operator (bloklanmagan) — kabinetdan o‘zi yechadi. */
  active: boolean;
  /** Oxirgi tasdiqlangan arizadagi ma’lumot; hech qachon tasdiqlanmagan — null. */
  fullName: string | null;
  tin: string | null;
}

export class OperatorBalanceDto extends PickType(AffiliateBalanceDto, [
  'hold',
  'available',
  'reserved',
  'withdrawable',
  'minAmount',
  'twoApprovalAbove',
  'returnedOrders',
] as const) {
  @ApiProperty({
    example: 1,
    description:
      'Hozir ushlanadigan soliq, %: 0 — ushlanmaydi (YaTT o‘zi to‘laydi) [taklif, EQ-23]',
  })
  taxPercent: number;

  @ApiProperty({
    example: 5000,
    description:
      'Hozirgi haq: yetkazilgan har buyurtma uchun, so‘m; superadmin kiritmagan bo‘lsa 0',
  })
  orderFee: number;

  @ApiProperty({
    enum: [WithdrawalBlockReason.DAILY_LIMIT, WithdrawalBlockReason.BELOW_MIN],
    nullable: true,
    example: null,
    description: 'Bo‘sh — so‘rov yuborish mumkin',
  })
  blockReason:
    WithdrawalBlockReason.DAILY_LIMIT | WithdrawalBlockReason.BELOW_MIN | null;
}

/** Operator hisobidagi harakat holatlari (firibgarlik tekshiruvi — faqat sotuvchida). */
export const OPERATOR_MOVEMENT_STATES = [
  BalanceMovementState.HOLD,
  BalanceMovementState.AVAILABLE,
  BalanceMovementState.REVERSED,
  BalanceMovementState.PAID,
] as const;
export type OperatorMovementState = (typeof OPERATOR_MOVEMENT_STATES)[number];

export class OperatorMovementQueryDto extends PickType(
  BalanceMovementQueryDto,
  ['page', 'limit', 'from', 'to'] as const,
) {
  @ApiPropertyOptional({
    enum: OPERATOR_MOVEMENT_STATES,
    description: 'Holat; `PAID` — to‘langan pul yechishlar',
  })
  @IsOptional()
  @IsEnum(OPERATOR_MOVEMENT_STATES, {
    message: `state: ${OPERATOR_MOVEMENT_STATES.join(', ')} dan biri`,
  })
  state?: OperatorMovementState;
}

export class OperatorMovementDto extends PickType(BalanceMovementDto, [
  'id',
  'amount',
  'releasedAt',
  'withdrawalId',
  'taxAmount',
  'netAmount',
] as const) {
  @ApiProperty({
    enum: [
      BalanceMovementKind.FEE,
      BalanceMovementKind.REVERSAL,
      BalanceMovementKind.WITHDRAWAL,
    ],
    example: BalanceMovementKind.FEE,
    description:
      '`FEE` — yetkazilgan buyurtma haqi, `REVERSAL` — qaytarilgan buyurtma, `WITHDRAWAL` — to‘langan so‘rov',
  })
  kind: BalanceMovementKind;

  @ApiProperty({ enum: OPERATOR_MOVEMENT_STATES, example: 'HOLD' })
  state: OperatorMovementState;

  @ApiProperty({
    example: '2027-01-14T08:42:00.000Z',
    description: 'Yetkazilgan, qaytarilgan yoki to‘langan vaqt',
  })
  at: Date;

  @ApiProperty({
    example: 'L-1183',
    nullable: true,
    type: String,
    description: 'Buyurtma raqami; pul yechishda null',
  })
  orderNumber: string | null;
}

export class OperatorMovementPageDto {
  @ApiProperty({ type: [OperatorMovementDto] }) items: OperatorMovementDto[];
  @ApiProperty({ example: 14 }) total: number;
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 10 }) limit: number;
  @ApiProperty({ example: 2 }) totalPages: number;
}

class WithdrawalCommentDto {
  @ApiProperty({
    example: 'Tasdig‘i qaytarilgan, qoldiqni so‘radi (telefon, 2027-01-14)',
    description: 'Nega operator o‘rniga ochilyapti (3–500 belgi)',
  })
  @Transform(trimLeadText)
  @IsString()
  @Length(3, 500)
  comment: string;
}

/** `POST /admin/finance/operators/{id}/withdrawals` — ish joyi yopilgan operator o‘rniga moliya ochadi [taklif]. */
export class CreateOperatorWithdrawalDto extends IntersectionType(
  CreateWithdrawalDto,
  WithdrawalCommentDto,
) {}

/** gateway → finance: yangi so‘rov. `requestedBy` — moliya xodimi (operator o‘rniga); o‘zi yuborsa null. */
export interface OperatorWithdrawalInput {
  payee: OperatorPayee;
  amount: number;
  requestedBy?: string | null;
  comment?: string | null;
}
