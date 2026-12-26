import {
  ELCHI_AGE_BUCKETS,
  ElchiAgeBucket,
  FINANCE_ACCOUNT_TYPE_INVALID,
  FinanceAccountType,
  RemittanceDayDto,
} from '@app/common';
import { ageBucketSql } from './elchi-age-buckets';
import {
  ElchiAccountService,
  elchiSummarySql,
  elchiWindow,
} from './elchi-account.service';
import {
  accountsPaging,
  BALANCE_CHECK_STALE_MS,
  FinanceAccountsService,
  OWNER_TYPE_REQUIRED,
} from './finance-accounts.service';
import {
  LATE_AFTER_DAYS,
  lateCandidatesSql,
  ReadQuery,
  readTimeoutError,
  RemittanceService,
} from './remittance.service';

/**
 * BE-62 unit (bazasiz): kirish tekshiruvi tranzaksiyadan oldin, parametrlar raqamlanishi, kechki tekshiruv →
 * `nightlyDiff` / `stale`, Elchi ko‘prigi va guruhlar, sahifalash. SQL ning haqiqiy natijasi —
 * `be62-accounts.integration.spec.ts` da (PostgreSQL).
 */

type Statement = { sql: string; params?: unknown[] };

/** Yozib oluvchi `ReadQuery`: har statement saqlanadi, javob — `respond` dan. */
function recorder(respond: (sql: string, params?: unknown[]) => unknown) {
  const statements: Statement[] = [];
  const q: ReadQuery = async (sql, params) => {
    statements.push({ sql, params });
    return (await respond(sql, params)) as never;
  };
  return { q, statements };
}

/** `$n` lar 1..params.length — hammasi ishlatilgan va ortig‘i yo‘q (raqamlash xatosi bo‘lmasin). */
function expectPlaceholders(s: Statement) {
  const used = new Set(
    [...s.sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])),
  );
  const n = s.params?.length ?? 0;
  expect([...used].sort((a, b) => a - b)).toEqual(
    Array.from({ length: n }, (_, i) => i + 1),
  );
}

const NOW = Date.parse('2027-01-17T06:00:00.000Z');
const HOUR = 3_600_000;

/** Tranzaksiya ochilsa xato — kirish tekshiruvi undan oldin bo‘lishi kerak. */
function noTransaction() {
  return {
    transaction: jest.fn(() => {
      throw new Error('tranzaksiya ochilmasligi kerak');
    }),
  };
}

afterEach(() => jest.restoreAllMocks());

describe('accountsPaging', () => {
  it('default 1/20, limit ≤ 100, noto‘g‘ri qiymat — default', () => {
    expect(accountsPaging({})).toEqual({ page: 1, limit: 20, offset: 0 });
    expect(accountsPaging({ page: '3', limit: '500' })).toEqual({
      page: 3,
      limit: 100,
      offset: 200,
    });
    expect(accountsPaging({ page: 'x', limit: 0 })).toEqual({
      page: 1,
      limit: 20,
      offset: 0,
    });
  });

  it('offset xavfsiz butun son emas — 400 «page juda katta»', () => {
    for (const page of [1e300, Infinity, Number.MAX_SAFE_INTEGER])
      expect(() => accountsPaging({ page, limit: 100 })).toThrow(
        'page juda katta',
      );
  });
});

describe('FinanceAccountsService.overview', () => {
  const svc = new FinanceAccountsService(noTransaction() as never);

  const typeRows = [
    {
      type: 'PLATFORM_SERVICE',
      n: 1,
      systemId: '1',
      hold: '34000',
      available: '0',
    },
    { type: 'CALL_CENTER', n: 1, systemId: '2', hold: '12000', available: '0' },
    { type: 'ELCHI', n: 1, systemId: '3', hold: '0', available: '0' },
    { type: 'TAX', n: 1, systemId: '4', hold: '0', available: '0' },
    {
      type: 'COD_CLEARING',
      n: 1,
      systemId: '5',
      hold: '-251000',
      available: '0',
    },
    {
      type: 'WHOLESALER',
      n: 1,
      systemId: null,
      hold: '140000',
      available: '0',
    },
    { type: 'AFFILIATE', n: 3, systemId: null, hold: '65000', available: '0' },
  ];
  const owners = [
    {
      id: '7',
      ownerId: '42',
      hold: '65000',
      available: '0',
      createdAt: new Date(NOW - 50 * HOUR),
      total: 3,
    },
    {
      id: '8',
      ownerId: '43',
      hold: '0',
      available: '0',
      createdAt: new Date(NOW - 50 * HOUR),
      total: 3,
    },
    {
      id: '9',
      ownerId: '44',
      hold: '0',
      available: '0',
      createdAt: new Date(NOW - 1 * HOUR),
      total: 3,
    },
  ];
  const diffRow = (
    accountId: string,
    type: string,
    ownerId: string,
    d: number,
  ) => ({
    accountId,
    type,
    ownerId,
    hold: d,
    holdSum: 0,
    available: 0,
    availableSum: 0,
    reversedSum: 0,
  });
  const checkRow = (over: Record<string, unknown> = {}) => ({
    id: '12',
    startedAt: new Date(NOW - 3 * HOUR),
    finishedAt: new Date(NOW - 3 * HOUR + 60_000),
    ok: false,
    diffAbsTotal: '12',
    accounts: [
      diffRow('2', 'CALL_CENTER', '', 5),
      diffRow('7', 'AFFILIATE', '42', 7),
    ],
    unbalancedJournals: 0,
    grossMismatch: 0,
    openRemittances: 2,
    ...over,
  });

  const run = async (
    query: Record<string, unknown>,
    check: unknown[] = [],
    ownerRows: unknown[] = owners,
  ) => {
    jest
      .spyOn(FinanceAccountsService.prototype as never, 'nowMs' as never)
      .mockReturnValue(NOW as never);
    const rec = recorder((sql) => {
      if (sql.includes('GROUP BY type')) return typeRows;
      if (sql.includes('GROUP BY e.account_id, a.type'))
        return [
          { accountId: '7', type: 'AFFILIATE', reversed: '65000' },
          { accountId: '5', type: 'COD_CLEARING', reversed: '-65000' },
        ];
      if (sql.includes('finance.fee_hold'))
        return [{ accountId: '7', amount: '65000' }];
      if (sql.includes('finance.balance_check')) return check;
      if (sql.includes('COUNT(*) OVER ()')) return ownerRows;
      if (sql.includes('SELECT COUNT(*)::int AS total')) return [{ total: 3 }];
      throw new Error(`kutilmagan SQL: ${sql}`);
    });
    const result = await svc.overviewIn(rec.q, query as never);
    rec.statements.forEach(expectPlaceholders);
    return { result, statements: rec.statements };
  };

  it('tekshiruv yo‘q — check null, hamma nightlyDiff null; 8 tur enum tartibida, jami 0', async () => {
    const { result } = await run({ type: 'AFFILIATE' });
    expect(result.types.map((t) => t.type)).toEqual(
      Object.values(FinanceAccountType),
    );
    expect(result.check).toBeNull();
    expect(result.types.every((t) => t.nightlyDiff === null)).toBe(true);
    expect(result.owners!.items.every((a) => a.nightlyDiff === null)).toBe(
      true,
    );
    const byType = Object.fromEntries(result.types.map((t) => [t.type, t]));
    expect(byType.WHOLESALER).toEqual({
      type: 'WHOLESALER',
      ownerScoped: true,
      technical: false,
      accountId: null,
      accountCount: 1,
      hold: 140000,
      available: 0,
      balance: 140000,
      reversed: 0,
      feeHeld: 0,
      nightlyDiff: null,
    });
    expect(byType.COD_CLEARING).toMatchObject({
      technical: true,
      accountId: '5',
      reversed: -65000,
    });
    expect(byType.AFFILIATE).toMatchObject({
      feeHeld: 65000,
      reversed: 65000,
      accountCount: 3,
    });
    expect(byType.PLATFORM_SERVICE.feeHeld).toBe(0);
    expect(result.totals).toEqual({
      hold: 0,
      available: 0,
      balance: 0,
      reversed: 0,
      zeroSum: true,
    });
    expect(result.generatedAt).toEqual(new Date(NOW));
  });

  it('nightlyDiff: ro‘yxatda — farq; ro‘yxatda yo‘q va tekshiruvdan eski — 0; tekshiruvdan yangi — null', async () => {
    const { result } = await run({ type: 'AFFILIATE' }, [checkRow()]);
    const byType = Object.fromEntries(
      result.types.map((t) => [t.type, t.nightlyDiff]),
    );
    expect(byType).toEqual({
      PLATFORM_SERVICE: 0,
      CALL_CENTER: 5,
      WHOLESALER: 0,
      AFFILIATE: 7,
      OPERATOR: 0,
      ELCHI: 0,
      TAX: 0,
      COD_CLEARING: 0,
    });
    expect(result.owners!.items.map((a) => [a.ownerId, a.nightlyDiff])).toEqual(
      [
        ['42', 7],
        ['43', 0],
        ['44', null],
      ],
    );
    expect(result.owners!.items[0]).toMatchObject({
      accountId: '7',
      type: 'AFFILIATE',
      hold: 65000,
      balance: 65000,
      reversed: 65000,
      feeHeld: 65000,
    });
    expect(result.check).toMatchObject({
      id: '12',
      ok: false,
      diffAbsTotal: 12,
      stale: false,
      accountDiffCount: 2,
      openRemittanceCount: 2,
    });
    expect(
      result.check!.accountDiffs.map((d) => [d.accountId, d.ownerId, d.diff]),
    ).toEqual([
      ['7', '42', 7],
      ['2', null, 5],
    ]);
  });

  it('stale — tugaganiga 26 soatdan oshgan (finishedAt null bo‘lsa startedAt dan)', async () => {
    const at = (h: number) => new Date(NOW - h * HOUR);
    const stale = async (over: Record<string, unknown>) =>
      (await run({}, [checkRow(over)])).result.check!.stale;
    expect(BALANCE_CHECK_STALE_MS).toBe(26 * HOUR);
    expect(await stale({ finishedAt: at(27) })).toBe(true);
    expect(await stale({ finishedAt: at(25) })).toBe(false);
    expect(await stale({ finishedAt: null, startedAt: at(27) })).toBe(true);
  });

  it('accountDiffs — ko‘pi bilan 100 ta, farq kamayishi; soni to‘liq; buzuq jsonb qiymati 0', async () => {
    const accounts = Array.from({ length: 120 }, (_, i) =>
      diffRow(String(i + 1), 'AFFILIATE', String(1000 + i), i + 1),
    );
    accounts.push({
      ...diffRow('500', 'TAX', '', 0),
      hold: 'x' as never,
      reversedSum: 3,
    });
    const { result } = await run({}, [checkRow({ accounts })]);
    expect(result.check!.accountDiffCount).toBe(121);
    expect(result.check!.accountDiffs).toHaveLength(100);
    expect(result.check!.accountDiffs[0]).toMatchObject({
      accountId: '120',
      diff: 120,
    });
    expect(result.check!.accountDiffs[99].diff).toBe(21);
    expect(result.types.find((t) => t.type === 'TAX')!.nightlyDiff).toBe(3);
    expect(result.owners).toBeNull();
  });

  it('egalar: faqat WHOLESALER/AFFILIATE; ownerId — aniq filtr ($2); sahifa oxiridan keyin — alohida COUNT', async () => {
    const { result, statements } = await run(
      { type: 'WHOLESALER', ownerId: '501', page: 4, limit: 2 },
      [],
      [],
    );
    const page = statements.find((s) => s.sql.includes('COUNT(*) OVER ()'))!;
    expect(page.params).toEqual(['WHOLESALER', '501']);
    expect(page.sql).toContain('LIMIT 2 OFFSET 6');
    expect(result.owners).toEqual({
      items: [],
      total: 3,
      page: 4,
      limit: 2,
      totalPages: 2,
    });
    expect((await run({ type: 'ELCHI' })).result.owners).toBeNull();
  });

  it.each([
    [{ ownerId: '42' }, OWNER_TYPE_REQUIRED],
    [{ type: 'ELCHI', ownerId: '42' }, OWNER_TYPE_REQUIRED],
    [{ type: 'AFFILIATE', ownerId: '4a' }, 'ownerId noto‘g‘ri'],
    [{ type: 'FOO' }, FINANCE_ACCOUNT_TYPE_INVALID],
    [{ page: 1e300 }, 'page juda katta'],
  ])('%j — 400, tranzaksiya ochilmaydi', async (query, message) => {
    const ds = noTransaction();
    await expect(
      new FinanceAccountsService(ds as never).overview(query as never),
    ).rejects.toMatchObject({ status: 400, message });
    expect(ds.transaction).not.toHaveBeenCalled();
  });
});

describe('FinanceAccountsService.entries', () => {
  const svc = new FinanceAccountsService(noTransaction() as never);
  const entry = {
    id: '17',
    journalId: '5',
    journalKind: 'ORDER_DELIVERED',
    lineKind: 'AFFILIATE_FEE',
    state: 'HOLD',
    amount: '65000',
    itemSeq: 0,
    productId: '88',
    quantity: 1,
    orderId: '504',
    orderNumber: 'L-504',
    leadId: '9504',
    referenceId: '504',
    reversesEntryId: null,
    occurredAt: new Date(NOW),
    createdAt: new Date(NOW),
    availableAt: null,
    reversedAt: null,
    feeHoldStatus: 'CANCELLED',
  };

  const run = async (
    type: string,
    ownerId: string,
    query: Record<string, unknown>,
    over: { account?: unknown[]; total?: number; holdSum?: string } = {},
  ) => {
    const rec = recorder((sql) => {
      if (sql.includes('WHERE type = $1::text AND owner_id = $2::text'))
        return (
          over.account ?? [
            {
              id: '7',
              hold: '65000',
              available: '65000',
              createdAt: new Date(NOW - 50 * HOUR),
            },
          ]
        );
      if (sql.includes('array_agg(s.id)')) return [{ ids: ['5', '9'] }];
      if (sql.includes('AS "entriesSum"'))
        return [
          {
            entries: 4,
            holdSum: over.holdSum ?? '65000',
            availableSum: '65000',
            reversedSum: '0',
            entriesSum: '130000',
            reversed: '65000',
            total: over.total ?? 1,
          },
        ];
      if (sql.includes('WITH p AS')) return [entry];
      if (sql.includes('finance.fee_hold'))
        return [{ accountId: '7', amount: '65000' }];
      if (sql.includes('finance.balance_check')) return [];
      throw new Error(`kutilmagan SQL: ${sql}`);
    });
    const result = await svc.entriesIn(rec.q, type, ownerId, query as never);
    rec.statements.forEach(expectPlaceholders);
    return { result, statements: rec.statements };
  };

  it('hisob, jonli tekshiruv va sahifa; filtr parametrlari $2..$6, AFFILIATE — $7', async () => {
    const { result, statements } = await run('AFFILIATE', '42', {
      state: 'HOLD',
      journalKind: 'ORDER_DELIVERED',
      from: '2027-01-01',
      to: '2027-01-17',
      search: ' L-504 ',
    });
    expect(statements[0].params).toEqual(['AFFILIATE', '42']);
    expect(statements.find((s) => s.sql.includes('array_agg'))!.params).toEqual(
      ['L-504'],
    );
    const verify = statements.find((s) => s.sql.includes('AS "entriesSum"'))!;
    expect(verify.params).toEqual([
      '7',
      'HOLD',
      'ORDER_DELIVERED',
      '2027-01-01',
      '2027-01-17',
      ['5', '9'],
    ]);
    const page = statements.find((s) => s.sql.includes('WITH p AS'))!;
    expect(page.params).toEqual([...verify.params!, true]);
    expect(page.sql).toContain('LIMIT 20 OFFSET 0');
    expect(result.account).toEqual({
      accountId: '7',
      type: 'AFFILIATE',
      ownerId: '42',
      hold: 65000,
      available: 65000,
      balance: 130000,
      reversed: 65000,
      feeHeld: 65000,
      nightlyDiff: null,
      createdAt: new Date(NOW - 50 * HOUR),
    });
    expect(result.verification).toEqual({
      entries: 4,
      holdSum: 65000,
      availableSum: 65000,
      reversedSum: 0,
      entriesSum: 130000,
      diff: 0,
      ok: true,
    });
    expect(result.items).toEqual([
      { ...entry, amount: 65000, feeHoldStatus: 'CANCELLED' },
    ]);
    expect(result).toMatchObject({
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
    });
  });

  it("tizim hisobi: «-» → owner_id ''; lid haqi so‘rovi yo‘q; farq bo‘lsa ok false; sahifa jamidan keyin — E3 yuborilmaydi", async () => {
    const { result, statements } = await run(
      'CALL_CENTER',
      '-',
      { page: 2 },
      { total: 1, holdSum: '60000' },
    );
    expect(statements[0].params).toEqual(['CALL_CENTER', '']);
    expect(statements.some((s) => s.sql.includes('WITH p AS'))).toBe(false);
    expect(statements.some((s) => s.sql.includes('finance.fee_hold'))).toBe(
      false,
    );
    expect(statements.some((s) => s.sql.includes('array_agg'))).toBe(false);
    expect(result.account).toMatchObject({ ownerId: null, feeHeld: 0 });
    expect(result.verification).toMatchObject({ diff: 5000, ok: false });
    expect(result).toMatchObject({ items: [], total: 1, page: 2 });
  });

  it('hisob yo‘q (yozuvsiz ega) — 200, nollar, accountId null, faqat E1', async () => {
    const { result, statements } = await run(
      'AFFILIATE',
      '999',
      {},
      { account: [] },
    );
    expect(statements).toHaveLength(1);
    expect(result).toEqual({
      account: {
        accountId: null,
        type: 'AFFILIATE',
        ownerId: '999',
        hold: 0,
        available: 0,
        balance: 0,
        reversed: 0,
        feeHeld: 0,
        nightlyDiff: null,
        createdAt: null,
      },
      verification: {
        entries: 0,
        holdSum: 0,
        availableSum: 0,
        reversedSum: 0,
        entriesSum: 0,
        diff: 0,
        ok: true,
      },
      items: [],
      total: 0,
      page: 1,
      limit: 20,
      totalPages: 0,
    });
  });

  it.each([
    ['ELCHI', '42', {}],
    ['AFFILIATE', '-', {}],
    ['WHOLESALER', '', {}],
    ['AFFILIATE', '12345678901234567890', {}],
    ['FOO', '-', {}],
    ['ELCHI', '-', { from: '2027-01-02', to: '2027-01-01' }],
    ['ELCHI', '-', { from: '1999-12-31' }],
    ['ELCHI', '-', { to: '2027-02-30' }],
    ['ELCHI', '-', { state: 'FOO' }],
    ['ELCHI', '-', { journalKind: 'X' }],
  ])('%s/%s %j — 400, tranzaksiya ochilmaydi', async (type, ownerId, query) => {
    const ds = noTransaction();
    await expect(
      new FinanceAccountsService(ds as never).entries(
        type,
        ownerId,
        query as never,
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(ds.transaction).not.toHaveBeenCalled();
  });
});

describe('ElchiAccountService', () => {
  const TODAY = '2027-01-17';
  const remittances = new RemittanceService({} as never);
  const svc = new ElchiAccountService(noTransaction() as never, remittances);

  const summaryRow = (over: Record<string, unknown> = {}) => ({
    orders: 7,
    awaitingCount: 5,
    awaitingAmount: '1155000',
    D0_2Count: 2,
    D0_2Amount: '502000',
    D3_7Count: 3,
    D3_7Amount: '653000',
    D8_PLUSCount: 0,
    D8_PLUSAmount: '0',
    lateCount: 3,
    lateAmount: '653000',
    notYetDueCount: 1,
    notYetDueAmount: '251000',
    partialPaidCount: 1,
    partialPaidAmount: '100000',
    mismatchCount: 1,
    mismatchExpected: '251000',
    mismatchPaid: '200000',
    resolvedCount: 1,
    resolvedExpected: '251000',
    resolvedPaid: '200000',
    otherCount: 0,
    otherAmount: '0',
    ...over,
  });

  const runSummary = async (
    query: Record<string, unknown>,
    over: {
      s?: Record<string, unknown>;
      codHold?: string;
      noElchi?: boolean;
    } = {},
  ) => {
    const days = [{ day: TODAY } as RemittanceDayDto];
    const daysIn = jest.spyOn(remittances, 'daysIn').mockResolvedValue(days);
    const rec = recorder((sql) => {
      if (sql.includes("type IN ('ELCHI','COD_CLEARING')"))
        return [
          ...(over.noElchi
            ? []
            : [{ type: 'ELCHI', id: '3', hold: '31000', available: '0' }]),
          {
            type: 'COD_CLEARING',
            id: '5',
            hold: over.codHold ?? '-1768000',
            available: '0',
          },
        ];
      if (sql.includes('COUNT(DISTINCT journal_id)'))
        return [
          {
            lineKind: 'REFUSAL_FEE',
            state: 'HOLD',
            mirror: false,
            orders: 1,
            amount: '20000',
          },
          {
            lineKind: 'HIDDEN_DELIVERY',
            state: 'HOLD',
            mirror: false,
            orders: 1,
            amount: '11000',
          },
          {
            lineKind: 'HIDDEN_DELIVERY',
            state: 'REVERSED',
            mirror: false,
            orders: 1,
            amount: '11000',
          },
          {
            lineKind: 'HIDDEN_DELIVERY',
            state: 'REVERSED',
            mirror: true,
            orders: 1,
            amount: '-11000',
          },
        ];
      if (sql.includes('WITH v AS MATERIALIZED')) return [summaryRow(over.s)];
      throw new Error(`kutilmagan SQL: ${sql}`);
    });
    const result = await svc.summaryIn(rec.q, query as never, TODAY);
    rec.statements.forEach(expectPlaceholders);
    return { result, statements: rec.statements, daysIn, q: rec.q, days };
  };

  it('S3: /late mexanizmi yosh shartisiz, guruh late_days bo‘yicha, parametrlar [null, null, today]', async () => {
    const sql = elchiSummarySql();
    expect(sql).toContain(lateCandidatesSql('$3', true));
    expect(sql).not.toContain('cj.occurred_at');
    expect(sql).toContain(ageBucketSql('b.late_days'));
    const { statements } = await runSummary({});
    expect(statements.find((s) => s.sql === sql)!.params).toEqual([
      null,
      null,
      TODAY,
    ]);
    // har ustun alohida nomli (node-pg bir xil nomlarni yo‘qotadi)
    const outer = sql.slice(sql.lastIndexOf('SELECT COUNT(*)::int AS orders'));
    const aliases = [
      ...outer.matchAll(/ AS "?([A-Za-z_0-9]+)"?\s*(?:,|\n\s*FROM v)/g),
    ].map((m) => m[1]);
    expect(aliases.length).toBeGreaterThan(20);
    expect(new Set(aliases).size).toBe(aliases.length);
  });

  it('kutilayotgan, guruhlar, kechikkanlar va ko‘prik (unexplained 0); o‘tkazmalar — daysIn o‘sha q va oyna bilan', async () => {
    const { result, daysIn, q, days } = await runSummary({});
    expect(daysIn).toHaveBeenCalledWith(
      q,
      { from: '2026-12-19', to: TODAY },
      TODAY,
    );
    expect(result.today).toBe(TODAY);
    expect(result.transfers).toEqual({ from: '2026-12-19', to: TODAY, days });
    expect(result.awaiting).toEqual({
      count: 5,
      amount: 1155000,
      buckets: [
        {
          bucket: 'D0_2',
          minDays: 0,
          maxDays: 2,
          late: false,
          count: 2,
          amount: 502000,
        },
        {
          bucket: 'D3_7',
          minDays: 3,
          maxDays: 7,
          late: true,
          count: 3,
          amount: 653000,
        },
        {
          bucket: 'D8_PLUS',
          minDays: 8,
          maxDays: null,
          late: true,
          count: 0,
          amount: 0,
        },
      ],
      late: { count: 3, amount: 653000 },
      notYetDue: { count: 1, amount: 251000 },
    });
    expect(result.ledger).toEqual({
      codHold: 1768000,
      hiddenDeliveryHold: 11000,
      expected: 1757000,
      orders: 7,
      outstanding: 1155000,
      partialPaid: { count: 1, amount: 100000 },
      mismatch: { count: 1, expected: 251000, paid: 200000 },
      resolved: { count: 1, expected: 251000, paid: 200000 },
      other: { count: 0, amount: 0 },
      unexplained: 0,
    });
    expect(result.balance).toEqual({
      accountId: '3',
      hold: 31000,
      available: 0,
      reversed: 11000,
      balance: 31000,
      lines: [
        {
          lineKind: 'HIDDEN_DELIVERY',
          state: 'HOLD',
          orders: 1,
          amount: 11000,
        },
        {
          lineKind: 'HIDDEN_DELIVERY',
          state: 'REVERSED',
          orders: 1,
          amount: 11000,
        },
        { lineKind: 'REFUSAL_FEE', state: 'HOLD', orders: 1, amount: 20000 },
      ],
      ok: true,
    });
    const buckets = result.awaiting.buckets;
    expect(buckets[1].count + buckets[2].count).toBe(
      result.awaiting.late.count,
    );
  });

  it('kesh siljishi — unexplained ≠ 0; ELCHI hisobi yo‘q — S2 yuborilmaydi, balans nollar', async () => {
    expect(
      (await runSummary({}, { codHold: '-1768005' })).result.ledger.unexplained,
    ).toBe(5);
    const { result, statements } = await runSummary({}, { noElchi: true });
    expect(
      statements.some((s) => s.sql.includes('COUNT(DISTINCT journal_id)')),
    ).toBe(false);
    expect(result.balance).toEqual({
      accountId: null,
      hold: 0,
      available: 0,
      reversed: 0,
      balance: 0,
      lines: [],
      ok: true,
    });
  });

  it('elchiWindow: default to − 29; MIN_DAY dan oldin emas; from > to va 366 kundan uzun — 400', () => {
    expect(elchiWindow({}, TODAY)).toEqual(['2026-12-19', TODAY]);
    expect(elchiWindow({ to: '2027-01-05' }, TODAY)).toEqual([
      '2026-12-07',
      '2027-01-05',
    ]);
    expect(elchiWindow({ to: '2000-01-10' }, TODAY)).toEqual([
      '2000-01-01',
      '2000-01-10',
    ]);
    expect(() => elchiWindow({ from: '2027-01-18' }, TODAY)).toThrow(
      'from > to',
    );
    expect(() => elchiWindow({ from: '2025-01-01' }, TODAY)).toThrow('366');
    expect(() => elchiWindow({ to: '2027-1-1' }, TODAY)).toThrow(
      'to: YYYY-MM-DD',
    );
  });

  it('parcels: holat, havola kuni, guruh filtri $4 va qidiruv $5; sahifa oxiridan keyin — alohida COUNT', async () => {
    const row = (over: Record<string, unknown>) => ({
      src: 'R',
      id: '31',
      sort_id: '31',
      order_id: 'B1',
      order_number: 'L-B1',
      shipment_id: 'SB1',
      product_name: 'Simsiz quloqchin',
      delivery_point: 'CENTER',
      view_state: 'DIFF',
      match_state: 'PARTIAL',
      finished_at: new Date(NOW),
      finished_on: '2027-01-12',
      age_days: 5,
      bucket: 'D3_7',
      sverka_day: '2027-01-16',
      late_days: 5,
      expected_amount: '251000',
      market_paid_amount: '100000',
      remaining: '151000',
      system_collected: '291000',
      system_elchi_fee: '40000',
      total: 3,
      ...over,
    });
    const rec = recorder((sql) =>
      sql.includes('COUNT(*) OVER ()')
        ? [
            row({}),
            row({ view_state: 'PENDING', match_state: 'PENDING' }),
            row({
              src: 'U',
              id: 'awaiting-A1',
              market_paid_amount: null,
              delivery_point: null,
              late_days: null,
            }),
          ]
        : [],
    );
    const page = await svc.parcelsIn(
      rec.q,
      { bucket: ElchiAgeBucket.D3_7, search: 'L-B1' },
      TODAY,
    );
    rec.statements.forEach(expectPlaceholders);
    expect(rec.statements[0].params).toEqual([
      null,
      null,
      TODAY,
      'D3_7',
      'L-B1',
    ]);
    expect(
      page.items.map((p) => [
        p.state,
        p.remittanceItemId,
        p.paidAmount,
        p.deliveryMode,
        p.lateDays,
      ]),
    ).toEqual([
      ['PARTIAL', '31', 100000, 'CENTER', 5],
      ['PENDING', '31', 100000, 'CENTER', 5],
      ['NOT_REPORTED', null, 0, null, null],
    ]);
    expect(page.items[0]).toMatchObject({
      orderId: 'B1',
      finishedOn: '2027-01-12',
      ageDays: 5,
      bucket: 'D3_7',
      sverkaDay: '2027-01-16',
      expectedAmount: 251000,
      remaining: 151000,
      systemCollected: 291000,
      systemElchiFee: 40000,
    });
    expect(page).toMatchObject({ total: 3, page: 1, limit: 20, totalPages: 1 });

    const empty = recorder((sql) =>
      sql.includes('COUNT(*) OVER ()') ? [] : [{ total: 3 }],
    );
    expect(await svc.parcelsIn(empty.q, { page: 5 }, TODAY)).toEqual({
      items: [],
      total: 3,
      page: 5,
      limit: 20,
      totalPages: 1,
    });
    expect(empty.statements).toHaveLength(2);
    empty.statements.forEach(expectPlaceholders);
  });

  it('tariffGaps: jami va sahifa bitta statementda; bo‘sh sahifada ham jami; maydonlar hisobi', async () => {
    const head = {
      s_orders: 2,
      s_gap: '13000',
      s_matched_count: 1,
      s_matched_amount: '1000',
      s_open_count: 1,
      s_open_amount: '12000',
      s_unknown: 0,
      s_projection_mismatch: 0,
      t_total: 2,
    };
    const rec = recorder(() => [
      {
        ...head,
        order_id: 'I1',
        order_number: 'L-I1',
        shipment_id: null,
        product_name: null,
        matched: false,
        returned: false,
        occurred_at: new Date(NOW),
        received_at: null,
        gross: '262000',
        hidden: '11000',
        cod_amount: '292000',
        elchi_tariff: '40000',
        projected_gap: '1000',
        actual_gap: null,
        gap: '1000',
      },
    ]);
    const page = await svc.tariffGapsIn(
      rec.q,
      { state: 'OPEN' as never },
      TODAY,
    );
    rec.statements.forEach(expectPlaceholders);
    expect(rec.statements[0].params).toEqual([
      '2026-12-19',
      TODAY,
      'OPEN',
      null,
    ]);
    expect(page.items).toEqual([
      {
        orderId: 'I1',
        orderNumber: 'L-I1',
        shipmentId: null,
        productName: null,
        state: 'OPEN',
        returned: false,
        finishedAt: new Date(NOW),
        receivedAt: null,
        gross: 262000,
        ledgerHidden: 11000,
        codAmount: 292000,
        elchiTariff: 40000,
        visibleDelivery: 30000,
        elchiKeptFromGoods: 10000,
        projectedGap: 1000,
        actualGap: null,
        gap: 1000,
      },
    ]);
    expect(page.summary).toEqual({
      orders: 2,
      gapAmount: 13000,
      matched: { count: 1, amount: 1000 },
      open: { count: 1, amount: 12000 },
      unknownCount: 0,
      projectionMismatchCount: 0,
    });

    const nulls = Object.fromEntries(
      ['order_id', 'order_number', 'matched', 'gap'].map((k) => [k, null]),
    );
    const past = recorder(() => [{ ...head, ...nulls }]);
    expect(await svc.tariffGapsIn(past.q, { page: 9 }, TODAY)).toMatchObject({
      from: '2026-12-19',
      to: TODAY,
      items: [],
      total: 2,
      page: 9,
      summary: { orders: 2 },
    });
  });

  it.each([
    ['parcels', { bucket: '8+' }],
    ['parcels', { page: 1e300 }],
    ['tariffGaps', { state: 'FOO' }],
    ['tariffGaps', { from: '2027-01-18' }],
    ['summary', { from: '2020-01-01' }],
    ['summary', { to: '0000-01-01' }],
  ])('%s %j — 400, tranzaksiya ochilmaydi', async (method, query) => {
    const ds = noTransaction();
    const s = new ElchiAccountService(ds as never, remittances);
    await expect(
      (
        s as unknown as Record<
          string,
          (q: unknown, t: string) => Promise<unknown>
        >
      )[method](query, TODAY),
    ).rejects.toMatchObject({ status: 400 });
    expect(ds.transaction).not.toHaveBeenCalled();
  });
});

describe('muddat (readWithTimeout)', () => {
  /** Soxta DataSource: tranzaksiya ichidagi manager — faqat yozib oladi. */
  const fakeDs = () => {
    const query = jest.fn(async (_sql: string) => []);
    const ds = {
      transaction: async (_iso: string, run: (m: unknown) => unknown) =>
        run({ query }),
    };
    return { query, ds: ds as never };
  };
  /** Muddat soati: boshlanish 0, keyin 10 s — 8 s muddat tugagan. */
  const expire = (proto: object) => {
    let calls = 0;
    jest
      .spyOn(proto as never, 'clockMs' as never)
      .mockImplementation((() => (++calls <= 1 ? 0 : 10_000)) as never);
  };

  it('hisoblar: muddat tugasa — 503 RECONCILIATION_TIMEOUT, statement yuborilmaydi', async () => {
    expire(FinanceAccountsService.prototype);
    const { query, ds } = fakeDs();
    await expect(new FinanceAccountsService(ds).overview({})).rejects.toThrow(
      readTimeoutError(),
    );
    expect(query.mock.calls.map((c) => c[0])).toEqual(['SET LOCAL jit = off']);
  });

  it('Elchi hisobi: muddat tugasa — 503, statement yuborilmaydi', async () => {
    expire(ElchiAccountService.prototype);
    const { query, ds } = fakeDs();
    const svc = new ElchiAccountService(ds, new RemittanceService(ds));
    await expect(svc.summary({}, '2027-01-17')).rejects.toThrow(
      readTimeoutError(),
    );
    expect(query.mock.calls.map((c) => c[0])).toEqual(['SET LOCAL jit = off']);
  });
});

describe('ELCHI_AGE_BUCKETS ↔ LATE_AFTER_DAYS (Elchi hisobi)', () => {
  it('D3_7 kechikkanlardan boshlanadi', () => {
    expect(ELCHI_AGE_BUCKETS[1].minDays).toBe(LATE_AFTER_DAYS + 1);
  });
});
