import { DataSource } from 'typeorm';
import {
  AdminSellerQuality,
  AffiliateQualityLowReason,
  FraudActionType,
  FraudIncidentStatus,
  FraudRule,
} from '@app/common';
import { adminStreamFixture } from '../test/admin-stream.fixture';
import { LeadTestDb, openLeadTestDb, truncateLead } from '../test/lead-test-db';
import { AdminSellerService } from './admin-seller.service';
import { AffiliateMeasuresService } from './affiliate-measures.service';
import { AffiliateQualityRatingService } from './affiliate-quality-rating.service';
import { DEFAULT_FRAUD_RULES, FraudRules } from './fraud-settings';
import { FraudSettingsService } from './fraud-settings.service';
import { FraudService } from './fraud.service';
import { tashkentDayStart } from './lead-schedule';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
const HOUR = 3_600_000;

/** BE-83 (SOT-8) — sotuvchi sifat reytingi: kunlik hisob, BE-35 hodisasi va sotuvchi API si (PostgreSQL). */
describeWithPostgres('BE-83 sotuvchi sifat reytingi (PostgreSQL)', () => {
  let t: LeadTestDb;
  const db = (): DataSource => t.db;
  const f = adminStreamFixture(db);
  const settingsOf = (patch: Partial<FraudRules>) =>
    ({
      rulesAt: () => Promise.resolve({ ...DEFAULT_FRAUD_RULES, ...patch }),
    }) as unknown as FraudSettingsService;
  const fraud = () => new FraudService(db());
  const rating = (patch: Partial<FraudRules> = {}) =>
    new AffiliateQualityRatingService(db(), fraud(), settingsOf(patch));
  const measures = () =>
    new AffiliateMeasuresService(
      db(),
      new AdminSellerService(db(), {} as never),
    );
  const day = AffiliateQualityRatingService.previousDay(new Date());
  const inDay = (d: string, hours = 3) =>
    new Date(tashkentDayStart(d).getTime() + hours * HOUR);
  let phone = 0;
  /** `n` lid (natijasi bor): dastlabki `invalid` tasi yaroqsiz, keyingi `confirmed` tasi tasdiqlangan, qolgani rad. */
  const leads = async (
    streamId: string,
    affiliateId: string,
    n: number,
    invalid: number,
    confirmed: number,
    at: Date,
    outcome: { delivered?: number; refused?: number } = {},
  ): Promise<void> => {
    await db().query(
      `INSERT INTO lead.lead (source, stream_id, affiliate_id, product_id, name, phone_e164, region_soato,
                              district_soato, address_line, where_deliver, sale_price, status, reject_reason,
                              attempts, expected_commission, created_at, delivered_at, refused_at)
       SELECT 'LANDING', $1, $2, 501, 'Aziza', '+99890' || lpad(($3 + g)::text, 7, '0'), '1726', '1726266',
              'Turkiston ko‘chasi, 27-uy', 'CENTER', 189000,
              CASE WHEN g <= $5 THEN 'INVALID' WHEN g <= $5 + $6 THEN 'CONFIRMED' ELSE 'REJECTED' END,
              CASE WHEN g > $5 + $6 THEN 'NOT_NEEDED' END, 1, 65000, $7,
              CASE WHEN g > $5 AND g <= $5 + $8 THEN $7::timestamptz + interval '1 hour' END,
              CASE WHEN g > $5 + $8 AND g <= $5 + $8 + $9 THEN $7::timestamptz + interval '1 hour' END
         FROM generate_series(1, $4::int) g`,
      [
        streamId,
        affiliateId,
        2_000_000 + phone,
        n,
        invalid,
        confirmed,
        at,
        outcome.delivered ?? 0,
        outcome.refused ?? 0,
      ],
    );
    phone += n;
  };
  const daily = () =>
    db().query(
      `SELECT affiliate_id::text AS "affiliateId", to_char(day, 'YYYY-MM-DD') AS day, leads, valid_leads AS "validLeads",
              quality, low_reasons AS "lowReasons", incident_id::text AS "incidentId"
         FROM lead.affiliate_quality_daily ORDER BY affiliate_id, day`,
    ) as Promise<
      Array<{
        affiliateId: string;
        day: string;
        leads: number;
        validLeads: number;
        quality: string;
        lowReasons: string[];
        incidentId: string | null;
      }>
    >;
  const incidents = () =>
    db().query(
      `SELECT id::text AS id, rule, subject_key AS "subjectKey", status, affiliate_id::text AS "affiliateId",
              stream_id AS "streamId", proposed_action AS "proposedAction", evidence
         FROM lead.fraud_incident ORDER BY id`,
    ) as Promise<
      Array<{
        id: string;
        rule: string;
        subjectKey: string;
        status: string;
        affiliateId: string;
        streamId: string | null;
        proposedAction: string;
        evidence: Record<string, unknown>;
      }>
    >;

  beforeAll(async () => {
    t = await openLeadTestDb(testDatabaseUrl!);
  }, 300_000);

  afterAll(async () => {
    await t?.close();
  });

  beforeEach(async () => {
    await truncateLead(db());
    await db().query('TRUNCATE lead.affiliate_quality_daily');
    f.reset();
  });

  it('TC1: 50 liddan 21 yaroqsiz → reyting «past», BE-35 hodisasi (QUALITY, sotuvchi), qator hodisaga bog‘langan', async () => {
    const s = await f.mkStream('k7Qm2x', '42');
    await leads(s.id, '42', 50, 21, 15, inDay(day));
    const res = await rating().rateDay(day);
    expect(res).toMatchObject({ day, rated: 1, low: 1, incidents: 1 });

    const [row] = await daily();
    const [incident] = await incidents();
    expect(row).toMatchObject({
      affiliateId: '42',
      day,
      leads: 50,
      validLeads: 29,
      quality: AdminSellerQuality.LOW,
      lowReasons: [AffiliateQualityLowReason.VALID],
      incidentId: incident.id,
    });
    expect(incident).toMatchObject({
      rule: FraudRule.QUALITY,
      subjectKey: 'affiliate:42',
      status: FraudIncidentStatus.OPEN,
      affiliateId: '42',
      streamId: null,
      proposedAction: FraudActionType.WARN,
    });
    expect(incident.evidence).toMatchObject({
      source: 'AFFILIATE_DAILY_RATING',
      day,
      leads: 50,
      valid: 29,
      validRate: 58,
    });
  });

  it('Qabul 2: chora — BE-35 qarori; sotuvchi API sida choralar BE-35 tarixi bilan bir xil, qayta hodisa ochilmaydi', async () => {
    const s = await f.mkStream('k7Qm2x', '42');
    await leads(s.id, '42', 60, 30, 10, inDay(day));
    await rating().rateDay(day);
    const [incident] = await incidents();
    await fraud().decide('7', incident.id, {
      action: FraudActionType.WARN,
      reason: 'Sifat past',
    });
    const [warn] = (await db().query(
      `SELECT id::text AS id, action, target_type AS "targetType", target_id AS "targetId", rule
         FROM lead.fraud_action WHERE action = 'WARN'`,
    )) as Array<Record<string, string>>;
    expect(warn).toMatchObject({
      targetType: 'AFFILIATE',
      targetId: '42',
      rule: FraudRule.QUALITY,
    });

    const q = await measures().quality({ affiliateId: '42' });
    expect(q.measures.map((m) => [m.id, m.action, m.reason])).toEqual([
      [warn.id, FraudActionType.WARN, 'Sifat past'],
    ]);
    expect(q.warnings.total).toBe(1);
    expect(q.rating).toMatchObject({
      day,
      leads: 60,
      validRate: 50,
      quality: AdminSellerQuality.LOW,
    });
    expect(JSON.stringify(q)).not.toMatch(/\+99890/); // mijoz raqami yo‘q

    // keyingi kun — o‘sha trafik, admin qaror qilgan: yangi hodisa yo‘q
    const next = AffiliateQualityRatingService.previousDay(
      tashkentDayStart(day, 2),
    );
    const res = await rating().rateDay(next);
    expect(res).toMatchObject({ rated: 1, low: 1, incidents: 0 });
    expect(await incidents()).toHaveLength(1);

    // davr yangilangandan keyin ham past — ogohlantirilgan sotuvchiga bloklash taklifi
    const later = AffiliateQualityRatingService.previousDay(
      tashkentDayStart(day, 10),
    );
    await leads(s.id, '42', 50, 25, 5, inDay(later));
    expect(await rating().rateDay(later)).toMatchObject({ incidents: 1 });
    const all = await incidents();
    expect(all).toHaveLength(2);
    expect(all[1]).toMatchObject({
      subjectKey: 'affiliate:42',
      status: FraudIncidentStatus.OPEN,
      proposedAction: FraudActionType.BLOCK_AFFILIATE,
    });
  });

  it('TC2: lid < 50 → «hisoblanmagan» (NOT_RATED), hodisa yo‘q; 50 dan yaxshi — OK', async () => {
    const a = await f.mkStream('aaa111', '42');
    const b = await f.mkStream('bbb222', '43');
    await leads(a.id, '42', 49, 40, 0, inDay(day));
    await leads(b.id, '43', 50, 5, 20, inDay(day));
    expect(await rating().rateDay(day)).toMatchObject({
      rated: 2,
      low: 0,
      notRated: 1,
      incidents: 0,
    });
    expect(
      (await daily()).map((r) => [r.affiliateId, r.quality, r.lowReasons]),
    ).toEqual([
      ['42', AdminSellerQuality.NOT_RATED, []],
      ['43', AdminSellerQuality.OK, []],
    ]);
    expect(await incidents()).toEqual([]);
    expect(
      (await measures().quality({ affiliateId: '42' })).rating,
    ).toMatchObject({ quality: AdminSellerQuality.NOT_RATED, leads: 49 });
  });

  it('TC3: sotuvchi faqat o‘z reytingi va tarixini oladi (boshqasiniki yo‘q)', async () => {
    const a = await f.mkStream('aaa111', '42');
    const b = await f.mkStream('bbb222', '43');
    await leads(a.id, '42', 50, 21, 15, inDay(day));
    await leads(b.id, '43', 70, 5, 30, inDay(day));
    await rating().rateDay(day);
    const mine = await measures().quality({ affiliateId: '43' });
    expect(mine.rating).toMatchObject({
      leads: 70,
      quality: AdminSellerQuality.OK,
    });
    expect(mine.ratingHistory).toHaveLength(1);
    expect(mine.measures).toEqual([]);
    const none = await measures().quality({ affiliateId: '44' });
    expect(none.rating).toBeNull();
    expect(none.ratingHistory).toEqual([]);
  });

  it('TC4: ikki nusxada jarayon — bir kun bir marta yoziladi, hodisa bitta', async () => {
    const s = await f.mkStream('k7Qm2x', '42');
    await leads(s.id, '42', 50, 21, 15, inDay(day));
    const runs = await Promise.all([
      rating().rateDay(day),
      rating().rateDay(day),
    ]);
    expect(runs.reduce((n, r) => n + r.rated, 0)).toBe(1);
    expect(runs.reduce((n, r) => n + r.incidents, 0)).toBe(1);
    expect(await rating().runDaily(tashkentDayStart(day, 1))).toMatchObject({
      day,
      rated: 0,
      incidents: 0,
    });
    expect(await daily()).toHaveLength(1);
    expect(await incidents()).toHaveLength(1);
  });

  it('Sotilish %: ko‘rinadi; chegara bo‘sh — ta’sir yo‘q, superadmin kiritsa — past (SALE)', async () => {
    const s = await f.mkStream('k7Qm2x', '42');
    // 60 lid, 10 yaroqsiz, 30 tasdiq: 5 yetkazildi, 15 rad → sotilish 25%
    await leads(s.id, '42', 60, 10, 30, inDay(day), {
      delivered: 5,
      refused: 15,
    });
    await rating().rateDay(day);
    const q = await measures().quality({ affiliateId: '42' });
    expect(q.rating).toMatchObject({
      delivered: 5,
      refused: 15,
      saleRate: 25,
      quality: AdminSellerQuality.OK,
      rules: { salePercent: null },
    });
    expect(q.rules.salePercent).toBeNull();

    await db().query('TRUNCATE lead.affiliate_quality_daily');
    expect(
      await rating({ qualityMinSalePercent: 30 }).rateDay(day),
    ).toMatchObject({ low: 1, incidents: 1 });
    expect((await daily())[0]).toMatchObject({
      quality: AdminSellerQuality.LOW,
      lowReasons: [AffiliateQualityLowReason.SALE],
    });
  });
});
