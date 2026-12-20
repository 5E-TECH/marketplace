import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  ELCHI_STATUS_CONFLICT_EVENT,
  ElchiWebhookDto,
  LEADER_LOCK_CLASS,
  LeadOrderStatus,
  ORDER_EVENTS,
  OrderExportColumn,
  OrderViewer,
  OutboxEvent,
  OutboxService,
} from '@app/common';
import { addLeadOrder, FixtureStep, PATH } from '../test/lead-order.fixture';
import { AdminOrdersService } from './admin-orders.service';
import { CHECKOUT_DB } from './database';
import { ElchiLeadWebhookService } from './elchi-lead-webhook.service';
import {
  LeadOrderSettleService,
  ORDER_SETTLE_JOB,
} from './lead-order-settle.service';
import { LeadOrderStatusService } from './lead-order-status.service';
import { LeadReturnService } from './lead-return.service';
import { ReturnRequestQueryService } from './return-request-query.service';
import { SellerOrdersService } from './seller-orders.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;
const SEC = 1_000;
const HOUR = 60 * 60 * SEC;
const DAY = 24 * HOUR;
const ADMIN: OrderViewer = { kind: 'ADMIN', userId: '7' };
const REASON = 'Qaytarish muddati (10 kun) tugadi — avtomatik yopildi';

/**
 * BE-69 haqiqiy PostgreSQL da: «Pul o‘tkazildi» (REMITTED) buyurtma qaytarish muddati (EQ-10, `RETURN_WINDOW_DAYS`)
 * tugagach «Yopildi» (SETTLED) — jurnal, `order.status.changed`, takror va poyga, webhook va qaytarish so‘rovi bilan.
 */
describeWithPostgres('BE-69 «Yopildi» (SETTLED) — PostgreSQL', () => {
  let lock: Client | undefined;
  let db: DataSource;
  let outbox: OutboxService;
  let statuses: LeadOrderStatusService;
  let webhook: ElchiLeadWebhookService;
  let seq = 0;

  const config = (days = 10) =>
    ({
      get: (key: string) => (key === 'RETURN_WINDOW_DAYS' ? days : undefined),
    }) as never;
  const settler = (days = 10) =>
    new LeadOrderSettleService(db, config(days), statuses);
  const iso = (ms: number) => new Date(ms).toISOString();

  /**
   * Lid buyurtmasi: birinchi yetkazilgan `deliveredAt` da, Elchi puli bir soatdan keyin (REMITTED); `after` — keyingi
   * o‘tishlar. Holat — oxirgi qabul qilingan o‘tish.
   */
  const order = async (
    deliveredAt: number,
    after: FixtureStep[] = [],
    opts: { paid?: boolean; legacy?: boolean } = {},
  ): Promise<string> => {
    const history: FixtureStep[] = [
      ...PATH.DELIVERED(iso(deliveredAt)),
      ...(opts.paid === false
        ? []
        : [{ to: 'REMITTED', at: iso(deliveredAt + HOUR) }]),
      ...after,
    ];
    const accepted = history.filter((s) => s.accepted !== false);
    return addLeadOrder(
      db,
      {
        shop: '15',
        status: accepted[accepted.length - 1].to,
        createdAt: iso(deliveredAt - 3 * DAY),
        history,
        legacy: opts.legacy,
      },
      ++seq,
    );
  };
  /** Elchi posilkasi (webhook uchun). */
  const ship = async (orderId: string): Promise<string> => {
    const shipmentId = String(1_690_000 + Number(orderId));
    await db.query(
      `UPDATE checkout.parcel SET elchi_shipment_id = $2 WHERE sales_order_id = $1`,
      [orderId, shipmentId],
    );
    return shipmentId;
  };
  const hook = (
    orderId: string,
    shipmentId: string,
    status: ElchiWebhookDto['status'],
  ): ElchiWebhookDto => ({
    eventId: randomUUID(),
    type: 'shipment.status_changed',
    shipmentId,
    externalOrderId: `mp-order:${orderId}`,
    status,
    occurredAt: new Date().toISOString(),
    collectedFromCustomer: 292_000,
    elchiFee: 40_000,
    marketPaidAmount: 252_000,
  });
  const statusOf = async (orderId: string) =>
    (
      (await db.query('SELECT status FROM checkout.sales_order WHERE id = $1', [
        orderId,
      ])) as Array<{ status: string }>
    )[0].status;
  const journal = (orderId: string) =>
    db.query(
      `SELECT from_status AS "from", to_status AS "to", accepted, actor_type AS actor, reason
         FROM checkout.order_status_history WHERE order_id = $1 ORDER BY id`,
      [orderId],
    ) as Promise<
      Array<{
        from: string | null;
        to: string;
        accepted: boolean;
        actor: string;
        reason: string | null;
      }>
    >;
  const settledRows = async (orderId: string) =>
    (await journal(orderId)).filter((r) => r.to === 'SETTLED' && r.accepted);
  const outboxOf = (orderId: string, eventType: string) =>
    db.query(
      `SELECT payload FROM checkout.outbox_event
        WHERE aggregate_id = $1 AND event_type = $2 ORDER BY id`,
      [orderId, eventType],
    ) as Promise<Array<{ payload: Record<string, unknown> }>>;
  const settledEvents = async (orderId: string) =>
    (await outboxOf(orderId, ORDER_EVENTS.STATUS_CHANGED)).filter(
      (e) => e.payload.status === LeadOrderStatus.SETTLED,
    );

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    lock = new Client({ connectionString: url });
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock($1)', [
      CHECKOUT_SCHEMA_TEST_LOCK,
    ]);
    await lock.query('DROP SCHEMA IF EXISTS checkout CASCADE');
    await lock.query('CREATE SCHEMA checkout');
    db = await new DataSource({
      type: 'postgres',
      url,
      schema: 'checkout',
      entities: CHECKOUT_DB.entities as never,
      migrations: CHECKOUT_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    outbox = new OutboxService(db.getRepository(OutboxEvent));
    statuses = new LeadOrderStatusService(db, outbox, {
      send: () => of({}),
    } as never);
    webhook = new ElchiLeadWebhookService(db, outbox, statuses);
  }, 30_000);

  beforeEach(async () => {
    await db.query(
      `TRUNCATE checkout.order_status_history, checkout.sales_order_item, checkout.parcel, checkout.sales_order,
                checkout.outbox_event, checkout.elchi_webhook_event, checkout.return_request
       RESTART IDENTITY CASCADE`,
    );
    seq = 0;
  });

  afterAll(async () => {
    if (db?.isInitialized) await db.destroy();
    if (lock) {
      await lock.query('DROP SCHEMA IF EXISTS checkout CASCADE');
      await lock.end();
    }
  });

  it('TC2: muddat tugagan kuni «Yopildi» (jurnal, order.status.changed); muddat ichida «Pul o‘tkazildi» qoladi', async () => {
    const now = Date.now();
    const due = await order(now - 10 * DAY - SEC);
    const edge = await order(now - 10 * DAY); // aynan tugash lahzasi — hali muddat ichida
    const inside = await order(now - 9 * DAY);

    // boshqa muddat (14 kun) bilan — hech biri yopilmaydi
    await expect(settler(14).settleDue(new Date(now))).resolves.toEqual({
      settled: 0,
      skipped: 0,
      windowDays: 14,
      more: false,
    });
    await expect(settler().settleDue(new Date(now))).resolves.toEqual({
      settled: 1,
      skipped: 0,
      windowDays: 10,
      more: false,
    });

    expect(await statusOf(due)).toBe('SETTLED');
    expect(await statusOf(edge)).toBe('REMITTED');
    expect(await statusOf(inside)).toBe('REMITTED');
    expect((await journal(due)).slice(-2)).toEqual([
      {
        from: 'DELIVERED',
        to: 'REMITTED',
        accepted: true,
        actor: 'SYSTEM',
        reason: null,
      },
      {
        from: 'REMITTED',
        to: 'SETTLED',
        accepted: true,
        actor: 'SYSTEM',
        reason: REASON,
      },
    ]);
    const [event] = await settledEvents(due);
    expect(event.payload).toMatchObject({
      orderId: due,
      leadId: String(7001),
      status: 'SETTLED',
      previousStatus: 'REMITTED',
      wholesalerId: '15',
    });
    expect(await settledEvents(edge)).toEqual([]);

    // bir soniyadan keyin chegaradagisi ham yopiladi
    await expect(
      settler().settleDue(new Date(now + SEC)),
    ).resolves.toMatchObject({ settled: 1 });
    expect(await statusOf(edge)).toBe('SETTLED');
    expect(await statusOf(inside)).toBe('REMITTED');
  });

  it('shart: pul kelmagan, ochiq qaytarish so‘rovi va eski do‘kon buyurtmasi yopilmaydi; rad etilgan so‘rovdan keyin muddat birinchi yetkazilishdan', async () => {
    const now = Date.now();
    const long = now - 30 * DAY;
    const unpaid = await order(long, [], { paid: false });
    const requested = await order(long, [
      { to: 'RETURN_REQUESTED', at: iso(long + DAY) },
    ]);
    const legacy = await order(long, [], { legacy: true });
    // so‘rov rad etildi (pul o‘tkazilgan — REMITTED ga qaytdi): muddat birinchi yetkazilishdan
    const rejectedRemitted = await order(now - 10 * DAY - HOUR, [
      { to: 'RETURN_REQUESTED', at: iso(now - 5 * DAY) },
      { to: 'REMITTED', at: iso(now - 4 * DAY) },
    ]);
    // so‘rov pul kelguncha rad etildi (DELIVERED ga qaytdi), keyin Elchi to‘ladi
    const rejectedDelivered = await order(
      now - 10 * DAY - HOUR,
      [
        { to: 'RETURN_REQUESTED', at: iso(now - 6 * DAY) },
        { to: 'DELIVERED', at: iso(now - 5 * DAY) },
        { to: 'REMITTED', at: iso(now - 4 * DAY) },
      ],
      { paid: false },
    );

    await expect(settler().settleDue(new Date(now))).resolves.toMatchObject({
      settled: 2,
      skipped: 0,
    });
    expect(await statusOf(unpaid)).toBe('DELIVERED');
    expect(await statusOf(requested)).toBe('RETURN_REQUESTED');
    expect(await statusOf(legacy)).toBe('REMITTED');
    expect(await statusOf(rejectedRemitted)).toBe('SETTLED');
    expect(await statusOf(rejectedDelivered)).toBe('SETTLED');
  });

  it('TC3: takror va bir vaqtda ishga tushish — har buyurtmaga bitta o‘tish va bitta hodisa', async () => {
    const now = Date.now();
    const ids = [
      await order(now - 11 * DAY),
      await order(now - 12 * DAY),
      await order(now - 13 * DAY),
    ];
    const runs = await Promise.all(
      [1, 2, 3].map(() => settler().settleDue(new Date(now))),
    );
    expect(runs.reduce((sum, run) => sum + run.settled, 0)).toBe(3);
    await expect(settler().settleDue(new Date(now))).resolves.toEqual({
      settled: 0,
      skipped: 0,
      windowDays: 10,
      more: false,
    });
    for (const id of ids) {
      expect(await statusOf(id)).toBe('SETTLED');
      expect(await settledRows(id)).toHaveLength(1);
      expect(await settledEvents(id)).toHaveLength(1);
      // rad etilgan (takror) o‘tish ham jurnalga yozilmaydi
      expect(
        (await journal(id)).filter((r) => !r.accepted && r.to === 'SETTLED'),
      ).toEqual([]);
    }
  });

  it('yetakchi qulf: boshqa nusxa ishlayotganda soatlik ish o‘tkazib yuboriladi; chegara oshsa qolgani keyingi ishga tushishda', async () => {
    const now = Date.now();
    const ids = [
      await order(now - 11 * DAY),
      await order(now - 11 * DAY),
      await order(now - 11 * DAY),
    ];
    const service = settler();
    service.clock = () => new Date(now);
    const other = new Client({ connectionString: url });
    await other.connect();
    try {
      await other.query('BEGIN');
      await other.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
        LEADER_LOCK_CLASS,
        ORDER_SETTLE_JOB,
      ]);
      await service.hourly();
      for (const id of ids) expect(await statusOf(id)).toBe('REMITTED');
      await other.query('COMMIT');
    } finally {
      await other.end();
    }

    await expect(service.settleDue(new Date(now), 2)).resolves.toEqual({
      settled: 2,
      skipped: 0,
      windowDays: 10,
      more: true,
    });
    expect(await statusOf(ids[2])).toBe('REMITTED');
    await service.hourly();
    for (const id of ids) expect(await statusOf(id)).toBe('SETTLED');
  });

  it('TC1 (B): Elchi «to‘landi» — «Pul o‘tkazildi», yopilmaydi; muddat o‘tgach kelgan to‘lov — navbatdagi ishga tushishda «Yopildi»', async () => {
    const now = Date.now();
    const fresh = await order(now - 2 * DAY, [], { paid: false });
    const late = await order(now - 11 * DAY, [], { paid: false });
    for (const id of [fresh, late])
      await expect(
        webhook.process(hook(id, await ship(id), 'paid')),
      ).resolves.toMatchObject({ result: 'APPLIED', status: 'REMITTED' });
    expect(await statusOf(fresh)).toBe('REMITTED');
    expect(await statusOf(late)).toBe('REMITTED');

    await expect(settler().settleDue(new Date())).resolves.toMatchObject({
      settled: 1,
    });
    expect(await statusOf(fresh)).toBe('REMITTED');
    expect(await statusOf(late)).toBe('SETTLED');
  });

  it('TC4: «Yopildi» dan keyin Elchi webhooki holatni o‘zgartirmaydi; to‘lov takrori — NOOP (pul moliyaga), bekor — ziddiyat', async () => {
    const now = Date.now();
    const id = await order(now - 11 * DAY);
    const shipmentId = await ship(id);
    await settler().settleDue(new Date(now));
    expect(await statusOf(id)).toBe('SETTLED');
    const before = (await journal(id)).length;

    for (const status of ['paid', 'sold', 'partly_paid', 'delivered'] as const)
      await expect(
        webhook.process(hook(id, shipmentId, status)),
      ).resolves.toMatchObject({ result: 'NOOP', status: 'SETTLED' });
    // pul moliyaga yoziladi (bir xil summa takrori — moliyada mos), ziddiyat xabari yo‘q
    expect(
      (await outboxOf(id, 'finance.cod.settled')).map((e) => e.payload),
    ).toEqual([
      expect.objectContaining({
        elchiStatus: 'paid',
        marketPaidAmount: 252_000,
      }),
      expect.objectContaining({ elchiStatus: 'partly_paid' }),
    ]);
    expect(await outboxOf(id, ELCHI_STATUS_CONFLICT_EVENT)).toEqual([]);
    expect(await journal(id)).toHaveLength(before);

    for (const status of ['cancelled', 'returned', 'on_the_road'] as const)
      await expect(
        webhook.process(hook(id, shipmentId, status)),
      ).resolves.toMatchObject({ result: 'REJECTED', status: 'SETTLED' });
    expect(await statusOf(id)).toBe('SETTLED');
    // yopilgan sotuvni Elchi bekor qildi — bir marta xabar (moliya va nazoratchi)
    expect(await outboxOf(id, ELCHI_STATUS_CONFLICT_EVENT)).toEqual([
      {
        payload: expect.objectContaining({
          orderId: id,
          orderStatus: 'SETTLED',
          elchiStatus: 'cancelled',
        }),
      },
    ]);
    expect(
      (await journal(id)).slice(before).map((r) => [r.from, r.to, r.accepted]),
    ).toEqual([
      ['SETTLED', 'REFUSED', false],
      ['SETTLED', 'RETURNING', false],
      ['SETTLED', 'IN_TRANSIT', false],
    ]);
    expect(await settledRows(id)).toHaveLength(1);
  });

  it('qaytarish so‘rovi bilan bitta muddat: ichida — so‘rov ochiladi va yopilmaydi; tugagach — so‘rov rad, buyurtma yopiladi', async () => {
    const returns = new LeadReturnService(
      db,
      config(),
      statuses,
      outbox,
      new ReturnRequestQueryService(db),
    );
    const request = async (orderId: string) => {
      const [item] = (await db.query(
        `SELECT i.id::text FROM checkout.sales_order_item i
           JOIN checkout.parcel p ON p.id = i.sales_order_seller_id WHERE p.sales_order_id = $1`,
        [orderId],
      )) as Array<{ id: string }>;
      return returns.create({
        orderId,
        dto: {
          items: [{ orderItemId: item.id, quantity: 1 }],
          reason: 'DEFECTIVE',
          comment: 'test',
        } as never,
        actor: { id: '41', role: 'ADMIN' },
      });
    };
    const now = Date.now();
    const inside = await order(now - 10 * DAY + 5 * 60 * SEC);
    const over = await order(now - 10 * DAY - 5 * 60 * SEC);

    await expect(settler().settleDue(new Date(now))).resolves.toMatchObject({
      settled: 1,
    });
    expect(await statusOf(inside)).toBe('REMITTED');
    await expect(request(inside)).resolves.toMatchObject({
      status: 'SUBMITTED',
    });
    expect(await statusOf(inside)).toBe('RETURN_REQUESTED');

    expect(await statusOf(over)).toBe('SETTLED');
    await expect(request(over)).rejects.toMatchObject({ status: 400 });
    expect(await statusOf(over)).toBe('SETTLED');
  });

  it('TC5: admin buyurtmalar ro‘yxatida, holat filtrida va CSV da «Yopildi»', async () => {
    const now = Date.now();
    const id = await order(now - 11 * DAY);
    const open = await order(now - DAY);
    await settler().settleDue(new Date(now));
    const admin = new AdminOrdersService(
      db,
      new SellerOrdersService(db),
      statuses,
      webhook,
      { send: () => of([]) } as never,
      { send: () => of({}) } as never,
    );
    const page = await admin.list(
      { withCounts: true, status: 'SETTLED' } as never,
      ADMIN,
      new Date(now),
    );
    expect(page.items.map((i) => [i.id, i.status])).toEqual([[id, 'SETTLED']]);
    expect(page.counts).toMatchObject({ ALL: 2, SETTLED: 1, REMITTED: 1 });
    const [settledAt] = (await db.query(
      `SELECT created_at FROM checkout.order_status_history WHERE order_id = $1 AND to_status = 'SETTLED'`,
      [id],
    )) as Array<{ created_at: Date }>;
    expect(new Date(page.items[0].statusAt as string)).toEqual(
      settledAt.created_at,
    );
    expect(
      (
        await admin.list({ status: 'REMITTED' } as never, ADMIN, new Date(now))
      ).items.map((i) => i.id),
    ).toEqual([open]);

    const chunk = await admin.exportChunk({
      filters: { status: 'SETTLED' } as never,
      columns: [OrderExportColumn.ORDER, OrderExportColumn.STATUS],
      until: new Date(Date.now() + SEC).toISOString(),
      afterId: null,
    });
    expect(chunk.lines.slice(1)).toEqual([
      expect.stringMatching(new RegExp(`^L-${id};7001;.*;Yopildi$`)),
    ]);
  });
});
