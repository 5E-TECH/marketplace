import { DataSource } from 'typeorm';
import {
  CheckoutDeliveryDestination,
  LeadRejectReason,
  LeadSource,
  LeadStatus,
} from '@app/common';
import {
  openLeadTestDb,
  truncateLead,
  type LeadTestDb,
} from '../test/lead-test-db';
import { Lead, Stream } from './entities';
import { WholesalerAnalyticsController } from './wholesaler-analytics.controller';
import { WholesalerAnalyticsService } from './wholesaler-analytics.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
const P = '501';
const P2 = '502';
const PERIOD = { from: '2027-01-04', to: '2027-01-17' };
/** Davr ichida (Toshkent 2027-01-06 15:00). */
const IN = new Date('2027-01-06T10:00:00.000Z');

/**
 * BE-99 (OPT-5) haqiqiy PostgreSQL da: optovik tahlili — operator rad sabablari (davrda kelgan, «Rad etildi» holatidagi
 * asosiy lidlar, lid mahsuloti bo‘yicha). Boshqa lead speclari bilan bitta qulf (`openLeadTestDb`).
 */
describeWithPostgres('BE-99: operator rad sabablari (PostgreSQL)', () => {
  let testDb: LeadTestDb;
  let db: DataSource;
  let service: WholesalerAnalyticsService;
  let streamId: string;
  let seq = 0;

  const lead = async (
    extra: Partial<Lead> = {},
    at: Date = IN,
  ): Promise<Lead> => {
    const row = await db.getRepository(Lead).save(
      db.getRepository(Lead).create({
        source: LeadSource.LANDING,
        streamId,
        affiliateId: '42',
        productId: P,
        name: 'Mijoz',
        phoneE164: `+99890${String(1000000 + ++seq)}`,
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.CENTER,
        salePrice: '189000',
        status: LeadStatus.NEW,
        ...extra,
      }),
    );
    await db.query(`UPDATE lead.lead SET created_at = $2 WHERE id = $1`, [
      row.id,
      at,
    ]);
    return row;
  };
  const rejected = (reason: LeadRejectReason, extra: Partial<Lead> = {}) => ({
    status: LeadStatus.REJECTED,
    rejectReason: reason,
    ...extra,
  });

  beforeAll(async () => {
    testDb = await openLeadTestDb(testDatabaseUrl!);
    db = testDb.db;
    service = new WholesalerAnalyticsService(db);
  }, 60_000);

  beforeEach(async () => {
    await truncateLead(db);
    seq = 0;
    const stream = await db.getRepository(Stream).save({
      code: 'be99',
      affiliateId: '42',
      productId: P,
      salePrice: '189000',
    });
    streamId = stream.id;
  });

  afterAll(async () => {
    await testDb?.close();
  });

  it('TC2: sabab bo‘yicha sonlar — doim 4 operator sababi; boshqa mahsulot, davr, holat, dublikat va o‘chirilgan kirmaydi', async () => {
    for (let i = 0; i < 3; i++)
      await lead(rejected(LeadRejectReason.TOO_EXPENSIVE));
    for (let i = 0; i < 2; i++)
      await lead(rejected(LeadRejectReason.NOT_NEEDED));
    await lead(rejected(LeadRejectReason.BOUGHT_ELSEWHERE));
    // ikkinchi mahsulot — alohida so‘ralsa yoki birga
    await lead(rejected(LeadRejectReason.OTHER, { productId: P2 }));
    // kirmaydi: boshqa optovik mahsuloti, davrdan tashqari (Toshkent chegarasi), rad emas, dublikatga qo‘shilgan,
    // o‘chirilgan
    await lead(rejected(LeadRejectReason.TOO_EXPENSIVE, { productId: '777' }));
    await lead(
      rejected(LeadRejectReason.TOO_EXPENSIVE),
      new Date('2027-01-03T18:59:59.999Z'),
    );
    await lead(
      rejected(LeadRejectReason.TOO_EXPENSIVE),
      new Date('2027-01-17T19:00:00.000Z'),
    );
    await lead({ status: LeadStatus.CONFIRMED });
    await lead({ status: LeadStatus.INVALID });
    const main = await lead(rejected(LeadRejectReason.NOT_NEEDED));
    await lead(
      rejected(LeadRejectReason.NOT_NEEDED, { mergedIntoId: main.id }),
    );
    await lead(rejected(LeadRejectReason.OTHER, { isDeleted: true }));
    // davr chegarasining ichki tomoni — kiradi
    await lead(
      rejected(LeadRejectReason.OTHER),
      new Date('2027-01-03T19:00:00.000Z'),
    );
    await lead(
      rejected(LeadRejectReason.OTHER),
      new Date('2027-01-17T18:59:59.999Z'),
    );

    await expect(
      service.rejectReasons({ productIds: [P], ...PERIOD }),
    ).resolves.toEqual({
      reasons: [
        { reason: 'TOO_EXPENSIVE', count: 3 },
        { reason: 'NOT_NEEDED', count: 3 },
        { reason: 'BOUGHT_ELSEWHERE', count: 1 },
        { reason: 'OTHER', count: 2 },
      ],
    });
    await expect(
      service.rejectReasons({ productIds: [P, P2], ...PERIOD }),
    ).resolves.toMatchObject({
      reasons: expect.arrayContaining([{ reason: 'OTHER', count: 3 }]),
    });
    await expect(
      service.rejectReasons({ productIds: ['999'], ...PERIOD }),
    ).resolves.toEqual({
      reasons: [
        { reason: 'TOO_EXPENSIVE', count: 0 },
        { reason: 'NOT_NEEDED', count: 0 },
        { reason: 'BOUGHT_ELSEWHERE', count: 0 },
        { reason: 'OTHER', count: 0 },
      ],
    });
  });

  it('qayta ochilgan lid endi rad emas — hozirgi holat bo‘yicha', async () => {
    const row = await lead(rejected(LeadRejectReason.TOO_EXPENSIVE));
    await db.query(
      `UPDATE lead.lead SET status = 'NEW', reject_reason = NULL WHERE id = $1`,
      [row.id],
    );
    const { reasons } = await service.rejectReasons({
      productIds: [P],
      ...PERIOD,
    });
    expect(reasons.every((r) => r.count === 0)).toBe(true);
  });

  it('noto‘g‘ri kirish — 400 details (RPC controller orqali), baza so‘ralmaydi', async () => {
    const controller = new WholesalerAnalyticsController(service);
    const query = jest.spyOn(db, 'query');
    for (const [input, field] of [
      [{ productIds: [], ...PERIOD }, 'productIds'],
      [{ productIds: ['x'], ...PERIOD }, 'productIds'],
      [{ productIds: [P], from: '2027-02-30', to: '2027-03-01' }, 'from'],
      [{ productIds: [P], from: '2026-01-01', to: '2027-01-17' }, 'to'],
    ] as Array<[Record<string, unknown>, string]>)
      await expect(
        controller.rejectReasons(input as never),
      ).rejects.toMatchObject({
        status: 400,
        response: { details: [{ field }] },
      });
    expect(query).not.toHaveBeenCalled();
    query.mockRestore();
  });

  it('rad etilgan lidlar mahsulot bo‘yicha qisman indeks bilan topiladi (butun lid jadvali ko‘rilmaydi)', async () => {
    // 200 mahsulotda 5000 ta rad etilgan lid — statistikasi bilan
    await db.query(
      `INSERT INTO lead.lead (source, stream_id, affiliate_id, product_id, name, phone_e164, region_soato,
                              district_soato, address_line, where_deliver, sale_price, status, reject_reason)
       SELECT 'LANDING', $1, 42, 1000 + (g % 200), 'Mijoz', '+99891' || lpad(g::text, 7, '0'), '1726', '1726266',
              'Manzil', 'CENTER', 189000, 'REJECTED', 'OTHER'
         FROM generate_series(1, 5000) g`,
      [streamId],
    );
    await db.query('ANALYZE lead.lead');
    const plan = (await db.query(
      `EXPLAIN SELECT l.reject_reason, count(*) FROM lead.lead l
        WHERE l.product_id = ANY($1::bigint[])
          AND l.status = 'REJECTED' AND l.merged_into_id IS NULL AND NOT l.is_deleted
          AND l.created_at >= $2 AND l.created_at < $3
        GROUP BY 1`,
      [['1001', '1002'], '2027-01-03T19:00:00Z', '2027-01-17T19:00:00Z'],
    )) as Array<{ 'QUERY PLAN': string }>;
    expect(plan.map((row) => row['QUERY PLAN']).join('\n')).toContain(
      'idx_lead_lead_rejected_product',
    );
  });
});
