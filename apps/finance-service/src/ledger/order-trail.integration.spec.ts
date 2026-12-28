import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { LeadOrderStatus, OrderStatusChangedEvent } from '@app/common';
import { FINANCE_DB } from '../database';
import { LedgerService } from './ledger.service';
import { orderEvent } from './order-events.samples';
import { OrderTrailService } from './order-trail.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** be62-accounts.integration.spec bilan bir xil qulf: finance sxemasi testlari ketma-ket. */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;

/**
 * BE-142 (FE-42 §5): buyurtma pul izining ledger qismi haqiqiy Postgres da. Yozuvlar BE-22 handlerlari orqali:
 * namuna buyurtma (sotuvchi 42, optovik 501) — yetkazildi, Elchi to‘ladi, qaytarildi; rad etilgan; yozuvsiz.
 */
describePostgres('BE-142 pul izi: ledger (PostgreSQL)', () => {
  jest.setTimeout(30_000);
  let ds: DataSource;
  let lock: Client | undefined;
  let ledger: LedgerService;
  let trail: OrderTrailService;
  let seq = 0;

  const order = (id: string, over: Partial<OrderStatusChangedEvent> = {}) =>
    orderEvent({
      orderId: id,
      eventId: `evt-${id}-${++seq}`,
      orderNumber: `L-${id}`,
      leadId: `9${id}`,
      affiliateId: '42',
      wholesalerId: '501',
      delivery: { mode: 'SEPARATE', cost: 40000, elchiTariff: 40000 },
      parcel: { shipmentId: `S${id}`, trackingUrl: null },
      ...over,
    });
  const pay = (id: string) =>
    ledger.onRemittance({
      schemaVersion: 2,
      eventId: `rem-${id}-${++seq}`,
      orderId: id,
      shipmentId: `S${id}`,
      elchiStatus: 'paid',
      collectedFromCustomer: 291000,
      elchiFee: 40000,
      marketPaidAmount: 251000,
      refusalFee: null,
      occurredAt: '2026-12-21T10:00:00.000Z',
    });
  const sum = (entries: Array<{ amount: number }>) =>
    entries.reduce((s, e) => s + e.amount, 0);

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
      migrations: FINANCE_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    ledger = new LedgerService(ds);
    trail = new OrderTrailService(ds);

    await ledger.onOrderStatusChanged(order('701'));
    await pay('701');
    await ledger.onOrderStatusChanged(order('702'));
    await ledger.onOrderReturned({
      eventId: `ret-702-${++seq}`,
      orderId: '702',
      returnRequestId: '77',
      items: [{ productId: '88', quantity: 1 }],
      occurredAt: '2026-12-22T10:00:00.000Z',
    });
    await ledger.onOrderStatusChanged(
      order('703', { status: LeadOrderStatus.REFUSED }),
    );
  }, 300_000);

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
    await lock?.end();
  });

  it('yetkazilgan va to‘langan: vaqt tartibida yozuvlar, yig‘indi 0, egali hisoblar va o‘tkazma (TC1, TC4)', async () => {
    const t = await trail.trail('701');
    expect(t.entries.length).toBeGreaterThan(0);
    const keys = t.entries.map((e) => [e.createdAt, Number(e.id)] as const);
    expect(keys).toEqual(
      [...keys].sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]),
    );
    expect(sum(t.entries)).toBe(0);
    expect(new Set(t.entries.map((e) => e.journalKind))).toContain(
      'ORDER_DELIVERED',
    );
    expect(t.entries.some((e) => e.account === 'COD_CLEARING')).toBe(true);
    const affiliate = t.entries.find((e) => e.account === 'AFFILIATE')!;
    expect(affiliate).toMatchObject({ ownerId: '42', reversesEntryId: null });
    expect(
      t.entries.find((e) => e.account === 'ELCHI')?.ownerId ?? null,
    ).toBeNull();
    expect(t.balances.map((b) => [b.account, b.ownerId])).toEqual([
      ['AFFILIATE', '42'],
      ['WHOLESALER', '501'],
    ]);
    expect(t.remittance).toMatchObject({
      collected: 291000,
      elchiFee: 40000,
      paid: 251000,
      refusalFee: null,
    });
    expect(Date.parse(t.remittance!.receivedAt)).not.toBeNaN();
  });

  it('qaytarilgan: asl yozuvlar REVERSED, ko‘zgu yozuvlar asliga ishora qiladi, yig‘indi 0', async () => {
    const t = await trail.trail('702');
    const mirrors = t.entries.filter((e) => e.reversesEntryId);
    expect(mirrors.length).toBeGreaterThan(0);
    const ids = new Set(t.entries.map((e) => e.id));
    for (const m of mirrors) {
      expect(ids.has(m.reversesEntryId!)).toBe(true);
      const original = t.entries.find((e) => e.id === m.reversesEntryId)!;
      expect(original.state).toBe('REVERSED');
      expect(original.reversedAt).not.toBeNull();
      expect(m.amount).toBe(-original.amount);
    }
    expect(sum(t.entries)).toBe(0);
    expect(t.remittance).toBeNull();
  });

  it('rad etilgan: ORDER_REFUSED yozuvlari, yig‘indi 0', async () => {
    const t = await trail.trail('703');
    expect(t.entries.length).toBeGreaterThan(0);
    expect(t.entries.every((e) => e.journalKind === 'ORDER_REFUSED')).toBe(
      true,
    );
    expect(sum(t.entries)).toBe(0);
  });

  it('yozuvi yo‘q buyurtma — bo‘sh; noto‘g‘ri ID — 400', async () => {
    await expect(trail.trail('799')).resolves.toEqual({
      entries: [],
      balances: [],
      remittance: null,
    });
    await expect(trail.trail('L-701')).rejects.toThrow('orderId');
  });
});
