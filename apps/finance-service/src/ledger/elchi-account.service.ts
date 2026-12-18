import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  ELCHI_AGE_BUCKETS,
  ElchiAccountDto,
  ElchiAccountQueryDto,
  ElchiAgeBucket,
  ElchiBalanceDto,
  ElchiBalanceLineDto,
  ElchiParcelDto,
  ElchiParcelPageDto,
  ElchiParcelsQueryDto,
  ElchiParcelState,
  ElchiTariffGapDto,
  ElchiTariffGapPageDto,
  ElchiTariffGapsQueryDto,
  ElchiTariffGapState,
  LedgerEntryState,
  LedgerLineKind,
  moneyFromDb,
  moneyOrNull,
  tashkentDate,
} from '@app/common';
import { ageBucketSql } from './elchi-age-buckets';
import {
  accountsPage,
  AccountsPaging,
  accountsPaging,
  exactSearch,
} from './finance-accounts.service';
import {
  boardSql,
  ItemRow,
  LATE_AFTER_DAYS,
  lateCandidatesSql,
  MIN_DAY,
  ReadQuery,
  readWithTimeout,
  RemittanceService,
  TASHKENT_DATE,
  validDay,
  validRange,
} from './remittance.service';

/** O‘tkazmalar va tarif farqi oynasi (default): `to` dan orqaga 30 kun (kiradi) [taklif]. */
export const ELCHI_DEFAULT_WINDOW_DAYS = 30;

const BUCKETS = Object.values(ElchiAgeBucket) as string[];
const GAP_STATES = Object.values(ElchiTariffGapState) as string[];
const LINE_KINDS = Object.values(LedgerLineKind) as string[];
const ENTRY_STATES = Object.values(LedgerEntryState) as string[];
const DELIVERY_MODES = ['CENTER', 'DOOR'] as const;

function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/**
 * Kun oynasi: `to` default — bugun, `from` default — `to` − 29 (lekin `MIN_DAY` dan oldin emas); keyin `validRange`
 * (from ≤ to, ≤ 366 kun).
 */
export function elchiWindow(
  input: { from?: unknown; to?: unknown },
  today: string,
): [string, string] {
  const to =
    input?.to === undefined || input?.to === null
      ? today
      : validDay(input.to, 'to');
  let from: unknown = input?.from;
  if (from === undefined || from === null) {
    const back = addDays(to, -(ELCHI_DEFAULT_WINDOW_DAYS - 1));
    from = back < MIN_DAY ? MIN_DAY : back;
  }
  return validRange(from, to);
}

function oneOf(value: unknown, allowed: string[], field: string) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !allowed.includes(value))
    throw new BadRequestException(`${field} noto‘g‘ri`);
  return value;
}

function parcelsQuery(query: Partial<ElchiParcelsQueryDto>) {
  const q = query ?? {};
  return {
    bucket: oneOf(q.bucket, BUCKETS, 'bucket') as ElchiAgeBucket | null,
    search: exactSearch(q.search),
    paging: accountsPaging(q),
  };
}

function tariffGapsQuery(query: Partial<ElchiTariffGapsQueryDto>) {
  const q = query ?? {};
  return {
    state: oneOf(q.state, GAP_STATES, 'state') as ElchiTariffGapState | null,
    search: exactSearch(q.search),
    paging: accountsPaging(q),
  };
}

/**
 * «Elchi’dan kutilayotgan» taxtasi: sverkaning `/late` mexanizmi (`boardSql` + `lateCandidatesSql`) — faqat yosh
 * sharti yo‘q (`anyAge`), hamma yoshdagi posilkalar. Parametrlar `[null, null, today]` (`lateSql` kabi): `$3` —
 * Toshkent bugungi kuni. Nomzodlar statementda bir marta (`cand` MATERIALIZED).
 */
function awaitingBoardSql(): string {
  return boardSql({
    today: '$3',
    unpaid: 'all',
    orders: lateCandidatesSql('$3', true),
  });
}

const MISMATCH = `COALESCE(remaining IS NULL AND view_state = 'DIFF' AND match_state = 'MISMATCH', false)`;
const RESOLVED = `COALESCE(remaining IS NULL AND view_state = 'RESOLVED', false)`;
const NOT_YET_DUE = `remaining > 0 AND src = 'U' AND day > $3::date`;

/**
 * S3: nomzodlar taxtasi bitta statementda — kutilayotgan jami, yosh guruhlari, kechikkanlar, hali muddati kelmagan,
 * ledger ko‘prigi qismlari (qisman kelgan, ochiq farq, hal qilingan, boshqa). Har ustun alohida nomli (node-pg bir
 * xil nomli ustunlarni yo‘qotadi).
 */
export function elchiSummarySql(): string {
  const buckets = ELCHI_AGE_BUCKETS.map(
    ({ bucket }) =>
      `COUNT(*) FILTER (WHERE remaining > 0 AND bucket = '${bucket}')::int AS "${bucket}Count",
           COALESCE(SUM(remaining) FILTER (WHERE remaining > 0 AND bucket = '${bucket}'), 0)::text
             AS "${bucket}Amount"`,
  ).join(',\n           ');
  return `
    WITH v AS MATERIALIZED (
      SELECT b.*, ${ageBucketSql('b.late_days')} AS bucket
        FROM (${awaitingBoardSql()}) b)
    SELECT COUNT(*)::int AS orders,
           COUNT(*) FILTER (WHERE remaining > 0)::int AS "awaitingCount",
           COALESCE(SUM(remaining) FILTER (WHERE remaining > 0), 0)::text AS "awaitingAmount",
           ${buckets},
           COUNT(*) FILTER (WHERE late_days IS NOT NULL)::int AS "lateCount",
           COALESCE(SUM(late_amount), 0)::text AS "lateAmount",
           COUNT(*) FILTER (WHERE ${NOT_YET_DUE})::int AS "notYetDueCount",
           COALESCE(SUM(remaining) FILTER (WHERE ${NOT_YET_DUE}), 0)::text AS "notYetDueAmount",
           COUNT(*) FILTER (WHERE remaining IS NOT NULL AND COALESCE(expected_amount, 0) > remaining)::int
             AS "partialPaidCount",
           COALESCE(SUM(COALESCE(expected_amount, 0) - remaining) FILTER (WHERE remaining IS NOT NULL), 0)::text
             AS "partialPaidAmount",
           COUNT(*) FILTER (WHERE ${MISMATCH})::int AS "mismatchCount",
           COALESCE(SUM(COALESCE(expected_amount, 0)) FILTER (WHERE ${MISMATCH}), 0)::text AS "mismatchExpected",
           COALESCE(SUM(COALESCE(market_paid_amount, 0)) FILTER (WHERE ${MISMATCH}), 0)::text AS "mismatchPaid",
           COUNT(*) FILTER (WHERE ${RESOLVED})::int AS "resolvedCount",
           COALESCE(SUM(COALESCE(expected_amount, 0)) FILTER (WHERE ${RESOLVED}), 0)::text AS "resolvedExpected",
           COALESCE(SUM(COALESCE(market_paid_amount, 0)) FILTER (WHERE ${RESOLVED}), 0)::text AS "resolvedPaid",
           COUNT(*) FILTER (WHERE remaining IS NULL AND NOT ${MISMATCH} AND NOT ${RESOLVED})::int
             AS "otherCount",
           COALESCE(SUM(COALESCE(expected_amount, 0))
                      FILTER (WHERE remaining IS NULL AND NOT ${MISMATCH} AND NOT ${RESOLVED}), 0)::text
             AS "otherAmount"
      FROM v`;
}

/**
 * Posilkalar: nomzodlar taxtasidan `remaining > 0` qatorlar, yosh guruhi va yosh bilan; `$4` — guruh, `$5` — aniq
 * qidiruv (buyurtma ID si, raqami yoki trek — sverkadagi kabi).
 */
function parcelsFromSql(): string {
  const finishedOn = TASHKENT_DATE('b.finished_at');
  return `(
      SELECT b.*, ${ageBucketSql('b.late_days')} AS bucket,
             GREATEST($3::date - ${finishedOn}, 0) AS age_days,
             to_char(${finishedOn}, 'YYYY-MM-DD') AS finished_on,
             to_char(b.day, 'YYYY-MM-DD') AS sverka_day
        FROM (${awaitingBoardSql()}) b
       WHERE b.remaining > 0) v
     WHERE ($4::text IS NULL OR v.bucket = $4::text)
       AND ($5::text IS NULL OR v.order_id = $5::text OR v.order_number = $5::text OR v.shipment_id = $5::text)`;
}

/**
 * Q78 tarif farqi: oynadagi (`$1`..`$2`, yetkazilgan Toshkent kuni) yetkazilgan buyurtmalar; `$3` — holat (MATCHED
 * / OPEN), `$4` — aniq qidiruv. Farq: MATCHED — o‘tkazma qatoridagi `diff` (kelgan − kutilgan; hisob-kitob o‘tishi
 * uni buyurtmaning hamma qatorlariga yozadi, takror MATCHED qatorlarda `expected_amount` null va `diff` 0), aks
 * holda taxminiy = ledger HIDDEN_DELIVERY − (Elchi tarifi − (COD − gross)). Qaytarilgan buyurtma faqat puli kelgan
 * bo‘lsa qoladi. Natija: bitta qatorda jami (`s_*`), filtrlangan jami (`t_total`) va sahifa qatori (bo‘sh sahifada
 * sahifa ustunlari null).
 */
function tariffGapsSql(p: AccountsPaging): string {
  const gap = `CASE WHEN matched THEN actual_gap ELSE projected_gap END`;
  const filter = `($3::text IS NULL OR matched = ($3::text = 'MATCHED'))
          AND ($4::text IS NULL OR order_id = $4::text OR order_number = $4::text)`;
  return `
    WITH d AS MATERIALIZED (
      SELECT j.id, j.order_id, j.order_number, j.occurred_at, j.gross_amount,
             EXISTS (SELECT 1 FROM finance.journal rv
                      WHERE rv.order_id = j.order_id AND rv.kind = 'ORDER_REVERSAL') AS returned
        FROM finance.journal j
       WHERE j.kind = 'ORDER_DELIVERED'
         AND j.occurred_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Tashkent'
         AND j.occurred_at < ($2::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent'),
    g AS MATERIALIZED (
      SELECT d.*, h.hidden, f.cod_amount, f.elchi_tariff, f.shipment_id, f.product_name,
             m.matched, m.actual_gap, m.received_at,
             CASE WHEN f.cod_amount IS NULL OR f.elchi_tariff IS NULL THEN NULL
                  ELSE h.hidden + f.cod_amount - d.gross_amount - f.elchi_tariff END AS projected_gap
        FROM d
        CROSS JOIN LATERAL (
          SELECT COALESCE(SUM(e.amount), 0) AS hidden FROM finance.ledger_entry e
           WHERE e.journal_id = d.id AND e.line_kind = 'HIDDEN_DELIVERY') h
        LEFT JOIN finance.order_fact f ON f.order_id = d.order_id
        CROSS JOIN LATERAL (
          SELECT COALESCE(bool_or(ri.match_state = 'MATCHED' AND ri.expected_amount IS NOT NULL), false) AS matched,
                 MAX(ri.diff) FILTER (WHERE ri.match_state = 'MATCHED' AND ri.expected_amount IS NOT NULL)
                   AS actual_gap,
                 MIN(ri.created_at) FILTER (WHERE ri.match_state = 'MATCHED' AND ri.expected_amount IS NOT NULL)
                   AS received_at
            FROM finance.remittance_item ri WHERE ri.order_id = d.order_id) m
       WHERE m.matched OR NOT d.returned),
    x AS MATERIALIZED (
      SELECT g.*, ${gap} AS gap FROM g
       WHERE (${gap}) <> 0
          OR (NOT matched AND projected_gap IS NULL AND hidden > 0)
          OR (matched AND projected_gap IS NOT NULL AND projected_gap <> actual_gap)),
    s AS (
      SELECT COUNT(*)::int AS s_orders, COALESCE(SUM(gap), 0)::text AS s_gap,
             COUNT(*) FILTER (WHERE matched)::int AS s_matched_count,
             COALESCE(SUM(gap) FILTER (WHERE matched), 0)::text AS s_matched_amount,
             COUNT(*) FILTER (WHERE NOT matched)::int AS s_open_count,
             COALESCE(SUM(gap) FILTER (WHERE NOT matched), 0)::text AS s_open_amount,
             COUNT(*) FILTER (WHERE gap IS NULL)::int AS s_unknown,
             COUNT(*) FILTER (WHERE matched AND projected_gap IS NOT NULL AND projected_gap <> actual_gap)::int
               AS s_projection_mismatch
        FROM x),
    t AS (SELECT COUNT(*)::int AS t_total FROM x WHERE ${filter}),
    pr AS (
      SELECT * FROM x WHERE ${filter}
       ORDER BY occurred_at DESC, order_id DESC LIMIT ${p.limit} OFFSET ${p.offset})
    SELECT s.*, t.t_total,
           pr.order_id, pr.order_number, pr.shipment_id, pr.product_name, pr.matched, pr.returned,
           pr.occurred_at, pr.received_at, pr.gross_amount::text AS gross, pr.hidden::text AS hidden,
           pr.cod_amount::text AS cod_amount, pr.elchi_tariff::text AS elchi_tariff,
           pr.projected_gap::text AS projected_gap, pr.actual_gap::text AS actual_gap, pr.gap::text AS gap
      FROM s CROSS JOIN t LEFT JOIN pr ON true
     ORDER BY pr.occurred_at DESC, pr.order_id DESC`;
}

type SummaryRow = Record<string, string | number>;

type ParcelRow = ItemRow & {
  sort_id: string;
  remaining: string;
  delivery_point: string | null;
  bucket: ElchiAgeBucket;
  age_days: number;
  finished_on: string;
  sverka_day: string;
  total: number;
};

type TariffGapRow = {
  s_orders: number;
  s_gap: string;
  s_matched_count: number;
  s_matched_amount: string;
  s_open_count: number;
  s_open_amount: string;
  s_unknown: number;
  s_projection_mismatch: number;
  t_total: number;
  order_id: string | null;
  order_number: string | null;
  shipment_id: string | null;
  product_name: string | null;
  matched: boolean | null;
  returned: boolean | null;
  occurred_at: Date | null;
  received_at: Date | null;
  gross: string | null;
  hidden: string | null;
  cod_amount: string | null;
  elchi_tariff: string | null;
  projected_gap: string | null;
  actual_gap: string | null;
  gap: string | null;
};

/**
 * BE-62: Elchi hisobi — faqat o‘qish.
 * - `summary` — «Elchi’dan kutilayotgan» (sverka bilan bir xil qoidalar, hamma yoshdagi posilkalar, 0–2 / 3–7 / 8+
 *   guruhlari, kechikkanlar = `/late`), ledger ko‘prigi (ledger tomoni taxtadan mustaqil; `unexplained` 0 bo‘lishi
 *   shart), ELCHI balansi va o‘tkazma kunlari (`daysIn`, o‘sha snapshotda);
 * - `parcels` — puli kelmagan posilkalar sahifasi (eskisi birinchi);
 * - `tariffGaps` — Q78: Elchi tarifi va ledger yashirin yetkazish farqi. O‘zi hech narsa yozmaydi; MATCHED farqning
 *   musbat qismi o‘tkazma paytida PLATFORM_SERVICE ga DELIVERY_ROUNDING bo‘lib yoziladi (BE-54, `applyRemittance`).
 * Har so‘rov — bitta snapshot va bitta muddat (`readWithTimeout`, 8 s); kirish tranzaksiyadan oldin tekshiriladi.
 */
@Injectable()
export class ElchiAccountService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly remittances: RemittanceService,
  ) {}

  /** Soat (testlarda almashtiriladi — `RemittanceService.nowMs` kabi). */
  protected nowMs(): number {
    return Date.now();
  }

  now(): Date {
    return new Date(this.nowMs());
  }

  /** Toshkent bo‘yicha bugungi kun (YYYY-MM-DD). */
  today(): string {
    return tashkentDate(this.now());
  }

  /** Muddat soati (monoton ms; testlarda almashtiriladi). */
  protected clockMs(): number {
    return performance.now();
  }

  read<T>(work: (q: ReadQuery) => Promise<T>): Promise<T> {
    return readWithTimeout(this.dataSource, work, {
      clock: () => this.clockMs(),
    });
  }

  async summary(
    query: Partial<ElchiAccountQueryDto> = {},
    today = this.today(),
  ): Promise<ElchiAccountDto> {
    const now = validDay(today, 'today');
    elchiWindow(query, now);
    return this.read((q) => this.summaryIn(q, query, now));
  }

  /**
   * `summary` berilgan o‘qishda. S1 — ELCHI va COD_CLEARING keshi, S2 — ELCHI yozuvlari (qator turi va holati
   * bo‘yicha), S3 — nomzodlar taxtasi, S4 — o‘tkazma kunlari (`RemittanceService.daysIn`, o‘sha `q`).
   * Ko‘prik: expected (ledger) = −COD_CLEARING.hold − Σ ELCHI HIDDEN_DELIVERY HOLD = Σ nomzodlar (gross − hidden);
   * taxtada har nomzod bitta qator, kutilgani ham gross − hidden — shuning uchun qismlar yig‘indisi ayniyat
   * bo‘yicha teng, `unexplained` ≠ 0 — kesh siljishi yoki taxta anomaliyasi.
   */
  async summaryIn(
    q: ReadQuery,
    query: Partial<ElchiAccountQueryDto>,
    today: string,
  ): Promise<ElchiAccountDto> {
    const now = validDay(today, 'today');
    const [from, to] = elchiWindow(query ?? {}, now);
    const accounts = await q<
      Array<{ type: string; id: string; hold: string; available: string }>
    >(
      `SELECT type, id::text AS id, hold_balance::text AS hold, available_balance::text AS available
         FROM finance.account WHERE owner_id = '' AND type IN ('ELCHI','COD_CLEARING')`,
    );
    const elchi = accounts.find((a) => a.type === 'ELCHI');
    const cod = accounts.find((a) => a.type === 'COD_CLEARING');
    const lineRows = elchi
      ? await q<
          Array<{
            lineKind: LedgerLineKind;
            state: LedgerEntryState;
            mirror: boolean;
            orders: number;
            amount: string;
          }>
        >(
          `SELECT line_kind AS "lineKind", state, (reverses_entry_id IS NOT NULL) AS mirror,
                  COUNT(DISTINCT journal_id)::int AS orders, SUM(amount)::text AS amount
             FROM finance.ledger_entry WHERE account_id = $1::bigint
            GROUP BY line_kind, state, (reverses_entry_id IS NOT NULL)`,
          [elchi.id],
        )
      : [];
    const [s] = await q<SummaryRow[]>(elchiSummarySql(), [null, null, now]);
    const days = await this.remittances.daysIn(q, { from, to }, now);

    const n = (k: string) => Number(s[k]);
    const money = (k: string) => moneyFromDb(s[k] as string);

    const buckets = ELCHI_AGE_BUCKETS.map((b) => ({
      bucket: b.bucket,
      minDays: b.minDays,
      maxDays: b.maxDays,
      late: b.minDays > LATE_AFTER_DAYS,
      count: n(`${b.bucket}Count`),
      amount: money(`${b.bucket}Amount`),
    }));
    const outstanding = money('awaitingAmount');

    const balance = this.balance(elchi ?? null, lineRows);
    const hiddenDeliveryHold = lineRows
      .filter(
        (r) =>
          !r.mirror &&
          r.lineKind === LedgerLineKind.HIDDEN_DELIVERY &&
          r.state === LedgerEntryState.HOLD,
      )
      .reduce((sum, r) => sum + moneyFromDb(r.amount), 0);
    // `0 - x`: bo‘sh hisobda −0 emas, 0 (JSON da farqi yo‘q, lekin solishtirishda bor)
    const codHold = 0 - moneyFromDb(cod?.hold);
    const expected = codHold - hiddenDeliveryHold;
    const partialPaid = {
      count: n('partialPaidCount'),
      amount: money('partialPaidAmount'),
    };
    const mismatch = {
      count: n('mismatchCount'),
      expected: money('mismatchExpected'),
      paid: money('mismatchPaid'),
    };
    const resolved = {
      count: n('resolvedCount'),
      expected: money('resolvedExpected'),
      paid: money('resolvedPaid'),
    };
    const other = { count: n('otherCount'), amount: money('otherAmount') };

    return {
      generatedAt: this.now(),
      today: now,
      awaiting: {
        count: n('awaitingCount'),
        amount: outstanding,
        buckets,
        late: { count: n('lateCount'), amount: money('lateAmount') },
        notYetDue: {
          count: n('notYetDueCount'),
          amount: money('notYetDueAmount'),
        },
      },
      ledger: {
        codHold,
        hiddenDeliveryHold,
        expected,
        orders: n('orders'),
        outstanding,
        partialPaid,
        mismatch,
        resolved,
        other,
        unexplained:
          expected -
          (outstanding +
            partialPaid.amount +
            mismatch.expected +
            resolved.expected +
            other.amount),
      },
      balance,
      transfers: { from, to, days },
    };
  }

  async parcels(
    query: Partial<ElchiParcelsQueryDto> = {},
    today = this.today(),
  ): Promise<ElchiParcelPageDto> {
    const now = validDay(today, 'today');
    parcelsQuery(query);
    return this.read((q) => this.parcelsIn(q, query, now));
  }

  /**
   * `parcels` berilgan o‘qishda: sahifa va jami bitta statementda (`COUNT(*) OVER ()`); sahifa oxiridan keyin —
   * jami alohida COUNT bilan, o‘sha snapshotda. Tartib: yetkazilgan vaqti (eskisi birinchi), keyin yetkazildi jurnali
   * ID si (R qatorda `delivered_journal_id`, U qatorda `sort_id` — ikkalasi o‘sha jurnal; o‘tkazma qatori ID si emas).
   */
  async parcelsIn(
    q: ReadQuery,
    query: Partial<ElchiParcelsQueryDto>,
    today: string,
  ): Promise<ElchiParcelPageDto> {
    const now = validDay(today, 'today');
    const p = parcelsQuery(query);
    const from = parcelsFromSql();
    const params = [null, null, now, p.bucket, p.search];
    const rows = await q<ParcelRow[]>(
      `SELECT v.*, COUNT(*) OVER ()::int AS total FROM ${from}
        ORDER BY v.finished_at, COALESCE(v.delivered_journal_id, v.sort_id), v.order_id
        LIMIT ${p.paging.limit} OFFSET ${p.paging.offset}`,
      params,
    );
    const total = rows.length
      ? Number(rows[0].total)
      : p.paging.offset === 0
        ? 0
        : Number(
            (
              await q<Array<{ total: number }>>(
                `SELECT COUNT(*)::int AS total FROM ${from}`,
                params,
              )
            )[0].total,
          );
    return accountsPage(rows.map(toParcel), total, p.paging);
  }

  async tariffGaps(
    query: Partial<ElchiTariffGapsQueryDto> = {},
    today = this.today(),
  ): Promise<ElchiTariffGapPageDto> {
    const now = validDay(today, 'today');
    elchiWindow(query, now);
    tariffGapsQuery(query);
    return this.read((q) => this.tariffGapsIn(q, query, now));
  }

  /** `tariffGaps` berilgan o‘qishda: jami, filtrlangan jami va sahifa — bitta statementda. */
  async tariffGapsIn(
    q: ReadQuery,
    query: Partial<ElchiTariffGapsQueryDto>,
    today: string,
  ): Promise<ElchiTariffGapPageDto> {
    const now = validDay(today, 'today');
    const [from, to] = elchiWindow(query ?? {}, now);
    const p = tariffGapsQuery(query);
    const rows = await q<TariffGapRow[]>(tariffGapsSql(p.paging), [
      from,
      to,
      p.state,
      p.search,
    ]);
    const head = rows[0];
    return {
      from,
      to,
      summary: {
        orders: Number(head?.s_orders ?? 0),
        gapAmount: moneyFromDb(head?.s_gap),
        matched: {
          count: Number(head?.s_matched_count ?? 0),
          amount: moneyFromDb(head?.s_matched_amount),
        },
        open: {
          count: Number(head?.s_open_count ?? 0),
          amount: moneyFromDb(head?.s_open_amount),
        },
        unknownCount: Number(head?.s_unknown ?? 0),
        projectionMismatchCount: Number(head?.s_projection_mismatch ?? 0),
      },
      ...accountsPage(
        rows.filter((r) => r.order_id !== null).map(toTariffGap),
        Number(head?.t_total ?? 0),
        p.paging,
      ),
    };
  }

  /**
   * ELCHI balansi: kesh va yozuvlar (qator turi, holat) — ko‘zgu yozuvlari qatorlarda yo‘q. `reversed` = −Σ ko‘zgu;
   * `ok` — Σ HOLD = hold, Σ AVAILABLE = available, Σ REVERSED (ko‘zgu bilan) = 0. Hisob yo‘q — nollar, `ok: true`.
   */
  private balance(
    account: { id: string; hold: string; available: string } | null,
    rows: Array<{
      lineKind: LedgerLineKind;
      state: LedgerEntryState;
      mirror: boolean;
      orders: number;
      amount: string;
    }>,
  ): ElchiBalanceDto {
    const hold = moneyFromDb(account?.hold);
    const available = moneyFromDb(account?.available);
    const sumOf = (pick: (r: (typeof rows)[number]) => boolean) =>
      rows.filter(pick).reduce((s, r) => s + moneyFromDb(r.amount), 0);
    const lines: ElchiBalanceLineDto[] = rows
      .filter((r) => !r.mirror)
      .map((r) => ({
        lineKind: r.lineKind,
        state: r.state,
        orders: Number(r.orders),
        amount: moneyFromDb(r.amount),
      }))
      .sort(
        (a, b) =>
          LINE_KINDS.indexOf(a.lineKind) - LINE_KINDS.indexOf(b.lineKind) ||
          ENTRY_STATES.indexOf(a.state) - ENTRY_STATES.indexOf(b.state),
      );
    return {
      accountId: account?.id ?? null,
      hold,
      available,
      reversed: 0 - sumOf((r) => r.mirror),
      balance: hold + available,
      lines,
      ok:
        sumOf((r) => r.state === LedgerEntryState.HOLD) === hold &&
        sumOf((r) => r.state === LedgerEntryState.AVAILABLE) === available &&
        sumOf((r) => r.state === LedgerEntryState.REVERSED) === 0,
    };
  }
}

/** Taxta qatori → posilka: U — Elchi xabar bermagan, ochiq qisman — PARTIAL, qolgani (o‘tkazma qatori bor) — PENDING. */
function toParcel(r: ParcelRow): ElchiParcelDto {
  return {
    orderId: r.order_id,
    orderNumber: r.order_number,
    shipmentId: r.shipment_id,
    productName: r.product_name,
    deliveryMode: DELIVERY_MODES.find((m) => m === r.delivery_point) ?? null,
    state:
      r.src === 'U'
        ? ElchiParcelState.NOT_REPORTED
        : r.view_state === 'DIFF' && r.match_state === 'PARTIAL'
          ? ElchiParcelState.PARTIAL
          : ElchiParcelState.PENDING,
    remittanceItemId: r.src === 'R' ? String(r.id) : null,
    finishedAt: r.finished_at!,
    finishedOn: r.finished_on,
    ageDays: Number(r.age_days),
    bucket: r.bucket,
    sverkaDay: r.sverka_day,
    lateDays: r.late_days === null ? null : Number(r.late_days),
    expectedAmount: moneyFromDb(r.expected_amount),
    paidAmount: moneyFromDb(r.market_paid_amount),
    remaining: moneyFromDb(r.remaining),
    systemCollected: moneyOrNull(r.system_collected),
    systemElchiFee: moneyOrNull(r.system_elchi_fee),
  };
}

/** Q78 qatori: ko‘rinadigan yetkazish = COD − gross, Elchi tovar pulidan ushlagani = tarif − ko‘rinadigan. */
function toTariffGap(r: TariffGapRow): ElchiTariffGapDto {
  const gross = moneyFromDb(r.gross);
  const codAmount = moneyOrNull(r.cod_amount);
  const elchiTariff = moneyOrNull(r.elchi_tariff);
  const visibleDelivery = codAmount === null ? null : codAmount - gross;
  return {
    orderId: r.order_id!,
    orderNumber: r.order_number,
    shipmentId: r.shipment_id,
    productName: r.product_name,
    state: r.matched ? ElchiTariffGapState.MATCHED : ElchiTariffGapState.OPEN,
    returned: r.returned === true,
    finishedAt: r.occurred_at!,
    receivedAt: r.received_at,
    gross,
    ledgerHidden: moneyFromDb(r.hidden),
    codAmount,
    elchiTariff,
    visibleDelivery,
    elchiKeptFromGoods:
      elchiTariff === null || visibleDelivery === null
        ? null
        : elchiTariff - visibleDelivery,
    projectedGap: moneyOrNull(r.projected_gap),
    actualGap: moneyOrNull(r.actual_gap),
    gap: moneyOrNull(r.gap),
  };
}
