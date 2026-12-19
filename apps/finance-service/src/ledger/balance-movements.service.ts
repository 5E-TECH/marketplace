import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  BalanceMovementKind,
  BalanceMovementState,
  BalanceMovementStateFilter,
  balanceMovementPaging,
  FinanceBalanceMovementRow,
  FinanceBalanceMovementsQuery,
  FinanceBalanceMovementsResult,
  moneyFromDb,
} from '@app/common';
import { validId } from './payout-gate';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Sotuvchi hisobining harakat qatorlari (split.ts, withdrawal.service.ts) — `idx_finance_entry_affiliate_movement`. */
const MOVEMENT_LINES = `('AFFILIATE_FEE', 'AFFILIATE_MARKUP', 'WITHDRAWAL')`;
/** Pul yechish jurnali `reference_id` si: `withdrawal:<so‘rov ID>` (withdrawal.service.ts `writePaid`). */
const WITHDRAWAL_REF = `^withdrawal:[0-9]{1,19}$`;
/** Yozuvlar holati jurnal bo‘yicha (bir jurnaldagi sotuvchi yozuvlari bir xil holatda; aralash bo‘lsa — HOLD ustun). */
const ENTRY_STATE = `CASE WHEN bool_or(e.state = 'HOLD') THEN 'HOLD'
                          WHEN bool_or(e.state = 'AVAILABLE') THEN 'AVAILABLE' ELSE 'REVERSED' END`;

function validDay(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  const s = String(value);
  const d = new Date(`${s}T00:00:00Z`);
  if (
    !DAY.test(s) ||
    Number.isNaN(d.getTime()) ||
    d.toISOString().slice(0, 10) !== s
  )
    throw new BadRequestException(`${field}: YYYY-MM-DD sana kerak`);
  return s;
}

interface KeyRow {
  id: string;
  total: number;
}

interface DetailRow {
  id: string;
  kind: 'ORDER_DELIVERED' | 'ORDER_REVERSAL' | 'WITHDRAWAL_PAID';
  at: Date;
  leadId: string | null;
  streamId: string | null;
  gross: string;
  originalAt: Date | null;
  state: 'HOLD' | 'AVAILABLE' | 'REVERSED';
  total: string;
  fee: string | null;
  markup: string | null;
  releasedAt: Date | null;
  productId: string | null;
  itemCount: number;
  markupAll: string | null;
  productName: string | null;
  holdStatus: 'HELD' | 'RELEASED' | 'CANCELLED' | null;
  holdReason: string | null;
  withdrawalId: string | null;
  cardMask: string | null;
  taxAmount: string | null;
  netAmount: string | null;
}

/**
 * BE-25 / FE-07 §2: sotuvchi «Balans harakatlari» — ledgerdagi sotuvchi (AFFILIATE) hisobi yozuvlari jurnal bo‘yicha,
 * yangisi birinchi (`at` = jurnal vaqti: yetkazildi, qaytarildi, to‘landi). Faqat o‘z hisobi — boshqa sotuvchi
 * yozuvlari umuman o‘qilmaydi.
 *
 * Ikki so‘rov, N+1 yo‘q: (1) kalitlar — hisob yozuvlari `idx_finance_entry_affiliate_movement` dan jurnal bo‘yicha
 * yig‘iladi (index-only), jurnal (PK) va `fee_hold` (PK) bilan holat, sahifa va kun filtri, soni (`count(*) OVER ()`)
 * va sahifa; (2) faqat sahifadagi (≤100) jurnallar tafsiloti: summalar, ustama hisobi, asl yozuv, buyurtma fakti
 * (mahsulot nomi), pul yechish so‘rovi va tekshiruv sababi — hammasi PK/indeks bo‘yicha.
 */
@Injectable()
export class BalanceMovementsService {
  constructor(private readonly db: DataSource) {}

  async list(
    input: FinanceBalanceMovementsQuery,
  ): Promise<FinanceBalanceMovementsResult> {
    const affiliateId = validId(input?.affiliateId, 'affiliateId');
    const state = input?.state ?? null;
    if (
      state !== null &&
      !Object.values(BalanceMovementStateFilter).includes(state)
    )
      throw new BadRequestException(
        `state: ${Object.values(BalanceMovementStateFilter).join(', ')} dan biri`,
      );
    const streamId =
      input?.streamId === undefined || input?.streamId === null
        ? null
        : validId(input.streamId, 'streamId');
    const from = validDay(input?.from, 'from');
    const to = validDay(input?.to, 'to');
    if (from && to && from > to)
      throw new BadRequestException('from to dan keyin bo‘lmasin');
    const { page, limit } = balanceMovementPaging(input ?? {});
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset))
      throw new BadRequestException('page juda katta');

    const [account] = (await this.db.query(
      `SELECT id::text FROM finance.account WHERE type = 'AFFILIATE' AND owner_id = $1`,
      [affiliateId],
    )) as Array<{ id: string }>;
    const empty = (total: number): FinanceBalanceMovementsResult => ({
      items: [],
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
    if (!account) return empty(0);

    const filters = [account.id, state, streamId, from, to];
    const keysSql = (tail: string) => `
      WITH me AS (
        SELECT e.journal_id, ${ENTRY_STATE} AS state,
               bool_or(e.reverses_entry_id IS NOT NULL) AS mirror,
               bool_or(e.line_kind = 'WITHDRAWAL') AS withdrawal
          FROM finance.ledger_entry e
         WHERE e.account_id = $1 AND e.line_kind IN ${MOVEMENT_LINES}
         GROUP BY e.journal_id
      ), mv AS (
        SELECT j.id, j.occurred_at AS at,
               CASE WHEN me.withdrawal THEN 'PAID'
                    WHEN me.mirror THEN 'REVERSED'
                    WHEN me.state = 'HOLD' AND fh.status = 'HELD' THEN 'REVIEW'
                    WHEN me.state = 'HOLD' AND fh.status = 'CANCELLED' THEN 'CANCELLED'
                    ELSE me.state END AS state,
               COALESCE(j.stream_id, oj.stream_id) AS stream_id
          FROM me
          JOIN finance.journal j ON j.id = me.journal_id
          LEFT JOIN finance.journal oj ON oj.id = j.reverses_journal_id
          LEFT JOIN finance.fee_hold fh
            ON fh.lead_id = j.lead_id AND NOT me.mirror AND NOT me.withdrawal
      ), hit AS (
        SELECT id, at FROM mv
         WHERE ($2::text IS NULL OR state = $2)
           AND ($3::text IS NULL OR stream_id = $3)
           AND ($4::date IS NULL OR at >= ($4::date)::timestamp AT TIME ZONE 'Asia/Tashkent')
           AND ($5::date IS NULL OR at < ($5::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent')
      )
      ${tail}`;
    const keys = (await this.db.query(
      keysSql(`SELECT id::text, count(*) OVER ()::int AS total FROM hit
                ORDER BY at DESC, id DESC LIMIT $6 OFFSET $7`),
      [...filters, limit, offset],
    )) as KeyRow[];
    if (!keys.length) {
      if (offset === 0) return empty(0);
      // sahifa oxiridan keyin — soni alohida
      const [{ total }] = (await this.db.query(
        keysSql(`SELECT count(*)::int AS total FROM hit`),
        filters,
      )) as Array<{ total: number }>;
      return empty(total);
    }
    const total = keys[0].total;
    const details = await this.details(
      account.id,
      keys.map((k) => k.id),
    );
    const byId = new Map(details.map((d) => [d.id, d]));
    return {
      items: keys
        .map((k) => byId.get(k.id))
        .filter((d): d is DetailRow => !!d)
        .map(toRow),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /** Sahifadagi jurnallar tafsiloti — bitta so‘rov, har biri PK yoki indeks bo‘yicha. */
  private async details(
    accountId: string,
    ids: string[],
  ): Promise<DetailRow[]> {
    return (await this.db.query(
      `SELECT j.id::text, j.kind, j.occurred_at AS at,
              COALESCE(j.lead_id, oj.lead_id) AS "leadId",
              COALESCE(j.stream_id, oj.stream_id) AS "streamId",
              j.gross_amount::text AS gross, oj.occurred_at AS "originalAt",
              a.state, a.total::text, a.fee::text, a.markup::text, a.released AS "releasedAt",
              a."productId", a.items AS "itemCount",
              mk.amount::text AS "markupAll",
              f.product_name AS "productName",
              fh.status AS "holdStatus", fh.reason AS "holdReason",
              w.id::text AS "withdrawalId", w.card_mask AS "cardMask",
              w.tax_amount::text AS "taxAmount", w.net_amount::text AS "netAmount"
         FROM finance.journal j
         LEFT JOIN finance.journal oj ON oj.id = j.reverses_journal_id
         CROSS JOIN LATERAL (
           SELECT ${ENTRY_STATE} AS state,
                  SUM(e.amount) AS total,
                  SUM(e.amount) FILTER (WHERE e.line_kind = 'AFFILIATE_FEE') AS fee,
                  SUM(e.amount) FILTER (WHERE e.line_kind = 'AFFILIATE_MARKUP') AS markup,
                  MAX(e.available_at) AS released,
                  MIN(e.product_id) FILTER (WHERE e.item_seq = 0) AS "productId",
                  COUNT(DISTINCT e.item_seq)::int AS items
             FROM finance.ledger_entry e
            WHERE e.journal_id = j.id AND e.account_id = $2 AND e.line_kind IN ${MOVEMENT_LINES}
         ) a
         LEFT JOIN LATERAL (
           SELECT SUM(x.amount) AS amount FROM finance.ledger_entry x
            WHERE x.journal_id = j.id AND x.reverses_entry_id IS NULL
              AND x.line_kind IN ('AFFILIATE_MARKUP', 'PLATFORM_MARKUP')
         ) mk ON j.kind = 'ORDER_DELIVERED'
         LEFT JOIN finance.order_fact f ON f.order_id = COALESCE(j.order_id, oj.order_id)
         LEFT JOIN finance.fee_hold fh ON j.kind = 'ORDER_DELIVERED' AND fh.lead_id = j.lead_id
         LEFT JOIN finance.withdrawal_request w
           ON j.kind = 'WITHDRAWAL_PAID'
          AND w.id = CASE WHEN j.reference_id ~ '${WITHDRAWAL_REF}'
                          THEN substring(j.reference_id FROM 12)::bigint END
        WHERE j.id = ANY($1::bigint[])`,
      [ids, accountId],
    )) as DetailRow[];
  }
}

const money = (v: string | null | undefined): number | null =>
  v === null || v === undefined ? null : moneyFromDb(v);

/** Jurnal tafsiloti → harakat (FE-07 §2 `BalanceMovementDto`; sahifa kodi va nom gateway da). */
export function toRow(d: DetailRow): FinanceBalanceMovementRow {
  const amount = moneyFromDb(d.total);
  const base = {
    id: d.id,
    amount,
    at: d.at,
    leadId: d.leadId ? `L-${d.leadId}` : null,
    streamId: d.streamId ?? null,
    productName: d.productName ?? null,
    productId: d.productId ?? null,
    itemCount: d.itemCount ?? 0,
    baseFee: null,
    markup: null,
    pagePrice: null,
    approvedPrice: null,
    releasedAt: null,
    originalAmount: null,
    originalAt: null,
    withdrawalId: null,
    cardMask: null,
    taxAmount: null,
    netAmount: null,
    reason: null,
  };
  if (d.kind === 'WITHDRAWAL_PAID')
    return {
      ...base,
      kind: BalanceMovementKind.WITHDRAWAL,
      state: BalanceMovementState.PAID,
      leadId: null,
      streamId: null,
      productName: null,
      productId: null,
      itemCount: 0,
      withdrawalId: d.withdrawalId ?? null,
      cardMask: d.cardMask ?? null,
      taxAmount: money(d.taxAmount),
      netAmount: money(d.netAmount),
    };
  if (d.kind === 'ORDER_REVERSAL')
    return {
      ...base,
      kind: BalanceMovementKind.REVERSAL,
      state: BalanceMovementState.REVERSED,
      originalAmount: -amount,
      originalAt: d.originalAt ?? null,
    };
  // Yetkazilgan buyurtma haqi: tekshiruvdagi (HELD) va bekor qilingan (CANCELLED) haq faqat HOLD da ko‘rinadi
  const held = d.state === 'HOLD';
  const review = held && d.holdStatus === 'HELD';
  const cancelled = held && d.holdStatus === 'CANCELLED';
  const gross = moneyFromDb(d.gross);
  return {
    ...base,
    kind: cancelled
      ? BalanceMovementKind.FEE_CANCELLED
      : BalanceMovementKind.FEE,
    state: review
      ? BalanceMovementState.REVIEW
      : cancelled
        ? BalanceMovementState.CANCELLED
        : (d.state as BalanceMovementState),
    baseFee: money(d.fee) ?? 0,
    markup: money(d.markup) ?? 0,
    pagePrice: gross,
    approvedPrice: gross - (money(d.markupAll) ?? 0),
    releasedAt: d.releasedAt ?? null,
    reason: review || cancelled ? (d.holdReason ?? null) : null,
  };
}
