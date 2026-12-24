import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { OrderStatusChangedEvent } from '@app/common';
import { CreateFinanceTables1724673600000 } from '../migrations/1724673600000-create-finance-tables';
import { CreateCodReconciliation1724932800000 } from '../migrations/1724932800000-create-cod-reconciliation';
import { CreatePayoutSchedule1727568000000 } from '../migrations/1727568000000-create-payout-schedule';
import { CreateLedger1795478400000 } from '../migrations/1795478400000-create-ledger';
import { AddJournalLeadIndex1795564800000 } from '../migrations/1795564800000-add-journal-lead-index';
import { CreateWithdrawal1795651200000 } from '../migrations/1795651200000-create-withdrawal';
import { CreateWholesalerSettlement1795737600000 } from '../migrations/1795737600000-create-wholesaler-settlement';
import { CreateFeeHold1795824000000 } from '../migrations/1795824000000-create-fee-hold';
import { AddRemittanceResolution1796860800000 } from '../migrations/1796860800000-add-remittance-resolution';
import { CreateSettlementResponse1796947200000 } from '../migrations/1796947200000-create-settlement-response';
import { CreateReturnPending1799193600000 } from '../migrations/1799193600000-create-return-pending';
import { CreateOrderFact1799280000000 } from '../migrations/1799280000000-create-order-fact';
import { AddDeliveryRoundingLineKind1799452800000 } from '../migrations/1799452800000-add-delivery-rounding-line-kind';
import { Be110RepeatPurchaseShare1800000011811 } from '../migrations/1800000011811-be110-repeat-purchase-share';
import { BalanceCheckService } from './balance-check.service';
import { LedgerService } from './ledger.service';
import { orderEvent } from './order-events.samples';
import { RepeatShareService } from './repeat-share.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** Session advisory lock: finance sxemasi testlari ketma-ket (ledger.integration.spec bilan bir xil). */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;
let schemaLock: Client | undefined;

/** BE-110 (SAYT-5) takroriy xarid ulushi haqiqiy Postgres da. EQ-29 tanlanmagan — sinov qiymati 3%. */
describePostgres('BE-110 takroriy xarid ulushi (PostgreSQL)', () => {
  let ds: DataSource;
  let ledger: LedgerService;
  let stats: RepeatShareService;
  let check: BalanceCheckService;

  /** Takroriy buyurtma 200 000 (ulush 3% = 6 000 qatordagi haq o‘rnida), asl sotuvchi 77. */
  const repeatOrder = (over: Partial<OrderStatusChangedEvent> = {}) =>
    orderEvent(
      {
        eventId: 'evt-repeat-delivered',
        orderId: '601',
        orderNumber: 'L-601',
        leadId: '9100',
        source: 'SITE',
        streamId: null,
        affiliateId: null,
        repeat: { affiliateId: '77', firstOrderId: '400', sharePercent: 3 },
        ...over,
      },
      {
        approvedPrice: 200000,
        salePrice: 200000,
        split: { affiliateFee: 6000, callCenterFee: 12000, hiddenDelivery: 0 },
      },
    );
  const affiliate = async (owner: string) =>
    (
      (await ds.query(
        `SELECT hold_balance::int AS hold, available_balance::int AS available
           FROM finance.account WHERE type = 'AFFILIATE' AND owner_id = $1`,
        [owner],
      )) as Array<{ hold: number; available: number }>
    )[0] ?? null;
  const expectBalanced = async () => {
    const result = await check.run();
    expect(result.details.unbalancedJournals).toEqual([]);
    expect(result.details.accounts).toEqual([]);
    expect(result.ok).toBe(true);
  };

  beforeAll(async () => {
    if (!new URL(url!).pathname.endsWith('_finance_test'))
      throw new Error(
        'FINANCE_TEST_DATABASE_URL nomi _finance_test bilan tugashi kerak',
      );
    schemaLock = new Client({ connectionString: url });
    await schemaLock.connect();
    await schemaLock.query('SELECT pg_advisory_lock($1)', [
      FINANCE_SCHEMA_TEST_LOCK,
    ]);
    const admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query('DROP SCHEMA IF EXISTS finance CASCADE');
    await admin.query('CREATE SCHEMA finance');
    await admin.end();
    ds = await new DataSource({
      type: 'postgres',
      url,
      schema: 'finance',
      migrations: [
        CreateFinanceTables1724673600000,
        CreateCodReconciliation1724932800000,
        CreatePayoutSchedule1727568000000,
        CreateLedger1795478400000,
        AddJournalLeadIndex1795564800000,
        CreateWithdrawal1795651200000,
        CreateWholesalerSettlement1795737600000,
        CreateFeeHold1795824000000,
        AddRemittanceResolution1796860800000,
        CreateSettlementResponse1796947200000,
        CreateReturnPending1799193600000,
        CreateOrderFact1799280000000,
        AddDeliveryRoundingLineKind1799452800000,
        Be110RepeatPurchaseShare1800000011811,
      ],
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    ledger = new LedgerService(ds);
    stats = new RepeatShareService(ds);
    check = new BalanceCheckService(ds);
  }, 300_000);

  beforeEach(async () => {
    await ds.query(`TRUNCATE finance.repeat_purchase_share, finance.ledger_entry, finance.journal,
      finance.remittance_item, finance.elchi_remittance, finance.balance_check, finance.processed_event,
      finance.event_failure, finance.fee_hold CASCADE`);
    await ds.query(`DELETE FROM finance.account WHERE owner_id <> ''`);
    await ds.query(
      `UPDATE finance.account SET hold_balance = 0, available_balance = 0`,
    );
  });

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS finance CASCADE');
      await ds.destroy();
    }
    await schemaLock?.end();
  });

  it('TC1: takroriy buyurtma 200 000, ulush 3% → asl sotuvchiga 6 000 HOLD; statistikada ko‘rinadi', async () => {
    await ledger.onOrderStatusChanged(repeatOrder());
    expect(await affiliate('77')).toEqual({ hold: 6000, available: 0 });
    expect(
      await ds.query(
        `SELECT order_id, affiliate_id, first_order_id, share_percent::float8 AS p, amount::int AS amount
           FROM finance.repeat_purchase_share`,
      ),
    ).toEqual([
      {
        order_id: '601',
        affiliate_id: '77',
        first_order_id: '400',
        p: 3,
        amount: 6000,
      },
    ]);
    expect(await stats.stats({ affiliateId: '77' })).toEqual({
      orders: 1,
      total: 6000,
      hold: 6000,
      available: 0,
      reversed: 0,
      lastSharePercent: 3,
    });
    // takroriy hodisa — ikkinchi yozuv yo‘q
    await ledger.onOrderStatusChanged(
      repeatOrder({ eventId: 'evt-repeat-delivered-2' }),
    );
    expect(await affiliate('77')).toEqual({ hold: 6000, available: 0 });
    expect((await stats.stats({ affiliateId: '77' })).orders).toBe(1);
    await expectBalanced();
  });

  it('Elchi o‘tkazmasidan keyin — AVAILABLE (mavjud qoida)', async () => {
    await ledger.onOrderStatusChanged(repeatOrder());
    await ledger.onRemittance({
      schemaVersion: 2,
      eventId: 'rem-601',
      orderId: '601',
      shipmentId: '1251131',
      elchiStatus: 'paid',
      collectedFromCustomer: 240000,
      elchiFee: 40000,
      marketPaidAmount: 200000,
      occurredAt: '2026-12-21T10:00:00.000Z',
    });
    expect(await affiliate('77')).toEqual({ hold: 0, available: 6000 });
    expect(await stats.stats({ affiliateId: '77' })).toMatchObject({
      hold: 0,
      available: 6000,
    });
    await expectBalanced();
  });

  it('TC2: qaytarildi → ulush teskari yozuv bilan bekor; statistikada REVERSED', async () => {
    await ledger.onOrderStatusChanged(repeatOrder());
    await ledger.onOrderReturned({
      eventId: 'evt-repeat-return',
      orderId: '601',
      returnRequestId: 'RR-601',
      items: [{ productId: '88', quantity: 1 }],
      occurredAt: '2026-12-22T10:00:00.000Z',
    });
    expect(await affiliate('77')).toEqual({ hold: 0, available: 0 });
    const mirror = (await ds.query(
      `SELECT m.amount::int AS amount FROM finance.ledger_entry m
         JOIN finance.account a ON a.id = m.account_id AND a.type = 'AFFILIATE' AND a.owner_id = '77'
        WHERE m.reverses_entry_id IS NOT NULL`,
    )) as Array<{ amount: number }>;
    expect(mirror).toEqual([{ amount: -6000 }]);
    expect(await stats.stats({ affiliateId: '77' })).toEqual({
      orders: 1,
      total: 6000,
      hold: 0,
      available: 0,
      reversed: 6000,
      lastSharePercent: 3,
    });
    await expectBalanced();
  });

  it('belgisiz SITE buyurtmasi (sozlama 0) — eski xatti-harakat: haq platformada, statistika bo‘sh', async () => {
    await ledger.onOrderStatusChanged(repeatOrder({ repeat: undefined }));
    expect(await affiliate('77')).toBeNull();
    expect(await stats.stats({ affiliateId: '77' })).toEqual({
      orders: 0,
      total: 0,
      hold: 0,
      available: 0,
      reversed: 0,
      lastSharePercent: null,
    });
    await expectBalanced();
  });

  it('statistika davri va noto‘g‘ri so‘rov', async () => {
    await ledger.onOrderStatusChanged(repeatOrder());
    expect(
      (await stats.stats({ affiliateId: '77', from: '2026-12-21' })).orders,
    ).toBe(0);
    expect(
      (
        await stats.stats({
          affiliateId: '77',
          from: '2026-12-20',
          to: '2026-12-20',
        })
      ).orders,
    ).toBe(1);
    await expect(stats.stats({ affiliateId: 'x' })).rejects.toThrow();
    await expect(
      stats.stats({ affiliateId: '77', from: '2026-13-01' }),
    ).rejects.toThrow();
  });
});
