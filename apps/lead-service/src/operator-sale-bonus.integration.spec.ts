import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CheckoutDeliveryDestination,
  FraudActionType,
  FraudIncidentStatus,
  FraudRule,
  LeadConfirmedVia,
  LeadOrderStatus,
  LeadOutcome,
  LeadSource,
  LeadStatus,
  OperatorBonusCancelReason,
  OperatorBonusKind,
} from '@app/common';
import { orderEvent } from '../../finance-service/src/ledger/order-events.samples';
import {
  openLeadTestDb,
  truncateLead,
  type LeadTestDb,
} from '../test/lead-test-db';
import { FraudAction, Lead, LeadHistory, Stream } from './entities';
import { FraudService } from './fraud.service';
import { LeadAddressService } from './lead-address.service';
import { LeadOrderService } from './lead-order.service';
import { LeadQueueService } from './lead-queue.service';
import { LeadStatsService } from './lead-stats.service';
import { OperatorBonusEmploymentService } from './operator-bonus-employment.service';
import { OperatorBonusService } from './operator-bonus.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
const DAY = 24 * 3600_000;
const NAMES: Record<string, string> = {
  '1': 'Superadmin Shodiyor',
  '61': 'Dilnoza Karimova',
  '62': 'Aziz Rahimov',
};

/**
 * BE-51 (14-qoida) haqiqiy PostgreSQL da: sotuv bonusi tasdiqlagan operatorga (TC1), rad etilganda yo‘q (TC2),
 * qaytarilsa bekor va o‘tgan oy hisoboti o‘zgarmaydi (TC3), REVOKE_BONUS haqiqatan bekor qiladi va tarixda (TC4),
 * sozlama 5 000 × 3 yetkazilgan → oylik CSV da 15 000 (TC5), hisobot = statistika, migratsiya run → revert → run.
 * TC6 (OPERATOR → 403) — gateway `route-roles.spec.ts`.
 *   TEST_DATABASE_URL=postgresql://.../elchi_lead_test npx jest operator-sale-bonus.integration --runInBand
 */
describeWithPostgres(
  'BE-51 operator sotuv bonusi va oylik hisobot (PostgreSQL)',
  () => {
    let testDb: LeadTestDb;
    let db: DataSource;
    let stream: Stream;
    let seq = 0;

    const names = {
      resolve: async () => (id: string) => NAMES[id] ?? `#${id}`,
    };
    const bonus = () => new OperatorBonusService(db, names as never);
    const orders = () =>
      new LeadOrderService(db, undefined, undefined, bonus());
    const queue = () =>
      new LeadQueueService(
        db,
        new LeadAddressService(db, { send: () => of([]) } as never),
      );
    const fraud = () => new FraudService(db);
    const stats = (operatorId: string, from: string, to: string) =>
      new LeadStatsService(db, {} as never, bonus()).operatorStats({
        operatorId,
        query: { from, to },
      });
    const tashkentDay = (d: Date) =>
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tashkent' }).format(d);
    const today = () => tashkentDay(new Date());
    const thisMonth = () => today().slice(0, 7);

    const mkLead = (over: Partial<Lead> = {}) =>
      db.getRepository(Lead).save(
        db.getRepository(Lead).create({
          source: LeadSource.LANDING,
          streamId: stream.id,
          affiliateId: '77',
          productId: '501',
          name: 'Aziza',
          phoneE164: `+99890${String(7000000 + ++seq).padStart(7, '0')}`,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.CENTER,
          salePrice: '189000',
          status: LeadStatus.NEW,
          ...over,
        }),
      );
    /** Operator tasdiqlagan lid (navbatsiz — tayyor holat). */
    const confirmedLead = (operatorId: string, confirmedAt = new Date()) =>
      mkLead({
        status: LeadStatus.CONFIRMED,
        attempts: 1,
        confirmedBy: operatorId,
        confirmedAt,
        confirmedVia: LeadConfirmedVia.OPERATOR,
      });
    const status = (lead: Lead, s: LeadOrderStatus, at: Date) =>
      orders().onOrderStatusChanged(
        orderEvent({
          eventId: `be51-${++seq}`,
          orderId: String(90_000 + Number(lead.id)),
          leadId: lead.id,
          streamId: lead.streamId,
          affiliateId: lead.affiliateId,
          status: s,
          occurredAt: at.toISOString(),
        }),
      );
    const rowsOf = (leadId: string) =>
      db.query(
        `SELECT kind, operator_id::text AS "operatorId", amount::int AS amount, cancel_reason AS reason,
              cancelled_at IS NOT NULL AS cancelled
         FROM lead.operator_bonus WHERE lead_id = $1 ORDER BY id`,
        [leadId],
      ) as Promise<Array<Record<string, unknown>>>;
    const setSale = (saleBonus: number) =>
      bonus().updateSettings('1', { saleBonus });

    beforeAll(async () => {
      testDb = await openLeadTestDb(url!);
      db = testDb.db;
    }, 300_000);
    afterAll(async () => {
      await testDb?.close();
    });
    beforeEach(async () => {
      await truncateLead(db);
      // sozlama jadvali entity emas — truncate tozalamaydi
      await db.query(
        `UPDATE lead.operator_bonus_setting
          SET sale_bonus = 0, upsell_bonus = 0, updated_by = NULL, updated_at = NULL WHERE id = 1`,
      );
      stream = await db.getRepository(Stream).save({
        code: `b51-${++seq}`,
        affiliateId: '77',
        productId: '501',
        salePrice: '189000',
      });
    });

    describe('BE-81: YaTT operatorga ish haqi bonusi yo‘q', () => {
      const employment = { down: false, freelance: ['61'] };
      const checks = () =>
        new OperatorBonusEmploymentService(db, {
          send: (
            _: unknown,
            data: { items: Array<{ operatorId: string; at: string }> },
          ) =>
            employment.down
              ? throwError(() => new Error('identity yo‘q'))
              : of(
                  data.items.map((i) => ({
                    ...i,
                    employment: employment.freelance.includes(i.operatorId)
                      ? 'FREELANCE'
                      : 'STAFF',
                  })),
                ),
        } as never);
      const checked = () =>
        new OperatorBonusService(db, names as never, checks());
      const deliver = (lead: Lead) =>
        new LeadOrderService(
          db,
          undefined,
          undefined,
          checked(),
        ).onOrderStatusChanged(
          orderEvent({
            eventId: `be81-${++seq}`,
            orderId: String(90_000 + Number(lead.id)),
            leadId: lead.id,
            streamId: lead.streamId,
            affiliateId: lead.affiliateId,
            status: LeadOrderStatus.DELIVERED,
            occurredAt: new Date().toISOString(),
          }),
        );
      const totals = async () =>
        (await checked().report({ month: thisMonth() })).items.map((r) => [
          r.operatorId,
          r.salesBonus,
          r.upsellBonus,
        ]);

      beforeEach(() => {
        employment.down = false;
      });

      it('YaTT tasdiqlagan buyurtmada sotuv va upsell bonusi yo‘q, shtatdagida bor', async () => {
        await bonus().updateSettings('1', {
          saleBonus: 5_000,
          upsellBonus: 10_000,
        });
        const upsell = (lead: Lead, addedBy: string) =>
          db.query(
            `INSERT INTO lead.lead_item (lead_id, position, product_id, product_name, quantity, sale_price, is_upsell, added_by)
             VALUES ($1, 1, 502, 'Choynak', 1, 50000, true, $2)`,
            [lead.id, addedBy],
          );
        const yatt = await confirmedLead('61');
        await upsell(yatt, '61');
        const staff = await confirmedLead('62');
        await upsell(staff, '62');
        await deliver(yatt);
        await deliver(staff);
        expect(await rowsOf(yatt.id)).toEqual([]);
        expect(await totals()).toEqual([['62', 5_000, 10_000]]);
        // keyingi holat va takror tekshiruv bonusni qaytarmaydi
        await deliver(yatt);
        await checks().resolve();
        expect(await rowsOf(yatt.id)).toEqual([]);
      });

      it('identity javob bermadi: bonus hisobga kirmay kutadi; keyin shtatdagiga yoziladi, YaTT niki o‘chadi', async () => {
        await setSale(5_000);
        employment.down = true;
        const yatt = await confirmedLead('61');
        const staff = await confirmedLead('62');
        await deliver(yatt);
        await deliver(staff);
        expect(await totals()).toEqual([]);
        expect(await rowsOf(staff.id)).toHaveLength(1);
        employment.down = false;
        await Promise.all([checks().resolve(), checks().resolve()]);
        expect(await totals()).toEqual([['62', 5_000, 0]]);
        expect(await rowsOf(yatt.id)).toEqual([]);
      });
    });

    describe('sozlama', () => {
      it('sukut 0 — sotuv bonusi yozilmaydi; summalar alohida o‘zgaradi (yuborilmagani qoladi)', async () => {
        expect(await bonus().settings()).toMatchObject({
          saleBonus: 0,
          upsellBonus: 0,
          updatedBy: null,
        });
        const free = await confirmedLead('61');
        await status(free, LeadOrderStatus.DELIVERED, new Date());
        expect(await rowsOf(free.id)).toEqual([]);

        await bonus().updateSettings('1', { upsellBonus: 10_000 });
        await expect(setSale(5_000)).resolves.toMatchObject({
          saleBonus: 5_000,
          upsellBonus: 10_000, // o‘zgarmadi
          updatedBy: '1',
        });
        await bonus().updateSettings('1', { upsellBonus: 0 });
        expect(await bonus().settings()).toMatchObject({
          saleBonus: 5_000,
          upsellBonus: 0,
        });
      });

      it('summa yozilgan paytdagisi bilan qoladi; SMS bilan tasdiqlangan (operatorsiz) buyurtmada sotuv bonusi yo‘q', async () => {
        await setSale(5_000);
        const first = await confirmedLead('61');
        await status(first, LeadOrderStatus.DELIVERED, new Date());
        await setSale(7_000);
        const second = await confirmedLead('61');
        await status(second, LeadOrderStatus.DELIVERED, new Date());
        expect(await rowsOf(first.id)).toEqual([
          expect.objectContaining({ kind: 'SALE', amount: 5_000 }),
        ]);
        expect(await rowsOf(second.id)).toEqual([
          expect.objectContaining({ kind: 'SALE', amount: 7_000 }),
        ]);
        const sms = await mkLead({
          status: LeadStatus.CONFIRMED,
          confirmedAt: new Date(),
          confirmedVia: LeadConfirmedVia.SMS,
        });
        await status(sms, LeadOrderStatus.DELIVERED, new Date());
        expect(await rowsOf(sms.id)).toEqual([]);
      });
    });

    it('TC1: lid A operatorda «javob bermadi», B tasdiqladi, yetkazildi → bonus B ga (bir marta)', async () => {
      await setSale(5_000);
      const lead = await mkLead({
        status: LeadStatus.BOOKED,
        operatorId: '61',
        bookedUntil: new Date(Date.now() + 10 * 60_000),
        addressConfirmedAt: new Date(),
        addressConfirmedBy: '61',
      });
      await queue().submitResult('61', lead.id, {
        outcome: LeadOutcome.NO_ANSWER,
      } as never);
      // lid navbatdan B operatorga tushdi (bron)
      await db.getRepository(Lead).update(lead.id, {
        status: LeadStatus.BOOKED,
        operatorId: '62',
        bookedUntil: new Date(Date.now() + 10 * 60_000),
        addressConfirmedAt: new Date(),
        addressConfirmedBy: '62',
      });
      await queue().submitResult('62', lead.id, {
        outcome: LeadOutcome.CONFIRMED,
      } as never);
      const confirmed = await db
        .getRepository(Lead)
        .findOneByOrFail({ id: lead.id });
      expect(confirmed.confirmedBy).toBe('62');

      await status(confirmed, LeadOrderStatus.DELIVERED, new Date());
      // takror va keyingi holatlar — ikkinchi bonus yo‘q
      await status(confirmed, LeadOrderStatus.DELIVERED, new Date());
      await status(confirmed, LeadOrderStatus.REMITTED, new Date());
      expect(await rowsOf(lead.id)).toEqual([
        {
          kind: OperatorBonusKind.SALE,
          operatorId: '62',
          amount: 5_000,
          reason: null,
          cancelled: false,
        },
      ]);
      expect(await stats('62', today(), today())).toMatchObject({
        salesBonus: 5_000,
        salesBonusCount: 1,
        salesBonusCancelled: 0,
        bonusCancellations: [],
      });
      expect(await stats('61', today(), today())).toMatchObject({
        salesBonus: 0,
        salesBonusCount: 0,
      });
    });

    it('TC2: rad etilgan posilka (mijoz olmadi) → bonus yo‘q; qaytarish hodisasi «yetkazildi» dan oldin kelsa ham yo‘q', async () => {
      await setSale(5_000);
      const refused = await confirmedLead('61');
      await status(refused, LeadOrderStatus.REFUSED, new Date());
      await status(refused, LeadOrderStatus.RETURNING, new Date());
      await status(refused, LeadOrderStatus.RETURNED_GRADED, new Date());
      expect(await rowsOf(refused.id)).toEqual([]);

      const late = await confirmedLead('61');
      const t0 = new Date();
      await status(
        late,
        LeadOrderStatus.RETURNING,
        new Date(t0.getTime() + 2_000),
      );
      await status(late, LeadOrderStatus.DELIVERED, t0);
      expect(await rowsOf(late.id)).toEqual([]);
      expect(await stats('61', today(), today())).toMatchObject({
        salesBonus: 0,
        salesBonusCount: 0,
      });
    });

    it('TC3: yetkazilgandan keyin qaytarildi → bonus bekor; o‘tgan oy hisoboti o‘zgarmaydi, bekor qilish qaytarish oyida', async () => {
      await setSale(5_000);
      const lead = await confirmedLead('61', new Date('2026-11-10T06:00:00Z'));
      const kept = await confirmedLead('61', new Date('2026-11-10T07:00:00Z'));
      await status(
        lead,
        LeadOrderStatus.DELIVERED,
        new Date('2026-11-15T10:00:00Z'),
      );
      await status(
        kept,
        LeadOrderStatus.DELIVERED,
        new Date('2026-11-16T10:00:00Z'),
      );
      const after = new Date('2027-01-05T00:00:00Z');
      const november = await bonus().report({ month: '2026-11' }, after);

      // dekabrda qaytarildi (BE-44: «Qaytmoqda»)
      await status(
        lead,
        LeadOrderStatus.RETURN_REQUESTED,
        new Date('2026-12-02T09:00:00Z'),
      );
      await status(
        lead,
        LeadOrderStatus.RETURNING,
        new Date('2026-12-03T10:00:00Z'),
      );
      expect(await rowsOf(lead.id)).toEqual([
        expect.objectContaining({
          reason: OperatorBonusCancelReason.RETURNED,
          cancelled: true,
        }),
      ]);

      // o‘tgan oy — o‘zgarmadi (ikkala bonus, bekor qilish yo‘q)
      expect(await bonus().report({ month: '2026-11' }, after)).toEqual(
        november,
      );
      expect(november.closed).toBe(true);
      expect(november.items).toEqual([
        expect.objectContaining({
          operatorId: '61',
          operatorName: 'Dilnoza Karimova',
          sales: 2,
          salesBonusEarned: 10_000,
          cancelled: 0,
          salesBonus: 10_000,
          total: 10_000,
        }),
      ]);
      // qaytarish oyi — ayiriladi (manfiy)
      const december = await bonus().report({ month: '2026-12' }, after);
      expect(december.items).toEqual([
        expect.objectContaining({
          operatorId: '61',
          sales: 0,
          salesBonusEarned: 0,
          cancelledCount: 1,
          cancelled: 5_000,
          cancelledReturned: 5_000,
          cancelledFraud: 0,
          salesBonus: -5_000,
          total: -5_000,
        }),
      ]);
      // statistika (oy davri) — hisobot bilan bir xil
      expect(await stats('61', '2026-11-01', '2026-11-30')).toMatchObject({
        salesBonus: 10_000,
        salesBonusCount: 2,
        salesBonusCancelled: 0,
      });
      const decStats = await stats('61', '2026-12-01', '2026-12-31');
      expect(decStats).toMatchObject({
        salesBonus: -5_000,
        salesBonusCount: -1,
        salesBonusCancelled: 5_000,
      });
      expect(decStats.bonusCancellations).toEqual([
        expect.objectContaining({
          kind: OperatorBonusKind.SALE,
          leadId: lead.id,
          amount: 5_000,
          reason: OperatorBonusCancelReason.RETURNED,
          rule: null,
          decidedBy: null,
          cancelledAt: '2026-12-03T10:00:00.000Z',
          confirmedAt: '2026-11-10T06:00:00.000Z',
        }),
      ]);

      // deploy paytida eski lead-service sababsiz bekor qiladi — qaytarish deb o‘qiladi
      await db.query(
        `UPDATE lead.operator_bonus SET cancel_reason = NULL WHERE lead_id = $1`,
        [lead.id],
      );
      expect(
        (await bonus().report({ month: '2026-12' }, after)).items[0],
      ).toMatchObject({ cancelledReturned: 5_000, cancelledFraud: 0 });
      expect(
        (await stats('61', '2026-12-01', '2026-12-31')).bonusCancellations,
      ).toEqual([
        expect.objectContaining({ reason: OperatorBonusCancelReason.RETURNED }),
      ]);
    });

    it('«yetkazildi» kechikib kelsa bonus kuni shu oy ichida tuzatiladi, oldingi (yopilgan) oyga ko‘chmaydi', async () => {
      await setSale(5_000);
      const crossing = await confirmedLead(
        '61',
        new Date('2026-11-25T06:00:00Z'),
      );
      // REMITTED birinchi: 1-dekabr 00:30 Toshkent; DELIVERED: 30-noyabr 23:00 Toshkent
      await status(
        crossing,
        LeadOrderStatus.REMITTED,
        new Date('2026-11-30T19:30:00Z'),
      );
      await status(
        crossing,
        LeadOrderStatus.DELIVERED,
        new Date('2026-11-30T18:00:00Z'),
      );
      const inside = await confirmedLead(
        '61',
        new Date('2026-12-05T06:00:00Z'),
      );
      await status(
        inside,
        LeadOrderStatus.REMITTED,
        new Date('2026-12-09T10:00:00Z'),
      );
      await status(
        inside,
        LeadOrderStatus.DELIVERED,
        new Date('2026-12-07T10:00:00Z'),
      );
      const earned = (await db.query(
        `SELECT lead_id::text AS "leadId", earned_at AS "earnedAt" FROM lead.operator_bonus ORDER BY lead_id`,
      )) as Array<{ leadId: string; earnedAt: Date }>;
      expect(earned.map((r) => new Date(r.earnedAt).toISOString())).toEqual([
        '2026-11-30T19:30:00.000Z',
        '2026-12-07T10:00:00.000Z',
      ]);
      const after = new Date('2027-01-05T00:00:00Z');
      expect((await bonus().report({ month: '2026-11' }, after)).items).toEqual(
        [],
      );
    });

    describe('TC4: firibgarlik qarori REVOKE_BONUS', () => {
      it('operator hodisasi (soxta tasdiq): davrdagi bonuslar bekor, yo‘ldagi buyurtmaga keyin ham yozilmaydi; davrdan tashqarisi qoladi; tarixda', async () => {
        await setSale(5_000);
        const now = new Date();
        const old = await confirmedLead(
          '62',
          new Date(now.getTime() - 40 * DAY),
        );
        const a = await confirmedLead('62', new Date(now.getTime() - 3 * DAY));
        const b = await confirmedLead('62', new Date(now.getTime() - 2 * DAY));
        const transit = await confirmedLead(
          '62',
          new Date(now.getTime() - DAY),
        );
        const other = await confirmedLead('61', new Date(now.getTime() - DAY));
        for (const l of [old, a, b, other])
          await status(l, LeadOrderStatus.DELIVERED, new Date());

        const f = fraud();
        const incident = await f.create('1', {
          rule: FraudRule.FAKE_CONFIRM,
          operatorId: '62',
          reason: 'Rad foizi 50% — o‘rtachadan 2 baravar',
        } as never);
        const detail = await f.decide('1', incident.id, {
          action: FraudActionType.REVOKE_BONUS,
          reason: 'Soxta tasdiq: bonus qaytariladi',
        });
        expect(detail.status).toBe(FraudIncidentStatus.RESOLVED);

        // 30 kunlik oynadagi a va b — bekor; 40 kun oldingisi va boshqa operator — qoladi
        for (const l of [a, b])
          expect(await rowsOf(l.id)).toEqual([
            expect.objectContaining({
              operatorId: '62',
              reason: OperatorBonusCancelReason.FRAUD,
              cancelled: true,
            }),
          ]);
        expect(await rowsOf(old.id)).toEqual([
          expect.objectContaining({ cancelled: false }),
        ]);
        expect(await rowsOf(other.id)).toEqual([
          expect.objectContaining({ operatorId: '61', cancelled: false }),
        ]);
        // yo‘ldagi buyurtma keyin yetkazildi — bonus yozilmaydi
        await status(transit, LeadOrderStatus.DELIVERED, new Date());
        expect(await rowsOf(transit.id)).toEqual([]);

        // choralar tarixi: doira, bonuslar, summa
        const [action] = await db.getRepository(FraudAction).find({
          where: {
            incidentId: incident.id,
            action: FraudActionType.REVOKE_BONUS,
          },
        });
        expect(action).toMatchObject({
          targetType: 'OPERATOR',
          targetId: '62',
          actorId: '1',
          reason: 'Soxta tasdiq: bonus qaytariladi',
        });
        expect(action.evidence).toMatchObject({
          scope: { operatorId: '62' },
          count: 2,
          amount: 10_000,
          bonuses: [
            expect.objectContaining({
              leadId: a.id,
              kind: 'SALE',
              amount: 5_000,
            }),
            expect.objectContaining({
              leadId: b.id,
              kind: 'SALE',
              amount: 5_000,
            }),
          ],
        });
        // lid tarixi
        const notes = await db
          .getRepository(LeadHistory)
          .find({ where: { leadId: a.id, field: 'fraud' } });
        expect(notes).toEqual([
          expect.objectContaining({
            actorId: '1',
            note: 'Operator bonusi bekor qilindi (firibgarlik qarori, 5000 so‘m)',
          }),
        ]);

        // operator statistikasi: sotuv bonusi davrda yozilib, davrda bekor — sabab va kim qaror qildi
        const s = await stats('62', today(), today());
        expect(s).toMatchObject({
          salesBonus: 5_000, // old (bugun yetkazilgan) qoladi
          salesBonusCount: 1,
          salesBonusCancelled: 10_000,
        });
        expect(s.bonusCancellations).toEqual([
          expect.objectContaining({
            leadId: b.id,
            reason: OperatorBonusCancelReason.FRAUD,
            rule: FraudRule.FAKE_CONFIRM,
            decidedBy: 'Superadmin Shodiyor',
            amount: 5_000,
          }),
          expect.objectContaining({ leadId: a.id }),
        ]);
        // oylik hisobot — firibgarlik ustunida
        const report = await bonus().report({ month: thisMonth() });
        expect(report.items.find((x) => x.operatorId === '62')).toMatchObject({
          sales: 3,
          salesBonusEarned: 15_000,
          cancelled: 10_000,
          cancelledFraud: 10_000,
          cancelledReturned: 0,
          salesBonus: s.salesBonus,
        });
      });

      it('lid hodisasi (operatorsiz — lidni tasdiqlagan operator): shu lid bonusi bekor; hali yetkazilmagan lid — keyin ham yozilmaydi', async () => {
        await setSale(5_000);
        const delivered = await confirmedLead('61');
        await status(delivered, LeadOrderStatus.DELIVERED, new Date());
        const pending = await confirmedLead('61');
        const f = fraud();
        for (const lead of [delivered, pending]) {
          const incident = await f.create('1', {
            rule: FraudRule.FAKE_CONFIRM,
            leadId: lead.id,
            reason: 'Mijoz buyurtma bermaganini aytdi',
          } as never);
          await f.decide('1', incident.id, {
            action: FraudActionType.REVOKE_BONUS,
            reason: 'Soxta tasdiq (qo‘ng‘iroq yozuvi)',
          });
        }
        expect(await rowsOf(delivered.id)).toEqual([
          expect.objectContaining({
            reason: OperatorBonusCancelReason.FRAUD,
            cancelled: true,
          }),
        ]);
        await status(pending, LeadOrderStatus.DELIVERED, new Date());
        expect(await rowsOf(pending.id)).toEqual([]);
        const notes = await db
          .getRepository(LeadHistory)
          .find({ where: { leadId: pending.id, field: 'fraud' } });
        expect(notes.map((n) => n.note)).toEqual([
          'Operator bonusi bekor qilindi (firibgarlik qarori) — bonus yozilmaydi',
        ]);
      });
    });

    it('TC5: sozlama 5 000, 3 ta yetkazilgan → oylik CSV da 15 000; hisobot = statistika', async () => {
      await setSale(5_000);
      for (let i = 0; i < 3; i++) {
        const lead = await confirmedLead('61');
        await status(lead, LeadOrderStatus.DELIVERED, new Date());
      }
      const refused = await confirmedLead('61');
      await status(refused, LeadOrderStatus.REFUSED, new Date());

      const month = thisMonth();
      const report = await bonus().report({ month });
      expect(report).toMatchObject({
        month,
        saleBonusSetting: 5_000,
        items: [
          expect.objectContaining({
            operatorId: '61',
            sales: 3,
            salesBonusEarned: 15_000,
            salesBonus: 15_000,
            total: 15_000,
          }),
        ],
        totals: expect.objectContaining({
          operatorId: null,
          sales: 3,
          total: 15_000,
        }),
      });
      const [from, to] = [report.from, report.to];
      const s = await stats('61', from, to);
      expect(s.salesBonus).toBe(report.items[0].salesBonus);
      expect(s.upsellBonus).toBe(report.items[0].upsellBonus);

      const csv = await bonus().csv({ month });
      expect(csv.fileName).toBe(`operator-bonus_${month}.csv`);
      const lines = csv.content
        .replace(/^\ufeff/, '')
        .trim()
        .split('\r\n');
      expect(lines).toEqual([
        expect.stringMatching(/^Operator ID;Operator;Sotuvlar;/),
        '61;Dilnoza Karimova;3;15000;0;0;0;0;0;0;15000;0;15000',
        ';Jami;3;15000;0;0;0;0;0;0;15000;0;15000',
      ]);
    });

    it('migratsiya: revert (sotuv bonuslari o‘chadi, qator yana majburiy) va qayta run', async () => {
      await setSale(5_000);
      const lead = await confirmedLead('61');
      await status(lead, LeadOrderStatus.DELIVERED, new Date());
      // BE-51 dan keyin ham lead migratsiyalari bor (BE-53 va keyingilari) — BE-51 nikigacha hammasi orqaga
      const idx = db.migrations.findIndex(
        (m) => m.name === 'OperatorSaleBonus1800000010651',
      );
      expect(idx).toBeGreaterThanOrEqual(0);
      for (let i = idx; i < db.migrations.length; i++)
        await db.undoLastMigration();
      const column = (table: string, name: string) =>
        db.query(
          `SELECT is_nullable FROM information_schema.columns
          WHERE table_schema = 'lead' AND table_name = $1 AND column_name = $2`,
          [table, name],
        ) as Promise<Array<{ is_nullable: string }>>;
      expect(await column('operator_bonus_setting', 'sale_bonus')).toEqual([]);
      expect(await column('operator_bonus', 'cancel_reason')).toEqual([]);
      expect(await column('operator_bonus', 'lead_item_id')).toEqual([
        { is_nullable: 'NO' },
      ]);
      expect(
        await db.query(`SELECT count(*)::int AS n FROM lead.operator_bonus`),
      ).toEqual([{ n: 0 }]);
      await db.runMigrations();
      expect(await column('operator_bonus', 'lead_item_id')).toEqual([
        { is_nullable: 'YES' },
      ]);
      expect(await bonus().settings()).toMatchObject({ saleBonus: 0 });
    });
  },
);
