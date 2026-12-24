import { BadRequestException } from '@nestjs/common';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  FinanceSettingKey,
  OrderStatusChangedEvent,
  WholesalerMoneyState,
  WholesalerSettlementStatus,
} from '@app/common';
import { FINANCE_DB } from '../database';
import { EarlyPaymentService } from './early-payment.service';
import { LedgerService } from './ledger.service';
import { orderEvent } from './order-events.samples';
import { SettlementService } from './settlement.service';
import { StorageFeeService } from './storage-fee.service';
import { WholesalerBalanceService } from './wholesaler-balance.service';
import { WholesalerMoneyService } from './wholesaler-money.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** Session advisory lock: finance sxemasi testlari ketma-ket (BE-23 tekshiruvi). */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;
let schemaLock: Client | undefined;

const W = '15';
const OTHER = '16';
const EAR = '42';
const THERMOS = '43';
type Item = OrderStatusChangedEvent['items'][number];
const { HELD, PAYABLE, PAID, REVERSED } = WholesalerMoneyState;

/**
 * BE-133 (FE-24 «Pul harakatlari») haqiqiy PostgreSQL da. Optovik 15 (Toshkent kunlari):
 * - 09.01: C — quloqchin, Elchi to‘lagan, akt AS-…(PAID) bo‘yicha to‘langan;
 * - 10.01: A — 2 ta quloqchin (Elchi to‘lagan), B — quloqchin (Elchi puli kelmagan), T — termos (kelmagan);
 * - 11.01: D — quloqchin, Elchi to‘lagan, bank fayliga kirgan akt (EXPORTED); 14.01 da mijoz qaytardi;
 * - boshqa optovik (16) — 10.01 da sotuv, 15 ga ko‘rinmaydi.
 */
describePostgres('BE-133: optovik pul harakatlari (PostgreSQL)', () => {
  let ds: DataSource;
  let ledger: LedgerService;
  let money: WholesalerMoneyService;
  let balances: WholesalerBalanceService;
  let seq = 0;
  const ids: Record<string, string> = {};

  const item = (over: Partial<Item> & { base?: number } = {}): Item => {
    const { base = 140000, ...rest } = over;
    return {
      productId: EAR,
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
  const deliver = async (
    at: string,
    items: Item[] = [item()],
    wholesalerId = items[0].wholesalerId ?? W,
  ) => {
    const orderId = String(1000 + ++seq);
    await ledger.onOrderStatusChanged({
      ...orderEvent({
        eventId: `d-${orderId}`,
        orderId,
        orderNumber: `L-${orderId}`,
        leadId: String(8000 + seq),
        affiliateId: '42',
        wholesalerId,
        occurredAt: at,
      }),
      items,
    });
    return orderId;
  };
  const remit = (orderId: string, units = 1) =>
    ledger.onRemittance({
      schemaVersion: 2,
      eventId: `rem-${orderId}`,
      orderId,
      shipmentId: `s-${orderId}`,
      elchiStatus: 'paid',
      collectedFromCustomer: 251000 * units + 40000,
      elchiFee: 40000,
      marketPaidAmount: 251000 * units,
      occurredAt: '2027-01-12T10:00:00.000Z',
    });
  const giveBack = (orderId: string, at: string, items: Item[] = [item()]) =>
    ledger.onOrderReturned({
      eventId: `ret-${orderId}`,
      orderId,
      returnRequestId: `RR-${orderId}`,
      items: items.map((i) => ({
        productId: String(i.productId),
        quantity: i.quantity,
      })),
      occurredAt: at,
    });
  /** Akt: berilgan buyurtmalarning optovik qatorlari bilan (holat — to‘g‘ridan-to‘g‘ri, bank fayli/«To‘landi» siz). */
  const settlement = async (
    status: 'EXPORTED' | 'PAID',
    periodEnd: string,
    orderIds: string[],
  ) => {
    const [journal] = (await ds.query(
      `INSERT INTO finance.journal (kind, reference_id, order_id, gross_amount, event_id, occurred_at)
       VALUES ('WHOLESALER_PAID', $1, NULL, 1, $1, now()) RETURNING id::text AS id`,
      [`test-settlement:${periodEnd}`],
    )) as Array<{ id: string }>;
    const [s] = (await ds.query(
      `INSERT INTO finance.wholesaler_settlement
         (wholesaler_id, period_start, period_end, return_window_days, status, exported_total, exported_at,
          total_amount, paid_at, journal_id)
       VALUES ($1, $2::date - 6, $2::date, 14, $3::text, 1, now(), 1,
               CASE WHEN $3::text = 'PAID' THEN now() END, CASE WHEN $3::text = 'PAID' THEN $4::bigint END)
       RETURNING id::text AS id`,
      [W, periodEnd, status, journal.id],
    )) as Array<{ id: string }>;
    await ds.query(
      `INSERT INTO finance.wholesaler_settlement_item
         (settlement_id, entry_id, order_id, product_id, quantity, amount, delivered_at)
       SELECT $1, e.id, j.order_id, e.product_id, e.quantity, e.amount, j.occurred_at
         FROM finance.ledger_entry e JOIN finance.journal j ON j.id = e.journal_id
        WHERE j.order_id = ANY($2::text[]) AND e.line_kind = 'WHOLESALER_BASE' AND e.reverses_entry_id IS NULL`,
      [s.id, orderIds],
    );
    return `AS-${s.id.padStart(6, '0')}`;
  };
  const list = (over: Record<string, unknown> = {}) =>
    money.movements({ wholesalerId: W, limit: 100, ...over });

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
      entities: FINANCE_DB.entities as never,
      migrations: FINANCE_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    ledger = new LedgerService(ds);
    money = new WholesalerMoneyService(ds);
    balances = new WholesalerBalanceService(ds);

    // 10:00 Toshkent = 05:00Z
    ids.C = await deliver('2027-01-09T05:00:00.000Z');
    await remit(ids.C);
    ids.A = await deliver('2027-01-10T05:00:00.000Z', [item({ quantity: 2 })]);
    await remit(ids.A, 2);
    ids.B = await deliver('2027-01-10T06:00:00.000Z');
    ids.T = await deliver('2027-01-10T07:00:00.000Z', [
      item({ productId: THERMOS, name: 'Termos', base: 60000 }),
    ]);
    ids.D = await deliver('2027-01-11T05:00:00.000Z');
    await remit(ids.D);
    ids.paidAct = await settlement('PAID', '2027-01-10', [ids.C]);
    ids.exportedAct = await settlement('EXPORTED', '2027-01-17', [ids.D]);
    await giveBack(ids.D, '2027-01-14T06:42:00.000Z');
    await deliver(
      '2027-01-10T05:00:00.000Z',
      [item({ wholesalerId: OTHER })],
      OTHER,
    );
  }, 120_000);

  afterAll(async () => {
    await ds?.destroy();
    if (schemaLock) {
      await schemaLock.query('DROP SCHEMA IF EXISTS finance CASCADE');
      await schemaLock.end();
    }
  });

  it('qatorlar: kun × mahsulot × holat, yangisi tepada; teskari yozuv alohida, asl sotuv o‘z holatida', async () => {
    const page = await list();
    expect(
      page.items.map((r) => [
        r.day,
        r.productId,
        r.state,
        r.quantity,
        r.unitPrice,
        r.amount,
        r.entries,
        r.settlementNumber,
      ]),
    ).toEqual([
      ['2027-01-14', EAR, REVERSED, -1, 140000, -140000, 1, null],
      ['2027-01-11', EAR, PAYABLE, 1, 140000, 140000, 1, ids.exportedAct],
      ['2027-01-10', EAR, HELD, 1, 140000, 140000, 1, null],
      ['2027-01-10', THERMOS, HELD, 1, 60000, 60000, 1, null],
      ['2027-01-10', EAR, PAYABLE, 2, 140000, 280000, 1, null],
      ['2027-01-09', EAR, PAID, 1, 140000, 140000, 1, ids.paidAct],
    ]);
    expect(page).toMatchObject({
      total: 6,
      page: 1,
      limit: 100,
      totalPages: 1,
      entries: 6,
      amount: 620000,
      counts: { ALL: 6, HELD: 2, PAYABLE: 2, REVERSED: 1, PAID: 1 },
    });
  });

  it('buyurtmalar, Elchi puli va teskari yozuv tafsiloti (akt qarzi)', async () => {
    const page = await list();
    const reversed = page.items[0];
    expect(reversed.orders).toEqual([
      {
        orderId: ids.D,
        orderNumber: `L-${ids.D}`,
        deliveredAt: '2027-01-11T05:00:00.000Z',
        amount: -140000,
      },
    ]);
    expect(reversed.reversal).toEqual({
      orderNumber: `L-${ids.D}`,
      deliveredAt: '2027-01-11T05:00:00.000Z',
      stateBefore: PAYABLE,
      elchiPaidAt: expect.any(String),
      reversedAt: '2027-01-14T06:42:00.000Z',
      inSettlement: true,
    });
    expect(reversed.reconciliation).toBeNull();
    const held = page.items.find(
      (r) => r.state === HELD && r.productId === EAR,
    )!;
    expect(held).toMatchObject({
      elchiPaidAt: null,
      reconciliation: null,
      reversal: null,
      orders: [
        {
          orderId: ids.B,
          orderNumber: `L-${ids.B}`,
          deliveredAt: '2027-01-10T06:00:00.000Z',
          amount: 140000,
        },
      ],
    });
    const payable = page.items.find(
      (r) => r.state === PAYABLE && r.day === '2027-01-10',
    )!;
    expect(payable.elchiPaidAt).toEqual(expect.any(String));
  });

  it('jami hisob paneli bilan bir xil: ushlab turilgan = HELD, hamma yozuvlar yig‘indisi = yozilgan − qaytarilgan', async () => {
    const page = await list();
    const panel = await balances.balance({ wholesalerId: W });
    const sum = (state: WholesalerMoneyState) =>
      page.items
        .filter((r) => r.state === state)
        .reduce((s, r) => s + r.amount, 0);
    expect(sum(HELD)).toBe(panel.held);
    const [{ net }] = (await ds.query(
      `SELECT COALESCE(SUM(e.amount), 0)::int AS net FROM finance.ledger_entry e
         JOIN finance.account a ON a.id = e.account_id
        WHERE a.type = 'WHOLESALER' AND a.owner_id = $1 AND e.line_kind = 'WHOLESALER_BASE'`,
      [W],
    )) as Array<{ net: number }>;
    expect(page.amount).toBe(net);
  });

  it('filtrlar: holat (tablar soni o‘zgarmaydi), kun, mahsulot, buyurtma raqami; sahifalash', async () => {
    const held = await list({ state: HELD });
    expect(held.items.map((r) => r.state)).toEqual([HELD, HELD]);
    expect(held).toMatchObject({
      total: 2,
      entries: 2,
      amount: 200000,
      counts: { ALL: 6, HELD: 2, PAYABLE: 2, REVERSED: 1, PAID: 1 },
    });

    const day = await list({ from: '2027-01-10', to: '2027-01-10' });
    expect(day.items.map((r) => r.day)).toEqual([
      '2027-01-10',
      '2027-01-10',
      '2027-01-10',
    ]);
    expect(day.counts).toEqual({
      ALL: 3,
      HELD: 2,
      PAYABLE: 1,
      REVERSED: 0,
      PAID: 0,
    });

    const thermos = await list({ productId: THERMOS });
    expect(thermos.items.map((r) => r.productId)).toEqual([THERMOS]);

    for (const search of [`L-${ids.D}`, ids.D, `l${ids.D}`]) {
      const found = await list({ search });
      expect(found.items.map((r) => r.state)).toEqual([REVERSED, PAYABLE]);
    }
    await expect(list({ search: 'abc' })).resolves.toMatchObject({
      items: [],
      total: 0,
    });

    const p2 = await list({ limit: 4, page: 2 });
    expect(p2).toMatchObject({ total: 6, page: 2, limit: 4, totalPages: 2 });
    expect(p2.items.map((r) => r.state)).toEqual([PAYABLE, PAID]);
    const beyond = await list({ limit: 4, page: 5 });
    expect(beyond).toMatchObject({ items: [], total: 6 });
  });

  it('Elchi sverkasi: mos — MATCHED; ochiq farq — MISMATCH; farq izoh bilan yopilsa — MATCHED', async () => {
    const row = async () =>
      (await list({ state: PAYABLE, from: '2027-01-10', to: '2027-01-10' }))
        .items[0].reconciliation;
    await ds.query(
      `UPDATE finance.remittance_item SET match_state = 'MATCHED', resolution_comment = NULL,
              resolved_by = NULL, resolved_at = NULL WHERE order_id = $1`,
      [ids.A],
    );
    await expect(row()).resolves.toBe('MATCHED');
    await ds.query(
      `UPDATE finance.remittance_item SET match_state = 'MISMATCH' WHERE order_id = $1`,
      [ids.A],
    );
    await expect(row()).resolves.toBe('MISMATCH');
    await ds.query(
      `UPDATE finance.remittance_item SET resolution_comment = 'kassa bilan tekshirildi', resolved_by = '5',
              resolved_at = now() WHERE order_id = $1`,
      [ids.A],
    );
    await expect(row()).resolves.toBe('MATCHED');
  });

  it('faqat o‘z hisobi: boshqa optovik yozuvlari ko‘rinmaydi; hisobi yo‘q optovik — bo‘sh', async () => {
    const other = await money.movements({ wholesalerId: OTHER });
    expect(other.items.map((r) => r.orders[0].orderId)).not.toContain(ids.A);
    expect(other.total).toBe(1);
    await expect(
      money.movements({ wholesalerId: '999' }),
    ).resolves.toMatchObject({
      items: [],
      total: 0,
      entries: 0,
      amount: 0,
      counts: { ALL: 0, HELD: 0, PAYABLE: 0, REVERSED: 0, PAID: 0 },
    });
  });

  it('noto‘g‘ri kirish — 400', async () => {
    for (const bad of [
      { wholesalerId: 'x' },
      { wholesalerId: W, state: 'HOLD' },
      { wholesalerId: W, from: '2027-02-30' },
      { wholesalerId: W, from: '2027-01-12', to: '2027-01-11' },
      { wholesalerId: W, productId: '-1' },
    ])
      await expect(money.movements(bad)).rejects.toBeInstanceOf(
        BadRequestException,
      );
  });

  // oxirgi test: haftalik aktlar hamma optovikka tuziladi, yuqoridagi testlar holatini o‘zgartiradi
  it('saqlash haqi (BE-118) va erta to‘lov (BE-120): ro‘yxatda faqat tovar puli, yig‘indi panel bilan mos; o‘tkazmasiz akt — PAID', async () => {
    const X = '17';
    const nowMs = jest
      .spyOn(SettlementService.prototype as never, 'nowMs' as never)
      .mockReturnValue(Date.parse('2027-04-01T00:00:00Z') as never);
    const catalog = {
      send: (_: unknown, { ids }: { ids: string[] }) =>
        of(
          ids.map((id) => ({
            id,
            name: `Optovik ${id}`,
            tin: '301234567',
            bankName: 'Ipoteka bank',
            bankAccount: '20208000900123456789',
            bankMfo: '00450',
            contractNumber: 'K-12',
            contractDate: '2026-12-01',
          })),
        ),
    };
    const acts = new SettlementService(ds, ledger, catalog as never);
    const early = new EarlyPaymentService(ds, ledger, acts);
    const act = async (periodEnd: string) =>
      (await acts.list({ query: { periodEnd, wholesalerId: X } })).items[0];
    try {
      await acts.updateSettings({
        dto: {
          payerName: 'Elchi Marketplace MChJ',
          payerTin: '305000000',
          payerAccount: '20208000900100000001',
          payerMfo: '01158',
          payerBankName: 'Kapitalbank',
          paymentPurposeCode: '00668',
        },
        changedBy: '1',
      });
      for (const [key, value] of [
        ['return_window_days', 10],
        [FinanceSettingKey.STORAGE_FEE_PER_UNIT_DAY, 1_000],
        [FinanceSettingKey.EARLY_PAYMENT_FEE_PERCENT, 2],
        [FinanceSettingKey.EARLY_PAYMENT_LIMIT, 10_000_000],
      ])
        await ds.query(
          `INSERT INTO finance.setting (key, value, effective_from, changed_by)
           VALUES ($1, $2, '2026-12-01T00:00:00+05:00', 'test')
           ON CONFLICT (key, effective_from) DO UPDATE SET value = EXCLUDED.value`,
          [key, value],
        );

      // 1-hafta: 140 000 tovar, 200 000 saqlash haqi — akt o‘tkazmasiz yopiladi (NETTED), 60 000 qarz qoladi
      const small = await deliver('2027-01-12T05:00:00.000Z', [
        item({ wholesalerId: X }),
      ]);
      await remit(small);
      await new StorageFeeService(ds, ledger).onDaily({
        eventId: `storage:${X}:2027-01-20`,
        wholesalerId: X,
        day: '2027-01-20',
        staleDays: 90,
        lots: [
          {
            lotId: '348',
            lotNumber: 'PS-000120',
            productId: EAR,
            productName: 'Simsiz quloqchin',
            sku: 'EAR-01',
            quantity: 200,
          },
        ],
      });
      await acts.run({ asOf: '2027-01-25T04:00:00.000Z' });
      await acts.bankFile({ periodEnd: '2027-01-24' });
      const netted = await act('2027-01-24');
      expect(netted).toMatchObject({
        status: WholesalerSettlementStatus.NETTED,
        payoutAmount: 0,
        carriedDebt: 60_000,
      });

      // 2-hafta: 1 400 000 tovar; 500 000 erta to‘langan, qarz 60 000 — aktda 840 000 o‘tkaziladi
      const big = await deliver('2027-01-20T05:00:00.000Z', [
        item({ wholesalerId: X, quantity: 10 }),
      ]);
      await remit(big, 10);
      const { id } = await early.create({
        wholesalerId: X,
        userId: '900',
        amount: 500_000,
      });
      await early.approve({ id, approverId: '7' });
      await early.bankFile({ id, exportedBy: '8' });
      await early.markPaid({ id, paidBy: '7' });
      await acts.run({ asOf: '2027-02-01T04:00:00.000Z' });
      await acts.bankFile({ periodEnd: '2027-01-31' });
      const paid = await act('2027-01-31');
      await acts.markPaid({ id: paid.id, paidBy: '7' });
      // hali Elchi puli kelmagan sotuv
      await deliver('2027-02-05T05:00:00.000Z', [item({ wholesalerId: X })]);

      const page = await money.movements({ wholesalerId: X });
      expect(
        page.items.map((r) => [r.day, r.state, r.amount, r.settlementNumber]),
      ).toEqual([
        ['2027-02-05', HELD, 140_000, null],
        ['2027-01-20', PAID, 1_400_000, paid.number],
        ['2027-01-12', PAID, 140_000, netted.number],
      ]);
      const panel = await balances.balance({ wholesalerId: X });
      expect(panel).toEqual({
        held: 140_000,
        payable: 0,
        paid: 840_000,
        storageFees: 200_000,
        earlyPayments: 500_000,
      });
      expect(page.amount).toBe(
        panel.held +
          panel.payable +
          panel.paid +
          panel.storageFees +
          panel.earlyPayments,
      );
    } finally {
      nowMs.mockRestore();
    }
  });
});
