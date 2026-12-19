import { ConfigService } from '@nestjs/config';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AdminLeadTab,
  AffiliatePostbackEvent,
  CheckoutDeliveryDestination,
  FraudActionType,
  FraudRule,
  FraudSettingKey as K,
  LeadReviewDecision,
  LeadReviewReason,
  LeadSource,
  LeadStatus,
  SiteConfirmMode,
} from '@app/common';
import {
  offerSnapshot,
  openLeadTestDb,
  truncateLead,
  type LeadTestDb,
} from '../test/lead-test-db';
import {
  AffiliateApiKey,
  FraudIncident,
  Lead,
  LeadHistory,
  Stream,
} from './entities';
import { FraudService } from './fraud.service';
import { FraudSettingsService } from './fraud-settings.service';
import { LeadAddressService } from './lead-address.service';
import { LeadAdminService } from './lead-admin.service';
import { LeadIntakeService } from './lead-intake.service';
import { SiteOrderService } from './site-order.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;

const DEVICE = '3f9c2b7e-8d41-4c6a-9e0f-52a1d7b4c3e8';
const OTHER_DEVICE = 'fp_9Kq2LmXo71ZtVb3c';
const CONFIRM_URL = 'https://elchimarket.uz/buyurtma/tasdiq';

/**
 * BE-53 (LID-5) — haqiqiy PostgreSQL (hamma lead migratsiyasi): bir qurilmadan (`deviceId`) qisqa vaqtda ko‘p ariza
 * tekshiruvga tushadi (`DEVICE_RATE`), yo‘qolmaydi. TC1 (6-ariza, har xil IP), TC2 (`deviceId` siz — qoida yo‘q, API
 * lidida ham), TC3 (admin navbatga qo‘ydi), IP va qurilma birga, chegara sozlamadan, sayt buyurtmasi bilan bitta
 * hisob, parallel arizalar, BE-65 «bir qurilma» detektori `device_id` bilan va migratsiya (`run → revert → run`).
 *   TEST_DATABASE_URL=postgresql://.../marketplace_test npx jest lead-device-rate.integration --runInBand
 */
describeWithPostgres(
  'BE-53 bir qurilmadan ko‘p ariza — tekshiruvga (PostgreSQL)',
  () => {
    let testDb: LeadTestDb;
    let db: DataSource;
    let settings: FraudSettingsService;
    let stream: Stream;
    let seq = 0;
    /** «lid» postback hodisalari (`<lid>:<hodisa>`) — tekshiruvdagi arizaga yozilmasligi kerak. */
    const postbacks: string[] = [];

    const geo = {
      ok: true,
      regionSoato: '1726',
      regionName: 'Toshkent shahri',
      districtSoato: '1726266',
      districtName: 'Yunusobod tumani',
      elchiRegionId: '1',
      elchiDistrictId: '10',
    };
    const config = (extra: Record<string, string> = {}) =>
      new ConfigService({
        LEAD_PHONE_OPERATOR_CODES: '90,91,93,94,95,97,98,99',
        ...extra,
      });
    const postback = {
      enqueue: async (_m: unknown, lead: Lead, event: string) => {
        postbacks.push(`${lead.id}:${event}`);
      },
    };
    const fraud = () => new FraudService(db, undefined, settings);
    const address = () =>
      new LeadAddressService(db, { send: jest.fn(() => of(geo)) } as never);
    /** Katalog: sahifa (`get`), sayt (`list`, `orderSnapshotMany` — SMS da yetkazish summasi). */
    const catalog = {
      get: jest.fn(async () => offerSnapshot('501')),
      list: jest.fn(async ({ productIds }: { productIds: string[] }) =>
        productIds.map((id) => offerSnapshot(id)),
      ),
      orderSnapshotMany: jest.fn(async () => ({
        items: [],
        delivery: { mode: 'PARTIAL', shown: 50_000, elchiTariff: 60_000 },
      })),
    };
    const intake = (cfg = config()) =>
      new LeadIntakeService(
        db,
        db.getRepository(Stream),
        catalog as never,
        address(),
        cfg,
        postback as never,
        undefined,
        fraud(),
        undefined,
        settings,
      );
    const phone = () => `+99890${String(2000000 + ++seq)}`;
    /** Sotuvchi sahifasi formasi (`POST /leads`). */
    const submit = (
      extra: { deviceId?: unknown; ip?: string | null; phone?: string } = {},
    ) =>
      intake().create({
        lead: {
          code: stream.code,
          name: 'Gulchehra',
          phone: extra.phone ?? phone(),
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.ADDRESS,
          consentVersion: '2026-11-16',
          ...('deviceId' in extra ? { deviceId: extra.deviceId } : {}),
        } as never,
        // har ariza o‘z IP sidan (IP qoidasi aralashmasin), agar test o‘zi bermasa
        ip: extra.ip === undefined ? `198.51.100.${(seq % 250) + 1}` : extra.ip,
        userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile',
      });
    /** Saytdan buyurtma (`POST /storefront/orders`). */
    const siteOrder = (
      extra: Record<string, unknown> = {},
      ip = '192.0.2.10',
    ) => {
      const cfg = config({ SITE_ORDER_CONFIRM_URL: CONFIRM_URL });
      return new SiteOrderService(
        db,
        catalog as never,
        address(),
        intake(cfg),
        cfg,
      ).create({
        order: {
          name: 'Aziza',
          phone: phone(),
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.ADDRESS,
          confirmMode: SiteConfirmMode.SMS,
          consentVersion: '2026-11-16',
          ...extra,
        } as never,
        lines: [{ productId: '501', quantity: 1 }],
        ip,
        userAgent: 'Mozilla/5.0',
      });
    };
    const reload = (id: string) =>
      db.getRepository(Lead).findOneByOrFail({ id });
    const incidents = () =>
      db
        .getRepository(FraudIncident)
        .find({ where: { rule: FraudRule.SPAM_IP }, order: { id: 'ASC' } });
    const set = (key: K, value: number) =>
      settings.set({
        key,
        value,
        actorId: '1',
        comment: 'Sinov: qurilma chegarasi',
      });
    const admin = () =>
      new LeadAdminService(
        db.getRepository(Lead),
        {
          get: jest.fn(async () => offerSnapshot('501')),
          list: jest.fn(async () => [offerSnapshot('501')]),
        } as never,
        { geoNames: async () => new Map<string, string>() } as never,
        undefined,
        undefined,
        postback as never,
        undefined,
        fraud(),
      );
    /** Arizalarni oraliqdan tashqariga surish (daqiqa oldin). */
    const ageLeads = (minutes: number) =>
      db.query(
        `UPDATE lead.lead SET created_at = now() - make_interval(mins => $1)`,
        [minutes],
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
      // migratsiya qatorlari qoladi (boshlang‘ich), testlar qo‘shganlari — o‘chadi
      await db.query(
        `DELETE FROM lead.fraud_setting WHERE changed_by IS NOT NULL`,
      );
      postbacks.length = 0;
      settings = new FraudSettingsService(db, {
        resolve: async () => (id: string) => `#${id}`,
      } as never);
      stream = await db.getRepository(Stream).save({
        code: 'k7Qm2x',
        affiliateId: '42',
        productId: '501',
        salePrice: '189000',
      });
    });

    it('migratsiya: qurilma kalitlari boshlang‘ich qiymat bilan (IP qoidasi bilan bir xil), SPAM_IP guruhida', async () => {
      const list = await settings.list();
      expect(
        list
          .filter((s) => s.group === 'SPAM_IP')
          .map((s) => [s.key, s.value, s.current?.changedBy]),
      ).toEqual([
        [K.SPAM_IP_MAX_LEADS, 5, null],
        [K.SPAM_IP_WINDOW_MINUTES, 10, null],
        [K.SPAM_DEVICE_MAX_LEADS, 5, null],
        [K.SPAM_DEVICE_WINDOW_MINUTES, 10, null],
      ]);
      expect(await settings.rulesAt()).toMatchObject({
        spamDeviceMaxLeads: 5,
        spamDeviceWindowMinutes: 10,
      });
    });

    it('TC1: bir deviceId dan 10 daqiqada 6-ariza (har xil IP) → DEVICE_RATE; ariza yo‘qolmaydi, «lid» hodisasi yo‘q; firibgarlik markazida hodisa', async () => {
      const first: string[] = [];
      for (let i = 0; i < 5; i++)
        first.push((await submit({ deviceId: DEVICE })).leadId);
      for (const id of first)
        expect(await reload(id)).toMatchObject({
          deviceId: DEVICE,
          reviewReason: null,
        });

      const sixth = await submit({ deviceId: DEVICE, ip: '203.0.113.77' });
      expect(sixth.duplicate).toBe(false);
      const lead = await reload(sixth.leadId);
      expect(lead).toMatchObject({
        status: LeadStatus.NEW,
        deviceId: DEVICE,
        ip: '203.0.113.77',
        reviewReason: LeadReviewReason.DEVICE_RATE,
      });
      const [history] = await db
        .getRepository(LeadHistory)
        .findBy({ leadId: lead.id });
      expect(history.note).toBe(
        'Sotuvchi sahifasidan ariza — tekshiruvga: bir qurilmadan ko‘p ariza',
      );
      // SOT-5: tekshiruvdagi arizaga «lid» hodisasi yozilmaydi; oldingi 5 tasiga — yozilgan
      expect(postbacks).toEqual(
        first.map((id) => `${id}:${AffiliatePostbackEvent.LEAD}`),
      );

      const [incident] = await incidents();
      expect(incident).toMatchObject({
        subjectKey: `device:${DEVICE}`,
        affiliateId: '42',
        streamId: stream.id,
        summary: 'Bir qurilmadan 10 daqiqada 6 ta ariza',
        evidence: expect.objectContaining({
          match: 'DEVICE',
          deviceId: DEVICE,
          leadsInWindow: 6,
          windowMinutes: 10,
          lastLeadId: lead.id,
        }),
      });
      const [hold] = (await fraud().actions({})).items;
      expect(hold).toMatchObject({
        action: FraudActionType.REVIEW_HOLD,
        rule: FraudRule.SPAM_IP,
        targetType: 'DEVICE',
        target: DEVICE,
      });

      // 7-ariza: yana tekshiruvga, hodisa bitta (yangilanadi)
      const seventh = await submit({ deviceId: DEVICE });
      expect((await reload(seventh.leadId)).reviewReason).toBe(
        LeadReviewReason.DEVICE_RATE,
      );
      const all = await incidents();
      expect(all).toHaveLength(1);
      expect(all[0].summary).toBe('Bir qurilmadan 10 daqiqada 7 ta ariza');
      // boshqa qurilma — o‘z hisobi
      const other = await submit({ deviceId: OTHER_DEVICE });
      expect((await reload(other.leadId)).reviewReason).toBeNull();
    });

    it('oraliqdan (10 daqiqa) eski arizalar sanalmaydi', async () => {
      for (let i = 0; i < 5; i++) await submit({ deviceId: DEVICE });
      await ageLeads(11);
      const next = await submit({ deviceId: DEVICE });
      expect((await reload(next.leadId)).reviewReason).toBeNull();
      expect(await incidents()).toEqual([]);
    });

    it('TC2: deviceId siz ariza — qurilma qoidasi qo‘llanmaydi (sahifa ham, API ham); noto‘g‘ri ID bazaga yozilmaydi', async () => {
      for (let i = 0; i < 7; i++) {
        const res = await submit({ deviceId: i % 2 ? '' : undefined });
        expect(await reload(res.leadId)).toMatchObject({
          deviceId: null,
          reviewReason: null,
        });
      }
      // gateway chetlab o‘tilgan RPC: format buzilgan ID — qurilma yo‘q deb qabul qilinadi
      for (let i = 0; i < 6; i++) {
        const res = await submit({ deviceId: 'qurilma 1' });
        expect((await reload(res.leadId)).deviceId).toBeNull();
      }
      // API lidi (BE-43): sotuvchi serveridan, qurilma maydoni yo‘q — yuborilsa ham e’tiborsiz
      const key = await db.getRepository(AffiliateApiKey).save({
        affiliateId: '42',
        keyHash: 'x'.repeat(64),
        keyPrefix: 'elk_test',
      });
      for (let i = 0; i < 6; i++) {
        const res = await intake().createFromApi({
          apiKey: { id: key.id, affiliateId: '42' },
          idempotencyKey: null,
          lead: {
            code: stream.code,
            name: 'Aziza',
            phone: phone(),
            deviceId: DEVICE,
          } as never,
          ip: '203.0.113.200',
          userAgent: 'curl/8',
        });
        expect(await reload(res.leadId)).toMatchObject({
          source: LeadSource.API,
          deviceId: null,
          reviewReason: null,
        });
      }
      expect(await incidents()).toEqual([]);
    });

    it('IP va qurilma birga: faqat IP oshsa — IP_RATE; ikkalasi oshsa — IP_RATE, izohda ikkalasi, ikkala hodisa', async () => {
      const ip = '203.0.113.7';
      // 5 ta ariza bir IP va bir qurilmadan
      for (let i = 0; i < 5; i++) await submit({ deviceId: DEVICE, ip });
      const both = await submit({ deviceId: DEVICE, ip });
      const lead = await reload(both.leadId);
      expect(lead.reviewReason).toBe(LeadReviewReason.IP_RATE);
      const [history] = await db
        .getRepository(LeadHistory)
        .findBy({ leadId: lead.id });
      expect(history.note).toBe(
        'Sotuvchi sahifasidan ariza — tekshiruvga: bir IP dan ko‘p ariza va bir qurilmadan ko‘p ariza',
      );
      expect((await incidents()).map((i) => i.subjectKey).sort()).toEqual([
        `device:${DEVICE}`,
        `ip:${ip}`,
      ]);

      // shu IP dan boshqa qurilma (yoki qurilmasiz) — IP qoidasi o‘zi
      const ipOnly = await submit({ deviceId: OTHER_DEVICE, ip });
      expect(await reload(ipOnly.leadId)).toMatchObject({
        reviewReason: LeadReviewReason.IP_RATE,
        deviceId: OTHER_DEVICE,
      });
      const [ipOnlyHistory] = await db
        .getRepository(LeadHistory)
        .findBy({ leadId: ipOnly.leadId });
      expect(ipOnlyHistory.note).toBe(
        'Sotuvchi sahifasidan ariza — tekshiruvga: bir IP dan ko‘p ariza',
      );
    });

    it('chegara sozlamadan: spam_device_max_leads = 2, oraliq 30 daqiqa — 3-ariza tekshiruvga; IP chegarasi o‘zgarmaydi', async () => {
      await set(K.SPAM_DEVICE_MAX_LEADS, 2);
      await set(K.SPAM_DEVICE_WINDOW_MINUTES, 30);
      await submit({ deviceId: DEVICE });
      await submit({ deviceId: DEVICE });
      await ageLeads(20); // 30 daqiqalik oraliq ichida
      const third = await submit({ deviceId: DEVICE });
      expect((await reload(third.leadId)).reviewReason).toBe(
        LeadReviewReason.DEVICE_RATE,
      );
      const [incident] = await incidents();
      expect(incident.summary).toBe('Bir qurilmadan 30 daqiqada 3 ta ariza');
      expect((await settings.rulesAt()).spamIpMaxLeads).toBe(5);
    });

    it('sayt buyurtmasi: sahifa arizalari bilan bitta hisob — 6-ariza DEVICE_RATE, SMS o‘rniga qo‘ng‘iroq; deviceId siz — qoida yo‘q', async () => {
      for (let i = 0; i < 5; i++) await submit({ deviceId: DEVICE });
      const held = await siteOrder({ deviceId: DEVICE });
      expect(held.confirmMode).toBe(SiteConfirmMode.CALL);
      expect(await reload(held.leadId)).toMatchObject({
        source: LeadSource.SITE,
        deviceId: DEVICE,
        reviewReason: LeadReviewReason.DEVICE_RATE,
      });
      const [history] = await db
        .getRepository(LeadHistory)
        .findBy({ leadId: held.leadId });
      expect(history.note).toBe(
        'Saytdan buyurtma: 1 xil tovar, tasdiqlash — qo‘ng‘iroq. tekshiruvga: bir qurilmadan ko‘p ariza',
      );
      // qurilmasiz sayt buyurtmasi — SMS bilan (tekshiruvsiz)
      const plain = await siteOrder({}, '192.0.2.11');
      expect(plain.confirmMode).toBe(SiteConfirmMode.SMS);
      expect(await reload(plain.leadId)).toMatchObject({
        deviceId: null,
        reviewReason: null,
      });
    });

    it('parallel arizalar bir qurilmadan: qulf — aniq 5 tasi navbatga, qolgan 2 tasi tekshiruvga', async () => {
      const results = await Promise.all(
        Array.from({ length: 7 }, () => submit({ deviceId: DEVICE })),
      );
      const leads = await Promise.all(results.map((r) => reload(r.leadId)));
      expect(
        leads.filter((l) => l.reviewReason === LeadReviewReason.DEVICE_RATE),
      ).toHaveLength(2);
      expect(leads.filter((l) => l.reviewReason === null)).toHaveLength(5);
    });

    it('TC3: admin ro‘yxatida sabab va qurilma; «navbatga» — lid navbatda, «lid» hodisasi endi, choralar tarixida sabab', async () => {
      for (let i = 0; i < 5; i++) await submit({ deviceId: DEVICE });
      const { leadId } = await submit({ deviceId: DEVICE, ip: '203.0.113.9' });
      const review = await admin().list(
        { tab: AdminLeadTab.REVIEW },
        { admin: true },
      );
      expect(review.items).toEqual([
        expect.objectContaining({
          id: leadId,
          inReview: true,
          reviewReason: LeadReviewReason.DEVICE_RATE,
          deviceId: DEVICE,
          ip: '203.0.113.9',
          device: 'Android · Chrome',
        }),
      ]);
      expect(review.counts.REVIEW).toBe(1);
      // nazoratchiga tekshiruvdagi ariza ko‘rinmaydi; navbatdagi arizada sabab va qurilma — null
      const supervisor = await admin().list({}, { admin: false });
      expect(supervisor.items.map((i) => i.id)).not.toContain(leadId);
      expect(supervisor.items[0]).toMatchObject({
        reviewReason: null,
        deviceId: null,
      });

      postbacks.length = 0;
      const res = await admin().review('7', {
        leadIds: [leadId],
        decision: LeadReviewDecision.QUEUE,
        reason: 'Oila a’zolari bitta telefondan',
      });
      expect(res.done).toBe(1);
      const lead = await reload(leadId);
      expect(lead).toMatchObject({
        status: LeadStatus.NEW,
        reviewReason: null,
        deviceId: DEVICE,
      });
      expect(lead.nextAttemptAt).not.toBeNull();
      expect(postbacks).toEqual([`${leadId}:${AffiliatePostbackEvent.LEAD}`]);
      const active = await admin().list(
        { tab: AdminLeadTab.ACTIVE },
        { admin: true },
      );
      expect(active.items.find((i) => i.id === leadId)).toMatchObject({
        inReview: false,
        reviewReason: null,
        deviceId: null,
        queuePosition: expect.any(Number),
      });
      const decision = (await fraud().actions({})).items.find(
        (a) => a.action === FraudActionType.REVIEW_QUEUE,
      );
      expect(decision).toMatchObject({
        action: FraudActionType.REVIEW_QUEUE,
        rule: FraudRule.SPAM_IP,
        target: leadId,
        actorId: '7',
        evidence: {
          leadId,
          deviceId: DEVICE,
          reviewReason: LeadReviewReason.DEVICE_RATE,
        },
      });
    });

    it('BE-65 «bir qurilma» detektori: device_id bor lidlar IP va brauzer o‘zgarsa ham bitta qurilma', async () => {
      for (const [ip, ua] of [
        ['198.51.100.1', 'Mozilla/5.0 (iPhone) Instagram'],
        ['198.51.100.2', 'Mozilla/5.0 (iPhone) Safari'],
        ['10.0.0.3', 'Mozilla/5.0 (iPhone) Telegram'],
      ])
        await db.getRepository(Lead).save(
          db.getRepository(Lead).create({
            source: LeadSource.LANDING,
            streamId: stream.id,
            affiliateId: '42',
            productId: '501',
            name: 'Aziza',
            phoneE164: phone(),
            regionSoato: '1726',
            districtSoato: '1726266',
            addressLine: 'Turkiston ko‘chasi, 27-uy',
            whereDeliver: CheckoutDeliveryDestination.ADDRESS,
            salePrice: '189000',
            status: LeadStatus.NEW,
            ip,
            userAgent: ua,
            deviceId: DEVICE,
          }),
        );
      const f = fraud();
      expect(await f.detectSameDevice(new Date(Date.now() + 1_000))).toBe(1);
      const [incident] = await db
        .getRepository(FraudIncident)
        .findBy({ rule: FraudRule.SELF_ORDER });
      expect(incident.subjectKey).toMatch(/^device:42:[0-9a-f]{32}$/);
      expect(incident.evidence).toMatchObject({
        match: 'SAME_DEVICE',
        deviceId: DEVICE,
        phones: 3,
        leads: 3,
      });
    });

    it('migratsiya: review_reason cheklovi DEVICE_RATE ni qabul qiladi; revert (DEVICE_RATE → IP_RATE, ustun va sozlama o‘chadi) va qayta run', async () => {
      for (let i = 0; i < 6; i++) await submit({ deviceId: DEVICE });
      await expect(
        db.query(`UPDATE lead.lead SET review_reason = 'NOMA’LUM'`),
      ).rejects.toThrow(/chk_lead_lead_review_reason/);

      const idx = db.migrations.findIndex(
        (m) => m.name === 'LeadDeviceId1800000010653',
      );
      expect(idx).toBeGreaterThanOrEqual(0);
      for (let i = idx; i < db.migrations.length; i++)
        await db.undoLastMigration();
      const column = () =>
        db.query(
          `SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'lead' AND table_name = 'lead' AND column_name = 'device_id'`,
        ) as Promise<unknown[]>;
      expect(await column()).toEqual([]);
      expect(
        await db.query(
          `SELECT review_reason AS r, count(*)::int AS n FROM lead.lead GROUP BY 1 ORDER BY 1 NULLS FIRST`,
        ),
      ).toEqual([
        { r: null, n: 5 },
        { r: 'IP_RATE', n: 1 },
      ]);
      expect(
        await db.query(
          `SELECT count(*)::int AS n FROM lead.fraud_setting WHERE key LIKE 'spam_device_%'`,
        ),
      ).toEqual([{ n: 0 }]);
      await expect(
        db.query(`UPDATE lead.lead SET review_reason = 'DEVICE_RATE'`),
      ).rejects.toThrow(/chk_lead_lead_review_reason/);

      await db.runMigrations();
      expect(await column()).toHaveLength(1);
      expect(
        await db.query(
          `SELECT key, value FROM lead.fraud_setting WHERE key LIKE 'spam_device_%' ORDER BY key`,
        ),
      ).toEqual([
        { key: 'spam_device_max_leads', value: 5 },
        { key: 'spam_device_window_minutes', value: 10 },
      ]);
      const [{ indexdef }] = (await db.query(
        `SELECT indexdef FROM pg_indexes WHERE schemaname = 'lead' AND indexname = 'idx_lead_lead_device_created'`,
      )) as Array<{ indexdef: string }>;
      expect(indexdef).toMatch(
        /\(device_id, created_at\) WHERE \(device_id IS NOT NULL\)/,
      );
    });
  },
);
