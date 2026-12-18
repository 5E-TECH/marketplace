import { DataSource } from 'typeorm';
import {
  AdminSellerQuality,
  AdminSellerSanctionKind,
  AffiliateStreamStatus,
} from '@app/common';
import { LeadTestDb, openLeadTestDb, truncateLead } from '../test/lead-test-db';
import { AdminSellerService } from './admin-seller.service';
import { FraudService } from './fraud.service';
import { PlatformStatsService } from './platform-stats.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const { HOLD, WARNING } = AdminSellerSanctionKind;

/** BE-55 — sotuvchi jazolari (firibgarlik markazi choralaridan), sahifalar soni va sifat (PostgreSQL). */
describeWithPostgres(
  'BE-55 admin sotuvchilar: jazolar va sifat (PostgreSQL)',
  () => {
    let t: LeadTestDb;
    const db = (): DataSource => t.db;
    const finance = { send: jest.fn() };
    const sellers = () =>
      new AdminSellerService(
        db(),
        new PlatformStatsService(db(), finance as never),
      );
    const now = new Date();
    const ago = (ms: number) => new Date(now.getTime() - ms);
    /** fraud_action — faqat qo‘shiladi; tartib (id) yozilish tartibida. */
    const act = (
      action: string,
      affiliateId: string,
      at: Date,
      lead?: string,
    ) =>
      db().query(
        `INSERT INTO lead.fraud_action (action, target_type, target_id, affiliate_id, reason, actor_id, created_at)
       VALUES ($1, $2, $3, $4, 'sabab', 7, $5)`,
        [
          action,
          lead ? 'LEAD' : 'AFFILIATE',
          lead ?? affiliateId,
          affiliateId,
          at,
        ],
      );
    let streamSeq = 0;
    const mkStream = async (affiliateId: string) =>
      (
        (await db().query(
          `INSERT INTO lead.stream (code, affiliate_id, product_id, sale_price) VALUES ($1, $2, 501, 189000)
         RETURNING id::text AS id`,
          [`s${String(++streamSeq).padStart(5, '0')}`, affiliateId],
        )) as Array<{ id: string }>
      )[0].id;
    let phone = 0;
    /** `n` lid 2026-12-01 da: dastlabki `invalid` tasi yaroqsiz, keyingi `confirmed` tasi shu kuni tasdiqlangan. */
    const leads = async (
      affiliateId: string,
      n: number,
      invalid: number,
      confirmed: number,
    ) => {
      const streamId = await mkStream(affiliateId);
      await db().query(
        `INSERT INTO lead.lead (source, stream_id, affiliate_id, product_id, name, phone_e164, region_soato,
                              district_soato, address_line, where_deliver, sale_price, status, created_at,
                              confirmed_at, confirmed_by)
       SELECT 'LANDING', $1, $2, 501, 'Aziza', '+99890' || lpad(($3 + g)::text, 7, '0'), '1726', '1726266',
              'Turkiston ko‘chasi, 27-uy', 'CENTER', 189000,
              CASE WHEN g <= $5 THEN 'INVALID' WHEN g <= $5 + $6 THEN 'CONFIRMED' ELSE 'NEW' END,
              '2026-12-01T05:00:00Z',
              CASE WHEN g > $5 AND g <= $5 + $6 THEN '2026-12-01T07:00:00Z'::timestamptz END,
              CASE WHEN g > $5 AND g <= $5 + $6 THEN 41 END
         FROM generate_series(1, $4::int) g`,
        [streamId, affiliateId, 1_000_000 + phone, n, invalid, confirmed],
      );
      phone += n;
    };
    const summary = (affiliateIds: string[]) =>
      sellers().summary(
        { affiliateIds, from: '2026-12-01', to: '2026-12-01' },
        now,
      );

    beforeAll(async () => {
      t = await openLeadTestDb(testDatabaseUrl!);
    }, 300_000); // lead sxemasi qulfini boshqa spec’lar ushlab turishi mumkin

    afterAll(async () => {
      await t?.close();
    });

    beforeEach(async () => {
      await truncateLead(db());
      finance.send.mockClear();
    });

    it('HOLD — FraudService.activeHolds bilan bir xil (bir necha sotuvchi); HOLD > WARNING; 30 kun chegarasi', async () => {
      await act('HOLD_FEE', '42', ago(5 * DAY), '1001'); // faol
      await act('HOLD_FEE', '42', ago(4 * DAY), '1002');
      await act('RELEASE_FEE', '42', ago(3 * DAY), '1002'); // qo‘yib yuborilgan
      await act('HOLD_FEE', '42', ago(2 * DAY), '1003'); // faol
      await act('HOLD_FEE', '43', ago(9 * DAY), '1004');
      await act('BLOCK_AFFILIATE', '43', ago(8 * DAY)); // blok ushlashni bekor qiladi
      await act('HOLD_FEE', '43', ago(1 * DAY), '1005'); // blokdan keyingi — faol
      await act('HOLD_FEE', '44', ago(6 * DAY), '1006');
      await act('HOLD_FEE', '44', ago(1 * HOUR), '1006'); // takroriy — oxirgisi faol
      await act('WARN', '45', ago(10 * DAY));
      await act('HOLD_FEE', '45', ago(9 * DAY), '1007');
      await act('RELEASE_FEE', '45', ago(8 * DAY), '1007');
      await act('WARN', '46', ago(1 * DAY));
      await act('HOLD_FEE', '46', ago(7 * DAY), '1008');
      await act('WARN', '47', ago(30 * DAY + HOUR)); // 30 kundan eski
      await act('WARN', '48', ago(30 * DAY - HOUR));
      await act('WARN', '48', ago(40 * DAY));
      await act('HOLD_FEE', '49', ago(3 * DAY), '1009');
      await act('BLOCK_AFFILIATE', '49', ago(2 * DAY));

      const all = await sellers().sanctions({}, now);
      const fraud = new FraudService(db());
      for (const id of ['42', '43', '44', '45', '46', '47', '48', '49']) {
        const holds = await fraud.activeHolds(db().manager, {
          affiliateId: id,
        });
        expect([
          id,
          all.some((r) => r.affiliateId === id && r.kind === HOLD),
        ]).toEqual([id, holds.length > 0]);
      }
      const iso = (d: Date) => d.toISOString();
      expect(all).toEqual([
        { affiliateId: '42', kind: HOLD, since: iso(ago(5 * DAY)) },
        { affiliateId: '43', kind: HOLD, since: iso(ago(1 * DAY)) },
        { affiliateId: '44', kind: HOLD, since: iso(ago(1 * HOUR)) },
        { affiliateId: '45', kind: WARNING, since: iso(ago(10 * DAY)) },
        { affiliateId: '46', kind: HOLD, since: iso(ago(7 * DAY)) },
        { affiliateId: '48', kind: WARNING, since: iso(ago(30 * DAY - HOUR)) },
      ]);
      expect(
        (await sellers().sanctions({ kind: WARNING }, now)).map(
          (r) => r.affiliateId,
        ),
      ).toEqual(['45', '48']);
      expect(
        (
          await sellers().sanctions(
            { affiliateIds: ['47', '45', '42', '45'] },
            now,
          )
        ).map((r) => [r.affiliateId, r.kind]),
      ).toEqual([
        ['42', HOLD],
        ['45', WARNING],
      ]);
      expect(await sellers().sanctions({ affiliateIds: [] }, now)).toEqual([]);
      // SUMMARY ham shu jazo qoidasi bilan
      const [s46, s47] = await summary(['46', '47']);
      expect(s46.sanction).toEqual({ kind: HOLD, since: iso(ago(7 * DAY)) });
      expect(s47.sanction).toBeNull();
    });

    it('sifat chegaralari: 49/50 lid, yaroqli 59/60%, tasdiq 24/25%', async () => {
      await leads('61', 49, 0, 49);
      await leads('62', 50, 0, 50);
      await leads('63', 100, 41, 59);
      await leads('64', 100, 40, 60);
      await leads('65', 100, 0, 24);
      await leads('66', 100, 0, 25);
      const rows = await summary(['61', '62', '63', '64', '65', '66']);
      expect(
        rows.map((r) => [
          r.affiliateId,
          r.stats.leads,
          r.stats.validLeadRate,
          r.stats.approveRate,
          r.quality,
        ]),
      ).toEqual([
        ['61', 49, 100, 100, AdminSellerQuality.NOT_RATED],
        ['62', 50, 100, 100, AdminSellerQuality.OK],
        ['63', 100, 59, 100, AdminSellerQuality.LOW],
        ['64', 100, 60, 100, AdminSellerQuality.OK],
        ['65', 100, 100, 24, AdminSellerQuality.LOW],
        ['66', 100, 100, 25, AdminSellerQuality.OK],
      ]);
      expect(finance.send).not.toHaveBeenCalled(); // daromad so‘ralmaydi
    });

    it('SUMMARY: kiritma tartibi, sahifalar soni (o‘chirilmagan, to‘xtatilgan), firibgarlik bloki, nol qator', async () => {
      const a = await mkStream('42');
      await mkStream('42');
      const deleted = await mkStream('42');
      await db().query(`UPDATE lead.stream SET status = $2 WHERE id = $1`, [
        a,
        AffiliateStreamStatus.STOPPED,
      ]);
      await db().query(
        `UPDATE lead.stream SET is_deleted = true, status = 'STOPPED' WHERE id = $1`,
        [deleted],
      );
      await act('BLOCK_AFFILIATE', '42', ago(3 * DAY));
      await db().query(
        `INSERT INTO lead.fraud_action (action, target_type, target_id, affiliate_id, reason, actor_id, created_at)
       VALUES ('BLOCK_AFFILIATE', 'AFFILIATE', '42', 42, 'Uchinchi marta', 9, $1)`,
        [ago(1 * DAY)],
      );
      const rows = await summary(['99', '42']);
      expect(rows.map((r) => r.affiliateId)).toEqual(['99', '42']);
      expect(rows[0]).toEqual({
        affiliateId: '99',
        streams: 0,
        stoppedStreams: 0,
        sanction: null,
        fraudBlock: null,
        stats: expect.objectContaining({
          key: '99',
          leads: 0,
          clicks: 0,
          affiliateIncome: null,
          epc: null,
        }),
        quality: AdminSellerQuality.NOT_RATED,
      });
      expect(rows[1]).toMatchObject({
        streams: 2,
        stoppedStreams: 1,
        fraudBlock: {
          at: ago(1 * DAY).toISOString(),
          by: '9',
          reason: 'Uchinchi marta',
        },
      });
    });

    it('yuklama: SUMMARY 1..100 ID va sana, SANCTIONS kind va ID lar — 400', async () => {
      const ids = (n: number) =>
        Array.from({ length: n }, (_, i) => String(i + 1));
      for (const bad of [
        { affiliateIds: [], from: '2026-12-01', to: '2026-12-01' },
        { affiliateIds: ids(101), from: '2026-12-01', to: '2026-12-01' },
        { from: '2026-12-01', to: '2026-12-01' },
        { affiliateIds: ['x'], from: '2026-12-01', to: '2026-12-01' },
        { affiliateIds: ['1'], from: '2026-13-01', to: '2026-12-01' },
      ])
        await expect(sellers().summary(bad)).rejects.toMatchObject({
          status: 400,
        });
      for (const bad of [
        { kind: 'BLOCKED' },
        { affiliateIds: '42' },
        { affiliateIds: ids(10_001) },
      ])
        await expect(sellers().sanctions(bad)).rejects.toMatchObject({
          status: 400,
        });
    });
  },
);
