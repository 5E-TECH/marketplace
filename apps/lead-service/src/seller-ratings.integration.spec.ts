import { DataSource } from 'typeorm';
import { LeadTestDb, openLeadTestDb } from '../test/lead-test-db';
import { AdminSellerService } from './admin-seller.service';
import { SellerRatingsService } from './seller-ratings.service';

const url = process.env.TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;
const NOW = new Date('2027-01-14T08:00:00Z');
const RULES = {
  windowDays: 7,
  minLeads: 50,
  validPercent: 60,
  confirmPercent: 25,
  salePercent: null,
};

/** BE-143 (FE-58 §3.1, TC1): admin uchun kun qatorlari — BE-83 jadvalidan, qayta hisoblanmaydi. */
describePostgres(
  'BE-143 sotuvchilar reytingi: lead-service (PostgreSQL)',
  () => {
    let t: LeadTestDb;
    let db: DataSource;
    let service: SellerRatingsService;

    const daily = (
      affiliateId: number,
      day: string,
      quality: string,
      validRate: number | null,
      extra: { incidentId?: number; leads?: number } = {},
    ) =>
      db.query(
        `INSERT INTO lead.affiliate_quality_daily
         (affiliate_id, day, window_from, window_to, leads, valid_leads, confirmed, delivered, refused,
          valid_rate, confirm_rate, sale_rate, quality, low_reasons, rules, incident_id, computed_at)
       VALUES ($1, $2::date, $2::date - 6, $2::date + 1, $3, 34, 11, 6, 3, $4, 32, 67, $5, $6, $7::jsonb, $8,
               $2::date + interval '1 day 40 minutes')`,
        [
          affiliateId,
          day,
          extra.leads ?? 64,
          validRate,
          quality,
          quality === 'LOW' ? ['VALID'] : [],
          JSON.stringify(RULES),
          extra.incidentId ?? null,
        ],
      );

    beforeAll(async () => {
      t = await openLeadTestDb(url!);
      db = t.db;
      service = new SellerRatingsService(
        db,
        new AdminSellerService(db, {} as never),
      );
      // 107: uch kun ketma-ket LOW (11 kun OK edi), 108: OK, 12-kunda qatori yo‘q; 109: hisoblanmagan
      await daily(107, '2027-01-10', 'OK', 70);
      await daily(107, '2027-01-11', 'LOW', 56);
      await daily(107, '2027-01-12', 'LOW', 55);
      await daily(107, '2027-01-13', 'LOW', 53, { incidentId: 41 });
      await daily(108, '2027-01-11', 'LOW', 40);
      await daily(108, '2027-01-13', 'OK', 80);
      await daily(109, '2027-01-13', 'NOT_RATED', null, { leads: 12 });
      await db.query(
        `INSERT INTO lead.fraud_action (action, target_type, target_id, affiliate_id, reason, actor_id, created_at)
       VALUES ('WARN', 'AFFILIATE', '107', 107, 'sabab', 7, $1)`,
        [new Date(NOW.getTime() - 2 * 86_400_000)],
      );
    }, 120_000);

    afterAll(async () => {
      await t?.close();
    });

    it('sukut — oxirgi hisoblangan kun; previous, lowDays, jazo, hodisa, chegaralar jadvaldan', async () => {
      const r = await service.day({}, NOW);
      expect(r).toMatchObject({
        day: '2027-01-13',
        latest: '2027-01-13',
        rules: RULES,
      });
      expect(r.computedAt).toBe('2027-01-14T00:40:00.000Z');
      const by = new Map(r.rows.map((x) => [x.affiliateId, x]));
      expect(by.get('107')).toMatchObject({
        quality: 'LOW',
        validRate: 53,
        lowReasons: ['VALID'],
        incidentId: '41',
        sanction: 'WARNING',
        lowDays: 3,
        previous: {
          validRate: 55,
          confirmRate: 32,
          saleRate: 67,
          quality: 'LOW',
        },
      });
      // 12-kun qatori yo‘q — previous null, LOW ketma-ketligi uziladi
      expect(by.get('108')).toMatchObject({
        quality: 'OK',
        lowDays: 0,
        previous: null,
        sanction: null,
      });
      expect(by.get('109')).toMatchObject({
        quality: 'NOT_RATED',
        validRate: null,
        leads: 12,
      });
    });

    it('o‘tgan kun va hali hisoblanmagan kun; kelajak va noto‘g‘ri kun — 400', async () => {
      const past = await service.day({ day: '2027-01-11' }, NOW);
      expect(past.rows.map((x) => [x.affiliateId, x.lowDays])).toEqual([
        ['107', 1],
        ['108', 1],
      ]);
      const today = await service.day({ day: '2027-01-14' }, NOW);
      expect(today).toMatchObject({
        day: '2027-01-14',
        latest: '2027-01-13',
        computedAt: null,
        rows: [],
      });
      expect(today.rules).toHaveProperty('windowDays');
      await expect(service.day({ day: '2027-01-15' }, NOW)).rejects.toThrow();
      await expect(service.day({ day: '13.01.2027' }, NOW)).rejects.toThrow();
    });
  },
);
