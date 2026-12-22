import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  LeadRuleSettingKey as K,
  OperatorShiftStatus,
  OperatorWorkState,
} from '@app/common';
import {
  openLeadTestDb,
  truncateLead,
  type LeadTestDb,
} from '../test/lead-test-db';
import { OperatorStateLog } from './entities';
import { LeadAddressService } from './lead-address.service';
import { LeadQueueService } from './lead-queue.service';
import { LeadRuleSettingsService } from './lead-rule-settings.service';
import { fromTashkent } from './lead-schedule';
import { OperatorReleaseService } from './operator-release.service';
import { OperatorShiftService } from './operator-shift.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
/** Faqat `Date` soxtalanadi: pg drayveri taymerlari haqiqiy qoladi. */
const FAKE_DATE_ONLY: Parameters<typeof jest.useFakeTimers>[0] = {
  doNotFake: [
    'hrtime',
    'nextTick',
    'performance',
    'queueMicrotask',
    'setImmediate',
    'clearImmediate',
    'setInterval',
    'clearInterval',
    'setTimeout',
    'clearTimeout',
  ],
};
const S = OperatorWorkState;
const at = (hour: number, minute = 0, day = 23) =>
  fromTashkent(2026, 12, day, hour, minute);

/**
 * BE-88 (OPR-9) — haqiqiy PostgreSQL: holat o‘zgarishi jurnalga yoziladi (navbat servisi orqali), smena CRUD, hisobot:
 * TC1 (09:00 / 09:12, chegara 10 → 12 daqiqa), TC2 (15 + 20 → 35), doira (403), chegara sozlamasi (superadmin) smena
 * boshida amaldagisi bilan.
 *   TEST_DATABASE_URL=postgresql://.../marketplace_test npx jest operator-shift.integration --runInBand
 */
describeWithPostgres(
  'BE-88 smena jadvali va ish vaqti hisobi (PostgreSQL)',
  () => {
    let testDb: LeadTestDb;
    let db: DataSource;
    let settings: LeadRuleSettingsService;
    let shifts: OperatorShiftService;
    const queue = () =>
      new LeadQueueService(
        db,
        new LeadAddressService(db, { send: jest.fn() } as never),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        settings,
      );
    /** Operator holatini `when` paytida o‘zgartiradi (haqiqiy `setState` orqali). */
    const stateAt = async (
      operatorId: string,
      state: OperatorWorkState,
      when: Date,
    ) => {
      jest.setSystemTime(when);
      await queue().setState(operatorId, state);
    };
    const shift = (operatorId: string, date = '2026-12-23') =>
      shifts.create(
        '5',
        { operatorId, date, start: '09:00', end: '18:00' },
        null,
      );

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
      settings = new LeadRuleSettingsService(db);
      shifts = new OperatorShiftService(db, undefined, settings);
      jest.useFakeTimers(FAKE_DATE_ONLY);
      jest.setSystemTime(at(8));
    });
    afterEach(() => jest.useRealTimers());

    it('holat jurnali: faqat o‘zgarishda yoziladi (takror bosish — yo‘q); masofaviy ruxsat olinsa — OFFLINE', async () => {
      await stateAt('61', S.ONLINE, at(9, 12));
      await stateAt('61', S.ONLINE, at(9, 30));
      await stateAt('61', S.BREAK, at(11));
      jest.setSystemTime(at(12));
      await new OperatorReleaseService(db).release('61', '1');
      const rows = await db
        .getRepository(OperatorStateLog)
        .find({ where: { operatorId: '61' }, order: { changedAt: 'ASC' } });
      expect(rows.map((r) => [r.state, r.changedAt.getTime()])).toEqual([
        [S.ONLINE, at(9, 12).getTime()],
        [S.BREAK, at(11).getTime()],
        [S.OFFLINE, at(12).getTime()],
      ]);
    });

    it('TC1 va TC2: kechikish 12 daqiqa, tanaffus 15 + 20 = 35; vaqtida kelgan — kechikish yo‘q', async () => {
      await shift('61');
      await shift('62');
      await stateAt('61', S.ONLINE, at(9, 12));
      await stateAt('62', S.ONLINE, at(9, 5));
      await stateAt('61', S.BREAK, at(11));
      await stateAt('61', S.ONLINE, at(11, 15));
      await stateAt('61', S.BREAK, at(14));
      await stateAt('61', S.ONLINE, at(14, 20));
      await stateAt('61', S.OFFLINE, at(18, 5));
      jest.setSystemTime(at(20));

      const report = await shifts.report(
        { from: '2026-12-01', to: '2026-12-31' },
        null,
      );
      expect(report.lateThresholdMinutes).toBe(10);
      const [a, b] = report.operators;
      expect(a).toMatchObject({
        operatorId: '61',
        shifts: 1,
        lateCount: 1,
        lateMinutes: 12,
        absentCount: 0,
        breakCount: 2,
        breakMinutes: 35,
      });
      expect(a.items[0]).toMatchObject({
        date: '2026-12-23',
        start: '09:00',
        end: '18:00',
        status: OperatorShiftStatus.FINISHED,
        arrivedAt: at(9, 12).toISOString(),
        lateThresholdMinutes: 10,
        lateMinutes: 12,
        late: true,
      });
      expect(b).toMatchObject({
        operatorId: '62',
        lateCount: 0,
        lateMinutes: 0,
        breakMinutes: 0,
      });

      const csv = await shifts.csv(
        { from: '2026-12-23', to: '2026-12-23' },
        null,
      );
      expect(csv.content).toContain(
        '61;;2026-12-23;09:00;18:00;Tugagan;09:12;10;12;;2;35;',
      );
    });

    it('chegara — superadmin sozlamasi: smena boshida amaldagisi (eski smena o‘zgarmaydi)', async () => {
      await shift('61', '2026-12-23');
      await shift('61', '2026-12-24');
      await stateAt('61', S.ONLINE, at(9, 12));
      await stateAt('61', S.OFFLINE, at(18));
      jest.setSystemTime(at(20));
      await settings.set({
        key: K.LATE_THRESHOLD_MINUTES,
        value: 15,
        effectiveFrom: '2026-12-24',
        actorId: '1',
        comment: 'Ega qarori: chegara 15 daqiqa',
      });
      await stateAt('61', S.ONLINE, at(9, 12, 24));
      jest.setSystemTime(at(20, 0, 24));
      const [op] = (
        await shifts.report({ from: '2026-12-23', to: '2026-12-24' }, null)
      ).operators;
      expect(
        op.items.map((x) => [x.date, x.lateThresholdMinutes, x.lateMinutes]),
      ).toEqual([
        ['2026-12-23', 10, 12],
        ['2026-12-24', 15, 0],
      ]);
      expect(op).toMatchObject({ lateCount: 1, lateMinutes: 12 });
    });

    it('CRUD: bir kunda bitta (409), doiradan tashqari — 403, o‘zgartirish va o‘chirish', async () => {
      const created = await shift('61');
      expect(created).toMatchObject({
        operatorId: '61',
        start: '09:00',
        end: '18:00',
        createdBy: 'user:5',
      });
      await expect(shift('61')).rejects.toBeInstanceOf(ConflictException);
      await expect(
        shifts.create(
          '5',
          {
            operatorId: '61',
            date: '2026-12-25',
            start: '09:00',
            end: '18:00',
          },
          ['62'],
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        shifts.report(
          { from: '2026-12-01', to: '2026-12-31', operatorId: '61' },
          ['62'],
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        shifts.update('5', created.id, { start: '10:00' }, ['62']),
      ).rejects.toBeInstanceOf(ForbiddenException);

      const updated = await shifts.update(
        '7',
        created.id,
        { start: '22:00', end: '06:00' },
        ['61'],
      );
      expect(updated).toMatchObject({
        start: '22:00',
        end: '06:00',
        startsAt: at(22).toISOString(),
        endsAt: at(6, 0, 24).toISOString(),
        updatedBy: 'user:7',
      });
      // nazoratchi doirasi bo‘yicha ro‘yxat
      expect(
        await shifts.list({ from: '2026-12-01', to: '2026-12-31' }, ['62']),
      ).toEqual([]);
      expect(
        await shifts.list({ from: '2026-12-01', to: '2026-12-31' }, null),
      ).toHaveLength(1);

      await expect(shifts.remove(created.id, null)).resolves.toEqual({
        id: created.id,
        deleted: true,
        before: {
          operatorId: '61',
          date: '2026-12-23',
          start: '22:00',
          end: '06:00',
        },
      });
      await expect(shifts.remove(created.id, null)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('review: smenalar vaqti kesishmaydi (409); ketma-ket tungi smenada kechikish oldingi smenadan yashirilmaydi', async () => {
      await shifts.create(
        '5',
        { operatorId: '61', date: '2026-12-22', start: '22:00', end: '06:00' },
        null,
      );
      // 23-kun 02:00–10:00 — 22-kungi tungi smena bilan ustma-ust
      await expect(
        shifts.create(
          '5',
          {
            operatorId: '61',
            date: '2026-12-23',
            start: '02:00',
            end: '10:00',
          },
          null,
        ),
      ).rejects.toThrow(ConflictException);
      const next = await shifts.create(
        '5',
        { operatorId: '61', date: '2026-12-23', start: '22:00', end: '06:00' },
        null,
      );
      // o‘zgartirish ham tekshiriladi (o‘zini hisobga olmaydi)
      await expect(
        shifts.update('5', next.id, { start: '05:00', end: '12:00' }, null),
      ).rejects.toThrow(ConflictException);
      await expect(
        shifts.update('5', next.id, { start: '22:30', end: '06:00' }, null),
      ).resolves.toMatchObject({
        start: '22:30',
        before: {
          operatorId: '61',
          date: '2026-12-23',
          start: '22:00',
          end: '06:00',
        },
      });
      await shifts.update('5', next.id, { start: '22:00' }, null);

      await stateAt('61', S.ONLINE, at(22, 0, 22));
      await stateAt('61', S.OFFLINE, at(6));
      await stateAt('61', S.ONLINE, at(22, 45));
      jest.setSystemTime(at(7, 0, 24));
      // davr faqat 23-kun: 22-kungi smena oyna boshini beradi, lekin hisobotga kirmaydi
      const [op] = (
        await shifts.report({ from: '2026-12-23', to: '2026-12-23' }, null)
      ).operators;
      expect(op.items).toHaveLength(1);
      expect(op.items[0]).toMatchObject({
        arrivedAt: at(22, 45).toISOString(),
        late: true,
        lateMinutes: 45,
      });
    });

    it('review: parallel holat o‘zgarishi va masofaviy ruxsat — jurnalning oxirgi holati joriy holat bilan bir xil', async () => {
      jest.useRealTimers();
      for (let i = 0; i < 10; i++) {
        await queue().setState('63', S.BREAK);
        await Promise.all([
          queue().setState('63', S.ONLINE),
          new OperatorReleaseService(db).release('63', '1'),
          queue().setState('63', S.BREAK),
        ]);
        const [{ state }] = await db.query(
          `SELECT state FROM lead.operator_state WHERE operator_id = 63`,
        );
        const [last] = await db.query(
          `SELECT state FROM lead.operator_state_log WHERE operator_id = 63 ORDER BY changed_at DESC, id DESC LIMIT 1`,
        );
        expect(last.state).toBe(state);
      }
      // birinchi holat bir vaqtda ikki so‘rovdan — 500 emas
      await expect(
        Promise.all([
          queue().setState('64', S.ONLINE),
          queue().setState('64', S.ONLINE),
        ]),
      ).resolves.toHaveLength(2);
    });

    it('davr: 62 kundan uzun yoki teskari — 400', async () => {
      await expect(
        shifts.report({ from: '2026-01-01', to: '2026-12-31' }, null),
      ).rejects.toThrow('62');
      await expect(
        shifts.list({ from: '2026-12-31', to: '2026-12-01' }, null),
      ).rejects.toThrow('from');
    });
  },
);
