import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { OrderStatusChangedEvent } from '@app/common';
import { FINANCE_DB } from '../database';
import { LedgerService } from './ledger.service';
import { orderEvent } from './order-events.samples';
import { SettlementController } from './settlement.controller';
import { WholesalerBalanceService } from './wholesaler-balance.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** Session advisory lock: finance sxemasi testlari ketma-ket (BE-23 tekshiruvi). */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;
let schemaLock: Client | undefined;

const W = '15';
const OTHER = '16';
const P = '42';
const PERIOD = { from: '2027-01-08', to: '2027-01-14' };
type Item = OrderStatusChangedEvent['items'][number];

/**
 * BE-25 (FE-23 §7) haqiqiy PostgreSQL da: mahsulot kartasi «Sotuv» — moliya qismi. Davrda yetkazilib optovikka yozilgan
 * bazaviy qatorlar (keyin qaytarilgani ayirilgan), qaytarilgan buyurtmalar va pilot boshidan sotilgan (panel bilan bir
 * filtr).
 */
describePostgres('BE-25: optovik mahsulot sotuvi — moliya (PostgreSQL)', () => {
  let ds: DataSource;
  let ledger: LedgerService;
  let balances: WholesalerBalanceService;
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
  const credited = (
    over: Partial<
      Record<'wholesalerId' | 'productId' | 'from' | 'to', string>
    > = {},
  ) =>
    balances.productCredited({
      wholesalerId: W,
      productId: P,
      ...PERIOD,
      ...over,
    });
  /** «Qaytganlar» oynasi boshi — Toshkent 2027-01-01 00:00 = 2026-12-31T19:00Z. */
  const SINCE = '2027-01-01';
  const reversals = (
    over: Partial<Record<'wholesalerId' | 'productId' | 'since', string>> = {},
  ) =>
    balances.productReversals({
      wholesalerId: W,
      productId: P,
      since: SINCE,
      ...over,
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

  it('davrda yozilgan: HOLD ham, AVAILABLE ham; keyin qaytarilgani summadan ayiriladi va reversedOrders da (yangisi tepada)', async () => {
    const paid = await deliver('2027-01-09T10:00:00.000Z');
    await remit(paid); // Elchi puli keldi — AVAILABLE
    const held = await deliver('2027-01-10T10:00:00.000Z', [
      item({ quantity: 2 }),
    ]); // HOLD
    const states = (await ds.query(
      `SELECT j.order_id AS "orderId", e.state FROM finance.ledger_entry e
         JOIN finance.journal j ON j.id = e.journal_id
        WHERE e.line_kind = 'WHOLESALER_BASE' ORDER BY j.order_id`,
    )) as Array<{ orderId: string; state: string }>;
    expect(states).toEqual([
      { orderId: paid, state: 'AVAILABLE' },
      { orderId: held, state: 'HOLD' },
    ]);
    const r1 = await deliver('2027-01-11T10:00:00.000Z');
    const r2 = await deliver('2027-01-12T10:00:00.000Z', [
      item({ quantity: 3 }),
    ]);
    await giveBack(r2, [item({ quantity: 3 })]);
    await new Promise((resolve) => setTimeout(resolve, 5)); // reversed_at = now() — tartib aniq bo‘lsin
    await giveBack(r1);
    // davrdan oldin va keyin yetkazilgan — kirmaydi (pilot boshidan sotilganga kiradi)
    await deliver('2027-01-05T10:00:00.000Z');
    await deliver('2027-01-20T10:00:00.000Z');

    await expect(credited()).resolves.toEqual({
      credited: {
        amount: 3 * 140000,
        units: 3,
        unitPrice: 140000,
        reversedOrders: [`L-${r1}`, `L-${r2}`],
      },
      lifetime: { units: 5, amount: 5 * 140000 },
    });
  });

  it('lifetime — panel «sotilgan» bilan aynan bir son; boshqa mahsulot alohida', async () => {
    await deliver('2026-12-01T10:00:00.000Z', [item({ quantity: 4 })]);
    const back = await deliver('2027-01-09T10:00:00.000Z');
    await giveBack(back);
    await deliver('2027-01-10T10:00:00.000Z', [
      item(),
      item({ productId: '43', quantity: 5, base: 90000 }),
    ]);

    const { lifetime } = await credited();
    const sold = await balances.soldUnits({ wholesalerId: W });
    expect(sold).toEqual([
      { productId: P, quantity: 5 },
      { productId: '43', quantity: 5 },
    ]);
    expect(lifetime).toEqual({ units: 5, amount: 5 * 140000 });
    await expect(credited({ productId: '43' })).resolves.toEqual({
      credited: {
        amount: 5 * 90000,
        units: 5,
        unitPrice: 90000,
        reversedOrders: [],
      },
      lifetime: { units: 5, amount: 5 * 90000 },
    });
  });

  it('bir dona narxi: hamma qatorda bir xil bo‘lsa — o‘sha; har xil — summa ÷ dona (yaxlitlangan); dona yo‘q — null', async () => {
    await deliver('2027-01-09T10:00:00.000Z', [
      item({ quantity: 2, base: 100000 }),
    ]);
    await deliver('2027-01-10T10:00:00.000Z', [item({ base: 100001 })]);
    await expect(credited()).resolves.toMatchObject({
      credited: { amount: 300001, units: 3, unitPrice: 100000 },
    });
    await deliver('2027-01-11T10:00:00.000Z', [item({ base: 100002 })]);
    // 400003 / 4 = 100000.75 → 100001
    await expect(credited()).resolves.toMatchObject({
      credited: { amount: 400003, units: 4, unitPrice: 100001 },
    });
    // davrda faqat qaytarilgan buyurtma — dona 0, narx null (gateway joriy bazaviy narxni qo‘yadi)
    const only = await deliver('2027-02-01T10:00:00.000Z');
    await giveBack(only);
    await expect(
      credited({ from: '2027-02-01', to: '2027-02-01' }),
    ).resolves.toEqual({
      credited: {
        amount: 0,
        units: 0,
        unitPrice: null,
        reversedOrders: [`L-${only}`],
      },
      lifetime: { units: 4, amount: 400003 },
    });
    await expect(credited({ productId: '77' })).resolves.toEqual({
      credited: { amount: 0, units: 0, unitPrice: null, reversedOrders: [] },
      lifetime: { units: 0, amount: 0 },
    });
  });

  it('aralash buyurtma: boshqa optovik qatori (upsell) va puli kirmaydi; o‘z qatori boshqa optovik buyurtmasida ham kiradi', async () => {
    // shu optovik buyurtmasi: o‘z qatori va boshqa optovikning upsell tovari
    const mixed = await deliver('2027-01-09T10:00:00.000Z', [
      item(),
      item({ productId: '99', wholesalerId: OTHER, base: 50000 }),
    ]);
    // boshqa optovik buyurtmasi, ichida shu optovikning qatori (upsell)
    await deliver('2027-01-10T10:00:00.000Z', [
      item({ productId: '98', wholesalerId: OTHER, base: 60000 }),
      item({ quantity: 2 }),
    ]);
    // shu mahsulot ID si boshqa optovik hisobida (hisob egasi — optovik): W ga kirmaydi
    await deliver('2027-01-11T10:00:00.000Z', [
      item({ wholesalerId: OTHER, quantity: 7, base: 1000 }),
    ]);
    await giveBack(mixed, [
      item(),
      item({ productId: '99', wholesalerId: OTHER, base: 50000 }),
    ]);

    await expect(credited()).resolves.toEqual({
      credited: {
        amount: 2 * 140000,
        units: 2,
        unitPrice: 140000,
        reversedOrders: [`L-${mixed}`],
      },
      lifetime: { units: 2, amount: 2 * 140000 },
    });
    await expect(
      credited({ wholesalerId: OTHER, productId: '99' }),
    ).resolves.toEqual({
      credited: {
        amount: 0,
        units: 0,
        unitPrice: null,
        reversedOrders: [`L-${mixed}`],
      },
      lifetime: { units: 0, amount: 0 },
    });
    await expect(credited({ wholesalerId: OTHER })).resolves.toMatchObject({
      credited: { amount: 7000, units: 7, unitPrice: 1000, reversedOrders: [] },
    });
  });

  it('davr — yetkazilgan vaqt, Toshkent kunlari (UTC+5), ikkalasi ham kiradi', async () => {
    // 2027-01-07 23:59:59.999 Toshkent — kirmaydi; 2027-01-08 00:00 — kiradi
    await deliver('2027-01-07T18:59:59.999Z', [item({ quantity: 1 })]);
    await deliver('2027-01-07T19:00:00.000Z', [item({ quantity: 2 })]);
    // 2027-01-14 23:59:59.999 Toshkent — kiradi; 2027-01-15 00:00 — kirmaydi
    await deliver('2027-01-14T18:59:59.999Z', [item({ quantity: 4 })]);
    await deliver('2027-01-14T19:00:00.000Z', [item({ quantity: 8 })]);

    await expect(credited()).resolves.toMatchObject({
      credited: { units: 6 },
      lifetime: { units: 15 },
    });
    await expect(
      credited({ from: '2027-01-07', to: '2027-01-07' }),
    ).resolves.toMatchObject({ credited: { units: 1 } });
    await expect(
      credited({ from: '2027-01-15', to: '2027-01-15' }),
    ).resolves.toMatchObject({ credited: { units: 8 } });
  });

  it('noto‘g‘ri kirish — 400 details (RPC controller orqali ham), baza so‘ralmaydi', async () => {
    const controller = new SettlementController({} as never, balances);
    const query = jest.spyOn(ds, 'query');
    const ok = { wholesalerId: W, productId: P, ...PERIOD };
    const cases: Array<[Record<string, unknown>, string, string]> = [
      [{ wholesalerId: '' }, 'wholesalerId', 'Optovik ID si noto‘g‘ri'],
      [{ productId: 'abc' }, 'productId', 'Mahsulot ID si noto‘g‘ri'],
      [{ to: undefined }, 'to', 'to YYYY-MM-DD sana bo‘lishi kerak'],
      [{ from: '2027-01-15' }, 'from', 'from to dan keyin bo‘lmasin'],
      [{ from: '2026-01-13' }, 'to', 'Davr 366 kundan oshmasin'],
    ];
    for (const [over, field, error] of cases)
      await expect(
        controller.productCredited({ ...ok, ...over } as never),
      ).rejects.toMatchObject({
        status: 400,
        response: { details: [{ field, error }] },
      });
    expect(query).not.toHaveBeenCalled();
    query.mockRestore();
  });

  describe('«Qaytganlar» — REFUNDED: teskari yozilgan bazaviy qatorlar (FE-23 §7)', () => {
    it('buyurtma bo‘yicha, yangisi tepada: summa — hisobdagi ko‘zgu qatorlari moduli, dona — asl qatorlar; HOLD ham, AVAILABLE ham', async () => {
      const r1 = await deliver('2027-01-05T10:00:00.000Z', [
        item({ quantity: 2 }),
        item({ productId: '43', base: 90000 }),
      ]);
      await giveBack(
        r1,
        [item({ quantity: 2 }), item({ productId: '43', base: 90000 })],
        '2027-01-12T10:00:00.000Z',
      );
      const r2 = await deliver('2027-01-06T10:00:00.000Z', [
        item({ base: 150000 }),
      ]);
      await remit(r2); // AVAILABLE dan teskari
      await giveBack(r2, [item()], '2027-01-13T10:00:00.000Z');
      // qaytarilmagan — chiqmaydi
      await deliver('2027-01-07T10:00:00.000Z');

      await expect(reversals()).resolves.toEqual([
        {
          orderNumber: `L-${r2}`,
          at: '2027-01-13T10:00:00.000Z',
          quantity: 1,
          amount: 150000,
        },
        {
          orderNumber: `L-${r1}`,
          at: '2027-01-12T10:00:00.000Z',
          quantity: 2,
          amount: 2 * 140000,
        },
      ]);
      // summa — hisobda aynan teskari yozilgani (ko‘zgu qatorlari)
      const [mirror] = (await ds.query(
        `SELECT SUM(e.amount)::text AS amount FROM finance.ledger_entry e
           JOIN finance.journal j ON j.id = e.journal_id
          WHERE j.kind = 'ORDER_REVERSAL' AND j.order_id = $1
            AND e.line_kind = 'WHOLESALER_BASE' AND e.product_id = $2`,
        [r1, P],
      )) as Array<{ amount: string }>;
      expect(Number(mirror.amount)).toBe(-2 * 140000);
      await expect(reversals({ productId: '43' })).resolves.toEqual([
        {
          orderNumber: `L-${r1}`,
          at: '2027-01-12T10:00:00.000Z',
          quantity: 1,
          amount: 90000,
        },
      ]);
      // optovik hisobi indeksi bilan (butun ledger_entry ko‘rilmaydi)
      const spy = jest.spyOn(ds, 'query');
      await reversals();
      const [sql, params] = spy.mock.calls[0] as [string, unknown[]];
      spy.mockRestore();
      const plan = await ds.transaction(async (manager) => {
        await manager.query('SET LOCAL enable_seqscan = off');
        return (await manager.query(`EXPLAIN ${sql}`, params)) as Array<{
          'QUERY PLAN': string;
        }>;
      });
      expect(plan.map((row) => row['QUERY PLAN']).join('\n')).toContain(
        'idx_finance_entry_account',
      );
    });

    it('qisman qaytarish moliyada yozilmaydi (egaga savol) — qator chiqmaydi, pul joyida', async () => {
      const part = await deliver('2027-01-05T10:00:00.000Z', [
        item({ quantity: 3 }),
      ]);
      await giveBack(part, [item({ quantity: 1 })], '2027-01-12T10:00:00.000Z');

      await expect(reversals()).resolves.toEqual([]);
      await expect(credited()).resolves.toMatchObject({
        lifetime: { units: 3 },
      });
      const [failure] = (await ds.query(
        `SELECT reason FROM finance.event_failure WHERE event_id = $1`,
        [`ret-${part}`],
      )) as Array<{ reason: string }>;
      expect(failure.reason).toContain('qisman qaytarish');
    });

    it('oyna — teskari yozuv vaqti, Toshkent kuni (UTC+5): 2026-12-31 23:59:59.999 kirmaydi, 2027-01-01 00:00 kiradi', async () => {
      const before = await deliver('2026-12-20T10:00:00.000Z');
      await giveBack(before, [item()], '2026-12-31T18:59:59.999Z');
      const edge = await deliver('2026-12-21T10:00:00.000Z');
      await giveBack(edge, [item()], '2026-12-31T19:00:00.000Z');

      await expect(reversals()).resolves.toEqual([
        {
          orderNumber: `L-${edge}`,
          at: '2026-12-31T19:00:00.000Z',
          quantity: 1,
          amount: 140000,
        },
      ]);
      await expect(reversals({ since: '2026-12-31' })).resolves.toHaveLength(2);
      await expect(reversals({ since: '2027-01-02' })).resolves.toEqual([]);
    });

    it('aralash buyurtma: boshqa optovik qatori va puli kirmaydi; shu mahsulot ID si boshqa optovik hisobida — o‘ziga', async () => {
      const mixed = await deliver('2027-01-05T10:00:00.000Z', [
        item(),
        item({ productId: '99', wholesalerId: OTHER, base: 50000 }),
      ]);
      await giveBack(
        mixed,
        [item(), item({ productId: '99', wholesalerId: OTHER, base: 50000 })],
        '2027-01-10T10:00:00.000Z',
      );
      const foreign = await deliver('2027-01-06T10:00:00.000Z', [
        item({ wholesalerId: OTHER, quantity: 7, base: 1000 }),
      ]);
      await giveBack(
        foreign,
        [item({ wholesalerId: OTHER, quantity: 7, base: 1000 })],
        '2027-01-11T10:00:00.000Z',
      );

      await expect(reversals()).resolves.toEqual([
        {
          orderNumber: `L-${mixed}`,
          at: '2027-01-10T10:00:00.000Z',
          quantity: 1,
          amount: 140000,
        },
      ]);
      await expect(
        reversals({ wholesalerId: OTHER, productId: '99' }),
      ).resolves.toEqual([
        {
          orderNumber: `L-${mixed}`,
          at: '2027-01-10T10:00:00.000Z',
          quantity: 1,
          amount: 50000,
        },
      ]);
      await expect(reversals({ wholesalerId: OTHER })).resolves.toEqual([
        {
          orderNumber: `L-${foreign}`,
          at: '2027-01-11T10:00:00.000Z',
          quantity: 7,
          amount: 7000,
        },
      ]);
    });

    it('noto‘g‘ri kirish — 400 details (RPC controller orqali ham), baza so‘ralmaydi', async () => {
      const controller = new SettlementController({} as never, balances);
      const query = jest.spyOn(ds, 'query');
      const ok = { wholesalerId: W, productId: P, since: SINCE };
      const cases: Array<[Record<string, unknown>, string, string]> = [
        [{ wholesalerId: '' }, 'wholesalerId', 'Optovik ID si noto‘g‘ri'],
        [{ productId: 'abc' }, 'productId', 'Mahsulot ID si noto‘g‘ri'],
        [
          { since: '2027-02-29' },
          'since',
          'since YYYY-MM-DD sana bo‘lishi kerak',
        ],
      ];
      for (const [over, field, error] of cases)
        await expect(
          controller.productReversals({ ...ok, ...over } as never),
        ).rejects.toMatchObject({
          status: 400,
          response: { details: [{ field, error }] },
        });
      expect(query).not.toHaveBeenCalled();
      query.mockRestore();
    });
  });
});
