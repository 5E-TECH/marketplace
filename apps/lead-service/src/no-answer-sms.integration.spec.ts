import { DataSource } from 'typeorm';
import {
  CheckoutDeliveryDestination,
  LEAD_EVENTS,
  LeadNoAnswerSmsEvent,
  LeadOutcome,
  LeadReviewReason,
  LeadRuleSettingKey as K,
  LeadSource,
  LeadStatus,
  OperatorWorkState,
  OutboxEvent,
} from '@app/common';
import {
  openLeadTestDb,
  truncateLead,
  type LeadTestDb,
} from '../test/lead-test-db';
import { Lead, LeadAttempt, LeadHistory, Stream } from './entities';
import { LeadAddressService } from './lead-address.service';
import { LeadQueueService } from './lead-queue.service';
import { LeadRuleSettingsService } from './lead-rule-settings.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

/**
 * BE-49 (TZ 5-bo‘lim 13-qoida) — haqiqiy PostgreSQL (hamma lead migratsiyasi): operator natijasi bilan ikkinchi
 * muvaffaqiyatsiz urinish («javob bermadi», «band», «o‘chiq») `lead.no-answer.sms` outbox hodisasini yozadi — bir
 * lidga bitta, sozlama `no_answer_sms` yoqilgan bo‘lsa. Yuborish, 09:00–21:00 oynasi va takror hodisa —
 * notification-service (`no-answer-sms.controller.spec.ts`).
 *   TEST_DATABASE_URL=postgresql://.../marketplace_test npx jest no-answer-sms.integration --runInBand
 */
describeWithPostgres(
  'BE-49 13-qoida: javob bermagan mijozga SMS (PostgreSQL)',
  () => {
    let testDb: LeadTestDb;
    let db: DataSource;
    let settings: LeadRuleSettingsService;
    let stream: Stream;
    let seq = 0;
    const relayed: number[] = [];

    const queue = () =>
      new LeadQueueService(
        db,
        {} as LeadAddressService,
        undefined,
        { trigger: () => relayed.push(Date.now()) } as never,
        undefined,
        undefined,
        undefined,
        settings,
      );
    const seed = (extra: Partial<Lead> = {}) =>
      db.getRepository(Lead).save(
        db.getRepository(Lead).create({
          source: LeadSource.LANDING,
          streamId: stream.id,
          affiliateId: '42',
          productId: '501',
          name: 'Aziza',
          phoneE164: `+99890${String(1_000_000 + ++seq).slice(-7)}`,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.CENTER,
          salePrice: '189000',
          nextAttemptAt: new Date(Date.now() - 60_000),
          expiresAt: new Date(Date.now() + 3 * 24 * 3600 * 1000),
          ...extra,
        }),
      );
    /** Lid shu operatorga bron qilingan (navbatdan olish o‘rniga — har urinish uchun). */
    const book = (leadId: string, operatorId = '41') =>
      db.query(
        `UPDATE lead.lead SET status = 'BOOKED', operator_id = $2,
              booked_until = now() + interval '10 minutes', booked_from_callback = false
        WHERE id = $1`,
        [leadId, operatorId],
      );
    const attempt = async (leadId: string, outcome: LeadOutcome) => {
      await book(leadId);
      return queue().submitResult('41', leadId, { outcome });
    };
    const smsEvents = async () =>
      (
        await db.getRepository(OutboxEvent).find({
          where: { eventType: LEAD_EVENTS.NO_ANSWER_SMS },
          order: { id: 'ASC' },
        })
      ).map((e) => e.payload as unknown as LeadNoAnswerSmsEvent);
    const setSms = (value: number) =>
      settings.set({
        key: K.NO_ANSWER_SMS,
        value,
        actorId: '1',
        comment: 'Sinov: 13-qoida SMS',
      });

    beforeAll(async () => {
      testDb = await openLeadTestDb(testDatabaseUrl!);
      db = testDb.db;
    });
    afterAll(async () => {
      await testDb?.close();
    });
    beforeEach(async () => {
      await truncateLead(db);
      await db.query(
        `DELETE FROM lead.lead_rule_setting WHERE changed_by IS NOT NULL`,
      );
      relayed.length = 0;
      settings = new LeadRuleSettingsService(db);
      stream = await db.getRepository(Stream).save({
        code: 'k7Qm2x',
        affiliateId: '42',
        productId: '501',
        salePrice: '189000',
      });
      await queue().setState('41', OperatorWorkState.ONLINE);
    });

    it('sozlama: `no_answer_sms` — 13-qoida, FLAG, sukutda 0 (o‘chiq)', async () => {
      const state = (await settings.list()).find(
        (s) => s.key === K.NO_ANSWER_SMS,
      );
      expect(state).toMatchObject({
        rule: 13,
        unit: 'FLAG',
        min: 0,
        max: 1,
        defaultValue: 0,
        value: 0,
        current: null,
      });
      expect((await settings.rulesAt()).noAnswerSms).toBe(false);
    });

    it('TC6 / qabul 5: sozlama o‘chiq (sukut) — 2-urinishdan keyin ham SMS yo‘q', async () => {
      const lead = await seed();
      await attempt(lead.id, LeadOutcome.NO_ANSWER);
      await attempt(lead.id, LeadOutcome.NO_ANSWER);
      expect(await smsEvents()).toEqual([]);
      expect(relayed).toEqual([]);
    });

    it('TC1, TC2 / qabul 1, 4: 1-urinish — yo‘q; 2-urinish — bitta hodisa darhol (relay); 3-urinish — yo‘q', async () => {
      await setSms(1);
      const lead = await seed();

      await attempt(lead.id, LeadOutcome.NO_ANSWER);
      expect(await smsEvents()).toEqual([]);

      const before = Date.now();
      const second = await attempt(lead.id, LeadOutcome.NO_ANSWER);
      // lid navbati 13-qoidadan o‘zgarmaydi (1-qoida zinapoyasi)
      expect(second.status).toBe(LeadStatus.CALLBACK);
      const events = await smsEvents();
      expect(events).toEqual([
        {
          eventId: expect.any(String),
          leadId: lead.id,
          phone: lead.phoneE164,
          at: expect.any(String),
        },
      ]);
      expect(new Date(events[0].at).getTime()).toBeGreaterThanOrEqual(
        before - 1000,
      );
      expect(relayed).toHaveLength(1); // commit dan keyin darhol relay (TC1: 1 daqiqada)
      const notes = (
        await db
          .getRepository(LeadHistory)
          .find({ where: { leadId: lead.id }, order: { id: 'ASC' } })
      ).map((h) => h.note);
      expect(notes[notes.length - 1]).toContain('SMS navbatga qo‘yildi');

      await attempt(lead.id, LeadOutcome.NO_ANSWER);
      expect(await smsEvents()).toHaveLength(1);
    });

    it('«band» va «telefon o‘chiq» ham muvaffaqiyatsiz urinish; aloqa bo‘lgan natija sanalmaydi', async () => {
      await setSms(1);
      const a = await seed();
      await attempt(a.id, LeadOutcome.BUSY);
      await attempt(a.id, LeadOutcome.PHONE_OFF);
      expect((await smsEvents()).map((e) => e.leadId)).toEqual([a.id]);

      // «O‘ylab ko‘radi» (aloqa bo‘ldi) + bitta «javob bermadi» — hali ikkinchi muvaffaqiyatsiz emas
      const b = await seed();
      await attempt(b.id, LeadOutcome.THINKING);
      await attempt(b.id, LeadOutcome.NO_ANSWER);
      expect((await smsEvents()).map((e) => e.leadId)).toEqual([a.id]);
    });

    it('bir lidga bitta: lid qayta ochilib urinishlar nolga tushgandan keyin ham yangi SMS yo‘q', async () => {
      await setSms(1);
      const lead = await seed();
      await attempt(lead.id, LeadOutcome.NO_ANSWER);
      await attempt(lead.id, LeadOutcome.NO_ANSWER);
      await db.query(`UPDATE lead.lead SET attempts = 0 WHERE id = $1`, [
        lead.id,
      ]);
      await attempt(lead.id, LeadOutcome.NO_ANSWER);
      await attempt(lead.id, LeadOutcome.NO_ANSWER);
      expect(await smsEvents()).toHaveLength(1);
    });

    it('2-urinish «Aloqa bo‘lmadi» bilan yopsa ham (max_attempts = 2) SMS ketadi', async () => {
      await setSms(1);
      await settings.set({
        key: K.MAX_ATTEMPTS,
        value: 2,
        actorId: '1',
        comment: 'Sinov',
      });
      const lead = await seed();
      await attempt(lead.id, LeadOutcome.NO_ANSWER);
      const r = await attempt(lead.id, LeadOutcome.NO_ANSWER);
      expect(r.status).toBe(LeadStatus.NO_CONTACT);
      expect(await smsEvents()).toHaveLength(1);
    });

    it('[taklif] sayt SMS tasdig‘idagi (confirm_mode = SMS) va tekshiruvdagi lidga yuborilmaydi', async () => {
      await setSms(1);
      const site = await seed({ source: LeadSource.SITE, confirmMode: 'SMS' });
      const review = await seed({ reviewReason: LeadReviewReason.IP_RATE });
      for (const lead of [site, review]) {
        await attempt(lead.id, LeadOutcome.NO_ANSWER);
        await attempt(lead.id, LeadOutcome.NO_ANSWER);
      }
      expect(await smsEvents()).toEqual([]);
      expect(
        await db
          .getRepository(LeadAttempt)
          .count({ where: { leadId: site.id } }),
      ).toBe(2);
    });
  },
);
