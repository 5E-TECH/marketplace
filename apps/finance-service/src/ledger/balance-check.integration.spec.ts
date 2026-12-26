import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  BALANCE_CHECK_MISMATCH_EVENT,
  OutboxEvent,
  OutboxService,
} from '@app/common';
import { FINANCE_DB } from '../database';
import { FinanceOutboxRelayService } from '../finance-outbox-relay.service';
import { BalanceCheckService } from './balance-check.service';
import { LedgerService } from './ledger.service';
import { orderEvent } from './order-events.samples';

const url = process.env.FINANCE_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
/** Session advisory lock: finance sxemasi testlari ketma-ket. */
const FINANCE_SCHEMA_TEST_LOCK = 2_304_001;

/** BE-74 TC3 haqiqiy Postgres da: kechki tekshiruv farq topsa — xabar hodisasi (outbox → notification-service). */
describePostgres('BE-74 kechki balans tekshiruvi (PostgreSQL)', () => {
  let lock: Client | undefined;
  let ds: DataSource;
  let service: BalanceCheckService;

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
      entities: [OutboxEvent],
      migrations: FINANCE_DB.migrations,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    service = new BalanceCheckService(ds);
    await new LedgerService(ds).onOrderStatusChanged(orderEvent());
  }, 300_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query('DROP SCHEMA IF EXISTS finance CASCADE');
      await ds.destroy();
    }
    await lock?.end();
  });

  const events = async () =>
    (await ds.query(
      `SELECT payload FROM finance.outbox_event WHERE event_type = $1 ORDER BY id`,
      [BALANCE_CHECK_MISMATCH_EVENT],
    )) as Array<{ payload: Record<string, unknown> }>;

  it('farq 0 — xabar yo‘q; farq topildi — bitta hodisa va u notification-service ga ketadi', async () => {
    await expect(service.run()).resolves.toMatchObject({ ok: true });
    expect(await events()).toEqual([]);

    // kesh balans yozuvlar yig‘indisidan 21 000 ga siljidi (qo‘lda SQL yoki xato kod)
    await ds.query(
      `UPDATE finance.account SET available_balance = available_balance + 21000
        WHERE id = (SELECT min(id) FROM finance.account)`,
    );
    await service.nightly();
    await expect(service.latest()).resolves.toMatchObject({
      ok: false,
      diffAbsTotal: 21000,
    });
    const [{ payload }, ...rest] = await events();
    expect(rest).toEqual([]);
    const checkId = String((await service.latest())!.id);
    expect(payload).toEqual({
      eventId: `balance-check:${checkId}`,
      checkId,
      date: new Date().toLocaleDateString('sv-SE', {
        timeZone: 'Asia/Tashkent',
      }),
      diffAbsTotal: 21000,
      accountCount: 1,
      unbalancedJournalCount: 0,
      grossMismatchCount: 0,
    });

    const notifications = { emit: jest.fn(() => of(undefined)) };
    const relay = new FinanceOutboxRelayService(
      new OutboxService(ds.getRepository(OutboxEvent)),
      notifications as never,
    );
    await expect(relay.relayPending()).resolves.toBe(1);
    expect(notifications.emit).toHaveBeenCalledWith(
      BALANCE_CHECK_MISMATCH_EVENT,
      payload,
    );
  });

  it('hodisa yozilmasa natija ham yozilmaydi — farq xabarsiz qolmaydi', async () => {
    const count = async () =>
      (
        (await ds.query(
          'SELECT count(*)::int AS n FROM finance.balance_check',
        )) as Array<{ n: number }>
      )[0].n;
    const before = await count();
    await ds.query(
      'ALTER TABLE finance.outbox_event RENAME TO outbox_event_off',
    );
    await expect(service.run()).rejects.toThrow('outbox_event');
    await ds.query(
      'ALTER TABLE finance.outbox_event_off RENAME TO outbox_event',
    );
    expect(await count()).toBe(before);
  });
});
