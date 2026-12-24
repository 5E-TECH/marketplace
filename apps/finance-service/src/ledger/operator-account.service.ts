import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  BalanceFile,
  BalanceMovementKind,
  balanceMovementPaging,
  ErrorCode,
  FinanceSettingKey,
  moneyFromDb,
  moneyOrNull,
  OPERATOR_MOVEMENT_STATES,
  OperatorBalanceDto,
  OperatorMovementDto,
  OperatorMovementPageDto,
  OperatorMovementQueryDto,
  OperatorMovementState,
  OperatorWithdrawalInput,
  WithdrawalBlockReason,
  WithdrawalDto,
  WithdrawalPageDto,
  WithdrawalQueryDto,
} from '@app/common';
import { settingAt } from './operator-fee';
import { operatorOwner, validId } from './payout-gate';
import { optionalDay } from './finance-accounts.service';
import { TWO_APPROVALS_ABOVE, WithdrawalService } from './withdrawal.service';
import { WithdrawalReceiptService } from './withdrawal-receipt.service';

interface MovementRow {
  id: string;
  kind: BalanceMovementKind;
  state: OperatorMovementState;
  amount: string;
  at: Date;
  orderNumber: string | null;
  releasedAt: Date | null;
  withdrawalId: string | null;
  taxAmount: string | null;
  netAmount: string | null;
  total: number;
}

/**
 * OPERATOR hisobidagi har yozuv — bitta harakat: buyurtma haqi, uning teskari yozuvi yoki to‘langan so‘rov.
 * $1 — hisob, $2 — holat, $3/$4 — Toshkent kunlari (kiradi). Buyurtma raqami — yetkazildi jurnalidan.
 */
const MOVEMENTS = `
  SELECT e.id::text AS id, e.amount::text AS amount, j.occurred_at AS at, e.available_at AS "releasedAt",
         CASE WHEN e.line_kind = 'WITHDRAWAL' THEN 'WITHDRAWAL'
              WHEN e.reverses_entry_id IS NOT NULL THEN 'REVERSAL' ELSE 'FEE' END AS kind,
         CASE WHEN e.line_kind = 'WITHDRAWAL' THEN 'PAID' ELSE e.state END AS state,
         CASE WHEN j.order_id IS NOT NULL THEN COALESCE(d.order_number, 'L-' || j.order_id) END AS "orderNumber",
         w.id::text AS "withdrawalId", w.tax_amount::text AS "taxAmount", w.net_amount::text AS "netAmount",
         count(*) OVER ()::int AS total
    FROM finance.ledger_entry e
    JOIN finance.journal j ON j.id = e.journal_id
    LEFT JOIN finance.journal d ON d.kind = 'ORDER_DELIVERED' AND d.reference_id = j.order_id
    LEFT JOIN finance.withdrawal_request w ON w.journal_id = j.id
   WHERE e.account_id = $1
     AND ($2::text IS NULL OR CASE WHEN e.line_kind = 'WITHDRAWAL' THEN 'PAID' ELSE e.state END = $2)
     AND ($3::date IS NULL OR j.occurred_at >= ($3::date)::timestamp AT TIME ZONE 'Asia/Tashkent')
     AND ($4::date IS NULL OR j.occurred_at < ($4::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent')
   ORDER BY j.occurred_at DESC, e.id DESC`;

/**
 * BE-81: YaTT operator hisobi — balans, harakatlar va pul yechish. Oqim sotuvchiniki (`WithdrawalService`): kuniga bitta
 * so‘rov, eng kam summa, 5 mln dan katta — ikki tasdiq, balans qaytarishdan keyin manfiy bo‘lishi mumkin. Kim ekanini
 * (tasdiqlangan YaTT, ismi, STIR i) gateway identity dan oladi va `payee` da beradi.
 */
@Injectable()
export class OperatorAccountService {
  constructor(
    private readonly db: DataSource,
    private readonly withdrawals: WithdrawalService,
    private readonly receipts: WithdrawalReceiptService,
  ) {}

  async balance(input: { operatorId: string }): Promise<OperatorBalanceDto> {
    const owner = operatorOwner(validId(input?.operatorId, 'operatorId'));
    const m = this.db.manager;
    const [s, terms, orderFee, [returned]] = await Promise.all([
      this.withdrawals.snapshot(m, owner),
      this.terms(m),
      settingAt(m, FinanceSettingKey.OPERATOR_ORDER_FEE, new Date()),
      m.query(
        `SELECT count(*)::int AS n FROM finance.ledger_entry e JOIN finance.account a ON a.id = e.account_id
          WHERE a.type = $1 AND a.owner_id = $2 AND e.line_kind = 'OPERATOR_FEE' AND e.reverses_entry_id IS NOT NULL`,
        [owner.type, owner.id],
      ) as Promise<Array<{ n: number }>>,
    ]);
    return {
      hold: s.hold,
      available: s.available,
      reserved: s.reserved,
      withdrawable: s.withdrawable,
      minAmount: terms.min,
      taxPercent: terms.taxPercent,
      twoApprovalAbove: TWO_APPROVALS_ABOVE,
      orderFee: orderFee ?? 0,
      returnedOrders: returned.n,
      blockReason: s.todayRequested
        ? WithdrawalBlockReason.DAILY_LIMIT
        : s.withdrawable < terms.min
          ? WithdrawalBlockReason.BELOW_MIN
          : null,
    };
  }

  async movements(input: {
    operatorId: string;
    query?: OperatorMovementQueryDto;
  }): Promise<OperatorMovementPageDto> {
    const operatorId = validId(input?.operatorId, 'operatorId');
    const q = input?.query ?? {};
    if (q.state !== undefined && !OPERATOR_MOVEMENT_STATES.includes(q.state))
      throw new BadRequestException('state noto‘g‘ri');
    const from = optionalDay(q.from, 'from');
    const to = optionalDay(q.to, 'to');
    if (from && to && from > to)
      throw new BadRequestException('from to dan keyin bo‘lmasin');
    const { page, limit } = balanceMovementPaging(q);
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset))
      throw new BadRequestException('page juda katta');
    const [account] = (await this.db.query(
      `SELECT id::text FROM finance.account WHERE type = 'OPERATOR' AND owner_id = $1`,
      [operatorId],
    )) as Array<{ id: string }>;
    const params = [account?.id ?? null, q.state ?? null, from, to];
    const rows = (await this.db.query(
      `${MOVEMENTS} LIMIT ${limit} OFFSET ${offset}`,
      params,
    )) as MovementRow[];
    // sahifa oxiridan keyin — soni alohida
    const [first] =
      rows.length || !offset
        ? rows
        : ((await this.db.query(
            `${MOVEMENTS} LIMIT 1`,
            params,
          )) as MovementRow[]);
    const total = first?.total ?? 0;
    return {
      items: rows.map(movement),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * So‘rov: operator o‘zi (faqat hozir ishlayotgan YaTT) yoki ish joyi yopilgan operator o‘rniga moliya (`requestedBy`,
   * izoh bilan) [taklif]. Ishlagan puli hisobda qoladi — tasdiq qaytarilgani, blok yoki rol almashgani uni bekor
   * qilmaydi; ishlayotgan operator o‘rniga so‘rov ochilmaydi. Yopilayotgan hisob qoldig‘iga eng kam summa qo‘llanmaydi.
   */
  async create(input: OperatorWithdrawalInput): Promise<WithdrawalDto> {
    const payee = input?.payee;
    const owner = operatorOwner(validId(payee?.operatorId, 'operatorId'));
    const requestedBy = input.requestedBy
      ? validId(input.requestedBy, 'requestedBy')
      : null;
    const comment = String(input.comment ?? '').trim();
    if (!requestedBy && !payee.active)
      throw new ForbiddenException('Hisob faqat tasdiqlangan YaTT operatorda');
    if (requestedBy && payee.active)
      throw new ConflictException({
        message: 'Operator ishlayapti — so‘rovni o‘z kabinetidan yuboradi',
        errorCode: ErrorCode.INVALID_STATE,
      });
    if (requestedBy && (comment.length < 3 || comment.length > 500))
      throw new BadRequestException('Izoh majburiy (3–500 belgi)');
    if (!payee.fullName || !payee.tin)
      throw new ConflictException({
        message:
          'Operatorda tasdiqlangan YaTT arizasi yo‘q — pul kimga o‘tkazilishi noma’lum',
        errorCode: ErrorCode.INVALID_STATE,
      });
    return this.withdrawals.request({
      owner,
      amount: input.amount,
      terms: async (m) => {
        const terms = await this.terms(m);
        // soliqdan keyin kamida 1 so‘m qolsin
        return requestedBy ? { ...terms, min: 1 + terms.taxPercent } : terms;
      },
      payee: { name: payee.fullName, tin: payee.tin },
      requestedBy,
      comment: requestedBy ? comment : null,
    });
  }

  async list(input: {
    operatorId: string;
    query?: WithdrawalQueryDto;
  }): Promise<WithdrawalPageDto> {
    return this.withdrawals.listFor(
      operatorOwner(validId(input?.operatorId, 'operatorId')),
      input?.query,
    );
  }

  async receipt(input: {
    operatorId: string;
    id: string;
  }): Promise<BalanceFile> {
    return this.receipts.receiptFor(
      operatorOwner(validId(input?.operatorId, 'operatorId')),
      input?.id,
    );
  }

  /** Eng kam summa — sotuvchiniki bilan bitta sozlama; soliq — alohida sozlama [taklif, EQ-23]. */
  private async terms(
    m: EntityManager,
  ): Promise<{ min: number; taxPercent: number }> {
    const taxPercent = await settingAt(
      m,
      FinanceSettingKey.OPERATOR_WITHDRAWAL_TAX_PERCENT,
      new Date(),
    );
    if (taxPercent === null)
      throw new Error('operator_withdrawal_tax_percent sozlamasi yo‘q');
    return { min: await this.withdrawals.minAmount(m), taxPercent };
  }
}

function movement(r: MovementRow): OperatorMovementDto {
  return {
    id: r.id,
    kind: r.kind,
    state: r.state,
    amount: moneyFromDb(r.amount),
    at: r.at,
    orderNumber: r.orderNumber,
    // teskari yozuv va pul yechishda «Mavjud ga o‘tgan vaqt» yo‘q
    releasedAt: r.kind === BalanceMovementKind.FEE ? r.releasedAt : null,
    withdrawalId: r.withdrawalId,
    taxAmount: moneyOrNull(r.taxAmount),
    netAmount: moneyOrNull(r.netAmount),
  };
}
