import { Client } from 'pg';
import { DataSource } from 'typeorm';
import {
  BalanceMovementKind,
  BalanceMovementState,
  BalanceMovementStateFilter,
  FinanceBalanceMovementsQuery,
  OutboxEvent,
  WithdrawalRuleCode,
  WithdrawalStatus,
} from '@app/common';
import { inspectPdf } from '@app/common/pdf/pdf-inspect';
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
import { CreateTextSetting1796774400000 } from '../migrations/1796774400000-create-text-setting';
import { CreateSelfEmployed1798761600000 } from '../migrations/1798761600000-create-self-employed';
import { CreatePayoutCard1799107200000 } from '../migrations/1799107200000-create-payout-card';
import { CreateReturnPending1799193600000 } from '../migrations/1799193600000-create-return-pending';
import { CreateOrderFact1799280000000 } from '../migrations/1799280000000-create-order-fact';
import { AddDeliveryRoundingLineKind1799452800000 } from '../migrations/1799452800000-add-delivery-rounding-line-kind';
import { FinanceOutbox1800000006800 } from '../migrations/1800000006800-finance-outbox';
import { BalanceMovements1800000010407 } from '../migrations/1800000010407-balance-movements';
import { Be81OperatorFee1800000140081 } from '../migrations/1800000140081-be81-operator-fee';
import { BalanceCheckService } from './balance-check.service';
import { BalanceMovementsService } from './balance-movements.service';
import { LedgerService } from './ledger.service';
import { orderEvent } from './order-events.samples';
import { SelfEmployedService } from './self-employed.service';
import { WithdrawalReceiptService } from './withdrawal-receipt.service';
import { WithdrawalService } from './withdrawal.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** Session advisory lock: finance sxemasi testlari ketma-ket (BE-23 tekshiruvi). */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;
let schemaLock: Client | undefined;

/**
 * BE-25 / FE-07: sotuvchi «Balans harakatlari» (§2), pul yechish xato kodlari (§3), rad etilgan vaqt (§4), kvitansiya
 * (§5) va «Tekshiruvda» (§7) — haqiqiy PostgreSQL, ledger hodisalari orqali.
 */
describePostgres('BE-25 / FE-07 balans harakatlari (PostgreSQL)', () => {
  let ds: DataSource;
  let ledger: LedgerService;
  let withdrawals: WithdrawalService;
  let movements: BalanceMovementsService;
  let receipts: WithdrawalReceiptService;
  let check: BalanceCheckService;
  let seq = 0;

  /** Yetkazilgan buyurtma: haq 65 000; `sale` > 251 000 — ustama (sotuvchiga 85%). */
  const deliver = (o: {
    orderId: string;
    leadId: string;
    affiliateId?: string;
    streamId?: string;
    at: string;
    sale?: number;
    name?: string;
  }) =>
    ledger.onOrderStatusChanged(
      orderEvent(
        {
          eventId: `d-${o.orderId}`,
          orderId: o.orderId,
          orderNumber: `L-${o.orderId}`,
          leadId: o.leadId,
          affiliateId: o.affiliateId ?? '42',
          streamId: o.streamId ?? '31',
          codAmount: (o.sale ?? 251000) + 40000,
          occurredAt: o.at,
        },
        {
          salePrice: o.sale ?? 251000,
          ...(o.name ? { name: o.name } : {}),
        },
      ),
    );
  /** Elchi o‘tkazmasi: HOLD → AVAILABLE (tekshiruvdagi haq HOLD da qoladi). */
  const remit = (orderId: string, sale = 251000) =>
    ledger.onRemittance({
      schemaVersion: 2,
      eventId: `rem-${orderId}`,
      orderId,
      shipmentId: `s-${orderId}`,
      elchiStatus: 'paid',
      collectedFromCustomer: sale + 40000,
      elchiFee: 40000,
      marketPaidAmount: sale,
      occurredAt: '2026-11-20T10:00:00.000Z',
    });
  const feeHold = (
    status: 'HELD' | 'CANCELLED',
    leadId: string,
    reason: string,
  ) =>
    ledger.onFeeHold(
      {
        eventId: `fee-${++seq}`,
        incidentId: '12',
        affiliateId: '42',
        leadIds: [leadId],
        reason,
        at: '2026-11-12T12:00:00.000Z',
      },
      status,
    );
  const selfEmployed = (affiliateId = '42') =>
    new SelfEmployedService(ds, { get: () => undefined } as never).setManually({
      affiliateId,
      selfEmployed: true,
      updatedBy: '7',
      fullName: 'Jasur Toshmatov',
    });
  const list = (q: Partial<FinanceBalanceMovementsQuery> = {}) =>
    movements.list({ affiliateId: '42', limit: 20, ...q });
  const leadsOf = async (q: Partial<FinanceBalanceMovementsQuery> = {}) =>
    (await list(q)).items.map((i) => `${i.kind}:${i.leadId ?? '-'}`);

  /**
   * Sotuvchi 42: 601 mavjud (ustama bilan), 602 ushlab turilgan (Toshkent kuni 12-noyabr, UTC da 11-noyabr), 603
   * qaytarilgan, 604 tekshiruvda, 605 bekor qilingan, 60 000 lik to‘langan pul yechish. Sotuvchi 43: 701.
   */
  const seed = async () => {
    await deliver({
      orderId: '601',
      leadId: '9101',
      at: '2026-11-10T05:00:00.000Z',
      sale: 276000,
      name: 'Simsiz quloqchinlar',
    });
    await remit('601', 276000);
    await deliver({
      orderId: '602',
      leadId: '9102',
      streamId: '32',
      at: '2026-11-11T19:30:00.000Z',
    });
    await deliver({
      orderId: '603',
      leadId: '9103',
      at: '2026-11-12T05:00:00.000Z',
    });
    await remit('603');
    await ledger.onOrderReturned({
      eventId: 'ret-603',
      orderId: '603',
      returnRequestId: 'RR-603',
      items: [{ productId: '88', quantity: 1 }],
      occurredAt: '2026-11-13T06:00:00.000Z',
    });
    await feeHold('HELD', '9104', 'Tasdiq shubhali');
    await deliver({
      orderId: '604',
      leadId: '9104',
      at: '2026-11-12T10:00:00.000Z',
    });
    await remit('604');
    await feeHold('CANCELLED', '9105', 'Sotuvchi bloklandi');
    await deliver({
      orderId: '605',
      leadId: '9105',
      streamId: '32',
      at: '2026-11-12T11:00:00.000Z',
    });
    await remit('605');
    await deliver({
      orderId: '701',
      leadId: '9201',
      affiliateId: '43',
      streamId: '41',
      at: '2026-11-12T12:00:00.000Z',
    });
    await selfEmployed();
    const req = await withdrawals.create({ affiliateId: '42', amount: 60_000 });
    await withdrawals.approve({
      id: req.id,
      approverId: '7',
      currentFullName: 'Jasur Toshmatov',
    });
    await withdrawals.markPaid({ id: req.id, paidBy: '8' });
    return req.id;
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
      entities: [OutboxEvent],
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
        CreateTextSetting1796774400000,
        CreateSelfEmployed1798761600000,
        CreatePayoutCard1799107200000,
        CreateReturnPending1799193600000,
        CreateOrderFact1799280000000,
        AddDeliveryRoundingLineKind1799452800000,
        FinanceOutbox1800000006800,
        BalanceMovements1800000010407,
        Be81OperatorFee1800000140081,
      ],
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    ledger = new LedgerService(ds);
    withdrawals = new WithdrawalService(ds, ledger);
    movements = new BalanceMovementsService(ds);
    receipts = new WithdrawalReceiptService(ds);
    check = new BalanceCheckService(ds);
  }, 300_000);

  beforeEach(async () => {
    await ds.query(`TRUNCATE finance.settlement_dispute, finance.wholesaler_settlement_item, finance.wholesaler_settlement,
      finance.withdrawal_approval, finance.withdrawal_request, finance.affiliate_payout_profile,
      finance.self_employed_application, finance.ledger_entry, finance.operator_fee, finance.journal, finance.remittance_item,
      finance.elchi_remittance, finance.balance_check, finance.processed_event, finance.event_failure,
      finance.fee_hold, finance.outbox_event, finance.order_fact, finance.text_setting`);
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

  it('§2: faqat o‘z yozuvlari — haq, teskari yozuv, tekshiruvdagi va bekor qilingan haq, pul yechish; yangisi birinchi', async () => {
    const withdrawalId = await seed();
    const page = await list();
    expect(page).toMatchObject({ total: 7, page: 1, limit: 20, totalPages: 1 });
    expect(
      page.items.map((i) => `${i.kind}:${i.state}:${i.leadId ?? '-'}`),
    ).toEqual([
      'WITHDRAWAL:PAID:-',
      'REVERSAL:REVERSED:L-9103',
      'FEE_CANCELLED:CANCELLED:L-9105',
      'FEE:REVIEW:L-9104',
      'FEE:REVERSED:L-9103',
      'FEE:HOLD:L-9102',
      'FEE:AVAILABLE:L-9101',
    ]);
    // boshqa sotuvchining (43) lidi umuman yo‘q
    expect(page.items.some((i) => i.leadId === 'L-9201')).toBe(false);
    const [paid, reversal, cancelled, review, reversed, hold, available] =
      page.items;
    expect(paid).toMatchObject({
      amount: -60_000,
      withdrawalId,
      cardMask: null,
      taxAmount: 600,
      netAmount: 59_400,
      streamId: null,
      productName: null,
      baseFee: null,
    });
    expect(reversal).toMatchObject({
      amount: -65_000,
      originalAmount: 65_000,
      streamId: '31',
      productName: 'Simsiz quloqchin',
      baseFee: null,
      releasedAt: null,
    });
    expect(new Date(reversal.at).toISOString()).toBe(
      '2026-11-13T06:00:00.000Z',
    );
    expect(new Date(reversal.originalAt!).toISOString()).toBe(
      '2026-11-12T05:00:00.000Z',
    );
    expect(cancelled).toMatchObject({
      amount: 65_000,
      reason: 'Sotuvchi bloklandi',
      releasedAt: null,
      streamId: '32',
    });
    expect(review).toMatchObject({
      amount: 65_000,
      reason: 'Tasdiq shubhali',
      releasedAt: null,
    });
    expect(reversed.releasedAt).not.toBeNull(); // Elchi o‘tkazgan, keyin qaytarilgan
    expect(reversed.reason).toBeNull();
    expect(hold).toMatchObject({ releasedAt: null, streamId: '32' });
    // ustama: sahifa 276 000 − tasdiqlangan 251 000 = 25 000, sotuvchiga 85% — 21 250
    expect(available).toMatchObject({
      kind: BalanceMovementKind.FEE,
      state: BalanceMovementState.AVAILABLE,
      amount: 86_250,
      baseFee: 65_000,
      markup: 21_250,
      pagePrice: 276_000,
      approvedPrice: 251_000,
      productName: 'Simsiz quloqchinlar',
      productId: '88',
      itemCount: 1,
      streamId: '31',
      reason: null,
    });
    expect(available.releasedAt).not.toBeNull();
    expect(new Date(available.at).toISOString()).toBe(
      '2026-11-10T05:00:00.000Z',
    );
    // ustamasiz haq — markup 0, ikki narx teng
    expect(hold).toMatchObject({
      baseFee: 65_000,
      markup: 0,
      pagePrice: 251_000,
      approvedPrice: 251_000,
    });

    // Tenglik: mavjud = Σ AVAILABLE + Σ PAID; ushlab turilgan = Σ HOLD + REVIEW + CANCELLED; REVERSED juftligi — 0
    const balance = await withdrawals.balance({ affiliateId: '42' });
    const sum = (states: string[]) =>
      page.items
        .filter((i) => states.includes(i.state))
        .reduce((s, i) => s + i.amount, 0);
    expect(sum(['AVAILABLE', 'PAID'])).toBe(balance.available);
    expect(sum(['HOLD', 'REVIEW', 'CANCELLED'])).toBe(balance.hold);
    expect(sum(['REVERSED'])).toBe(0);
    await expect(check.run()).resolves.toMatchObject({ ok: true });

    // sotuvchi 43 faqat o‘zinikini ko‘radi; hisobi yo‘q sotuvchi — bo‘sh
    const other = await movements.list({ affiliateId: '43' });
    expect(other.items.map((i) => i.leadId)).toEqual(['L-9201']);
    expect(await movements.list({ affiliateId: '44' })).toEqual({
      items: [],
      total: 0,
      page: 1,
      limit: 10,
      totalPages: 0,
    });
  });

  it('§2: filtrlar — holat, sahifa, Toshkent kuni (ikkala chegara ham kiradi)', async () => {
    await seed();
    const S = BalanceMovementStateFilter;
    expect(await leadsOf({ state: S.HOLD })).toEqual(['FEE:L-9102']);
    expect(await leadsOf({ state: S.AVAILABLE })).toEqual(['FEE:L-9101']);
    expect(await leadsOf({ state: S.REVERSED })).toEqual([
      'REVERSAL:L-9103',
      'FEE:L-9103',
    ]);
    expect(await leadsOf({ state: S.REVIEW })).toEqual(['FEE:L-9104']);
    expect(await leadsOf({ state: S.CANCELLED })).toEqual([
      'FEE_CANCELLED:L-9105',
    ]);
    // sahifa: teskari yozuv asl buyurtma sahifasi bo‘yicha; pul yechish sahifaga bog‘lanmagan
    expect(await leadsOf({ streamId: '31' })).toEqual([
      'REVERSAL:L-9103',
      'FEE:L-9104',
      'FEE:L-9103',
      'FEE:L-9101',
    ]);
    expect(await leadsOf({ streamId: '41' })).toEqual([]); // boshqa sotuvchining sahifasi
    expect(await leadsOf({ streamId: '32', state: S.HOLD })).toEqual([
      'FEE:L-9102',
    ]);
    // 602 — UTC da 11-noyabr 19:30, Toshkentda 12-noyabr 00:30
    expect(await leadsOf({ from: '2026-11-12', to: '2026-11-12' })).toEqual([
      'FEE_CANCELLED:L-9105',
      'FEE:L-9104',
      'FEE:L-9103',
      'FEE:L-9102',
    ]);
    expect(await leadsOf({ from: '2026-11-11', to: '2026-11-11' })).toEqual([]);
    expect(await leadsOf({ to: '2026-11-10' })).toEqual(['FEE:L-9101']);
    expect(await leadsOf({ from: '2026-11-13', to: '2026-11-13' })).toEqual([
      'REVERSAL:L-9103',
    ]);
    // noto‘g‘ri kiritma — 400
    for (const bad of [
      { state: 'PAID' as BalanceMovementStateFilter },
      { from: '2026-02-30' },
      { to: '14.01.2027' },
      { from: '2026-11-13', to: '2026-11-12' },
      { streamId: 'abc' },
      { affiliateId: 'A' },
    ])
      await expect(list(bad)).rejects.toMatchObject({ status: 400 });
  });

  it('§2: sahifalash — soni, oxirgi sahifa, sahifadan keyin bo‘sh, limit 100 gacha', async () => {
    await seed();
    const first = await list({ limit: 3 });
    expect(first).toMatchObject({ total: 7, page: 1, limit: 3, totalPages: 3 });
    expect(first.items).toHaveLength(3);
    const second = await list({ limit: 3, page: 2 });
    const third = await list({ limit: 3, page: 3 });
    expect(third.items).toHaveLength(1);
    expect(
      new Set(
        [...first.items, ...second.items, ...third.items].map((i) => i.id),
      ).size,
    ).toBe(7);
    expect(await list({ limit: 3, page: 4 })).toMatchObject({
      items: [],
      total: 7,
      totalPages: 3,
    });
    expect(await list({ limit: 500 })).toMatchObject({ limit: 100 });
    expect(await movements.list({ affiliateId: '42' })).toMatchObject({
      limit: 10,
      page: 1,
    });
    await expect(
      list({ page: Number.MAX_SAFE_INTEGER, limit: 100 }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('§7: «Tekshiruvda» va qaytarilganlar soni balansda; §4: rad etilgan vaqt va kim', async () => {
    await seed();
    expect(await withdrawals.balance({ affiliateId: '42' })).toMatchObject({
      hold: 195_000, // 602 + 604 + 605
      review: 65_000,
      reviewLeads: 1,
      returnedOrders: 1,
    });
    expect(await withdrawals.balance({ affiliateId: '43' })).toMatchObject({
      review: 0,
      reviewLeads: 0,
      returnedOrders: 0,
    });
    // tekshiruv yopildi — haq mavjudga o‘tadi, «Tekshiruvda» 0
    await ledger.onFeeHold(
      {
        eventId: 'fee-release',
        incidentId: '12',
        affiliateId: '42',
        leadIds: ['9104'],
        reason: 'Tekshirildi',
        at: '2026-11-14T12:00:00.000Z',
      },
      'RELEASED',
    );
    expect(await withdrawals.balance({ affiliateId: '42' })).toMatchObject({
      review: 0,
      reviewLeads: 0,
    });
    expect(
      await leadsOf({ state: BalanceMovementStateFilter.AVAILABLE }),
    ).toEqual(['FEE:L-9104', 'FEE:L-9101']);

    // §4: rad etilgan so‘rovda vaqt va xodim; ochiq so‘rovda — null
    await ds.query(
      `UPDATE finance.withdrawal_request SET request_day = request_day - 1`,
    );
    const open = await withdrawals.create({
      affiliateId: '42',
      amount: 50_000,
    });
    expect(open).toMatchObject({ rejectedAt: null, rejectedBy: null });
    await withdrawals.reject({ id: open.id, rejectedBy: '9', reason: 'Karta' });
    const mine = await withdrawals.listMine({
      affiliateId: '42',
      query: { status: WithdrawalStatus.REJECTED },
    });
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]).toMatchObject({
      rejectedBy: '9',
      rejectReason: 'Karta',
    });
    expect(mine.items[0].rejectedAt).toBeInstanceOf(Date);
  });

  it('§3: pul yechish qoida xatolari — o‘z kodi bilan, matn o‘zgarmagan (400)', async () => {
    await deliver({
      orderId: '801',
      leadId: '9301',
      at: '2026-11-10T05:00:00.000Z',
    });
    await remit('801');
    const reject = (amount: number, code: string, message: string) =>
      expect(
        withdrawals.create({ affiliateId: '42', amount }),
      ).rejects.toMatchObject({
        status: 400,
        response: { errorCode: code, message },
      });
    await reject(
      40_000,
      WithdrawalRuleCode.BELOW_MIN,
      'Eng kam so‘rov — 50000 so‘m (so‘ralgani 40000)',
    );
    await reject(
      50_000,
      WithdrawalRuleCode.NOT_SELF_EMPLOYED,
      'O‘zini o‘zi band qilganlik maqomi tasdiqlanmagan — to‘lov qilinmaydi (T01:471)',
    );
    await selfEmployed();
    await reject(
      70_000,
      WithdrawalRuleCode.OVER_AVAILABLE,
      'Yechish mumkin bo‘lgan summa 65000 so‘m — so‘ralgani 70000',
    );
    await withdrawals.create({ affiliateId: '42', amount: 50_000 });
    await reject(
      50_000,
      WithdrawalRuleCode.DAILY_LIMIT,
      'Bugun so‘rov yuborilgan: kuniga bitta so‘rov',
    );
  });

  it('§5: kvitansiya — faqat o‘z PAID so‘rovi (PDF), qolgani 404', async () => {
    const paidId = await seed();
    await ds.query(
      `INSERT INTO finance.text_setting (key, value, effective_from) VALUES
         ('payer_name', 'Elchi Market MChJ', '2026-01-01T00:00:00Z'),
         ('payer_tin', '312345678', '2026-01-01T00:00:00Z')`,
    );
    const file = await receipts.receipt({ affiliateId: '42', id: paidId });
    expect(file).toMatchObject({
      fileName: `kvitansiya_${paidId}.pdf`,
      contentType: 'application/pdf',
    });
    const pdf = Buffer.from(file.base64, 'base64');
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const { text, pages } = inspectPdf(pdf);
    expect(pages).toHaveLength(1);
    for (const part of [
      'PUL O‘TKAZILGANI HAQIDA KVITANSIYA',
      'Elchi Market MChJ, STIR 312345678',
      'Jasur Toshmatov (sotuvchi ID 42)',
      'moliya bo‘limi qo‘lda o‘tkazdi',
      '60 000 so‘m',
      '−600 so‘m',
      '59 400 so‘m',
    ])
      expect(text).toContain(part);

    // boshqa sotuvchi, to‘lanmagan, yo‘q va noto‘g‘ri ID — bir xil 404
    await deliver({
      orderId: '606',
      leadId: '9106',
      at: '2026-11-14T05:00:00.000Z',
    });
    await remit('606');
    await ds.query(
      `UPDATE finance.withdrawal_request SET request_day = request_day - 1`,
    );
    const open = await withdrawals.create({
      affiliateId: '42',
      amount: 50_000,
    });
    for (const input of [
      { affiliateId: '43', id: paidId },
      { affiliateId: '42', id: open.id },
      { affiliateId: '42', id: '999999' },
      { affiliateId: '42', id: 'abc' },
    ])
      await expect(receipts.receipt(input)).rejects.toMatchObject({
        status: 404,
        message: 'Kvitansiya topilmadi',
      });
    await withdrawals.reject({ id: open.id, rejectedBy: '9', reason: 'x' });
    await expect(
      receipts.receipt({ affiliateId: '42', id: open.id }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('indekslar: harakatlar sotuvchi hisobi indeksidan, jadvalni to‘liq o‘qimasdan', async () => {
    await seed();
    await ds.query('ANALYZE finance.ledger_entry');
    await ds.query('SET enable_seqscan = off');
    try {
      const [{ id }] = (await ds.query(
        `SELECT id::text FROM finance.account WHERE type = 'AFFILIATE' AND owner_id = '42'`,
      )) as Array<{ id: string }>;
      const plan = (
        (await ds.query(
          `EXPLAIN SELECT e.journal_id, bool_or(e.state = 'HOLD') FROM finance.ledger_entry e
            WHERE e.account_id = $1 AND e.line_kind IN ('AFFILIATE_FEE', 'AFFILIATE_MARKUP', 'WITHDRAWAL')
            GROUP BY e.journal_id`,
          [id],
        )) as Array<{ 'QUERY PLAN': string }>
      )
        .map((r) => r['QUERY PLAN'])
        .join('\n');
      expect(plan).toContain('idx_finance_entry_affiliate_movement');
    } finally {
      await ds.query('RESET enable_seqscan');
    }
  });
});
