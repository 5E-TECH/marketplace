import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import {
  AdminWithdrawalQueryDto,
  AffiliateBalanceDto,
  ErrorCode,
  MAX_MONEY,
  moneyFromDb,
  payoutEnabled,
  recordOutboxEvent,
  WithdrawalBlockReason,
  WithdrawalDto,
  WithdrawalOwnerType,
  WithdrawalPageDto,
  WITHDRAWAL_PAID_EVENT,
  WithdrawalPaidEvent,
  WithdrawalPayoutMode,
  WithdrawalQueryDto,
  WithdrawalRuleCode,
  WithdrawalStatus,
} from '@app/common';
import { Line, LedgerService } from './ledger.service';
import {
  affiliateOwner,
  assertPayable,
  payoutLock,
  PayoutOwner,
  selfEmployedGate,
  validId,
} from './payout-gate';

/** Ushlanadigan soliq — 1% (BE-23 kartasi; TZ 8-bo‘lim). */
export const WITHDRAWAL_TAX_PERCENT = 1;
/** Bundan katta so‘rov — ikki xil xodim tasdig‘i (MOL-5: «5 mln dan katta»). */
export const TWO_APPROVALS_ABOVE = 5_000_000;
/** Band summa — ochiq so‘rovlar (BE-32: kartaga yuborilgani ham, natijasi kelguncha). */
export const OPEN: WithdrawalStatus[] = [
  WithdrawalStatus.REQUESTED,
  WithdrawalStatus.APPROVED,
  WithdrawalStatus.PAYING,
];
/** Rad etish mumkin — kartaga yuborilgan (`PAYING`) so‘rov emas: pul ketgan bo‘lishi mumkin. */
const REJECTABLE: WithdrawalStatus[] = [
  WithdrawalStatus.REQUESTED,
  WithdrawalStatus.APPROVED,
];
/** Kunni band qilmaydigan holatlar: rad etilgan va kartaga o‘tmagan (BE-32 [taklif]) — sotuvchi yangi so‘rov yuboradi. */
const NOT_COUNTED = `('REJECTED', 'FAILED')`;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const TODAY = `(now() AT TIME ZONE 'Asia/Tashkent')::date`;

/** Soliq (sotuvchida 1%), butun so‘m, yuqoriga yaxlitlab — soliq kam ushlanmasin [taklif; EQ-10 buxgalter]. */
export function withdrawalTax(
  amount: number,
  percent = WITHDRAWAL_TAX_PERCENT,
): number {
  return Math.ceil((amount * percent) / 100);
}

const rule = (
  message: string,
  errorCode: string = ErrorCode.BUSINESS_RULE_VIOLATION,
) => new BadRequestException({ message, errorCode });
/** BE-25 / FE-07 §3: sotuvchi so‘rovidagi qoida xatosi — o‘z kodi bilan, matn o‘zgarmagan. */
const DAILY_LIMIT_MESSAGE = 'Bugun so‘rov yuborilgan: kuniga bitta so‘rov';
const state = (message: string) =>
  new ConflictException({ message, errorCode: ErrorCode.INVALID_STATE });

export interface RequestRow {
  id: string;
  /** BE-81: `OPERATOR` — YaTT operator; `affiliateId` — egasining ID si. */
  ownerType: WithdrawalOwnerType;
  affiliateId: string;
  amount: string;
  taxPercent: number;
  taxAmount: string;
  netAmount: string;
  status: WithdrawalStatus;
  requiredApprovals: number;
  rejectReason: string | null;
  rejectedAt: Date | null;
  rejectedBy: string | null;
  createdAt: Date;
  paidAt: Date | null;
  paidBy: string | null;
  payoutMode: WithdrawalPayoutMode | null;
  cardMask: string | null;
  payoutSentAt: Date | null;
  failReason: string | null;
  failedAt: Date | null;
  payoutConflict: string | null;
  payeeName: string | null;
  payeeTin: string | null;
  requestedBy: string | null;
  comment: string | null;
}

/** So‘rov egasi (qulf va hisob uchun). */
export const ownerOf = (
  row: Pick<RequestRow, 'ownerType' | 'affiliateId'>,
): PayoutOwner => ({ type: row.ownerType, id: row.affiliateId });

const isOperator = (row: Pick<RequestRow, 'ownerType'>): boolean =>
  row.ownerType === WithdrawalOwnerType.OPERATOR;

/** Yangi so‘rov shartlari: sotuvchida — maqom, 1%; operatorda (BE-81) — sozlamadagi stavka va to‘lov ma’lumoti. */
export interface NewWithdrawal {
  owner: PayoutOwner;
  amount: number;
  /** Egasi qulfi ostida o‘qiladi: eng kam summa (0 — cheklovsiz) va ushlanadigan soliq, %. */
  terms: (m: EntityManager) => Promise<{ min: number; taxPercent: number }>;
  /** Egasiga xos shart — kunlik cheklov va balansdan oldin; buzilsa xato tashlaydi. */
  gate?: (m: EntityManager) => Promise<void>;
  payee?: { name: string; tin: string };
  requestedBy?: string | null;
  comment?: string | null;
}

const SELECT = `SELECT r.id::text, r.owner_type AS "ownerType", r.affiliate_id AS "affiliateId", r.amount::text,
       r.tax_percent AS "taxPercent", r.tax_amount::text AS "taxAmount",
       r.net_amount::text AS "netAmount", r.status, r.required_approvals AS "requiredApprovals",
       r.reject_reason AS "rejectReason", r.rejected_at AS "rejectedAt", r.rejected_by AS "rejectedBy",
       r.created_at AS "createdAt", r.paid_at AS "paidAt", r.paid_by AS "paidBy",
       r.payout_mode AS "payoutMode", r.card_mask AS "cardMask", r.payout_sent_at AS "payoutSentAt",
       r.fail_reason AS "failReason", r.failed_at AS "failedAt", r.payout_conflict AS "payoutConflict",
       r.payee_name AS "payeeName", r.payee_tin AS "payeeTin", r.requested_by AS "requestedBy", r.comment
  FROM finance.withdrawal_request r`;

/**
 * BE-23: sotuvchining pul yechish so‘rovlari (MOL-5, SOT-7). To‘lov qo‘lda: moliya kartaga o‘tkazib «To‘landi»
 * belgilaydi (avtomatik — BE-32). BE-81: YaTT operator ham shu oqimda (`owner_type`), faqat o‘zini o‘zi band qilganlik
 * tekshiruvi va kartaga avtomatik to‘lovsiz; kabineti — `OperatorAccountService`.
 * - So‘rovda ledgerga yozilmaydi: ochiq so‘rovlar (So‘raldi, Tasdiqlandi) summasi «band», yechish mumkin =
 *   mavjud − band (dizayn: summa «To‘landi» gacha «Mavjud» da turadi, DZ-07).
 * - «To‘landi» da bitta jurnal: AFFILIATE (OPERATOR) −summa, TAX +1% soliq (alohida qator — qabul mezoni),
 *   COD_CLEARING +kartaga o‘tgan pul (platformadagi naqd kamayadi) [taklif hisob].
 * - Kuniga 1 so‘rov (Toshkent kuni, rad etilgani hisobga olinmaydi), kamida `withdrawal_min` (50 000),
 *   5 mln dan katta — ikki xil xodim tasdig‘i, o‘zini o‘zi band qilganlik belgisi bo‘lmasa — rad (T01:471).
 */
@Injectable()
export class WithdrawalService {
  constructor(
    private readonly db: DataSource,
    private readonly ledger: LedgerService,
    // BE-32: kartaga avtomatik to‘lov yoqilganmi (`autoPayout`); yo‘q bo‘lsa — o‘chiq
    @Optional() private readonly config?: ConfigService,
  ) {}

  /**
   * BE-32: hisobdan hali yechilmagan, lekin kartaga yuborilgan (`PAYING`) pulni ayirgan mavjud summa. Egasining
   * hisobi qulflanadi — bir vaqtda ikki to‘lov bir summani ikki marta hisoblamaydi. Chaqiruvchi egasi qulfini olgan.
   */
  async spendable(
    m: EntityManager,
    owner: PayoutOwner,
    excludeId: string,
  ): Promise<number> {
    const account = await this.ledger.accountId(m, owner.type, owner.id);
    // «To‘landi» jurnali qulflaydigan hisoblarning hammasi birdan (tartiblangan) — qulf tartibi buzilmasin
    await this.ledger.lockAccounts(m, [
      account,
      await this.ledger.accountId(m, 'TAX', ''),
      await this.ledger.accountId(m, 'COD_CLEARING', ''),
    ]);
    const [{ available, paying }] = (await m.query(
      `SELECT (SELECT available_balance FROM finance.account WHERE id = $1)::text AS available,
              (SELECT COALESCE(SUM(amount), 0) FROM finance.withdrawal_request
                WHERE owner_type = $4 AND affiliate_id = $2 AND status = 'PAYING' AND id <> $3)::text AS paying`,
      [account, owner.id, excludeId, owner.type],
    )) as Array<{ available: string; paying: string }>;
    return moneyFromDb(available) - moneyFromDb(paying);
  }

  /** BE-32: tasdiqlangan so‘rov kartaga avtomatik ketadimi (yoqilgan va sotuvchida faol karta bor). */
  private async autoPayoutAffiliates(
    m: EntityManager,
    affiliateIds: string[],
  ): Promise<Set<string>> {
    if (!this.config || !payoutEnabled(this.config) || !affiliateIds.length)
      return new Set();
    const rows = (await m.query(
      `SELECT affiliate_id AS "affiliateId" FROM finance.payout_card
        WHERE status = 'ACTIVE' AND affiliate_id = ANY($1::text[])`,
      [affiliateIds],
    )) as Array<{ affiliateId: string }>;
    return new Set(rows.map((r) => r.affiliateId));
  }

  async minAmount(m: EntityManager): Promise<number> {
    const [row] = (await m.query(
      `SELECT value FROM finance.setting
        WHERE key = 'withdrawal_min' AND effective_from <= now()
        ORDER BY effective_from DESC LIMIT 1`,
    )) as Array<{ value: string }>;
    if (!row) throw new Error('withdrawal_min sozlamasi yo‘q');
    return moneyFromDb(row.value);
  }

  /** Hisob holati: balans, ochiq so‘rovlar (band) va bugungi so‘rov. */
  async snapshot(m: EntityManager, owner: PayoutOwner) {
    const [acc] = (await m.query(
      `SELECT hold_balance::text AS hold, available_balance::text AS available
         FROM finance.account WHERE type = $2 AND owner_id = $1`,
      [owner.id, owner.type],
    )) as Array<{ hold: string; available: string }>;
    // Band — faqat ochiq so‘rovlar; bugungi kun — rad etilmagan har qanday so‘rov (to‘langani ham kunni band qiladi)
    const [res] = (await m.query(
      `SELECT COALESCE(SUM(amount) FILTER (WHERE status = ANY($2::text[])), 0)::text AS reserved,
              COALESCE(bool_or(request_day = ${TODAY}), false) AS today
         FROM finance.withdrawal_request
        WHERE owner_type = $3 AND affiliate_id = $1 AND status NOT IN ${NOT_COUNTED}`,
      [owner.id, OPEN, owner.type],
    )) as Array<{ reserved: string; today: boolean }>;
    const available = moneyFromDb(acc?.available);
    const reserved = moneyFromDb(res.reserved);
    return {
      hold: moneyFromDb(acc?.hold),
      available,
      reserved,
      withdrawable: Math.max(0, available - reserved),
      todayRequested: res.today === true,
    };
  }

  /** Kabinet: balans va so‘rov yuborish mumkinmi (FE-07). */
  async balance(input: { affiliateId: string }): Promise<AffiliateBalanceDto> {
    const affiliateId = validId(input?.affiliateId, 'affiliateId');
    const m = this.db.manager;
    const [s, selfEmployed, minAmount, extra] = await Promise.all([
      this.snapshot(m, affiliateOwner(affiliateId)),
      selfEmployedGate(m, affiliateId),
      this.minAmount(m),
      this.reviewAndReturns(m, affiliateId),
    ]);
    return {
      hold: s.hold,
      available: s.available,
      reserved: s.reserved,
      withdrawable: s.withdrawable,
      minAmount,
      taxPercent: WITHDRAWAL_TAX_PERCENT,
      twoApprovalAbove: TWO_APPROVALS_ABOVE,
      selfEmployed,
      blockReason: !selfEmployed
        ? WithdrawalBlockReason.NOT_SELF_EMPLOYED
        : s.todayRequested
          ? WithdrawalBlockReason.DAILY_LIMIT
          : s.withdrawable < minAmount
            ? WithdrawalBlockReason.BELOW_MIN
            : null,
      ...extra,
    };
  }

  /**
   * BE-25 / FE-07 §7 [taklif]: tekshiruvdagi haq — firibgarlik tekshiruvida (BE-35 `fee_hold` HELD) ushlangan sotuvchi
   * yozuvlari (HOLD; «Ushlab turilgan» ichida) va shunday lidlar soni; qaytarilgan buyurtmalar — haqi teskari yozilgan
   * jurnallar soni (hamma vaqt). Ikkalasi indeksli: `fee_hold(affiliate_id, status)` va teskari yozuvlar indeksi.
   */
  private async reviewAndReturns(
    m: EntityManager,
    affiliateId: string,
  ): Promise<{ review: number; reviewLeads: number; returnedOrders: number }> {
    const [row] = (await m.query(
      `WITH acc AS (SELECT id FROM finance.account WHERE type = 'AFFILIATE' AND owner_id = $1)
       SELECT (SELECT COALESCE(SUM(e.amount), 0) FROM finance.fee_hold fh
                 JOIN finance.journal j ON j.lead_id = fh.lead_id AND j.kind = 'ORDER_DELIVERED'
                 JOIN finance.ledger_entry e ON e.journal_id = j.id AND e.state = 'HOLD'
                  AND e.account_id = (SELECT id FROM acc)
                WHERE fh.affiliate_id = $1 AND fh.status = 'HELD')::text AS review,
              (SELECT count(DISTINCT fh.lead_id) FROM finance.fee_hold fh
                 JOIN finance.journal j ON j.lead_id = fh.lead_id AND j.kind = 'ORDER_DELIVERED'
                 JOIN finance.ledger_entry e ON e.journal_id = j.id AND e.state = 'HOLD'
                  AND e.account_id = (SELECT id FROM acc)
                WHERE fh.affiliate_id = $1 AND fh.status = 'HELD')::int AS "reviewLeads",
              (SELECT count(DISTINCT e.journal_id) FROM finance.ledger_entry e
                WHERE e.account_id = (SELECT id FROM acc) AND e.reverses_entry_id IS NOT NULL
                  AND e.line_kind IN ('AFFILIATE_FEE', 'AFFILIATE_MARKUP'))::int AS "returnedOrders"`,
      [affiliateId],
    )) as Array<{
      review: string;
      reviewLeads: number;
      returnedOrders: number;
    }>;
    return {
      review: moneyFromDb(row?.review),
      reviewLeads: row?.reviewLeads ?? 0,
      returnedOrders: row?.returnedOrders ?? 0,
    };
  }

  /** Sotuvchi so‘rovi (SOT-7). TC2 min, TC3 kunlik, TC5 maqom — so‘rov yaratilmaydi. */
  async create(input: {
    affiliateId: string;
    amount: number;
  }): Promise<WithdrawalDto> {
    const owner = affiliateOwner(validId(input?.affiliateId, 'affiliateId'));
    return this.request({
      owner,
      amount: input?.amount,
      terms: async (m) => ({
        min: await this.minAmount(m),
        taxPercent: WITHDRAWAL_TAX_PERCENT,
      }),
      gate: async (m) => {
        if (!(await selfEmployedGate(m, owner.id)))
          throw rule(
            'O‘zini o‘zi band qilganlik maqomi tasdiqlanmagan — to‘lov qilinmaydi (T01:471)',
            WithdrawalRuleCode.NOT_SELF_EMPLOYED,
          );
      },
    });
  }

  /** Yangi so‘rov: egasi qulfi ostida — eng kam summa, egasiga xos shart, kuniga bitta, yechish mumkin bo‘lgan summa. */
  async request(input: NewWithdrawal): Promise<WithdrawalDto> {
    const { owner, amount } = input;
    if (
      typeof amount !== 'number' ||
      !Number.isSafeInteger(amount) ||
      amount < 1 ||
      amount > MAX_MONEY
    )
      throw new BadRequestException('amount: butun so‘m bo‘lishi kerak');
    const id = await this.db.transaction(async (m) => {
      await payoutLock(m, owner);
      const { min, taxPercent } = await input.terms(m);
      if (amount < min)
        throw rule(
          `Eng kam so‘rov — ${min} so‘m (so‘ralgani ${amount})`,
          WithdrawalRuleCode.BELOW_MIN,
        );
      await input.gate?.(m);
      const s = await this.snapshot(m, owner);
      if (s.todayRequested)
        throw rule(DAILY_LIMIT_MESSAGE, WithdrawalRuleCode.DAILY_LIMIT);
      if (amount > s.withdrawable)
        throw rule(
          `Yechish mumkin bo‘lgan summa ${s.withdrawable} so‘m — so‘ralgani ${amount}`,
          WithdrawalRuleCode.OVER_AVAILABLE,
        );
      const tax = withdrawalTax(amount, taxPercent);
      try {
        const [row] = (await m.query(
          `INSERT INTO finance.withdrawal_request
             (affiliate_id, amount, tax_amount, net_amount, required_approvals, request_day,
              owner_type, tax_percent, payee_name, payee_tin, requested_by, comment)
           VALUES ($1, $2, $3, $4, $5, ${TODAY}, $6, $7, $8, $9, $10, $11)
           RETURNING id::text`,
          [
            owner.id,
            amount,
            tax,
            amount - tax,
            amount > TWO_APPROVALS_ABOVE ? 2 : 1,
            owner.type,
            taxPercent,
            input.payee?.name ?? null,
            input.payee?.tin ?? null,
            input.requestedBy ?? null,
            input.comment ?? null,
          ],
        )) as Array<{ id: string }>;
        return row.id;
      } catch (err) {
        if ((err as { code?: string }).code === '23505')
          throw rule(DAILY_LIMIT_MESSAGE, WithdrawalRuleCode.DAILY_LIMIT);
        throw err;
      }
    });
    return this.get(this.db.manager, id);
  }

  async listMine(input: {
    affiliateId: string;
    query: WithdrawalQueryDto;
  }): Promise<WithdrawalPageDto> {
    return this.listFor(
      affiliateOwner(validId(input?.affiliateId, 'affiliateId')),
      input?.query,
    );
  }

  /** Egasining o‘z so‘rovlari (sotuvchi yoki operator kabineti). */
  async listFor(
    owner: PayoutOwner,
    query?: WithdrawalQueryDto,
  ): Promise<WithdrawalPageDto> {
    const page = await this.page(query ?? {}, [owner]);
    // ziddiyat matni — moliya uchun (BE-32)
    return {
      ...page,
      items: page.items.map((i) => ({ ...i, payoutConflict: null })),
    };
  }

  /** Moliya ro‘yxati (FE-20). */
  async adminList(input: {
    query: AdminWithdrawalQueryDto;
  }): Promise<WithdrawalPageDto> {
    const q = input?.query ?? {};
    if (
      q.ownerType !== undefined &&
      !Object.values(WithdrawalOwnerType).includes(q.ownerType)
    )
      throw new BadRequestException('ownerType noto‘g‘ri');
    const owners: Array<PayoutOwner | { type: WithdrawalOwnerType }> = [];
    if (q.ownerType) owners.push({ type: q.ownerType });
    if (q.affiliateId)
      owners.push(affiliateOwner(validId(q.affiliateId, 'affiliateId')));
    if (q.operatorId)
      owners.push({
        type: WithdrawalOwnerType.OPERATOR,
        id: validId(q.operatorId, 'operatorId'),
      });
    return this.page(q, owners);
  }

  /** `owners` — hammasi birga bajarilishi kerak bo‘lgan egasi filtrlari. */
  private async page(
    q: WithdrawalQueryDto,
    owners: Array<{ type: WithdrawalOwnerType; id?: string }>,
  ): Promise<WithdrawalPageDto> {
    if (
      q.status !== undefined &&
      !Object.values(WithdrawalStatus).includes(q.status)
    )
      throw new BadRequestException('status noto‘g‘ri');
    const page = Math.max(1, Math.trunc(Number(q.page)) || 1);
    const limit = Math.min(
      MAX_LIMIT,
      Math.max(1, Math.trunc(Number(q.limit)) || DEFAULT_LIMIT),
    );
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset))
      throw new BadRequestException('page juda katta');
    const params: unknown[] = [];
    const eq = (column: string, value: unknown) =>
      `${column} = $${params.push(value)}`;
    const conditions = owners.flatMap((o) => [
      eq('r.owner_type', o.type),
      ...(o.id ? [eq('r.affiliate_id', o.id)] : []),
    ]);
    if (q.status) conditions.push(eq('r.status', q.status));
    const where = conditions.join(' AND ') || 'true';
    const [{ total }] = (await this.db.query(
      `SELECT count(*)::int AS total FROM finance.withdrawal_request r WHERE ${where}`,
      params,
    )) as Array<{ total: number }>;
    const rows = (await this.db.query(
      `${SELECT} WHERE ${where} ORDER BY r.created_at DESC, r.id DESC LIMIT ${limit} OFFSET ${offset}`,
      params,
    )) as RequestRow[];
    return {
      items: await this.toDtos(this.db.manager, rows),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Tasdiq (MOL-5). 5 mln dan katta so‘rov ikki xil xodim tasdig‘idan keyin «Tasdiqlandi» bo‘ladi;
   * bir xodim ikkinchi marta tasdiqlay olmaydi (TC4). Pul shundan keyin o‘tkaziladi — maqom va ism shu yerda
   * tekshiriladi (BE-25 5-tur). BE-81: pul egasining o‘zi tasdiqlamaydi (roli moliyaga almashgan bo‘lishi mumkin).
   * Operator so‘rovida maqom yo‘q, to‘lov ma’lumoti so‘rovga muhrlangan; o‘zi yuborgan so‘rov faqat hozir ishlayotgan
   * operatorga tasdiqlanadi, operator o‘rniga ochilganini esa ochgan xodimdan boshqasi tasdiqlaydi.
   */
  async approve(input: {
    id: string;
    approverId: string;
    /** Sotuvchining hozirgi ism-familiyasi (identity). */
    currentFullName?: string;
    /** YaTT operator hozir ishlaydimi (identity). */
    payeeActive?: boolean;
  }): Promise<WithdrawalDto> {
    const id = validId(input?.id, 'id');
    const approverId = validId(input?.approverId, 'approverId');
    await this.db.transaction(async (m) => {
      const head = await this.head(m, id);
      await payoutLock(m, ownerOf(head));
      const row = await this.lockRow(m, id);
      if (row.status !== WithdrawalStatus.REQUESTED)
        throw state(`So‘rov ${row.status} holatida — tasdiqlab bo‘lmaydi`);
      if (row.affiliateId === approverId)
        throw state('Bu — o‘z pulingiz: so‘rovni boshqa xodim tasdiqlaydi');
      if (!isOperator(row))
        await assertPayable(m, row.affiliateId, input.currentFullName);
      else if (row.requestedBy === approverId)
        throw state(
          'Bu so‘rovni operator o‘rniga siz ochgansiz — boshqa xodim tasdiqlaydi',
        );
      else if (!row.requestedBy && !input.payeeActive)
        throw state(
          'Operatorning ish joyi yopilgan (tasdig‘i qaytarilgan yoki bloklangan) — so‘rovni rad eting; qoldiqni operator o‘rniga izoh bilan oching',
        );
      const inserted = (await m.query(
        `INSERT INTO finance.withdrawal_approval (request_id, approver_id) VALUES ($1, $2)
         ON CONFLICT DO NOTHING RETURNING request_id`,
        [id, approverId],
      )) as unknown[];
      if (!inserted.length)
        throw state(
          'Bu so‘rovni siz tasdiqlagansiz — ikkinchi tasdiqni boshqa xodim beradi',
        );
      const [{ n }] = (await m.query(
        `SELECT count(*)::int AS n FROM finance.withdrawal_approval WHERE request_id = $1`,
        [id],
      )) as Array<{ n: number }>;
      if (n >= row.requiredApprovals)
        await m.query(
          `UPDATE finance.withdrawal_request SET status = 'APPROVED', approved_at = now(), updated_at = now()
            WHERE id = $1`,
          [id],
        );
    });
    return this.get(this.db.manager, id);
  }

  /** Rad etish (sabab bilan). Ledgerga yozuv yo‘q — band summa bo‘shaydi. */
  async reject(input: {
    id: string;
    rejectedBy: string;
    reason: string;
  }): Promise<WithdrawalDto> {
    const id = validId(input?.id, 'id');
    const rejectedBy = validId(input?.rejectedBy, 'rejectedBy');
    const reason = String(input?.reason ?? '').trim();
    if (!reason || reason.length > 500)
      throw new BadRequestException('reason: 1–500 belgi');
    await this.db.transaction(async (m) => {
      const row = await this.lockRow(m, id);
      if (row.status === WithdrawalStatus.PAYING)
        throw state(
          'So‘rov kartaga yuborilgan — natija provayderdan keladi; tekshirib bo‘lgach «Natijani kiritish»',
        );
      if (!REJECTABLE.includes(row.status))
        throw state(`So‘rov ${row.status} holatida — rad etib bo‘lmaydi`);
      await m.query(
        `UPDATE finance.withdrawal_request
            SET status = 'REJECTED', reject_reason = $2, rejected_by = $3, rejected_at = now(), updated_at = now()
          WHERE id = $1`,
        [id, reason, rejectedBy],
      );
    });
    return this.get(this.db.manager, id);
  }

  /**
   * «To‘landi» (moliya kartaga qo‘lda o‘tkazdi). Faqat «Tasdiqlandi» dan (TC4); takror bosilsa — o‘sha natija.
   * Maqom va mavjud balans shu paytda qayta tekshiriladi (qaytarishdan keyin balans kamaygan bo‘lishi mumkin).
   */
  async markPaid(input: {
    id: string;
    paidBy: string;
  }): Promise<WithdrawalDto> {
    const id = validId(input?.id, 'id');
    const paidBy = validId(input?.paidBy, 'paidBy');
    await this.db.transaction(async (m) => {
      const head = await this.head(m, id);
      await payoutLock(m, ownerOf(head));
      const row = await this.lockRow(m, id);
      if (row.status === WithdrawalStatus.PAID) {
        // kartaga avtomatik to‘langanini qo‘lda ham o‘tkazib qo‘ymasin: jim 200 emas, aniq javob
        if (row.payoutMode === WithdrawalPayoutMode.CARD)
          throw state('So‘rov kartaga avtomatik to‘langan — qo‘lda o‘tkazmang');
        return; // takror bosildi
      }
      if (row.status === WithdrawalStatus.PAYING)
        throw state(
          'So‘rov kartaga yuborilgan — natija provayderdan keladi; tekshirib bo‘lgach «Natijani kiritish»',
        );
      if (row.status !== WithdrawalStatus.APPROVED)
        throw state(
          `So‘rov ${row.status} holatida — «To‘landi» faqat tasdiqlangandan keyin`,
        );
      const [{ n }] = (await m.query(
        `SELECT count(*)::int AS n FROM finance.withdrawal_approval WHERE request_id = $1`,
        [id],
      )) as Array<{ n: number }>;
      if (n < row.requiredApprovals)
        throw state(`Tasdiqlar yetmaydi: ${n}/${row.requiredApprovals}`);
      if (!isOperator(row) && !(await selfEmployedGate(m, row.affiliateId)))
        throw rule(
          'O‘zini o‘zi band qilganlik maqomi tasdiqlanmagan — to‘lov qilinmaydi (T01:471)',
        );
      if (
        !isOperator(row) &&
        (await this.autoPayoutAffiliates(m, [row.affiliateId])).has(
          row.affiliateId,
        )
      )
        throw state(
          'So‘rov kartaga avtomatik yuboriladi — qo‘lda «To‘landi» yo‘q (sotuvchi kartani o‘chirsa — qo‘lda)',
        );
      const amount = moneyFromDb(row.amount);
      const spendable = await this.spendable(m, ownerOf(row), id);
      if (spendable < amount)
        throw state(
          `Mavjud balans yetmaydi: ${spendable} so‘m (kartaga yuborilayotganlardan keyin), so‘rov ${amount} — rad eting yoki kuting`,
        );
      await this.writePaid(m, row, paidBy, WithdrawalPayoutMode.MANUAL);
    });
    return this.get(this.db.manager, id);
  }

  /**
   * «To‘landi» jurnali va holati (qo‘lda — `markPaid`; kartaga — BE-32 `PayoutService`). Chaqiruvchi so‘rov qatorini va
   * sotuvchi qulfini allaqachon olgan. Kartaga yuborilganda balans yuborishdan oldin tekshirilgan — pul ketgan, shuning
   * uchun bu yerda qayta rad etilmaydi.
   *
   * BE-68: sotuvchiga «Pul o‘tkazildi» hodisasi (`finance.withdrawal.paid`, BE-24) shu tranzaksiyada outboxga — ikkala
   * yo‘lda ham (ilgari qo‘lda yo‘lda gateway commitdan keyin yuborardi); rollback bo‘lsa hodisa ham yo‘q.
   */
  async writePaid(
    m: EntityManager,
    row: Pick<
      RequestRow,
      'id' | 'ownerType' | 'affiliateId' | 'amount' | 'taxAmount' | 'netAmount'
    >,
    paidBy: string,
    mode: WithdrawalPayoutMode,
    accountsLocked = false,
  ): Promise<void> {
    const id = row.id;
    const amount = moneyFromDb(row.amount);
    const tax = moneyFromDb(row.taxAmount);
    const net = moneyFromDb(row.netAmount);
    if (!accountsLocked)
      await this.ledger.lockAccounts(m, [
        await this.ledger.accountId(m, row.ownerType, row.affiliateId),
        await this.ledger.accountId(m, 'TAX', ''),
        await this.ledger.accountId(m, 'COD_CLEARING', ''),
      ]);
    const reference = `withdrawal:${id}`;
    const lines: Line[] = [
      {
        account: row.ownerType,
        ownerId: row.affiliateId,
        lineKind: 'WITHDRAWAL',
        itemSeq: 0,
        productId: null,
        amount: -amount,
      },
      {
        account: 'TAX',
        ownerId: '',
        lineKind: 'WITHDRAWAL_TAX',
        itemSeq: 0,
        productId: null,
        amount: tax,
      },
      {
        account: 'COD_CLEARING',
        ownerId: '',
        lineKind: 'WITHDRAWAL_NET',
        itemSeq: 0,
        productId: null,
        amount: net,
      },
    ].filter((l) => l.amount !== 0) as Line[];
    const journalId = await this.ledger.writeJournal(
      m,
      {
        kind: 'WITHDRAWAL_PAID',
        referenceId: reference,
        orderId: null,
        affiliateId: isOperator(row) ? null : row.affiliateId,
        eventId: reference,
        occurredAt: new Date().toISOString(),
        gross: amount,
      },
      lines,
      'AVAILABLE',
    );
    if (!journalId)
      throw new Error(
        `withdrawal ${id}: jurnal allaqachon bor, holat PAID emas`,
      );
    await m.query(
      `UPDATE finance.withdrawal_request
            SET status = 'PAID', paid_by = $2, paid_at = now(), journal_id = $3, payout_mode = $4, updated_at = now()
          WHERE id = $1`,
      [id, paidBy, journalId, mode],
    );
    const event: WithdrawalPaidEvent = {
      withdrawalId: id,
      ownerType: row.ownerType,
      affiliateId: row.affiliateId,
      amount,
      tax,
      net,
    };
    await recordOutboxEvent(m, 'finance', {
      aggregateType: 'withdrawal_request',
      aggregateId: id,
      eventType: WITHDRAWAL_PAID_EVENT,
      payload: event,
    });
  }

  /** Bitta so‘rov (gateway tasdiqdan oldin sotuvchini biladi). */
  async one(input: { id: string }): Promise<WithdrawalDto> {
    return this.get(this.db.manager, validId(input?.id, 'id'));
  }

  async head(
    m: EntityManager,
    id: string,
  ): Promise<Pick<RequestRow, 'ownerType' | 'affiliateId'>> {
    const [head] = (await m.query(
      `SELECT owner_type AS "ownerType", affiliate_id AS "affiliateId" FROM finance.withdrawal_request WHERE id = $1`,
      [id],
    )) as Array<Pick<RequestRow, 'ownerType' | 'affiliateId'>>;
    if (!head) throw new NotFoundException('So‘rov topilmadi');
    return head;
  }

  async lockRow(m: EntityManager, id: string): Promise<RequestRow> {
    const [row] = (await m.query(`${SELECT} WHERE r.id = $1 FOR UPDATE`, [
      id,
    ])) as RequestRow[];
    if (!row) throw new NotFoundException('So‘rov topilmadi');
    return row;
  }

  async get(m: EntityManager, id: string): Promise<WithdrawalDto> {
    const [row] = (await m.query(`${SELECT} WHERE r.id = $1`, [
      id,
    ])) as RequestRow[];
    if (!row) throw new NotFoundException('So‘rov topilmadi');
    return (await this.toDtos(m, [row]))[0];
  }

  private async toDtos(
    m: EntityManager,
    rows: RequestRow[],
  ): Promise<WithdrawalDto[]> {
    if (!rows.length) return [];
    const approvals = (await m.query(
      `SELECT request_id::text AS "requestId", approver_id AS "approvedBy", created_at AS "approvedAt"
         FROM finance.withdrawal_approval WHERE request_id = ANY($1::bigint[])
        ORDER BY created_at, approver_id`,
      [rows.map((r) => r.id)],
    )) as Array<{ requestId: string; approvedBy: string; approvedAt: Date }>;
    const auto = await this.autoPayoutAffiliates(m, [
      ...new Set(
        rows
          .filter(
            (r) => r.status === WithdrawalStatus.APPROVED && !isOperator(r),
          )
          .map((r) => r.affiliateId),
      ),
    ]);
    return rows.map((r) => ({
      id: r.id,
      ownerType: r.ownerType,
      affiliateId: r.affiliateId,
      amount: moneyFromDb(r.amount),
      taxPercent: r.taxPercent,
      taxAmount: moneyFromDb(r.taxAmount),
      netAmount: moneyFromDb(r.netAmount),
      status: r.status,
      requiredApprovals: r.requiredApprovals,
      approvals: approvals
        .filter((a) => a.requestId === r.id)
        .map((a) => ({ approvedBy: a.approvedBy, approvedAt: a.approvedAt })),
      rejectReason: r.rejectReason,
      rejectedAt: r.rejectedAt ?? null,
      rejectedBy: r.rejectedBy ?? null,
      createdAt: r.createdAt,
      paidAt: r.paidAt,
      paidBy: r.paidBy,
      payoutMode: r.payoutMode ?? null,
      cardMask: r.cardMask ?? null,
      payoutSentAt: r.payoutSentAt ?? null,
      failReason: r.failReason ?? null,
      failedAt: r.failedAt ?? null,
      autoPayout:
        r.status === WithdrawalStatus.APPROVED &&
        !isOperator(r) &&
        auto.has(r.affiliateId),
      payoutConflict: r.payoutConflict ?? null,
      payeeName: r.payeeName ?? null,
      payeeTin: r.payeeTin ?? null,
      requestedBy: r.requestedBy ?? null,
      comment: r.comment ?? null,
    }));
  }
}
