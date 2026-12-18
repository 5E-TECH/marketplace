import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { OrderStatusChangedEvent } from '@app/common';
import { FINANCE_DB } from '../database';
import { LedgerService } from './ledger.service';
import { orderEvent } from './order-events.samples';
import { WholesalerBalanceService } from './wholesaler-balance.service';
import { WholesalerSalesExportService } from './wholesaler-sales-export.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** Session advisory lock: finance sxemasi testlari ketma-ket (BE-23 tekshiruvi). */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;
let schemaLock: Client | undefined;

const W = '15';
const OTHER = '16';
const P = '42';
type Item = OrderStatusChangedEvent['items'][number];

/**
 * BE-79 (OPT-5) haqiqiy PostgreSQL da: optovik sotuv CSV qatorlari — mahsulot kartasi «Sotuv» bilan bir filtr
 * (qaytarilmaganlar summasi = `credited`), faqat o‘z hisobi (TC2), eksport so‘ralgan vaqtgacha.
 */
describePostgres('BE-79: optovik sotuv eksporti — moliya (PostgreSQL)', () => {
  let ds: DataSource;
  let ledger: LedgerService;
  let balances: WholesalerBalanceService;
  let sales: WholesalerSalesExportService;
  let seq = 0;

  /** Optovik qatori: bazaviy narx `base` (bir dona), soni `quantity`; narx qatorlari split ga mos. */
  const item = (over: Partial<Item> & { base?: number } = {}): Item => {
    const { base = 140000, ...rest } = over;
    return {
      productId: P,
      wholesalerId: W,
      sku: 'EAR-01',
      name: 'Simsiz quloqchin',
      quantity: 1,
      weightGrams: 350,
      approvedPrice: base + 111000,
      basePrice: base,
      salePrice: base + 111000,
      split: { affiliateFee: 65000, callCenterFee: 12000, hiddenDelivery: 0 },
      ...rest,
    };
  };
  /** Yetkazilgan buyurtma (ORDER_DELIVERED jurnali `at` vaqtida). */
  const deliver = async (at: string, items: Item[] = [item()]) => {
    const orderId = String(1000 + ++seq);
    await ledger.onOrderStatusChanged({
      ...orderEvent({
        eventId: `d-${orderId}`,
        orderId,
        orderNumber: `L-${orderId}`,
        leadId: String(8000 + seq),
        affiliateId: '42',
        wholesalerId: W,
        occurredAt: at,
      }),
      items,
    });
    return orderId;
  };
  /** To‘liq qaytarish (moliya faqat to‘liqini yozadi) — asl qatorlar REVERSED; `at` — teskari yozuv jurnali vaqti. */
  const giveBack = async (
    orderId: string,
    items: Item[] = [item()],
    at = '2027-01-20T10:00:00.000Z',
  ) => {
    await ledger.onOrderReturned({
      eventId: `ret-${orderId}`,
      orderId,
      returnRequestId: `RR-${orderId}`,
      items: items.map((i) => ({
        productId: String(i.productId),
        quantity: i.quantity,
      })),
      occurredAt: at,
    });
  };
  const remit = (orderId: string) =>
    ledger.onRemittance({
      schemaVersion: 2,
      eventId: `rem-${orderId}`,
      orderId,
      shipmentId: `s-${orderId}`,
      elchiStatus: 'paid',
      collectedFromCustomer: 291000,
      elchiFee: 40000,
      marketPaidAmount: 251000,
      occurredAt: '2027-01-12T10:00:00.000Z',
    });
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
      migrations: FINANCE_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    ledger = new LedgerService(ds);
    balances = new WholesalerBalanceService(ds);
    sales = new WholesalerSalesExportService(ds);
  }, 60_000);

  beforeEach(async () => {
    await ds.query(
      `TRUNCATE finance.ledger_entry, finance.journal, finance.return_pending, finance.processed_event,
                finance.event_failure RESTART IDENTITY CASCADE`,
    );
    await ds.query(
      `UPDATE finance.account SET hold_balance = 0, available_balance = 0`,
    );
    seq = 0;
  });

  afterAll(async () => {
    await ds?.destroy();
    if (schemaLock) {
      await schemaLock.query('DROP SCHEMA IF EXISTS finance CASCADE');
      await schemaLock.end();
    }
  });

  const later = () => new Date(Date.now() + 60_000).toISOString();
  const input = (over: Record<string, unknown> = {}) => ({
    wholesalerId: W,
    from: '2027-01-01',
    to: '2027-01-31',
    until: later(),
    ...over,
  });

  it('qaytarilmaganlar summasi mahsulot bo‘yicha = karta «Sotuv» credited; qaytarilgani holati bilan', async () => {
    const paid = await deliver('2027-01-09T10:00:00.000Z');
    await remit(paid); // AVAILABLE
    await deliver('2027-01-10T10:00:00.000Z', [
      item({ quantity: 2 }),
      item({ productId: '43', quantity: 5, base: 90000 }),
    ]);
    const back = await deliver('2027-01-12T10:00:00.000Z', [
      item({ quantity: 3 }),
    ]);
    await giveBack(back, [item({ quantity: 3 })]);
    await deliver('2026-12-31T20:00:00.000Z'); // Toshkent 2027-01-01 01:00 — davrda
    await deliver('2026-12-31T18:00:00.000Z'); // Toshkent 2026-12-31 23:00 — davrdan oldin

    const { rows, nextAfterId } = await sales.chunk(input());
    expect(nextAfterId).toBeNull();
    await expect(sales.count(input())).resolves.toEqual({ rows: rows.length });
    expect(
      rows.map((r) => [r.productId, r.quantity, r.amount, r.state]),
    ).toEqual([
      [P, 1, 140000, 'HOLD'],
      [P, 3, 3 * 140000, 'REVERSED'],
      ['43', 5, 5 * 90000, 'HOLD'],
      [P, 2, 2 * 140000, 'HOLD'],
      [P, 1, 140000, 'AVAILABLE'],
    ]);
    expect(rows[1]).toMatchObject({
      orderNumber: `L-${back}`,
      reversedAt: expect.any(String),
      paidAt: null,
    });
    expect(rows[4]).toMatchObject({
      orderNumber: `L-${paid}`,
      deliveredAt: '2027-01-09T10:00:00.000Z',
    });

    for (const productId of [P, '43']) {
      const live = rows
        .filter((r) => r.productId === productId && r.state !== 'REVERSED')
        .reduce((s, r) => s + r.amount, 0);
      const card = await balances.productCredited({
        wholesalerId: W,
        productId,
        from: '2027-01-01',
        to: '2027-01-31',
      });
      expect([productId, live]).toEqual([productId, card.credited.amount]);
    }
  });

  it('TC2: boshqa optovik qatorlari kirmaydi; eksportdan keyin yozilgani kirmaydi; kursor', async () => {
    await deliver('2027-01-09T10:00:00.000Z');
    await deliver('2027-01-10T10:00:00.000Z', [
      item({ wholesalerId: OTHER, productId: '77' }),
    ]);
    const until = new Date().toISOString();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await deliver('2027-01-11T10:00:00.000Z');

    const mine = await sales.chunk(input({ until }));
    expect(mine.rows.map((r) => r.productId)).toEqual([P]);
    await expect(sales.count(input({ until }))).resolves.toEqual({ rows: 1 });
    const other = await sales.chunk(input({ wholesalerId: OTHER }));
    expect(other.rows.map((r) => r.productId)).toEqual(['77']);

    const all = await sales.chunk(input());
    expect(all.rows).toHaveLength(2);
    const after = await sales.chunk(input({ afterId: all.rows[0].entryId }));
    expect(after.rows.map((r) => r.entryId)).toEqual([all.rows[1].entryId]);
  });

  it('noto‘g‘ri kirish — 400 (bazaga yetib bormaydi)', async () => {
    for (const bad of [
      { wholesalerId: 'x' },
      { from: '2027-02-01', to: '2027-01-01' },
      { until: 'yo‘q' },
      { afterId: '1 OR 1=1' },
    ])
      await expect(sales.chunk(input(bad))).rejects.toMatchObject({
        status: 400,
      });
  });
});
