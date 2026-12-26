import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { openPinfl, sealPinfl } from '@app/common';
import { FINANCE_DB } from '../database';
import { BalanceCheckService } from './balance-check.service';
import { LedgerService } from './ledger.service';
import { orderEvent } from './order-events.samples';
import { SelfEmployedService } from './self-employed.service';
import {
  currentTashkentYear,
  monthRange,
  TaxWithholdingService,
} from './tax-withholding.service';
import { WithdrawalService } from './withdrawal.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** Session advisory lock: finance sxemasi testlari ketma-ket (BE-23 tekshiruvi bilan bir qulf). */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;
const KEY = 'k'.repeat(40);

describe('monthRange (Toshkent oyi)', () => {
  it('oy chegaralari UTC+5, dekabr — keyingi yil yanvarigacha', () => {
    expect(monthRange('2026-12')).toEqual({
      from: '2026-11-30T19:00:00.000Z',
      to: '2026-12-31T19:00:00.000Z',
    });
    expect(monthRange('2027-01').from).toBe('2026-12-31T19:00:00.000Z');
  });
  it.each(['2026-13', '2026-1', '26-01', '', 'abc', '2026-00'])(
    'noto‘g‘ri oy «%s» — 400',
    (m) => {
      expect(() => monthRange(m)).toThrow('month: YYYY-MM');
    },
  );
  it('joriy yil Toshkent vaqti bo‘yicha (31-dekabr 20:00 UTC — yangi yil)', () => {
    expect(currentTashkentYear(new Date('2026-12-31T20:00:00Z'))).toBe('2027');
    expect(currentTashkentYear(new Date('2026-12-31T18:00:00Z'))).toBe('2026');
  });
});

/** BE-63: soliq reestri va daromad ma’lumotnomasi — haqiqiy PostgreSQL, BE-22 ledger va BE-23 pul yechish orqali. */
describePostgres('BE-63 1% soliq reestri (PostgreSQL)', () => {
  let ds: DataSource;
  let schemaLock: Client | undefined;
  let ledger: LedgerService;
  let withdrawals: WithdrawalService;
  let selfEmployed: SelfEmployedService;
  let check: BalanceCheckService;
  let svc: TaxWithholdingService;
  let seq = 0;

  const thisMonth = () =>
    new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 7);
  const previousMonth = () => {
    const [y, m] = thisMonth().split('-').map(Number);
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  };

  /** Sotuvchiga «mavjud» pul: yetkazilgan buyurtma va Elchi o‘tkazmasi (HOLD → AVAILABLE). */
  const fund = async (affiliateId: string, fee: number) => {
    const orderId = String(700 + ++seq);
    const approved = 140000 + fee + 12000;
    await ledger.onOrderStatusChanged(
      orderEvent(
        {
          eventId: `d-${orderId}`,
          orderId,
          leadId: String(9000 + seq),
          affiliateId,
          codAmount: approved + 40000,
        },
        {
          approvedPrice: approved,
          salePrice: approved,
          basePrice: 140000,
          split: { affiliateFee: fee, callCenterFee: 12000, hiddenDelivery: 0 },
        },
      ),
    );
    await ledger.onRemittance({
      schemaVersion: 2,
      eventId: `rem-${orderId}`,
      orderId,
      shipmentId: `s-${orderId}`,
      elchiStatus: 'paid',
      collectedFromCustomer: approved + 40000,
      elchiFee: 40000,
      marketPaidAmount: approved,
      occurredAt: '2026-12-21T10:00:00.000Z',
    });
  };

  /** Sotuvchi JShShIR arizasi yuboradi, moliya tasdiqlaydi (BE-25 5-tur). */
  const verify = async (affiliateId: string, name: string, pinfl: string) => {
    const { id } = await selfEmployed.submit({
      affiliateId,
      pinflSealed: sealPinfl(pinfl, KEY),
      fullName: name,
      document: null,
    });
    await selfEmployed.approve({
      id,
      reviewerId: '7',
      currentFullName: name,
    });
  };

  /** So‘rov → tasdiq → «To‘landi»; keyingi so‘rov shu kuni bo‘lsin deb kun bandi bo‘shatiladi. */
  const pay = async (affiliateId: string, name: string, amount: number) => {
    const req = await withdrawals.create({ affiliateId, amount });
    await withdrawals.approve({
      id: req.id,
      approverId: '7',
      currentFullName: name,
    });
    await withdrawals.markPaid({ id: req.id, paidBy: '7' });
    await ds.query(
      `UPDATE finance.withdrawal_request SET request_day = request_day - 1000 + $2::int WHERE id = $1`,
      [req.id, seq++],
    );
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
      entities: FINANCE_DB.entities,
      migrations: FINANCE_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    ledger = new LedgerService(ds);
    withdrawals = new WithdrawalService(ds, ledger);
    selfEmployed = new SelfEmployedService(ds, {
      get: (k: string) => (k === 'SELF_EMPLOYED_SECRET_KEY' ? KEY : undefined),
    } as never);
    check = new BalanceCheckService(ds);
    svc = new TaxWithholdingService(ds);
  }, 300_000);

  beforeEach(async () => {
    await ds.query(`TRUNCATE finance.early_payment_approval, finance.early_payment, finance.storage_charge, finance.settlement_dispute, finance.wholesaler_settlement_item,
      finance.wholesaler_settlement, finance.withdrawal_approval, finance.withdrawal_request,
      finance.affiliate_payout_profile, finance.self_employed_application, finance.ledger_entry, finance.operator_fee, finance.journal,
      finance.remittance_item, finance.elchi_remittance, finance.balance_check, finance.processed_event,
      finance.event_failure, finance.fee_hold, finance.outbox_event, finance.text_setting`);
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

  it('TC1: oyda 1 000 000 to‘landi → reestrda 10 000 ushlangan; F.I.Sh., JShShIR (shifr), sana', async () => {
    await fund('42', 1_000_000);
    await verify('42', 'Aliyev Vali', '31234567890123');
    await ds.query(
      `INSERT INTO finance.text_setting (key, value, effective_from) VALUES
         ('payer_name', 'Elchi Market MChJ', now() - interval '1 year'),
         ('payer_tin', '312345678', now() - interval '1 year')`,
    );
    const id = await pay('42', 'Aliyev Vali', 1_000_000);
    const r = await svc.registry({ month: thisMonth() });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({
      affiliateId: '42',
      fullName: 'Aliyev Vali',
      pinflLast4: '0123',
      payments: 1,
      gross: 1_000_000,
      tax: 10_000,
      net: 990_000,
      withdrawalIds: [id],
    });
    // ochiq raqam RMQ javobida yo‘q — faqat shifr (gateway ochadi)
    expect(JSON.stringify(r)).not.toContain('31234567890123');
    expect(openPinfl(r.rows[0].pinflSealed!, KEY)).toBe('31234567890123');
    expect(r.rows[0].paidDates).toEqual([
      new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10),
    ]);
    expect(r.totals).toEqual({
      sellers: 1,
      operators: 0,
      payments: 1,
      gross: 1_000_000,
      tax: 10_000,
      net: 990_000,
      withoutPinfl: 0,
    });
    expect(r).toMatchObject({
      payerName: 'Elchi Market MChJ',
      payerTin: '312345678',
    });
  });

  it('TC2: rad etilgan, kartaga o‘tmagan (FAILED) va ochiq so‘rovlar reestrga kirmaydi', async () => {
    for (const a of ['42', '43', '44', '45']) {
      await fund(a, 500_000);
      await verify(a, `Sotuvchi ${a}`, `3123456789${a}00`);
    }
    await pay('42', 'Sotuvchi 42', 200_000);
    const rejected = await withdrawals.create({
      affiliateId: '43',
      amount: 300_000,
    });
    await withdrawals.reject({
      id: rejected.id,
      rejectedBy: '7',
      reason: 'rekvizit xato',
    });
    const failed = await withdrawals.create({
      affiliateId: '44',
      amount: 300_000,
    });
    await ds.query(
      `UPDATE finance.withdrawal_request SET status = 'FAILED', fail_reason = 'karta', failed_at = now(), payout_mode = 'CARD',
              payout_ref = 'p-1', payout_sent_at = now(), card_token_cipher = 'x', card_mask = '8600 **** **** 0001' WHERE id = $1`,
      [failed.id],
    );
    await withdrawals.create({ affiliateId: '45', amount: 300_000 }); // REQUESTED
    const r = await svc.registry({ month: thisMonth() });
    expect(r.rows.map((x) => x.affiliateId)).toEqual(['42']);
    expect(r.totals.tax).toBe(2_000);
    expect(r.ledger.ok).toBe(true);
  });

  it('TC3, TC5: reestr jami = TAX hisobidagi oy yozuvlari = ledger; boshqa oy alohida; balans tekshiruvi farqsiz', async () => {
    await fund('42', 3_000_000);
    await fund('43', 1_000_000);
    await verify('42', 'Aliyev Vali', '31234567890123');
    await verify('43', 'Botirov Ali', '41234567890123');
    await pay('42', 'Aliyev Vali', 1_000_000);
    await pay('42', 'Aliyev Vali', 750_050); // soliq yuqoriga: 7 501
    await pay('43', 'Botirov Ali', 600_000);
    // o‘tgan oy to‘lovi: jurnal va yozuv vaqtini o‘tgan oyga suramiz
    const old = await pay('42', 'Aliyev Vali', 400_000);
    await ds.query(
      `WITH j AS (UPDATE finance.journal SET occurred_at = occurred_at - interval '40 days'
                   WHERE kind = 'WITHDRAWAL_PAID' AND reference_id = $1 RETURNING id)
       UPDATE finance.ledger_entry SET created_at = created_at - interval '40 days'
        WHERE journal_id IN (SELECT id FROM j)`,
      [`withdrawal:${old}`],
    );

    const r = await svc.registry({ month: thisMonth() });
    expect(r.rows.map((x) => [x.fullName, x.payments, x.gross, x.tax])).toEqual(
      [
        ['Aliyev Vali', 2, 1_750_050, 17_501],
        ['Botirov Ali', 1, 600_000, 6_000],
      ],
    );
    expect(r.totals).toMatchObject({ sellers: 2, payments: 3, tax: 23_501 });
    expect(r.ledger).toMatchObject({
      taxEntriesSum: 23_501,
      taxEntries: 3,
      withdrawnSum: 2_350_050,
      diff: 0,
      ok: true,
      taxAccountBalance: 27_501,
      taxAccountEntriesSum: 27_501,
      taxAccountOk: true,
    });
    const [{ tax }] = await ds.query(
      `SELECT available_balance::int AS tax FROM finance.account WHERE type = 'TAX'`,
    );
    expect(tax).toBe(27_501);

    // 40 kun oldin — o‘tgan oyda yoki undan oldin; o‘sha oy reestri faqat u
    const oldMonth = (
      (await ds.query(
        `SELECT to_char(occurred_at AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM') AS m FROM finance.journal
          WHERE reference_id = $1`,
        [`withdrawal:${old}`],
      )) as Array<{ m: string }>
    )[0].m;
    expect(oldMonth <= previousMonth()).toBe(true);
    const prev = await svc.registry({ month: oldMonth });
    expect(prev.totals).toMatchObject({ payments: 1, tax: 4_000 });
    expect(prev.ledger.ok).toBe(true);

    const result = await check.run();
    expect(result.ok).toBe(true);
  });

  it('qabul mezoni 1: reestr TAX hisobidan farq qilsa — ok: false, diff ko‘rinadi', async () => {
    await fund('42', 1_000_000);
    await verify('42', 'Aliyev Vali', '31234567890123');
    const id = await pay('42', 'Aliyev Vali', 1_000_000);
    // anomaliya: ledgerda to‘lov bor, so‘rov holati PAID emas
    await ds.query(
      `UPDATE finance.withdrawal_request SET status = 'REJECTED', reject_reason = 'x', rejected_at = now() WHERE id = $1`,
      [id],
    );
    const r = await svc.registry({ month: thisMonth() });
    expect(r.rows).toEqual([]);
    expect(r.ledger).toMatchObject({
      taxEntriesSum: 10_000,
      withdrawnSum: 1_000_000,
      diff: 1_010_000,
      ok: false,
    });
  });

  it('qaytgan (teskari yozilgan) soliq yozuvi reestrga kirmaydi', async () => {
    await fund('42', 1_000_000);
    await verify('42', 'Aliyev Vali', '31234567890123');
    await pay('42', 'Aliyev Vali', 1_000_000);
    await ds.query(
      `UPDATE finance.ledger_entry SET state = 'REVERSED' WHERE line_kind = 'WITHDRAWAL_TAX'`,
    );
    const r = await svc.registry({ month: thisMonth() });
    expect(r.rows).toEqual([]);
    expect(r.ledger.ok).toBe(false);
  });

  it('maqom qo‘lda belgilangan (JShShIRsiz) sotuvchi — qatorda shifr yo‘q, withoutPinfl hisoblanadi', async () => {
    await fund('42', 1_000_000);
    await selfEmployed.setManually({
      affiliateId: '42',
      selfEmployed: true,
      updatedBy: '7',
      fullName: 'Qo‘lda Sotuvchi',
    });
    await pay('42', 'Qo‘lda Sotuvchi', 100_000);
    const r = await svc.registry({ month: thisMonth() });
    expect(r.rows[0]).toMatchObject({ pinflSealed: null, tax: 1_000 });
    expect(r.totals.withoutPinfl).toBe(1);
  });

  it('TC6: ma’lumotnoma — faqat o‘z to‘lovlari, oylar bo‘yicha; to‘lovsiz yil — nollar', async () => {
    await fund('42', 2_000_000);
    await fund('43', 1_000_000);
    await verify('42', 'Aliyev Vali', '31234567890123');
    await verify('43', 'Botirov Ali', '41234567890123');
    await pay('42', 'Aliyev Vali', 1_000_000);
    await pay('42', 'Aliyev Vali', 500_000);
    await pay('43', 'Botirov Ali', 900_000);
    const year = currentTashkentYear();
    const s = await svc.statement({ affiliateId: '42', year });
    expect(s).toMatchObject({
      affiliateId: '42',
      year,
      fullName: 'Aliyev Vali',
      pinflLast4: '0123',
      months: [
        {
          month: thisMonth(),
          payments: 2,
          gross: 1_500_000,
          tax: 15_000,
          net: 1_485_000,
        },
      ],
      totals: { payments: 2, gross: 1_500_000, tax: 15_000, net: 1_485_000 },
    });
    expect(openPinfl(s.pinflSealed!, KEY)).toBe('31234567890123');
    const other = await svc.statement({ affiliateId: '43', year });
    expect(other.totals.tax).toBe(9_000);
    const empty = await svc.statement({ affiliateId: '42', year: '2020' });
    expect(empty).toMatchObject({
      months: [],
      totals: { payments: 0, gross: 0, tax: 0, net: 0 },
      fullName: 'Aliyev Vali',
    });
    await expect(
      svc.statement({ affiliateId: '42', year: '20x6' }),
    ).rejects.toThrow('year: YYYY');
  });
});
