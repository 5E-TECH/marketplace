import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  CheckoutDeliveryDestination,
  LeadSource,
  LeadStatus,
  OperatorWorkState,
  Role,
  StreamDistributionMode as Mode,
} from '@app/common';
import {
  openLeadTestDb,
  truncateLead,
  type LeadTestDb,
} from '../test/lead-test-db';
import { IdentityUserState } from './distribution-identity.client';
import { Lead, Stream } from './entities';
import { LeadDistributionService } from './lead-distribution.service';
import { LeadQueueService } from './lead-queue.service';
import { LeadSupervisorService } from './lead-supervisor.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
const MINUTE = 60_000;

/** BadRequest javobidagi maydon va xabar. */
const badRequest = async (promise: Promise<unknown>) => {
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
 * BE-82 (16-qoida) — haqiqiy PostgreSQL va haqiqiy navbat servisi bilan: TC1 (SELECTED: C olmaydi, A oladi), TC2
 * (muddat o‘tdi — C oladi), TC3 (OWN — faqat sotuvchining operatori), TC4 (20 parallel so‘rov — takror bron 0), TC5
 * (boshqa sotuvchining operatori — 400), ALL o‘zgarmagan, nazoratchi o‘tkazishi va qizil ro‘yxat rejimdan qat’i nazar.
 *   TEST_DATABASE_URL=postgresql://.../marketplace_test npx jest lead-distribution.integration
 */
describeWithPostgres('BE-82 lid taqsimlash rejimlari (PostgreSQL)', () => {
  let testDb: LeadTestDb;
  let db: DataSource;
  let streamA: Stream; // sotuvchi 42
  let streamB: Stream; // sotuvchi 43
  const SELLER = '42';
  const OTHER_SELLER = '43';
  const [A, B, C, OWN_OP, OTHER_OWN] = ['41', '44', '45', '46', '47'];

  /** identity: operatorlar faol OPERATOR_LEAD, 48 — bloklangan, sotuvchilar AFFILIATE. */
  const users: Record<string, IdentityUserState> = {
    [A]: { role: Role.OPERATOR_LEAD, isActive: true },
    [B]: { role: Role.OPERATOR_LEAD, isActive: true },
    [C]: { role: Role.OPERATOR_LEAD, isActive: true },
    [OWN_OP]: { role: Role.OPERATOR_LEAD, isActive: true },
    [OTHER_OWN]: { role: Role.OPERATOR_LEAD, isActive: true },
    '48': { role: Role.OPERATOR_LEAD, isActive: true, isBlocked: true },
    '49': { role: Role.SUPERVISOR, isActive: true },
    [SELLER]: { role: Role.AFFILIATE, isActive: true },
    [OTHER_SELLER]: { role: Role.AFFILIATE, isActive: true },
  };
  for (let i = 0; i < 20; i++)
    users[String(200 + i)] = { role: Role.OPERATOR_LEAD, isActive: true };
  const identity = {
    user: jest.fn(async (id: string) => users[id] ?? null),
    activeOperatorIds: jest.fn(async () =>
      Object.entries(users)
        .filter(
          ([, u]) => u.role === Role.OPERATOR_LEAD && u.isBlocked !== true,
        )
        .map(([id]) => id),
    ),
  };
  const names = {
    lookup: jest.fn(
      async (ids: string[]) =>
        new Map(ids.map((id) => [id, { id, name: `Operator ${id}` }])),
    ),
  };
  const queue = () => new LeadQueueService(db, {} as never);
  const distribution = () =>
    new LeadDistributionService(db, identity as never, names as never);
  const supervisor = () =>
    new LeadSupervisorService(db, { list: jest.fn(async () => []) } as never);

  let phone = 0;
  const seed = async (stream: Stream | null, ageMinutes = 0) => {
    const lead = await db.getRepository(Lead).save(
      db.getRepository(Lead).create({
        source: stream ? LeadSource.LANDING : LeadSource.SITE,
        streamId: stream?.id ?? null,
        affiliateId: stream?.affiliateId ?? null,
        productId: '501',
        name: 'Aziza',
        phoneE164: `+99890700${String(1000 + ++phone)}`,
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.CENTER,
        salePrice: '189000',
        status: LeadStatus.NEW,
        nextAttemptAt: null,
        expiresAt: new Date(Date.now() + 3 * 24 * 60 * MINUTE),
      }),
    );
    if (ageMinutes)
      await db.query(
        `UPDATE lead.lead SET created_at = now() - make_interval(mins => $2) WHERE id = $1`,
        [lead.id, ageMinutes],
      );
    return lead;
  };
  const online = (...ops: string[]) =>
    Promise.all(
      ops.map((op) => queue().setState(op, OperatorWorkState.ONLINE)),
    );
  const take = (op: string) => queue().takeNext(op);
  const emptyFor = (op: string) =>
    expect(take(op)).rejects.toBeInstanceOf(NotFoundException);
  const setMode = (
    mode: Mode,
    operatorIds?: string[],
    stream = streamA,
    affiliateId = SELLER,
  ) =>
    distribution().setStream({
      affiliateId,
      streamId: stream.id,
      mode,
      operatorIds,
    });
  const own = (operatorId: string, affiliateId: string) =>
    distribution().setOwn({ operatorId, affiliateId, actorId: '1' });

  beforeAll(async () => {
    testDb = await openLeadTestDb(testDatabaseUrl!);
    db = testDb.db;
  });
  afterAll(async () => {
    await testDb?.close();
  });
  beforeEach(async () => {
    await truncateLead(db);
    // truncate sozlama qatorlarini ham o‘chiradi — migratsiyadagi boshlang‘ich qiymatlar qayta
    await db.query(
      `INSERT INTO lead.lead_distribution_setting (key, value)
       VALUES ('selected_fallback_minutes', 10), ('own_mode_enabled', 0)`,
    );
    [streamA, streamB] = await db.getRepository(Stream).save([
      {
        code: 'dstA01',
        affiliateId: SELLER,
        productId: '501',
        salePrice: '189000',
      },
      {
        code: 'dstB01',
        affiliateId: OTHER_SELLER,
        productId: '501',
        salePrice: '189000',
      },
    ]);
  });

  it('migratsiya: mavjud sahifa ALL, sozlamalar — 10 daqiqa va OWN o‘chiq', async () => {
    expect(streamA.distributionMode).toBe(Mode.ALL);
    expect(await distribution().getSettings()).toMatchObject({
      selectedFallbackMinutes: 10,
      ownModeEnabled: false,
      updatedBy: null,
    });
    expect(await distribution().getStream(SELLER, streamA.id)).toEqual({
      streamId: streamA.id,
      mode: Mode.ALL,
      operators: [],
      fallbackMinutes: 10,
      ownModeEnabled: false,
    });
  });

  it('3-mezon: ALL — hozirgidek (har operator, eng yangisi birinchi; sahifasiz lid ham)', async () => {
    const site = await seed(null, 2);
    const older = await seed(streamA, 1);
    const newest = await seed(streamB);
    await online(A, C);
    expect(await take(C)).toBe(newest.id);
    expect(await take(A)).toBe(older.id);
    expect(await take(C)).toBe(site.id);
  });

  it('TC1: SELECTED (A, B) → C «Keyingi lid» da bu lidni olmaydi, A oladi', async () => {
    const view = await setMode(Mode.SELECTED, [A, B]);
    expect(view).toMatchObject({
      mode: Mode.SELECTED,
      operators: [
        { id: A, name: `Operator ${A}`, own: false },
        { id: B, name: `Operator ${B}`, own: false },
      ],
    });
    const lead = await seed(streamA);
    const general = await seed(streamB, 1);
    await online(A, C);
    expect(await take(C)).toBe(general.id); // tanlanmagan sahifadagi lid
    await emptyFor(C);
    expect(await take(A)).toBe(lead.id);
    expect(
      (await db.getRepository(Lead).findOneByOrFail({ id: lead.id }))
        .operatorId,
    ).toBe(A);
  });

  it('TC2: A va B oflayn, muddat o‘tdi → C oladi (umumiy navbat); muddat sozlamadan', async () => {
    await setMode(Mode.SELECTED, [A, B]);
    const fresh = await seed(streamA, 5);
    const waited = await seed(streamA, 11);
    await online(C);
    expect(await take(C)).toBe(waited.id); // 10 daqiqa o‘tgan
    await emptyFor(C); // 5 daqiqalik — hali tanlanganlarniki
    // superadmin muddatni 3 daqiqaga tushirdi — darhol qo‘llanadi
    const set = await distribution().setSettings({
      selectedFallbackMinutes: 3,
      actorId: '1',
    });
    expect(set.before.selectedFallbackMinutes).toBe(10);
    expect(set.after).toMatchObject({
      selectedFallbackMinutes: 3,
      updatedBy: '1',
    });
    expect(await take(C)).toBe(fresh.id);
  });

  it('TC2: qayta qo‘ng‘iroq — muddat `next_attempt_at` dan; egasi (4-qoida) rejimdan qat’i nazar oladi', async () => {
    await setMode(Mode.SELECTED, [A]);
    const lead = await seed(streamA, 60);
    // C ning eski (mijoz aytgan) qayta qo‘ng‘irog‘i — C egasi
    await db.query(
      `UPDATE lead.lead SET status = 'CALLBACK', attempts = 1, operator_id = $2,
              next_attempt_at = now() - interval '1 minute' WHERE id = $1`,
      [lead.id, C],
    );
    await online(C, B);
    await emptyFor(B); // egasi emas, tanlanmagan, kutish 1 daqiqa
    expect(await take(C)).toBe(lead.id);
  });

  it('TC3: OWN (sozlamada yoqilgan) — faqat sotuvchining operatori oladi; o‘chirilsa — hamma', async () => {
    await badRequest(setMode(Mode.OWN)).then((e) =>
      expect(e).toMatchObject({ field: 'mode' }),
    );
    await distribution().setSettings({ ownModeEnabled: true, actorId: '1' });
    expect(await badRequest(setMode(Mode.OWN))).toMatchObject({
      field: 'mode',
      message: expect.stringContaining('o‘z operatori kerak'),
    });
    await own(OWN_OP, SELLER);
    expect(await setMode(Mode.OWN)).toMatchObject({
      mode: Mode.OWN,
      operators: [],
    });
    const lead = await seed(streamA, 5); // muddat (10 daqiqa) hali o‘tmagan
    const other = await seed(streamB, 1);
    await online(A, C, OWN_OP);
    expect(await take(C)).toBe(other.id);
    await emptyFor(C);
    await emptyFor(A);
    expect(await take(OWN_OP)).toBe(lead.id);

    // sotuvchining o‘z operatori boshqa sotuvchi lidini olmaydi (sahifasiz lidni ham)
    await seed(streamB);
    await seed(null);
    await emptyFor(OWN_OP);

    // OWN o‘chirildi — OWN sahifa lidi yana hammaga (lid yo‘qolmaydi)
    const next = await seed(streamA);
    await distribution().setSettings({ ownModeEnabled: false, actorId: '1' });
    expect(await take(C)).toBe(next.id); // eng yangisi (7-qoida tartibi)
  });

  it('OWN: o‘z operatorlari oflayn — muddat o‘tgach lid umumiy navbatga (yo‘qolmaydi)', async () => {
    await distribution().setSettings({ ownModeEnabled: true, actorId: '1' });
    await own(OWN_OP, SELLER);
    await setMode(Mode.OWN);
    const waiting = await seed(streamA, 3);
    const waited = await seed(streamA, 11);
    await online(C); // OWN_OP oflayn
    expect(await take(C)).toBe(waited.id);
    await emptyFor(C);
    expect(waiting.id).toBeDefined();
  });

  it('OWN o‘chiq (sukut): biriktirilgan operator oddiy platforma operatori — cheklov kuchga kirmaydi', async () => {
    await own(OWN_OP, SELLER);
    const site = await seed(null, 1);
    const other = await seed(streamB);
    await online(OWN_OP);
    expect(await take(OWN_OP)).toBe(other.id);
    expect(await take(OWN_OP)).toBe(site.id);
  });

  it('OWN: sotuvchida o‘z operatori qolmasa — lid hamma operatorga (yo‘qolmaydi)', async () => {
    await distribution().setSettings({ ownModeEnabled: true, actorId: '1' });
    await own(OWN_OP, SELLER);
    await setMode(Mode.OWN);
    const lead = await seed(streamA);
    await online(C);
    await emptyFor(C);
    await distribution().removeOwn(OWN_OP);
    expect(await take(C)).toBe(lead.id);
    await expect(distribution().removeOwn(OWN_OP)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('TC4: 20 parallel «Keyingi lid» → takror bron 0, tanlanmagan operator SELECTED lidni olmaydi', async () => {
    const selected = Array.from({ length: 10 }, (_, i) => String(200 + i));
    const others = Array.from({ length: 10 }, (_, i) => String(210 + i));
    await setMode(Mode.SELECTED, selected);
    const selectedLeads = new Set<string>();
    // umumiy lidlar eskiroq — tanlanganlar eng yangi (SELECTED) lidlarni oladi, qolganlar umumiyni (7-qoida tartibi)
    for (let i = 0; i < 6; i++) await seed(streamB, 1);
    for (let i = 0; i < 12; i++) selectedLeads.add((await seed(streamA)).id);
    await online(...selected, ...others);
    const results = await Promise.allSettled(
      [...selected, ...others].map((op) => take(op).then((id) => ({ op, id }))),
    );
    const taken = results
      .filter(
        (r): r is PromiseFulfilledResult<{ op: string; id: string }> =>
          r.status === 'fulfilled',
      )
      .map((r) => r.value);
    for (const r of results)
      if (r.status === 'rejected')
        expect(r.reason).toBeInstanceOf(NotFoundException);
    const ids = taken.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length); // takror bron 0
    expect(taken.length).toBe(16); // 10 tanlangan — SELECTED dan, 6 tasi — umumiy 6 liddan, 4 tasi — 404
    for (const t of taken)
      if (selectedLeads.has(t.id)) expect(selected).toContain(t.op);
    const [{ n }] = (await db.query(
      `SELECT count(*)::int AS n FROM lead.lead WHERE status = 'BOOKED'`,
    )) as Array<{ n: number }>;
    expect(n).toBe(16);
    expect(taken.filter((t) => selectedLeads.has(t.id))).toHaveLength(10);
  });

  it('TC5: boshqa sotuvchining operatorini tanlash → 400; faol bo‘lmagan operator → 400', async () => {
    await own(OTHER_OWN, OTHER_SELLER);
    expect(
      await badRequest(setMode(Mode.SELECTED, [A, OTHER_OWN])),
    ).toMatchObject({
      field: 'operatorIds',
      message: expect.stringContaining('boshqa sotuvchining operatori'),
    });
    for (const bad of ['48', '49', '999'])
      expect(await badRequest(setMode(Mode.SELECTED, [A, bad]))).toMatchObject({
        field: 'operatorIds',
        message: expect.stringContaining('faqat faol operator'),
      });
    expect(await badRequest(setMode(Mode.SELECTED, []))).toMatchObject({
      field: 'operatorIds',
    });
    expect(await badRequest(setMode(Mode.ALL, [A]))).toMatchObject({
      field: 'operatorIds',
    });
    expect(await badRequest(setMode('X' as Mode))).toMatchObject({
      field: 'mode',
    });
    // o‘zgarish saqlanmadi
    expect((await distribution().getStream(SELLER, streamA.id)).mode).toBe(
      Mode.ALL,
    );
    // boshqa sotuvchining sahifasi — 404
    await expect(
      setMode(Mode.ALL, undefined, streamB, SELLER),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      distribution().getStream(SELLER, streamB.id),
    ).rejects.toBeInstanceOf(NotFoundException);
    // o‘z operatori o‘z sotuvchisida tanlanadi
    expect(
      await setMode(Mode.SELECTED, [OTHER_OWN], streamB, OTHER_SELLER),
    ).toMatchObject({ operators: [{ id: OTHER_OWN, own: true }] });
  });

  it('tanlash ro‘yxati: boshqa sotuvchining o‘z operatori ko‘rinmaydi; o‘ziniki own=true', async () => {
    await own(OWN_OP, SELLER);
    await own(OTHER_OWN, OTHER_SELLER);
    const list = await distribution().operators(SELLER);
    const ids = list.map((o) => o.id);
    expect(ids).toEqual(expect.arrayContaining([A, B, C, OWN_OP]));
    expect(ids).not.toContain(OTHER_OWN);
    expect(ids).not.toContain('48');
    expect(list.find((o) => o.id === OWN_OP)).toMatchObject({ own: true });
    expect(list.find((o) => o.id === A)).toEqual({
      id: A,
      name: `Operator ${A}`,
      own: false,
    });
  });

  it('biriktirish: boshqa sotuvchiga biriktirilgan — 409; boshqa sotuvchilar tanlovidan chiqariladi', async () => {
    await setMode(Mode.SELECTED, [A, B], streamB, OTHER_SELLER);
    await own(A, SELLER);
    expect(
      (await distribution().getStream(OTHER_SELLER, streamB.id)).operators.map(
        (o) => o.id,
      ),
    ).toEqual([B]);
    await expect(own(A, OTHER_SELLER)).rejects.toMatchObject({ status: 409 });
    expect(await own(A, SELLER)).toMatchObject({
      operatorId: A,
      affiliateId: SELLER,
    });
    expect(await badRequest(own('49', SELLER))).toMatchObject({
      field: 'operatorId',
    });
    expect(await badRequest(own(C, A))).toMatchObject({ field: 'affiliateId' });
    expect(await distribution().listOwn(SELLER)).toEqual([
      expect.objectContaining({
        operatorId: A,
        affiliateId: SELLER,
        name: `Operator ${A}`,
      }),
    ]);
  });

  it('rejim ALL ga qaytsa tanlov tozalanadi; bron qilingan lid o‘z operatorida qoladi', async () => {
    await setMode(Mode.SELECTED, [A]);
    const lead = await seed(streamA);
    await online(A, C);
    expect(await take(A)).toBe(lead.id);
    const view = await setMode(Mode.ALL);
    expect(view).toMatchObject({ mode: Mode.ALL, operators: [] });
    expect(await db.query(`SELECT * FROM lead.stream_operator`)).toEqual([]);
    expect(
      (await db.getRepository(Lead).findOneByOrFail({ id: lead.id }))
        .operatorId,
    ).toBe(A);
  });

  it('nazoratchi o‘tkazishi va qizil ro‘yxat rejimdan qat’i nazar ishlaydi', async () => {
    await setMode(Mode.SELECTED, [A, B]);
    const lead = await seed(streamA, 15);
    await online(C);
    // qizil ro‘yxatda (10 daqiqadan ortiq kutgan yangi lid)
    const red = await supervisor().redList();
    expect(red.items.map((i) => i.leadId)).toContain(lead.id);
    // tanlanmagan C ga o‘tkazish mumkin
    const moved = await supervisor().transfer('9', lead.id, { operatorId: C });
    expect(moved).toMatchObject({ leadId: lead.id, toOperatorId: C });
    expect(
      (await db.getRepository(Lead).findOneByOrFail({ id: lead.id }))
        .operatorId,
    ).toBe(C);
  });

  it('sozlama: chegaradan tashqari muddat — 400, bo‘sh so‘rov — 400', async () => {
    for (const v of [0, 1441, 1.5])
      expect(
        await badRequest(
          distribution().setSettings({
            selectedFallbackMinutes: v,
            actorId: '1',
          }),
        ),
      ).toMatchObject({ field: 'selectedFallbackMinutes' });
    expect(
      await badRequest(distribution().setSettings({ actorId: '1' })),
    ).toMatchObject({
      field: 'selectedFallbackMinutes',
    });
  });
});
