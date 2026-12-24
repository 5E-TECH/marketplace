import { Client } from 'pg';
import { ConfigService } from '@nestjs/config';
import { of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CatalogOfferSnapshot,
  CheckoutDeliveryDestination,
  LEAD_EVENTS,
  LeadOrderReaskedEvent,
  LeadOrderStatus,
  LeadSource,
  LeadStatus,
  OutboxEvent,
  SiteConfirmMode,
} from '@app/common';
import { LEAD_DB } from './database';
import { Lead, Stream } from './entities';
import { LeadAddressService } from './lead-address.service';
import { LeadIntakeService } from './lead-intake.service';
import { LeadOutboxRelayService } from './lead-outbox-relay.service';
import { SiteOrderService } from './site-order.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeWithPostgres = testDatabaseUrl ? describe : describe.skip;
/** lead sxemasini DROP/CREATE qiladigan spec’lar bilan bir xil qulf (lead.integration.spec). */
const LEAD_SCHEMA_TEST_LOCK = 2_304_002;
const PHONE = '+998901234567';

/**
 * BE-96 (TZ 6.5 BUY-7) «Mijoz qayta so‘ragan» manbasi — lead-service: yetkazilmagan buyurtmasi bor raqamdan yangi
 * ariza (sotuvchi sahifasi yoki sayt) ariza tranzaksiyasida `lead.order.reasked` outbox hodisasini yozadi; relay uni
 * checkout ga beradi. Haqiqiy PostgreSQL; katalog va geo — namuna.
 */
describeWithPostgres(
  'BE-96 mijoz qayta so‘ragan — lead outbox (PostgreSQL)',
  () => {
    let db: DataSource;
    let schemaLock: Client | undefined;
    const geo = {
      ok: true,
      regionSoato: '1726',
      regionName: 'Toshkent shahri',
      districtSoato: '1726266',
      districtName: 'Yunusobod tumani',
      elchiRegionId: '1',
      elchiDistrictId: '10',
    };
    const offer = (productId: string): CatalogOfferSnapshot =>
      ({
        productId,
        name: productId === '501' ? 'Simsiz quloqchin' : 'Termos 1 l',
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
        approvedPrice: 251_000,
        maxSalePrice: 276_000,
        affiliateFee: 65_000,
        centerDeliveryFee: 30_000,
        addressDeliveryFee: 50_000,
        stock: 10,
        creatives: [],
        createdAt: '2026-11-10T09:00:00.000Z',
      }) as CatalogOfferSnapshot;
    const catalog = {
      get: jest.fn(async ({ productId }: { productId: string }) =>
        offer(productId),
      ),
      list: jest.fn(async ({ productIds }: { productIds: string[] }) =>
        productIds.map(offer),
      ),
      orderSnapshotMany: jest.fn(async () => ({
        items: [],
        delivery: { mode: 'PARTIAL', shown: 50_000, elchiTariff: 60_000 },
      })),
    };
    const config = () =>
      new ConfigService({
        LEAD_PHONE_OPERATOR_CODES: '90,91,93,94,95,97,98,99',
      });
    const address = () =>
      new LeadAddressService(db, { send: jest.fn(() => of(geo)) } as never);
    const intake = () =>
      new LeadIntakeService(
        db,
        db.getRepository(Stream),
        catalog as never,
        address(),
        config(),
      );
    const landing = (code: string, phone = PHONE) =>
      intake().create({
        lead: {
          code,
          name: 'Aziza',
          phone,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.ADDRESS,
          consentVersion: '2026-11-16',
        } as never,
        ip: '203.0.113.7',
        userAgent: 'jest',
      });
    const site = () =>
      new SiteOrderService(
        db,
        catalog as never,
        address(),
        intake(),
        config(),
      ).create({
        order: {
          name: 'Aziza',
          phone: PHONE,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.ADDRESS,
          confirmMode: SiteConfirmMode.CALL,
          consentVersion: '2026-11-16',
        } as never,
        lines: [{ productId: '502', quantity: 1 }],
        ip: '203.0.113.7',
        userAgent: 'jest',
      });
    /** Avval tasdiqlangan, buyurtmasi bor lid (holati — `order.status.changed` dan). */
    const ordered = (
      orderId: string,
      orderStatus: LeadOrderStatus | null,
      extra: Partial<Lead> = {},
    ) =>
      db.getRepository(Lead).save(
        db.getRepository(Lead).create({
          source: LeadSource.LANDING,
          // beforeEach dagi oqimlar: 1 — 'aaaaaa' (501), 2 — 'bbbbbb' (777)
          streamId: extra.productId === '777' ? '2' : '1',
          affiliateId: '42',
          productId: '501',
          name: 'Aziza',
          phoneE164: PHONE,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver: CheckoutDeliveryDestination.ADDRESS,
          salePrice: '262000',
          status: LeadStatus.CONFIRMED,
          orderId,
          orderStatus,
          ...extra,
        }),
      );
    const reasked = () =>
      db.getRepository(OutboxEvent).find({
        where: { eventType: LEAD_EVENTS.ORDER_REASKED },
        order: { id: 'ASC' },
      });

    beforeAll(async () => {
      if (!new URL(testDatabaseUrl!).pathname.toLowerCase().includes('test'))
        throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
      db = new DataSource({
        type: 'postgres',
        url: testDatabaseUrl,
        schema: 'lead',
        entities: LEAD_DB.entities as never,
        migrations: LEAD_DB.migrations as never,
        synchronize: false,
        logging: false,
      });
      schemaLock = new Client({ connectionString: testDatabaseUrl });
      await schemaLock.connect();
      await schemaLock.query('SELECT pg_advisory_lock($1)', [
        LEAD_SCHEMA_TEST_LOCK,
      ]);
      await db.initialize();
      await db.query('DROP SCHEMA IF EXISTS lead CASCADE');
      await db.query('CREATE SCHEMA lead');
      await db.runMigrations();
    }, 300_000);

    afterAll(async () => {
      if (db?.isInitialized) {
        await db.query('DROP SCHEMA IF EXISTS lead CASCADE');
        await db.destroy();
      }
      await schemaLock?.end();
    });

    beforeEach(async () => {
      await db.query(
        'TRUNCATE lead.lead_item, lead.lead_history, lead.outbox_event, lead.lead, lead.stream RESTART IDENTITY CASCADE',
      );
      await db.getRepository(Stream).save([
        {
          code: 'aaaaaa',
          affiliateId: '77',
          productId: '501',
          salePrice: '262000',
        },
        {
          code: 'bbbbbb',
          affiliateId: '78',
          productId: '777',
          salePrice: '120000',
        },
      ]);
    });

    it('TC2: buyurtmasi «Yo‘lda» raqamdan yangi ariza (shu yoki boshqa tovar) → `lead.order.reasked`, eventId barqaror', async () => {
      const own = await ordered('15', LeadOrderStatus.IN_TRANSIT);
      const before = new Date();
      const first = await landing('bbbbbb');
      const again = await landing('aaaaaa');

      const events = await reasked();
      expect(events.map((e) => e.payload)).toEqual([
        {
          eventId: `order-reasked:15:lead:${first.leadId}`,
          orderId: '15',
          leadId: first.leadId,
          orderLeadId: own.id,
          occurredAt: expect.any(String),
        },
        {
          eventId: `order-reasked:15:lead:${again.leadId}`,
          orderId: '15',
          leadId: again.leadId,
          orderLeadId: own.id,
          occurredAt: expect.any(String),
        },
      ] satisfies LeadOrderReaskedEvent[]);
      expect(events.map((e) => [e.aggregateType, e.aggregateId])).toEqual([
        ['lead', first.leadId],
        ['lead', again.leadId],
      ]);
      expect(
        new Date(
          (events[0].payload as unknown as LeadOrderReaskedEvent).occurredAt,
        ).getTime(),
      ).toBeGreaterThanOrEqual(before.getTime() - 1000);
    });

    it('sayt buyurtmasi ham; holati hali kelmagan (yangi) buyurtma ham ochiq; ikki ochiq buyurtma — ikkalasiga', async () => {
      await ordered('15', null);
      await ordered('16', LeadOrderStatus.PACKED, { productId: '777' });
      const res = await site();
      expect(
        (await reasked()).map(
          (e) => (e.payload as unknown as LeadOrderReaskedEvent).eventId,
        ),
      ).toEqual([
        `order-reasked:15:lead:${res.leadId}`,
        `order-reasked:16:lead:${res.leadId}`,
      ]);
    });

    it('yetkazilgan, rad etilgan, yopilgan buyurtma yoki boshqa raqam — hodisa yo‘q', async () => {
      await ordered('15', LeadOrderStatus.DELIVERED);
      await ordered('16', LeadOrderStatus.REFUSED);
      await ordered('17', LeadOrderStatus.CANCELLED);
      await ordered('18', LeadOrderStatus.IN_TRANSIT, {
        phoneE164: '+998907654321',
      });
      await ordered('19', LeadOrderStatus.IN_TRANSIT, { isDeleted: true });
      await landing('bbbbbb');
      expect(await reasked()).toEqual([]);
    });

    it('relay `lead.order.reasked` ni checkout ga beradi (notification ga emas)', async () => {
      await ordered('15', LeadOrderStatus.HANDED_TO_ELCHI);
      const res = await landing('bbbbbb');
      const checkout = { emit: jest.fn(() => of(undefined)) };
      const notification = { emit: jest.fn(() => of(undefined)) };
      const relay = new LeadOutboxRelayService(
        db.getRepository(OutboxEvent),
        checkout as never,
        notification as never,
        new ConfigService({ LEAD_OUTBOX_RELAY: 'on' }),
      );
      await relay.relay();
      expect(checkout.emit).toHaveBeenCalledWith(
        LEAD_EVENTS.ORDER_REASKED,
        expect.objectContaining({
          eventId: `order-reasked:15:lead:${res.leadId}`,
          orderId: '15',
        }),
      );
      expect(notification.emit).not.toHaveBeenCalledWith(
        LEAD_EVENTS.ORDER_REASKED,
        expect.anything(),
      );
    });
  },
);
