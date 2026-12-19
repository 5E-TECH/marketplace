import { BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AdminSellerQuality } from '@app/common';
import { LeadTestDb, openLeadTestDb, truncateLead } from '../test/lead-test-db';
import { PlatformStatsService } from './platform-stats.service';
import { SellerSegmentService } from './seller-segment.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
const DAY = 24 * 3_600_000;

/**
 * BE-87 (ADM-7) — ommaviy xabar segmentining lid tomoni (PostgreSQL): faollik (oxirgi N kunda lid), kategoriya
 * offeriga sahifa, sifat holati (BE-55 bilan bir xil) va ularning kesishmasi.
 *
 *   71 — 2 kun oldin 50 lid, hammasi tasdiqlangan (faol 7 kunda, sifat OK), sahifa 501 da
 *   72 — 10 kun oldin 50 lid, 40 tasi yaroqsiz (7 kunda faol emas, 30 kunda faol, sifat LOW), sahifa 502 da
 *   73 — 30 soat oldin 1 lid (baholanmagan), 501 dagi sahifasi o‘chirilgan, 503 da sahifa
 *   74 — lid yo‘q, sahifa 502 da
 *   sotuvchisiz lid (sayt buyurtmasi) — hech kimga kirmaydi
 */
describeWithPostgres(
  'BE-87 ommaviy xabar segmenti — lid tomoni (PostgreSQL)',
  () => {
    let t: LeadTestDb;
    const db = (): DataSource => t.db;
    const finance = { send: jest.fn() };
    const service = () =>
      new SellerSegmentService(
        db(),
        new PlatformStatsService(db(), finance as never),
      );
    const now = new Date();
    const ago = (ms: number) => new Date(now.getTime() - ms);
    let streamSeq = 0;
    const mkStream = async (
      affiliateId: string | null,
      productId: string,
      deleted = false,
    ) =>
      (
        (await db().query(
          `INSERT INTO lead.stream (code, affiliate_id, product_id, sale_price, is_deleted)
         VALUES ($1, $2, $3, 189000, $4) RETURNING id::text AS id`,
          [
            `g${String(++streamSeq).padStart(5, '0')}`,
            affiliateId ?? '1',
            productId,
            deleted,
          ],
        )) as Array<{ id: string }>
      )[0].id;
    let phone = 0;
    /** `n` lid `at` da: dastlabki `invalid` tasi yaroqsiz, qolgani tasdiqlangan. */
    const leads = async (
      affiliateId: string | null,
      streamId: string | null,
      n: number,
      invalid: number,
      at: Date,
    ) => {
      await db().query(
        `INSERT INTO lead.lead (source, stream_id, affiliate_id, product_id, name, phone_e164, region_soato,
                              district_soato, address_line, where_deliver, sale_price, status, created_at,
                              confirmed_at, confirmed_by)
       SELECT CASE WHEN $1::bigint IS NULL THEN 'SITE' ELSE 'LANDING' END, $1, $2, 501, 'Aziza', '+99891' || lpad(($3 + g)::text, 7, '0'), '1726', '1726266',
              'Turkiston ko‘chasi, 27-uy', 'CENTER', 189000,
              CASE WHEN g <= $5 THEN 'INVALID' ELSE 'CONFIRMED' END, $6,
              CASE WHEN g > $5 THEN $6::timestamptz + INTERVAL '1 hour' END,
              CASE WHEN g > $5 THEN 41 END
         FROM generate_series(1, $4::int) g`,
        [streamId, affiliateId, 2_000_000 + phone, n, invalid, at],
      );
      phone += n;
    };

    beforeAll(async () => {
      t = await openLeadTestDb(testDatabaseUrl!);
      await truncateLead(db());
      const s71 = await mkStream('71', '501');
      const s72 = await mkStream('72', '502');
      await mkStream('73', '501', true);
      const s73 = await mkStream('73', '503');
      await mkStream('74', '502');
      await leads('71', s71, 50, 0, ago(2 * DAY));
      await leads('72', s72, 50, 40, ago(10 * DAY));
      await leads('73', s73, 1, 0, ago(30 * 3_600_000));
      await leads(null, null, 3, 0, ago(1 * DAY));
    }, 300_000); // lead sxemasi qulfini boshqa spec’lar ushlab turishi mumkin

    afterAll(async () => {
      await t?.close();
    });

    const segment = (input: unknown) => service().affiliates(input, now);

    it('TC1: «oxirgi 7 kunda lidi bor» — aynan shunday sotuvchilar; 30 kunda — kengroq', async () => {
      await expect(segment({ activeDays: 7 })).resolves.toEqual({
        include: ['71', '73'],
        exclude: [],
      });
      await expect(segment({ activeDays: 30 })).resolves.toEqual({
        include: ['71', '72', '73'],
        exclude: [],
      });
      // N×24 soat: 30 soat oldingi lid 1 kunga kirmaydi, 2 kunga kiradi
      await expect(segment({ activeDays: 1 })).resolves.toEqual({
        include: [],
        exclude: [],
      });
      await expect(segment({ activeDays: 2 })).resolves.toEqual({
        include: ['71', '73'],
        exclude: [],
      });
    });

    it('kategoriya: offerlariga o‘chirilmagan sahifasi borlar; bo‘sh kategoriya — hech kim', async () => {
      await expect(segment({ productIds: ['501'] })).resolves.toEqual({
        include: ['71'],
        exclude: [],
      });
      await expect(segment({ productIds: ['502', '503'] })).resolves.toEqual({
        include: ['72', '73', '74'],
        exclude: [],
      });
      await expect(segment({ productIds: [] })).resolves.toEqual({
        include: [],
        exclude: [],
      });
    });

    it('sifat: OK va LOW — shunday baholanganlar; NOT_RATED — baholanganlar chiqariladi (faoliyatsizlar ham kiradi)', async () => {
      await expect(
        segment({ quality: AdminSellerQuality.OK }),
      ).resolves.toEqual({ include: ['71'], exclude: [] });
      await expect(
        segment({ quality: AdminSellerQuality.LOW }),
      ).resolves.toEqual({ include: ['72'], exclude: [] });
      await expect(
        segment({ quality: AdminSellerQuality.NOT_RATED }),
      ).resolves.toEqual({ include: null, exclude: ['71', '72'] });
      expect(finance.send).not.toHaveBeenCalled(); // daromad so‘ralmaydi
    });

    it('shartlar VA bilan', async () => {
      await expect(
        segment({ activeDays: 7, quality: AdminSellerQuality.NOT_RATED }),
      ).resolves.toEqual({ include: ['73'], exclude: [] });
      await expect(
        segment({ activeDays: 30, productIds: ['502'] }),
      ).resolves.toEqual({ include: ['72'], exclude: [] });
      await expect(
        segment({
          productIds: ['501', '502'],
          quality: AdminSellerQuality.LOW,
        }),
      ).resolves.toEqual({ include: ['72'], exclude: [] });
      await expect(
        segment({ activeDays: 7, productIds: ['502'] }),
      ).resolves.toEqual({ include: [], exclude: [] });
    });

    it('shartsiz — lid tomonida cheklov yo‘q', async () => {
      await expect(segment({})).resolves.toEqual({
        include: null,
        exclude: [],
      });
      await expect(segment(undefined)).resolves.toEqual({
        include: null,
        exclude: [],
      });
    });

    it.each([
      [{ activeDays: 0 }],
      [{ activeDays: 91 }],
      [{ activeDays: '7 kun' }],
      [{ quality: 'GOOD' }],
      [{ productIds: '501' }],
      [{ productIds: ['x'] }],
      ['segment'],
    ])('noto‘g‘ri yuklama %j — 400', async (input) => {
      await expect(segment(input)).rejects.toBeInstanceOf(BadRequestException);
    });
  },
);
