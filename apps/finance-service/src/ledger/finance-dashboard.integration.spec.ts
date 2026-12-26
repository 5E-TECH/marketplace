import { BadRequestException } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { tashkentDate } from '@app/common';
import { FINANCE_DB } from '../database';
import { ElchiAccountService } from './elchi-account.service';
import { FinanceAccountsService } from './finance-accounts.service';
import { FinanceDashboardService } from './finance-dashboard.service';
import { LedgerService } from './ledger.service';
import { orderEvent } from './order-events.samples';
import { PlatformMetricsService } from './platform-metrics.service';
import { RemittanceService } from './remittance.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** Session advisory lock: finance sxemasi testlari ketma-ket (BE-23 tekshiruvi). */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;

/**
 * BE-105 (MOL-9) haqiqiy PostgreSQL da: moliya paneli — kunlik pul oqimi (Elchi o‘tkazmasi, sotuvchiga va optovikka
 * to‘lov, soliq), joriy qoldiqlar (BE-62 bilan bir xil), Elchi’dan kutilayotgan (BE-62 bilan bir xil), sverka farqi.
 */
describePostgres('BE-105: moliya paneli (PostgreSQL)', () => {
  let schemaLock: Client | undefined;
  let ds: DataSource;
  let ledger: LedgerService;
  let accounts: FinanceAccountsService;
  let elchi: ElchiAccountService;
  let metrics: PlatformMetricsService;
  let dashboard: FinanceDashboardService;
  const today = tashkentDate(new Date());
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000)
    .toISOString()
    .slice(0, 10);
  /** Kecha 10:00 Toshkent. */
  const yesterdayAt = `${yesterday}T05:00:00.000Z`;

  const deliver = (orderId: string) =>
    ledger.onOrderStatusChanged(
      orderEvent({
        eventId: `d-${orderId}`,
        orderId,
        orderNumber: `L-${orderId}`,
        occurredAt: yesterdayAt,
      }),
    );
  const remit = (orderId: string, paid = 251000) =>
    ledger.onRemittance({
      schemaVersion: 2,
      eventId: `rem-${orderId}`,
      orderId,
      shipmentId: `s-${orderId}`,
      elchiStatus: 'paid',
      collectedFromCustomer: 291000,
      elchiFee: 40000,
      marketPaidAmount: paid,
      occurredAt: new Date().toISOString(),
    });
  /** «To‘landi» jurnallari (withdrawal.service `writePaid`, settlement.service `markPaid` qatorlari bilan bir xil). */
  const paidJournal = (
    kind: 'WITHDRAWAL_PAID' | 'WHOLESALER_PAID',
    ref: string,
    lines: Array<{
      account: string;
      ownerId: string;
      lineKind: string;
      amount: number;
    }>,
  ) =>
    ds.transaction((m) =>
      ledger.writeJournal(
        m,
        {
          kind,
          referenceId: ref,
          orderId: null,
          eventId: ref,
          occurredAt: yesterdayAt,
          gross: lines.reduce((s, l) => s + Math.max(l.amount, 0), 0),
        } as never,
        lines.map((l) => ({ ...l, itemSeq: 0, productId: null })) as never,
        'AVAILABLE',
      ),
    );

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
    await schemaLock.query('DROP SCHEMA IF EXISTS finance CASCADE');
    await schemaLock.query('CREATE SCHEMA finance');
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
    accounts = new FinanceAccountsService(ds);
    const remittances = new RemittanceService(ds);
    elchi = new ElchiAccountService(ds, remittances);
    metrics = new PlatformMetricsService(ds);
    dashboard = new FinanceDashboardService(ds, accounts, elchi, metrics);

    await deliver('501');
    await remit('501'); // bugun: Elchi 251 000 o‘tkazdi (mos)
    await deliver('502'); // puli kelmagan — kutilayotgan
    await deliver('503');
    await remit('503', 240000); // kam o‘tkazdi — sverka farqi −11 000
    await paidJournal('WITHDRAWAL_PAID', 'withdrawal:1', [
      {
        account: 'AFFILIATE',
        ownerId: 'A',
        lineKind: 'WITHDRAWAL',
        amount: -100000,
      },
      { account: 'TAX', ownerId: '', lineKind: 'WITHDRAWAL_TAX', amount: 1000 },
      {
        account: 'COD_CLEARING',
        ownerId: '',
        lineKind: 'WITHDRAWAL_NET',
        amount: 99000,
      },
    ]);
    await paidJournal('WHOLESALER_PAID', 'settlement:1', [
      {
        account: 'WHOLESALER',
        ownerId: 'W',
        lineKind: 'WHOLESALER_PAYOUT',
        amount: -140000,
      },
      {
        account: 'COD_CLEARING',
        ownerId: '',
        lineKind: 'WHOLESALER_PAYOUT',
        amount: 140000,
      },
    ]);
  }, 300_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS finance CASCADE');
      await ds.destroy();
    }
    await schemaLock?.end();
  });

  it('kunlik oqim: Elchi o‘tkazmasi — o‘tkazma kuni, to‘lovlar va soliq — «To‘landi» kuni; sof oqim; jami', async () => {
    const res = await dashboard.dashboard({ from: yesterday, to: today });
    expect(res.days.map((d) => d.day)).toEqual([yesterday, today]);
    expect(res.days[0]).toMatchObject({
      day: yesterday,
      elchiReceived: 0,
      affiliatePayouts: 99000,
      tax: 1000,
      wholesalerPayouts: 140000,
      net: -239000,
    });
    expect(res.days[1]).toMatchObject({
      day: today,
      elchiReceived: 491000, // 251 000 + 240 000
      elchiOrders: 3, // sverka kuni: 501, 503 va kutilayotgan 502 (FE-19 kun qatori)
      refusalFee: 0,
      affiliatePayouts: 0,
      net: 491000,
      reconciliationDiff: -11000,
    });
    expect(res.totals).toMatchObject({
      elchiReceived: 491000,
      elchiOrders: 3,
      affiliatePayouts: 99000,
      tax: 1000,
      wholesalerPayouts: 140000,
      net: 252000,
      reconciliationDiff: -11000,
    });
  });

  it('qoldiqlar va kutilayotgan — BE-62 hisoblar va Elchi hisobi bilan bir xil; 9-bo‘lim sverka farqi bilan bir xil', async () => {
    const res = await dashboard.dashboard({ from: yesterday, to: today });
    const overview = await accounts.overview({});
    expect(res.balances).toEqual(
      overview.types.map((t) => ({
        type: t.type,
        hold: t.hold,
        available: t.available,
        balance: t.balance,
        technical: t.technical,
      })),
    );
    // har hisob turi (BE-81 dan keyin OPERATOR ham) — BE-62 bilan bir xil ro‘yxat
    expect(res.balances).toHaveLength(overview.types.length);
    expect(res.balances.length).toBeGreaterThanOrEqual(7);
    const summary = await elchi.summary({ from: yesterday, to: today });
    expect(res.elchiAwaiting).toEqual({
      count: summary.awaiting.count,
      amount: summary.awaiting.amount,
      lateCount: summary.awaiting.late.count,
      lateAmount: summary.awaiting.late.amount,
    });
    expect(res.elchiAwaiting.count).toBeGreaterThanOrEqual(1); // 502
    const nine = await metrics.platform({ from: yesterday, to: today });
    expect(res.totals.reconciliationDiff).toBe(nine.totals.reconciliationDiff);
    expect(res.totals.withdrawalMedianHours).toBe(
      nine.totals.withdrawalMedianHours,
    );
  });

  it('davr tekshiruvi — 400', async () => {
    for (const bad of [
      { from: today, to: yesterday },
      { from: '2027-02-30', to: today },
      { from: '2025-01-01', to: '2026-12-31' },
      {},
    ])
      await expect(dashboard.dashboard(bad)).rejects.toBeInstanceOf(
        BadRequestException,
      );
  });
});
