import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  LeadOrderStatus,
  OutboxEvent,
  OutboxService,
  sealPinfl,
  tashkentDate,
  TURNOVER_THRESHOLD_EVENT,
  TurnoverYearStatus,
} from '@app/common';
import { FINANCE_DB } from '../database';
import { FinanceOutboxRelayService } from '../finance-outbox-relay.service';
import { BalanceCheckService } from './balance-check.service';
import { FinanceSettingsService } from './finance-settings.service';
import { LedgerService } from './ledger.service';
import { orderEvent } from './order-events.samples';
import { SelfEmployedService } from './self-employed.service';
import { TaxWithholdingService } from './tax-withholding.service';
import {
  turnoverTax,
  TurnoverTaxService,
  yearStatus,
} from './turnover-tax.service';
import { WithdrawalService } from './withdrawal.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** Session advisory lock: finance sxemasi testlari ketma-ket. */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;
const KEY = 'k'.repeat(40);

describe('turnoverTax', () => {
  it.each([
    [10_000_000, 4, 400_000], // TC1
    [10_000_001, 4, 400_001], // 400 000,04 → yuqoriga
    [25, 4, 1],
    [1, 4, 1],
    [0, 4, 0],
    [-500_000, 4, 0],
    [10_000_000, 0, 0],
    [999_999_999_999, 4, 40_000_000_000],
  ])('baza %i, stavka %i%% → %i', (base, percent, tax) => {
    expect(turnoverTax(base, percent)).toBe(tax);
  });
});

describe('yearStatus', () => {
  const LIMIT = 5_000_000_000;
  const at = (...bases: number[]) =>
    yearStatus(
      bases.map((base, i) => ({
        month: `2026-${String(i + 1).padStart(2, '0')}`,
        base,
      })),
      () => LIMIT,
      80,
    );

  it('ogohlantirish 4 mlrd ga yetganda, chegara — 5 mlrd dan oshganda', () => {
    expect(at(3_999_999_999)).toMatchObject({
      status: TurnoverYearStatus.OK,
      warningAmount: 4_000_000_000,
      usedPercent: 79.9,
    });
    expect(at(1_000_000_000, 3_000_000_000)).toMatchObject({
      status: TurnoverYearStatus.WARNING,
      revenue: 4_000_000_000,
      usedPercent: 80,
      vatRequired: false,
    });
    expect(at(LIMIT)).toMatchObject({
      status: TurnoverYearStatus.WARNING,
      vatRequired: false,
      exceededMonth: null,
    });
    expect(at(LIMIT, 1)).toMatchObject({
      status: TurnoverYearStatus.EXCEEDED,
      vatRequired: true,
      exceededMonth: '2026-02',
    });
  });

  it('chegara yil o‘rtasida oshirilsa, oldin oshgan oy saqlanadi', () => {
    const months = [
      { month: '2026-05', base: LIMIT + 1 },
      { month: '2026-06', base: 0 },
    ];
    expect(
      yearStatus(months, (m) => (m === '2026-05' ? LIMIT : 2 * LIMIT), 80),
    ).toMatchObject({
      limit: 2 * LIMIT,
      status: TurnoverYearStatus.EXCEEDED,
      vatRequired: true,
      exceededMonth: '2026-05',
    });
  });

  it('oshgandan keyingi qaytarish QQS belgisini o‘chirmaydi; manfiy tushum — 0%', () => {
    expect(at(LIMIT + 10, -100)).toMatchObject({
      revenue: LIMIT - 90,
      status: TurnoverYearStatus.EXCEEDED,
      vatRequired: true,
      exceededMonth: '2026-01',
    });
    expect(at(-5)).toMatchObject({
      status: TurnoverYearStatus.OK,
      usedPercent: 0,
    });
  });
});

/** BE-104 (MOL-8): haqiqiy PostgreSQL, BE-22 ledger va BE-23 pul yechish orqali. */
describePostgres('BE-104 aylanma solig‘i (PostgreSQL)', () => {
  let ds: DataSource;
  let lock: Client | undefined;
  let ledger: LedgerService;
  let svc: TurnoverTaxService;
  let clock: Date;
  let seq = 0;

  /** Toshkent vaqti → ISO. */
  const tk = (local: string) => new Date(`${local}+05:00`).toISOString();

  /** Yetkazilgan buyurtma: platforma xizmati = `platform` so‘m. */
  const deliver = async (
    platform: number,
    at: string,
    over: { markup?: number; site?: boolean } = {},
  ) => {
    const orderId = String(1000 + ++seq);
    const approved = 140_000 + 65_000 + 12_000 + platform;
    await ledger.onOrderStatusChanged(
      orderEvent(
        {
          eventId: `d-${orderId}`,
          orderId,
          leadId: String(9000 + seq),
          affiliateId: over.site ? undefined : '42',
          source: over.site ? 'SITE' : 'LANDING',
          occurredAt: tk(at),
        },
        {
          approvedPrice: approved,
          salePrice: approved + (over.markup ?? 0),
          basePrice: 140_000,
          split: {
            affiliateFee: 65_000,
            callCenterFee: 12_000,
            hiddenDelivery: 0,
          },
        },
      ),
    );
    const [row] = (await ds.query(
      `SELECT id FROM finance.journal WHERE kind = 'ORDER_DELIVERED' AND order_id = $1`,
      [orderId],
    )) as unknown[];
    expect(row).toBeDefined();
    return orderId;
  };

  const giveBack = async (orderId: string, at: string) => {
    await ledger.onOrderReturned({
      eventId: `r-${orderId}`,
      orderId,
      returnRequestId: `rr-${orderId}`,
      items: [{ productId: '88', quantity: 1 }],
      occurredAt: tk(at),
    } as never);
    const [row] = (await ds.query(
      `SELECT id FROM finance.journal WHERE kind = 'ORDER_REVERSAL' AND order_id = $1`,
      [orderId],
    )) as unknown[];
    expect(row).toBeDefined();
  };

  const refuse = (at: string) => {
    const orderId = String(1000 + ++seq);
    return ledger.onOrderStatusChanged(
      orderEvent({
        eventId: `x-${orderId}`,
        orderId,
        status: LeadOrderStatus.REFUSED,
        occurredAt: tk(at),
      }),
    );
  };

  const line = (
    r: Awaited<ReturnType<TurnoverTaxService['report']>>,
    kind: string,
  ) => r.lines.find((l) => String(l.lineKind) === kind);

  const events = async () =>
    (
      (await ds.query(
        `SELECT payload FROM finance.outbox_event WHERE event_type = $1 ORDER BY id`,
        [TURNOVER_THRESHOLD_EVENT],
      )) as Array<{ payload: Record<string, unknown> }>
    ).map((r) => r.payload);

  beforeAll(async () => {
    if (!new URL(url!).pathname.endsWith('_finance_test'))
      throw new Error(
        'FINANCE_TEST_DATABASE_URL nomi _finance_test bilan tugashi kerak',
      );
    lock = new Client({ connectionString: url });
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock($1)', [FINANCE_SCHEMA_TEST_LOCK]);
    await lock.query('DROP SCHEMA IF EXISTS finance CASCADE');
    await lock.query('CREATE SCHEMA finance');
    ds = await new DataSource({
      type: 'postgres',
      url,
      schema: 'finance',
      entities: FINANCE_DB.entities,
      migrations: FINANCE_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    ledger = new LedgerService(ds);
    svc = new (class extends TurnoverTaxService {
      protected override now() {
        return clock;
      }
    })(ds, new TaxWithholdingService(ds));
  }, 300_000);

  beforeEach(async () => {
    clock = new Date(tk('2026-12-31T12:00:00'));
    await ds.query(`TRUNCATE finance.withdrawal_approval, finance.withdrawal_request,
      finance.affiliate_payout_profile, finance.self_employed_application, finance.ledger_entry, finance.journal,
      finance.remittance_item, finance.elchi_remittance, finance.processed_event, finance.event_failure,
      finance.outbox_event, finance.text_setting, finance.turnover_alert CASCADE`);
    await ds.query(`DELETE FROM finance.account WHERE owner_id <> ''`);
    await ds.query(
      `UPDATE finance.account SET hold_balance = 0, available_balance = 0`,
    );
    await ds.query(
      `DELETE FROM finance.setting WHERE changed_by IS DISTINCT FROM 'migration BE-104' AND key <> 'refusal_fee' AND key <> 'withdrawal_min'`,
    );
  });

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS finance CASCADE');
      await ds.destroy();
    }
    await lock?.end();
  });

  it('TC1: oyda platforma ulushi 10 000 000 → aylanma solig‘i 400 000 (4%); baza GMV emas', async () => {
    await deliver(6_000_000, '2026-12-05T10:00:00');
    await deliver(4_000_000, '2026-12-20T10:00:00');
    const r = await svc.report({ month: '2026-12' });
    expect(r).toMatchObject({
      month: '2026-12',
      base: 10_000_000,
      ratePercent: 4,
      tax: 400_000,
      excluded: { refusalFee: 0, callCenter: 24_000 },
      reconciliation: { ok: true },
    });
    expect(line(r, 'PLATFORM_SERVICE')).toEqual({
      lineKind: 'PLATFORM_SERVICE',
      accrued: 10_000_000,
      reversed: 0,
      amount: 10_000_000,
    });
    expect(r.year).toMatchObject({
      year: '2026',
      revenue: 10_000_000,
      limit: 5_000_000_000,
      warningPercent: 80,
      warningAmount: 4_000_000_000,
      status: 'OK',
      vatRequired: false,
      alertedAt: null,
    });
  });

  it('tarkib: ustama 15%, sayt sotuvi haqi, yaxlitlash bazada; rad to‘lovi — xarajat, bazani kamaytirmaydi', async () => {
    await deliver(34_000, '2026-12-05T10:00:00', { markup: 25_000 }); // 15% = 3 750
    await deliver(34_000, '2026-12-06T10:00:00', {
      site: true,
      markup: 10_000,
    });
    await refuse('2026-12-07T10:00:00');
    const account = (type: string) =>
      `(SELECT id FROM finance.account WHERE type = '${type}')`;
    // BE-54 yaxlitlash qoldig‘i — Elchi hisob-kitobi jurnalida
    await ds.query(
      `WITH j AS (INSERT INTO finance.journal (kind, reference_id, order_id, gross_amount, event_id, occurred_at)
                  VALUES ('ELCHI_SETTLEMENT', 'round', 'round', 1000, 'round', $1) RETURNING id)
       INSERT INTO finance.ledger_entry (journal_id, account_id, line_kind, amount, state)
       SELECT j.id, ${account('PLATFORM_SERVICE')}, 'DELIVERY_ROUNDING', 1000, 'AVAILABLE' FROM j
       UNION ALL SELECT j.id, ${account('COD_CLEARING')}, 'DELIVERY_ROUNDING', -1000, 'AVAILABLE' FROM j`,
      [tk('2026-12-08T10:00:00')],
    );
    await ds.query(
      `UPDATE finance.account SET available_balance = available_balance + CASE type WHEN 'PLATFORM_SERVICE' THEN 1000 ELSE -1000 END
        WHERE type IN ('PLATFORM_SERVICE', 'COD_CLEARING')`,
    );
    const r = await svc.report({ month: '2026-12' });
    expect(
      Object.fromEntries(r.lines.map((l) => [l.lineKind, l.amount])),
    ).toEqual({
      PLATFORM_SERVICE: 68_000,
      PLATFORM_MARKUP: 3_750 + 1_500,
      AFFILIATE_FEE: 65_000,
      AFFILIATE_MARKUP: 8_500,
      DELIVERY_ROUNDING: 1_000,
      STORAGE_FEE: 0,
      EARLY_PAYMENT_FEE: 0,
    });
    const base = 68_000 + 5_250 + 65_000 + 8_500 + 1_000;
    expect(r.base).toBe(base);
    expect(r.excluded.refusalFee).toBe(-20_000);
    expect(r.reconciliation.platform).toEqual({
      report: base - 20_000,
      ledger: base - 20_000,
      diff: 0,
      ok: true,
    });
    expect((await new BalanceCheckService(ds).run()).ok).toBe(true);
  });

  it('qaytarish: asl yozuv yetkazilgan oyida qoladi, ayirma — qaytarilgan oyda; o‘sha oyda qaytsa — 0', async () => {
    const november = await deliver(1_000_000, '2026-11-20T10:00:00');
    await deliver(3_000_000, '2026-12-02T10:00:00');
    const same = await deliver(500_000, '2026-12-03T10:00:00');
    await giveBack(november, '2026-12-04T10:00:00');
    await giveBack(same, '2026-12-05T10:00:00');
    const nov = await svc.report({ month: '2026-11' });
    expect(nov).toMatchObject({ base: 1_000_000, tax: 40_000 });
    const dec = await svc.report({ month: '2026-12' });
    expect(line(dec, 'PLATFORM_SERVICE')).toMatchObject({
      accrued: 3_500_000,
      reversed: -1_500_000,
      amount: 2_000_000,
    });
    expect(dec).toMatchObject({
      base: 2_000_000,
      tax: 80_000,
      reconciliation: { ok: true },
      year: { revenue: 3_000_000 },
    });
  });

  it('faqat qaytarish bo‘lgan oy: baza manfiy, soliq 0, yillik tushum kamayadi', async () => {
    const id = await deliver(1_000_000, '2026-11-20T10:00:00');
    await giveBack(id, '2026-12-04T10:00:00');
    const r = await svc.report({ month: '2026-12' });
    expect(r).toMatchObject({
      base: -1_000_000,
      tax: 0,
      reconciliation: { ok: true },
      year: { revenue: 0 },
    });
  });

  it('oy va yil chegarasi — Toshkent vaqti (23:59:59 va 00:00)', async () => {
    await deliver(1_000_000, '2025-12-31T23:59:59');
    await deliver(2_000_000, '2026-01-01T00:00:00');
    await deliver(3_000_000, '2026-01-31T23:59:59');
    await deliver(4_000_000, '2026-02-01T00:00:00');
    expect((await svc.report({ month: '2025-12' })).base).toBe(1_000_000);
    expect((await svc.report({ month: '2026-01' })).base).toBe(5_000_000);
    const feb = await svc.report({ month: '2026-02' });
    expect(feb.base).toBe(4_000_000);
    expect(feb.year.revenue).toBe(9_000_000);
    expect(feb.year.months.map((m) => [m.month, m.base, m.tax])).toEqual([
      ['2026-01', 5_000_000, 200_000],
      ['2026-02', 4_000_000, 160_000],
    ]);
  });

  it('bo‘sh oy — nollar, solishtiruv mos; tugamagan oy `closed: false`; kelajak oy va noto‘g‘ri oy — 400', async () => {
    const r = await svc.report({ month: '2026-12' });
    expect(r).toMatchObject({
      closed: false,
      base: 0,
      tax: 0,
      withholding: { payments: 0, gross: 0, tax: 0 },
      lateEntries: { count: 0, amount: 0 },
      reconciliation: { ok: true },
    });
    expect(r.lines).toHaveLength(7);
    expect(r.year.months).toHaveLength(12);
    clock = new Date(tk('2027-01-01T00:00:00'));
    expect((await svc.report({ month: '2026-12' })).closed).toBe(true);
    await expect(svc.report({ month: '2027-02' })).rejects.toThrow(
      'kelajakdagi oy',
    );
    await expect(svc.report({ month: '2026-13' })).rejects.toThrow('YYYY-MM');
  });

  it('oy tugagandan keyin yozilgan qatorlar ko‘rinadi (kech kelgan hodisa)', async () => {
    await deliver(1_000_000, '2026-11-20T10:00:00');
    const late = await deliver(700_000, '2026-11-30T23:00:00');
    await ds.query(
      `UPDATE finance.ledger_entry e SET created_at = CASE WHEN j.order_id = $1 THEN $2::timestamptz ELSE j.occurred_at END
         FROM finance.journal j WHERE j.id = e.journal_id`,
      [late, tk('2026-12-01T00:00:00')],
    );
    expect(await svc.report({ month: '2026-11' })).toMatchObject({
      base: 1_700_000,
      lateEntries: { count: 1, amount: 700_000 },
    });
  });

  it('stavka: oy oxirida amaldagisi; 1-yanvar 00:00 dagi yangisi dekabrga ta’sir qilmaydi; chegara ham sozlamadan', async () => {
    await deliver(1_000_000, '2026-11-10T10:00:00');
    await deliver(1_000_000, '2026-12-10T10:00:00');
    await deliver(1_000_000, '2027-01-10T10:00:00');
    await ds.query(
      `INSERT INTO finance.setting (key, value, effective_from, changed_by) VALUES
         ('turnover_tax_percent', 3, $1, 'user:7'), ('turnover_tax_percent', 2, $2, 'user:7'),
         ('vat_turnover_limit', 1000000, $2, 'user:7')`,
      [tk('2026-12-15T00:00:00'), tk('2027-01-01T00:00:00')],
    );
    clock = new Date(tk('2027-01-20T00:00:00'));
    const dec = await svc.report({ month: '2026-12' });
    expect(dec).toMatchObject({ ratePercent: 3, tax: 30_000 });
    expect(dec.year.limit).toBe(5_000_000_000);
    expect(dec.year.months[10]).toMatchObject({ ratePercent: 4, tax: 40_000 });
    const jan = await svc.report({ month: '2027-01' });
    expect(jan).toMatchObject({
      ratePercent: 2,
      tax: 20_000,
      year: { limit: 1_000_000, status: 'WARNING', vatRequired: false },
    });
  });

  it('qabul mezoni: ushlangan 1% = TAX hisobi = BE-63 reestri; ikki soliq aralashmaydi; farq ko‘rinadi', async () => {
    const month = tashkentDate(new Date()).slice(0, 7);
    clock = new Date();
    const withdrawals = new WithdrawalService(ds, ledger);
    const selfEmployed = new SelfEmployedService(ds, {
      get: (k: string) => (k === 'SELF_EMPLOYED_SECRET_KEY' ? KEY : undefined),
    } as never);
    const now = new Date().toISOString();
    const event = orderEvent(
      { eventId: 'big', orderId: 'big', affiliateId: '42', occurredAt: now },
      {
        approvedPrice: 1_186_000,
        salePrice: 1_186_000,
        split: {
          affiliateFee: 1_000_000,
          callCenterFee: 12_000,
          hiddenDelivery: 0,
        },
      },
    );
    await ledger.onOrderStatusChanged(event);
    await ledger.onRemittance({
      schemaVersion: 2,
      eventId: 'rem-big',
      orderId: 'big',
      shipmentId: 's-big',
      elchiStatus: 'paid',
      collectedFromCustomer: 1_226_000,
      elchiFee: 40_000,
      marketPaidAmount: 1_186_000,
      occurredAt: now,
    });
    const { id: application } = await selfEmployed.submit({
      affiliateId: '42',
      pinflSealed: sealPinfl('31234567890123', KEY),
      fullName: 'Aliyev Vali',
      document: null,
    });
    await selfEmployed.approve({
      id: application,
      reviewerId: '7',
      currentFullName: 'Aliyev Vali',
    });
    const { id } = await withdrawals.create({
      affiliateId: '42',
      amount: 600_000,
    });
    await withdrawals.approve({
      id,
      approverId: '7',
      currentFullName: 'Aliyev Vali',
    });
    await withdrawals.markPaid({ id, paidBy: '7' });

    const r = await svc.report({ month });
    const registry = await new TaxWithholdingService(ds).registry({ month });
    expect(r).toMatchObject({
      base: 34_000,
      tax: 1_360,
      withholding: { payments: 1, gross: 600_000, tax: 6_000 },
      reconciliation: {
        tax: { report: 6_000, ledger: 6_000, diff: 0, ok: true },
        platform: { report: 34_000, ledger: 34_000, diff: 0, ok: true },
        ok: true,
      },
    });
    expect(r.withholding.tax).toBe(registry.ledger.taxEntriesSum);

    // anomaliya: ledgerda to‘lov bor, so‘rov PAID emas
    await ds.query(
      `UPDATE finance.withdrawal_request SET status = 'REJECTED', reject_reason = 'x', rejected_at = now() WHERE id = $1`,
      [id],
    );
    expect((await svc.report({ month })).reconciliation).toMatchObject({
      tax: { report: 0, ledger: 6_000, diff: 6_000, ok: false },
      ok: false,
    });
  });

  it('platforma hisobi mos kelmasa — ok: false: hisobotga noma’lum qator turi yoki siljigan balans', async () => {
    const id = await deliver(1_000_000, '2026-12-05T10:00:00');
    await ds.query(
      `UPDATE finance.account SET hold_balance = hold_balance + 5 WHERE type = 'PLATFORM_SERVICE'`,
    );
    expect(
      (await svc.report({ month: '2026-12' })).reconciliation.platform,
    ).toEqual({
      report: 1_000_000,
      ledger: 1_000_000,
      diff: 0,
      ok: false,
    });
    await ds.query(
      `UPDATE finance.ledger_entry e SET line_kind = 'ELCHI_KEPT'
         FROM finance.journal j, finance.account a
        WHERE j.id = e.journal_id AND a.id = e.account_id AND j.order_id = $1 AND a.type = 'PLATFORM_SERVICE'`,
      [id],
    );
    expect(await svc.report({ month: '2026-12' })).toMatchObject({
      base: 0,
      reconciliation: {
        platform: { report: 0, ledger: 1_000_000, diff: 1_000_000, ok: false },
        ok: false,
      },
    });
  });

  it('yaxlitlash qoldig‘i haqiqiy Elchi o‘tkazmasidan; qaytarilsa ham bazada qoladi (BE-54 ochiq savoli)', async () => {
    const at = '2026-12-05T10:00:00';
    const orderId = String(1000 + ++seq);
    await ledger.onOrderStatusChanged(
      orderEvent(
        { eventId: `d-${orderId}`, orderId, occurredAt: tk(at) },
        {
          approvedPrice: 262_000,
          salePrice: 262_000,
          split: {
            affiliateFee: 65_000,
            callCenterFee: 12_000,
            hiddenDelivery: 11_000,
          },
        },
      ),
    );
    clock = new Date();
    const month = tashkentDate(clock).slice(0, 7);
    await ledger.onRemittance({
      schemaVersion: 2,
      eventId: `rem-${orderId}`,
      orderId,
      shipmentId: `s-${orderId}`,
      elchiStatus: 'paid',
      collectedFromCustomer: 292_000,
      elchiFee: 40_000,
      marketPaidAmount: 252_000,
      occurredAt: clock.toISOString(),
    });
    const rounding = async () =>
      line(await svc.report({ month }), 'DELIVERY_ROUNDING')?.amount;
    expect(await rounding()).toBe(1_000);
    await giveBack(orderId, '2026-12-06T10:00:00');
    expect(await rounding()).toBe(1_000);
  });

  it('ledgerga yozilmay qolgan hodisa ko‘rinadi (baza to‘liq emas); keyin yozilsa — yo‘qoladi', async () => {
    const bad = orderEvent(
      { eventId: 'bad', orderId: 'bad', occurredAt: tk('2026-12-31T00:00:00') },
      { split: undefined },
    );
    await ledger.onOrderStatusChanged(bad);
    await ledger.onOrderStatusChanged(bad); // takror xato — bitta buyurtma
    const returned = await deliver(1_000_000, '2026-11-05T10:00:00');
    // qisman qaytarish yozilmaydi (SplitError)
    await ledger.onOrderReturned({
      eventId: 'part',
      orderId: returned,
      returnRequestId: 'part',
      items: [{ productId: '88', quantity: 2 }],
      occurredAt: tk('2026-11-30T23:59:59'),
    } as never);
    expect(
      (await svc.report({ month: '2026-12' })).reconciliation,
    ).toMatchObject({ failedOrders: 1, platform: { ok: true }, ok: false });
    expect(
      (await svc.report({ month: '2026-11' })).reconciliation.failedOrders,
    ).toBe(1);
    await ledger.onOrderStatusChanged(
      orderEvent({
        eventId: 'good',
        orderId: 'bad',
        occurredAt: tk('2026-12-31T00:00:00'),
      }),
    );
    expect(await svc.report({ month: '2026-12' })).toMatchObject({
      base: 34_000,
      reconciliation: { failedOrders: 0, ok: true },
    });
  });

  it('ochiq oy: hali kuchga kirmagan sozlama ishlatilmaydi, kunlik tekshiruv bilan bir xil', async () => {
    clock = new Date(tk('2026-12-10T12:00:00'));
    await deliver(1_000_000, '2026-12-05T10:00:00');
    await ds.query(
      `INSERT INTO finance.setting (key, value, effective_from, changed_by) VALUES
         ('turnover_tax_percent', 9, $1, 'user:7'), ('vat_turnover_limit', 1000000, $1, 'user:7')`,
      [tk('2026-12-11T00:00:00')],
    );
    expect(await svc.report({ month: '2026-12' })).toMatchObject({
      ratePercent: 4,
      year: { limit: 5_000_000_000, status: 'OK' },
    });
    await expect(svc.checkThreshold()).resolves.toEqual([]);
    clock = new Date(tk('2026-12-11T00:00:00'));
    expect(await svc.report({ month: '2026-12' })).toMatchObject({
      ratePercent: 9,
      year: { limit: 1_000_000, status: 'WARNING' },
    });
    await expect(svc.checkThreshold()).resolves.toEqual([2026]);
  });

  describe('TC2: yillik ogohlantirish', () => {
    it('4 mlrd ga yetmaguncha — yo‘q; yetganda bitta hodisa; shu yilda ikkinchisi yo‘q; outboxdan notification ga ketadi', async () => {
      clock = new Date(tk('2026-12-10T08:30:00'));
      await deliver(3_999_999_999, '2026-05-05T10:00:00');
      await deliver(900_000_000, '2025-12-31T23:59:59'); // o‘tgan yil
      await expect(svc.checkThreshold()).resolves.toEqual([]);
      expect(await events()).toEqual([]);

      await deliver(1, '2026-12-09T10:00:00');
      await svc.daily();
      const payload = {
        eventId: 'turnover-threshold:2026',
        year: '2026',
        revenue: 4_000_000_000,
        limit: 5_000_000_000,
        warningPercent: 80,
      };
      expect(await events()).toEqual([payload]);
      expect(
        (await svc.report({ month: '2026-12' })).year.alertedAt,
      ).not.toBeNull();

      // yana oshdi, chegara o‘zgardi, bir nechta nusxa — yangi xabar yo‘q
      await deliver(2_000_000_000, '2026-12-10T08:00:00');
      await new FinanceSettingsService(ds).set({
        key: 'vat_warning_percent',
        value: 90,
        actorId: '7',
        comment: 'Sinov',
      });
      await Promise.all([
        svc.checkThreshold(),
        svc.checkThreshold(),
        svc.daily(),
      ]);
      expect(await events()).toHaveLength(1);

      const emit = jest.fn((..._args: unknown[]) => of(undefined));
      await new FinanceOutboxRelayService(
        new OutboxService(ds.getRepository(OutboxEvent)),
        {
          emit,
          send: jest.fn(),
          connect: jest.fn(async () => undefined),
        } as never,
      ).relayPending();
      expect(emit.mock.calls).toEqual([
        [TURNOVER_THRESHOLD_EVENT, expect.objectContaining(payload)],
      ]);
    });

    it('bir vaqtda ikki tekshiruv — bitta hodisa', async () => {
      await deliver(4_100_000_000, '2026-05-05T10:00:00');
      const runs = await Promise.all([
        svc.checkThreshold(),
        svc.checkThreshold(),
        svc.checkThreshold(),
      ]);
      expect(runs.flat()).toEqual([2026]);
      expect(await events()).toHaveLength(1);
    });

    it('yanvarda o‘tgan yil ham tekshiriladi, yangi yil noldan; fevralda faqat joriy yil', async () => {
      await deliver(4_500_000_000, '2026-12-31T23:59:59');
      clock = new Date(tk('2027-02-01T08:30:00'));
      await expect(svc.checkThreshold()).resolves.toEqual([]);
      clock = new Date(tk('2027-01-01T08:30:00'));
      await expect(svc.checkThreshold()).resolves.toEqual([2026]);
      await deliver(4_000_000_000, '2027-01-05T10:00:00');
      clock = new Date(tk('2027-01-06T08:30:00'));
      await expect(svc.checkThreshold()).resolves.toEqual([2027]);
      expect((await events()).map((e) => e.year)).toEqual(['2026', '2027']);
    });

    it('yanvarda o‘tgan yil yil oxiridagi chegara bilan tekshiriladi', async () => {
      await deliver(1_000_000, '2026-12-05T10:00:00');
      await ds.query(
        `INSERT INTO finance.setting (key, value, effective_from, changed_by) VALUES ('vat_turnover_limit', 1000000, $1, 'user:7')`,
        [tk('2027-01-01T00:00:00')],
      );
      clock = new Date(tk('2027-01-02T08:30:00'));
      await expect(svc.checkThreshold()).resolves.toEqual([]);
    });

    it('qaytarilgan tushum hisoblanmaydi; GMV emas — faqat platforma ulushi', async () => {
      const id = await deliver(4_200_000_000, '2026-05-05T10:00:00');
      await giveBack(id, '2026-06-05T10:00:00');
      await expect(svc.checkThreshold()).resolves.toEqual([]);
    });
  });
});
