import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CALL_REVIEW_WEEKLY_QUOTA,
  CallChannel,
  CallEndReason,
  CallReviewErrorCode,
  CallStatus,
  CheckoutDeliveryDestination,
  LEAD_EVENTS,
  LeadSource,
  LeadStatus,
  OutboxEvent,
  Role,
} from '@app/common';
import { LEAD_DB } from '../database';
import { Call, Lead, Stream } from '../entities';
import { LeadOutboxRelayService } from '../lead-outbox-relay.service';
import { LeadStatsService } from '../lead-stats.service';
import { CallReviewRating } from './call-review-rating';
import { CallReviewService } from './call-review.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** lead sxemasini qayta yaratadigan spec’lar ketma-ket (lead.integration.spec.ts dagi qulf). */
const LEAD_SCHEMA_TEST_LOCK = 2_304_002;
const HOUR = 3_600_000;
const OP_A = '41';
const OP_B = '42';
const SUPERVISOR = '7';
/** 2026-12-21 — dushanba; Toshkent haftasi 2026-12-20T19:00Z — 2026-12-27T19:00Z. */
const WEEK = '2026-12-21';
const MID_WEEK = new Date('2026-12-23T07:00:00Z'); // chorshanba 12:00 Toshkent
const NEXT_MONDAY = new Date('2026-12-27T19:15:00Z'); // dushanba 00:15 Toshkent
const CRITERIA = [
  { key: 'greeting', title: 'Salomlashish', weight: 20, maxScore: 5 },
  { key: 'script', title: 'Skript bo‘yicha', weight: 50, maxScore: 10 },
  { key: 'closing', title: 'Yakunlash', weight: 30, maxScore: 5 },
];
const full = (template = CRITERIA) =>
  template.map((c) => ({ key: c.key, score: c.maxScore }));

/**
 * BE-89 (TZ TEL-12): baholash varaqasi, baho, operator ruxsati, haftalik kvota va ogohlantirish, reyting —
 * haqiqiy PostgreSQL bilan.
 */
describeWithPostgres('BE-89 qo‘ng‘iroq sifatini baholash (PostgreSQL)', () => {
  let lock: Client | undefined;
  let db: DataSource;
  let svc: CallReviewService;
  let streamId: string;
  /** Hozirgi varaqa id si (beforeEach). */
  let tid: string;
  let seq = 0;

  const lead = async (operatorId: string) =>
    (
      await db.getRepository(Lead).save(
        db.getRepository(Lead).create({
          source: LeadSource.LANDING,
          streamId,
          affiliateId: '77',
          productId: '501',
          name: 'Aziza',
          phoneE164: `+99890${String(1_000_000 + ++seq).slice(-7)}`,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.CENTER,
          salePrice: '189000',
          status: LeadStatus.CONFIRMED,
          operatorId,
          expiresAt: new Date(Date.now() + 3 * 24 * HOUR),
          consentAt: new Date(),
          consentVersion: '1.0',
        }),
      )
    ).id;

  /** Qo‘ng‘iroq; sukut — suhbat bo‘lgan va yozuvi bor (baholanadi). */
  const call = async (
    operatorId: string,
    at: Date = MID_WEEK,
    extra: Partial<Call> = {},
  ) =>
    (
      await db.getRepository(Call).save(
        db.getRepository(Call).create({
          ref: randomUUID(),
          leadId: await lead(operatorId),
          operatorId,
          channel: CallChannel.OFFICE,
          customerPhoneHash: 'f'.repeat(64),
          status: CallStatus.ENDED,
          requestedAt: at,
          answeredAt: at,
          endedAt: at,
          endReason: CallEndReason.ANSWERED,
          durationSeconds: 60,
          recordingRef: `rec-${++seq}`,
          recordingReadyAt: at,
          ...extra,
        }),
      )
    ).id;

  const review = async (
    operatorId: string,
    now: Date = MID_WEEK,
    scores = full(),
  ) =>
    svc.create(
      {
        callId: await call(operatorId),
        actorId: SUPERVISOR,
        dto: { templateId: tid, scores },
      },
      now,
    );

  const outbox = () =>
    db.getRepository(OutboxEvent).find({
      where: { eventType: LEAD_EVENTS.CALL_REVIEW_QUOTA_SHORTFALL },
      order: { id: 'ASC' },
    });

  beforeAll(async () => {
    if (!new URL(url!).pathname.toLowerCase().includes('test'))
      throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
    lock = new Client({ connectionString: url });
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock($1)', [LEAD_SCHEMA_TEST_LOCK]);
    await lock.query('DROP SCHEMA IF EXISTS lead CASCADE');
    await lock.query('CREATE SCHEMA lead');
    db = await new DataSource({
      type: 'postgres',
      url,
      schema: 'lead',
      entities: LEAD_DB.entities as never,
      migrations: LEAD_DB.migrations as never,
      migrationsRun: true,
      synchronize: false,
      logging: false,
    }).initialize();
    svc = new CallReviewService(db);
  }, 300_000); // lead sxemasi qulfini boshqa spec’lar ushlab turishi mumkin

  beforeEach(async () => {
    await db.query(
      `TRUNCATE lead.call_review_quota_run, lead.call_review, lead.call_review_template, lead.call,
                lead.outbox_event, lead.lead_history, lead.lead, lead.stream RESTART IDENTITY CASCADE`,
    );
    streamId = (
      await db.getRepository(Stream).save({
        code: `v${String(++seq).padStart(5, '0')}`,
        affiliateId: '77',
        productId: '501',
        salePrice: '189000',
      })
    ).id;
    tid = (await svc.setTemplate({ criteria: CRITERIA }, '3')).id;
    // varaqa sinov haftalaridan oldin kiritilgan (kvota ogohlantirishi faqat varaqali haftaga)
    await db.query(
      `UPDATE lead.call_review_template SET created_at = '2026-01-01T00:00:00Z'`,
    );
  });

  afterAll(async () => {
    if (db?.isInitialized) {
      await db.query('DROP SCHEMA IF EXISTS lead CASCADE');
      await db.destroy();
    }
    await lock?.end();
  });

  describe('varaqa shabloni (admin kiritadi, versiyalanadi)', () => {
    it('yo‘q — 404 TEMPLATE_MISSING va baho 409; saqlash yangi versiya, eski baho eski versiya bilan qoladi', async () => {
      await db.query(
        `TRUNCATE lead.call_review, lead.call_review_template RESTART IDENTITY CASCADE`,
      );
      await expect(svc.template()).rejects.toMatchObject({
        status: 404,
        response: { errorCode: CallReviewErrorCode.TEMPLATE_MISSING },
      });
      await expect(review(OP_A)).rejects.toMatchObject({
        status: 409,
        response: { errorCode: CallReviewErrorCode.TEMPLATE_MISSING },
      });
      expect(await svc.templateVersions()).toEqual([]);

      const v1 = await svc.setTemplate({ criteria: CRITERIA }, '3');
      tid = v1.id;
      expect(v1).toMatchObject({
        version: 1,
        totalWeight: 100,
        current: true,
        createdBy: '3',
      });
      const old = await review(OP_A, MID_WEEK, [
        { key: 'greeting', score: 4 },
        { key: 'script', score: 7 },
        { key: 'closing', score: 5 },
      ]);
      expect(old).toMatchObject({ templateVersion: 1, total: 81 });

      const v2Criteria = [
        { key: 'greeting', title: 'Salomlashish', weight: 50, maxScore: 10 },
        { key: 'empathy', title: 'Mijozni tinglash', weight: 50, maxScore: 10 },
      ];
      const v2 = await svc.setTemplate({ criteria: v2Criteria }, '3');
      expect(v2).toMatchObject({ version: 2, totalWeight: 100 });
      expect((await svc.template()).id).toBe(v2.id);
      expect(
        (await svc.templateVersions()).map((t) => [t.version, t.current]),
      ).toEqual([
        [2, true],
        [1, false],
      ]);

      // eski baho o‘z varaqasi (v1) mezonlari va balli bilan
      const again = await svc.get({
        id: old.id,
        actor: { userId: SUPERVISOR, role: Role.SUPERVISOR },
      });
      expect(again.templateVersion).toBe(1);
      expect(again.total).toBe(81);
      expect(again.scores.map((s) => s.key)).toEqual([
        'greeting',
        'script',
        'closing',
      ]);

      // eski varaqa ochilgan nazoratchi — 409; yangisiga v1 ballari — 400
      const callId = await call(OP_A);
      await expect(
        svc.create({
          callId,
          actorId: SUPERVISOR,
          dto: { templateId: v1.id, scores: full() },
        }),
      ).rejects.toMatchObject({
        status: 409,
        response: { errorCode: CallReviewErrorCode.TEMPLATE_CHANGED },
      });
      await expect(
        svc.create({
          callId,
          actorId: SUPERVISOR,
          dto: { templateId: v2.id, scores: full() },
        }),
      ).rejects.toMatchObject({ status: 400 });
      const fresh = await svc.create({
        callId,
        actorId: SUPERVISOR,
        dto: { templateId: v2.id, scores: full(v2Criteria) },
      });
      expect(fresh).toMatchObject({ templateVersion: 2, total: 100 });
    });

    it('ikki admin bir vaqtda saqlasa — versiyalar ketma-ket (takror yo‘q)', async () => {
      const saved = await Promise.all(
        [1, 2, 3, 4].map(() => svc.setTemplate({ criteria: CRITERIA }, '3')),
      );
      expect(saved.map((t) => t.version).sort()).toEqual([2, 3, 4, 5]);
    });
  });

  describe('baho', () => {
    it('suhbatsiz, yozuvsiz yoki yozuvi o‘chgan qo‘ng‘iroq — 409; o‘z qo‘ng‘irog‘i — 403; yo‘q — 404; bir qo‘ng‘iroq — bitta baho', async () => {
      const notReviewable = async (extra: Partial<Call>) =>
        expect(
          svc.create({
            callId: await call(OP_A, MID_WEEK, extra),
            actorId: SUPERVISOR,
            dto: { templateId: tid, scores: full() },
          }),
        ).rejects.toMatchObject({
          status: 409,
          response: { errorCode: CallReviewErrorCode.NOT_REVIEWABLE },
        });
      await notReviewable({ endReason: CallEndReason.NO_ANSWER });
      await notReviewable({ recordingRef: null, recordingReadyAt: null });
      await notReviewable({ recordingExpiredAt: new Date() });
      // varaqa id si majburiy (eski varaqa bilan boshqa maxScore da hisoblanib ketmasin)
      await expect(
        svc.create({
          callId: await call(OP_A),
          actorId: SUPERVISOR,
          dto: { scores: full() } as never,
        }),
      ).rejects.toMatchObject({ status: 400 });

      await expect(
        svc.create({
          callId: await call(SUPERVISOR),
          actorId: SUPERVISOR,
          dto: { templateId: tid, scores: full() },
        }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        svc.create({
          callId: '999999',
          actorId: SUPERVISOR,
          dto: { templateId: tid, scores: full() },
        }),
      ).rejects.toMatchObject({ status: 404 });

      const callId = await call(OP_A);
      const first = await svc.create(
        {
          callId,
          actorId: SUPERVISOR,
          dto: {
            templateId: tid,
            scores: full(),
            comment: '  Yaxshi suhbat  ',
          },
        },
        MID_WEEK,
      );
      expect(first).toMatchObject({
        callId,
        operatorId: OP_A,
        reviewerId: SUPERVISOR,
        total: 100,
        comment: 'Yaxshi suhbat',
        weekStart: WEEK,
        createdAt: MID_WEEK.toISOString(),
        callAt: MID_WEEK.toISOString(),
      });
      // ikki nazoratchi bir vaqtda — bittasi o‘tadi, ikkinchisi 409
      const results = await Promise.allSettled(
        ['7', '8'].map((actorId) =>
          svc.create({
            callId,
            actorId,
            dto: { templateId: tid, scores: full() },
          }),
        ),
      );
      expect(results.every((r) => r.status === 'rejected')).toBe(true);
      const other = await call(OP_B);
      const race = await Promise.allSettled(
        ['7', '8'].map((actorId) =>
          svc.create({
            callId: other,
            actorId,
            dto: { templateId: tid, scores: full() },
          }),
        ),
      );
      expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(race.find((r) => r.status === 'rejected')).toMatchObject({
        reason: {
          status: 409,
          response: { errorCode: CallReviewErrorCode.EXISTS },
        },
      });
    });
  });

  describe('TC3: operator faqat o‘z baholarini ko‘radi', () => {
    it('boshqa operator bahosi — 403; o‘ziniki — ochiladi; nazoratchi va admin — hammasi; ro‘yxat egasi bilan cheklanadi', async () => {
      const mine = await review(OP_A);
      const foreign = await review(OP_B);

      await expect(
        svc.get({
          id: foreign.id,
          actor: { userId: OP_A, role: Role.OPERATOR_LEAD },
        }),
      ).rejects.toMatchObject({ status: 403 });
      expect(
        (
          await svc.get({
            id: mine.id,
            actor: { userId: OP_A, role: Role.OPERATOR_LEAD },
          })
        ).id,
      ).toBe(mine.id);
      for (const role of [Role.SUPERVISOR, Role.ADMIN, Role.SUPERADMIN])
        expect(
          (await svc.get({ id: foreign.id, actor: { userId: '3', role } })).id,
        ).toBe(foreign.id);
      await expect(
        svc.get({ id: foreign.id, actor: { userId: '', role: '' } }),
      ).rejects.toMatchObject({ status: 403 });
      // operatorga yo‘q baho ham 403 (boshqa baholar borligi bilinmaydi); nazoratchiga — 404
      await expect(
        svc.get({
          id: '999999',
          actor: { userId: OP_A, role: Role.OPERATOR_LEAD },
        }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        svc.get({
          id: '999999',
          actor: { userId: SUPERVISOR, role: Role.SUPERVISOR },
        }),
      ).rejects.toMatchObject({ status: 404 });

      // operator yo‘li: filtrdagi boshqa operator e’tiborga olinmaydi
      const own = await svc.list({
        query: { operatorId: OP_B },
        ownerId: OP_A,
      });
      expect(own.items.map((r) => r.id)).toEqual([mine.id]);
      expect(own.total).toBe(1);
      const all = await svc.list({ query: {} });
      expect(all.total).toBe(2);
      expect(
        (await svc.list({ query: { operatorId: OP_B } })).items.map(
          (r) => r.id,
        ),
      ).toEqual([foreign.id]);
      expect((await svc.list({ query: { week: '2026-12-27' } })).total).toBe(2);
      expect((await svc.list({ query: { week: '2026-12-28' } })).total).toBe(0);
    });
  });

  describe('haftalik kvota (≥ 5 baho, Toshkent haftasi)', () => {
    it('TC1: 5 ta baho — kvota bajarildi; 4 ta — hali hafta ichida ogohlantirish yo‘q (qabul mezoni 1: ko‘rinadi)', async () => {
      for (let i = 0; i < 5; i++) await review(OP_A);
      for (let i = 0; i < 4; i++) await review(OP_B);
      await call(OP_B); // baholanmagan suhbat ham hisobda
      const quota = await svc.quota({}, MID_WEEK);
      expect(quota).toMatchObject({
        weekStart: WEEK,
        weekEnd: '2026-12-27',
        required: CALL_REVIEW_WEEKLY_QUOTA,
        closed: false,
        operatorsTotal: 2,
        operatorsDone: 1,
      });
      // avval bajarilmaganlar
      expect(quota.operators).toEqual([
        {
          operatorId: OP_B,
          reviews: 4,
          required: 5,
          done: false,
          missing: 1,
          averageScore: 100,
          answeredCalls: 5,
          warning: false,
        },
        {
          operatorId: OP_A,
          reviews: 5,
          required: 5,
          done: true,
          missing: 0,
          averageScore: 100,
          answeredCalls: 5,
          warning: false,
        },
      ]);
      expect(
        (await svc.quota({ week: '2026-12-25', operatorId: OP_A }, MID_WEEK))
          .operators,
      ).toHaveLength(1);
    });

    it('hafta chegarasi Toshkent bo‘yicha: yakshanba 23:59 dagi baho shu haftaga, dushanba 00:00 dagisi keyingisiga', async () => {
      const sunday = new Date('2026-12-27T18:59:00Z');
      const monday = new Date('2026-12-27T19:00:00Z');
      expect((await review(OP_A, sunday)).weekStart).toBe(WEEK);
      expect((await review(OP_A, monday)).weekStart).toBe('2026-12-28');
      expect(
        (await svc.quota({ week: WEEK }, NEXT_MONDAY)).operators[0].reviews,
      ).toBe(1);
      expect(
        (await svc.quota({ week: '2026-12-28' }, NEXT_MONDAY)).operators[0]
          .reviews,
      ).toBe(1);
    });

    it('TC2: 4 ta baho — hafta oxirida ogohlantirish (bir marta, outbox → notification)', async () => {
      for (let i = 0; i < 5; i++) await review(OP_A);
      for (let i = 0; i < 4; i++) await review(OP_B);
      // hafta hali tugamagan — hech narsa yozilmaydi (o‘tgan hafta bo‘sh)
      expect(await svc.runWeekly(MID_WEEK)).toEqual({
        weekStart: '2026-12-14',
        recorded: true,
        shortfall: 0,
      });
      expect(await outbox()).toHaveLength(0);

      expect(await svc.runWeekly(NEXT_MONDAY)).toEqual({
        weekStart: WEEK,
        recorded: true,
        shortfall: 1,
      });
      const [event] = await outbox();
      expect(event.payload).toEqual({
        eventId: `call-review-quota:${WEEK}`,
        weekStart: WEEK,
        weekEnd: '2026-12-27',
        required: 5,
        operators: [{ operatorId: OP_B, reviews: 4 }],
        at: NEXT_MONDAY.toISOString(),
      });
      // hafta yopilgach kvota ko‘rinishida ham ogohlantirish
      const closed = await svc.quota({ week: WEEK }, NEXT_MONDAY);
      expect(closed.closed).toBe(true);
      expect(closed.operators.map((o) => [o.operatorId, o.warning])).toEqual([
        [OP_B, true],
        [OP_A, false],
      ]);

      // qayta ishga tushsa (boshqa nusxa, keyingi soat) — ikkinchi hodisa yo‘q
      const later = new Date(NEXT_MONDAY.getTime() + HOUR);
      expect((await svc.runWeekly(later)).recorded).toBe(false);
      const parallel = await Promise.all([
        svc.runWeekly(later),
        svc.runWeekly(later),
      ]);
      expect(parallel.every((r) => !r.recorded)).toBe(true);
      expect(await outbox()).toHaveLength(1);

      // relay hodisani notification-service ga beradi
      const checkout = { emit: jest.fn(() => of(undefined)) };
      const notification = { emit: jest.fn(() => of(undefined)) };
      await new LeadOutboxRelayService(
        db.getRepository(OutboxEvent),
        checkout as never,
        notification as never,
        new ConfigService({ LEAD_OUTBOX_RELAY: 'on' }),
      ).relay();
      expect(notification.emit).toHaveBeenCalledWith(
        LEAD_EVENTS.CALL_REVIEW_QUOTA_SHORTFALL,
        expect.objectContaining({ eventId: `call-review-quota:${WEEK}` }),
      );
      expect(checkout.emit).not.toHaveBeenCalled();
    });

    it('hafta boshida varaqa bo‘lmagan (funksiya yoqilgan yoki varaqa hafta o‘rtasida kiritilgan) — belgi bor, ogohlantirish yo‘q', async () => {
      await db.query(
        `UPDATE lead.call_review_template SET created_at = '2026-12-22T05:00:00Z'`,
      );
      await call(OP_A); // suhbat bor, baho yo‘q — 0/5
      expect(await svc.runWeekly(NEXT_MONDAY)).toEqual({
        weekStart: WEEK,
        recorded: true,
        shortfall: 0,
      });
      expect(await outbox()).toHaveLength(0);
      // keyingi hafta (varaqa boshidan bor) — ogohlantirish bor
      await call(OP_A, new Date('2026-12-30T07:00:00Z'));
      expect(
        await svc.runWeekly(new Date('2027-01-03T19:15:00Z')),
      ).toMatchObject({
        weekStart: '2026-12-28',
        recorded: true,
        shortfall: 1,
      });
      expect(await outbox()).toHaveLength(1);
    });

    it('hamma operator kvotani bajargan hafta — belgi yoziladi, ogohlantirish yo‘q', async () => {
      for (let i = 0; i < 5; i++) await review(OP_A);
      expect(await svc.runWeekly(NEXT_MONDAY)).toEqual({
        weekStart: WEEK,
        recorded: true,
        shortfall: 0,
      });
      expect(await outbox()).toHaveLength(0);
    });
  });

  it('qabul mezoni 2: ball operator reytingiga qo‘shiladi (GET /operator/stats → qualityScore)', async () => {
    await review(OP_A, new Date(), full());
    await review(OP_A, new Date(), [
      { key: 'greeting', score: 4 },
      { key: 'script', score: 7 },
      { key: 'closing', score: 5 },
    ]);
    await review(OP_B, new Date(), full());
    const day = new Date(Date.now() + 5 * HOUR).toISOString().slice(0, 10);
    const stats = (operatorId: string, rating?: CallReviewRating) =>
      new LeadStatsService(db, {} as never, undefined, rating).operatorStats({
        operatorId,
        query: { from: day, to: day },
      });
    expect(await stats(OP_A, new CallReviewRating(db))).toMatchObject({
      qualityScore: 90.5, // (100 + 81) / 2
      qualityReviews: 2,
    });
    expect(await stats('43', new CallReviewRating(db))).toMatchObject({
      qualityScore: null,
      qualityReviews: 0,
    });
    // modulsiz yig‘ilgan servis (eski testlar) — sifat maydonlari yo‘q
    expect(await stats(OP_A)).not.toHaveProperty('qualityScore');
  });

  it('migratsiya: down (jadvallar o‘chadi) va qayta up', async () => {
    await review(OP_A);
    // BE-89 dan keyin bajarilgan migratsiyalar (bo‘lsa) ham orqaga — so‘ng BE-89 ning o‘zi
    const [{ later }] = (await db.query(
      `SELECT count(*)::int AS later FROM lead.migrations WHERE "timestamp" > 1800000010890`,
    )) as Array<{ later: number }>;
    for (let i = 0; i <= later; i++) await db.undoLastMigration();
    const tables = () =>
      db.query(
        `SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'lead' AND table_name LIKE 'call_review%' ORDER BY 1`,
      ) as Promise<Array<{ table_name: string }>>;
    expect(await tables()).toEqual([]);
    await db.runMigrations();
    expect((await tables()).map((t) => t.table_name)).toEqual([
      'call_review',
      'call_review_quota_run',
      'call_review_template',
    ]);
  });
});
