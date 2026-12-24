import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  AdminEarlyPaymentQueryDto,
  EarlyPaymentDto,
  earlyPaymentFee,
  earlyPaymentNumber,
  EarlyPaymentPageDto,
  EarlyPaymentQueryDto,
  EarlyPaymentRuleCode,
  EarlyPaymentStatus,
  EarlyPaymentTermsDto,
  ErrorCode,
  FinanceSettingKey,
  MAX_MONEY,
  moneyFromDb,
  settlementNumber,
  WholesalerEarlyPaymentsDto,
} from '@app/common';
import { disputedAmount, wholesalerPosition } from './early-payment.sql';
import { Line, LedgerService } from './ledger.service';
import {
  contractBasis,
  SettlementFile,
  SettlementService,
} from './settlement.service';
import { TWO_APPROVALS_ABOVE } from './withdrawal.service';

const ID = /^[1-9]\d{0,18}$/;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

interface Row {
  id: string;
  wholesalerId: string;
  amount: string;
  feePercent: number;
  feeAmount: string;
  netAmount: string;
  status: EarlyPaymentStatus;
  requiredApprovals: number;
  requestedBy: string;
  createdAt: Date;
  exportedAt: Date | null;
  exportedBy: string | null;
  paidAt: Date | null;
  paidBy: string | null;
  closedAt: Date | null;
  closedBy: string | null;
  rejectReason: string | null;
  settlementId: string | null;
}

const SELECT = `SELECT r.id::text, r.wholesaler_id AS "wholesalerId", r.amount::text, r.fee_percent AS "feePercent",
       r.fee_amount::text AS "feeAmount", r.net_amount::text AS "netAmount", r.status,
       r.required_approvals AS "requiredApprovals", r.requested_by AS "requestedBy", r.created_at AS "createdAt",
       r.exported_at AS "exportedAt", r.exported_by AS "exportedBy", r.paid_at AS "paidAt", r.paid_by AS "paidBy", r.closed_at AS "closedAt",
       r.closed_by AS "closedBy", r.reject_reason AS "rejectReason", r.settlement_id::text AS "settlementId"
  FROM finance.early_payment r`;

const rule = (errorCode: EarlyPaymentRuleCode, message: string) =>
  new BadRequestException({ message, errorCode });
const state = (message: string) =>
  new ConflictException({ message, errorCode: ErrorCode.INVALID_STATE });

function validId(value: unknown, field = 'id'): string {
  const s = String(value ?? '');
  if (!ID.test(s)) throw new BadRequestException(`${field} noto‘g‘ri`);
  return s;
}

/**
 * BE-120 (TZ 6.8 MOL-10): optovikka erta to‘lov (faktoring) — haftalik aktdan oldin, foiz evaziga.
 * - Asos — `AVAILABLE`: Elchi puli kelgan, haftalik aktda hali to‘lanmagan tovar puli [taklif]. HOLD kirmaydi.
 * - Foiz va limit — `finance.setting`; biri kiritilmagan yoki 0 — o‘chiq. Foiz so‘rovga muhrlanadi, keyin o‘zgarmaydi.
 * - So‘raldi va Tasdiqlandi ledgerga yozilmaydi, faqat mavjud summani band qiladi; rad va bekor qilish bo‘shatadi.
 * - Pul majburiyati bank faylidan (`EXPORTED`) boshlanadi: haftalik akt (`SettlementService.freeze`) shu ondan ayiradi.
 *   Haftalik fayl oldin olinib, pul o‘sha yerda ketgan bo‘lsa, erta to‘lov fayli 409 — bir pul ikki yo‘ldan chiqmaydi.
 * - «To‘landi» — bitta `EARLY_PAYMENT` jurnali: WHOLESALER −so‘ralgan, COD_CLEARING +o‘tkazilgan, PLATFORM_SERVICE +foiz.
 * - Tasdiq (BE-23 qoidasi): optovikning ochiq erta to‘lovlari shu so‘rov bilan 5 mln dan oshsa — ikki xil xodim. Pul
 *   yechishda kuniga bitta so‘rov, bu yerda bunday cheklov yo‘q — shuning uchun jami bo‘yicha.
 * Qulf tartibi: optovik hisobi (2301) → so‘rov qatori; haftalik akt ham shu tartibda.
 */
@Injectable()
export class EarlyPaymentService {
  constructor(
    private readonly db: DataSource,
    private readonly ledger: LedgerService,
    private readonly settlements: SettlementService,
  ) {}

  // ---------------------------------------------------------------- optovik

  /** Kabinet: shartlar (foiz, limit, mavjud summa) va o‘z so‘rovlari — bitta snapshotda. */
  async mine(input: {
    wholesalerId: string;
    query?: EarlyPaymentQueryDto;
  }): Promise<WholesalerEarlyPaymentsDto> {
    const wholesalerId = validId(input?.wholesalerId, 'wholesalerId');
    return this.db.transaction('REPEATABLE READ', async (m) => {
      const [account] = (await m.query(
        `SELECT id::text FROM finance.account WHERE type = 'WHOLESALER' AND owner_id = $1`,
        [wholesalerId],
      )) as Array<{ id: string }>;
      const page = await this.page(m, input.query ?? {}, wholesalerId);
      return {
        terms: await this.terms(m, wholesalerId, account?.id ?? null),
        ...page,
        items: page.items.map(forWholesaler),
      };
    });
  }

  async create(input: {
    wholesalerId: string;
    userId: string;
    amount: number;
  }): Promise<EarlyPaymentDto> {
    const wholesalerId = validId(input?.wholesalerId, 'wholesalerId');
    const userId = validId(input?.userId, 'userId');
    const amount = input?.amount;
    if (
      typeof amount !== 'number' ||
      !Number.isSafeInteger(amount) ||
      amount < 1 ||
      amount > MAX_MONEY
    )
      throw new BadRequestException('amount: butun so‘m bo‘lishi kerak');
    return this.db.transaction(async (m) => {
      const accountId = await this.lockWholesaler(m, wholesalerId);
      const t = await this.terms(m, wholesalerId, accountId);
      if (!t.enabled)
        throw rule(
          EarlyPaymentRuleCode.DISABLED,
          'Erta to‘lov hozircha yoqilmagan',
        );
      if (t.blockReason === EarlyPaymentRuleCode.REQUEST_OPEN)
        throw rule(
          EarlyPaymentRuleCode.REQUEST_OPEN,
          'Oldingi so‘rovingiz moliyada ko‘rib chiqilmoqda',
        );
      const limitLeft = Math.max(0, t.limit! - t.limitUsed);
      if (amount > limitLeft)
        throw rule(
          EarlyPaymentRuleCode.OVER_LIMIT,
          `Limitdan ortiq: hozir ${limitLeft} so‘mgacha mumkin (limit ${t.limit}, band ${t.limitUsed})`,
        );
      if (amount > t.available)
        throw rule(
          EarlyPaymentRuleCode.OVER_AVAILABLE,
          `Mavjud summa ${t.available} so‘m — so‘ralgani ${amount}`,
        );
      const fee = earlyPaymentFee(amount, t.feePercent!);
      if (fee >= amount)
        throw rule(
          EarlyPaymentRuleCode.TOO_SMALL,
          'Summa juda kichik: foizdan keyin pul qolmaydi',
        );
      const [row] = (await m.query(
        `INSERT INTO finance.early_payment
           (wholesaler_id, amount, fee_percent, fee_amount, net_amount, required_approvals, requested_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id::text`,
        [
          wholesalerId,
          amount,
          t.feePercent,
          fee,
          amount - fee,
          // bo‘lib so‘rash ikkinchi tasdiqni aylanib o‘tmasin: ochiq erta to‘lovlar bilan birga
          t.limitUsed + amount > TWO_APPROVALS_ABOVE ? 2 : 1,
          userId,
        ],
      )) as Array<{ id: string }>;
      return forWholesaler(await this.one(m, row.id));
    });
  }

  /** Optovik o‘z so‘rovini tasdiqlanguncha bekor qiladi; takror — o‘sha natija. Begona so‘rov — 404. */
  async cancel(input: {
    id: string;
    wholesalerId: string;
    userId: string;
  }): Promise<EarlyPaymentDto> {
    const wholesalerId = validId(input?.wholesalerId, 'wholesalerId');
    const userId = validId(input?.userId, 'userId');
    return this.change(
      input?.id,
      async (m, row) => {
        if (row.status === EarlyPaymentStatus.CANCELLED) return;
        if (row.status !== EarlyPaymentStatus.REQUESTED)
          throw state(
            `So‘rov ${row.status} holatida — bekor qilib bo‘lmaydi; tasdiqlangan bo‘lsa moliyaga murojaat qiling`,
          );
        await this.close(m, row.id, EarlyPaymentStatus.CANCELLED, userId, null);
      },
      wholesalerId,
    ).then(forWholesaler);
  }

  // ----------------------------------------------------------------- moliya

  async list(input: {
    query?: AdminEarlyPaymentQueryDto;
  }): Promise<EarlyPaymentPageDto> {
    const q = input?.query ?? {};
    return this.page(
      this.db.manager,
      q,
      q.wholesalerId === undefined
        ? null
        : validId(q.wholesalerId, 'wholesalerId'),
    );
  }

  async get(input: { id: string }): Promise<EarlyPaymentDto> {
    return this.one(this.db.manager, validId(input?.id));
  }

  /** Tasdiq: `required_approvals` ta xil xodim; so‘ragan odam o‘zi tasdiqlamaydi. Summa qayta tekshiriladi. */
  approve(input: { id: string; approverId: string }): Promise<EarlyPaymentDto> {
    const approverId = validId(input?.approverId, 'approverId');
    return this.change(input?.id, async (m, row, accountId) => {
      if (row.status !== EarlyPaymentStatus.REQUESTED)
        throw state(`So‘rov ${row.status} holatida — tasdiqlab bo‘lmaydi`);
      if (row.requestedBy === approverId)
        throw new ForbiddenException(
          'O‘z so‘rovingizni tasdiqlay olmaysiz — boshqa xodim tasdiqlaydi',
        );
      const { approved } = await this.reserved(m, row.wholesalerId);
      await this.assertCovered(m, row, accountId, approved);
      const inserted = (await m.query(
        `INSERT INTO finance.early_payment_approval (request_id, approver_id) VALUES ($1, $2)
         ON CONFLICT DO NOTHING RETURNING request_id`,
        [row.id, approverId],
      )) as unknown[];
      if (!inserted.length)
        throw state(
          'Bu so‘rovni siz tasdiqlagansiz — ikkinchi tasdiqni boshqa xodim beradi',
        );
      await m.query(
        `UPDATE finance.early_payment SET status = 'APPROVED', updated_at = now()
          WHERE id = $1 AND required_approvals <=
            (SELECT count(*) FROM finance.early_payment_approval WHERE request_id = $1)`,
        [row.id],
      );
    });
  }

  /** Rad etish: bank fayli olinmaguncha. Ledgerga yozuv yo‘q — band summa bo‘shaydi. */
  reject(input: {
    id: string;
    rejectedBy: string;
    reason: string;
  }): Promise<EarlyPaymentDto> {
    const rejectedBy = validId(input?.rejectedBy, 'rejectedBy');
    const reason = String(input?.reason ?? '').trim();
    if (reason.length < 3 || reason.length > 500)
      throw new BadRequestException('reason: 3–500 belgi');
    return this.change(input?.id, async (m, row) => {
      if (
        row.status !== EarlyPaymentStatus.REQUESTED &&
        row.status !== EarlyPaymentStatus.APPROVED
      )
        throw state(`So‘rov ${row.status} holatida — rad etib bo‘lmaydi`);
      await this.close(
        m,
        row.id,
        EarlyPaymentStatus.REJECTED,
        rejectedBy,
        reason,
      );
    });
  }

  /**
   * Bank fayli (BE-33 formati): bitta so‘rov — bitta to‘lov topshiriqnomasi, hujjat raqami o‘zgarmaydi. Birinchi yuklash
   * so‘rovni `EXPORTED` qiladi; qayta yuklash — o‘sha raqam va summa (bank takrorni raqamidan taniydi). «To‘landi» dan
   * keyin fayl berilmaydi. Rekvizit yetishmasa — 409, holat o‘zgarmaydi.
   */
  async bankFile(input: {
    id: string;
    exportedBy: string;
  }): Promise<SettlementFile> {
    const exportedBy = validId(input?.exportedBy, 'exportedBy');
    const payer = await this.settlements.bankPayer();
    const head = await this.get(input);
    const payees = await this.settlements.payees([head.wholesalerId]);
    const p = await this.change(head.id, async (m, row, accountId) => {
      if (row.status === EarlyPaymentStatus.EXPORTED) return;
      if (row.status !== EarlyPaymentStatus.APPROVED)
        throw state(
          `So‘rov ${row.status} holatida — bank fayli faqat tasdiqlangan so‘rovga`,
        );
      // boshqa tasdiqlanganlar hisobga olinmaydi: birinchi yuklangani oladi, yetmagani 409
      await this.assertCovered(m, row, accountId, 0);
      await m.query(
        `UPDATE finance.early_payment SET status = 'EXPORTED', exported_at = now(), exported_by = $2, updated_at = now()
          WHERE id = $1`,
        [row.id, exportedBy],
      );
    });
    const file = this.settlements.bankDocument(payer, payees, [
      {
        number: p.number,
        wholesalerId: p.wholesalerId,
        amount: p.netAmount,
        purpose: `${contractBasis(payees.get(p.wholesalerId)!)}sotilgan tovarlar uchun erta to‘lov, so‘rov ${p.number}, foiz ${p.feeAmount} so‘m ushlangan`,
      },
    ]);
    return { ...file, fileName: `bank-topshiriqnoma_${p.number}.csv` };
  }

  /** «To‘landi»: moliya bankda o‘tkazdi. Faqat bank faylidan keyin; takror — o‘sha natija. */
  markPaid(input: { id: string; paidBy: string }): Promise<EarlyPaymentDto> {
    const paidBy = validId(input?.paidBy, 'paidBy');
    return this.change(
      input?.id,
      async (m, row) => {
        if (row.status === EarlyPaymentStatus.PAID) return;
        if (row.status !== EarlyPaymentStatus.EXPORTED)
          throw state(
            `So‘rov ${row.status} holatida — «To‘landi» faqat bank faylidan keyin`,
          );
        const reference = `early-payment:${row.id}`;
        const line = (
          account: Line['account'],
          lineKind: Line['lineKind'],
          amount: number,
        ): Line => ({
          account,
          ownerId: account === 'WHOLESALER' ? row.wholesalerId : '',
          lineKind,
          itemSeq: 0,
          productId: null,
          amount,
        });
        const amount = moneyFromDb(row.amount);
        const journalId = await this.ledger.writeJournal(
          m,
          {
            kind: 'EARLY_PAYMENT',
            referenceId: reference,
            orderId: null,
            eventId: reference,
            occurredAt: new Date().toISOString(),
            gross: amount,
          },
          [
            line('WHOLESALER', 'EARLY_PAYMENT', -amount),
            line('COD_CLEARING', 'EARLY_PAYMENT', moneyFromDb(row.netAmount)),
            line(
              'PLATFORM_SERVICE',
              'EARLY_PAYMENT_FEE',
              moneyFromDb(row.feeAmount),
            ),
          ],
          'AVAILABLE',
        );
        if (!journalId)
          throw new Error(
            `early-payment ${row.id}: jurnal allaqachon bor, holat PAID emas`,
          );
        await m.query(
          `UPDATE finance.early_payment
              SET status = 'PAID', paid_by = $2, paid_at = now(), journal_id = $3, updated_at = now()
            WHERE id = $1`,
          [row.id, paidBy, journalId],
        );
      },
      null,
      // jurnal qulflaydigan hisoblarning hammasi birdan — tartib buzilmasin
      ['COD_CLEARING', 'PLATFORM_SERVICE'],
    );
  }

  // ------------------------------------------------------------------ ichki

  /**
   * Shartlar: foiz va limit — hozir amaldagi sozlama. Limit bandi — ochiq so‘rovlar, aktda hali ayirilmagan erta
   * to‘lovlar va yopilmagan qarz [taklif]; hali aktga kirmagan saqlash haqi kirmaydi.
   */
  private async terms(
    m: EntityManager,
    wholesalerId: string,
    accountId: string | null,
  ): Promise<EarlyPaymentTermsDto> {
    const settings = (await m.query(
      `SELECT DISTINCT ON (key) key, value::text AS value FROM finance.setting
        WHERE key = ANY($1) AND effective_from <= clock_timestamp()
        ORDER BY key, effective_from DESC`,
      [
        [
          FinanceSettingKey.EARLY_PAYMENT_FEE_PERCENT,
          FinanceSettingKey.EARLY_PAYMENT_LIMIT,
        ],
      ],
    )) as Array<{ key: string; value: string }>;
    const setting = (key: FinanceSettingKey) => {
      const row = settings.find((s) => s.key === String(key));
      return row ? moneyFromDb(row.value) : null;
    };
    const feePercent = setting(FinanceSettingKey.EARLY_PAYMENT_FEE_PERCENT);
    const limit = setting(FinanceSettingKey.EARLY_PAYMENT_LIMIT);
    const enabled = !!feePercent && !!limit;

    const reserved = await this.reserved(m, wholesalerId);
    const open = reserved.requested + reserved.approved;
    let available = 0;
    let limitUsed = open;
    if (accountId) {
      const p = await wholesalerPosition(m, {
        accountId,
        wholesalerId,
        actId: null,
      });
      const disputed = await disputedAmount(m, accountId);
      available = Math.max(0, p.free - disputed - open);
      limitUsed += Math.max(0, p.unpaid - (p.free + p.storageDeferred));
    }
    const maxAmount =
      enabled && !reserved.requested
        ? Math.max(0, Math.min(available, limit - limitUsed))
        : 0;
    const blockReason = !enabled
      ? EarlyPaymentRuleCode.DISABLED
      : reserved.requested
        ? EarlyPaymentRuleCode.REQUEST_OPEN
        : limit <= limitUsed
          ? EarlyPaymentRuleCode.OVER_LIMIT
          : available === 0
            ? EarlyPaymentRuleCode.OVER_AVAILABLE
            : null;
    return {
      enabled,
      feePercent,
      limit,
      limitUsed,
      available,
      maxAmount,
      blockReason,
    };
  }

  /** Band summa — ledgerga ham, bank fayliga ham yozilmagan so‘rovlar. */
  private async reserved(
    m: EntityManager,
    wholesalerId: string,
  ): Promise<{ requested: number; approved: number }> {
    const [row] = (await m.query(
      `SELECT COALESCE(SUM(amount) FILTER (WHERE status = 'REQUESTED'), 0)::text AS requested,
              COALESCE(SUM(amount) FILTER (WHERE status = 'APPROVED'), 0)::text AS approved
         FROM finance.early_payment WHERE wholesaler_id = $1 AND status IN ('REQUESTED','APPROVED')`,
      [wholesalerId],
    )) as Array<{ requested: string; approved: string }>;
    return {
      requested: moneyFromDb(row.requested),
      approved: moneyFromDb(row.approved),
    };
  }

  /** So‘rov paytidan beri tovar qaytgan yoki haftalik akt to‘langan bo‘lishi mumkin: summa hali qoplanadimi. */
  private async assertCovered(
    m: EntityManager,
    row: Row,
    accountId: string,
    others: number,
  ): Promise<void> {
    const { free } = await wholesalerPosition(m, {
      accountId,
      wholesalerId: row.wholesalerId,
      actId: null,
    });
    const available = Math.max(
      0,
      free - (await disputedAmount(m, accountId)) - others,
    );
    if (available < moneyFromDb(row.amount))
      throw state(
        `Mavjud summa yetmaydi: ${available} so‘m, so‘rov ${row.amount} — rad eting (tovar qaytgan yoki haftalik aktda to‘langan)`,
      );
  }

  private close(
    m: EntityManager,
    id: string,
    status: EarlyPaymentStatus.CANCELLED | EarlyPaymentStatus.REJECTED,
    by: string,
    reason: string | null,
  ): Promise<unknown> {
    return m.query(
      `UPDATE finance.early_payment
          SET status = $2, closed_by = $3, closed_at = now(), reject_reason = $4, updated_at = now()
        WHERE id = $1`,
      [id, status, by, reason],
    );
  }

  private async lockWholesaler(
    m: EntityManager,
    wholesalerId: string,
    system: Array<'COD_CLEARING' | 'PLATFORM_SERVICE'> = [],
  ): Promise<string> {
    const accountId = await this.ledger.accountId(
      m,
      'WHOLESALER',
      wholesalerId,
    );
    const ids = [accountId];
    for (const type of system)
      ids.push(await this.ledger.accountId(m, type, ''));
    await this.ledger.lockAccounts(m, ids);
    return accountId;
  }

  /** So‘rovni o‘zgartirish: optovik hisobi va so‘rov qatori qulflangan. `ownerId` — faqat shu optovikniki (aks holda 404). */
  private change(
    rawId: unknown,
    work: (m: EntityManager, row: Row, accountId: string) => Promise<void>,
    ownerId: string | null = null,
    system: Array<'COD_CLEARING' | 'PLATFORM_SERVICE'> = [],
  ): Promise<EarlyPaymentDto> {
    const id = validId(rawId);
    return this.db.transaction(async (m) => {
      const [head] = (await m.query(
        `SELECT wholesaler_id AS "wholesalerId" FROM finance.early_payment WHERE id = $1`,
        [id],
      )) as Array<{ wholesalerId: string }>;
      if (!head || (ownerId !== null && head.wholesalerId !== ownerId))
        throw new NotFoundException('So‘rov topilmadi');
      const accountId = await this.lockWholesaler(m, head.wholesalerId, system);
      const [row] = (await m.query(`${SELECT} WHERE r.id = $1 FOR UPDATE`, [
        id,
      ])) as Row[];
      await work(m, row, accountId);
      return this.one(m, id);
    });
  }

  private async one(m: EntityManager, id: string): Promise<EarlyPaymentDto> {
    const [row] = (await m.query(`${SELECT} WHERE r.id = $1`, [id])) as Row[];
    if (!row) throw new NotFoundException('So‘rov topilmadi');
    return (await this.toDtos(m, [row]))[0];
  }

  private async page(
    m: EntityManager,
    q: EarlyPaymentQueryDto,
    wholesalerId: string | null,
  ): Promise<EarlyPaymentPageDto> {
    if (
      q.status !== undefined &&
      !Object.values(EarlyPaymentStatus).includes(q.status)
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
    const where = `($1::text IS NULL OR r.wholesaler_id = $1) AND ($2::text IS NULL OR r.status = $2)`;
    const params = [wholesalerId, q.status ?? null];
    const [{ total }] = (await m.query(
      `SELECT count(*)::int AS total FROM finance.early_payment r WHERE ${where}`,
      params,
    )) as Array<{ total: number }>;
    const rows = (await m.query(
      `${SELECT} WHERE ${where} ORDER BY r.created_at DESC, r.id DESC LIMIT $3 OFFSET $4`,
      [...params, limit, offset],
    )) as Row[];
    return {
      items: await this.toDtos(m, rows),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  private async toDtos(
    m: EntityManager,
    rows: Row[],
  ): Promise<EarlyPaymentDto[]> {
    if (!rows.length) return [];
    const approvals = (await m.query(
      `SELECT request_id::text AS "requestId", approver_id AS "approvedBy", created_at AS "approvedAt"
         FROM finance.early_payment_approval WHERE request_id = ANY($1::bigint[])
        ORDER BY created_at, approver_id`,
      [rows.map((r) => r.id)],
    )) as Array<{ requestId: string; approvedBy: string; approvedAt: Date }>;
    return rows.map((r) => ({
      id: r.id,
      number: earlyPaymentNumber(r.id),
      wholesalerId: r.wholesalerId,
      amount: moneyFromDb(r.amount),
      feePercent: r.feePercent,
      feeAmount: moneyFromDb(r.feeAmount),
      netAmount: moneyFromDb(r.netAmount),
      status: r.status,
      requiredApprovals: r.requiredApprovals,
      approvals: approvals
        .filter((a) => a.requestId === r.id)
        .map(({ approvedBy, approvedAt }) => ({ approvedBy, approvedAt })),
      createdAt: r.createdAt,
      exportedAt: r.exportedAt,
      exportedBy: r.exportedBy,
      paidAt: r.paidAt,
      paidBy: r.paidBy,
      closedAt: r.closedAt,
      closedBy: r.closedBy,
      rejectReason: r.rejectReason,
      settlement: r.settlementId
        ? { id: r.settlementId, number: settlementNumber(r.settlementId) }
        : null,
    }));
  }
}

/** Optovikka platforma xodimlarining ichki ID lari ko‘rsatilmaydi. */
const forWholesaler = (p: EarlyPaymentDto): EarlyPaymentDto => ({
  ...p,
  approvals: [],
  exportedBy: null,
  paidBy: null,
  closedBy: null,
});
