import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  FINANCE_ACCOUNT_TYPE_INVALID,
  FINANCE_ACCOUNTS_DEFAULT_LIMIT,
  FINANCE_ACCOUNTS_MAX_LIMIT,
  FinanceAccountDiffDto,
  FinanceAccountDto,
  FinanceAccountEntriesQueryDto,
  FinanceAccountEntryDto,
  FinanceAccountEntryPageDto,
  FinanceAccountPageDto,
  FinanceAccountsDto,
  FinanceAccountsQueryDto,
  FinanceAccountType,
  FinanceAccountTypeTotalDto,
  FinanceBalanceCheckDto,
  isOwnerAccountType,
  LedgerEntryState,
  LedgerJournalKind,
  LedgerLineKind,
  moneyFromDb,
  parseAccountOwner,
  tashkentDate,
} from '@app/common';
import { ReadQuery, readWithTimeout, validDay } from './remittance.service';

const OWNER_ID = /^\d{1,19}$/;
const ACCOUNT_TYPES = Object.values(FinanceAccountType) as string[];
const ENTRY_STATES = Object.values(LedgerEntryState) as string[];
const JOURNAL_KINDS = Object.values(LedgerJournalKind) as string[];

/** Qidiruv matni chegarasi (sverka qidiruvi kabi). */
export const ACCOUNTS_SEARCH_MAX = 64;
/** Kechki tekshiruv eskirgan: tugaganiga shundan ko‘p vaqt o‘tgan [taklif] — 03:00 cron + 2 soat zaxira. */
export const BALANCE_CHECK_STALE_MS = 26 * 3_600_000;
/** Javobdagi farqi bor hisoblar ro‘yxati chegarasi (soni `accountDiffCount` da to‘liq). */
export const ACCOUNT_DIFFS_LIMIT = 100;
export const OWNER_TYPE_REQUIRED =
  'ownerId faqat WHOLESALER, AFFILIATE yoki OPERATOR bilan';

export interface AccountsPaging {
  page: number;
  limit: number;
  offset: number;
}

/**
 * BE-62 sahifalash: `page` ≥ 1 (default 1), `limit` 1..100 (default 20). Gateway DTO si allaqachon tekshiradi;
 * bu yerda RPC to‘g‘ridan-to‘g‘ri chaqirilsa ham xavfsiz qiymat. Offset xavfsiz butun son bo‘lmasa — 400.
 */
export function accountsPaging(q: {
  page?: unknown;
  limit?: unknown;
}): AccountsPaging {
  const page = Math.max(1, Math.trunc(Number(q?.page)) || 1);
  const limit = Math.min(
    FINANCE_ACCOUNTS_MAX_LIMIT,
    Math.max(1, Math.trunc(Number(q?.limit)) || FINANCE_ACCOUNTS_DEFAULT_LIMIT),
  );
  const offset = (page - 1) * limit;
  if (!Number.isSafeInteger(offset))
    throw new BadRequestException('page juda katta');
  return { page, limit, offset };
}

/** Sahifa javobi: `{items, total, page, limit, totalPages}` (repo qoidasi). */
export function accountsPage<T>(items: T[], total: number, p: AccountsPaging) {
  return {
    items,
    total,
    page: p.page,
    limit: p.limit,
    totalPages: Math.ceil(total / p.limit),
  };
}

/** Aniq qidiruv matni: bo‘sh — null; 64 belgidan uzuni kesiladi (gateway DTO si uni 400 qiladi). */
export function exactSearch(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return (
    String(value as string)
      .trim()
      .slice(0, ACCOUNTS_SEARCH_MAX) || null
  );
}

/** Ixtiyoriy kun: berilmagan — null, berilgani `validDay` (YYYY-MM-DD, 2000-01-01 dan oldin emas). */
export function optionalDay(value: unknown, field: string): string | null {
  return value === undefined || value === null ? null : validDay(value, field);
}

function oneOf<T extends string>(
  value: unknown,
  allowed: string[],
  field: string,
): T | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !allowed.includes(value))
    throw new BadRequestException(`${field} noto‘g‘ri`);
  return value as T;
}

/** Jsonb dagi pul (kechki tekshiruv `details` i): butun son bo‘lmasa 0 — eski/buzuq qator sahifani yiqitmasin. */
function jsonMoney(value: unknown): number {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : 0;
}

/** `GET accounts` so‘rovi tekshiruvi (tranzaksiyadan oldin ham chaqiriladi). */
function overviewQuery(query: Partial<FinanceAccountsQueryDto>) {
  const q = query ?? {};
  let type: FinanceAccountType | null = null;
  if (q.type !== undefined && q.type !== null) {
    if (typeof q.type !== 'string' || !ACCOUNT_TYPES.includes(q.type))
      throw new BadRequestException(FINANCE_ACCOUNT_TYPE_INVALID);
    type = q.type;
  }
  let ownerId: string | null = null;
  if (q.ownerId !== undefined && q.ownerId !== null) {
    if (!isOwnerAccountType(type))
      throw new BadRequestException(OWNER_TYPE_REQUIRED);
    if (typeof q.ownerId !== 'string' || !OWNER_ID.test(q.ownerId))
      throw new BadRequestException('ownerId noto‘g‘ri');
    ownerId = q.ownerId;
  }
  return { type, ownerId, paging: accountsPaging(q) };
}

/** `GET accounts/{type}/{ownerId}/entries` so‘rovi tekshiruvi (tranzaksiyadan oldin ham chaqiriladi). */
function entriesQuery(
  type: unknown,
  ownerId: unknown,
  query: Partial<FinanceAccountEntriesQueryDto>,
) {
  const owner = parseAccountOwner(type, ownerId);
  const q = query ?? {};
  const from = optionalDay(q.from, 'from');
  const to = optionalDay(q.to, 'to');
  if (from !== null && to !== null && from > to)
    throw new BadRequestException('from > to');
  return {
    type: type as FinanceAccountType,
    owner,
    state: oneOf<LedgerEntryState>(q.state, ENTRY_STATES, 'state'),
    journalKind: oneOf<LedgerJournalKind>(
      q.journalKind,
      JOURNAL_KINDS,
      'journalKind',
    ),
    from,
    to,
    search: exactSearch(q.search),
    paging: accountsPaging(q),
  };
}

/**
 * O4: oxirgi kechki tekshiruv (O(1)); jsonb massivlar faqat uzunligi bilan, `accounts` — farqi borlar.
 * `ORDER BY bc.id`: jadval nomi bilan — oddiy `id` chiqish ustuniga (`id::text`) bog‘lanib, matn bo‘yicha
 * tartiblardi ('9' > '10' — 10-tekshiruvdan keyin «oxirgi» 9-da qolardi).
 */
const JSON_ARRAY = (key: string) =>
  `CASE WHEN jsonb_typeof(bc.details->'${key}') = 'array' THEN bc.details->'${key}' ELSE '[]'::jsonb END`;
const LATEST_CHECK_SQL = `SELECT bc.id::text AS id, bc.started_at AS "startedAt", bc.finished_at AS "finishedAt",
          bc.ok, bc.diff_abs_total::text AS "diffAbsTotal", ${JSON_ARRAY('accounts')} AS accounts,
          jsonb_array_length(${JSON_ARRAY('unbalancedJournals')})::int AS "unbalancedJournals",
          jsonb_array_length(${JSON_ARRAY('grossMismatch')})::int AS "grossMismatch",
          jsonb_array_length(${JSON_ARRAY('openRemittances')})::int AS "openRemittances"
     FROM finance.balance_check bc ORDER BY bc.id DESC LIMIT 1`;

/**
 * O3 / E4: lid haqi ushlab turilgan (fee_hold HELD/CANCELLED) sotuvchi HOLD yozuvlari — `makeAvailable` ularni
 * ochmaydi (BE-35 `FEE_HELD` qoidasi). `$1` — bitta hisob yoki null (hamma AFFILIATE hisoblari).
 */
const FEE_HELD_SQL = `SELECT e.account_id::text AS "accountId", SUM(e.amount)::text AS amount
     FROM finance.fee_hold fh
     JOIN finance.journal fj ON fj.lead_id = fh.lead_id AND fj.kind = 'ORDER_DELIVERED'
     JOIN finance.ledger_entry e ON e.journal_id = fj.id AND e.state = 'HOLD'
     JOIN finance.account a ON a.id = e.account_id AND a.type = 'AFFILIATE'
    WHERE fh.status IN ('HELD','CANCELLED') AND ($1::bigint IS NULL OR e.account_id = $1::bigint)
    GROUP BY e.account_id`;

/**
 * Yozuvlar filtri (E2, E3): `$2` holat, `$3` jurnal turi, `$4`/`$5` yaratilgan Toshkent kunlari (kiradi), `$6`
 * qidiruvdagi jurnallar. node-pg nomsiz statement yuboradi — rejalovchi `IS NULL` shoxlarini qiymat bilan qisqartiradi.
 */
const ENTRY_FILTER = `($2::text IS NULL OR e.state = $2::text)
       AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM finance.journal jk
                                          WHERE jk.id = e.journal_id AND jk.kind = $3::text))
       AND ($4::date IS NULL OR e.created_at >= ($4::date)::timestamp AT TIME ZONE 'Asia/Tashkent')
       AND ($5::date IS NULL OR e.created_at < ($5::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent')
       AND ($6::bigint[] IS NULL OR e.journal_id = ANY ($6::bigint[]))`;

/**
 * E0: aniq qidiruv → jurnallar: buyurtma ID si yoki raqami (buyurtmaning hamma jurnallari) yoki faqat
 * WITHDRAWAL_PAID / WHOLESALER_PAID / STORAGE_FEE / EARLY_PAYMENT manbasi — qaytarish so‘rovi ID si buyurtma ID si bilan to‘qnashmasin.
 * UNION: har tarmoq o‘z indeksi bilan (`order_number` indekssiz — bitta skan).
 */
const SEARCH_JOURNALS_SQL = `SELECT COALESCE(array_agg(s.id), '{}')::bigint[] AS ids FROM (
       SELECT j.id FROM finance.journal j WHERE j.order_id = $1::text
       UNION
       SELECT j.id FROM finance.journal j
        WHERE j.order_id IN (SELECT o.order_id FROM finance.journal o
                              WHERE o.order_number = $1::text AND o.order_id IS NOT NULL)
       UNION
       SELECT j.id FROM finance.journal j
        WHERE j.kind IN ('WITHDRAWAL_PAID','WHOLESALER_PAID','STORAGE_FEE','EARLY_PAYMENT') AND j.reference_id = $1::text
     ) s`;

/** E2: jonli MOL-1 (butun hisob, filtrlarsiz) va filtrlangan jami — hisob yozuvlarining bitta o‘tishida. */
const VERIFY_SQL = `SELECT COUNT(*)::int AS entries,
          COALESCE(SUM(e.amount) FILTER (WHERE e.state = 'HOLD'), 0)::text AS "holdSum",
          COALESCE(SUM(e.amount) FILTER (WHERE e.state = 'AVAILABLE'), 0)::text AS "availableSum",
          COALESCE(SUM(e.amount) FILTER (WHERE e.state = 'REVERSED'), 0)::text AS "reversedSum",
          COALESCE(SUM(e.amount), 0)::text AS "entriesSum",
          COALESCE(-SUM(e.amount) FILTER (WHERE e.reverses_entry_id IS NOT NULL), 0)::text AS reversed,
          COUNT(*) FILTER (WHERE ${ENTRY_FILTER})::int AS total
     FROM finance.ledger_entry e WHERE e.account_id = $1::bigint`;

/**
 * E3: avval sahifa (tartib — aynan `idx_finance_entry_account`), keyin ≤ 100 qatorga jurnal, buyurtma raqami/lid
 * (jurnalda bo‘lmasa — shu buyurtmaning boshqa jurnallaridan MAX) va lid haqi ushlanishi (`$7` — AFFILIATE hisobi).
 */
function entriesPageSql(p: AccountsPaging): string {
  return `WITH p AS (
       SELECT e.* FROM finance.ledger_entry e
        WHERE e.account_id = $1::bigint AND ${ENTRY_FILTER}
        ORDER BY e.created_at DESC, e.id DESC LIMIT ${p.limit} OFFSET ${p.offset})
     SELECT p.id::text AS id, p.journal_id::text AS "journalId", j.kind AS "journalKind",
            p.line_kind AS "lineKind", p.state, p.amount::text AS amount, p.item_seq AS "itemSeq",
            p.product_id AS "productId", p.quantity, j.order_id AS "orderId",
            COALESCE(j.order_number, o.order_number) AS "orderNumber", COALESCE(j.lead_id, o.lead_id) AS "leadId",
            j.reference_id AS "referenceId", p.reverses_entry_id::text AS "reversesEntryId",
            j.occurred_at AS "occurredAt", p.created_at AS "createdAt", p.available_at AS "availableAt",
            p.reversed_at AS "reversedAt", fh.status AS "feeHoldStatus"
       FROM p
       JOIN finance.journal j ON j.id = p.journal_id
       LEFT JOIN LATERAL (
         SELECT MAX(x.order_number) AS order_number, MAX(x.lead_id) AS lead_id
           FROM finance.journal x
          WHERE x.order_id = j.order_id AND (j.order_number IS NULL OR j.lead_id IS NULL)
       ) o ON true
       LEFT JOIN finance.fee_hold fh
         ON $7::boolean AND fh.status IN ('HELD','CANCELLED') AND fh.lead_id = COALESCE(j.lead_id, o.lead_id)
      ORDER BY p.created_at DESC, p.id DESC`;
}

type CheckRow = {
  id: string;
  startedAt: Date;
  finishedAt: Date | null;
  ok: boolean;
  diffAbsTotal: string;
  accounts: unknown;
  unbalancedJournals: number;
  grossMismatch: number;
  openRemittances: number;
};

/** Oxirgi kechki tekshiruv: javob qismi va hisob bo‘yicha farqlar (`nightlyDiff` uchun). */
interface LatestCheck {
  dto: FinanceBalanceCheckDto;
  startedAt: Date;
  /** Farqi bor hisoblar: accountId → farq. */
  diffs: Map<string, number>;
  /** Tur bo‘yicha farqlar yig‘indisi. */
  byType: Map<string, number>;
}

type EntryRow = {
  id: string;
  journalId: string;
  journalKind: LedgerJournalKind;
  lineKind: LedgerLineKind;
  state: LedgerEntryState;
  amount: string;
  itemSeq: number;
  productId: string | null;
  quantity: number | null;
  orderId: string | null;
  orderNumber: string | null;
  leadId: string | null;
  referenceId: string;
  reversesEntryId: string | null;
  occurredAt: Date;
  createdAt: Date;
  availableAt: Date | null;
  reversedAt: Date | null;
  feeHoldStatus: 'HELD' | 'CANCELLED' | null;
};

/**
 * BE-62: moliya hisoblari (BE-22 ledger) — faqat o‘qish.
 * - `overview` — har tur bo‘yicha jami (kesh), REVERSED (ko‘zgu yozuvlardan), lid haqi ushlanganlari, oxirgi kechki
 *   tekshiruv va (WHOLESALER/AFFILIATE/OPERATOR) egalar sahifasi;
 * - `entries` — bitta hisob yozuvlari va jonli MOL-1 tekshiruvi (butun hisob, o‘sha snapshotda).
 * Har so‘rov — bitta REPEATABLE READ snapshot va bitta muddat (`readWithTimeout`, 8 s): kesh va yozuvlar bir
 * tranzaksiyada o‘zgaradi, shuning uchun bitta snapshot doim mos juftlikni ko‘radi. Kirish tranzaksiyadan oldin
 * tekshiriladi.
 */
@Injectable()
export class FinanceAccountsService {
  constructor(private readonly dataSource: DataSource) {}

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

  /** Bitta o‘qish so‘rovi — bitta snapshot va bitta muddat (`readWithTimeout`). */
  read<T>(work: (q: ReadQuery) => Promise<T>): Promise<T> {
    return readWithTimeout(this.dataSource, work, {
      clock: () => this.clockMs(),
    });
  }

  async overview(
    query: Partial<FinanceAccountsQueryDto> = {},
  ): Promise<FinanceAccountsDto> {
    overviewQuery(query);
    return this.read((q) => this.overviewIn(q, query));
  }

  /**
   * `overview` berilgan o‘qishda. O1 — tur bo‘yicha kesh (`finance.account`), O2 — hisob bo‘yicha REVERSED (faqat
   * ko‘zgu yozuvlar, qisman indeks), O3 — lid haqi ushlanganlari, O4 — oxirgi kechki tekshiruv, O5 — egalar sahifasi.
   * Butun jadval bo‘yicha jonli yig‘indi yo‘q — u 03:00 dagi tekshiruvni takrorlardi (qaror e).
   */
  async overviewIn(
    q: ReadQuery,
    query: Partial<FinanceAccountsQueryDto>,
  ): Promise<FinanceAccountsDto> {
    const p = overviewQuery(query);
    const typeRows = await q<
      Array<{
        type: string;
        n: number;
        systemId: string | null;
        hold: string;
        available: string;
      }>
    >(
      `SELECT type, COUNT(*)::int AS n, MIN(id) FILTER (WHERE owner_id = '')::text AS "systemId",
              SUM(hold_balance)::text AS hold, SUM(available_balance)::text AS available
         FROM finance.account GROUP BY type`,
    );
    const reversedRows = await q<
      Array<{ accountId: string; type: string; reversed: string }>
    >(
      `SELECT e.account_id::text AS "accountId", a.type, (-SUM(e.amount))::text AS reversed
         FROM finance.ledger_entry e JOIN finance.account a ON a.id = e.account_id
        WHERE e.reverses_entry_id IS NOT NULL
        GROUP BY e.account_id, a.type`,
    );
    const feeHeldRows = await q<Array<{ accountId: string; amount: string }>>(
      FEE_HELD_SQL,
      [null],
    );
    const check = await this.latestCheckIn(q);

    const reversed = new Map<string, number>();
    const reversedByType = new Map<string, number>();
    for (const r of reversedRows) {
      const amount = moneyFromDb(r.reversed);
      reversed.set(r.accountId, amount);
      reversedByType.set(r.type, (reversedByType.get(r.type) ?? 0) + amount);
    }
    const feeHeld = new Map<string, number>();
    let feeHeldTotal = 0;
    for (const r of feeHeldRows) {
      const amount = moneyFromDb(r.amount);
      feeHeld.set(r.accountId, amount);
      feeHeldTotal += amount;
    }

    const byType = new Map(typeRows.map((r) => [r.type, r]));
    const types: FinanceAccountTypeTotalDto[] = Object.values(
      FinanceAccountType,
    ).map((type) => {
      const row = byType.get(type);
      const hold = moneyFromDb(row?.hold);
      const available = moneyFromDb(row?.available);
      const ownerScoped = isOwnerAccountType(type);
      return {
        type,
        ownerScoped,
        technical: type === FinanceAccountType.COD_CLEARING,
        accountId: ownerScoped ? null : (row?.systemId ?? null),
        accountCount: Number(row?.n ?? 0),
        hold,
        available,
        balance: hold + available,
        reversed: reversedByType.get(type) ?? 0,
        feeHeld: type === FinanceAccountType.AFFILIATE ? feeHeldTotal : 0,
        nightlyDiff: check ? (check.byType.get(type) ?? 0) : null,
      };
    });
    const sum = (k: 'hold' | 'available' | 'balance' | 'reversed') =>
      types.reduce((s, t) => s + t[k], 0);
    const totals = {
      hold: sum('hold'),
      available: sum('available'),
      balance: sum('balance'),
      reversed: sum('reversed'),
      zeroSum: sum('balance') === 0 && sum('reversed') === 0,
    };

    let owners: FinanceAccountPageDto | null = null;
    if (p.type !== null && isOwnerAccountType(p.type)) {
      // `a.` bilan: tartibdagi oddiy `id` chiqish ustuniga (`id::text`) bog‘lanib, matn bo‘yicha tartiblardi
      const sql = `FROM finance.account a WHERE a.type = $1::text AND ($2::text IS NULL OR a.owner_id = $2::text)`;
      const params = [p.type, p.ownerId];
      const rows = await q<
        Array<{
          id: string;
          ownerId: string;
          hold: string;
          available: string;
          createdAt: Date;
          total: number;
        }>
      >(
        `SELECT a.id::text AS id, a.owner_id AS "ownerId", a.hold_balance::text AS hold,
                a.available_balance::text AS available, a.created_at AS "createdAt", COUNT(*) OVER ()::int AS total
           ${sql}
          ORDER BY a.hold_balance + a.available_balance DESC, a.id
          LIMIT ${p.paging.limit} OFFSET ${p.paging.offset}`,
        params,
      );
      // Sahifa oxiridan keyin (qator qaytmadi) — jami alohida, o‘sha snapshotda (`pageOf` qoidasi).
      const total = rows.length
        ? Number(rows[0].total)
        : p.paging.offset === 0
          ? 0
          : Number(
              (
                await q<Array<{ total: number }>>(
                  `SELECT COUNT(*)::int AS total ${sql}`,
                  params,
                )
              )[0].total,
            );
      owners = accountsPage(
        rows.map((r) =>
          this.accountDto(
            {
              accountId: r.id,
              type: p.type!,
              owner: r.ownerId,
              hold: moneyFromDb(r.hold),
              available: moneyFromDb(r.available),
              reversed: reversed.get(r.id) ?? 0,
              feeHeld: feeHeld.get(r.id) ?? 0,
              createdAt: r.createdAt,
            },
            check,
          ),
        ),
        total,
        p.paging,
      );
    }

    return {
      generatedAt: this.now(),
      types,
      totals,
      check: check?.dto ?? null,
      owners,
    };
  }

  async entries(
    type: unknown,
    ownerId: unknown,
    query: Partial<FinanceAccountEntriesQueryDto> = {},
  ): Promise<FinanceAccountEntryPageDto> {
    entriesQuery(type, ownerId, query);
    return this.read((q) => this.entriesIn(q, type, ownerId, query));
  }

  /**
   * `entries` berilgan o‘qishda. E1 — hisob (yagona indeks), E0 — qidiruv jurnallari, E2 — jonli MOL-1 va
   * filtrlangan jami (bitta o‘tish), E3 — sahifa, E4 — sarlavha (kechki farq, lid haqi ushlanishi).
   * Hisob yo‘q (yozuvi yo‘q ega) — 200, nollar, `accountId: null`, bo‘sh sahifa [taklif].
   */
  async entriesIn(
    q: ReadQuery,
    type: unknown,
    ownerId: unknown,
    query: Partial<FinanceAccountEntriesQueryDto>,
  ): Promise<FinanceAccountEntryPageDto> {
    const p = entriesQuery(type, ownerId, query);
    const [account] = await q<
      Array<{ id: string; hold: string; available: string; createdAt: Date }>
    >(
      `SELECT id::text AS id, hold_balance::text AS hold, available_balance::text AS available,
              created_at AS "createdAt"
         FROM finance.account WHERE type = $1::text AND owner_id = $2::text`,
      [p.type, p.owner],
    );
    if (!account)
      return {
        account: this.accountDto(
          {
            accountId: null,
            type: p.type,
            owner: p.owner,
            hold: 0,
            available: 0,
            reversed: 0,
            feeHeld: 0,
            createdAt: null,
          },
          null,
        ),
        verification: {
          entries: 0,
          holdSum: 0,
          availableSum: 0,
          reversedSum: 0,
          entriesSum: 0,
          diff: 0,
          ok: true,
        },
        ...accountsPage([], 0, p.paging),
      };

    const journalIds =
      p.search === null
        ? null
        : (
            await q<Array<{ ids: string[] }>>(SEARCH_JOURNALS_SQL, [p.search])
          )[0].ids;
    const filter = [p.state, p.journalKind, p.from, p.to, journalIds];
    const [v] = await q<
      Array<{
        entries: number;
        holdSum: string;
        availableSum: string;
        reversedSum: string;
        entriesSum: string;
        reversed: string;
        total: number;
      }>
    >(VERIFY_SQL, [account.id, ...filter]);
    const total = Number(v.total);
    const affiliate = p.type === FinanceAccountType.AFFILIATE;
    const rows =
      p.paging.offset < total
        ? await q<EntryRow[]>(entriesPageSql(p.paging), [
            account.id,
            ...filter,
            affiliate,
          ])
        : [];
    const feeHeld = affiliate
      ? (await q<Array<{ amount: string }>>(FEE_HELD_SQL, [account.id])).reduce(
          (s, r) => s + moneyFromDb(r.amount),
          0,
        )
      : 0;
    const check = await this.latestCheckIn(q);

    const hold = moneyFromDb(account.hold);
    const available = moneyFromDb(account.available);
    const holdSum = moneyFromDb(v.holdSum);
    const availableSum = moneyFromDb(v.availableSum);
    const reversedSum = moneyFromDb(v.reversedSum);
    const diff =
      Math.abs(hold - holdSum) +
      Math.abs(available - availableSum) +
      Math.abs(reversedSum);
    return {
      account: this.accountDto(
        {
          accountId: account.id,
          type: p.type,
          owner: p.owner,
          hold,
          available,
          reversed: moneyFromDb(v.reversed),
          feeHeld,
          createdAt: account.createdAt,
        },
        check,
      ),
      verification: {
        entries: Number(v.entries),
        holdSum,
        availableSum,
        reversedSum,
        entriesSum: moneyFromDb(v.entriesSum),
        diff,
        ok: diff === 0,
      },
      ...accountsPage(
        rows.map((r) => toEntry(r)),
        total,
        p.paging,
      ),
    };
  }

  /** O4: oxirgi kechki tekshiruv → javob qismi (≤ 100 farqli hisob, farq kamayishi) va `nightlyDiff` jadvallari. */
  private async latestCheckIn(q: ReadQuery): Promise<LatestCheck | null> {
    const [row] = await q<CheckRow[]>(LATEST_CHECK_SQL);
    if (!row) return null;
    const listed: FinanceAccountDiffDto[] = (
      Array.isArray(row.accounts) ? (row.accounts as unknown[]) : []
    ).map((raw) => {
      const a = (raw ?? {}) as Record<string, unknown>;
      const hold = jsonMoney(a.hold);
      const holdSum = jsonMoney(a.holdSum);
      const available = jsonMoney(a.available);
      const availableSum = jsonMoney(a.availableSum);
      const reversedSum = jsonMoney(a.reversedSum);
      return {
        accountId: String(a.accountId ?? ''),
        type: String(a.type ?? '') as FinanceAccountType,
        ownerId:
          typeof a.ownerId === 'string' && a.ownerId !== '' ? a.ownerId : null,
        hold,
        holdSum,
        available,
        availableSum,
        reversedSum,
        diff:
          Math.abs(hold - holdSum) +
          Math.abs(available - availableSum) +
          Math.abs(reversedSum),
      };
    });
    const diffs = new Map<string, number>();
    const byType = new Map<string, number>();
    for (const d of listed) {
      diffs.set(d.accountId, (diffs.get(d.accountId) ?? 0) + d.diff);
      byType.set(d.type, (byType.get(d.type) ?? 0) + d.diff);
    }
    const sorted = [...listed].sort(
      (a, b) =>
        b.diff - a.diff ||
        a.accountId.length - b.accountId.length ||
        a.accountId.localeCompare(b.accountId),
    );
    // Eskirganlik tugash vaqtidan; u yo‘q (ustun nullable) bo‘lsa — boshlanish vaqtidan.
    const at = (row.finishedAt ?? row.startedAt).getTime();
    return {
      dto: {
        id: row.id,
        startedAt: row.startedAt,
        finishedAt: row.finishedAt,
        ok: row.ok,
        diffAbsTotal: moneyFromDb(row.diffAbsTotal),
        stale: this.nowMs() - at > BALANCE_CHECK_STALE_MS,
        accountDiffCount: listed.length,
        accountDiffs: sorted.slice(0, ACCOUNT_DIFFS_LIMIT),
        unbalancedJournalCount: Number(row.unbalancedJournals),
        grossMismatchCount: Number(row.grossMismatch),
        openRemittanceCount: Number(row.openRemittances),
      },
      startedAt: row.startedAt,
      diffs,
      byType,
    };
  }

  /**
   * Hisob qatori. `nightlyDiff`: kechki tekshiruvda ro‘yxatda — farqi; ro‘yxatda yo‘q va hisob tekshiruvdan oldin
   * yaratilgan — 0; tekshiruv yo‘q yoki hisob undan yangi (tekshirilmagan) — null.
   */
  private accountDto(
    a: {
      accountId: string | null;
      type: FinanceAccountType;
      owner: string;
      hold: number;
      available: number;
      reversed: number;
      feeHeld: number;
      createdAt: Date | null;
    },
    check: LatestCheck | null,
  ): FinanceAccountDto {
    let nightlyDiff: number | null = null;
    if (check && a.accountId !== null) {
      const listed = check.diffs.get(a.accountId);
      if (listed !== undefined) nightlyDiff = listed;
      else if (a.createdAt && a.createdAt < check.startedAt) nightlyDiff = 0;
    }
    return {
      accountId: a.accountId,
      type: a.type,
      ownerId: a.owner === '' ? null : a.owner,
      hold: a.hold,
      available: a.available,
      balance: a.hold + a.available,
      reversed: a.reversed,
      feeHeld: a.feeHeld,
      nightlyDiff,
      createdAt: a.createdAt,
    };
  }
}

function toEntry(r: EntryRow): FinanceAccountEntryDto {
  return {
    id: r.id,
    journalId: r.journalId,
    journalKind: r.journalKind,
    lineKind: r.lineKind,
    state: r.state,
    amount: moneyFromDb(r.amount),
    itemSeq: Number(r.itemSeq),
    productId: r.productId,
    quantity: r.quantity === null ? null : Number(r.quantity),
    orderId: r.orderId,
    orderNumber: r.orderNumber,
    leadId: r.leadId,
    referenceId: r.referenceId,
    reversesEntryId: r.reversesEntryId,
    occurredAt: r.occurredAt,
    createdAt: r.createdAt,
    availableAt: r.availableAt,
    reversedAt: r.reversedAt,
    feeHoldStatus: r.feeHoldStatus,
  };
}
