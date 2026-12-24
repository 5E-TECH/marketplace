import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  moneyFromDb,
  WHOLESALER_MONEY_ORDER_PREVIEW,
  wholesalerMoneyInput,
  WholesalerMoneyMovementRow,
  WholesalerMoneyMovementsResult,
  WholesalerMoneyState,
} from '@app/common';

/**
 * Har yozuv (optovik hisobining `WHOLESALER_BASE` qatori — asl sotuv yoki uning teskari ko‘zgusi) holati bilan.
 * `src` — asl sotuv qatori (ko‘zguda — u qaytargan qator): Elchi puli (`available_at`) va akt shu qatordan.
 * - asl sotuv o‘z holatida qoladi (qaytarilgan bo‘lsa ham — «qaytarishgacha»), teskari ko‘zgu — alohida `REVERSED`;
 * - `PAID` — akt «To‘landi» yoki o‘tkazmasiz yopilgan (NETTED: hammasi oldingi qarz, saqlash haqi — BE-118 — yoki erta
 *   to‘lovga — BE-120 — ketgan) [taklif]; `PAYABLE` — Elchi puli kelgan; `HELD` — kelmagan.
 * - bu yerda faqat tovar puli: saqlash haqi va erta to‘lov tovarga bog‘lanmagan, ular o‘z ro‘yxatida
 *   (`/wholesaler/services`, `/wholesaler/early-payments`). Panel puli (`dashboard.money`) bilan bir hisob: hamma
 *   qatorlar yig‘indisi = `held` + `payable` + `paid` + `storageFees` + `earlyPayments`.
 * - kun — Toshkent: sotuv yetkazilgan kuni, ko‘zgu qaytarilgan kuni;
 * - sverka — buyurtmaning oxirgi Elchi o‘tkazma qatori: mos yoki farqi izoh bilan yopilgan — MATCHED, ochiq farq
 *   (MISMATCH, PARTIAL) — MISMATCH, hali yo‘q yoki kutilmoqda — null.
 * Parametrlar: $1 optovik, $2 kun dan, $3 kun gacha, $4 mahsulot, $5 qidiruv (buyurtma ID si qismi).
 */
const ENTRIES = `
  WITH acc AS (
    SELECT a.id FROM finance.account a WHERE a.type = 'WHOLESALER' AND a.owner_id = $1::text
  ), base AS (
    SELECT e.id, e.product_id, e.amount, e.reverses_entry_id IS NOT NULL AS rev,
           COALESCE(e.quantity, o.quantity, 0) AS qty_abs,
           COALESCE(oj.order_id, j.order_id) AS order_id,
           COALESCE(oj.order_number, j.order_number) AS order_number,
           COALESCE(oj.occurred_at, j.occurred_at) AS delivered_at,
           CASE WHEN o.id IS NULL THEN NULL ELSE j.occurred_at END AS reversed_at,
           COALESCE(o.available_at, CASE WHEN o.id IS NULL THEN e.available_at END) AS elchi_paid_at,
           s.id AS settlement_id, s.status AS settlement_status, r.recon
      FROM finance.ledger_entry e
      JOIN finance.journal j ON j.id = e.journal_id
      LEFT JOIN finance.ledger_entry o ON o.id = e.reverses_entry_id
      LEFT JOIN finance.journal oj ON oj.id = o.journal_id
      LEFT JOIN LATERAL (
        SELECT x.id, x.status
          FROM finance.wholesaler_settlement_item i
          JOIN finance.wholesaler_settlement x ON x.id = i.settlement_id
         WHERE i.entry_id = COALESCE(o.id, e.id) AND x.status <> 'VOID'
         LIMIT 1
      ) s ON true
      LEFT JOIN LATERAL (
        SELECT CASE WHEN ri.match_state = 'MATCHED' OR ri.resolved_at IS NOT NULL THEN 'MATCHED'
                    WHEN ri.match_state IN ('MISMATCH', 'PARTIAL') THEN 'MISMATCH' END AS recon
          FROM finance.remittance_item ri
         WHERE ri.order_id = COALESCE(oj.order_id, j.order_id)
         ORDER BY ri.id DESC
         LIMIT 1
      ) r ON e.reverses_entry_id IS NULL
     WHERE e.account_id = (SELECT id FROM acc) AND e.line_kind = 'WHOLESALER_BASE'
  ), entries AS (
    SELECT b.*,
           CASE WHEN b.settlement_status IN ('PAID', 'NETTED') THEN 'PAID'
                WHEN b.elchi_paid_at IS NOT NULL THEN 'PAYABLE' ELSE 'HELD' END AS state_before,
           to_char((COALESCE(b.reversed_at, b.delivered_at) AT TIME ZONE 'Asia/Tashkent')::date, 'YYYY-MM-DD') AS day
      FROM base b
  ), filtered AS (
    SELECT en.*, CASE WHEN en.rev THEN 'REVERSED' ELSE en.state_before END AS state,
           CASE WHEN en.rev THEN -en.qty_abs ELSE en.qty_abs END AS qty,
           CASE WHEN en.qty_abs > 0 THEN round(abs(en.amount)::numeric / en.qty_abs)::bigint ELSE 0 END AS unit_price
      FROM entries en
     WHERE ($2::text IS NULL OR en.day >= $2::text) AND ($3::text IS NULL OR en.day <= $3::text)
       AND ($4::text IS NULL OR en.product_id = $4::text)
       AND ($5::text IS NULL OR strpos(en.order_id, $5::text) > 0)
  )`;

/**
 * Qator — kun × mahsulot × holat × bir dona narxi × akt; teskari yozuv — har biri alohida qator (tafsiloti bilan).
 * $6 — holat filtri, $7/$8 — sahifa (limit, offset).
 */
const ROWS = `${ENTRIES}, grouped AS (
    SELECT f.day, COALESCE(f.product_id, '') AS product_id, f.state, f.unit_price, f.settlement_id,
           CASE WHEN f.rev THEN f.id END AS rev_id,
           SUM(f.qty)::int AS quantity, SUM(f.amount)::text AS amount, COUNT(*)::int AS entries,
           MAX(f.elchi_paid_at) AS elchi_paid_at,
           CASE WHEN bool_or(f.rev) THEN NULL
                WHEN bool_or(f.recon = 'MISMATCH') THEN 'MISMATCH'
                WHEN bool_and(f.recon = 'MATCHED') THEN 'MATCHED' END AS reconciliation,
           (array_agg(json_build_object(
              'orderId', f.order_id, 'orderNumber', COALESCE(f.order_number, 'L-' || f.order_id),
              'deliveredAt', f.delivered_at, 'amount', f.amount)
              ORDER BY f.delivered_at DESC, f.id DESC))[1:${WHOLESALER_MONEY_ORDER_PREVIEW}] AS orders,
           MIN(f.state_before) AS state_before, MIN(f.reversed_at) AS reversed_at,
           bool_or(f.settlement_status IN ('EXPORTED', 'PAID', 'NETTED')) AS in_settlement
      FROM filtered f
     WHERE $6::text IS NULL OR f.state = $6::text
     GROUP BY 1, 2, 3, 4, 5, 6
  )
  SELECT g.* FROM grouped g
   ORDER BY g.day DESC, array_position(ARRAY['REVERSED','HELD','PAYABLE','PAID'], g.state),
            g.product_id, g.unit_price DESC, g.settlement_id NULLS FIRST, g.rev_id
   LIMIT $7 OFFSET $8`;

/**
 * Jami (holat filtri bilan): qatorlar soni (`ROWS` guruhlari bilan bir kalit), yozuvlar va summa; tablar soni
 * (holatdan boshqa filtrlar bilan) — yozuvlar bo‘yicha.
 */
const TOTALS = `${ENTRIES}
  SELECT (SELECT COUNT(DISTINCT (f.day, f.product_id, f.state, f.unit_price, f.settlement_id,
                                 CASE WHEN f.rev THEN f.id END))
            FROM filtered f WHERE $6::text IS NULL OR f.state = $6::text)::int AS groups,
         COUNT(*) FILTER (WHERE $6::text IS NULL OR f.state = $6::text)::int AS entries,
         COALESCE(SUM(f.amount) FILTER (WHERE $6::text IS NULL OR f.state = $6::text), 0)::text AS amount,
         COUNT(*)::int AS "ALL",
         COUNT(*) FILTER (WHERE f.state = 'HELD')::int AS "HELD",
         COUNT(*) FILTER (WHERE f.state = 'PAYABLE')::int AS "PAYABLE",
         COUNT(*) FILTER (WHERE f.state = 'REVERSED')::int AS "REVERSED",
         COUNT(*) FILTER (WHERE f.state = 'PAID')::int AS "PAID"
    FROM filtered f`;

type GroupRow = {
  day: string;
  product_id: string;
  state: WholesalerMoneyState;
  unit_price: string;
  settlement_id: string | null;
  rev_id: string | null;
  quantity: number;
  amount: string;
  entries: number;
  elchi_paid_at: Date | null;
  reconciliation: 'MATCHED' | 'MISMATCH' | null;
  orders: Array<{
    orderId: string;
    orderNumber: string;
    deliveredAt: string;
    amount: string | number;
  }>;
  state_before: WholesalerMoneyState;
  reversed_at: Date | null;
  in_settlement: boolean | null;
};

/** Akt raqami — `settlement.service.ts` dagi bilan bir xil (`AS-000001`). */
const actNumber = (id: string) => `AS-${id.padStart(6, '0')}`;
const iso = (value: Date | string | null): string | null =>
  value === null ? null : new Date(value).toISOString();

/**
 * BE-133 (FE-24 «Pul harakatlari»): optovik hisobidagi pul harakatlari — sotuv, qaytarish (teskari yozuv), akt
 * bo‘yicha to‘lov va qarz ushlanishi (`reversal.inSettlement`). Faqat shu optovik hisobi (`$1`) o‘qiladi.
 * Ikki so‘rov: sahifa (jamlangan qatorlar + soni) va jami/tablar.
 */
@Injectable()
export class WholesalerMoneyService {
  constructor(private readonly db: DataSource) {}

  async movements(input: unknown): Promise<WholesalerMoneyMovementsResult> {
    const q = wholesalerMoneyInput(input);
    const filter = [
      q.wholesalerId,
      q.from,
      q.to,
      q.productId,
      q.search,
      q.state,
    ];
    const offset = (q.page - 1) * q.limit;
    const [rows, [totals]] = await Promise.all([
      this.db.query(ROWS, [...filter, q.limit, offset]) as Promise<GroupRow[]>,
      this.db.query(TOTALS, filter) as Promise<
        Array<Record<string, number | string>>
      >,
    ]);
    const total = Number(totals.groups);
    return {
      items: rows.map((r) => this.toRow(r)),
      total,
      page: q.page,
      limit: q.limit,
      totalPages: Math.ceil(total / q.limit),
      entries: Number(totals.entries),
      amount: moneyFromDb(String(totals.amount)),
      counts: {
        ALL: Number(totals.ALL),
        HELD: Number(totals.HELD),
        PAYABLE: Number(totals.PAYABLE),
        REVERSED: Number(totals.REVERSED),
        PAID: Number(totals.PAID),
      },
    };
  }

  private toRow(r: GroupRow): WholesalerMoneyMovementRow {
    const orders = (r.orders ?? []).map((o) => ({
      orderId: String(o.orderId),
      orderNumber: String(o.orderNumber),
      deliveredAt: iso(o.deliveredAt) ?? '',
      amount: moneyFromDb(String(o.amount)),
    }));
    const reversed = r.state === WholesalerMoneyState.REVERSED;
    return {
      id: [
        r.day,
        r.product_id,
        r.state,
        r.unit_price,
        r.settlement_id ?? '',
        r.rev_id ?? '',
      ]
        .join(':')
        .replace(/:+$/, ''),
      day: r.day,
      productId: r.product_id,
      state: r.state,
      quantity: Number(r.quantity),
      unitPrice: moneyFromDb(String(r.unit_price)),
      amount: moneyFromDb(r.amount),
      entries: Number(r.entries),
      elchiPaidAt: iso(r.elchi_paid_at),
      reconciliation: r.reconciliation,
      // teskari yozuvda akt — asl sotuvniki (`reversal.inSettlement`), qatorning o‘zi aktga kirmaydi
      settlementNumber:
        r.settlement_id && !reversed ? actNumber(r.settlement_id) : null,
      orders,
      reversal: reversed
        ? {
            orderNumber: orders[0]?.orderNumber ?? '',
            deliveredAt: orders[0]?.deliveredAt ?? '',
            stateBefore: r.state_before,
            elchiPaidAt: iso(r.elchi_paid_at),
            reversedAt: iso(r.reversed_at) ?? '',
            inSettlement: r.in_settlement === true,
          }
        : null,
    };
  }
}
