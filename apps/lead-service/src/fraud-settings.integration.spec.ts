import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AdminSellerQuality,
  CheckoutDeliveryDestination,
  FraudActionType,
  FraudIncidentStatus,
  FraudRule,
  FraudSettingKey as K,
  LEAD_EVENTS,
  LeadRejectReason,
  LeadSource,
  LeadStatus,
  OutboxEvent,
} from '@app/common';
import {
  offerSnapshot,
  openLeadTestDb,
  truncateLead,
  type LeadTestDb,
} from '../test/lead-test-db';
import { AdminSellerService } from './admin-seller.service';
import { AffiliateMeasuresService } from './affiliate-measures.service';
import { BlacklistService } from './blacklist.service';
import { FraudIncident, Lead, Stream } from './entities';
import { FraudService } from './fraud.service';
import { DEFAULT_FRAUD_RULES, FRAUD_SETTINGS } from './fraud-settings';
import { FraudSettingsService } from './fraud-settings.service';
import { LeadAddressService } from './lead-address.service';
import { LeadIntakeService } from './lead-intake.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/**
 * BE-65 — haqiqiy PostgreSQL (migratsiya, boshlang‘ich qiymatlar) bilan: sozlama (ro‘yxat, o‘zgartirish, rejalashtirish,
 * bekor qilish, chegaralar), TC2 (chegara o‘zgardi → keyingi tekshiruv yangisi bilan; tekshiruv oralig‘i), TC1
 * (soxta tasdiq → FAKE_CONFIRM, taklif REVOKE_BONUS), bir manzil va bir qurilma detektorlari, TC3 (30 kun → eslatma
 * yoki avtomatik qo‘yib yuborish), lid qabuli (bir IP, qora ro‘yxat) va TC4 (`affiliate/quality` — faqat o‘z ma’lumoti).
 *   TEST_DATABASE_URL=postgresql://.../marketplace_test npx jest fraud-settings.integration --runInBand
 */
describeWithPostgres(
  'BE-65 firibgarlik chegaralari va detektorlar (PostgreSQL)',
  () => {
    let testDb: LeadTestDb;
    let db: DataSource;
    let settings: FraudSettingsService;
    let stream: Stream;
    let seq = 0;

    const fraud = () => new FraudService(db, undefined, settings);
    /** Lid `created_at` baza soatida — `now` undan orqada qolmasin. */
    const soon = () => new Date(Date.now() + 1_000);
    const set = (
      key: K,
      value: number,
      extra: { effectiveFrom?: string } = {},
    ) =>
      settings.set({
        key,
        value,
        actorId: '1',
        comment: 'Sinov: firibgarlik chegarasi',
        ...extra,
      });
    const addLead = (extra: Partial<Lead> = {}) =>
      db.getRepository(Lead).save(
        db.getRepository(Lead).create({
          source: LeadSource.LANDING,
          streamId: stream.id,
          affiliateId: '42',
          productId: '501',
          name: 'Aziza',
          phoneE164: `+99890${String(1000000 + ++seq)}`,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: `Turkiston ko‘chasi, ${seq}-uy`,
          whereDeliver: CheckoutDeliveryDestination.ADDRESS,
          salePrice: '189000',
          status: LeadStatus.NEW,
          // rad etilgan lidga sabab majburiy (baza cheklovi)
          ...(extra.status === LeadStatus.REJECTED
            ? { rejectReason: LeadRejectReason.OTHER }
            : {}),
          ...extra,
        }),
      );
    const outbox = (eventType: string) =>
      db
        .getRepository(OutboxEvent)
        .find({ where: { eventType }, order: { id: 'ASC' } });
    const incidents = (rule: FraudRule) =>
      db
        .getRepository(FraudIncident)
        .find({ where: { rule }, order: { id: 'ASC' } });

    beforeAll(async () => {
      testDb = await openLeadTestDb(testDatabaseUrl!);
      db = testDb.db;
    });
    afterAll(async () => {
      await testDb?.close();
    });
    beforeEach(async () => {
      await truncateLead(db);
      // migratsiya qatorlari qoladi (22 kalit: BE-65, BE-53 va BE-83, boshlang‘ich), testlar qo‘shganlari — o‘chadi
      await db.query(
        `DELETE FROM lead.fraud_setting WHERE changed_by IS NOT NULL`,
      );
      await db.query(`DELETE FROM lead.fraud_check_run`);
      settings = new FraudSettingsService(db, {
        resolve: async () => (id: string) =>
          id === '1' ? 'Superadmin Shodiyor' : `#${id}`,
      } as never);
      stream = await db.getRepository(Stream).save({
        code: 'k7Qm2x',
        affiliateId: '42',
        productId: '501',
        salePrice: '189000',
      });
    });

    describe('sozlama', () => {
      it('migratsiya: 22 kalit boshlang‘ich qiymat bilan (kod sukuti), guruh, birlik, chegara', async () => {
        const list = await settings.list();
        expect(list.map((s) => s.key)).toEqual(
          FRAUD_SETTINGS.map((d) => d.key),
        );
        for (const state of list) {
          expect(state.value).toBe(state.defaultValue);
          expect(state.current).toMatchObject({
            value: state.defaultValue,
            changedBy: null,
          });
        }
        expect(list.find((s) => s.key === K.FEE_HOLD_MAX_DAYS)).toMatchObject({
          group: 'FEE_HOLD',
          unit: 'DAYS',
          min: 1,
          max: 365,
          value: 30,
        });
        expect(await settings.rulesAt()).toEqual(DEFAULT_FRAUD_RULES);
      });

      it('o‘zgartirish: before/after, amaldagi qiymat, ism; chegaradan tashqari — 400 kalit nomi bilan; izohsiz — 400', async () => {
        const res = await set(K.QUALITY_MIN_VALID_PERCENT, 55);
        expect(res).toMatchObject({
          key: K.QUALITY_MIN_VALID_PERCENT,
          before: 60,
          after: 55,
          laterScheduled: [],
        });
        const state = (await settings.list()).find(
          (s) => s.key === K.QUALITY_MIN_VALID_PERCENT,
        )!;
        expect(state).toMatchObject({
          value: 55,
          current: {
            value: 55,
            changedBy: 'user:1',
            changedByName: 'Superadmin Shodiyor',
            comment: 'Sinov: firibgarlik chegarasi',
          },
          history: [expect.objectContaining({ value: 60, changedBy: null })],
        });
        expect((await settings.rulesAt()).qualityMinValidPercent).toBe(55);

        await expect(
          set(K.QUALITY_MIN_VALID_PERCENT, 101),
        ).rejects.toMatchObject({
          response: {
            message: [
              expect.stringMatching(/^quality_min_valid_percent 0–100 %/),
            ],
            details: [{ field: 'quality_min_valid_percent' }],
          },
        });
        await expect(set(K.FEE_HOLD_AUTO_RELEASE, 2)).rejects.toMatchObject({
          response: { details: [{ field: 'fee_hold_auto_release' }] },
        });
        await expect(
          settings.set({
            key: K.QUALITY_MIN_LEADS,
            value: 40,
            actorId: '1',
            comment: ' ',
          }),
        ).rejects.toMatchObject({
          response: { details: [{ field: 'comment' }] },
        });
        await expect(set('nomalum' as K, 1)).rejects.toMatchObject({
          response: { details: [{ field: 'key' }] },
        });
        await expect(
          set(K.QUALITY_MIN_LEADS, 40, { effectiveFrom: '2020-01-01' }),
        ).rejects.toMatchObject({
          response: { details: [{ field: 'effectiveFrom' }] },
        });
      });

      it('rejalashtirish: hozir eski qiymat, vaqti kelganda yangisi; takror — 409; bekor qilish — restoredValue; kuchga kirgani — 404', async () => {
        const at = new Date(Date.now() + 2 * DAY);
        const res = await set(K.QUALITY_MIN_LEADS, 30, {
          effectiveFrom: at.toISOString(),
        });
        expect(res).toMatchObject({ before: 50, after: 30 });
        const state = (await settings.list()).find(
          (s) => s.key === K.QUALITY_MIN_LEADS,
        )!;
        expect(state.value).toBe(50);
        expect(state.scheduled).toEqual([
          expect.objectContaining({
            value: 30,
            effectiveFrom: at.toISOString(),
          }),
        ]);
        expect((await settings.rulesAt()).qualityMinLeads).toBe(50);
        expect(
          (await settings.rulesAt(new Date(at.getTime() + 1))).qualityMinLeads,
        ).toBe(30);
        await expect(
          set(K.QUALITY_MIN_LEADS, 20, { effectiveFrom: at.toISOString() }),
        ).rejects.toMatchObject({ status: 409 });

        const cancelled = await settings.cancel({
          key: K.QUALITY_MIN_LEADS,
          effectiveFrom: at.toISOString(),
          actorId: '1',
          comment: 'Aksiya bekor bo‘ldi',
        });
        expect(cancelled).toMatchObject({
          key: K.QUALITY_MIN_LEADS,
          value: 30,
          restoredValue: 50,
        });
        expect(
          (await settings.rulesAt(new Date(at.getTime() + 1))).qualityMinLeads,
        ).toBe(50);
        const [row] = (await db.query(
          `SELECT cancelled_by::text AS by, cancel_comment AS why FROM lead.fraud_setting WHERE cancelled_at IS NOT NULL`,
        )) as Array<{ by: string; why: string }>;
        expect(row).toEqual({ by: '1', why: 'Aksiya bekor bo‘ldi' });
        // kuchga kirgan (boshlang‘ich) qiymatni bekor qilib bo‘lmaydi
        const [initial] = (await settings.list()).filter(
          (s) => s.key === K.QUALITY_MIN_LEADS,
        );
        await expect(
          settings.cancel({
            key: K.QUALITY_MIN_LEADS,
            effectiveFrom: initial.current!.effectiveFrom,
            actorId: '1',
            comment: 'Sinov',
          }),
        ).rejects.toBeInstanceOf(NotFoundException);
      });
    });

    describe('TC2: chegara sozlamadan → keyingi tekshiruv yangi qiymat bilan', () => {
      /** 10 ta natijali lid: 6 yaroqsiz, 1 tasdiq, 3 rad — yaroqli 40%. */
      const seedBadStream = async () => {
        for (let i = 0; i < 10; i++)
          await addLead({
            attempts: 1,
            status:
              i < 6
                ? LeadStatus.INVALID
                : i === 6
                  ? LeadStatus.CONFIRMED
                  : LeadStatus.REJECTED,
          });
      };

      it('kamida 50 lid (sukut) — hodisa yo‘q; superadmin 10 qilgach — hodisa, dalilda yangi chegara', async () => {
        await seedBadStream();
        expect(await fraud().detectQuality(soon())).toBe(0);
        await set(K.QUALITY_MIN_LEADS, 10);
        const res = await fraud().runDetectors(soon());
        expect(res).toMatchObject({ quality: 1 });
        const [incident] = await incidents(FraudRule.QUALITY);
        expect(incident.evidence).toMatchObject({
          leads: 10,
          validRate: 40,
          thresholds: {
            windowDays: 7,
            minLeads: 10,
            validPercent: 60,
            confirmPercent: 25,
          },
        });
        expect(incident.proposedAction).toBe(FraudActionType.WARN);
      });

      it('tekshiruv oralig‘i: 1 soat — har soat; 3 soat qilinsa — 3 soatda bir marta', async () => {
        const t0 = new Date();
        const f = fraud();
        expect(await f.runScheduled(t0)).not.toBeNull();
        expect(
          await f.runScheduled(new Date(t0.getTime() + 30 * MIN)),
        ).toBeNull();
        // cron bir necha soniya oldin/kech uradi — 1 soatlik oraliq o‘tkazib yuborilmaydi
        expect(
          await f.runScheduled(new Date(t0.getTime() + HOUR - 30_000)),
        ).not.toBeNull();
        const t1 = new Date(t0.getTime() + HOUR - 30_000);
        await set(K.CHECK_INTERVAL_HOURS, 3);
        expect(
          await f.runScheduled(new Date(t1.getTime() + 2 * HOUR)),
        ).toBeNull();
        expect(
          await f.runScheduled(new Date(t1.getTime() + 3 * HOUR)),
        ).toMatchObject({ quality: 0, fakeConfirm: 0, overdueHolds: 0 });
      });
    });

    describe('TC1: soxta tasdiq (operator rad foizi)', () => {
      /** Operator tasdiqlagan, natijasi ma’lum buyurtmalar. */
      const confirmed = async (
        operatorId: string,
        total: number,
        refused: number,
      ) => {
        const at = new Date(Date.now() - 3 * DAY);
        for (let i = 0; i < total; i++)
          await addLead({
            attempts: 1,
            status: LeadStatus.CONFIRMED,
            operatorId,
            confirmedBy: operatorId,
            confirmedAt: at,
            ...(i < refused ? { refusedAt: at } : { deliveredAt: at }),
          });
      };

      it('rad foizi o‘rtachadan ≥ 1,5 baravar va ≥ +10 punkt → FAKE_CONFIRM, taklif REVOKE_BONUS; boshqa operator — yo‘q', async () => {
        await confirmed('7', 20, 10); // 50%
        await confirmed('8', 30, 3); // 10%
        await confirmed('9', 5, 5); // 100%, lekin 20 dan kam
        const f = fraud();
        expect(await f.detectFakeConfirm(soon())).toBe(1);
        const [incident] = await incidents(FraudRule.FAKE_CONFIRM);
        expect(incident).toMatchObject({
          operatorId: '7',
          affiliateId: null,
          subjectKey: 'operator:7',
          proposedAction: FraudActionType.REVOKE_BONUS,
          status: FraudIncidentStatus.OPEN,
        });
        expect(incident.evidence).toMatchObject({
          orders: 20,
          refused: 10,
          refuseRate: 50,
          // qolganlar: 35 buyurtma, 8 rad — 23%
          averageRate: 23,
          othersOrders: 35,
          thresholds: {
            windowDays: 30,
            minOrders: 20,
            ratioPercent: 150,
            minGapPoints: 10,
          },
        });
        // takror tekshiruv — o‘sha hodisa (yangisi ochilmaydi)
        expect(await f.detectFakeConfirm(soon())).toBe(1);
        expect(await incidents(FraudRule.FAKE_CONFIRM)).toHaveLength(1);

        // admin qarori: bonusni qaytarish — sabab bilan choralar tarixida
        const detail = await f.decide('1', incident.id, {
          action: FraudActionType.REVOKE_BONUS,
          reason: 'Rad foizi 50% — o‘rtachadan 2 baravar',
        });
        expect(detail.status).toBe(FraudIncidentStatus.RESOLVED);
        expect(detail.actions[0]).toMatchObject({
          action: FraudActionType.REVOKE_BONUS,
          targetType: 'OPERATOR',
          target: '7',
          actorId: '1',
          reason: 'Rad foizi 50% — o‘rtachadan 2 baravar',
        });
        // qarordan keyin eski buyurtmalar qayta sanalmaydi
        expect(await f.detectFakeConfirm(soon())).toBe(0);
      });

      it('chegara sozlamadan: 50% va 10% (5 baravar) — nisbat 600% yoki farq 50 punkt bo‘lsa hodisa yo‘q', async () => {
        await confirmed('7', 20, 10);
        await confirmed('8', 30, 3);
        await set(K.FAKE_CONFIRM_RATIO_PERCENT, 600);
        expect(await fraud().detectFakeConfirm(soon())).toBe(0);
        await set(K.FAKE_CONFIRM_RATIO_PERCENT, 500, {
          effectiveFrom: new Date(Date.now() + 2_000).toISOString(),
        });
        expect(
          await fraud().detectFakeConfirm(new Date(Date.now() + 3_000)),
        ).toBe(1);
        await db.query(`DELETE FROM lead.fraud_incident`);
        await set(K.FAKE_CONFIRM_MIN_GAP_POINTS, 50);
        expect(
          await fraud().detectFakeConfirm(new Date(Date.now() + 3_000)),
        ).toBe(0);
      });
    });

    describe('bir manzil va bir qurilma', () => {
      it('bir sotuvchidan bir manzilga 3 xil raqam (yozilishi farqli) → SELF_ORDER (address), taklif WARN; markaz va boshqa sotuvchi — sanalmaydi', async () => {
        const lines = [
          'Chilonzor 9-kvartal, 12-uy, 45-xonadon',
          'chilonzor  9-kvartal 12-uy 45-xonadon',
          'CHILONZOR 9 KVARTAL, 12 UY, 45 XONADON',
        ];
        for (const addressLine of lines) await addLead({ addressLine });
        // markazdan olish — markaz manzili, hisobga kirmaydi
        await addLead({
          addressLine: 'Navoiy ko‘chasi, 1-uy',
          whereDeliver: CheckoutDeliveryDestination.CENTER,
        });
        await addLead({
          addressLine: 'Navoiy ko‘chasi, 1-uy',
          whereDeliver: CheckoutDeliveryDestination.CENTER,
        });
        await addLead({
          addressLine: 'Navoiy ko‘chasi, 1-uy',
          whereDeliver: CheckoutDeliveryDestination.CENTER,
        });
        // boshqa sotuvchi o‘sha manzilga — alohida guruh (1 ta)
        await addLead({ affiliateId: '43', addressLine: lines[0] });
        const f = fraud();
        expect(await f.detectSameAddress(soon())).toBe(1);
        const [incident] = await incidents(FraudRule.SELF_ORDER);
        expect(incident.subjectKey).toMatch(/^address:42:[0-9a-f]{32}$/);
        expect(incident).toMatchObject({
          affiliateId: '42',
          streamId: stream.id,
          proposedAction: FraudActionType.WARN,
        });
        expect(incident.evidence).toMatchObject({
          match: 'SAME_ADDRESS',
          phones: 3,
          leads: 3,
          thresholds: { windowDays: 7, minLeads: 3 },
        });
        expect(
          (incident.evidence as { leadIds: string[] }).leadIds,
        ).toHaveLength(3);
        // chegara 4 — hodisa yangilanmaydi va yangisi ochilmaydi
        await set(K.SAME_ADDRESS_MIN_LEADS, 4);
        expect(await f.detectSameAddress(soon())).toBe(0);
      });

      it('bir qurilmadan (IP + brauzer) 3 xil raqam → SELF_ORDER (device); API lidi va boshqa brauzer sanalmaydi; «Asossiz» dan keyin qayta ochilmaydi', async () => {
        const ua = 'Mozilla/5.0 (Linux; Android 13; SM-A145F) Instagram 300.0';
        for (let i = 0; i < 3; i++)
          await addLead({ ip: '198.51.100.7', userAgent: ua });
        await addLead({
          ip: '198.51.100.7',
          userAgent: 'Mozilla/5.0 (iPhone)',
        });
        await addLead({
          ip: '203.0.113.9',
          userAgent: ua,
          source: LeadSource.API,
        });
        await addLead({
          ip: '203.0.113.9',
          userAgent: ua,
          source: LeadSource.API,
        });
        await addLead({
          ip: '203.0.113.9',
          userAgent: ua,
          source: LeadSource.API,
        });
        const f = fraud();
        expect(await f.detectSameDevice(soon())).toBe(1);
        const [incident] = await incidents(FraudRule.SELF_ORDER);
        expect(incident.subjectKey).toMatch(/^device:42:[0-9a-f]{32}$/);
        expect(incident.evidence).toMatchObject({
          match: 'SAME_DEVICE',
          ip: '198.51.100.7',
          userAgent: ua,
          phones: 3,
          thresholds: { windowHours: 24, minLeads: 3 },
        });
        await f.decide('1', incident.id, {
          action: FraudActionType.DISMISS,
          reason: 'Oila a’zolari — bir telefon',
        });
        expect(await f.detectSameDevice(soon())).toBe(0);
        expect(await incidents(FraudRule.SELF_ORDER)).toHaveLength(1);
      });
    });

    describe('TC3: ushlangan haq 30 kun', () => {
      /** SELF_ORDER hodisasi va admin HOLD_FEE (hozir). */
      const hold = async (affiliateId = '42') => {
        const lead = await addLead({
          affiliateId,
          expectedCommission: '65000',
        });
        const f = fraud();
        const incident = await f.create('1', {
          rule: FraudRule.SELF_ORDER,
          leadId: lead.id,
          reason: 'Mijoz sotuvchining qarindoshi',
        } as never);
        await f.decide('1', incident.id, {
          action: FraudActionType.HOLD_FEE,
          reason: 'Tekshiruvgacha',
        });
        return { lead, incidentId: incident.id };
      };

      it('sukut (eslatma): 29-kun — hech narsa; 31-kun — admin eslatmasi (bir marta), haq ushlangan qoladi', async () => {
        const { lead, incidentId } = await hold();
        const f = fraud();
        expect(await f.checkOverdueHolds(new Date(Date.now() + 29 * DAY))).toBe(
          0,
        );
        const later = new Date(Date.now() + 31 * DAY);
        expect(await f.checkOverdueHolds(later)).toBe(1);
        const [event] = await outbox(LEAD_EVENTS.FRAUD_FEE_OVERDUE);
        expect(event.payload).toMatchObject({
          mode: 'REMIND',
          maxDays: 30,
          holds: [
            {
              leadId: lead.id,
              affiliateId: '42',
              incidentId,
              days: 31,
            },
          ],
        });
        expect(await f.activeHolds(db.manager, { leadId: lead.id })).toEqual([
          lead.id,
        ]);
        expect(await outbox(LEAD_EVENTS.FRAUD_FEE_RELEASE)).toEqual([]);
        // bir ushlash — bir eslatma
        expect(await f.checkOverdueHolds(later)).toBe(0);
        expect(await outbox(LEAD_EVENTS.FRAUD_FEE_OVERDUE)).toHaveLength(1);
      });

      it('fee_hold_auto_release = 1: haq tizim tomonidan qo‘yib yuboriladi — sabab va dalil choralar tarixida, moliyaga va adminga hodisa', async () => {
        await set(K.FEE_HOLD_AUTO_RELEASE, 1);
        await set(K.FEE_HOLD_MAX_DAYS, 14);
        const { lead, incidentId } = await hold();
        const f = fraud();
        expect(await f.checkOverdueHolds(new Date(Date.now() + 13 * DAY))).toBe(
          0,
        );
        expect(await f.checkOverdueHolds(new Date(Date.now() + 15 * DAY))).toBe(
          1,
        );
        expect(await f.activeHolds(db.manager, { leadId: lead.id })).toEqual(
          [],
        );
        const detail = await f.get(incidentId);
        expect(detail.status).toBe(FraudIncidentStatus.OPEN);
        expect(detail.actions[0]).toMatchObject({
          action: FraudActionType.RELEASE_FEE,
          target: lead.id,
          actorId: null,
          reason: expect.stringMatching(/avtomatik qo‘yib yuborildi/),
          evidence: { auto: true, days: 15, maxDays: 14 },
        });
        expect(await outbox(LEAD_EVENTS.FRAUD_FEE_RELEASE)).toEqual([
          expect.objectContaining({
            payload: expect.objectContaining({
              leadIds: [lead.id],
              incidentId,
            }),
          }),
        ]);
        const [overdue] = await outbox(LEAD_EVENTS.FRAUD_FEE_OVERDUE);
        expect(overdue.payload).toMatchObject({
          mode: 'RELEASED',
          maxDays: 14,
        });
        // sotuvchi o‘z tarixida qo‘yib yuborilganini ko‘radi
        const measures = new AffiliateMeasuresService(
          db,
          new AdminSellerService(db, {} as never),
          settings,
        );
        const page = await measures.history({ affiliateId: '42' });
        expect(page.items[0]).toMatchObject({
          action: FraudActionType.RELEASE_FEE,
          leadId: lead.id,
        });
      });
    });

    describe('lid qabuli: bir IP va qora ro‘yxat sozlamadan', () => {
      const geo = {
        ok: true,
        regionSoato: '1726',
        regionName: 'Toshkent shahri',
        districtSoato: '1726266',
        districtName: 'Yunusobod tumani',
        elchiRegionId: '1',
        elchiDistrictId: '10',
      };
      const intake = () =>
        new LeadIntakeService(
          db,
          db.getRepository(Stream),
          { get: jest.fn(async () => offerSnapshot('501')) } as never,
          new LeadAddressService(db, { send: jest.fn(() => of(geo)) } as never),
          new ConfigService({
            LEAD_PHONE_OPERATOR_CODES: '90,91,93,94,95,97,98,99',
          }),
          undefined,
          undefined,
          fraud(),
          undefined,
          settings,
        );
      const submit = (phone: string, ip = '203.0.113.7') =>
        intake().create({
          lead: {
            code: stream.code,
            name: 'Gulchehra',
            phone,
            regionSoato: '1726',
            districtSoato: '1726266',
            addressLine: 'Turkiston ko‘chasi, 27-uy',
            whereDeliver: CheckoutDeliveryDestination.ADDRESS,
            consentVersion: '2026-11-16',
          } as never,
          ip,
          userAgent: 'Mozilla/5.0',
        });

      it('spam_ip_max_leads = 2: uchinchi ariza tekshiruvga, hodisa oraliq daqiqasi sozlamadan', async () => {
        await set(K.SPAM_IP_MAX_LEADS, 2);
        await set(K.SPAM_IP_WINDOW_MINUTES, 30);
        await submit('+998901110001');
        await submit('+998901110002');
        const third = await submit('+998901110003');
        const lead = await db
          .getRepository(Lead)
          .findOneByOrFail({ id: third.leadId });
        expect(lead.reviewReason).not.toBeNull();
        const [incident] = await incidents(FraudRule.SPAM_IP);
        expect(incident.summary).toBe('Bir IP dan 30 daqiqada 3 ta ariza');
      });

      it('blacklist_rejections = 3: 2 rad etgan raqam ro‘yxatda emas, 3-raddan keyin — bor', async () => {
        const phone = '+998977654321';
        for (const productId of ['601', '602'])
          await addLead({
            phoneE164: phone,
            productId,
            status: LeadStatus.REJECTED,
            rejectReason: LeadRejectReason.OTHER,
          });
        const blacklist = new BlacklistService(db, settings);
        expect((await blacklist.list({ phone })).total).toBe(1); // sukut 2
        await set(K.BLACKLIST_REJECTIONS, 3);
        expect((await blacklist.list({ phone })).total).toBe(0);
        await addLead({
          phoneE164: phone,
          productId: '603',
          status: LeadStatus.REJECTED,
          rejectReason: LeadRejectReason.OTHER,
        });
        expect((await blacklist.list({ phone })).total).toBe(1);
      });
    });

    describe('TC4: GET affiliate/quality — faqat o‘z ma’lumoti', () => {
      it('yaroqli %, tasdiq %, sifat, ogohlantirishlar va choralar — boshqa sotuvchiniki yo‘q; davr va chegara sozlamadan', async () => {
        const other = await db.getRepository(Stream).save({
          code: 'zz9900',
          affiliateId: '43',
          productId: '501',
          salePrice: '189000',
        });
        // 42: 10 lid — 2 yaroqsiz, 1 dublikat, 3 tasdiq (yaroqli 70%, tasdiq 43%)
        for (let i = 0; i < 10; i++)
          await addLead({
            attempts: 1,
            status:
              i < 2
                ? LeadStatus.INVALID
                : i === 2
                  ? LeadStatus.MERGED
                  : i < 6
                    ? LeadStatus.CONFIRMED
                    : LeadStatus.REJECTED,
          });
        // tekshiruvdagi va natijasiz lidlar kirmaydi; 43 ning lidlari kirmaydi
        await addLead({ attempts: 0, status: LeadStatus.NEW });
        await addLead({
          streamId: other.id,
          affiliateId: '43',
          attempts: 1,
          status: LeadStatus.INVALID,
        });
        const f = fraud();
        for (const [affiliateId, streamId, reason] of [
          ['42', stream.id, 'Yaroqli lid past — ogohlantirish'],
          ['43', other.id, 'Boshqa sotuvchiga ogohlantirish'],
        ]) {
          const incident = await f.create('1', {
            rule: FraudRule.QUALITY,
            streamId,
            reason: 'Sifat',
          } as never);
          expect(incident.affiliateId).toBe(affiliateId);
          await f.decide('1', incident.id, {
            action: FraudActionType.WARN,
            reason,
          });
        }
        const measures = new AffiliateMeasuresService(
          db,
          new AdminSellerService(db, {} as never, settings),
          settings,
        );
        const now = soon();
        const q = await measures.quality({ affiliateId: '42' }, now);
        expect(q).toMatchObject({
          leads: 10,
          validLeads: 7,
          confirmed: 3,
          validRate: 70,
          confirmRate: 43,
          quality: AdminSellerQuality.NOT_RATED, // 50 dan kam
          rules: {
            windowDays: 7,
            minLeads: 50,
            validPercent: 60,
            confirmPercent: 25,
          },
          warnings: { total: 1, inPeriod: 1 },
          sanction: { kind: 'WARNING' },
          heldFees: { count: 0, amount: 0 },
          measuresTotal: 1,
        });
        expect(q.measures).toEqual([
          expect.objectContaining({
            action: FraudActionType.WARN,
            streamCode: 'k7Qm2x',
            reason: 'Yaroqli lid past — ogohlantirish',
          }),
        ]);
        // dalil, admin va mijoz ma’lumoti yo‘q
        const text = JSON.stringify(q);
        expect(text).not.toMatch(/\+998|Aziza|Turkiston|evidence|actorId/);
        expect(text).not.toContain('Boshqa sotuvchiga');

        // chegara sozlamadan: kamida 10 lid — baholanadi (OK); davr 14 kun
        await set(K.QUALITY_MIN_LEADS, 10);
        await set(K.QUALITY_WINDOW_DAYS, 14);
        const q2 = await measures.quality({ affiliateId: '42' }, soon());
        expect(q2.quality).toBe(AdminSellerQuality.OK);
        expect(q2.rules).toMatchObject({ windowDays: 14, minLeads: 10 });
        expect(q2.to.getTime() - q2.from.getTime()).toBe(14 * DAY);
        await set(K.QUALITY_MIN_CONFIRM_PERCENT, 50);
        expect(
          (await measures.quality({ affiliateId: '42' }, soon())).quality,
        ).toBe(AdminSellerQuality.LOW);
      });
    });
  },
);
