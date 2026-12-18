import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { sealPinfl, SelfEmployedReason } from '@app/common';
import { FINANCE_DB } from '../database';
import { AffiliateBalancesService } from './affiliate-balances.service';
import { BalanceCheckService } from './balance-check.service';
import { LedgerService } from './ledger.service';
import { orderEvent } from './order-events.samples';
import { SelfEmployedService } from './self-employed.service';
import { WithdrawalService } from './withdrawal.service';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** finance sxemasini DROP/CREATE qiladigan integratsiya testlari ketma-ket (withdrawal, self-employed bilan bir kalit). */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;
const KEY = 'test-self-employed-key-32-characters!!';
const PINFL = '30101195600018';
/** Moliya qarori (tasdiqda sabab o‘qilmaydi). */
const REVIEW = { reviewerId: '7', reason: SelfEmployedReason.STATUS_INACTIVE };

/**
 * BE-55 §4: admin «Sotuvchilar» uchun balans va JShShIR maqomi bir so‘rovda. TC7: BALANCES ==
 * `finance.withdrawal.balance` == `finance.account` ustunlari; maqom == `finance.self-employed.current`.
 */
describePostgres('BE-55 sotuvchilar balansi va maqomi (PostgreSQL)', () => {
  let lock: Client;
  let ds: DataSource;
  let ledger: LedgerService;
  let withdrawals: WithdrawalService;
  let selfEmployed: SelfEmployedService;
  let svc: AffiliateBalancesService;
  let seq = 0;

  /** Yetkazildi (sotuvchi haqi HOLD da); `remit` — Elchi o‘tkazmasi (HOLD → AVAILABLE). */
  const deliver = async (affiliateId: string, fee: number) => {
    const orderId = String(800 + ++seq);
    const leadId = String(9000 + seq);
    const approved = 140000 + fee + 12000;
    const split = { ...orderEvent().items[0].split, affiliateFee: fee };
    await ledger.onOrderStatusChanged(
      orderEvent(
        {
          eventId: `d-${orderId}`,
          orderId,
          leadId,
          affiliateId,
          codAmount: approved + 40000,
        },
        { approvedPrice: approved, salePrice: approved, split },
      ),
    );
    const remit = () =>
      ledger.onRemittance({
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
    return { orderId, leadId, remit };
  };
  /** Moliya qo‘lda belgilaydi (BE-23): true — MANUAL VERIFIED qator, false — REVOKED. */
  const manual = (affiliateId: string, value: boolean) =>
    selfEmployed.setManually({
      affiliateId,
      selfEmployed: value,
      updatedBy: '7',
      fullName: 'Sotuvchi',
    });
  /** Mavjud pul va o‘zini o‘zi band qilganlik belgisi (pul yechish so‘rovi uchun). */
  const fund = async (affiliateId: string, fee: number) => {
    const order = await deliver(affiliateId, fee);
    await order.remit();
    await manual(affiliateId, true);
    return order;
  };
  const request = (affiliateId: string, amount: number) =>
    withdrawals.create({ affiliateId, amount });
  const approve = (id: string) =>
    withdrawals.approve({ id, approverId: '7', currentFullName: 'Sotuvchi' });
  /** `finance.account` ustunlari va ochiq so‘rovlar — to‘g‘ridan-to‘g‘ri SQL (hisobi yo‘q — nollar). */
  const raw = async (affiliateId: string) =>
    (
      (await ds.query(
        `SELECT COALESCE((SELECT hold_balance FROM finance.account
                           WHERE type = 'AFFILIATE' AND owner_id = $1), 0)::int AS hold,
                COALESCE((SELECT available_balance FROM finance.account
                           WHERE type = 'AFFILIATE' AND owner_id = $1), 0)::int AS available,
                (SELECT COALESCE(SUM(amount), 0) FROM finance.withdrawal_request
                  WHERE affiliate_id = $1 AND status IN ('REQUESTED', 'APPROVED', 'PAYING'))::int AS reserved`,
        [affiliateId],
      )) as Array<{ hold: number; available: number; reserved: number }>
    )[0];
  const submit = (affiliateId: string) =>
    selfEmployed.submit({
      affiliateId,
      pinflSealed: sealPinfl(PINFL, KEY),
      fullName: 'Sevara Yusupova',
      document: null,
    });
  const decide = async (
    affiliateId: string,
    action: 'approve' | 'reject' | 'revoke',
    currentFullName = 'Sevara Yusupova',
  ) => {
    const [{ id }] = (await ds.query(
      `SELECT id::text FROM finance.self_employed_application WHERE affiliate_id = $1 ORDER BY id DESC LIMIT 1`,
      [affiliateId],
    )) as Array<{ id: string }>;
    return selfEmployed[action]({ ...REVIEW, id, currentFullName });
  };
  const rename = (affiliateId: string) =>
    selfEmployed.rename({ affiliateId, fullName: 'Sevara Karimova' });

  beforeAll(async () => {
    if (!new URL(url!).pathname.endsWith('_finance_test'))
      throw new Error(
        'FINANCE_TEST_DATABASE_URL nomi _finance_test bilan tugashi kerak',
      );
    lock = new Client({ connectionString: url });
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock($1)', [FINANCE_SCHEMA_TEST_LOCK]);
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
    withdrawals = new WithdrawalService(ds, ledger);
    selfEmployed = new SelfEmployedService(ds, {
      get: (name: string) =>
        name === 'SELF_EMPLOYED_SECRET_KEY' ? KEY : undefined,
    } as never);
    svc = new AffiliateBalancesService(ds);
  }, 120_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS finance CASCADE');
      await ds.destroy();
    }
    await lock?.end(); // sessiya yopilsa qulf bo‘shaydi
  });

  it('TC7: BALANCES == finance.withdrawal.balance == finance.account (HOLD, o‘tkazma, qaytarish, haq ushlash, ochiq so‘rovlar)', async () => {
    // 51 — faqat yetkazildi: haq HOLD da
    await deliver('51', 65_000);
    // 52 — o‘tkazma (AVAILABLE), to‘langan so‘rov (band emas) va ertasi kuni ochiq (REQUESTED) so‘rov
    await fund('52', 900_000);
    const paid = await request('52', 200_000);
    await approve(paid.id);
    await withdrawals.markPaid({ id: paid.id, paidBy: '7' });
    await ds.query(
      `UPDATE finance.withdrawal_request SET request_day = request_day - 1 WHERE affiliate_id = '52'`,
    );
    await request('52', 150_000); // REQUESTED
    // 53 — ikki buyurtma, biri qaytarildi (teskari yozuv): tasdiqlangan so‘rov endi mavjuddan katta
    await fund('53', 120_000);
    const back = await fund('53', 300_000);
    await approve((await request('53', 400_000)).id);
    await ledger.onOrderReturned({
      eventId: `ret-${back.orderId}`,
      orderId: back.orderId,
      returnRequestId: `RR-${back.orderId}`,
      items: [{ productId: '88', quantity: 1 }],
      occurredAt: '2026-12-22T10:00:00.000Z',
    });
    // 54 — firibgarlik: bir lid haqi ushlangan (o‘tkazmadan keyin ham HOLD), ikkinchisi AVAILABLE; rad etilgan so‘rov
    const held = await deliver('54', 70_000);
    await ledger.onFeeHold(
      {
        eventId: `fee-${held.leadId}`,
        incidentId: '12',
        affiliateId: '54',
        leadIds: [held.leadId],
        reason: 'test',
        at: '2026-12-22T10:00:00.000Z',
      },
      'HELD',
    );
    await held.remit();
    await fund('54', 80_000);
    const rejected = await request('54', 60_000);
    await withdrawals.reject({
      id: rejected.id,
      rejectedBy: '7',
      reason: 'Tekshiruv',
    });
    // 56 — kartaga yuborilgan (PAYING) so‘rov ham band
    await fund('56', 500_000);
    await ds.query(
      `UPDATE finance.withdrawal_request
          SET status = 'PAYING', payout_mode = 'CARD', payout_ref = 'ref-56', payout_sent_at = now(),
              card_token_cipher = 'x', card_mask = '8600 **** **** 1234'
        WHERE id = $1`,
      [(await request('56', 100_000)).id],
    );
    // 57 — hisobsiz ochiq so‘rov (sintetik eski yozuv: FULL JOIN tarmog‘i); 55 — hech qanday yozuvi yo‘q
    await ds.query(
      `INSERT INTO finance.withdrawal_request
         (affiliate_id, amount, tax_amount, net_amount, required_approvals, request_day)
       VALUES ('57', 60000, 600, 59400, 1, current_date)`,
    );

    // ssenariylar haqiqatan yuz berdi (tenglik nollar ustida emas): [id, hold, available, reserved, withdrawable]
    const expected: Array<[string, number, number, number, number]> = [
      ['57', 0, 0, 60_000, 0],
      ['55', 0, 0, 0, 0],
      ['54', 70_000, 80_000, 0, 80_000],
      ['53', 0, 120_000, 400_000, 0],
      ['52', 0, 700_000, 150_000, 550_000],
      ['51', 65_000, 0, 0, 0],
      ['56', 0, 500_000, 100_000, 400_000],
    ];
    const ids = expected.map(([id]) => id);
    // takror ID bir marta, javob kiritma tartibida
    const rows = await svc.balances({ affiliateIds: [...ids, '52'] });
    expect(
      rows.map((r) => [
        r.affiliateId,
        r.hold,
        r.available,
        r.reserved,
        r.withdrawable,
      ]),
    ).toEqual(expected);
    for (const { affiliateId, ...money } of rows) {
      const { hold, available, reserved, withdrawable } =
        await withdrawals.balance({ affiliateId });
      const db = await raw(affiliateId);
      expect([affiliateId, money, money]).toEqual([
        affiliateId,
        { hold, available, reserved, withdrawable },
        { ...db, withdrawable: Math.max(0, db.available - db.reserved) },
      ]);
    }
    expect((await new BalanceCheckService(ds).run()).ok).toBe(true);
  });

  it('SELF_EMPLOYED_STATUSES == finance.self-employed.current: yuborilmagan, tekshirilmoqda, tasdiq, rad, bekor, eskirgan', async () => {
    await submit('62'); // tekshirilmoqda
    await submit('63');
    await decide('63', 'approve');
    await submit('64');
    await decide('64', 'reject');
    await submit('65');
    await decide('65', 'approve');
    await decide('65', 'revoke');
    // 66 — tasdiqlangandan keyin ism o‘zgardi: eskisi SUPERSEDED, yangi ariza PENDING
    await submit('66');
    await decide('66', 'approve');
    await rename('66');
    // 67 — navbatdagi ariza eskirdi, yangisi tasdiqlandi
    await submit('67');
    await rename('67');
    await decide('67', 'approve', 'Sevara Karimova');
    // 68 — rad etilgandan keyin qayta yuborilgan
    await submit('68');
    await decide('68', 'reject');
    await submit('68');
    // 69 — qo‘lda tasdiqlangan, keyin olib tashlangan
    await manual('69', true);
    await manual('69', false);
    expect(
      await ds.query(
        `SELECT DISTINCT affiliate_id AS id FROM finance.self_employed_application
          WHERE status = 'SUPERSEDED' ORDER BY 1`,
      ),
    ).toEqual([{ id: '66' }, { id: '67' }]);

    const ids = ['69', '61', '62', '63', '64', '65', '66', '67', '68'];
    const rows = await svc.selfEmployedStatuses({ affiliateIds: ids });
    const current = await Promise.all(
      ids.map(async (affiliateId) => ({
        affiliateId,
        status: (await selfEmployed.current({ affiliateId })).status,
      })),
    );
    expect(rows).toEqual(current);
    expect(rows.map((r) => r.status).join()).toBe(
      'REVOKED,NOT_SUBMITTED,PENDING,VERIFIED,REJECTED,REVOKED,PENDING,VERIFIED,PENDING',
    );
  });
});
