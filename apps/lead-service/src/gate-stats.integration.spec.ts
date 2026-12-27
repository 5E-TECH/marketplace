import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import { CheckoutDeliveryDestination, LeadSource } from '@app/common';
import { LEAD_DB } from './database';
import { LEAD_ENTITIES, Lead, Stream } from './entities';
import { GateStatsService } from './gate-stats.service';
import { PlatformStatsService } from './platform-stats.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
const LEAD_SCHEMA_TEST_LOCK = 2_304_002;

/**
 * BE-123 darvozalar — haqiqiy PostgreSQL, BE-46 `platform` bilan birga (mock emas). Bugun 2026-12-22 (Toshkent).
 * - TC1/TC2: 4 hafta (23.11–20.12), har hafta 310 sotuv/kun (2 170 yetkazilgan), rad 887 (sotilish 71%), yaroqli lid
 *   6 646 (tasdiq 46%); TC2 da 3-hafta yaroqli lid 6 948 (tasdiq 44%).
 * - sotuvchilar: 42 va 43 — oqim 2026-08-01 (4 haftadan oshgan), 44 — 2026-12-01 (hali 4 hafta emas); lid faqat 42 da.
 * - takroriy xarid (12–18.10 haftasi): X avval (06.10) olgan, yana oldi; Y avval rad etgan, endi oldi; Z shu haftada ikki
 *   marta oldi → 4 tadan 2 tasi takroriy (50%).
 */
describeWithPostgres('BE-123 darvozalar kuzatuvi (PostgreSQL)', () => {
  let db: DataSource;
  let schemaLock: Client | undefined;
  let template: Lead;
  let phone = 0;
  const svc = () => {
    const s = new GateStatsService(
      db,
      new PlatformStatsService(db, {
        send: jest.fn(() => of({ rows: [], total: 0 })),
      } as never),
    );
    jest
      .spyOn(s as never, 'today' as never)
      .mockReturnValue('2026-12-22' as never);
    return s;
  };

  /** `monday` haftasiga ommaviy lidlar: `valid` ta, ulardan `delivered` olgan va `refused` rad etgan (tasdiqlangan). */
  async function week(
    monday: string,
    valid: number,
    delivered: number,
    refused: number,
  ) {
    const cols = (
      (await db.query(
        `SELECT string_agg(quote_ident(column_name), ', ') AS c FROM information_schema.columns
          WHERE table_schema = 'lead' AND table_name = 'lead'
            AND column_name NOT IN ('id', 'phone_e164', 'created_at', 'status', 'confirmed_at', 'delivered_at', 'refused_at', 'is_deleted')`,
      )) as Array<{ c: string }>
    )[0].c;
    await db.query(
      `INSERT INTO lead.lead (${cols}, is_deleted, phone_e164, created_at, status, confirmed_at, delivered_at, refused_at)
       SELECT ${cols}, false, '+99891' || lpad((${phone} + g)::text, 7, '0'), at, 
              CASE WHEN g <= $3::int + $4::int THEN 'CONFIRMED' ELSE 'NEW' END,
              CASE WHEN g <= $3::int + $4::int THEN at + interval '1 hour' END,
              CASE WHEN g <= $3::int THEN at + interval '2 hours' END,
              CASE WHEN g > $3::int AND g <= $3::int + $4::int THEN at + interval '2 hours' END
         FROM lead.lead t,
              generate_series(1, $2::int) g,
              LATERAL (SELECT ($1::date + (g % 7))::timestamp AT TIME ZONE 'Asia/Tashkent' + interval '10 hours' AS at) x
        WHERE t.id = $5`,
      [monday, valid, delivered, refused, template.id],
    );
    phone += valid;
  }

  const lead = async (
    phoneE164: string,
    delivered?: string,
    refused?: string,
  ) => {
    const l = await db.getRepository(Lead).save(
      db.getRepository(Lead).create({
        ...template,
        id: undefined,
        phoneE164,
        status: 'CONFIRMED' as never,
        isDeleted: false,
      } as never),
    );
    await db.query(
      `UPDATE lead.lead SET created_at = coalesce($2::timestamptz, $3::timestamptz) - interval '1 day',
              delivered_at = $2::timestamptz, refused_at = $3::timestamptz WHERE id = $1`,
      [(l as unknown as Lead).id, delivered ?? null, refused ?? null],
    );
  };

  beforeAll(async () => {
    if (!new URL(testDatabaseUrl!).pathname.toLowerCase().includes('test'))
      throw new Error(
        'TEST_DATABASE_URL faqat nomida "test" bor alohida bazaga ishora qilishi kerak',
      );
    db = new DataSource({
      type: 'postgres',
      url: testDatabaseUrl,
      schema: 'lead',
      entities: LEAD_ENTITIES,
      migrations: LEAD_DB.migrations,
      synchronize: false,
      logging: false,
    });
    schemaLock = new Client({ connectionString: testDatabaseUrl });
    await schemaLock.connect();
    await schemaLock.query('SELECT pg_advisory_lock($1)', [
      LEAD_SCHEMA_TEST_LOCK,
    ]);
    await db.initialize();
    await db.query('DROP SCHEMA IF EXISTS lead CASCADE');
    await db.query('CREATE SCHEMA lead');
    await db.runMigrations();

    const streams = db.getRepository(Stream);
    const s42 = await streams.save({
      code: 'g42',
      affiliateId: '42',
      productId: '501',
      salePrice: '189000',
    });
    const s43 = await streams.save({
      code: 'g43',
      affiliateId: '43',
      productId: '501',
      salePrice: '189000',
    });
    const s44 = await streams.save({
      code: 'g44',
      affiliateId: '44',
      productId: '501',
      salePrice: '189000',
    });
    await db.query(
      `UPDATE lead.stream SET created_at = '2026-08-01T00:00:00Z' WHERE id = ANY($1::bigint[])`,
      [[s42.id, s43.id]],
    );
    await db.query(
      `UPDATE lead.stream SET created_at = '2026-12-01T00:00:00Z' WHERE id = $1`,
      [s44.id],
    );
    template = await db.getRepository(Lead).save(
      db.getRepository(Lead).create({
        source: LeadSource.LANDING,
        streamId: s42.id,
        affiliateId: '42',
        productId: '501',
        name: 'Aziza Karimova',
        phoneE164: '+998900000000',
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.CENTER,
        salePrice: '189000',
      }),
    );
    // shablon davrlarga kirmasin
    await db.query(
      `UPDATE lead.lead SET created_at = '2026-01-01T00:00:00Z', is_deleted = true WHERE id = $1`,
      [template.id],
    );
  }, 300_000);

  afterAll(async () => {
    if (db?.isInitialized) {
      await db.query('DROP SCHEMA IF EXISTS lead CASCADE');
      await db.destroy();
    }
    await schemaLock?.end();
  });

  it('TC1: 4 hafta 310 sotuv/kun, tasdiq 46%, sotilish 71% → A «4 hafta»; hissa — ma’lumot yo‘q', async () => {
    for (const monday of [
      '2026-11-23',
      '2026-11-30',
      '2026-12-07',
      '2026-12-14',
    ])
      await week(monday, 6646, 2170, 887);
    const r = await svc().gates({ weeks: 4 });
    expect(r.weeks[3]).toEqual({ from: '2026-12-14', to: '2026-12-20' });
    const a = r.gates.find((g) => g.gate === 'A')!;
    const by = Object.fromEntries(a.criteria.map((c) => [c.key, c]));
    expect(by.A_SALES_PER_DAY).toMatchObject({
      value: 310,
      consecutiveWeeks: 4,
    });
    expect(by.A_APPROVE_RATE).toMatchObject({ value: 46, consecutiveWeeks: 4 });
    expect(by.A_SALE_RATE).toMatchObject({ value: 71, consecutiveWeeks: 4 });
    // 42 faol, 43 faol emas, 44 hali 4 hafta emas → 1/2
    expect(by.A_ACTIVE_AFFILIATES).toMatchObject({
      value: 50,
      consecutiveWeeks: 4,
    });
    expect(by.A_CONTRIBUTION).toMatchObject({ value: null, status: 'NO_DATA' });
    expect(a.consecutiveWeeks).toBe(4);
    expect(a.passed).toBe(false); // EQ-21 gacha hissa yo‘q
    const b = r.gates.find((g) => g.gate === 'B')!;
    expect(Object.fromEntries(b.criteria.map((c) => [c.key, c.value]))).toEqual(
      {
        B_SALES_PER_DAY: 310,
        B_SALE_RATE: 71, // sotilish foizi (TZ 01:521)
        B_FIRST_CALL: null, // urinish yo‘q
        B_REPEAT_PURCHASE: 0, // telefonlar har xil
        B_OPERATING_PROFIT: null,
      },
    );
  }, 120_000);

  it('TC2: 3-haftada tasdiq 44% → ketma-ketlik 0 dan', async () => {
    // 3-hafta (07–13.12) ga 302 yaroqli lid qo‘shiladi: 3 057 / 6 948 = 44%
    await week('2026-12-07', 302, 0, 0);
    const a = (await svc().gates({ weeks: 4 })).gates.find(
      (g) => g.gate === 'A',
    )!;
    const approve = a.criteria.find((c) => c.key === 'A_APPROVE_RATE')!;
    expect(approve.history.map((h) => h.value)).toEqual([46, 46, 44, 46]);
    expect(approve.consecutiveWeeks).toBe(1);
    expect(a.consecutiveWeeks).toBe(1);
  }, 120_000);

  it('[taklif] takroriy xarid ulushi: avval olgan telefon raqami; rad etilgan avvalgi lid sanalmaydi', async () => {
    await lead('+998935550001', '2026-10-06T07:00:00Z'); // X — avvalgi xarid
    await lead('+998935550001', '2026-10-14T07:00:00Z'); // X — takroriy
    await lead('+998935550002', undefined, '2026-10-06T07:00:00Z'); // Y rad etgan
    await lead('+998935550002', '2026-10-14T07:00:00Z'); // Y — birinchi xarid
    await lead('+998935550003', '2026-10-13T07:00:00Z'); // Z
    await lead('+998935550003', '2026-10-16T07:00:00Z'); // Z — takroriy
    const r = await svc().gates({ weeks: 1, to: '2026-10-18' });
    expect(r.weeks).toEqual([{ from: '2026-10-12', to: '2026-10-18' }]);
    const b = r.gates.find((g) => g.gate === 'B')!;
    expect(b.criteria.find((c) => c.key === 'B_REPEAT_PURCHASE')).toMatchObject(
      { value: 50, status: 'MET' },
    );
    // sotuvchi 42 lidlari 11–15.10 da yaratilgan → 42 faol, 43 faol emas
    const a = r.gates.find((g) => g.gate === 'A')!;
    expect(a.criteria.find((c) => c.key === 'A_ACTIVE_AFFILIATES')!.value).toBe(
      50,
    );
  }, 120_000);
});
