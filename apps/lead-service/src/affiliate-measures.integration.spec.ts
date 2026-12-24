import { DataSource } from 'typeorm';
import {
  AdminSellerQuality,
  AdminSellerSanctionKind,
  AffiliateStreamStatus,
  FraudActionType,
  LEAD_EVENTS,
  OutboxEvent,
} from '@app/common';
import { adminStreamFixture } from '../test/admin-stream.fixture';
import { LeadTestDb, openLeadTestDb, truncateLead } from '../test/lead-test-db';
import { AdminSellerService } from './admin-seller.service';
import { AffiliateMeasuresService } from './affiliate-measures.service';
import { FraudService } from './fraud.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** BE-66 — sotuvchining o‘z choralari: tarix, ushlangan haq, sahifalar sifati; faqat o‘z ma’lumoti (PostgreSQL). */
describeWithPostgres('BE-66 sotuvchi choralari (PostgreSQL)', () => {
  let t: LeadTestDb;
  const db = (): DataSource => t.db;
  const f = adminStreamFixture(db);
  const service = () =>
    new AffiliateMeasuresService(
      db(),
      new AdminSellerService(db(), {} as never),
    );
  const now = new Date();
  const ago = (ms: number) => new Date(now.getTime() - ms);
  /** fraud_action — faqat qo‘shiladi; tartib (id) yozilish tartibida. */
  const act = (
    action: string,
    affiliateId: string,
    at: Date,
    target: { type: string; id: string },
    reason = 'sabab',
  ) =>
    db().query(
      `INSERT INTO lead.fraud_action (action, target_type, target_id, affiliate_id, reason, actor_id, evidence, created_at)
       VALUES ($1, $2, $3, $4, $5, 7, '{"ichki":"dalil"}', $6)`,
      [action, target.type, target.id, affiliateId, reason, at],
    );
  let phone = 0;
  /** `n` lid (natijasi bor, urinish 1): dastlabki `invalid` tasi yaroqsiz, keyingi `confirmed` tasi tasdiqlangan. */
  const leads = async (
    streamId: string,
    affiliateId: string,
    n: number,
    invalid: number,
    confirmed: number,
    at: Date = ago(HOUR),
    commission: number | null = 65000,
  ): Promise<string[]> => {
    const rows = (await db().query(
      `INSERT INTO lead.lead (source, stream_id, affiliate_id, product_id, name, phone_e164, region_soato,
                              district_soato, address_line, where_deliver, sale_price, status, reject_reason,
                              attempts, expected_commission, created_at)
       SELECT 'LANDING', $1, $2, 501, 'Aziza', '+99890' || lpad(($3 + g)::text, 7, '0'), '1726', '1726266',
              'Turkiston ko‘chasi, 27-uy', 'CENTER', 189000,
              CASE WHEN g <= $5 THEN 'INVALID' WHEN g <= $5 + $6 THEN 'CONFIRMED' ELSE 'REJECTED' END,
              CASE WHEN g > $5 + $6 THEN 'NOT_NEEDED' END, 1,
              $8, $7
         FROM generate_series(1, $4::int) g
       RETURNING id::text AS id`,
      [
        streamId,
        affiliateId,
        1_000_000 + phone,
        n,
        invalid,
        confirmed,
        at,
        commission,
      ],
    )) as Array<{ id: string }>;
    phone += n;
    return rows.map((r) => r.id);
  };

  beforeAll(async () => {
    t = await openLeadTestDb(testDatabaseUrl!);
  }, 300_000); // lead sxemasi qulfini boshqa spec’lar ushlab turishi mumkin

  afterAll(async () => {
    await t?.close();
  });

  beforeEach(async () => {
    await truncateLead(db());
    f.reset();
  });

  it('TC8: tarix — faqat o‘z choralari, sotuvchiga ko‘rinadiganlari; dalil, admin va hodisa ID si yo‘q', async () => {
    const own = await f.mkStream('k7Qm2x', '42');
    const other = await f.mkStream('zz9900', '43');
    await f.fraudStop(own.id, 'Tasdiqlar soxta'); // firibgarlik qarori
    await f.resume(own.id, true); // admin qayta ochdi
    await f.stop(other.id, 'Aldovli reklama'); // boshqa sotuvchi
    // ichki choralar sotuvchiga ko‘rinmaydi
    await act('REVIEW_HOLD', '42', ago(HOUR), { type: 'LEAD', id: '77' });
    await act('BLACKLIST', '42', ago(HOUR), {
      type: 'PHONE',
      id: '+998901234567',
    });
    await act('DISMISS', '42', ago(HOUR), { type: 'STREAM', id: own.id });

    const mine = await service().history({ affiliateId: '42' });
    expect(mine).toMatchObject({ total: 2, page: 1, limit: 20, totalPages: 1 });
    expect(mine.items).toEqual([
      {
        id: expect.any(String),
        action: FraudActionType.RESUME_STREAM,
        streamId: own.id,
        streamCode: 'k7Qm2x',
        leadId: null,
        reason: 'Tuzatildi',
        createdAt: expect.any(Date),
      },
      {
        id: expect.any(String),
        action: FraudActionType.STOP_STREAM,
        streamId: own.id,
        streamCode: 'k7Qm2x',
        leadId: null,
        reason: 'Tasdiqlar soxta',
        createdAt: expect.any(Date),
      },
    ]);
    const theirs = await service().history({
      affiliateId: '43',
      query: { page: 1, limit: 5 },
    });
    expect(theirs.items.map((i) => [i.action, i.streamCode])).toEqual([
      [FraudActionType.STOP_STREAM, 'zz9900'],
    ]);
    // boshqa sotuvchi ID si bilan — begona choralar yo‘q
    expect((await service().history({ affiliateId: '44' })).total).toBe(0);

    // BE-66: chora hodisasida sahifa kodi (xabar matni uchun) — firibgarlik qarori va admin to‘xtatishi
    const events = await db()
      .getRepository(OutboxEvent)
      .find({
        where: { eventType: LEAD_EVENTS.FRAUD_MEASURE },
        order: { id: 'ASC' },
      });
    expect(events.map((e) => e.payload)).toEqual([
      expect.objectContaining({
        affiliateId: '42',
        streamCode: 'k7Qm2x',
        action: 'STOP_STREAM',
      }),
      expect.objectContaining({
        affiliateId: '43',
        streamCode: 'zz9900',
        action: 'STOP_STREAM',
      }),
    ]);
  });

  it('yuklama tekshiruvi: affiliateId majburiy bigint, limit 1..100', async () => {
    await expect(service().history({})).rejects.toMatchObject({ status: 400 });
    await expect(
      service().history({ affiliateId: '42 OR 1=1' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service().history({ affiliateId: '42', query: { limit: 101 } }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(service().overview({ affiliateId: -1 })).rejects.toMatchObject(
      { status: 400 },
    );
  });

  it('ushlangan haq va joriy jazo — FraudService.activeHolds bilan bir xil; boshqa sotuvchiniki kirmaydi', async () => {
    const own = await f.mkStream('k7Qm2x', '42');
    const other = await f.mkStream('zz9900', '43');
    const [l1, l2, l3] = await leads(own.id, '42', 3, 0, 3);
    await db().query(
      `UPDATE lead.lead SET expected_commission = 40000 WHERE id = $1`,
      [l3],
    );
    const [o1] = await leads(other.id, '43', 1, 0, 1);
    const lead = (id: string) => ({ type: 'LEAD', id });
    await act('HOLD_FEE', '42', ago(5 * DAY), lead(l1), 'O‘z raqami');
    await act('HOLD_FEE', '42', ago(4 * DAY), lead(l2));
    await act('RELEASE_FEE', '42', ago(3 * DAY), lead(l2)); // qo‘yib yuborilgan
    await act('HOLD_FEE', '42', ago(2 * DAY), lead(l3));
    await act('HOLD_FEE', '43', ago(DAY), lead(o1));

    const overview = await service().overview({ affiliateId: '42' }, now);
    const holds = await new FraudService(db()).activeHolds(db().manager, {
      affiliateId: '42',
    });
    expect(overview.heldFees.items.map((i) => i.leadId)).toEqual(holds);
    expect(overview.heldFees).toEqual({
      count: 2,
      amount: 105000,
      items: [
        {
          leadId: l1,
          streamCode: 'k7Qm2x',
          amount: 65000,
          since: ago(5 * DAY),
          reason: 'O‘z raqami',
        },
        {
          leadId: l3,
          streamCode: 'k7Qm2x',
          amount: 40000,
          since: ago(2 * DAY),
          reason: 'sabab',
        },
      ],
    });
    expect(overview.sanction).toEqual({
      kind: AdminSellerSanctionKind.HOLD,
      since: ago(5 * DAY).toISOString(),
    });
    // tarixda lid bo‘yicha choralar — lid raqami va sahifa kodi bilan
    expect(
      (await service().history({ affiliateId: '42' })).items.map((i) => [
        i.action,
        i.leadId,
        i.streamCode,
      ]),
    ).toEqual([
      [FraudActionType.HOLD_FEE, l3, 'k7Qm2x'],
      [FraudActionType.RELEASE_FEE, l2, 'k7Qm2x'],
      [FraudActionType.HOLD_FEE, l2, 'k7Qm2x'],
      [FraudActionType.HOLD_FEE, l1, 'k7Qm2x'],
    ]);

    // bloklashdan keyin ushlangan haq bekor qilinadi — ro‘yxat bo‘sh
    await act('BLOCK_AFFILIATE', '42', ago(HOUR), {
      type: 'AFFILIATE',
      id: '42',
    });
    const blocked = await service().overview({ affiliateId: '42' }, now);
    expect(blocked.heldFees).toEqual({ count: 0, amount: 0, items: [] });
    expect(blocked.sanction).toBeNull();
  });

  it('sahifalar sifati — detectQuality bilan bir xil ta’rif; kim to‘xtatgani, ogohlantirish vaqti', async () => {
    const bad = await f.mkStream('bad001', '42');
    const fresh = await f.mkStream('new001', '42');
    const good = await f.mkStream('good01', '42');
    const foreign = await f.mkStream('zz9900', '43');
    await leads(bad.id, '42', 50, 21, 10); // yaroqli 29/50 = 58%
    await leads(fresh.id, '42', 10, 0, 5); // 50 lidgacha — baholanmaydi
    await leads(good.id, '42', 60, 6, 30); // yaroqli 90%, tasdiq 30/54 = 56%
    await leads(good.id, '42', 40, 40, 0, ago(8 * DAY)); // davrdan tashqari
    await leads(foreign.id, '43', 50, 50, 0);
    await act('WARN', '42', ago(DAY), { type: 'STREAM', id: good.id });
    await f.stop(fresh.id); // admin to‘xtatdi

    const { streams, rules, sanction } = await service().overview(
      { affiliateId: '42' },
      now,
    );
    expect(rules).toEqual({
      windowDays: 7,
      minLeads: 50,
      validPercent: 60,
      confirmPercent: 25,
      salePercent: null, // BE-83: sotilish % chegarasi bo‘sh
    });
    expect(sanction).toEqual({
      kind: AdminSellerSanctionKind.WARNING,
      since: ago(DAY).toISOString(),
    });
    expect(streams.map((s) => s.code)).toEqual(['good01', 'new001', 'bad001']);
    const [goodRow, freshRow, badRow] = streams;
    expect(badRow).toEqual({
      streamId: bad.id,
      code: 'bad001',
      productId: '501',
      status: AffiliateStreamStatus.ACTIVE,
      stoppedBy: null,
      from: ago(7 * DAY),
      leads: 50,
      validLeads: 29,
      confirmed: 10,
      validRate: 58,
      confirmRate: 34,
      quality: AdminSellerQuality.LOW,
      warnedAt: null,
    });
    expect(freshRow).toMatchObject({
      status: AffiliateStreamStatus.STOPPED,
      stoppedBy: 'ADMIN',
      leads: 10,
      quality: AdminSellerQuality.NOT_RATED,
    });
    expect(goodRow).toMatchObject({
      leads: 60,
      validLeads: 54,
      validRate: 90,
      confirmRate: 56,
      quality: AdminSellerQuality.OK,
      warnedAt: ago(DAY),
    });

    // Firibgarlik qoidasi ham aynan shu sahifani past deb topadi (ta’rif bir xil)
    const fraud = new FraudService(db());
    expect(await fraud.detectQuality(now)).toBe(2); // bad001 (42) va zz9900 (43)
    const open = await fraud.list({ state: 'OPEN' });
    expect(open.items.map((i) => i.streamId).sort()).toEqual(
      [bad.id, foreign.id].sort(),
    );
  });
});
