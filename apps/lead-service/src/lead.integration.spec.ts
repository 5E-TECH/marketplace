import { Client } from 'pg';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { of, throwError } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  AffiliateOfferSort,
  AffiliatePostbackEvent,
  LeadOrderStatus,
  AffiliateStreamStatus,
  CatalogOfferSnapshot,
  CheckoutDeliveryDestination,
  LandingPageState,
  LEAD_EVENTS,
  LeadErrorCode,
  LeadOutcome,
  OperatorWorkState,
  OutboxEvent,
  OutboxStatus,
  LeadReviewReason,
  StreamTemplate,
  verifyHmacSha256,
  encryptSecret,
  LeadSource,
  LeadStatus,
  LeadVariant,
  SharedRateLimiter,
} from '@app/common';
import {
  AffiliateApiKey,
  Click,
  LEAD_ENTITIES,
  Lead,
  LeadAttempt,
  LeadHistory,
  OfferContent,
  Stream,
} from './entities';
import { LandingService } from './landing.service';
import { LeadAddressService } from './lead-address.service';
import { HONEYPOT_LEAD_ID, LeadIntakeService } from './lead-intake.service';
import { LeadAdminService } from './lead-admin.service';
import { LeadOrderService } from './lead-order.service';
import { orderEvent } from '../../finance-service/src/ledger/order-events.samples';
import { PostbackService } from './postback.service';
import { ApiKeyService, hashApiKey } from './api-key.service';
import { AddApiLeads1795132800000 } from './migrations/1795132800000-add-api-leads';
import { AddLeadStats1795564800000 } from './migrations/1795564800000-add-lead-stats';
import { AddCapiFields1795651200000 } from './migrations/1795651200000-add-capi-fields';
import { AddFraudCenter1795824000000 } from './migrations/1795824000000-add-fraud-center';
import { SiteOrder1798070400000 } from './migrations/1798070400000-site-order';
import { OperatorStateSince1798416000000 } from './migrations/1798416000000-operator-state-since';
import { Telephony1798675200000 } from './migrations/1798675200000-telephony';
import { LeadUpsell1799366400000 } from './migrations/1799366400000-lead-upsell';
import { OperatorBonus1799452800000 } from './migrations/1799452800000-operator-bonus';
import { AdminStreamStop1799539200000 } from './migrations/1799539200000-admin-stream-stop';
import { BlacklistRelease1800000006400 } from './migrations/1800000006400-blacklist-release';
import { OfferScriptRu1800000010090 } from './migrations/1800000010090-offer-script-ru';
import { UserNamesClient } from './user-names.client';
import { LeadCardService } from './lead-card.service';
import { LeadOutboxRelayService } from './lead-outbox-relay.service';
import { LeadQueueService } from './lead-queue.service';
import { LeadStatsService } from './lead-stats.service';
import {
  OperatorWorkplaceService,
  tashkentToday,
} from './operator-workplace.service';
import { clampToCallWindow, nextDayAt, retryAt } from './lead-schedule';
import { AddLeadQueue1795046400000 } from './migrations/1795046400000-add-lead-queue';
import { OfferService } from './offer.service';
import { PlatformStatsService } from './platform-stats.service';
import { StreamService } from './stream.service';
import { CreateOfferContent1794873600000 } from './migrations/1794873600000-create-offer-content';
import { AddLeadReview1794960000000 } from './migrations/1794960000000-add-lead-review';
import { CreateLeadTables1794787200000 } from './migrations/1794787200000-create-lead-tables';
import { Be141LeadLinks1800000141000 } from './migrations/1800000141000-be141-lead-links';
import { PostbackTestDetail1800000010310 } from './migrations/1800000010310-postback-test-detail';
import { Be81BonusEmployment1800000140081 } from './migrations/1800000140081-be81-bonus-employment';
import { OperatorSaleBonus1800000010651 } from './migrations/1800000010651-operator-sale-bonus';
import { LeadDeviceId1800000010653 } from './migrations/1800000010653-lead-device-id';
import { LandingVersion1800000010700 } from './migrations/1800000010700-landing-version';
import { DeliveryTest1800000010760 } from './migrations/1800000010760-delivery-test';
import { Be108MarketingConsent1800000010808 } from './migrations/1800000010808-be108-marketing-consent';
import { OperatorShift1800000010880 } from './migrations/1800000010880-operator-shift';
import { CallRecordingRetention1800000005210 } from './migrations/1800000005210-call-recording-retention';
import { StreamDistribution1800000010915 } from './migrations/1800000010915-stream-distribution';
import { Be111TiktokEvents1800000011100 } from './migrations/1800000011100-be111-tiktok-events';
import { Be109RepeatCampaign1800000109000 } from './migrations/1800000109000-be109-repeat-campaign';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
/** lead sxemasini qayta yaratadigan integratsiya testlari parallel workerda bir-birini buzmasin (BE-31). */
const LEAD_SCHEMA_TEST_LOCK = 2_304_002;
let schemaLock: Client | undefined;

/**
 * BE-10 — haqiqiy PostgreSQL ustida. Faqat `lead` sxemasiga tegadi.
 *   TEST_DATABASE_URL=postgresql://.../marketplace_test npx jest lead.integration
 */
describeWithPostgres('lead-service sxemasi PostgreSQL (BE-10)', () => {
  let db: DataSource;

  const newStream = () =>
    db.getRepository(Stream).save({
      code: 'k7Qm2x',
      affiliateId: '42',
      productId: '501',
      salePrice: '189000',
    });

  const landingLead = (streamId: string, extra: Partial<Lead> = {}) =>
    db.getRepository(Lead).create({
      source: LeadSource.LANDING,
      streamId,
      affiliateId: '42',
      productId: '501',
      name: 'Aziza',
      phoneE164: '+998901234567',
      regionSoato: '1726',
      districtSoato: '1726266',
      addressLine: 'Turkiston ko‘chasi, 27-uy',
      whereDeliver: CheckoutDeliveryDestination.CENTER,
      salePrice: '189000',
      ...extra,
    });

  beforeAll(async () => {
    if (!new URL(testDatabaseUrl!).pathname.toLowerCase().includes('test'))
      throw new Error(
        'TEST_DATABASE_URL faqat nomida "test" bor alohida bazaga ishora qilishi kerak',
      );
    db = new DataSource({
      type: 'postgres',
      url: testDatabaseUrl,
      schema: 'lead',
      entities: LEAD_ENTITIES,
      migrations: [
        CreateLeadTables1794787200000,
        CreateOfferContent1794873600000,
        AddLeadReview1794960000000,
        AddLeadQueue1795046400000,
        AddApiLeads1795132800000,
        AddLeadStats1795564800000,
        AddCapiFields1795651200000,
        AddFraudCenter1795824000000,
        SiteOrder1798070400000,
        OperatorStateSince1798416000000,
        Telephony1798675200000,
        LeadUpsell1799366400000,
        OperatorBonus1799452800000,
        AdminStreamStop1799539200000,
        BlacklistRelease1800000006400, // BE-64
        OfferScriptRu1800000010090, // BE-90: offer_content.call_script_ru
        PostbackTestDetail1800000010310, // BE-25 / FE-28
        OperatorSaleBonus1800000010651, // BE-51: operator statistikasi sotuv bonusini o‘qiydi
        Be81BonusEmployment1800000140081, // BE-81: bonus hisobidagi `employment_checked`
        LeadDeviceId1800000010653, // BE-53: Lead entity’dagi `device_id` ustuni
        LandingVersion1800000010700, // BE-116: ochiq sahifa tasdiqlangan landing bloklarini o‘qiydi
        DeliveryTest1800000010760, // BE-102: Lead entity’dagi sinov va `platform_income` ustunlari
        Be108MarketingConsent1800000010808, // BE-108: TRUNCATE LEAD_ENTITIES va lid qabulidagi rozilik jadvali
        OperatorShift1800000010880, // BE-88: smena va holat jurnali (LEAD_ENTITIES da)
        CallRecordingRetention1800000005210, // BE-52: Call entity’dagi muddat/nizo ustunlari va call_recording
        StreamDistribution1800000010915, // BE-82: stream.distribution_mode, stream_operator, seller_operator
        Be111TiktokEvents1800000011100, // BE-111: stream va click ustunlari, tiktok_delivery
        Be109RepeatCampaign1800000109000, // BE-109: TRUNCATE LEAD_ENTITIES
        Be141LeadLinks1800000141000, // BE-141: Lead entity’dagi guruh va «Takror» ustunlari
      ],
      synchronize: false,
      logging: false,
    });
    schemaLock = new Client({ connectionString: testDatabaseUrl });
    await schemaLock.connect();
    await schemaLock.query('SELECT pg_advisory_lock($1)', [
      LEAD_SCHEMA_TEST_LOCK,
    ]);
    await db.initialize();
    // TC2: toza bazada migratsiya boshidan oxirigacha o‘tadi
    await db.query('DROP SCHEMA IF EXISTS lead CASCADE');
    await db.query('CREATE SCHEMA lead');
    await db.runMigrations();
  }, 300_000);

  afterAll(async () => {
    if (db?.isInitialized) {
      await db.query('DROP SCHEMA IF EXISTS lead CASCADE');
      await db.destroy();
    }
    await schemaLock?.end(); // sessiya yopilsa qulf bo‘shaydi
  });

  beforeEach(async () => {
    await db.query(
      `TRUNCATE ${LEAD_ENTITIES.map((e) => `lead.${db.getMetadata(e).tableName}`).join(', ')} RESTART IDENTITY CASCADE`,
    );
  });

  it('TC2: migratsiyadan keyin entity lar bazaga mos (yozish va o‘qish)', async () => {
    const stream = await newStream();
    const click = await db.getRepository(Click).save({
      streamId: stream.id,
      variant: LeadVariant.S1,
      utmSource: 'facebook',
      ip: '203.0.113.7',
    });
    const lead = await db
      .getRepository(Lead)
      .save(
        landingLead(stream.id, { clickId: click.id, variant: LeadVariant.S1 }),
      );
    await db.getRepository(LeadHistory).save({
      leadId: lead.id,
      toStatus: LeadStatus.NEW,
    });

    const read = await db.getRepository(Lead).findOneByOrFail({ id: lead.id });
    expect(read).toMatchObject({
      status: LeadStatus.NEW,
      quantity: 1,
      attempts: 0,
      variant: 's1',
      regionSoato: '1726',
      whereDeliver: 'CENTER',
      isDeleted: false,
    });
    // Migratsiyada bor, entity da yo‘q ustun qolmasin
    for (const entity of LEAD_ENTITIES) {
      const meta = db.getMetadata(entity);
      const cols: { column_name: string }[] = await db.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'lead' AND table_name = $1`,
        [meta.tableName],
      );
      expect(cols.map((c) => c.column_name).sort()).toEqual(
        meta.columns.map((c) => c.databaseName).sort(),
      );
    }
  });

  it('TC3: operator navbati so‘rovi indeksdan foydalanadi', async () => {
    const stream = await newStream();
    const rows = Array.from({ length: 2000 }, (_, i) =>
      landingLead(stream.id, {
        phoneE164: `+99890${String(1000000 + i)}`,
        status: i % 50 === 0 ? LeadStatus.NEW : LeadStatus.CONFIRMED,
        nextAttemptAt: new Date(Date.UTC(2026, 11, 1, 0, i % 60)),
      }),
    );
    await db.getRepository(Lead).save(rows, { chunk: 500 });
    await db.query('ANALYZE lead.lead');
    const plan: { 'QUERY PLAN': string }[] = await db.query(
      `EXPLAIN SELECT id FROM lead.lead
       WHERE status = 'NEW' AND next_attempt_at <= now()
       ORDER BY next_attempt_at LIMIT 1`,
    );
    expect(plan.map((r) => r['QUERY PLAN']).join('\n')).toContain(
      'idx_lead_lead_status_next_attempt',
    );
  });

  it('TC4: click va lid variant — s1, s3 yoki bo‘sh; boshqa qiymat rad', async () => {
    const stream = await newStream();
    for (const variant of [LeadVariant.S1, LeadVariant.S3, null]) {
      await expect(
        db.getRepository(Click).save({ streamId: stream.id, variant }),
      ).resolves.toBeDefined();
      await expect(
        db.getRepository(Lead).save(
          landingLead(stream.id, {
            variant,
            phoneE164: `+99890${variant === null ? '0000000' : variant === LeadVariant.S1 ? '1111111' : '3333333'}`,
          }),
        ),
      ).resolves.toBeDefined();
    }
    await expect(
      db.query(
        `INSERT INTO lead.click (stream_id, variant) VALUES ($1, 's2')`,
        [stream.id],
      ),
    ).rejects.toThrow(/chk_lead_click_variant/);
    await expect(
      db
        .getRepository(Lead)
        .save(landingLead(stream.id, { variant: 's2' as LeadVariant })),
    ).rejects.toThrow(/chk_lead_lead_variant/);
  });

  it('sotuvchi sahifasi lidida manzil bo‘lmasa baza rad etadi; API lidida majburiy emas', async () => {
    const stream = await newStream();
    await expect(
      db
        .getRepository(Lead)
        .save(landingLead(stream.id, { addressLine: null })),
    ).rejects.toThrow(/chk_lead_lead_address_required/);
    await expect(
      db.getRepository(Lead).save(
        landingLead(stream.id, {
          source: LeadSource.API,
          regionSoato: null,
          districtSoato: null,
          addressLine: null,
          whereDeliver: null,
        }),
      ),
    ).resolves.toBeDefined();
  });

  it('REJECTED sababsiz yozilmaydi', async () => {
    const stream = await newStream();
    await expect(
      db
        .getRepository(Lead)
        .save(landingLead(stream.id, { status: LeadStatus.REJECTED })),
    ).rejects.toThrow(/chk_lead_lead_rejected_reason/);
  });
  describe('BE-38: operator manzilni tasdiqlaydi yoki tuzatadi', () => {
    const resolution = {
      ok: true,
      regionSoato: '1726',
      regionName: 'Toshkent shahri',
      districtSoato: '1726266',
      districtName: 'Yunusobod tumani',
      elchiRegionId: '1',
      elchiDistrictId: '10',
    };
    const makeService = (result: unknown = resolution) =>
      new LeadAddressService(db, { send: jest.fn(() => of(result)) } as never);
    const formAddress = {
      regionSoato: '1726',
      districtSoato: '1726266',
      addressLine: 'Turkiston ko‘chasi, 27-uy',
      whereDeliver: CheckoutDeliveryDestination.CENTER,
    };
    const addressHistory = (leadId: string) =>
      db.getRepository(LeadHistory).find({
        where: { leadId },
        order: { id: 'ASC' },
      });

    it('o‘zgarishsiz saqlash — tasdiq: faqat tasdiq yozuvi, «tuzatdi» belgisi yo‘q', async () => {
      const stream = await newStream();
      const lead = await db.getRepository(Lead).save(landingLead(stream.id));
      const result = await makeService().confirmByOperator(
        lead.id,
        '41',
        formAddress,
      );
      expect(result).toMatchObject({
        regionName: 'Toshkent shahri',
        districtName: 'Yunusobod tumani',
        editedByOperator: false,
      });
      const saved = await db
        .getRepository(Lead)
        .findOneByOrFail({ id: lead.id });
      expect(saved.addressConfirmedBy).toBe('41');
      expect(saved.addressConfirmedAt).toBeInstanceOf(Date);
      const rows = await addressHistory(lead.id);
      expect(rows.map((r) => r.field)).toEqual(['address_confirmed_at']);
    });

    it('TC0: «Markazgacha» → «Eshikkacha»: where_deliver yangilandi, eski qiymat tarixda', async () => {
      const stream = await newStream();
      const lead = await db.getRepository(Lead).save(landingLead(stream.id));
      await makeService().confirmByOperator(lead.id, '41', {
        ...formAddress,
        whereDeliver: CheckoutDeliveryDestination.ADDRESS,
      });
      const saved = await db
        .getRepository(Lead)
        .findOneByOrFail({ id: lead.id });
      expect(saved.whereDeliver).toBe('ADDRESS');
      const change = (await addressHistory(lead.id)).find(
        (r) => r.field === 'where_deliver',
      );
      expect(change).toMatchObject({
        actorId: '41',
        oldValue: { value: 'CENTER' },
        newValue: { value: 'ADDRESS' },
        fromStatus: LeadStatus.NEW,
        toStatus: LeadStatus.NEW,
      });
    });

    it('TC5: ko‘cha/uy tuzatildi — eski va yangi qiymat, tasdiqlovchi shu operator, keyingi tasdiqda ham «tuzatdi»', async () => {
      const stream = await newStream();
      const lead = await db.getRepository(Lead).save(landingLead(stream.id));
      const first = await makeService().confirmByOperator(lead.id, '41', {
        ...formAddress,
        addressLine: 'Turkiston ko‘chasi, 29-uy',
      });
      expect(first.editedByOperator).toBe(true);
      const change = (await addressHistory(lead.id)).find(
        (r) => r.field === 'address_line',
      );
      expect(change).toMatchObject({
        oldValue: { value: 'Turkiston ko‘chasi, 27-uy' },
        newValue: { value: 'Turkiston ko‘chasi, 29-uy' },
      });
      const again = await makeService().confirmByOperator(lead.id, '42', {
        ...formAddress,
        addressLine: 'Turkiston ko‘chasi, 29-uy',
      });
      expect(again.editedByOperator).toBe(true);
      const saved = await db
        .getRepository(Lead)
        .findOneByOrFail({ id: lead.id });
      expect(saved.addressConfirmedBy).toBe('42');
    });

    it('BE-25 (FE-09 TC5): kartada bitta saqlash — bitta yozuv, eski va yangi qiymat nomi bilan; o‘zgarishsiz tasdiq — bo‘sh ro‘yxat', async () => {
      const stream = await newStream();
      const lead = await db.getRepository(Lead).save(landingLead(stream.id));
      const tree = [
        {
          satoCode: '1726',
          name: 'Toshkent shahri',
          districts: [
            { satoCode: '1726266', name: 'Yunusobod tumani' },
            { satoCode: '1726262', name: 'Chilonzor tumani' },
          ],
        },
      ];
      const card = async (geoWorks = true, names = true) =>
        new LeadCardService(
          db.getRepository(Lead),
          db.getRepository(LeadAttempt),
          db.getRepository(LeadHistory),
          db.getRepository(OfferContent),
          { get: async () => null, list: async () => [] } as never,
          {
            send: () => throwError(() => new Error('katalog yo‘q')),
          } as never,
          {
            send: ({ cmd }: { cmd: string }) =>
              cmd === 'integration.geo.region-tree'
                ? geoWorks
                  ? of(tree)
                  : throwError(() => new Error('geo yo‘q'))
                : of(resolution),
          } as never,
          names
            ? new UserNamesClient({
                send: () =>
                  of([{ id: '41', name: 'Dilnoza R.', role: 'OPERATOR_LEAD' }]),
              } as never)
            : undefined,
        ).build(await db.getRepository(Lead).findOneByOrFail({ id: lead.id }));
      await makeService().confirmByOperator(lead.id, '41', formAddress);
      await makeService().confirmByOperator(lead.id, '41', {
        ...formAddress,
        districtSoato: '1726262',
        addressLine: 'Bunyodkor ko‘chasi, 5-uy',
        whereDeliver: CheckoutDeliveryDestination.ADDRESS,
      });
      const address = (await card()).history.filter(
        (h) => h.changes !== null && h.changes !== undefined,
      );
      expect(address).toHaveLength(2);
      expect(address[0]).toMatchObject({
        actor: 'Dilnoza R.',
        note: 'Operator manzilni tasdiqladi',
        changes: [],
      });
      expect(address[1]).toMatchObject({
        actor: 'Dilnoza R.',
        note: 'Operator manzilni tuzatdi',
      });
      expect(address[1].changes).toEqual([
        {
          field: 'district',
          from: 'Yunusobod tumani',
          to: 'Chilonzor tumani',
        },
        {
          field: 'addressLine',
          from: 'Turkiston ko‘chasi, 27-uy',
          to: 'Bunyodkor ko‘chasi, 5-uy',
        },
        { field: 'whereDeliver', from: 'CENTER', to: 'ADDRESS' },
      ]);
      // geo va identity javob bermasa — SOATO kodi va #ID, karta baribir ochiladi
      const bare = (await card(false, false)).history.filter((h) => h.changes);
      expect(bare[1].actor).toBe('#41');
      expect(bare[1].changes![0]).toEqual({
        field: 'district',
        from: '1726266',
        to: '1726262',
      });
      // manzilga aloqasi yo‘q yozuv o‘z o‘rnida, `changes: null`; bir vaqtda ikki odam saqlasa — ikki yozuv
      const at = new Date('2026-12-01T05:00:00.000Z');
      const row = (actorId: string | null, extra: object) =>
        db.getRepository(LeadHistory).save({
          leadId: lead.id,
          fromStatus: LeadStatus.NEW,
          toStatus: LeadStatus.BOOKED,
          actorId,
          createdAt: at,
          ...extra,
        });
      await row('41', { note: 'Bron qilindi' });
      for (const actor of ['41', '42'])
        await row(actor, {
          field: 'address_line',
          oldValue: { value: 'A' },
          newValue: { value: actor },
          note: 'Operator manzilni tuzatdi',
        });
      const sameTime = (await card()).history.filter(
        (h) => new Date(h.at).getTime() === at.getTime(),
      );
      expect(
        sameTime.map((h) => [h.note, h.changes?.map((c) => c.to) ?? null]),
      ).toEqual([
        ['Bron qilindi', null],
        ['Operator manzilni tuzatdi', ['41']],
        ['Operator manzilni tuzatdi', ['42']],
      ]);
    });

    it('TC2: tuman boshqa viloyatniki → 400, lid o‘zgarmaydi', async () => {
      const stream = await newStream();
      const lead = await db.getRepository(Lead).save(landingLead(stream.id));
      await expect(
        makeService({
          ok: false,
          field: 'districtSoato',
          error: 'districtSoato tanlangan viloyatga tegishli emas',
        }).confirmByOperator(lead.id, '41', {
          ...formAddress,
          districtSoato: '1703206',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      const saved = await db
        .getRepository(Lead)
        .findOneByOrFail({ id: lead.id });
      expect(saved.districtSoato).toBe('1726266');
      expect(saved.addressConfirmedAt).toBeNull();
      expect(await addressHistory(lead.id)).toEqual([]);
    });

    it('TC4: tasdiqdan oldin assertConfirmable 400, tasdiqdan keyin o‘tadi', async () => {
      const stream = await newStream();
      const lead = await db.getRepository(Lead).save(landingLead(stream.id));
      const service = makeService();
      expect(() => service.assertConfirmable(lead)).toThrow(
        BadRequestException,
      );
      await service.confirmByOperator(lead.id, '41', formAddress);
      const saved = await db
        .getRepository(Lead)
        .findOneByOrFail({ id: lead.id });
      expect(() => service.assertConfirmable(saved)).not.toThrow();
    });

    it('lid yo‘q → 404', async () => {
      await expect(
        makeService().confirmByOperator('999999', '41', formAddress),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('BE-11: offerlar, sotuvchi sahifasi va kliklar', () => {
    const offer = (
      productId: string,
      extra: Partial<CatalogOfferSnapshot> = {},
    ): CatalogOfferSnapshot => ({
      productId,
      name: 'Simsiz quloqchinlar',
      subtitle: 'Bluetooth, quvvatlovchi g‘ilof bilan',
      description: 'Telefonga Bluetooth orqali ulanadi.',
      images: ['https://cdn.example.uz/p/1.jpg'],
      videoUrl: null,
      categoryId: '12',
      categoryName: 'Elektronika',
      attributes: [{ name: 'Aloqa', value: 'Bluetooth' }],
      weightGrams: 300,
      isBad: false,
      cpaAvailable: true,
      withdrawn: false,
      approvedPrice: 251000,
      maxSalePrice: 276000,
      affiliateFee: 65000,
      centerDeliveryFee: 30000,
      addressDeliveryFee: 50000,
      stock: 120,
      creatives: [
        { id: '9001', type: 'VIDEO', url: 'https://cdn.example.uz/c/9001.mp4' },
      ],
      createdAt: '2026-11-10T09:00:00.000Z',
      ...extra,
    });
    let catalog: Record<string, CatalogOfferSnapshot>;
    const fakeCatalog = {
      get: jest.fn(async (id: string) => catalog[id] ?? null),
      list: jest.fn(async (q: { productIds?: string[] }) =>
        Object.values(catalog).filter(
          (o) => !q.productIds || q.productIds.includes(o.productId),
        ),
      ),
    };
    const config = new ConfigService({
      INTEGRATION_CREDENTIAL_SECRET: 'isolated-test-encryption-key-0001',
      LEAD_LANDING_BASE_URL: 'https://sahifa.test/',
    });
    const streams = () =>
      new StreamService(
        db.getRepository(Stream),
        db.getRepository(Click),
        db.getRepository(Lead),
        fakeCatalog as never,
        config,
      );
    const landing = () =>
      new LandingService(
        db.getRepository(Stream),
        db.getRepository(Click),
        db.getRepository(OfferContent),
        fakeCatalog as never,
      );
    const offers = () =>
      new OfferService(
        db.getRepository(Lead),
        db.getRepository(OfferContent),
        fakeCatalog as never,
        // EPC va sotilish foizi (BE-11 QA TC14 — offer-rates.integration.spec.ts); bu yerda daromad yo‘q
        new PlatformStatsService(db, {
          send: jest.fn(() => of({ rows: [], total: 0 })),
        } as never),
      );

    beforeEach(() => {
      catalog = {
        '501': offer('501'),
        '502': offer('502', { name: 'Choynak' }),
      };
    });

    it('BE-08 (QA TC5): offer kartasi — video ochiq havola bilan; yopiq offer — 404', async () => {
      catalog['501'] = offer('501', {
        creatives: [
          {
            id: '31',
            type: 'VIDEO',
            url: 'https://media.test/creatives/501/v.mp4',
            createdAt: '2026-11-21T10:00:00.000Z',
          },
        ],
      });
      const card = await offers().getForAffiliate('501');
      expect(card).toMatchObject({
        productId: '501',
        name: 'Simsiz quloqchinlar',
        hasVideo: true,
        state: 'OPEN',
        results: null,
        priceSplit: null,
        creatives: [
          {
            id: '31',
            type: 'VIDEO',
            url: 'https://media.test/creatives/501/v.mp4',
            caption: null,
            processing: false,
            approvedAt: '2026-11-21T10:00:00.000Z',
          },
        ],
      });
      catalog['502'] = offer('502', { withdrawn: true });
      for (const id of ['502', '999', 'x'])
        await expect(offers().getForAffiliate(id)).rejects.toBeInstanceOf(
          NotFoundException,
        );
    });

    it('TC1: faqat offer ID → standart shablon, tasdiqlangan narx va tayyor havola', async () => {
      const s1 = await streams().create('77', '501');
      expect(s1.code).toMatch(/^[A-Za-z0-9]{6}$/);
      expect(s1).toMatchObject({
        productId: '501',
        productName: 'Simsiz quloqchinlar',
        template: StreamTemplate.STANDART,
        salePrice: 251000,
        status: AffiliateStreamStatus.ACTIVE,
        link: `https://sahifa.test/${s1.code}`,
        clicks: 0,
        leads: 0,
      });
    });

    it('TC2/TC3: uch sotuvchi — uch havola; bitta sotuvchida ikkita sahifa', async () => {
      const codes = await Promise.all(
        ['77', '78', '79'].map(
          async (a) => (await streams().create(a, '501')).code,
        ),
      );
      expect(new Set(codes).size).toBe(3);
      await streams().create('77', '501');
      const mine = await streams().list('77');
      expect(mine.total).toBe(2);
      expect(mine.items.every((i) => i.productId === '501')).toBe(true);
    });

    it('TC4: narx 276 000 saqlanadi, 277 000 va tasdiqlangandan past rad', async () => {
      const s1 = await streams().create('77', '501');
      await expect(
        streams().update('77', s1.id, { salePrice: 276000 }),
      ).resolves.toMatchObject({ salePrice: 276000 });
      for (const salePrice of [277000, 276100, 250000])
        await expect(
          streams().update('77', s1.id, { salePrice }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('katalog chegara bermasa narx faqat tasdiqlangan narx bo‘ladi', async () => {
      catalog['501'] = offer('501', { maxSalePrice: null });
      const s1 = await streams().create('77', '501');
      await expect(
        streams().update('77', s1.id, { salePrice: 251001 }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        streams().update('77', s1.id, { salePrice: 251000 }),
      ).resolves.toMatchObject({ salePrice: 251000 });
    });

    it('TC5: qoldiq 0 offerga sahifa ochilmaydi', async () => {
      catalog['501'] = offer('501', { stock: 0 });
      await expect(streams().create('77', '501')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('TC6: sir va token shifrlanadi, javobda faqat belgisi', async () => {
      const s1 = await streams().create('77', '501');
      const dto = await streams().update('77', s1.id, {
        postbackSecret: 'maxfiy-sir-123',
        capiToken: 'capi-token-xyz',
        metaPixelId: '1234567890',
      });
      expect(dto).toMatchObject({
        hasPostbackSecret: true,
        hasCapiToken: true,
        metaPixelId: '1234567890',
      });
      expect(JSON.stringify(dto)).not.toMatch(/maxfiy-sir-123|capi-token-xyz/);
      const row = await db.getRepository(Stream).findOneByOrFail({ id: s1.id });
      expect(row.postbackSecretEnc).not.toContain('maxfiy-sir-123');
    });

    it('boshqa sotuvchining sahifasi o‘zgartirilmaydi (SOT-3)', async () => {
      const s1 = await streams().create('77', '501');
      await expect(
        streams().update('78', s1.id, { template: StreamTemplate.VIDEO }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('TC7: klik shu sahifaga sub, utm, variant, IP va user agent bilan yoziladi', async () => {
      const s1 = await streams().create('77', '501');
      const { clickId } = await landing().createClick(
        {
          code: s1.code,
          variant: LeadVariant.S3,
          sub1: 'kampaniya-1',
          utmSource: 'facebook',
          fbclid: 'fb.1',
        },
        { ip: '203.0.113.7', userAgent: 'Mozilla/5.0' },
      );
      expect(
        await db.getRepository(Click).findOneByOrFail({ id: clickId }),
      ).toMatchObject({
        streamId: s1.id,
        variant: 's3',
        sub1: 'kampaniya-1',
        utmSource: 'facebook',
        ip: '203.0.113.7',
        userAgent: 'Mozilla/5.0',
      });
      expect((await streams().list('77')).items[0].clicks).toBe(1);
      await expect(
        landing().createClick(
          { code: 'yoq123' },
          { ip: null, userAgent: null },
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('TC10–TC12: sahifa holati — ochiq, vaqtincha yo‘q, qabul qilinmaydi, sotuvdan olingan', async () => {
      const s1 = await streams().create('77', '501');
      expect((await landing().getLanding(s1.code)).state).toBe(
        LandingPageState.OPEN,
      );
      catalog['501'] = offer('501', { stock: 0 });
      expect((await landing().getLanding(s1.code)).state).toBe(
        LandingPageState.OUT_OF_STOCK,
      );
      catalog['501'] = offer('501', { withdrawn: true });
      expect((await landing().getLanding(s1.code)).state).toBe(
        LandingPageState.WITHDRAWN,
      );
      catalog['501'] = offer('501');
      await db
        .getRepository(Stream)
        .update({ id: s1.id }, { status: AffiliateStreamStatus.STOPPED });
      expect((await landing().getLanding(s1.code)).state).toBe(
        LandingPageState.NOT_ACCEPTED,
      );
      await expect(landing().getLanding('yoq123')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('TC13: ochiq javobda bazaviy narx, sotuvchi haqi va optovik yo‘q; matnlar va xususiyatlar bor', async () => {
      const s1 = await streams().create('77', '501');
      await offers().updateContent('501', '1', {
        highlights: ['  Telefonga Bluetooth orqali ulanadi ', ''],
        boxContents: ['Quloqchinlar (juft)', 'Quvvat kabeli'],
      });
      const page = await landing().getLanding(s1.code);
      const json = JSON.stringify(page);
      for (const hidden of [
        'affiliateFee',
        'approvedPrice',
        'basePrice',
        'wholesaler',
        '65000',
        'variant',
      ])
        expect(json).not.toContain(hidden);
      expect(page.price).toEqual({
        salePrice: 251000,
        centerDeliveryFee: 30000,
        addressDeliveryFee: 50000,
      });
      expect(page.product.highlights).toEqual([
        'Telefonga Bluetooth orqali ulanadi',
      ]);
      expect(page.product.boxContents).toEqual([
        'Quloqchinlar (juft)',
        'Quvvat kabeli',
      ]);
      expect(page.product.specs).toEqual([
        { name: 'Aloqa', value: 'Bluetooth' },
        { name: 'Og‘irlik', value: '0.3 kg' },
        { name: 'Kategoriya', value: 'Elektronika' },
      ]);
    });

    it('narx katalog chegarasida: tasdiqlangan narx oshsa yoki chegara tushsa sahifa narxi moslashadi', async () => {
      const s1 = await streams().create('77', '501');
      await streams().update('77', s1.id, { salePrice: 276000 });
      catalog['501'] = offer('501', {
        approvedPrice: 262000,
        maxSalePrice: 288000,
      });
      expect((await landing().getLanding(s1.code)).price.salePrice).toBe(
        276000,
      );
      catalog['501'] = offer('501', {
        approvedPrice: 251000,
        maxSalePrice: 260000,
      });
      expect((await landing().getLanding(s1.code)).price.salePrice).toBe(
        260000,
      );
      catalog['501'] = offer('501', {
        approvedPrice: 280000,
        maxSalePrice: 300000,
      });
      expect((await landing().getLanding(s1.code)).price.salePrice).toBe(
        280000,
      );
      expect((await streams().list('77')).items[0].salePrice).toBe(280000);
    });

    it('template: null o‘zgartirmaydi (500 emas)', async () => {
      const s1 = await streams().create('77', '501');
      await expect(
        streams().update('77', s1.id, { template: null } as never),
      ).resolves.toMatchObject({ template: StreamTemplate.STANDART });
    });

    it('TC11: sotuvchi bloklandi → uning sahifalari «qabul qilinmaydi»; blokdan chiqsa ochiladi', async () => {
      const s1 = await streams().create('77', '501');
      const other = await streams().create('78', '501');
      await expect(
        streams().setAffiliateStreamsStatus(
          '77',
          AffiliateStreamStatus.STOPPED,
        ),
      ).resolves.toEqual({ updated: 1 });
      expect((await landing().getLanding(s1.code)).state).toBe(
        LandingPageState.NOT_ACCEPTED,
      );
      expect((await landing().getLanding(other.code)).state).toBe(
        LandingPageState.OPEN,
      );
      await streams().setAffiliateStreamsStatus(
        '77',
        AffiliateStreamStatus.ACTIVE,
      );
      expect((await landing().getLanding(s1.code)).state).toBe(
        LandingPageState.OPEN,
      );
    });

    it('ochiq sahifada kreativlar; mahsulot videosi bo‘lmasa kreativdagi video', async () => {
      const s1 = await streams().create('77', '501');
      const page = await landing().getLanding(s1.code);
      expect(page.product.videoUrl).toBe('https://cdn.example.uz/c/9001.mp4');
      expect(page.product.creatives).toEqual([
        { id: '9001', type: 'VIDEO', url: 'https://cdn.example.uz/c/9001.mp4' },
      ]);
    });

    it('offerlar: tasdiq foizi liddan, filtr «tasdiq ≥ 50%» va saralash (FE-05 TC5)', async () => {
      const s1 = await streams().create('77', '501');
      const statuses = [
        LeadStatus.CONFIRMED,
        LeadStatus.NEW,
        LeadStatus.NO_CONTACT,
        LeadStatus.INVALID,
      ];
      for (const [i, status] of statuses.entries())
        await db.getRepository(Lead).save(
          landingLead(s1.id, {
            productId: '501',
            status,
            phoneE164: `+99891000000${i}`,
          }),
        );
      const all = await offers().listForAffiliate({
        sort: AffiliateOfferSort.APPROVE_RATE,
      });
      expect(all.items.map((o) => [o.productId, o.approveRate])).toEqual([
        ['501', 33],
        ['502', null],
      ]);
      expect(all.items[0]).toMatchObject({
        maxSalePrice: 276000,
        affiliateFee: 65000,
        epc: null,
        saleRate: null,
        hasVideo: true,
      });
      await expect(
        offers().listForAffiliate({ minApproveRate: 50 }),
      ).resolves.toMatchObject({ total: 0, items: [] });
      await expect(
        offers().listForAffiliate({ minApproveRate: 30 }),
      ).resolves.toMatchObject({ total: 1 });
    });
  });

  describe('BE-12: lid qabul qilish', () => {
    const geo = {
      ok: true,
      regionSoato: '1726',
      regionName: 'Toshkent shahri',
      districtSoato: '1726266',
      districtName: 'Yunusobod tumani',
      elchiRegionId: '1',
      elchiDistrictId: '10',
    };
    const snapshot = (extra: Partial<CatalogOfferSnapshot> = {}) =>
      ({
        productId: '501',
        name: 'Simsiz quloqchinlar',
        subtitle: null,
        description: null,
        images: [],
        videoUrl: null,
        categoryId: null,
        categoryName: null,
        attributes: [],
        weightGrams: 300,
        isBad: false,
        cpaAvailable: true,
        withdrawn: false,
        approvedPrice: 251000,
        maxSalePrice: 276000,
        affiliateFee: 65000,
        centerDeliveryFee: 30000,
        addressDeliveryFee: 50000,
        stock: 10,
        creatives: [],
        createdAt: '2026-11-10T09:00:00.000Z',
        ...extra,
      }) as CatalogOfferSnapshot;
    let offerNow: CatalogOfferSnapshot;
    let geoResult: unknown;
    const intake = (codes = '90,91,93,94,95,97,98,99') =>
      new LeadIntakeService(
        db,
        db.getRepository(Stream),
        { get: jest.fn(async () => offerNow) } as never,
        new LeadAddressService(db, {
          send: jest.fn(() => of(geoResult)),
        } as never),
        new ConfigService({ LEAD_PHONE_OPERATOR_CODES: codes }),
      );
    const streamFor = (affiliateId: string, code: string) =>
      db.getRepository(Stream).save({
        code,
        affiliateId,
        productId: '501',
        salePrice: '262000',
      });
    const form = (code: string, extra: Record<string, unknown> = {}) =>
      ({
        code,
        name: 'Aziza',
        phone: '+998901234567',
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.ADDRESS,
        consentVersion: '2026-11-16',
        ...extra,
      }) as never;
    const submit = (
      code: string,
      extra: Record<string, unknown> = {},
      ip: string | null = '203.0.113.7',
    ) =>
      intake().create({
        lead: form(code, extra),
        ip,
        userAgent: 'Mozilla/5.0',
      });
    const lead = (id: string) => db.getRepository(Lead).findOneByOrFail({ id });

    beforeEach(() => {
      offerNow = snapshot();
      geoResult = geo;
    });

    it('TC0, TC1, TC5, TC6: to‘liq forma → lid yoziladi: manzil, yetkazish turi, variant, rozilik, narx', async () => {
      await streamFor('77', 'aaaaaa');
      const res = await submit('aaaaaa', { variant: LeadVariant.S3 });
      expect(res.duplicate).toBe(false);
      const row = await lead(res.leadId);
      expect(row).toMatchObject({
        source: LeadSource.LANDING,
        status: LeadStatus.NEW,
        affiliateId: '77',
        productId: '501',
        whereDeliver: 'ADDRESS',
        regionSoato: '1726',
        districtSoato: '1726266',
        variant: 's3',
        consentVersion: '2026-11-16',
        salePrice: '262000',
        reviewReason: null,
      });
      expect(row.consentAt).toBeInstanceOf(Date);
      expect(row.nextAttemptAt).toBeInstanceOf(Date);
      expect(
        row.expiresAt!.getTime() - row.createdAt.getTime(),
      ).toBeGreaterThan(2.9 * 24 * 3600 * 1000);
    });

    it('lid narxi — sahifadagi amaldagi narx (tasdiqlangan narx oshgan bo‘lsa shunga)', async () => {
      await streamFor('77', 'aaaaaa');
      offerNow = snapshot({ approvedPrice: 270000, maxSalePrice: 297000 });
      const res = await submit('aaaaaa');
      expect((await lead(res.leadId)).salePrice).toBe('270000');
    });

    it('TC0: A sotuvchi sahifasidan → lid A ga, B dan → B ga', async () => {
      await streamFor('77', 'aaaaaa');
      await streamFor('78', 'bbbbbb');
      const a = await submit('aaaaaa', { phone: '+998901111111' });
      const b = await submit('bbbbbb', { phone: '+998902222222' });
      expect((await lead(a.leadId)).affiliateId).toBe('77');
      expect((await lead(b.leadId)).affiliateId).toBe('78');
    });

    it('TC1: operator kodi ro‘yxatda bo‘lmasa 400', async () => {
      await streamFor('77', 'aaaaaa');
      await expect(
        submit('aaaaaa', { phone: '+998121234567' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('TC2 (BE-141): shu sotuvchidan 10 kundan keyin yana ariza → avvalgi lidga, birinchi variant; boshqa sotuvchidan — o‘z lidi', async () => {
      await streamFor('77', 'aaaaaa');
      await streamFor('78', 'bbbbbb');
      const first = await submit('aaaaaa', { variant: LeadVariant.S1 });
      await db.query(
        `UPDATE lead.lead SET created_at = now() - interval '10 days' WHERE id = $1`,
        [first.leadId],
      );
      const again = await submit(
        'aaaaaa',
        { variant: LeadVariant.S3 },
        '198.51.100.9',
      );
      expect(again.duplicate).toBe(true);
      expect(await lead(again.leadId)).toMatchObject({
        status: LeadStatus.MERGED,
        mergedIntoId: first.leadId,
        closedAsRepeat: false,
        affiliateId: '77',
      });
      expect(await lead(first.leadId)).toMatchObject({
        status: LeadStatus.NEW,
        affiliateId: '77',
        variant: 's1',
      });
      const other = await submit(
        'bbbbbb',
        { variant: LeadVariant.S3 },
        '198.51.100.10',
      );
      expect(other.duplicate).toBe(false);
      expect(await lead(other.leadId)).toMatchObject({
        status: LeadStatus.NEW,
        mergedIntoId: null,
        affiliateId: '78',
        variant: 's3',
        linkGroupId: first.leadId,
      });
      expect(
        await db
          .getRepository(Lead)
          .count({ where: { status: LeadStatus.NEW } }),
      ).toBe(2);
    });

    it('30 kundan keyin xuddi shu raqam (avvalgisi yopilgan) — yangi lid', async () => {
      await streamFor('77', 'aaaaaa');
      const first = await submit('aaaaaa');
      await db.query(
        `UPDATE lead.lead SET created_at = now() - interval '31 days', status = 'CONFIRMED' WHERE id = $1`,
        [first.leadId],
      );
      await expect(submit('aaaaaa')).resolves.toMatchObject({
        duplicate: false,
      });
    });

    it('10-qoida: «Aloqa bo‘lmadi» lid qayta ochiladi', async () => {
      await streamFor('77', 'aaaaaa');
      const first = await submit('aaaaaa');
      await db.query(
        `UPDATE lead.lead SET status = 'NO_CONTACT', attempts = 6 WHERE id = $1`,
        [first.leadId],
      );
      const again = await submit('aaaaaa');
      expect(again.duplicate).toBe(true);
      expect(await lead(first.leadId)).toMatchObject({
        status: LeadStatus.NEW,
        attempts: 0,
      });
    });

    it('10-qoida (BE-141): «Rad etildi» dan keyin darhol yangi lid — shu sotuvchidan ham, boshqasidan ham', async () => {
      await streamFor('77', 'aaaaaa');
      await streamFor('78', 'bbbbbb');
      const reject = (id: string) =>
        db.query(
          `UPDATE lead.lead SET status = 'REJECTED', reject_reason = 'TOO_EXPENSIVE' WHERE id = $1`,
          [id],
        );
      const first = await submit('aaaaaa');
      await reject(first.leadId);
      const again = await submit('aaaaaa');
      expect(again.duplicate).toBe(false);
      expect((await lead(again.leadId)).affiliateId).toBe('77');
      await reject(again.leadId);
      const other = await submit('bbbbbb');
      expect(other.duplicate).toBe(false);
      // rad etilgan lid bilan bog‘lanmaydi
      expect(await lead(other.leadId)).toMatchObject({
        status: LeadStatus.NEW,
        affiliateId: '78',
        linkGroupId: null,
      });
    });

    it('TC3: bir IP dan 10 daqiqada 6-ariza → tekshiruvga', async () => {
      await streamFor('77', 'aaaaaa');
      const ids: string[] = [];
      for (let i = 0; i < 6; i++)
        ids.push(
          (await submit('aaaaaa', { phone: `+99890300000${i}` })).leadId,
        );
      const rows = await Promise.all(ids.map(lead));
      expect(rows.slice(0, 5).every((r) => r.reviewReason === null)).toBe(true);
      expect(rows[5].reviewReason).toBe(LeadReviewReason.IP_RATE);
    });

    it('bir IP dan parallel 8 ta ariza → aniq 3 tasi tekshiruvga', async () => {
      await streamFor('77', 'aaaaaa');
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          submit('aaaaaa', { phone: `+99890310000${i}` }),
        ),
      );
      const rows = await Promise.all(results.map((r) => lead(r.leadId)));
      expect(
        rows.filter((r) => r.reviewReason === LeadReviewReason.IP_RATE),
      ).toHaveLength(3);
    });

    it('tekshiruvga tushgan ariza «Aloqa bo‘lmadi» lidni navbatga ochiq qaytarmaydi', async () => {
      await streamFor('77', 'aaaaaa');
      const root = await submit(
        'aaaaaa',
        { phone: '+998903200000' },
        '198.51.100.1',
      );
      await db.query(
        `UPDATE lead.lead SET status = 'NO_CONTACT' WHERE id = $1`,
        [root.leadId],
      );
      for (let i = 0; i < 5; i++)
        await submit('aaaaaa', { phone: `+99890330000${i}` }, '198.51.100.2');
      await submit('aaaaaa', { phone: '+998903200000' }, '198.51.100.2');
      expect(await lead(root.leadId)).toMatchObject({
        status: LeadStatus.NEW,
        reviewReason: LeadReviewReason.IP_RATE,
      });
      // LID-5: keyin spam deb yopilsa ham, oddiy manzildan kelgan ariza lidni navbatga qaytaradi — lid yo‘qolmaydi
      await db.query(`UPDATE lead.lead SET status = 'INVALID' WHERE id = $1`, [
        root.leadId,
      ]);
      await submit('aaaaaa', { phone: '+998903200000' }, '198.51.100.3');
      expect(await lead(root.leadId)).toMatchObject({
        status: LeadStatus.NEW,
        reviewReason: null,
      });
      const [last] = await db.getRepository(LeadHistory).find({
        where: { leadId: root.leadId },
        order: { id: 'DESC' },
        take: 1,
      });
      expect(last.note).toContain('avval spam deb yopilgan');
    });

    it('LID-4: faol lid 30 kundan eski bo‘lsa ham ikkinchi faol lid ochilmaydi', async () => {
      await streamFor('77', 'aaaaaa');
      const first = await submit('aaaaaa');
      await db.query(
        `UPDATE lead.lead SET created_at = now() - interval '31 days' WHERE id = $1`,
        [first.leadId],
      );
      await expect(submit('aaaaaa')).resolves.toMatchObject({
        duplicate: true,
      });
      expect(
        await db
          .getRepository(Lead)
          .count({ where: { status: LeadStatus.NEW } }),
      ).toBe(1);
    });

    it('TC4: yashirin maydon to‘ldirilgan → lid yozilmaydi, javob baribir', async () => {
      await streamFor('77', 'aaaaaa');
      await expect(submit('aaaaaa', { website: 'bot' })).resolves.toEqual({
        leadId: HONEYPOT_LEAD_ID,
        duplicate: false,
      });
      expect(await db.getRepository(Lead).count()).toBe(0);
    });

    it('TC7: 2 marta rad etgan raqam — lid tarixida qora ro‘yxat belgisi (chora EQ-04 da)', async () => {
      const stream = await streamFor('77', 'aaaaaa');
      for (const [i, product] of ['601', '602'].entries())
        await db.getRepository(Lead).save(
          landingLead(stream.id, {
            productId: product,
            status: LeadStatus.REJECTED,
            rejectReason: 'NOT_NEEDED' as never,
            phoneE164: '+998901234567',
            name: `R${i}`,
          }),
        );
      const res = await submit('aaaaaa');
      const notes = await db
        .getRepository(LeadHistory)
        .find({ where: { leadId: res.leadId } });
      expect(notes.some((n) => n.field === 'blacklist')).toBe(true);
    });

    it('sahifa ochiq emas (qoldiq 0) → 409; noto‘g‘ri tuman → 400; kod yo‘q → 404', async () => {
      await streamFor('77', 'aaaaaa');
      offerNow = snapshot({ stock: 0 });
      await expect(submit('aaaaaa')).rejects.toBeInstanceOf(ConflictException);
      offerNow = snapshot();
      geoResult = {
        ok: false,
        field: 'districtSoato',
        error: 'districtSoato tanlangan viloyatga tegishli emas',
      };
      await expect(submit('aaaaaa')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(submit('yoq123')).rejects.toBeInstanceOf(NotFoundException);
      expect(await db.getRepository(Lead).count()).toBe(0);
    });

    it('ikki marta bosilgan forma (parallel) — bitta yangi lid, ikkinchisi dublikat', async () => {
      await streamFor('77', 'aaaaaa');
      const [a, b] = await Promise.all([submit('aaaaaa'), submit('aaaaaa')]);
      expect([a.duplicate, b.duplicate].sort()).toEqual([false, true]);
      expect(
        await db
          .getRepository(Lead)
          .count({ where: { status: LeadStatus.NEW } }),
      ).toBe(1);
    });

    it('boshqa sahifaning click_id si e’tiborga olinmaydi, o‘ziniki — variant klikdan', async () => {
      const own = await streamFor('77', 'aaaaaa');
      const other = await streamFor('78', 'bbbbbb');
      const foreign = await db
        .getRepository(Click)
        .save({ streamId: other.id, variant: LeadVariant.S1 });
      const mine = await db
        .getRepository(Click)
        .save({ streamId: own.id, variant: LeadVariant.S3 });
      const r1 = await submit('aaaaaa', {
        clickId: foreign.id,
        phone: '+998904000001',
      });
      expect((await lead(r1.leadId)).clickId).toBeNull();
      const r2 = await submit('aaaaaa', {
        clickId: mine.id,
        phone: '+998904000002',
      });
      expect(await lead(r2.leadId)).toMatchObject({
        clickId: mine.id,
        variant: 's3',
      });
    });
  });

  describe('BE-13: operator navbati', () => {
    const geo = {
      ok: true,
      regionSoato: '1726',
      regionName: 'Toshkent shahri',
      districtSoato: '1726266',
      districtName: 'Yunusobod tumani',
      elchiRegionId: '1',
      elchiDistrictId: '10',
    };
    const addressService = () =>
      new LeadAddressService(db, { send: jest.fn(() => of(geo)) } as never);
    const queue = () => new LeadQueueService(db, addressService());
    const cards = () =>
      new LeadCardService(
        db.getRepository(Lead),
        db.getRepository(LeadAttempt),
        db.getRepository(LeadHistory),
        db.getRepository(OfferContent),
        {
          get: jest.fn(async () => ({
            productId: '501',
            name: 'Simsiz quloqchinlar',
            centerDeliveryFee: 30000,
            addressDeliveryFee: 50000,
          })),
          list: jest.fn(async () => [
            { productId: '501', name: 'Simsiz quloqchinlar' },
          ]),
        } as never,
        {
          send: jest.fn(() => throwError(() => new Error('no handler'))),
        } as never,
        { send: jest.fn(() => of(geo)) } as never,
      );
    let stream: Stream;
    const seed = async (n: number, extra: Partial<Lead> = {}) => {
      const out: Lead[] = [];
      for (let i = 0; i < n; i++)
        out.push(
          await db.getRepository(Lead).save(
            landingLead(stream.id, {
              phoneE164: `+9989050${String(10000 + out.length + Math.floor(Math.random() * 80000)).padStart(5, '0')}`,
              nextAttemptAt: new Date(Date.now() - 60_000),
              expiresAt: new Date(Date.now() + 3 * 24 * 3600 * 1000),
              ...extra,
            }),
          ),
        );
      return out;
    };
    const online = (...ops: string[]) =>
      Promise.all(
        ops.map((op) => queue().setState(op, OperatorWorkState.ONLINE)),
      );
    const reload = (id: string) =>
      db.getRepository(Lead).findOneByOrFail({ id });

    beforeEach(async () => {
      stream = await newStream();
    });

    it('holat: «ishda» tanlanmagan yoki tanaffus → 409, kodlari bilan', async () => {
      await seed(1);
      await expect(queue().takeNext('41')).rejects.toMatchObject({
        response: { errorCode: LeadErrorCode.OPERATOR_OFFLINE },
      });
      await queue().setState('41', OperatorWorkState.BREAK);
      await expect(queue().takeNext('41')).rejects.toMatchObject({
        response: { errorCode: LeadErrorCode.OPERATOR_ON_BREAK },
      });
    });

    it('TC1: 20 ta parallel «keyingi lid» → 20 xil lid', async () => {
      await seed(25);
      const ops = Array.from({ length: 20 }, (_, i) => String(100 + i));
      await online(...ops);
      const ids = await Promise.all(ops.map((op) => queue().takeNext(op)));
      expect(new Set(ids).size).toBe(20);
    });

    it('6-qoida: 5 ta yangi bron → 6-si 409; navbat bo‘sh → 404', async () => {
      await seed(6);
      await online('41', '42');
      for (let i = 0; i < 5; i++) await queue().takeNext('41');
      await expect(queue().takeNext('41')).rejects.toMatchObject({
        response: { errorCode: LeadErrorCode.BOOKING_LIMIT_REACHED },
      });
      await queue().takeNext('42');
      await expect(queue().takeNext('42')).rejects.toMatchObject({
        response: { errorCode: LeadErrorCode.LEAD_QUEUE_EMPTY },
      });
    });

    it('7-qoida: avval vaqti kelgan qayta qo‘ng‘iroq, keyin eng yangi lid; tekshiruvdagi va dublikat berilmaydi', async () => {
      const [held] = await seed(1, { reviewReason: LeadReviewReason.IP_RATE });
      const [older, newer] = await seed(2);
      await db.query(
        `UPDATE lead.lead SET created_at = now() - interval '1 hour' WHERE id = $1`,
        [older.id],
      );
      const [retry] = await seed(1, {
        status: LeadStatus.CALLBACK,
        attempts: 1,
      });
      await online('41');
      expect(await queue().takeNext('41')).toBe(retry.id);
      expect(await queue().takeNext('41')).toBe(newer.id);
      expect(await queue().takeNext('41')).toBe(older.id);
      expect((await reload(held.id)).status).toBe(LeadStatus.NEW);
    });
    it('4-qoida: rejalashtirilgan qo‘ng‘iroq egasida; 15 daqiqa o‘tsa boshqasiga ham', async () => {
      const [cb] = await seed(1, {
        status: LeadStatus.CALLBACK,
        operatorId: '41',
        attempts: 1,
        nextAttemptAt: new Date(Date.now() - 5 * 60_000),
      });
      await online('41', '42');
      await expect(queue().takeNext('42')).rejects.toMatchObject({
        response: { errorCode: LeadErrorCode.LEAD_QUEUE_EMPTY },
      });
      await db.query(
        `UPDATE lead.lead SET next_attempt_at = now() - interval '16 minutes' WHERE id = $1`,
        [cb.id],
      );
      expect(await queue().takeNext('42')).toBe(cb.id);
      expect((await reload(cb.id)).bookedFromCallback).toBe(true);
    });

    it('TC2: 10 daqiqa natijasiz bron → navbatga qaytdi', async () => {
      const [l] = await seed(1);
      await online('41');
      await queue().takeNext('41');
      await db.query(
        `UPDATE lead.lead SET booked_until = now() - interval '1 minute' WHERE id = $1`,
        [l.id],
      );
      await expect(queue().sweep()).resolves.toMatchObject({ released: 1 });
      expect(await reload(l.id)).toMatchObject({
        status: LeadStatus.NEW,
        operatorId: null,
      });
    });

    it('natijalar: band → «Qayta qo‘ng‘iroq» 15 daqiqadan (1-qoida, TZ 5-bo‘lim jadvali); 6-urinish → «Aloqa bo‘lmadi» (TC4)', async () => {
      const [l] = await seed(1);
      await online('41');
      await queue().takeNext('41');
      const before = new Date();
      const r = await queue().submitResult('41', l.id, {
        outcome: LeadOutcome.BUSY,
      });
      expect(r.status).toBe(LeadStatus.CALLBACK);
      expect((await reload(l.id)).operatorId).toBeNull();
      const expected = retryAt(1, before).getTime();
      expect(
        Math.abs(new Date(r.nextAttemptAt!).getTime() - expected),
      ).toBeLessThan(5_000);
      // now() mikrosoniyali, JS vaqti millisekundli: bir millisekund ichida «hali kelmagan» bo‘lmasin
      await db.query(
        `UPDATE lead.lead SET attempts = 5, next_attempt_at = now() - interval '1 second' WHERE id = $1`,
        [l.id],
      );
      await queue().takeNext('41');
      await expect(
        queue().submitResult('41', l.id, { outcome: LeadOutcome.NO_ANSWER }),
      ).resolves.toMatchObject({ status: LeadStatus.NO_CONTACT });
    });

    it('«O‘ylab ko‘radi» vaqtsiz → ertasi kuni, egasiz; zinapoyaga kirmaydi', async () => {
      const [l] = await seed(1);
      await online('41');
      await queue().takeNext('41');
      const before = new Date();
      const r = await queue().submitResult('41', l.id, {
        outcome: LeadOutcome.THINKING,
      });
      expect(r.status).toBe(LeadStatus.CALLBACK);
      expect(r.nextAttemptAt).toBe(nextDayAt(before).toISOString());
      expect((await reload(l.id)).operatorId).toBeNull();
    });

    it('qayta ochilgan lidda zinapoya joriy oynadan: eski aloqasiz urinishlar hisobga olinmaydi', async () => {
      const [l] = await seed(1);
      for (let i = 0; i < 4; i++)
        await db.getRepository(LeadAttempt).save({
          leadId: l.id,
          operatorId: '41',
          outcome: LeadOutcome.NO_ANSWER,
        });
      await db.query(
        `UPDATE lead.lead_attempt SET created_at = now() - interval '10 days' WHERE lead_id = $1`,
        [l.id],
      );
      await online('41');
      await queue().takeNext('41');
      const before = new Date();
      const r = await queue().submitResult('41', l.id, {
        outcome: LeadOutcome.NO_ANSWER,
      });
      expect(
        Math.abs(
          new Date(r.nextAttemptAt!).getTime() - retryAt(1, before).getTime(),
        ),
      ).toBeLessThan(5_000);
    });

    it('6-qoida: 5 ta bron bo‘lsa avtomatik qayta urinish berilmaydi, mijoz aytgan qayta qo‘ng‘iroq beriladi', async () => {
      await seed(5);
      await online('41');
      for (let i = 0; i < 5; i++) await queue().takeNext('41');
      const [auto] = await seed(1, {
        status: LeadStatus.CALLBACK,
        attempts: 1,
      });
      await expect(queue().takeNext('41')).rejects.toMatchObject({
        response: { errorCode: LeadErrorCode.BOOKING_LIMIT_REACHED },
      });
      const [own] = await seed(1, {
        status: LeadStatus.CALLBACK,
        operatorId: '41',
        attempts: 1,
      });
      expect(await queue().takeNext('41')).toBe(own.id);
      expect((await reload(auto.id)).status).toBe(LeadStatus.CALLBACK);
    });
    it('TC5: rad sababsiz → 400; boshqa operator natija yozolmaydi → 404', async () => {
      const [l] = await seed(1);
      await online('41');
      await queue().takeNext('41');
      await expect(
        queue().submitResult('41', l.id, { outcome: LeadOutcome.REJECTED }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        queue().submitResult('42', l.id, { outcome: LeadOutcome.BUSY }),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        queue().submitResult('41', l.id, {
          outcome: LeadOutcome.REJECTED,
          rejectReason: 'TOO_EXPENSIVE' as never,
        }),
      ).resolves.toMatchObject({ status: LeadStatus.REJECTED });
    });

    it('TC7: manzil tasdiqlanmagan → 400, lead.confirmed yo‘q; tasdiqdan keyin outbox da manzil bilan', async () => {
      const [l] = await seed(1);
      await online('41');
      await queue().takeNext('41');
      await expect(
        queue().submitResult('41', l.id, { outcome: LeadOutcome.CONFIRMED }),
      ).rejects.toMatchObject({
        response: { errorCode: LeadErrorCode.ADDRESS_NOT_CONFIRMED },
      });
      expect(await db.getRepository(OutboxEvent).count()).toBe(0);
      await addressService().confirmByOperator(l.id, '41', {
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: CheckoutDeliveryDestination.CENTER,
      });
      await queue().submitResult('41', l.id, {
        outcome: LeadOutcome.CONFIRMED,
        quantity: 2,
      });
      const [event] = await db.getRepository(OutboxEvent).find();
      expect(event).toMatchObject({
        eventType: LEAD_EVENTS.CONFIRMED,
        aggregateId: l.id,
      });
      expect(event.payload).toMatchObject({
        leadId: l.id,
        quantity: 2,
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston ko‘chasi, 27-uy',
        whereDeliver: 'CENTER',
        confirmedBy: '41',
      });
    });

    it('TC6: rejalashtirilgan qo‘ng‘iroqdan 5 daqiqa oldin bitta eslatma hodisasi; vaqt 09:00–21:00 ga suriladi', async () => {
      const [l] = await seed(1);
      await online('41');
      await queue().takeNext('41');
      const asked = new Date(Date.now() + 3 * 60_000);
      const r = await queue().submitResult('41', l.id, {
        outcome: LeadOutcome.CALL_LATER,
        callbackAt: asked.toISOString(),
      });
      expect(r.nextAttemptAt).toBe(clampToCallWindow(asked).toISOString());
      expect(await reload(l.id)).toMatchObject({
        status: LeadStatus.CALLBACK,
        operatorId: '41',
      });
      await db.query(
        `UPDATE lead.lead SET next_attempt_at = now() + interval '3 minutes' WHERE id = $1`,
        [l.id],
      );
      await expect(queue().sweep()).resolves.toMatchObject({ reminded: 1 });
      await expect(queue().sweep()).resolves.toMatchObject({ reminded: 0 });
      const events = await db.getRepository(OutboxEvent).find();
      expect(events.map((e) => e.eventType)).toEqual([
        LEAD_EVENTS.CALLBACK_REMINDER,
      ]);
      // BE-66: CallbackReminderEvent — notification-service operatorga panel xabari yozadi
      const { nextAttemptAt } = await reload(l.id);
      expect(events[0].payload).toEqual({
        eventId: expect.any(String),
        leadId: l.id,
        operatorId: '41',
        callbackAt: nextAttemptAt!.toISOString(),
      });
    });

    it('mijoz aytgan qayta qo‘ng‘iroq 3 kun o‘tsa ham yopilmaydi; avtomatik urinish yopiladi', async () => {
      const [own] = await seed(1);
      await online('41');
      await queue().takeNext('41');
      await queue().submitResult('41', own.id, {
        outcome: LeadOutcome.CALL_LATER,
        callbackAt: new Date(Date.now() + 4 * 24 * 3600 * 1000).toISOString(),
      });
      const [auto] = await seed(1, {
        status: LeadStatus.CALLBACK,
        attempts: 2,
        expiresAt: new Date(Date.now() - 60_000),
      });
      const later = new Date(Date.now() + 3.5 * 24 * 3600 * 1000);
      await expect(queue().sweep(later)).resolves.toMatchObject({ closed: 1 });
      expect((await reload(own.id)).status).toBe(LeadStatus.CALLBACK);
      expect((await reload(auto.id)).status).toBe(LeadStatus.NO_CONTACT);
    });
    it('TC8: order.create-failed → lid navbatda «qoldiq yo‘q» belgisi bilan, yangi 3 kunlik oyna, kartada ko‘rinadi', async () => {
      const [l] = await seed(1, {
        status: LeadStatus.CONFIRMED,
        operatorId: '41',
        attempts: 3,
        expiresAt: new Date(Date.now() - 24 * 3600 * 1000),
        confirmedAt: new Date(),
        confirmedBy: '41',
      });
      const ev = {
        eventId: 'e1',
        leadId: l.id,
        reason: 'OUT_OF_STOCK' as never,
        at: new Date().toISOString(),
      };
      await queue().onOrderCreateFailed(ev);
      await queue().onOrderCreateFailed(ev);
      const row = await reload(l.id);
      expect(row).toMatchObject({
        status: LeadStatus.CALLBACK,
        operatorId: null,
        attempts: 0,
        confirmedAt: null, // BE-28
        confirmedBy: null,
      });
      expect(row.stockShortageAt).toBeInstanceOf(Date);
      expect(row.expiresAt!.getTime()).toBeGreaterThan(
        Date.now() + 2.9 * 24 * 3600 * 1000,
      );
      await expect(queue().sweep()).resolves.toMatchObject({ closed: 0 });
      await db.query(
        `UPDATE lead.lead SET next_attempt_at = now() - interval '1 second' WHERE id = $1`,
        [l.id],
      );
      await online('41');
      await queue().takeNext('41');
      const card = await cards().forOperator('41', l.id);
      expect(card.stockShortage).toBe(true);
    });
    it('BE-18: order.create-failed boshqa sabab bilan (offer sotuvda emas) → navbatga qaytadi, «qoldiq yo‘q» belgisisiz', async () => {
      const [l] = await seed(1, {
        status: LeadStatus.CONFIRMED,
        operatorId: '41',
        confirmedAt: new Date(),
        confirmedBy: '41',
      });
      await queue().onOrderCreateFailed({
        eventId: 'e-offer',
        leadId: l.id,
        reason: 'OFFER_UNAVAILABLE' as never,
        at: new Date().toISOString(),
      });
      const row = await reload(l.id);
      expect(row).toMatchObject({
        status: LeadStatus.CALLBACK,
        operatorId: null,
        stockShortageAt: null,
      });
      const [history] = (await db.query(
        `SELECT note AS comment FROM lead.lead_history WHERE lead_id = $1 ORDER BY id DESC LIMIT 1`,
        [l.id],
      )) as Array<{ comment: string }>;
      expect(history.comment).toContain('mahsulot sotuvda emas');
    });
    it('karta: faqat o‘z operatoriga; raqam niqoblangan, variant yo‘q; narx bitta dona — sahifadagi yetkazish', async () => {
      const [l] = await seed(1, { variant: LeadVariant.S3 });
      await online('41');
      await queue().takeNext('41');
      const card = await cards().forOperator('41', l.id);
      expect(card.phoneMasked).toMatch(/^\*{4}\d{4}$/);
      expect(JSON.stringify(card)).not.toContain('variant');
      expect(card.price).toMatchObject({
        unitPrice: 189000,
        deliveryFee: 30000,
        totalAmount: 219000,
      });
      expect(card.address).toMatchObject({
        regionName: 'Toshkent shahri',
        confirmedAt: null,
      });
      await expect(cards().forOperator('42', l.id)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(
        cards().priceFor('501', 189000, 2, CheckoutDeliveryDestination.ADDRESS),
      ).resolves.toBeNull();
    });

    it('DUPLICATE: faqat shu raqam va mahsulotdagi lidga qo‘shiladi', async () => {
      const [root] = await seed(1, { phoneE164: '+998907777777' });
      await db.query(
        `UPDATE lead.lead SET created_at = now() - interval '1 hour' WHERE id = $1`,
        [root.id],
      );
      const [dup] = await seed(1, { phoneE164: '+998907777777' });
      const [other] = await seed(1, { phoneE164: '+998908888888' });
      await db.query(
        `UPDATE lead.lead SET status = 'CONFIRMED' WHERE id IN ($1, $2)`,
        [root.id, other.id],
      );
      await online('41');
      expect(await queue().takeNext('41')).toBe(dup.id);
      await expect(
        queue().submitResult('41', dup.id, {
          outcome: LeadOutcome.DUPLICATE,
          duplicateOfLeadId: other.id,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        queue().submitResult('41', dup.id, {
          outcome: LeadOutcome.DUPLICATE,
          duplicateOfLeadId: root.id,
        }),
      ).resolves.toMatchObject({ status: LeadStatus.MERGED });
      expect((await reload(dup.id)).mergedIntoId).toBe(root.id);
    });

    it('lead.confirmed: confirmedBy — tasdiqlagan operator, addressConfirmedBy — manzilni tasdiqlagan', async () => {
      const [l] = await seed(1);
      await addressService().confirmByOperator(l.id, '40', {
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston 27',
        whereDeliver: CheckoutDeliveryDestination.CENTER,
      });
      await online('41');
      await queue().takeNext('41');
      await queue().submitResult('41', l.id, {
        outcome: LeadOutcome.CONFIRMED,
      });
      const [event] = await db.getRepository(OutboxEvent).find();
      expect(event.payload).toMatchObject({
        confirmedBy: '41',
        addressConfirmedBy: '40',
      });
      // BE-28: tasdiq kuni va operatori statistikaga
      expect(await reload(l.id)).toMatchObject({ confirmedBy: '41' });
      expect((await reload(l.id)).confirmedAt).toBeInstanceOf(Date);
    });

    it('manzilni faqat lid egasi o‘zgartiradi (qulf ostida tekshiriladi)', async () => {
      const [l] = await seed(1);
      await online('41');
      await queue().takeNext('41');
      await expect(
        addressService().confirmByOperator(
          l.id,
          '42',
          {
            regionSoato: '1726',
            districtSoato: '1726266',
            addressLine: 'x',
            whereDeliver: CheckoutDeliveryDestination.CENTER,
          },
          { requireOwner: true },
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
    it('outbox relay: sozlama o‘chiq — yubormaydi; yoqilsa checkout ga yuborib PROCESSED qiladi', async () => {
      const outbox = db.getRepository(OutboxEvent);
      await outbox.save(
        outbox.create({
          aggregateType: 'lead',
          aggregateId: '1',
          eventType: LEAD_EVENTS.CONFIRMED,
          payload: { leadId: '1' },
        }),
      );
      const checkout = { emit: jest.fn(() => of(undefined)) };
      const notification = { emit: jest.fn(() => of(undefined)) };
      const relay = (on: boolean) =>
        new LeadOutboxRelayService(
          outbox,
          checkout as never,
          notification as never,
          new ConfigService(on ? { LEAD_OUTBOX_RELAY: 'on' } : {}),
        );
      await expect(relay(false).relay()).resolves.toBe(0);
      await expect(relay(true).relay()).resolves.toBe(1);
      expect(checkout.emit).toHaveBeenCalledWith(LEAD_EVENTS.CONFIRMED, {
        leadId: '1',
      });
      expect((await outbox.find())[0].status).toBe(OutboxStatus.PROCESSED);
    });

    it('BE-18 TC1: tasdiqlangan lid 1 s ichida checkout’ga — cron (10 s) kutilmaydi', async () => {
      const [l] = await seed(1);
      await addressService().confirmByOperator(l.id, '41', {
        regionSoato: '1726',
        districtSoato: '1726266',
        addressLine: 'Turkiston 27',
        whereDeliver: CheckoutDeliveryDestination.CENTER,
      });
      await online('41');
      let delivered!: () => void;
      const emitted = new Promise<void>((resolve) => (delivered = resolve));
      const checkout = {
        emit: jest.fn(() => {
          delivered();
          return of(undefined);
        }),
      };
      const relay = new LeadOutboxRelayService(
        db.getRepository(OutboxEvent),
        checkout as never,
        { emit: jest.fn(() => of(undefined)) } as never,
        new ConfigService({ LEAD_OUTBOX_RELAY: 'on' }),
      );
      const fast = new LeadQueueService(db, addressService(), undefined, relay);
      await fast.takeNext('41');
      const started = Date.now();
      await fast.submitResult('41', l.id, { outcome: LeadOutcome.CONFIRMED });
      await Promise.race([
        emitted,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('1 s ichida yuborilmadi')), 1_000),
        ),
      ]);
      expect(Date.now() - started).toBeLessThan(1_000);
      expect(checkout.emit).toHaveBeenCalledWith(
        LEAD_EVENTS.CONFIRMED,
        expect.objectContaining({ leadId: l.id }),
      );
      // relay tugashini kutamiz (keyingi testga qulf qoldirmasin)
      await relay.relay();
    });

    describe('BE-25 (FE-08): operator ish joyi', () => {
      const offer = {
        productId: '501',
        name: 'Simsiz quloqchinlar',
        categoryName: 'Elektronika',
        images: ['https://cdn.test/501.jpg'],
        description: 'Kundalik foydalanish uchun',
        stock: 120,
        weightGrams: 300,
        centerDeliveryFee: 30000,
        addressDeliveryFee: 50000,
        isBad: true,
      };
      const workplace = (
        catalogGet: () => Promise<unknown> = async () => offer,
      ) =>
        new OperatorWorkplaceService(
          db,
          {
            get: jest.fn(catalogGet),
            list: jest.fn(async () => [
              { productId: '501', name: 'Simsiz quloqchinlar' },
            ]),
          } as never,
          new ConfigService({ LEAD_LANDING_BASE_URL: 'https://elchi.test/' }),
        );

      it('GET state: tanlanmagan — OFFLINE, since null; holat o‘zgarganda since yangilanadi, takror bosishda — yo‘q', async () => {
        expect(await queue().getState('61')).toEqual({
          state: OperatorWorkState.OFFLINE,
          activeBookings: 0,
          maxBookings: 5,
          since: null,
          callEnabled: false, // BE-15: telefoniya ulanmagan
          phoneReveal: false, // BE-139: vaqtincha rejim yoqilmagan
        });
        const first = await queue().setState('61', OperatorWorkState.ONLINE);
        expect(first.since).not.toBeNull();
        await db.query(
          `UPDATE lead.operator_state SET state_since = now() - interval '6 minutes' WHERE operator_id = 61`,
        );
        const again = await queue().setState('61', OperatorWorkState.ONLINE);
        expect(Date.now() - Date.parse(again.since!)).toBeGreaterThan(
          5 * 60_000,
        );
        expect(await queue().getState('61')).toMatchObject({
          state: OperatorWorkState.ONLINE,
          since: again.since,
        });
        const onBreak = await queue().setState('61', OperatorWorkState.BREAK);
        expect(Date.now() - Date.parse(onBreak.since!)).toBeLessThan(60_000);
      });

      it('mahsulot paneli: katalog nusxasi, offer matnlari, sahifa havolasi, BAD ogohlantirishi; boshqa operator — 404', async () => {
        const [l] = await seed(1);
        await db.getRepository(OfferContent).save({
          productId: '501',
          highlights: ['Bluetooth orqali ulanadi'],
          boxContents: ['quloqchinlar (juft)', 'g‘ilof', 'kabel'],
        });
        await online('62');
        expect(await queue().takeNext('62')).toBe(l.id);
        expect(await workplace().product('62', l.id)).toEqual({
          id: '501',
          name: 'Simsiz quloqchinlar',
          category: 'Elektronika',
          imageUrl: 'https://cdn.test/501.jpg',
          description: 'Kundalik foydalanish uchun',
          highlights: ['Bluetooth orqali ulanadi'],
          available: 120,
          weightKg: 0.3,
          contents: 'quloqchinlar (juft), g‘ilof, kabel',
          salePrice: Number(l.salePrice),
          deliveryFee: { CENTER: 30000, ADDRESS: 50000 },
          pageUrl: `https://elchi.test/${stream.code}`,
          warning: 'Dori vositasi emas',
        });
        await expect(workplace().product('63', l.id)).rejects.toBeInstanceOf(
          NotFoundException,
        );
        // katalog javob bermasa — narx 0 deb ko‘rsatilmaydi
        const down = await workplace(async () => {
          throw new Error('timeout');
        }).product('62', l.id);
        expect(down).toMatchObject({
          deliveryFee: null,
          available: null,
          warning: null,
        });
        // o‘z, lekin endi bron emas (rad etilgan) lid — 404 (lid kartasi kabi)
        await db.query(
          `UPDATE lead.lead SET status = 'REJECTED', reject_reason = 'NOT_NEEDED' WHERE id = $1`,
          [l.id],
        );
        await expect(workplace().product('62', l.id)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });

      it('bugungi urinishlarim: yangisi birinchi, total — hammasi, rad sababi faqat REJECTED da, keyingi qo‘ng‘iroq; boshqa operator va kun — yo‘q', async () => {
        const [a, b] = await seed(2);
        await online('64', '65');
        const first = await queue().takeNext('64');
        await queue().submitResult('64', first, {
          outcome: LeadOutcome.REJECTED,
          rejectReason: 'NOT_NEEDED' as never,
        });
        const second = await queue().takeNext('64');
        await queue().submitResult('64', second, {
          outcome: LeadOutcome.NO_ANSWER,
        });
        expect([first, second].sort()).toEqual([a.id, b.id].sort());
        const page = await workplace().attempts('64');
        expect(page.total).toBe(2);
        expect(page.items.map((i) => [i.leadId, i.outcome])).toEqual([
          [second, LeadOutcome.NO_ANSWER],
          [first, LeadOutcome.REJECTED],
        ]);
        expect(page.items[1]).toMatchObject({
          rejectReason: 'NOT_NEEDED',
          nextAttemptAt: null,
          productName: 'Simsiz quloqchinlar',
          durationSeconds: null,
        });
        expect(page.items[0].rejectReason).toBeNull();
        expect(page.items[0].nextAttemptAt).toBe(
          (await reload(second)).nextAttemptAt!.toISOString(),
        );
        // GET /operator/stats bilan bir xil to‘plam
        const today = tashkentToday(new Date());
        const stats = await new LeadStatsService(db, {} as never).operatorStats(
          {
            operatorId: '64',
            query: { from: today, to: today },
          },
        );
        expect(stats.attempts).toBe(page.total);
        expect(
          (await workplace().attempts('64', { limit: 1 })).items,
        ).toHaveLength(1);
        expect(await workplace().attempts('65')).toEqual({
          items: [],
          total: 0,
        });
        expect(
          await workplace().attempts('64', {
            from: '2026-01-01',
            to: '2026-01-01',
          }),
        ).toEqual({ items: [], total: 0 });
        await expect(
          workplace().attempts('64', { from: '2026-02-02', to: '2026-02-01' }),
        ).rejects.toBeInstanceOf(BadRequestException);
        // stats bilan bir xil sana tekshiruvi: mavjud bo‘lmagan sana — 400
        await expect(
          workplace().attempts('64', { from: '2026-02-30' }),
        ).rejects.toBeInstanceOf(BadRequestException);
      });

      it('urinishlar Toshkent kuni bo‘yicha: 19:30 UTC — ertasi kun (00:30); total stats bilan bir xil', async () => {
        const [l] = await seed(1);
        await db.query(
          `INSERT INTO lead.lead_attempt (lead_id, operator_id, outcome, created_at)
           VALUES ($1, 67, 'NO_ANSWER', '2026-12-01T19:30:00Z')`,
          [l.id],
        );
        const dec1 = await workplace().attempts('67', { from: '2026-12-01' });
        const dec2 = await workplace().attempts('67', { from: '2026-12-02' });
        expect([dec1.total, dec2.total]).toEqual([0, 1]);
        expect(dec2.items[0].at).toBe('2026-12-01T19:30:00.000Z');
        const stats = await new LeadStatsService(db, {} as never).operatorStats(
          {
            operatorId: '67',
            query: { from: '2026-12-02', to: '2026-12-02' },
          },
        );
        expect(stats.attempts).toBe(dec2.total);
      });

      it('bronlar ro‘yxatida oxirgi urinish (natija, izoh, vaqt); navbat xulosasi operatorga — boshqa operatorlarsiz', async () => {
        const [l] = await seed(1);
        await online('66');
        await queue().takeNext('66');
        await queue().submitResult('66', l.id, {
          outcome: LeadOutcome.CALL_LATER,
          callbackAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
          comment: 'Turmush o‘rtog‘i bilan maslahatlashadi',
        });
        const [item] = await cards().listMine('66');
        expect(item).toMatchObject({
          id: l.id,
          lastOutcome: LeadOutcome.CALL_LATER,
          lastComment: 'Turmush o‘rtog‘i bilan maslahatlashadi',
        });
        expect(item.lastAttemptAt).not.toBeNull();
        const full = await queue().summary();
        const forOperator = await queue().summary({ operatorView: true });
        expect(full.operators.length).toBeGreaterThan(0);
        expect(forOperator).toEqual({ ...full, operators: [] });
      });
    });
  });

  describe('BE-42: admin va nazoratchi lidlari', () => {
    const catalogFake = {
      get: jest.fn(async () => null),
      list: jest.fn(async () => [
        { productId: '501', name: 'Simsiz quloqchinlar' },
      ]),
    };
    const cardService = () =>
      new LeadCardService(
        db.getRepository(Lead),
        db.getRepository(LeadAttempt),
        db.getRepository(LeadHistory),
        db.getRepository(OfferContent),
        catalogFake as never,
        {
          send: jest.fn(() => throwError(() => new Error('no handler'))),
        } as never,
        {
          send: jest.fn(() => throwError(() => new Error('no handler'))),
        } as never,
      );
    const admin = () =>
      new LeadAdminService(
        db.getRepository(Lead),
        catalogFake as never,
        cardService(),
      );

    it('TC1: holat, sotuvchi, mahsulot, operator va sana filtrlari; TC2: telefon niqoblangan', async () => {
      const stream = await newStream();
      const save = (extra: Partial<Lead>) =>
        db.getRepository(Lead).save(landingLead(stream.id, extra));
      const a = await save({ phoneE164: '+998901110001' });
      await save({
        phoneE164: '+998901110002',
        status: LeadStatus.REJECTED,
        rejectReason: 'OTHER' as never,
      });
      await save({ phoneE164: '+998901110003', operatorId: '41' });
      await save({ phoneE164: '+998901110004', productId: '777' });
      await db.query(
        `UPDATE lead.lead SET created_at = '2026-12-05T10:00:00+05:00' WHERE id = $1`,
        [a.id],
      );
      const all = await admin().list({});
      expect(all.total).toBe(4);
      expect(all.items.every((i) => /^\*{4}\d{4}$/.test(i.phoneMasked))).toBe(
        true,
      );
      expect(JSON.stringify(all)).not.toContain('+998901110001');
      expect((await admin().list({ status: LeadStatus.REJECTED })).total).toBe(
        1,
      );
      expect((await admin().list({ operatorId: '41' })).total).toBe(1);
      expect((await admin().list({ productId: '777' })).total).toBe(1);
      expect((await admin().list({ affiliateId: '42' })).total).toBe(4);
      const day = await admin().list({ from: '2026-12-05', to: '2026-12-05' });
      expect(day.items.map((i) => i.id)).toEqual([a.id]);
      expect(day.items[0]).toMatchObject({
        productName: 'Simsiz quloqchinlar',
        affiliateName: '#42',
      });
      expect((await admin().list({ page: 2, limit: 3 })).items).toHaveLength(1);
      // BE-25 (FE-26): sotuvchi va operator ismi; identity da ismi yo‘q — `#ID`
      const named = new LeadAdminService(
        db.getRepository(Lead),
        catalogFake as never,
        cardService(),
        new UserNamesClient({
          send: () => of([{ id: '41', name: 'Dilnoza R.', role: 'X' }]),
        } as never),
      );
      const row = (await named.list({ operatorId: '41' })).items[0];
      expect(row.operatorName).toBe('Dilnoza R.');
      expect(row.affiliateName).toBe(`#${a.affiliateId}`);
    });

    it('TC4: karta shu telefondagi oldingi lidni holati, buyurtma ID si va buyurtma holati bilan ko‘rsatadi (admin va operator); lid yo‘q → 404', async () => {
      const stream = await newStream();
      const prev = await db.getRepository(Lead).save(
        landingLead(stream.id, {
          phoneE164: '+998902220000',
          status: LeadStatus.REJECTED,
          rejectReason: 'TOO_EXPENSIVE' as never,
          productId: '501',
        }),
      );
      // buyurtmasi bor oldingi lid: holat haqiqiy `order.status.changed` ishlovchisidan (BE-28), oxirgisi — REFUSED
      const ordered = await db.getRepository(Lead).save(
        landingLead(stream.id, {
          phoneE164: '+998902220000',
          status: LeadStatus.CONFIRMED,
          confirmedAt: new Date(),
          confirmedBy: '41',
          productId: '501',
        }),
      );
      const orders = new LeadOrderService(db);
      const sent = Date.now() - 60_000;
      await orders.onOrderStatusChanged(
        orderEvent({
          eventId: 'be42-tc4-transit',
          orderId: '9120',
          leadId: ordered.id,
          status: LeadOrderStatus.IN_TRANSIT,
          occurredAt: new Date(sent).toISOString(),
        }),
      );
      await orders.onOrderStatusChanged(
        orderEvent({
          eventId: 'be42-tc4-refused',
          orderId: '9120',
          leadId: ordered.id,
          status: LeadOrderStatus.REFUSED,
          previousStatus: LeadOrderStatus.IN_TRANSIT,
          occurredAt: new Date(sent + 1000).toISOString(),
        }),
      );
      // joriy lid operator 41 da bron — operator kartasi ham ochiladi
      const cur = await db.getRepository(Lead).save(
        landingLead(stream.id, {
          phoneE164: '+998902220000',
          productId: '502',
          status: LeadStatus.BOOKED,
          operatorId: '41',
          bookedUntil: new Date(Date.now() + 10 * 60_000),
        }),
      );
      const previous = [
        expect.objectContaining({
          id: ordered.id,
          productName: 'Simsiz quloqchinlar',
          status: LeadStatus.CONFIRMED,
          orderId: '9120',
          orderStatus: LeadOrderStatus.REFUSED,
          rejectReason: null,
        }),
        expect.objectContaining({
          id: prev.id,
          status: LeadStatus.REJECTED,
          rejectReason: 'TOO_EXPENSIVE',
          orderId: null,
          orderStatus: null,
        }),
      ];
      // GET /admin/leads/{id} (lead.admin.card)
      expect((await admin().card(cur.id)).previousLeads).toEqual(previous);
      // GET /operator/leads/{id} (lead.card.get)
      expect(
        (await cardService().forOperator('41', cur.id)).previousLeads,
      ).toEqual(previous);
      await expect(admin().card('999999')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('BE-14: postback', () => {
    const SECRET_KEY = 'isolated-test-encryption-key-0001';
    const config = new ConfigService({
      INTEGRATION_CREDENTIAL_SECRET: SECRET_KEY,
    });
    const service = (codes: number[]) => {
      const svc = new PostbackService(db, config);
      const calls: Array<{ url: string; headers: Record<string, string> }> = [];
      svc.sender = async (url, headers) => {
        calls.push({ url, headers });
        return { status: codes.shift() ?? 500, body: null };
      };
      return { svc, calls };
    };
    const setup = async (secret = true) => {
      const stream = await db.getRepository(Stream).save({
        code: 'pbpbpb',
        affiliateId: '77',
        productId: '501',
        salePrice: '262000',
        postbackUrl:
          'https://tracker.example.com/pb?status={status}&sub1={sub1}&lead={lead_id}',
        postbackSecretEnc: secret ? encryptSecret('sir-123', SECRET_KEY) : null,
      });
      const lead = await db.getRepository(Lead).save(
        landingLead(stream.id, {
          sub1: 'kampaniya-1',
          variant: LeadVariant.S3,
        }),
      );
      return { stream, lead };
    };

    it('TC1: tasdiq → sotuvchi URL iga imzolangan so‘rov, sub bilan; takror hodisa bitta', async () => {
      const { lead } = await setup();
      const { svc, calls } = service([200]);
      await db.transaction(async (m) => {
        await svc.enqueue(m, lead, AffiliatePostbackEvent.CONFIRMED);
        await svc.enqueue(m, lead, AffiliatePostbackEvent.CONFIRMED);
      });
      await expect(svc.sendDue()).resolves.toBe(1);
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe(
        `https://tracker.example.com/pb?status=confirmed&sub1=kampaniya-1&lead=${lead.id}`,
      );
      expect(calls[0].url).not.toContain('s3');
      const sig = calls[0].headers['x-elchi-signature'].replace('sha256=', '');
      expect(
        verifyHmacSha256(
          `${calls[0].headers['x-elchi-timestamp']}.${calls[0].url}`,
          sig,
          'sir-123',
        ),
      ).toBe(true);
      const journal = await svc.journal('77', {});
      expect(journal.items[0]).toMatchObject({
        status: 'SENT',
        responseCode: 200,
        attempts: 1,
      });
      expect((await svc.journal('78', {})).total).toBe(0);
    });

    it('TC2: treker 500 → 5 urinish, keyin FAILED', async () => {
      const { lead } = await setup(false);
      const { svc, calls } = service([500, 500, 500, 500, 500, 500]);
      await db.transaction((m) =>
        svc.enqueue(m, lead, AffiliatePostbackEvent.LEAD),
      );
      for (let i = 0; i < 6; i++) {
        await db.query(
          `UPDATE lead.postback_delivery SET next_attempt_at = now() - interval '1 second' WHERE next_attempt_at IS NOT NULL`,
        );
        await svc.sendDue();
      }
      expect(calls).toHaveLength(5);
      expect(calls[0].headers['x-elchi-signature']).toBeUndefined();
      const [row] = (await svc.journal('77', {})).items;
      expect(row).toMatchObject({
        status: 'FAILED',
        attempts: 5,
        responseCode: 500,
        nextAttemptAt: null,
      });
    });

    it('postback URL i yo‘q sahifa — navbatga hech narsa yozilmaydi', async () => {
      const stream = await newStream();
      const lead = await db.getRepository(Lead).save(landingLead(stream.id));
      const { svc } = service([]);
      await db.transaction((m) =>
        svc.enqueue(m, lead, AffiliatePostbackEvent.LEAD),
      );
      expect(
        await db.query('SELECT count(*)::int AS n FROM lead.postback_delivery'),
      ).toEqual([{ n: 0 }]);
    });

    it('TC3, TC4: ichki manzil yoki ichki IP ga ochiladigan domen saqlanmaydi', async () => {
      const svc = new StreamService(
        db.getRepository(Stream),
        db.getRepository(Click),
        db.getRepository(Lead),
        {
          get: jest.fn(async () => null),
          list: jest.fn(async () => []),
        } as never,
        config,
      );
      const stream = await db.getRepository(Stream).save({
        code: 'ssrfss',
        affiliateId: '77',
        productId: '501',
        salePrice: '262000',
      });
      for (const postbackUrl of [
        'http://127.0.0.1/pb',
        'http://10.0.0.5/pb',
        'http://[::1]/pb',
      ])
        await expect(
          svc.update('77', stream.id, { postbackUrl }),
        ).rejects.toBeInstanceOf(BadRequestException);
      svc.resolveHost = async () => [{ address: '10.0.0.5' }];
      await expect(
        svc.update('77', stream.id, {
          postbackUrl: 'https://evil.example.com/pb',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      svc.resolveHost = async () => [{ address: '93.184.216.34' }];
      await expect(
        svc.update('77', stream.id, {
          postbackUrl: 'https://tracker.example.com/pb',
        }),
      ).resolves.toMatchObject({
        postbackUrl: 'https://tracker.example.com/pb',
      });
    });

    it('yetkazildi (order.status.changed) → «delivered» postback bir marta (BE-14, SOT-5)', async () => {
      const { lead } = await setup();
      const orders = new LeadOrderService(
        db,
        undefined,
        new PostbackService(db, config),
      );
      const ev = orderEvent({
        eventId: 'pb-del',
        orderId: '9001',
        leadId: lead.id,
        status: LeadOrderStatus.DELIVERED,
        occurredAt: new Date().toISOString(),
      });
      await orders.onOrderStatusChanged(ev);
      await orders.onOrderStatusChanged({
        ...ev,
        eventId: 'pb-rem',
        status: LeadOrderStatus.REMITTED,
      });
      await orders.onOrderStatusChanged({
        ...ev,
        eventId: 'pb-tr',
        status: LeadOrderStatus.IN_TRANSIT,
      });
      expect(
        await db.query('SELECT event FROM lead.postback_delivery'),
      ).toEqual([{ event: 'delivered' }]);
    });

    it('sir ochilmasa — imzosiz yuborilmaydi va FAILED bo‘ladi (abadiy navbatda qolmaydi)', async () => {
      const { lead, stream } = await setup();
      const { svc, calls } = service([200]);
      await db.transaction((m) =>
        svc.enqueue(m, lead, AffiliatePostbackEvent.LEAD),
      );
      await db.query(
        `UPDATE lead.stream SET postback_secret_enc = 'buzuq' WHERE id = $1`,
        [stream.id],
      );
      await svc.sendDue();
      expect(calls).toHaveLength(0);
      const [row] = await db.query(
        'SELECT attempts, next_attempt_at FROM lead.postback_delivery',
      );
      expect(row).toEqual({ attempts: 1, next_attempt_at: null });
      expect((await svc.journal('77', {})).items[0].status).toBe('FAILED');
    });

    it('navbat: «Tasdiqlandi» va «Rad etildi» postback navbatiga tushadi', async () => {
      const { lead } = await setup();
      const pb = new PostbackService(db, config);
      const geo = {
        ok: true,
        regionSoato: '1726',
        regionName: 'T',
        districtSoato: '1726266',
        districtName: 'Y',
        elchiRegionId: '1',
        elchiDistrictId: '10',
      };
      const address = new LeadAddressService(db, {
        send: jest.fn(() => of(geo)),
      } as never);
      const queue = new LeadQueueService(db, address, pb);
      await queue.setState('41', OperatorWorkState.ONLINE);
      await queue.takeNext('41');
      await queue.submitResult('41', lead.id, {
        outcome: LeadOutcome.REJECTED,
        rejectReason: 'NOT_NEEDED' as never,
      });
      expect(
        await db.query('SELECT event FROM lead.postback_delivery'),
      ).toEqual([{ event: 'rejected' }]);
    });
  });

  describe('BE-43: sotuvchining lid API si', () => {
    const keys = () => new ApiKeyService(db.getRepository(AffiliateApiKey));
    const geo = {
      ok: true,
      regionSoato: '1726',
      regionName: 'T',
      districtSoato: '1726266',
      districtName: 'Y',
      elchiRegionId: '1',
      elchiDistrictId: '10',
    };
    const intake = () =>
      new LeadIntakeService(
        db,
        db.getRepository(Stream),
        {
          get: jest.fn(async () => ({
            productId: '501',
            cpaAvailable: true,
            withdrawn: false,
            approvedPrice: 251000,
            maxSalePrice: 276000,
            stock: 5,
          })),
        } as never,
        new LeadAddressService(db, { send: jest.fn(() => of(geo)) } as never),
        new ConfigService({}),
      );
    const mkStream = (affiliateId: string, code: string) =>
      db
        .getRepository(Stream)
        .save({ code, affiliateId, productId: '501', salePrice: '262000' });
    const partner = (code: string, extra: Record<string, unknown> = {}) =>
      ({ code, name: 'Aziza', phone: '+998901234567', ...extra }) as never;

    it('kalit faqat bir marta: bazada xesh va boshi; ro‘yxatda kalitning o‘zi yo‘q', async () => {
      const created = await keys().create('77');
      expect(created.key).toMatch(/^elk_[A-Za-z0-9]{32}$/);
      const row = await db
        .getRepository(AffiliateApiKey)
        .findOneByOrFail({ id: created.id });
      expect(row.keyHash).toBe(hashApiKey(created.key));
      expect(row.keyPrefix).toBe(created.key.slice(0, 8));
      expect(JSON.stringify(await keys().list('77'))).not.toContain(
        created.key,
      );
    });

    it('TC4: kalitsiz yoki bekor qilingan → 401; TC3: 61-so‘rov → 429', async () => {
      const svc = keys();
      await expect(svc.authenticate(null)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      const k = await svc.create('77');
      const now = new Date();
      for (let i = 0; i < 60; i++) await svc.authenticate(k.key, now);
      await expect(svc.authenticate(k.key, now)).rejects.toMatchObject({
        status: 429,
      });
      await svc.revoke('77', k.id);
      await expect(
        svc.authenticate(k.key, new Date(now.getTime() + 61_000)),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(svc.revoke('78', k.id)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    (process.env.TEST_REDIS_URL ? it : it.skip)(
      'BE-36: ikki lead-service nusxasida kalit chegarasi umumiy (Redis) — 61-so‘rov qaysi nusxaga tushmasin 429',
      async () => {
        // ikkala nusxa bir xil prefiks (prod: `mp:rl:apikey:`); ishga tushirish bo‘yicha alohida — oldingi hisob aralashmasin
        const prefix = `test:apikey:${Date.now()}:`;
        const limiters = [0, 1].map(
          () =>
            new SharedRateLimiter({
              url: process.env.TEST_REDIS_URL,
              prefix,
              name: 'lead-test',
            }),
        );
        try {
          for (const l of limiters)
            for (let i = 0; i < 100 && l.store !== 'redis'; i++)
              await new Promise((r) => setTimeout(r, 20));
          expect(limiters.map((l) => l.store)).toEqual(['redis', 'redis']);
          const [a, b] = limiters.map(
            (l) => new ApiKeyService(db.getRepository(AffiliateApiKey), l),
          );
          const k = await a.create('77');
          for (let i = 0; i < 60; i++)
            await (i % 2 ? b : a).authenticate(k.key);
          await expect(b.authenticate(k.key)).rejects.toMatchObject({
            status: 429,
          });
          await expect(a.authenticate(k.key)).rejects.toMatchObject({
            status: 429,
          });
        } finally {
          await Promise.all(limiters.map((l) => l.close()));
        }
      },
    );

    it('TC1: kalit egasiga, navbatga, variant bo‘sh; TC2: takror Idempotency-Key — o‘sha lid', async () => {
      await mkStream('77', 'apiapi');
      const k = await keys().create('77');
      const first = await intake().createFromApi({
        apiKey: { id: k.id, affiliateId: '77' },
        idempotencyKey: 'ord-1001',
        lead: partner('apiapi', { sub1: 'site-a' }),
        ip: '203.0.113.50',
        userAgent: 'partner-bot',
      });
      const row = await db
        .getRepository(Lead)
        .findOneByOrFail({ id: first.leadId });
      expect(row).toMatchObject({
        source: LeadSource.API,
        affiliateId: '77',
        status: LeadStatus.NEW,
        variant: null,
        regionSoato: null,
        apiKeyId: k.id,
        sub1: 'site-a',
        consentAt: null,
      });
      const again = await intake().createFromApi({
        apiKey: { id: k.id, affiliateId: '77' },
        idempotencyKey: 'ord-1001',
        lead: partner('apiapi', { phone: '+998909999999' }),
        ip: null,
        userAgent: null,
      });
      expect(again).toEqual(first);
      expect(await db.getRepository(Lead).count()).toBe(1);
    });

    it('TC5: boshqa sotuvchining sahifasi → 403; qisman manzil → 400; to‘liq manzil yoziladi', async () => {
      await mkStream('78', 'begona');
      await mkStream('77', 'mening');
      const k = await keys().create('77');
      const apiKey = { id: k.id, affiliateId: '77' };
      await expect(
        intake().createFromApi({
          apiKey,
          idempotencyKey: null,
          lead: partner('begona'),
          ip: null,
          userAgent: null,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        intake().createFromApi({
          apiKey,
          idempotencyKey: null,
          lead: partner('mening', { regionSoato: '1726' }),
          ip: null,
          userAgent: null,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      const ok = await intake().createFromApi({
        apiKey,
        idempotencyKey: null,
        lead: partner('mening', {
          phone: '+998905550000',
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston 27',
          whereDeliver: CheckoutDeliveryDestination.CENTER,
        }),
        ip: null,
        userAgent: null,
      });
      expect(
        await db.getRepository(Lead).findOneByOrFail({ id: ok.leadId }),
      ).toMatchObject({
        regionSoato: '1726',
        whereDeliver: 'CENTER',
      });
    });

    it('API lidlariga IP qoidasi qo‘llanmaydi (so‘rovlar sotuvchi serveridan)', async () => {
      await mkStream('77', 'apiip1');
      const k = await keys().create('77');
      for (let i = 0; i < 7; i++)
        await intake().createFromApi({
          apiKey: { id: k.id, affiliateId: '77' },
          idempotencyKey: null,
          lead: partner('apiip1', { phone: `+99890600000${i}` }),
          ip: '203.0.113.60',
          userAgent: null,
        });
      expect(
        await db
          .getRepository(Lead)
          .count({ where: { reviewReason: LeadReviewReason.IP_RATE } }),
      ).toBe(0);
    });
  });
});
