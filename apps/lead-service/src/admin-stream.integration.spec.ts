import { DataSource } from 'typeorm';
import {
  AdminStreamStopSource,
  AffiliateStreamStatus,
  FraudActionType,
  LandingPageState,
  LEAD_EVENTS,
  LeadErrorCode,
  OutboxEvent,
  StreamTemplate,
} from '@app/common';
import { adminStreamFixture } from '../test/admin-stream.fixture';
import { LeadTestDb, openLeadTestDb, truncateLead } from '../test/lead-test-db';
import { FraudService } from './fraud.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

/** BE-55 — admin sahifani to‘xtatadi va qayta ochadi (TC1, TC3), haqiqiy PostgreSQL. Faqat `lead` sxemasi. */
describeWithPostgres(
  'BE-55 sahifani to‘xtatish va qayta ochish (PostgreSQL)',
  () => {
    let t: LeadTestDb;
    const db = (): DataSource => t.db;
    const f = adminStreamFixture(db);
    const { identity, mkStream, row, actions, stop, resume, fraudStop } = f;
    const { landing, submit } = f;
    const measures = () =>
      db()
        .getRepository(OutboxEvent)
        .find({ where: { eventType: LEAD_EVENTS.FRAUD_MEASURE } });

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

    it('TC1: to‘xtatish — NOT_ACCEPTED, lid 409 LANDING_NOT_OPEN; chora va outbox; takror — 409', async () => {
      const s = await mkStream('k7Qm2x');
      await expect(submit('k7Qm2x')).resolves.toMatchObject({
        duplicate: false,
      });
      const res = await stop(s.id, '  Aldovli reklama  ');
      expect(res.before).toEqual({
        status: AffiliateStreamStatus.ACTIVE,
        stop: null,
      });
      expect(res.stream).toMatchObject({
        id: s.id,
        code: 'k7Qm2x',
        link: 'https://sahifa.test/k7Qm2x',
        affiliateName: 'Bobur Yusupov',
        productName: 'Simsiz quloqchinlar',
        template: StreamTemplate.STANDART,
        salePrice: 262000,
        status: AffiliateStreamStatus.STOPPED,
        stop: {
          source: AdminStreamStopSource.ADMIN,
          at: expect.any(Date),
          by: '7',
          byName: 'Akmal Sobirov',
          reason: 'Aldovli reklama',
        },
        leads: 1,
      });
      expect((await landing().getLanding('k7Qm2x')).state).toBe(
        LandingPageState.NOT_ACCEPTED,
      );
      await expect(submit('k7Qm2x')).rejects.toMatchObject({
        status: 409,
        response: { errorCode: LeadErrorCode.LANDING_NOT_OPEN },
      });
      expect(await actions()).toEqual([
        expect.objectContaining({
          incidentId: null,
          action: FraudActionType.STOP_STREAM,
          rule: null,
          targetType: 'STREAM',
          targetId: s.id,
          affiliateId: '42',
          reason: 'Aldovli reklama',
          actorId: '7',
          evidence: {
            source: 'ADMIN',
            before: { status: 'ACTIVE', stop: null },
          },
        }),
      ]);
      const [event] = await measures();
      expect(event).toMatchObject({
        aggregateType: 'fraud',
        aggregateId: s.id,
        payload: {
          incidentId: null,
          affiliateId: '42',
          streamId: s.id,
          action: 'STOP_STREAM',
          reason: 'Aldovli reklama',
        },
      });
      // Firibgarlik markazi choralari ro‘yxatida (BE-35 RPC): admin chorasi, hodisasiz
      const page = await new FraudService(db()).actions({
        affiliateId: '42',
        by: 'ADMIN',
      });
      expect(
        page.items.map((a) => [a.action, a.incidentId, a.actorId]),
      ).toEqual([[FraudActionType.STOP_STREAM, null, '7']]);
      await expect(stop(s.id)).rejects.toMatchObject({
        status: 409,
        response: { errorCode: LeadErrorCode.STREAM_ALREADY_STOPPED },
      });
      expect(await actions()).toHaveLength(1);
    });

    it('TC3: qayta ochish — OPEN, lid qabul qilinadi; chora RESUME_STREAM, outbox yo‘q; faol sahifa — 409', async () => {
      const s = await mkStream('k7Qm2x');
      await stop(s.id);
      const res = await resume(s.id);
      expect(res.before).toMatchObject({
        status: AffiliateStreamStatus.STOPPED,
        stop: {
          source: AdminStreamStopSource.ADMIN,
          by: '7',
          byName: 'Akmal Sobirov',
        },
      });
      expect(res.stream).toMatchObject({
        status: AffiliateStreamStatus.ACTIVE,
        stop: null,
      });
      expect(await row(s.id)).toMatchObject({
        adminStoppedAt: null,
        adminStoppedBy: null,
        adminStopReason: null,
      });
      expect((await landing().getLanding('k7Qm2x')).state).toBe(
        LandingPageState.OPEN,
      );
      await expect(submit('k7Qm2x')).resolves.toMatchObject({
        duplicate: false,
      });
      const [, resumed] = await actions();
      expect(resumed).toMatchObject({
        action: FraudActionType.RESUME_STREAM,
        incidentId: null,
        actorId: '7',
        reason: 'Tuzatildi',
        evidence: {
          source: 'ADMIN',
          cleared: { admin: true, fraud: false },
          fraudIncidentId: null,
          before: { status: 'STOPPED', stop: { source: 'ADMIN', by: '7' } },
        },
      });
      expect(await measures()).toHaveLength(1);
      expect(identity.isBlocked).toHaveBeenCalledWith('42');
      await expect(resume(s.id)).rejects.toMatchObject({
        status: 409,
        response: { errorCode: LeadErrorCode.STREAM_NOT_STOPPED },
      });
    });

    it('firibgarlik qarori bilan to‘xtagan sahifa: tasdiqsiz — 409, overrideFraud — ochiladi', async () => {
      const s = await mkStream('frd001');
      const incidentId = await fraudStop(s.id);
      await expect(resume(s.id)).rejects.toMatchObject({
        status: 409,
        response: { errorCode: LeadErrorCode.STREAM_FRAUD_STOPPED },
      });
      const res = await resume(s.id, true);
      expect(res.before.stop).toMatchObject({
        source: AdminStreamStopSource.FRAUD,
        at: expect.any(Date),
        by: '9',
        byName: 'Dilnoza Rahimova',
        reason: 'Tasdiqlar soxta',
      });
      expect(await row(s.id)).toMatchObject({
        status: AffiliateStreamStatus.ACTIVE,
        fraudStoppedAt: null,
      });
      expect((await actions()).at(-1)!.evidence).toMatchObject({
        cleared: { admin: false, fraud: true },
        fraudIncidentId: incidentId,
      });
    });

    it('admin firibgarlik to‘xtatgan sahifani ham belgilaydi: manba ADMIN, oldingisi FRAUD', async () => {
      const s = await mkStream('frd002');
      await fraudStop(s.id);
      const res = await stop(s.id, 'Qo‘shimcha tekshiruv');
      expect(res.before.stop?.source).toBe(AdminStreamStopSource.FRAUD);
      expect(res.stream.stop?.source).toBe(AdminStreamStopSource.ADMIN);
      await resume(s.id, true);
      expect((await actions()).at(-1)!.evidence).toMatchObject({
        cleared: { admin: true, fraud: true },
      });
    });

    it('bloklangan yoki o‘chirilgan sotuvchi — 409 AFFILIATE_BLOCKED; identity xatosi — 503, o‘zgarish yo‘q', async () => {
      const s = await mkStream('blk001');
      await stop(s.id);
      identity.isBlocked.mockResolvedValueOnce(true);
      await expect(resume(s.id)).rejects.toMatchObject({
        status: 409,
        response: { errorCode: LeadErrorCode.AFFILIATE_BLOCKED },
      });
      identity.isBlocked.mockRejectedValueOnce(new Error('timeout'));
      await expect(resume(s.id)).rejects.toMatchObject({
        status: 503,
        message: 'Identity vaqtincha javob bermadi',
      });
      expect(await row(s.id)).toMatchObject({
        status: AffiliateStreamStatus.STOPPED,
        adminStoppedBy: '7',
      });
      expect(await actions()).toHaveLength(1);
    });

    it('blokdan chiqarish admin to‘xtatgan sahifani ochmaydi; sotuvchi sozlamasi parallel to‘xtatishni yozib yubormaydi', async () => {
      const a = await mkStream('adm001');
      const b = await mkStream('blk002');
      await stop(a.id);
      await f
        .streams()
        .setAffiliateStreamsStatus('42', AffiliateStreamStatus.STOPPED);
      await f
        .streams()
        .setAffiliateStreamsStatus('42', AffiliateStreamStatus.ACTIVE);
      expect((await row(a.id)).status).toBe(AffiliateStreamStatus.STOPPED);
      expect((await row(b.id)).status).toBe(AffiliateStreamStatus.ACTIVE);

      // Poyga: sotuvchi sahifani o‘qigan, admin shu orada to‘xtatgan — sozlama holatni qayta yozmaydi
      f.catalog.get.mockImplementationOnce(async () => {
        await stop(b.id, 'Parallel to‘xtatish');
        return f.offers.get('501')!;
      });
      const updated = await f
        .streams()
        .update('42', b.id, { template: StreamTemplate.VIDEO } as never);
      expect(updated).toMatchObject({ status: AffiliateStreamStatus.STOPPED });
      expect(await row(b.id)).toMatchObject({
        status: AffiliateStreamStatus.STOPPED,
        template: StreamTemplate.VIDEO,
        adminStopReason: 'Parallel to‘xtatish',
      });
    });

    it('yo‘q yoki o‘chirilgan sahifa — 404; bo‘sh sabab — 400, bazaga tegmaydi', async () => {
      const s = await mkStream('del001');
      await db().query(
        `UPDATE lead.stream SET is_deleted = true WHERE id = $1`,
        [s.id],
      );
      for (const id of [s.id, '999999'])
        await expect(stop(id)).rejects.toMatchObject({
          status: 404,
          message: 'Sahifa topilmadi',
        });
      await expect(resume('999999')).rejects.toMatchObject({ status: 404 });
      await expect(stop(s.id, '   ')).rejects.toMatchObject({
        status: 400,
        response: { message: ['reason sabab majburiy'] },
      });
      expect(await actions()).toHaveLength(0);
    });
  },
);
