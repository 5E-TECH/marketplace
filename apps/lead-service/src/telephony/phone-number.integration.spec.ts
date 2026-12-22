import { EXCEPTION_FILTERS_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { PATTERN_METADATA } from '@nestjs/microservices/constants';
import { randomUUID } from 'crypto';
import { createServer, IncomingMessage, Server } from 'http';
import { AddressInfo } from 'net';
import { Client } from 'pg';
import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CallEndReason,
  CallReportGroup,
  CheckoutDeliveryDestination,
  LeadSource,
  LeadStatus,
  OperatorPhoneKind,
  PHONE_NUMBER_ALERT_EVENT,
  PHONE_NUMBER_RPC,
  PhoneNumberAlertKind,
  PhoneNumberErrorCode,
  PhoneNumberSpamSource,
  PhoneNumberStatus,
  Role,
  RpcHttpExceptionFilter,
} from '@app/common';
import { LEAD_DB } from '../database';
import { Call, Lead, Stream } from '../entities';
import { PhoneNumberPool1800000010930 } from '../migrations/1800000010930-phone-number-pool';
import { UserNamesClient } from '../user-names.client';
import { CallReportService } from './call-report.service';
import { CallService } from './call.service';
import { PhoneNumberCheckService } from './phone-number-check.service';
import {
  PhoneNumberProvisioner,
  PhoneNumberRejectedError,
  StubPhoneNumberProvisioner,
} from './phone-number-provisioner';
import { PhoneNumberController } from './phone-number.controller';
import { PhoneNumberScheduler } from './phone-number.scheduler';
import { PhoneNumberService } from './phone-number.service';
import { TelephonyProvider } from './telephony.provider';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** lead sxemasini qayta yaratadigan spec’lar ketma-ket (lead.integration.spec.ts dagi qulf). */
const LEAD_SCHEMA_TEST_LOCK = 2_304_002;
const ENV_NUMBER = '+998712000000';
const A = '+998712000001';
const B = '+998712000002';
const C = '+998712000003';
const NEW = '+998712000009';
const ADMIN = '3';
const DAY = 86_400_000;

/** BE-93 (TEL-15) haqiqiy PostgreSQL bilan; qo‘ng‘iroqlar — haqiqiy `CallService` (BE-15) va HTTP provayder stubi. */
describeWithPostgres('BE-93 telefon raqamlar to‘plami (PostgreSQL)', () => {
  let lock: Client | undefined;
  let db: DataSource;
  let server: Server;
  let config: ConfigService;
  let streamId: string;
  let seq = 0;
  /** Provayderga ketgan `callerId` lar, tartibi bilan. */
  let callerIds: Array<string | null>;
  let audit: Array<{
    action: string;
    entityId: string;
    actorId: unknown;
    meta: object;
  }>;
  let auditFails = 0;

  const names = new UserNamesClient({
    send: () =>
      of([{ id: '41', name: 'Dilnoza R.', role: Role.OPERATOR_LEAD }]),
  } as never);
  const identity = {
    send: (_: unknown, data: (typeof audit)[number]) => {
      if (auditFails-- > 0) return throwError(() => new Error('identity yo‘q'));
      audit.push(data);
      return of({ ok: true });
    },
  };
  const stub = new StubPhoneNumberProvisioner();
  const provisioner = (
    replace: PhoneNumberProvisioner['replace'],
  ): jest.Mocked<PhoneNumberProvisioner> => ({
    isConfigured: jest.fn(() => true),
    replace: jest.fn(replace),
  });
  const numbers = (p: PhoneNumberProvisioner = stub) =>
    new PhoneNumberService(db, p);
  const checks = (p: PhoneNumberProvisioner = stub) =>
    new PhoneNumberCheckService(db, numbers(p), p, identity as never);
  const calls = (over: Record<string, unknown> = {}) => {
    const c = new ConfigService({
      ...(config as unknown as { internalConfig: object }).internalConfig,
      ...over,
    });
    return new CallService(
      db,
      new TelephonyProvider(c),
      c,
      names,
      undefined,
      numbers(),
    );
  };
  const reports = () => new CallReportService(db, names);

  /** Har qo‘ng‘iroqqa o‘z operatori va lidi: «bitta tugamagan qo‘ng‘iroq» qoidasi xalaqit bermaydi. */
  const caller = async () => {
    const n = ++seq;
    const operatorId = String(1000 + n);
    await calls().setPhone(
      operatorId,
      { kind: OperatorPhoneKind.EXTENSION, value: String(1000 + n) },
      ADMIN,
    );
    const lead = await db.getRepository(Lead).save(
      db.getRepository(Lead).create({
        source: LeadSource.LANDING,
        streamId,
        affiliateId: '77',
        productId: '501',
        name: 'Aziza',
        phoneE164: `+99890${String(1_000_000 + n)}`,
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.CENTER,
        salePrice: '189000',
        status: LeadStatus.BOOKED,
        operatorId,
        bookedUntil: new Date(Date.now() + 10 * 60_000),
        expiresAt: new Date(Date.now() + 3 * DAY),
        consentAt: new Date(),
        consentVersion: '1.0',
      }),
    );
    return { operatorId, leadId: lead.id };
  };
  const dial = async (service = calls()) => {
    const { operatorId, leadId } = await caller();
    return service.start(operatorId, leadId);
  };
  const end = async (
    callId: string,
    endReason: CallEndReason,
    durationSeconds = 0,
  ) => {
    const { ref } = await db
      .getRepository(Call)
      .findOneByOrFail({ id: callId });
    const at = new Date().toISOString();
    await calls().onCompleted({
      eventId: randomUUID(),
      callRef: ref,
      at,
      endReason,
      answeredAt: endReason === CallEndReason.ANSWERED ? at : null,
      durationSeconds:
        endReason === CallEndReason.ANSWERED ? durationSeconds : null,
    });
  };
  /** Tugagan qo‘ng‘iroqlar to‘g‘ridan-to‘g‘ri (ko‘p kerak bo‘lganda). */
  const history = async (
    number: string | null,
    reason: CallEndReason | null,
    count: number,
    { at = new Date(), duration = 100, operatorId = '41' } = {},
  ) => {
    const { leadId } = await caller();
    const answered = reason === CallEndReason.ANSWERED;
    await db.query(
      `INSERT INTO lead.call (ref, lead_id, operator_id, channel, platform_number, customer_phone_hash, status,
                              requested_at, answered_at, ended_at, duration_seconds, end_reason, hangup_requested_at)
       SELECT gen_random_uuid(), $1, $2, 'OFFICE', $3, 'x', CASE WHEN $4::text IS NULL THEN 'REQUESTED' ELSE 'ENDED' END,
              $5::timestamptz, CASE WHEN $6 THEN $5::timestamptz END, CASE WHEN $4::text IS NOT NULL THEN $5::timestamptz END,
              CASE WHEN $6 THEN $7::int END, $4, CASE WHEN $4::text IS NULL THEN $5::timestamptz END
         FROM generate_series(1, $8::int)`,
      [leadId, operatorId, number, reason, at, answered, duration, count],
    );
  };
  /** Raqam bir oy oldin qo‘shilgan: tarixiy qo‘ng‘iroqlar hisobga kiradi. */
  const add = async (number: string, p?: PhoneNumberProvisioner) => {
    const added = await numbers(p).add({ number }, ADMIN);
    await db.query(
      `UPDATE lead.phone_number SET stats_from = now() - interval '30 days' WHERE id = $1`,
      [added.id],
    );
    return added;
  };
  const find = async (number: string) =>
    (await numbers().list(true)).items.find((x) => x.number === number)!;
  const alerts = async () =>
    (
      (await db.query(
        `SELECT payload FROM lead.outbox_event WHERE event_type = $1 ORDER BY id`,
        [PHONE_NUMBER_ALERT_EVENT],
      )) as Array<{ payload: Record<string, unknown> }>
    ).map((row) => row.payload);
  const log = async () =>
    (
      (await db.query(
        `SELECT action FROM lead.phone_number_log ORDER BY id`,
      )) as Array<{ action: string }>
    ).map((row) => row.action);

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    lock = new Client({ connectionString: url });
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock($1)', [LEAD_SCHEMA_TEST_LOCK]);
    await lock.query('DROP SCHEMA IF EXISTS lead CASCADE');
    await lock.query('CREATE SCHEMA lead');
    db = await new DataSource({
      type: 'postgres',
      url,
      schema: 'lead',
      entities: LEAD_DB.entities as never,
      migrations: LEAD_DB.migrations as never,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    server = createServer((req: IncomingMessage, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        callerIds.push(
          (JSON.parse(body) as { callerId: string | null }).callerId,
        );
        res.statusCode = 201;
        res.setHeader('content-type', 'application/json');
        res.end('{}');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    config = new ConfigService({
      TELEPHONY_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      TELEPHONY_CALLER_ID: ENV_NUMBER,
      INTEGRATION_CREDENTIAL_SECRET: 'isolated-test-secret-0001',
    });
  }, 300_000); // lead sxemasi qulfini boshqa spec’lar ushlab turishi mumkin

  beforeEach(async () => {
    callerIds = [];
    audit = [];
    auditFails = 0;
    await db.query(
      `TRUNCATE lead.phone_number_log, lead.phone_number, lead.phone_number_check_run, lead.outbox_event,
                lead.call_event, lead.call, lead.operator_phone, lead.lead, lead.stream RESTART IDENTITY CASCADE`,
    );
    await db.query(
      `UPDATE lead.phone_number_setting SET min_answer_percent = 30, window_days = 7, min_calls = 50, updated_by = NULL`,
    );
    streamId = (
      await db.getRepository(Stream).save({
        code: `n${String(++seq).padStart(5, '0')}`,
        affiliateId: '77',
        productId: '501',
        salePrice: '189000',
      })
    ).id;
  });

  afterAll(async () => {
    server?.closeAllConnections();
    await new Promise((r) => (server ? server.close(r) : r(0)));
    if (db?.isInitialized) {
      await db.query('DROP SCHEMA IF EXISTS lead CASCADE');
      await db.destroy();
    }
    await lock?.end();
  });

  describe('callerId navbati (TC4, TC5)', () => {
    it('TC4: 3 faol raqam — ketma-ket qo‘ng‘iroqlar turli raqamdan, teng taqsimlanadi; qo‘ng‘iroqda saqlanadi', async () => {
      for (const n of [A, B, C]) await add(n);
      const ids: string[] = [];
      for (let i = 0; i < 6; i++) ids.push((await dial()).id);
      expect(callerIds).toEqual([A, B, C, A, B, C]);
      const saved = await db.getRepository(Call).find({ order: { id: 'ASC' } });
      expect(saved.map((call) => call.platformNumber)).toEqual(callerIds);
      expect((await find(A)).lastUsedAt).not.toBeNull();
    });

    it('bir vaqtdagi 12 qo‘ng‘iroq ham navbat tartibida: ketma-ketlari turli raqamdan, har raqamga 4 tadan', async () => {
      for (const n of [A, B, C]) await add(n);
      const people = await Promise.all(Array.from({ length: 12 }, caller));
      await Promise.all(
        people.map((x) => calls().start(x.operatorId, x.leadId)),
      );
      const saved = await db.getRepository(Call).find({ order: { id: 'ASC' } });
      expect(saved.map((call) => call.platformNumber)).toEqual(
        Array.from({ length: 4 }, () => [A, B, C]).flat(),
      );
      expect([...callerIds].sort()).toEqual(
        saved.map((call) => call.platformNumber).sort(),
      );
    });

    it('TC5: raqam spam qilinayotgan paytdagi qo‘ng‘iroq — boshqa raqamdan', async () => {
      const [a] = [await add(A), await add(B)];
      const person = await caller();
      const admin = db.createQueryRunner();
      await admin.startTransaction();
      await admin.query(
        `UPDATE lead.phone_number SET spam_at = now(), spam_source = 'ADMIN' WHERE id = $1`,
        [a.id],
      );
      const started = calls().start(person.operatorId, person.leadId);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await admin.commitTransaction();
      await admin.release();
      await started;
      expect(callerIds).toEqual([B]);
    });

    it('navbat qulfi kutilayotganda raqam spam bo‘ldi — zaxira tanlovda ham ishlatilmaydi', async () => {
      const a = await add(A);
      const person = await caller();
      await lock!.query(
        `SELECT pg_advisory_lock(hashtext('lead.phone_number.pick'))`,
      );
      try {
        const started = calls().start(person.operatorId, person.leadId);
        await new Promise((resolve) => setTimeout(resolve, 200));
        await numbers().update(a.id, { spam: true });
        await started;
      } finally {
        await lock!.query(
          `SELECT pg_advisory_unlock(hashtext('lead.phone_number.pick'))`,
        );
      }
      expect(callerIds).toEqual([ENV_NUMBER]);
    });

    it('osilib qolgan tranzaksiya qo‘ng‘iroqlarni to‘xtatmaydi: 1 soniyadan keyin navbatsiz, lekin ishlatiladigan raqam', async () => {
      const [a] = [await add(A), await add(B)];
      await numbers().update(a.id, { spam: true });
      const { operatorId, leadId } = await caller();
      const stuck = db.createQueryRunner();
      await stuck.startTransaction();
      try {
        await numbers().pick(stuck.manager, ENV_NUMBER); // qulfni ushlab turibdi
        const before = Date.now();
        const call = await calls().start(operatorId, leadId);
        expect(Date.now() - before).toBeLessThan(3_000); // TEL-2
        expect(callerIds).toEqual([B]);
        expect(
          (await db.getRepository(Call).findOneByOrFail({ id: call.id }))
            .platformNumber,
        ).toBe(B);
      } finally {
        await stuck.rollbackTransaction();
        await stuck.release();
      }
    });

    it('bo‘sh to‘plamda navbat qulfi olinmaydi; qulf muddati qo‘ng‘iroq tranzaksiyasida qolmaydi', async () => {
      await db.transaction(async (m) => {
        await numbers().pick(m, ENV_NUMBER);
        const [{ locks }] = (await m.query(
          `SELECT count(*)::int AS locks FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()`,
        )) as Array<{ locks: number }>;
        expect(locks).toBe(0);
      });
      await add(A);
      await db.transaction(async (m) => {
        const timeout = () => m.query(`SHOW lock_timeout`);
        const before: unknown = await timeout();
        await numbers().pick(m, ENV_NUMBER);
        expect(await timeout()).toEqual(before);
      });
    });

    it('boshlanmagan qo‘ng‘iroq navbatni siljitmaydi', async () => {
      for (const n of [A, B]) await add(n);
      const { operatorId, leadId } = await caller();
      await calls().start(operatorId, leadId); // A
      await expect(calls().start(operatorId, leadId)).rejects.toMatchObject({
        status: 409,
      });
      await dial();
      expect(callerIds).toEqual([A, B]);
    });

    it('TC5: spam va o‘chirib qo‘yilgan raqam yangi qo‘ng‘iroqlarda yo‘q; belgi olinsa qaytadi', async () => {
      const [a, b] = [await add(A), await add(B), await add(C)];
      await numbers().update(a.id, { spam: true, reason: 'Mijoz aytdi' });
      await numbers().update(b.id, { status: PhoneNumberStatus.INACTIVE });
      for (let i = 0; i < 3; i++) await dial();
      expect(callerIds).toEqual([C, C, C]);
      expect(await find(A)).toMatchObject({
        usable: false,
        spam: { source: PhoneNumberSpamSource.ADMIN, reason: 'Mijoz aytdi' },
      });
      await numbers().update(a.id, { spam: false });
      await dial();
      expect(callerIds.at(-1)).toBe(A);
      // admin o‘chirib qo‘ygan raqamni qayta yoqadi
      await numbers().update(b.id, { status: PhoneNumberStatus.ACTIVE });
      await dial();
      expect(callerIds.at(-1)).toBe(B);
      await numbers().remove(b.id);
      expect((await numbers().list()).items.map((x) => x.number)).toEqual([
        A,
        C,
      ]);
    });

    it('raqam yo‘q — hozirgi xatti-harakat (TELEPHONY_CALLER_ID yoki provayder tanlaydi)', async () => {
      await dial();
      await dial(calls({ TELEPHONY_CALLER_ID: '' }));
      expect(callerIds).toEqual([ENV_NUMBER, null]);
    });

    it('hamma raqam spam: TELEPHONY_CALLER_ID ishlatiladi, lekin o‘zi spam yoki o‘chirib tashlangan bo‘lsa — yo‘q', async () => {
      const a = await add(A);
      await numbers().update(a.id, { spam: true });
      await dial();
      const env = await add(ENV_NUMBER);
      await numbers().update(env.id, { spam: true });
      await dial();
      // spam raqamni to‘plamdan o‘chirish ham uni qaytarmaydi
      await numbers().remove(env.id);
      await dial();
      // spam bo‘lmagan holda o‘chirib tashlangani ham (admin uni to‘plamdan chiqargan)
      await numbers().remove((await add(ENV_NUMBER)).id);
      await dial();
      expect(callerIds).toEqual([ENV_NUMBER, null, null, null]);
    });
  });

  describe('hisobot (TC1)', () => {
    it('TC1: 100 qo‘ng‘iroq, 60 javob → 60%; o‘rtacha davomiylik; `GET /calls` bilan mos', async () => {
      await add(A);
      await history(A, CallEndReason.ANSWERED, 30, { duration: 100 });
      await history(A, CallEndReason.ANSWERED, 30, { duration: 140 });
      await history(A, CallEndReason.NO_ANSWER, 25);
      await history(A, CallEndReason.BUSY, 10);
      await history(A, CallEndReason.UNREACHABLE, 5);
      const report = await reports().report();
      expect(report.totals).toEqual({
        calls: 100,
        reached: 100,
        answered: 60,
        noAnswer: 25,
        busy: 10,
        unreachable: 5,
        notReached: 0,
        open: 0,
        answerRate: 60,
        averageDurationSeconds: 120,
      });
      expect(report.rows).toEqual([{ key: A, label: A, ...report.totals }]);
      expect((await calls().list({})).total).toBe(report.totals.calls);
      expect((await find(A)).stats).toEqual(report.totals);
    });

    it('haqiqiy BE-15 qo‘ng‘iroqlari: mijozgacha yetmagani foizga kirmaydi, soniga kiradi', async () => {
      await add(A);
      const results: Array<[CallEndReason | null, number]> = [
        [CallEndReason.ANSWERED, 90],
        [CallEndReason.NO_ANSWER, 0],
        [CallEndReason.OPERATOR_NO_ANSWER, 0],
        [CallEndReason.CANCELLED, 0],
        [CallEndReason.FAILED, 0],
        [null, 0],
      ];
      for (const [reason, seconds] of results) {
        const call = await dial();
        if (reason) await end(call.id, reason, seconds);
      }
      const { totals } = await reports().report();
      expect(totals).toMatchObject({
        calls: 6,
        reached: 2,
        answered: 1,
        noAnswer: 1,
        notReached: 3,
        open: 1,
        answerRate: 50,
        averageDurationSeconds: 90,
      });
      const list = await calls().list({ limit: 100 });
      expect(list.total).toBe(totals.calls);
      expect(list.items.filter((x) => x.answeredAt)).toHaveLength(
        totals.answered,
      );
    });

    it('kesimlar va davr: raqam, kun (Toshkent), operator; filtrlar; qo‘ng‘iroqsiz davr', async () => {
      // Toshkent 2027-01-10 00:30 va 2027-01-09 23:30
      const day10 = new Date('2027-01-09T19:30:00Z');
      const day9 = new Date('2027-01-09T18:30:00Z');
      await history(A, CallEndReason.ANSWERED, 3, { at: day10 });
      await history(A, CallEndReason.NO_ANSWER, 1, { at: day10 });
      await history(B, CallEndReason.NO_ANSWER, 2, { at: day9 });
      await history(null, CallEndReason.ANSWERED, 1, {
        at: day9,
        operatorId: '42',
      });
      const period = { from: '2027-01-09', to: '2027-01-10' };
      const byNumber = await reports().report(period);
      expect(byNumber.totals).toMatchObject({ calls: 7, answerRate: 57.1 });
      expect(byNumber.rows.map((r) => [r.key, r.calls, r.answerRate])).toEqual([
        [A, 4, 75],
        [B, 2, 0],
        [null, 1, 100],
      ]);
      expect(byNumber.rows[2].label).toBe('Raqamni provayder tanlagan');
      const byDay = await reports().report({
        ...period,
        groupBy: CallReportGroup.DAY,
      });
      expect(byDay.rows.map((r) => [r.key, r.calls])).toEqual([
        ['2027-01-09', 3],
        ['2027-01-10', 4],
      ]);
      expect(byDay.totals).toEqual(byNumber.totals);
      const byOperator = await reports().report({
        ...period,
        groupBy: CallReportGroup.OPERATOR,
      });
      expect(byOperator.rows.map((r) => [r.key, r.label, r.calls])).toEqual([
        ['41', 'Dilnoza R.', 6],
        ['42', '#42', 1],
      ]);
      const filtered = await reports().report({
        ...period,
        operatorId: '41',
        number: B,
      });
      expect(filtered.totals.calls).toBe(2);
      for (const query of [period, { ...period, operatorId: '41' }])
        expect((await reports().report(query)).totals.calls).toBe(
          (await calls().list(query)).total,
        );
      expect(
        await reports().report({ from: '2027-02-01', to: '2027-02-02' }),
      ).toMatchObject({
        totals: { calls: 0, answerRate: null, averageDurationSeconds: null },
        rows: [],
      });
      // davr chegarasi — Toshkent yarim tuni: ikki chetidagi 1 ms li qo‘ng‘iroqlar, `GET /calls` bilan bir xil
      for (const at of [
        '2027-01-08T18:59:59.999Z',
        '2027-01-08T19:00:00.000Z',
        '2027-01-10T18:59:59.999Z',
        '2027-01-10T19:00:00.000Z',
      ])
        await history(C, CallEndReason.ANSWERED, 1, { at: new Date(at) });
      for (const [query, count] of [
        [{ from: '2027-01-09', to: '2027-01-10', number: C }, 2],
        [{ from: '2027-01-09', to: '2027-01-09', number: C }, 1],
        [{ from: '2027-01-08', to: '2027-01-08', number: C }, 1],
        [{ from: '2027-01-11', to: '2027-01-11', number: C }, 1],
      ] as const) {
        expect((await reports().report(query)).totals.calls).toBe(count);
        const all = { from: query.from, to: query.to };
        expect((await reports().report(all)).totals.calls).toBe(
          (await calls().list(all)).total,
        );
      }
      const now = new Date('2027-01-14T20:00:00Z'); // Toshkentda 15-yanvar
      expect(await reports().report({}, now)).toMatchObject({
        from: '2027-01-09',
        to: '2027-01-15',
      });
      await expect(
        reports().report({ from: '2026-01-02', to: '2027-01-02' }),
      ).resolves.toMatchObject({ from: '2026-01-02' }); // 366 kun
      for (const bad of [
        { from: '2027-01-10', to: '2027-01-09' },
        { from: '2026-01-01', to: '2027-01-02' }, // 367 kun
      ])
        await expect(reports().report(bad)).rejects.toMatchObject({
          status: 400,
        });
    });
  });

  it('kanal kesimi — RPC controller orqali (davr va kesim yetib boradi)', async () => {
    await history(A, CallEndReason.ANSWERED, 2);
    await history(A, CallEndReason.NO_ANSWER, 3, {
      at: new Date(Date.now() - 40 * DAY),
    });
    await db.query(
      `UPDATE lead.call SET channel = 'APP_BRIDGE' WHERE id = (SELECT max(id) FROM lead.call WHERE end_reason = 'ANSWERED')`,
    );
    const rpc = new PhoneNumberController(numbers(), reports());
    const report = await rpc.report({
      query: { groupBy: CallReportGroup.CHANNEL },
    });
    expect(report.rows.map((x) => [x.key, x.calls])).toEqual([
      ['APP_BRIDGE', 1],
      ['OFFICE', 1],
    ]);
  });

  describe('kunlik tekshiruv (TC2, TC3, TC6)', () => {
    /** A — 20% (chegaradan past), B — 60%. */
    const pool = async (p?: PhoneNumberProvisioner) => {
      const a = await add(A, p);
      await add(B, p);
      await history(A, CallEndReason.ANSWERED, 12);
      await history(A, CallEndReason.NO_ANSWER, 48);
      await history(B, CallEndReason.ANSWERED, 36);
      await history(B, CallEndReason.NO_ANSWER, 24);
      return a;
    };

    it('TC6: chegaradan past — avtomatik «spam», adminga xabar, audit; almashtirish ulanmagan (stub)', async () => {
      const a = await pool();
      await expect(checks().runDaily()).resolves.toEqual({
        checked: 2,
        spam: 1,
        replaced: 0,
        failed: 0,
        errors: 0,
      });
      const reason =
        'Javob foizi 20% (chegara 30%), oxirgi 7 kunda 60 qo‘ng‘iroq';
      expect(await find(A)).toMatchObject({
        status: PhoneNumberStatus.ACTIVE,
        usable: false,
        spam: { source: PhoneNumberSpamSource.AUTO, reason },
        lastCheck: { reached: 60, answerRate: 20 },
        replaceError: null,
      });
      expect(await find(B)).toMatchObject({
        usable: true,
        spam: null,
        lastCheck: { reached: 60, answerRate: 60 },
      });
      expect(await alerts()).toEqual([
        expect.objectContaining({
          eventId: expect.any(String),
          kind: PhoneNumberAlertKind.SPAM,
          phoneNumberId: a.id,
          number: A,
          newNumber: null,
          reason,
          error: null,
          usable: 1,
        }),
      ]);
      const meta = {
        number: A,
        answerRate: 20,
        reached: 60,
        answered: 12,
        minAnswerPercent: 30,
        windowDays: 7,
        minCalls: 50,
      };
      expect(audit).toEqual([
        {
          actorId: null,
          action: 'telephony.number.spam',
          entityType: 'PhoneNumber',
          entityId: a.id,
          meta,
        },
      ]);
      // identity javob bermasa ham shu yozuv qoladi
      expect(
        await db.query(`SELECT action, meta FROM lead.phone_number_log`),
      ).toEqual([{ action: 'telephony.number.spam', meta }]);
      expect((await numbers().list()).replacementEnabled).toBe(false);
      await dial();
      expect(callerIds).toEqual([B]);
    });

    it('TC2: chegaradan tushdi — provayder orqali almashtirildi, xabar va audit; yangi raqam navbatda', async () => {
      const p = provisioner(async () => ({ number: NEW, provider: 'yangi' }));
      const a = await pool(p);
      await expect(checks(p).runDaily()).resolves.toMatchObject({
        spam: 1,
        replaced: 1,
        failed: 0,
      });
      expect(p.replace).toHaveBeenCalledTimes(1);
      expect(p.replace).toHaveBeenCalledWith({
        requestId: expect.stringMatching(`^phone-number:${a.id}:\\d+$`),
        number: A,
        provider: null,
      });
      expect(await find(A)).toMatchObject({
        status: PhoneNumberStatus.REPLACED,
        usable: false,
        replacedBy: NEW,
      });
      expect(await find(NEW)).toMatchObject({
        status: PhoneNumberStatus.ACTIVE,
        usable: true,
        provider: 'yangi',
      });
      // almashtirilgani ro‘yxatda sukutda yo‘q
      expect((await numbers().list()).items.map((x) => x.number)).toEqual([
        B,
        NEW,
      ]);
      expect(await alerts()).toEqual([
        expect.objectContaining({
          kind: PhoneNumberAlertKind.REPLACED,
          number: A,
          newNumber: NEW,
          usable: 2,
        }),
      ]);
      expect(audit.map((x) => [x.action, x.entityId])).toEqual([
        ['telephony.number.spam', a.id],
        ['telephony.number.replaced', a.id],
      ]);
      expect(audit[1]).toEqual({
        actorId: null,
        action: 'telephony.number.replaced',
        entityType: 'PhoneNumber',
        entityId: a.id,
        meta: {
          number: A,
          newNumber: NEW,
          provider: 'yangi',
          reason: expect.stringContaining('Javob foizi 20%'),
        },
      });
      expect(await log()).toEqual([
        'telephony.number.spam',
        'telephony.number.replaced',
      ]);
      for (let i = 0; i < 2; i++) await dial();
      expect(new Set(callerIds)).toEqual(new Set([B, NEW]));
      await expect(
        numbers().update(a.id, { spam: false }),
      ).rejects.toMatchObject({
        status: 409,
        response: { errorCode: PhoneNumberErrorCode.PHONE_NUMBER_REPLACED },
      });
    });

    it('TC3: provayder xatosi — raqam o‘zgarmadi, ogohlantirish; ertasi kuni o‘sha so‘rov bilan qayta', async () => {
      const p = provisioner(async () => {
        throw new Error('provayder HTTP 503');
      });
      const a = await pool(p);
      await expect(checks(p).runDaily()).resolves.toMatchObject({
        spam: 1,
        replaced: 0,
        failed: 1,
      });
      expect(await find(A)).toMatchObject({
        id: a.id,
        number: A,
        status: PhoneNumberStatus.ACTIVE,
        usable: false,
        replacedBy: null,
        replaceError: 'provayder HTTP 503',
      });
      expect((await numbers().list(true)).items).toHaveLength(2);
      expect(await alerts()).toEqual([
        expect.objectContaining({
          kind: PhoneNumberAlertKind.REPLACE_FAILED,
          number: A,
          newNumber: null,
          error: 'provayder HTTP 503',
        }),
      ]);
      const actions = [
        'telephony.number.spam',
        'telephony.number.replace-failed',
      ];
      expect(audit.map((x) => x.action)).toEqual(actions);
      expect(audit[1].meta).toEqual({
        number: A,
        newNumber: null,
        error: 'provayder HTTP 503',
        reason: expect.stringContaining('Javob foizi 20%'),
      });
      expect(await log()).toEqual(actions);
      // shu kuni takrorlanmaydi
      await expect(checks(p).runDaily()).resolves.toBeNull();
      expect(p.replace).toHaveBeenCalledTimes(1);
      p.replace.mockResolvedValueOnce({ number: NEW });
      await expect(
        checks(p).runDaily(new Date(Date.now() + DAY)),
      ).resolves.toMatchObject({ spam: 0, replaced: 1, failed: 0 });
      expect(p.replace.mock.calls[1][0]).toEqual(p.replace.mock.calls[0][0]);
      expect(await find(A)).toMatchObject({
        status: PhoneNumberStatus.REPLACED,
        replacedBy: NEW,
        replaceError: null,
      });
    });

    it('yaroqsiz yoki o‘sha raqam qaytarsa — xato, hech narsa o‘zgarmaydi', async () => {
      const p = provisioner(async () => ({ number: '+79001234567' }));
      await pool(p);
      await checks(p).runDaily();
      expect((await find(A)).replaceError).toBe(
        'provayder yaroqsiz raqam qaytardi: +79001234567',
      );
      // provayder nimadir bergan — eski raqam bizniki ekani noma’lum
      await expect(
        numbers().update((await find(A)).id, { spam: false }),
      ).rejects.toMatchObject({ status: 409 });
      p.replace.mockResolvedValueOnce({ number: A });
      await checks(p).runDaily(new Date(Date.now() + DAY));
      expect(await find(A)).toMatchObject({
        status: PhoneNumberStatus.ACTIVE,
        replaceError: 'provayder o‘sha raqamni qaytardi',
      });
      expect((await numbers().list(true)).items).toHaveLength(2);
    });

    it('provayder boshqa ko‘rinishda bergan raqam ham qabul qilinadi', async () => {
      const p = provisioner(async () => ({ number: '998 71 200-00-09' }));
      await pool(p);
      await expect(checks(p).runDaily()).resolves.toMatchObject({
        replaced: 1,
      });
      expect((await find(NEW)).usable).toBe(true);
    });

    it('provayder bergan raqam to‘plamda o‘chiq va spam holda turgan — toza holatda navbatga kiradi', async () => {
      const p = provisioner(async () => ({ number: NEW }));
      const old = await add(NEW);
      await history(NEW, CallEndReason.NO_ANSWER, 60);
      await numbers().update(old.id, {
        spam: true,
        status: PhoneNumberStatus.INACTIVE,
      });
      const a = await add(A);
      await numbers().update(a.id, { spam: true });
      await checks(p).runDaily();
      expect(await find(NEW)).toMatchObject({
        id: old.id,
        usable: true,
        spam: null,
        stats: { calls: 0 },
      });
      await dial();
      expect(callerIds).toEqual([NEW]);
    });

    it('so‘rovdan keyingi holat saqlanadi: admin o‘chirgan yoki yana spam bo‘lgan yangi raqam qayta yoqilmaydi', async () => {
      const p = provisioner(async () => {
        throw new Error('vaqt tugadi');
      });
      const a = await add(A);
      await numbers().update(a.id, { spam: true });
      await checks(p).runDaily();
      // admin yangi raqamni kabinetda ko‘rib qo‘shdi, keyin o‘chirib qo‘ydi
      const n = await add(NEW);
      await numbers().update(n.id, { status: PhoneNumberStatus.INACTIVE });
      p.replace.mockResolvedValueOnce({ number: NEW });
      await checks(p).runDaily(new Date(Date.now() + DAY));
      expect(await find(A)).toMatchObject({ replacedBy: NEW });
      expect(await find(NEW)).toMatchObject({
        id: n.id,
        status: PhoneNumberStatus.INACTIVE,
        usable: false,
      });
    });

    it('natijasi noma’lum so‘rov birinchi aniqlanadi: provayder bo‘shatgan raqamni boshqasiga bersa ham yo‘qolmaydi', async () => {
      const p = provisioner(async ({ number }) => {
        throw number === A
          ? new PhoneNumberRejectedError('hozir raqam yo‘q')
          : new Error('vaqt tugadi');
      });
      for (const n of [A, B])
        await numbers().update((await add(n)).id, { spam: true });
      await checks(p).runDaily();
      // ertasiga: B ning o‘rniga NEW, A ning o‘rniga provayder bo‘shatgan B
      p.replace.mockImplementation(async ({ number }) => ({
        number: number === B ? NEW : B,
      }));
      await expect(
        checks(p).runDaily(new Date(Date.now() + DAY)),
      ).resolves.toMatchObject({ replaced: 2 });
      expect(
        (await numbers().list(true)).items.map((x) => [
          x.number,
          x.replacedBy,
          x.usable,
        ]),
      ).toEqual([
        [A, B, false],
        [B, NEW, false],
        [NEW, null, true],
        [B, null, true],
      ]);
    });

    it('almashtirilgan raqam qayta qo‘shilsa, yangi qo‘ng‘iroqlari eski qatorda sanalmaydi', async () => {
      const p = provisioner(async () => ({ number: NEW }));
      await pool(p);
      await checks(p).runDaily();
      await numbers().add({ number: A }, ADMIN);
      await history(A, CallEndReason.ANSWERED, 5);
      const both = (await numbers().list(true)).items.filter(
        (x) => x.number === A,
      );
      expect(both.map((x) => [x.status, x.stats.calls])).toEqual([
        [PhoneNumberStatus.REPLACED, 60],
        [PhoneNumberStatus.ACTIVE, 5],
      ]);
    });

    it('yangi raqamni admin allaqachon o‘zi qo‘shgan — takror qo‘shilmaydi, almashtirish yakunlanadi; uzun provayder nomi qisqaradi', async () => {
      const p = provisioner(async () => ({ number: B }));
      await pool(p);
      await expect(checks(p).runDaily()).resolves.toMatchObject({
        replaced: 1,
        failed: 0,
      });
      expect(await find(A)).toMatchObject({
        status: PhoneNumberStatus.REPLACED,
        replacedBy: B,
      });
      expect((await numbers().list(true)).items).toHaveLength(2);

      const c = await add(C, p);
      await numbers().update(c.id, { spam: true });
      p.replace.mockResolvedValueOnce({
        number: NEW,
        provider: 'x'.repeat(80),
      });
      await checks(p).runDaily(new Date(Date.now() + DAY));
      expect((await find(NEW)).provider).toBe('x'.repeat(50));
    });

    it('provayder raqam berdi, lekin saqlanmadi: yangi raqam xabar va auditda; keyin o‘sha so‘rov bilan yakunlanadi', async () => {
      const p = provisioner(async () => ({ number: NEW }));
      const a = await pool(p);
      await db.query(
        `ALTER TABLE lead.phone_number ADD CONSTRAINT test_reject CHECK (number <> '${NEW}')`,
      );
      try {
        await expect(checks(p).runDaily()).resolves.toMatchObject({
          replaced: 0,
          failed: 1,
        });
      } finally {
        await db.query(
          `ALTER TABLE lead.phone_number DROP CONSTRAINT test_reject`,
        );
      }
      expect(await alerts()).toEqual([
        expect.objectContaining({
          kind: PhoneNumberAlertKind.REPLACE_FAILED,
          number: A,
          newNumber: NEW,
          error: expect.stringContaining('test_reject'),
        }),
      ]);
      expect(audit.at(-1)).toMatchObject({
        action: 'telephony.number.replace-failed',
        meta: { newNumber: NEW },
      });
      // eski raqam endi provayderda: admin uni navbatga qaytara olmaydi
      await expect(
        numbers().update(a.id, { spam: false }),
      ).rejects.toMatchObject({
        response: { errorCode: PhoneNumberErrorCode.PHONE_NUMBER_REPLACING },
      });
      await checks(p).runDaily(new Date(Date.now() + DAY));
      expect(p.replace.mock.calls[1]).toEqual(p.replace.mock.calls[0]);
      expect(await find(A)).toMatchObject({ id: a.id, replacedBy: NEW });
    });

    it('almashtirish paytida admin: hali so‘ralmagan raqamni o‘zgartirsa provayderga borilmaydi, so‘ralganini o‘zgartira olmaydi', async () => {
      const added: Record<string, string> = {};
      for (const n of [A, B, C]) {
        added[n] = (await add(n)).id;
        await numbers().update(added[n], { spam: true });
      }
      const blocked: unknown[] = [];
      const p = provisioner(async ({ number }) => {
        // A so‘ralayotganda: A band, B ning belgisi olinadi, C o‘chiriladi
        for (const work of [
          () => numbers().update(added[number], { spam: false }),
          () => numbers().remove(added[number]),
        ])
          await work().catch((error: { response: unknown }) =>
            blocked.push(error.response),
          );
        await numbers().update(added[B], { spam: false });
        await numbers().remove(added[C]);
        return { number: NEW };
      });
      await expect(checks(p).runDaily()).resolves.toMatchObject({
        replaced: 1,
        failed: 0,
      });
      expect(p.replace.mock.calls.map(([x]) => x.number)).toEqual([A]);
      expect(blocked).toEqual(
        Array(2).fill(
          expect.objectContaining({
            errorCode: PhoneNumberErrorCode.PHONE_NUMBER_REPLACING,
          }),
        ),
      );
      expect(await find(B)).toMatchObject({
        usable: true,
        replaceError: null,
      });
      expect(await alerts()).toHaveLength(1);
      // band belgisi yakunlangach qolmaydi
      const [{ stuck }] = (await db.query(
        `SELECT count(replace_requested_at)::int AS stuck FROM lead.phone_number`,
      )) as Array<{ stuck: number }>;
      expect(stuck).toBe(0);
    });

    it('aniq rad — admin raqamni darhol qaytara oladi; natija noma’lum (vaqt tugadi) — 2 kun band', async () => {
      const p = provisioner(async () => {
        throw new PhoneNumberRejectedError('tarifda raqam yo‘q');
      });
      const a = await pool(p);
      await checks(p).runDaily();
      expect((await find(A)).replaceError).toBe('tarifda raqam yo‘q');
      await expect(
        numbers().update(a.id, { spam: false }),
      ).resolves.toMatchObject({ after: { usable: true, replaceError: null } });

      await numbers().update(a.id, { spam: true });
      p.replace.mockRejectedValueOnce(new Error('javob kutish vaqti tugadi'));
      await checks(p).runDaily(new Date(Date.now() + DAY));
      // belgi qayta qo‘yilgan — provayder uchun yangi so‘rov
      const [first, second] = p.replace.mock.calls.map(([x]) => x.requestId);
      expect(second).not.toBe(first);
      const requestedAgo = (hours: number) =>
        db.query(
          `UPDATE lead.phone_number SET replace_requested_at = now() - make_interval(hours => $2) WHERE id = $1`,
          [a.id, hours],
        );
      await requestedAgo(47);
      for (const work of [
        () => numbers().update(a.id, { spam: false }),
        () => numbers().remove(a.id),
      ])
        await expect(work()).rejects.toMatchObject({ status: 409 });
      // har kungi qayta urinish bandlikni cheksiz uzaytirmaydi
      p.replace.mockRejectedValueOnce(new Error('yana vaqt tugadi'));
      await checks(p).runDaily(new Date(Date.now() + 2 * DAY));
      expect(p.replace).toHaveBeenCalledTimes(3);
      await expect(
        numbers().update(a.id, { spam: false }),
      ).rejects.toMatchObject({ status: 409 });
      await db.query(
        `UPDATE lead.phone_number SET replace_requested_at = replace_requested_at - interval '2 hours' WHERE id = $1`,
        [a.id],
      );
      await expect(
        numbers().update(a.id, { spam: false }),
      ).resolves.toMatchObject({ after: { usable: true, replaceError: null } });
    });

    it('xato matnidagi NUL va kesilgan emoji xabarni yo‘qotmaydi', async () => {
      const p = provisioner(async () => {
        throw new Error(`a\u0000${'x'.repeat(297)}😀 davomi`);
      });
      await pool(p);
      await expect(checks(p).runDaily()).resolves.toMatchObject({
        failed: 1,
        errors: 0,
      });
      expect((await find(A)).replaceError).toBe(`a ${'x'.repeat(297)}`);
      expect(await alerts()).toHaveLength(1);
    });

    it('bir raqamdagi baza xatosi qolganlarini to‘xtatmaydi; kun yopilmaydi va xato o‘tgach o‘sha kuni tugaydi — takror xabarsiz', async () => {
      const p = provisioner(async () => {
        throw new Error('HTTP 503');
      });
      await pool(p);
      await add(C, p);
      await history(C, CallEndReason.NO_ANSWER, 60);
      await db.query(
        `ALTER TABLE lead.phone_number ADD CONSTRAINT test_reject CHECK (number <> '${A}' OR checked_at IS NULL)`,
      );
      try {
        await expect(checks(p).runDaily()).resolves.toEqual({
          checked: 3,
          spam: 1,
          replaced: 0,
          failed: 1,
          errors: 1,
        });
      } finally {
        await db.query(
          `ALTER TABLE lead.phone_number DROP CONSTRAINT test_reject`,
        );
      }
      await expect(checks(p).runDaily()).resolves.toMatchObject({
        spam: 1,
        failed: 1,
        errors: 0,
      });
      expect(p.replace.mock.calls.map(([x]) => x.number)).toEqual([C, A]);
      expect((await alerts()).map((x) => x.number)).toEqual([C, A]);
      await expect(checks(p).runDaily()).resolves.toBeNull();
    });

    it('yetakchi qulfi uzilib, boshqa nusxa almashtirgan bo‘lsa — ikkinchi xabar ham, «almashtirilmadi» ham yo‘q', async () => {
      const other = provisioner(async () => ({ number: NEW }));
      for (const late of [
        async () => ({ number: NEW }),
        async () => {
          throw new Error('allaqachon bajarilgan');
        },
      ]) {
        await db.query(
          `TRUNCATE lead.phone_number_log, lead.phone_number, lead.phone_number_check_run, lead.outbox_event, lead.call_event, lead.call RESTART IDENTITY CASCADE`,
        );
        await pool();
        const p = provisioner(async () => {
          // shu so‘rov ketayotganda boshqa nusxa ishni tugatdi
          await (
            checks(other) as unknown as {
              check(now: Date): Promise<unknown>;
            }
          ).check(new Date());
          return late();
        });
        await checks(p).runDaily();
        expect((await alerts()).map((x) => x.kind)).toEqual([
          PhoneNumberAlertKind.REPLACED,
        ]);
        expect(await find(A)).toMatchObject({
          status: PhoneNumberStatus.REPLACED,
          replacedBy: NEW,
          replaceError: null,
        });
      }
    });

    it('cron vaqti (Toshkent 04:40 — UTC da hali kechagi kun): kuniga bir marta, qayta urinish — ertasi kuni', async () => {
      const at = (day: number, hour: number) =>
        new Date(Date.UTC(2027, 0, day, hour, 40));
      const p = provisioner(async () => {
        throw new Error('HTTP 503');
      });
      await add(B, p);
      await numbers().update((await add(A)).id, { spam: true });
      // B dagi baza xatosi kunni ochiq qoldiradi
      await db.query(
        `ALTER TABLE lead.phone_number ADD CONSTRAINT test_reject CHECK (number <> '${B}' OR checked_at IS NULL)`,
      );
      try {
        await checks(p).runDaily(at(9, 23)); // 10-yanvar 04:40
      } finally {
        await db.query(
          `ALTER TABLE lead.phone_number DROP CONSTRAINT test_reject`,
        );
      }
      await expect(checks(p).runDaily(at(10, 0))).resolves.toMatchObject({
        failed: 0,
        errors: 0,
      }); // 05:40 — A bugun so‘ralgan
      expect(p.replace).toHaveBeenCalledTimes(1);
      await expect(checks(p).runDaily(at(10, 1))).resolves.toBeNull(); // 06:40
      await expect(checks(p).runDaily(at(10, 23))).resolves.toMatchObject({
        failed: 1,
      }); // 11-yanvar 04:40
      expect(p.replace).toHaveBeenCalledTimes(2);
    });

    it('raqam qatori osilib qolgan qo‘ng‘iroqda band — shu raqam xato, qolganlari tekshiriladi, keyin tugaydi', async () => {
      await pool();
      await add(C);
      await history(C, CallEndReason.NO_ANSWER, 60);
      const stuck = db.createQueryRunner();
      await stuck.startTransaction();
      try {
        expect(await numbers().pick(stuck.manager, null)).toBe(A);
        await expect(checks().runDaily()).resolves.toMatchObject({
          spam: 1,
          errors: 1,
        });
      } finally {
        await stuck.rollbackTransaction();
        await stuck.release();
      }
      expect((await find(C)).usable).toBe(false);
      await expect(checks().runDaily()).resolves.toMatchObject({
        spam: 1,
        errors: 0,
      });
    }, 20_000);

    it('tekshiruv paytida admin raqamni o‘chirib qo‘ysa — uning qarori ustun, spam va xabar yo‘q', async () => {
      const a = await pool();
      const service = numbers();
      const read = service.rows.bind(service);
      jest.spyOn(service, 'rows').mockImplementationOnce(async (...args) => {
        const rows = await read(...args);
        await numbers().update(a.id, { status: PhoneNumberStatus.INACTIVE });
        return rows;
      });
      await new PhoneNumberCheckService(
        db,
        service,
        stub,
        identity as never,
      ).runDaily();
      expect((await find(A)).spam).toBeNull();
      expect(await alerts()).toEqual([]);
    });

    it('sozlama tekshiruvga ta’sir qiladi: davr va eng kam qo‘ng‘iroq (aynan chegarada — baholanadi)', async () => {
      await add(A);
      await history(A, CallEndReason.NO_ANSWER, 10, {
        at: new Date(Date.now() - 10 * DAY),
      });
      await expect(checks().runDaily()).resolves.toMatchObject({ spam: 0 });
      await numbers().setSetting(
        { minAnswerPercent: 30, windowDays: 14, minCalls: 10 },
        '1',
      );
      await expect(
        checks().runDaily(new Date(Date.now() + DAY)),
      ).resolves.toMatchObject({ spam: 1 });
    });

    it('operator olmagan qo‘ng‘iroqlar raqamga qarshi sanalmaydi; 29,95% ekranda ham 30% dan past', async () => {
      // mijozgacha yetganining 33% i, hammasining 20% i
      await add(A);
      await history(A, CallEndReason.ANSWERED, 20);
      await history(A, CallEndReason.NO_ANSWER, 40);
      await history(A, CallEndReason.OPERATOR_NO_ANSWER, 40);
      await add(B);
      await history(B, CallEndReason.ANSWERED, 62);
      await history(B, CallEndReason.NO_ANSWER, 145);
      await checks().runDaily();
      expect((await find(A)).spam).toBeNull();
      expect(await find(B)).toMatchObject({
        spam: { reason: expect.stringContaining('29.9% (chegara 30%)') },
        lastCheck: { answerRate: 29.9 },
      });
    });

    it('admin belgilagan spam ham almashtiriladi, o‘chirib qo‘yilgani — yo‘q', async () => {
      const p = provisioner(async () => ({ number: NEW }));
      const [a, b] = [await add(A), await add(B)];
      await numbers().update(a.id, { spam: true, reason: 'Mijoz aytdi' });
      await numbers().update(b.id, {
        spam: true,
        status: PhoneNumberStatus.INACTIVE,
      });
      await checks(p).runDaily();
      expect(p.replace.mock.calls.map(([x]) => x.number)).toEqual([A]);
    });

    it('chegarada, kam qo‘ng‘iroqda, eski yoki belgi olingandan oldingi qo‘ng‘iroqlarda — spam emas; 0 — o‘chiq', async () => {
      // aynan 30% — past emas
      await add(A);
      await history(A, CallEndReason.ANSWERED, 15);
      await history(A, CallEndReason.NO_ANSWER, 35);
      // 49 ta — baholanmaydi
      await add(B);
      await history(B, CallEndReason.NO_ANSWER, 49);
      // davrdan tashqarida
      const c = await add(C);
      await history(C, CallEndReason.NO_ANSWER, 60, {
        at: new Date(Date.now() - 8 * DAY),
      });
      await expect(checks().runDaily()).resolves.toMatchObject({
        checked: 3,
        spam: 0,
      });
      // belgi olingach eski qo‘ng‘iroqlar ertaga yana spam qilmaydi
      await history(C, CallEndReason.NO_ANSWER, 60);
      const tomorrow = new Date(Date.now() + DAY);
      await expect(checks().runDaily(tomorrow)).resolves.toMatchObject({
        spam: 1,
      });
      await numbers().update(c.id, { spam: false });
      await expect(
        checks().runDaily(new Date(Date.now() + 2 * DAY)),
      ).resolves.toMatchObject({ checked: 3, spam: 0 });
      // chegara 0 — avtomatik belgi o‘chiq
      await history(B, CallEndReason.NO_ANSWER, 60);
      await numbers().setSetting(
        { minAnswerPercent: 0, windowDays: 7, minCalls: 1 },
        '1',
      );
      await expect(
        checks().runDaily(new Date(Date.now() + 3 * DAY)),
      ).resolves.toMatchObject({ spam: 0 });
    });

    it('ikki nusxa bir vaqtda — bitta tekshiruv va bitta xabar; audit bir marta qayta uriniladi', async () => {
      await pool();
      auditFails = 1;
      const results = await Promise.all([
        checks().runDaily(),
        checks().runDaily(),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await alerts()).toHaveLength(1);
      expect(audit).toHaveLength(1);
    });

    it('jadval ishidan xabargacha: LEAD_OUTBOX_RELAY=on, bir marta; navbat xatosida qayta uriniladi', async () => {
      await pool();
      const emit = jest.fn((_type: string, _payload: unknown) => of(undefined));
      const scheduler = (relay: string) =>
        new PhoneNumberScheduler(
          db,
          checks(),
          new ConfigService({ LEAD_OUTBOX_RELAY: relay }),
          { emit } as never,
        );
      await scheduler('off').daily();
      await scheduler('off').relayAlerts();
      expect(emit).not.toHaveBeenCalled();
      emit.mockImplementationOnce(() => throwError(() => new Error('RMQ')));
      await scheduler('on').relayAlerts();
      await scheduler('on').relayAlerts();
      await scheduler('on').relayAlerts();
      expect(emit).toHaveBeenCalledTimes(2);
      const sent = emit.mock.calls[1];
      expect(sent).toEqual([PHONE_NUMBER_ALERT_EVENT, (await alerts())[0]]);
      // tartib — raqam bo‘yicha (matn bo‘yicha emas): 99 dan keyin 100
      await db.query(
        `INSERT INTO lead.outbox_event (id, aggregate_type, aggregate_id, event_type, payload)
         SELECT i, 'phone_number', '1', $1, jsonb_build_object('eventId', i::text) FROM unnest(ARRAY[99, 100]) i`,
        [PHONE_NUMBER_ALERT_EVENT],
      );
      await scheduler('on').relayAlerts();
      expect(emit.mock.calls.slice(2).map(([, x]) => x)).toEqual([
        { eventId: '99' },
        { eventId: '100' },
      ]);
    });
  });

  describe('admin amallari va sozlama', () => {
    it('takror raqam — 409, o‘chirilgandan keyin qayta qo‘shiladi; yo‘q raqam — 404; bo‘sh o‘zgarish — 400', async () => {
      const a = await numbers().add({ number: A, provider: 'x' }, ADMIN);
      expect(a).toMatchObject({
        number: A,
        provider: 'x',
        status: PhoneNumberStatus.ACTIVE,
        usable: true,
        stats: { calls: 0, answerRate: null },
      });
      await expect(numbers().add({ number: A }, ADMIN)).rejects.toMatchObject({
        status: 409,
        response: { errorCode: PhoneNumberErrorCode.PHONE_NUMBER_EXISTS },
      });
      await expect(
        numbers().add({ number: '998712' }, ADMIN),
      ).rejects.toMatchObject({ status: 400 });
      await expect(numbers().remove(a.id)).resolves.toMatchObject({
        deleted: { number: A },
      });
      await numbers().add({ number: A }, ADMIN);
      for (const id of [a.id, '999', 'x'])
        await expect(numbers().remove(id)).rejects.toMatchObject({
          status: 404,
        });
      await expect(numbers().update('2', {})).rejects.toMatchObject({
        status: 400,
      });
    });

    it('RPC controller: hamma buyruq ulangan, `replaced` yetib boradi; toza raqamda `spam: false` hisobni boshidan boshlamaydi', async () => {
      const patterns = Object.getOwnPropertyNames(
        PhoneNumberController.prototype,
      ).flatMap(
        (name) =>
          (Reflect.getMetadata(
            PATTERN_METADATA,
            PhoneNumberController.prototype[name as 'list'],
          ) as unknown[]) ?? [],
      );
      expect(patterns).toEqual(
        expect.arrayContaining(
          Object.values(PHONE_NUMBER_RPC).map((cmd) => ({ cmd })),
        ),
      );
      expect(
        Reflect.getMetadata(EXCEPTION_FILTERS_METADATA, PhoneNumberController),
      ).toEqual([RpcHttpExceptionFilter]);
      const rpc = new PhoneNumberController(numbers(), reports());
      const [a, b] = [await add(A), await add(B)];
      await history(A, CallEndReason.ANSWERED, 5);
      const { after } = await rpc.update({ id: a.id, dto: { spam: false } });
      expect(after.stats.calls).toBe(5);
      await db.query(
        `UPDATE lead.phone_number SET status = 'REPLACED', replaced_by_id = $1 WHERE id = $2`,
        [a.id, b.id],
      );
      expect((await rpc.list({ replaced: true })).items).toHaveLength(2);
      expect((await rpc.list({ replaced: false })).items).toHaveLength(1);
      const dto = { minAnswerPercent: 25, windowDays: 7, minCalls: 50 };
      await expect(
        rpc.setSetting({ dto, actorId: '1' }),
      ).resolves.toMatchObject({ after: { ...dto, updatedBy: '1' } });
    });

    it('avtomatik spamga admin sabab yozsa — sabab va manba adminniki, belgi vaqti o‘sha', async () => {
      const a = await add(A);
      await db.query(
        `UPDATE lead.phone_number SET spam_at = '2027-01-01T00:00:00Z', spam_source = 'AUTO', spam_reason = 'x' WHERE id = $1`,
        [a.id],
      );
      const { after } = await numbers().update(a.id, {
        spam: true,
        reason: 'Mijoz tasdiqladi',
      });
      expect(after.spam).toEqual({
        at: '2027-01-01T00:00:00.000Z',
        source: PhoneNumberSpamSource.ADMIN,
        reason: 'Mijoz tasdiqladi',
      });
    });

    it('sozlama: sukut [taklif], avvalgi va yangi qiymat, chegaralar', async () => {
      expect(await numbers().setting()).toMatchObject({
        minAnswerPercent: 30,
        windowDays: 7,
        minCalls: 50,
        updatedBy: null,
      });
      const next = { minAnswerPercent: 25, windowDays: 14, minCalls: 100 };
      await expect(numbers().setSetting(next, '1')).resolves.toMatchObject({
        before: { minAnswerPercent: 30, updatedBy: null },
        after: { ...next, updatedBy: '1' },
      });
      await expect(
        numbers().setSetting(
          { minAnswerPercent: 91, windowDays: 0, minCalls: 1.5 },
          '1',
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: { message: expect.arrayContaining([expect.any(String)]) },
      });
      expect(await numbers().setting()).toMatchObject(next);
    });

    it('migratsiya qaytariladi', async () => {
      const migration = new PhoneNumberPool1800000010930();
      const runner = db.createQueryRunner();
      await migration.down(runner);
      expect(await runner.hasTable('lead.phone_number')).toBe(false);
      await migration.up(runner);
      expect(await runner.hasTable('lead.phone_number')).toBe(true);
      await runner.release();
    });
  });
});
