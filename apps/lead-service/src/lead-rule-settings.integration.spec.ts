import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CheckoutDeliveryDestination,
  LeadOutcome,
  LeadRuleSettingKey as K,
  LeadSource,
  LeadStatus,
  OperatorWorkState,
} from '@app/common';
import {
  openLeadTestDb,
  truncateLead,
  type LeadTestDb,
} from '../test/lead-test-db';
import { Lead, LeadHistory, Stream } from './entities';
import { LeadAddressService } from './lead-address.service';
import { LeadQueueService } from './lead-queue.service';
import {
  LEAD_RULES_CACHE_MS,
  LeadRuleSettingsService,
} from './lead-rule-settings.service';
import { fromTashkent } from './lead-schedule';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
const MINUTE = 60_000;
/** Faqat `Date` soxtalanadi: pg drayveri taymerlari haqiqiy qoladi. */
const FAKE_DATE_ONLY: Parameters<typeof jest.useFakeTimers>[0] = {
  doNotFake: [
    'hrtime',
    'nextTick',
    'performance',
    'queueMicrotask',
    'setImmediate',
    'clearImmediate',
    'setInterval',
    'clearInterval',
    'setTimeout',
    'clearTimeout',
  ],
};

/** BadRequest javobidagi birinchi maydon va xabar (gateway `details[].field`). */
const fieldError = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => {
      throw new Error('400 kutilgan edi');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(BadRequestException);
  const res = (error as BadRequestException).getResponse() as {
    message: string[];
    details: Array<{ field: string }>;
  };
  return { field: res.details[0].field, message: res.message[0] };
};

/**
 * BE-48 — haqiqiy PostgreSQL (migratsiya, boshlang‘ich qiymatlar) va haqiqiy navbat servisi bilan:
 * TC1 (bron 10 → 15, eski bron 10 da), TC2 (oyna 10:00–20:00), TC4 (ertangi sanadan), TC5 (chegaralar),
 * rejalashtirilganni bekor qilish va qisqa kesh.
 *   TEST_DATABASE_URL=postgresql://.../marketplace_test npx jest lead-rule-settings.integration
 */
describeWithPostgres('BE-48 lid qoidalari sozlamalari (PostgreSQL)', () => {
  let testDb: LeadTestDb;
  let db: DataSource;
  let stream: Stream;
  let settings: LeadRuleSettingsService;
  const names = {
    resolve: jest.fn(
      async () => (id: string) =>
        id === '1' ? 'Superadmin Shodiyor' : `#${id}`,
    ),
  };
  const geo = {
    ok: true,
    regionSoato: '1726',
    regionName: 'Toshkent shahri',
    districtSoato: '1726266',
    districtName: 'Yunusobod tumani',
    elchiRegionId: '1',
    elchiDistrictId: '10',
  };
  const queue = () =>
    new LeadQueueService(
      db,
      new LeadAddressService(db, { send: jest.fn(() => of(geo)) } as never),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      settings,
    );
  let phone = 0;
  const seed = (extra: Partial<Lead> = {}) =>
    db.getRepository(Lead).save(
      db.getRepository(Lead).create({
        source: LeadSource.LANDING,
        streamId: stream.id,
        affiliateId: '42',
        productId: '501',
        name: 'Aziza',
        phoneE164: `+99890700${String(1000 + ++phone)}`,
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.CENTER,
        salePrice: '189000',
        status: LeadStatus.NEW,
        nextAttemptAt: new Date(Date.now() - MINUTE),
        expiresAt: new Date(Date.now() + 3 * 24 * 60 * MINUTE),
        ...extra,
      }),
    );
  const online = (...ops: string[]) =>
    Promise.all(
      ops.map((op) => queue().setState(op, OperatorWorkState.ONLINE)),
    );
  const reload = (id: string) => db.getRepository(Lead).findOneByOrFail({ id });
  const set = (
    key: K,
    value: number,
    extra: { effectiveFrom?: string; comment?: string; actorId?: string } = {},
  ) =>
    settings.set({
      key,
      value,
      actorId: '1',
      comment: 'Operatorlar bo‘limi so‘rovi',
      ...extra,
    });

  beforeAll(async () => {
    testDb = await openLeadTestDb(testDatabaseUrl!);
    db = testDb.db;
  });
  afterAll(async () => {
    await testDb?.close();
  });
  beforeEach(async () => {
    await truncateLead(db);
    // boshlang‘ich (migratsiya) qatorlari qoladi; testlar kiritganlari o‘chadi
    await db.query(
      `DELETE FROM lead.lead_rule_setting WHERE changed_by IS NOT NULL`,
    );
    stream = await db.getRepository(Stream).save({
      code: 'k7Qm2x',
      affiliateId: '42',
      productId: '501',
      salePrice: '189000',
    });
    settings = new LeadRuleSettingsService(db, names as never);
  });
  afterEach(() => jest.useRealTimers());

  it('migratsiya: 12 kalit, boshlang‘ich qiymat — TZ dagi (kod sukuti), kim — migratsiya; BE-50 kaliti — qatorsiz, kod sukuti', async () => {
    const list = await settings.list();
    expect(list.map((s) => [s.key, s.value, s.current?.value])).toEqual([
      [K.RETRY_1_MINUTES, 15, 15],
      [K.RETRY_2_HOURS, 1, 1],
      [K.RETRY_3_HOURS, 3, 3],
      [K.RETRY_NEXT_DAY_AT, 600, 600],
      [K.MAX_ATTEMPTS, 6, 6],
      [K.CONTACT_WINDOW_DAYS, 3, 3],
      [K.CALL_WINDOW_START, 540, 540],
      [K.CALL_WINDOW_END, 1260, 1260],
      [K.CALLBACK_GRACE_MINUTES, 15, 15],
      [K.BOOKING_MINUTES, 10, 10],
      [K.MAX_NEW_BOOKINGS, 5, 5],
      [K.REMINDER_MINUTES, 5, 5],
      [K.FINISHED_ORDER_NEW_LEAD, 1, undefined],
      [K.NO_ANSWER_SMS, 0, undefined],
      [K.LATE_THRESHOLD_MINUTES, 10, undefined], // BE-88
    ]);
    expect(list.find((s) => s.key === K.BOOKING_MINUTES)).toMatchObject({
      rule: 5,
      unit: 'MINUTES',
      min: 1,
      max: 60,
      defaultValue: 10,
      current: { changedBy: null, changedByName: null },
      scheduled: [],
      history: [],
    });
  });

  it('TC1: bron 10 → 15 daqiqa, kuchga kirdi → yangi bron 15 daqiqada navbatga qaytadi; eski bron 10 daqiqada', async () => {
    const [a, b] = [await seed(), await seed()];
    await online('41', '42');
    const t1 = Date.now();
    const first = await queue().takeNext('41');
    const t2 = Date.now();
    const oldUntil = (await reload(first)).bookedUntil!.getTime();
    expect(oldUntil).toBeGreaterThanOrEqual(t1 + 10 * MINUTE);
    expect(oldUntil).toBeLessThanOrEqual(t2 + 10 * MINUTE);

    await expect(set(K.BOOKING_MINUTES, 15)).resolves.toMatchObject({
      key: K.BOOKING_MINUTES,
      before: 10,
      after: 15,
      laterScheduled: [],
    });
    const t3 = Date.now();
    const second = await queue().takeNext('42');
    const t4 = Date.now();
    expect(new Set([first, second])).toEqual(new Set([a.id, b.id]));
    const newUntil = (await reload(second)).bookedUntil!.getTime();
    expect(newUntil).toBeGreaterThanOrEqual(t3 + 15 * MINUTE);
    expect(newUntil).toBeLessThanOrEqual(t4 + 15 * MINUTE);
    // mavjud bron qayta hisoblanmagan
    expect((await reload(first)).bookedUntil!.getTime()).toBe(oldUntil);
    expect(
      (
        await db.getRepository(LeadHistory).findOneByOrFail({
          leadId: second,
          toStatus: LeadStatus.BOOKED,
        })
      ).note,
    ).toBe('Operator oldi (bron 15 daqiqa)');
    // telefoniya bron boshlanishini o‘sha paytdagi daqiqa bilan tiklaydi (BE-15 `bookingCalls`)
    const timeline = await settings.timeline();
    const startOld = timeline
      .startOf(K.BOOKING_MINUTES, new Date(oldUntil), MINUTE)
      .getTime();
    expect(startOld).toBeGreaterThanOrEqual(t1);
    expect(startOld).toBeLessThanOrEqual(t2);
    const startNew = timeline
      .startOf(K.BOOKING_MINUTES, new Date(newUntil), MINUTE)
      .getTime();
    expect(startNew).toBeGreaterThanOrEqual(t3);
    expect(startNew).toBeLessThanOrEqual(t4);

    // 10 daqiqadan keyin: eski bron navbatga, yangisi hali operatorda
    await expect(
      queue().sweep(new Date(oldUntil + 1000)),
    ).resolves.toMatchObject({ released: 1 });
    expect(await reload(first)).toMatchObject({
      status: LeadStatus.NEW,
      operatorId: null,
    });
    expect(await reload(second)).toMatchObject({
      status: LeadStatus.BOOKED,
      operatorId: '42',
    });
    // 15 daqiqadan keyin: yangisi ham
    await expect(
      queue().sweep(new Date(newUntil + 1000)),
    ).resolves.toMatchObject({ released: 1 });
    expect((await reload(second)).status).toBe(LeadStatus.NEW);
  });

  it('TC2: qo‘ng‘iroq oynasi 10:00–20:00 → 20:30 dagi «javob bermadi» keyingi urinishni ertasi 10:00 ga qo‘yadi', async () => {
    jest.useFakeTimers(FAKE_DATE_ONLY);
    jest.setSystemTime(fromTashkent(2027, 1, 11, 8, 0));
    await set(K.CALL_WINDOW_START, 600);
    await set(K.CALL_WINDOW_END, 1200);
    const list = await settings.list();
    expect(
      list
        .filter((s) => s.rule === 3)
        .map((s) => [s.key, s.value, s.history.map((h) => h.value)]),
    ).toEqual([
      [K.CALL_WINDOW_START, 600, [540]],
      [K.CALL_WINDOW_END, 1200, [1260]],
    ]);

    jest.setSystemTime(fromTashkent(2027, 1, 11, 20, 30));
    // aloqa oynasi chegarasiz — zinapoya hamma aloqasiz urinishdan (1-urinish → 15 daqiqa, 20:45)
    const lead = await seed({ expiresAt: null });
    await online('41');
    await queue().takeNext('41');
    const result = await queue().submitResult('41', lead.id, {
      outcome: LeadOutcome.NO_ANSWER,
    });
    expect(result).toMatchObject({ status: LeadStatus.CALLBACK });
    expect(result.nextAttemptAt).toBe(
      fromTashkent(2027, 1, 12, 10, 0).toISOString(),
    );
  });

  it('TC4: ertangi sanadan o‘zgartirish → bugungi navbat eski qiymat bilan, ertadan yangi', async () => {
    jest.useFakeTimers(FAKE_DATE_ONLY);
    jest.setSystemTime(fromTashkent(2027, 1, 11, 15, 0));
    await expect(
      set(K.BOOKING_MINUTES, 15, { effectiveFrom: '2027-01-12' }),
    ).resolves.toMatchObject({
      before: 10,
      after: 15,
      effectiveFrom: fromTashkent(2027, 1, 12, 0, 0).toISOString(),
    });
    const state = (await settings.list()).find(
      (s) => s.key === K.BOOKING_MINUTES,
    )!;
    expect(state.value).toBe(10);
    expect(state.scheduled).toEqual([
      expect.objectContaining({
        value: 15,
        changedBy: 'user:1',
        changedByName: 'Superadmin Shodiyor',
        comment: 'Operatorlar bo‘limi so‘rovi',
      }),
    ]);

    const today = await seed();
    await online('41', '42');
    await queue().takeNext('41');
    const todayUntil = (await reload(today.id)).bookedUntil!;
    expect(todayUntil.getTime() - Date.now()).toBe(10 * MINUTE);

    jest.setSystemTime(fromTashkent(2027, 1, 12, 9, 0));
    const tomorrow = await seed();
    await queue().takeNext('42');
    expect((await reload(tomorrow.id)).bookedUntil!.getTime()).toBe(
      Date.now() + 15 * MINUTE,
    );
    expect((await reload(today.id)).bookedUntil).toEqual(todayUntil);
  });

  it('TC5: chegaradan tashqari — 400, kalit nomi bilan; hech narsa yozilmaydi', async () => {
    await expect(fieldError(set(K.BOOKING_MINUTES, 0))).resolves.toEqual({
      field: 'booking_minutes',
      message: expect.stringMatching(/^booking_minutes 1–60 daqiqa/),
    });
    await expect(fieldError(set(K.BOOKING_MINUTES, 61))).resolves.toMatchObject(
      { field: 'booking_minutes' },
    );
    await expect(
      fieldError(set(K.CALL_WINDOW_START, 1300)),
    ).resolves.toMatchObject({
      field: 'call_window_start',
      message: expect.stringContaining('21:40–21:00'),
    });
    await expect(
      fieldError(set(K.CALL_WINDOW_END, 540)),
    ).resolves.toMatchObject({ field: 'call_window_end' });
    await expect(
      fieldError(set(K.BOOKING_MINUTES, 15, { effectiveFrom: '2020-01-01' })),
    ).resolves.toMatchObject({ field: 'effectiveFrom' });
    await expect(
      fieldError(set(K.BOOKING_MINUTES, 15, { comment: '  a ' })),
    ).resolves.toMatchObject({ field: 'comment' });
    await expect(
      fieldError(set('duplicate_window_days' as K, 30)),
    ).resolves.toMatchObject({ field: 'key' });
    await expect(
      fieldError(set(K.BOOKING_MINUTES, 15, { actorId: '' })),
    ).resolves.toMatchObject({ field: 'actorId' });
    const [{ n }] = (await db.query(
      `SELECT count(*)::int AS n FROM lead.lead_rule_setting WHERE changed_by IS NOT NULL`,
    )) as Array<{ n: number }>;
    expect(n).toBe(0);

    // bir kalitga bir vaqtga ikkinchi qiymat — 409
    await set(K.BOOKING_MINUTES, 15, { effectiveFrom: '2099-02-01' });
    await expect(
      set(K.BOOKING_MINUTES, 20, { effectiveFrom: '2099-02-01' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejalashtirilganni bekor qilish: qator qoladi (kim, nega), qoidada ishlatilmaydi; kuchga kirgani — 404', async () => {
    await set(K.BOOKING_MINUTES, 20, { effectiveFrom: '2099-02-01' });
    await set(K.BOOKING_MINUTES, 25, { effectiveFrom: '2099-03-01' });
    const at = fromTashkent(2099, 2, 1, 0, 0);
    // keyingi rejalashtirilgan javobda ko‘rinadi
    await expect(
      set(K.BOOKING_MINUTES, 15, { effectiveFrom: '2099-01-01' }),
    ).resolves.toMatchObject({
      before: 10,
      laterScheduled: [
        expect.objectContaining({ value: 20 }),
        expect.objectContaining({ value: 25 }),
      ],
    });
    await expect(
      settings.cancel({
        key: K.BOOKING_MINUTES,
        effectiveFrom: at.toISOString(),
        actorId: '1',
        comment: 'Xato kiritilgan',
      }),
    ).resolves.toMatchObject({
      key: K.BOOKING_MINUTES,
      value: 20,
      effectiveFrom: at.toISOString(),
      restoredValue: 15,
    });
    expect((await settings.timeline()).valueAt(K.BOOKING_MINUTES, at)).toBe(15);
    const state = (await settings.list()).find(
      (s) => s.key === K.BOOKING_MINUTES,
    )!;
    expect(state.scheduled.map((s) => s.value)).toEqual([15, 25]);
    expect(
      await db.query(
        `SELECT value, cancelled_by::text AS by, cancel_comment AS why FROM lead.lead_rule_setting
          WHERE cancelled_at IS NOT NULL`,
      ),
    ).toEqual([{ value: 20, by: '1', why: 'Xato kiritilgan' }]);
    // takror va kuchga kirgan (boshlang‘ich) qiymat — 404
    await expect(
      settings.cancel({
        key: K.BOOKING_MINUTES,
        effectiveFrom: at.toISOString(),
        actorId: '1',
        comment: 'Yana',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    const seeded = state.current!.effectiveFrom;
    await expect(
      settings.cancel({
        key: K.BOOKING_MINUTES,
        effectiveFrom: seeded,
        actorId: '1',
        comment: 'Yana',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    // bekor qilish ham oyna qoidasini buzmasin
    await set(K.CALL_WINDOW_END, 1320, { effectiveFrom: '2099-04-01' });
    await set(K.CALL_WINDOW_START, 1290, { effectiveFrom: '2099-05-01' });
    await expect(
      fieldError(
        settings.cancel({
          key: K.CALL_WINDOW_END,
          effectiveFrom: fromTashkent(2099, 4, 1, 0, 0).toISOString(),
          actorId: '1',
          comment: 'Bekor',
        }),
      ),
    ).resolves.toMatchObject({ field: 'call_window_end' });
  });

  it('qisqa kesh: shu nusxada darhol, boshqa nusxada kesh muddati o‘tgach', async () => {
    const other = new LeadRuleSettingsService(db);
    expect((await other.rulesAt()).bookingMinutes).toBe(10);
    await set(K.BOOKING_MINUTES, 15);
    expect((await settings.rulesAt()).bookingMinutes).toBe(15);
    expect((await other.rulesAt()).bookingMinutes).toBe(10);
    jest.useFakeTimers(FAKE_DATE_ONLY);
    jest.setSystemTime(Date.now() + LEAD_RULES_CACHE_MS + 1000);
    expect((await other.rulesAt()).bookingMinutes).toBe(15);
  });
});
