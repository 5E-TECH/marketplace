import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PATTERN_METADATA } from '@nestjs/microservices/constants';
import { Client } from 'pg';
import { defer, from, Observable, of } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  CheckoutDeliveryDestination,
  LEAD_EVENTS,
  LeadConfirmedEvent,
  OutboxEvent,
  OutboxService,
  SITE_ORDER_RPC,
  SiteConfirmMode,
  SiteConfirmSmsEvent,
  StorefrontCartDto,
} from '@app/common';
import { StorefrontController } from '../apps/api-gateway/src/storefront/storefront.controller';
import { CatalogOfferController } from '../apps/catalog-service/src/catalog-offer.controller';
import { CatalogOfferService } from '../apps/catalog-service/src/catalog-offer.service';
import { CreativeService } from '../apps/catalog-service/src/creative.service';
import { CATALOG_DB } from '../apps/catalog-service/src/database';
import { Category } from '../apps/catalog-service/src/entities/category.entity';
import { Creative } from '../apps/catalog-service/src/entities/creative.entity';
import {
  BannedItem,
  ModerationCheckItem,
} from '../apps/catalog-service/src/entities/moderation-rules.entity';
import {
  ElchiTariffEntity,
  PriceDecision,
  PricePolicy,
} from '../apps/catalog-service/src/entities/pricing.entity';
import { ProductVariant } from '../apps/catalog-service/src/entities/product-variant.entity';
import { Product } from '../apps/catalog-service/src/entities/product.entity';
import { Shop } from '../apps/catalog-service/src/entities/shop.entity';
import { ModerationRulesService } from '../apps/catalog-service/src/moderation-rules.service';
import { PricingController } from '../apps/catalog-service/src/pricing.controller';
import { PricingService } from '../apps/catalog-service/src/pricing.service';
import { ProductService } from '../apps/catalog-service/src/product.service';
import { StorefrontController as CatalogStorefrontController } from '../apps/catalog-service/src/storefront.controller';
import { StorefrontService } from '../apps/catalog-service/src/storefront.service';
import { WholesalerService } from '../apps/catalog-service/src/wholesaler.service';
import { CartController } from '../apps/checkout-service/src/cart.controller';
import { CartService } from '../apps/checkout-service/src/cart.service';
import { CHECKOUT_DB } from '../apps/checkout-service/src/database';
import { LeadOrderStatusService } from '../apps/checkout-service/src/lead-order-status.service';
import { LeadOrderService } from '../apps/checkout-service/src/lead-order.service';
import { INVENTORY_DB } from '../apps/inventory-service/src/database';
import { InventoryService } from '../apps/inventory-service/src/inventory.service';
import { CatalogOfferClient } from '../apps/lead-service/src/catalog-offer.client';
import { LEAD_DB } from '../apps/lead-service/src/database';
import {
  Lead,
  LeadAttempt,
  LeadHistory,
  OfferContent,
  Stream,
} from '../apps/lead-service/src/entities';
import { LeadAddressService } from '../apps/lead-service/src/lead-address.service';
import { LeadCardService } from '../apps/lead-service/src/lead-card.service';
import { LeadIntakeService } from '../apps/lead-service/src/lead-intake.service';
import { SiteOrderService } from '../apps/lead-service/src/site-order.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithPostgres = url ? describe : describe.skip;
/** Sxema qulflari — har servis integratsion testlari bilan bir xil; o‘sish tartibida olinadi (o‘zaro kutish yo‘q). */
const LEAD_SCHEMA_TEST_LOCK = 2_304_002;
const CATALOG_SCHEMA_TEST_LOCK = 2_304_004;
const INVENTORY_SCHEMA_TEST_LOCK = 2_304_005;
const CHECKOUT_SCHEMA_TEST_LOCK = 2_304_006;
const SCHEMAS = [
  ['lead', LEAD_SCHEMA_TEST_LOCK],
  ['catalog', CATALOG_SCHEMA_TEST_LOCK],
  ['inventory', INVENTORY_SCHEMA_TEST_LOCK],
  ['checkout', CHECKOUT_SCHEMA_TEST_LOCK],
] as const;
const CONFIRM_URL = 'https://elchimarket.uz/buyurtma/tasdiq';

type Rpc = {
  send: (pattern: { cmd: string }, data: unknown) => Observable<unknown>;
};

/** RMQ orqali kelgandek: servis xatosi `{statusCode, message, errorCode}` bo‘lib qaytadi (RpcHttpExceptionFilter). */
const rpc = (work: () => Promise<unknown>) =>
  defer(() =>
    from(
      work().catch((error: unknown) => {
        if (error instanceof HttpException) {
          const response = error.getResponse() as {
            message?: string;
            errorCode?: string;
          };
          throw {
            statusCode: error.getStatus(),
            message: response?.message ?? error.message,
            errorCode: response?.errorCode,
          };
        }
        throw error;
      }),
    ),
  );

/** Haqiqiy `@MessagePattern` handlerlari bo‘yicha yo‘naltirish — servis RMQ da qabul qiladigan o‘sha metodlar. */
function router(...controllers: object[]): Rpc {
  const handlers = new Map<string, (data: unknown) => unknown>();
  for (const controller of controllers) {
    const proto = Object.getPrototypeOf(controller) as Record<
      string,
      (data: unknown) => unknown
    >;
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor') continue;
      const patterns = Reflect.getMetadata(PATTERN_METADATA, proto[name]) as
        Array<{ cmd?: string }> | undefined;
      for (const pattern of patterns ?? [])
        if (pattern.cmd)
          handlers.set(pattern.cmd, (data) =>
            proto[name].call(controller, data),
          );
    }
  }
  return {
    send: (pattern, data) =>
      rpc(async () => {
        const handler = handlers.get(pattern.cmd);
        if (!handler) throw new Error(`kutilmagan so‘rov: ${pattern.cmd}`);
        return handler(data);
      }),
  };
}

/**
 * BE-131 (SF-05 «Jami») haqiqiy PostgreSQL da: savat javobidagi yetkazish va «Jami» = SMS dagi summa = operator kartasi
 * = checkout buyurtmasi. Hamma qism — haqiqiy servislar (gateway savati, checkout savati va buyurtmasi, lead-service sayt
 * buyurtmasi va lid kartasi, catalog narx va yetkazish hisobi, HQ ombor); RMQ o‘rniga — `@MessagePattern` handlerlariga
 * to‘g‘ridan-to‘g‘ri yo‘naltirish. Yetkazish tarifi — migratsiyadagi sukut (TZ: 3 kg gacha 40 000, har ortiqcha kg
 * 4 000; ko‘rinadigan 30 000, eshikkacha +20 000).
 */
describeWithPostgres(
  'BE-131: savatdagi posilka yetkazishi = SMS = operator kartasi = buyurtma (PostgreSQL)',
  () => {
    let lock: Client | undefined;
    const sources: Record<string, DataSource> = {};
    let gateway: StorefrontController;
    let siteOrders: SiteOrderService;
    let cards: LeadCardService;
    let orders: LeadOrderService;
    let offers: CatalogOfferService;
    /** QA misoli: bir donasi 2 kg. */
    let heavy: string;
    /** Yengil tovar: 450 g. */
    let light: string;
    let phoneSeq = 0;

    const dataSource = (
      schema: string,
      config: { entities: unknown; migrations: unknown },
    ) =>
      new DataSource({
        type: 'postgres',
        url,
        schema,
        entities: config.entities as never,
        migrations: config.migrations as never,
        migrationsRun: true,
        synchronize: false,
        logging: false,
      }).initialize();

    beforeAll(async () => {
      if (!new URL(url!).pathname.toLowerCase().includes('test'))
        throw new Error('TEST_DATABASE_URL nomida "test" bo‘lishi kerak');
      lock = new Client({ connectionString: url });
      await lock.connect();
      for (const [schema, key] of SCHEMAS) {
        await lock.query('SELECT pg_advisory_lock($1)', [key]);
        await lock.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await lock.query(`CREATE SCHEMA ${schema}`);
      }
      const catalogDs = (sources.catalog = await dataSource(
        'catalog',
        CATALOG_DB,
      ));
      const leadDs = (sources.lead = await dataSource('lead', LEAD_DB));
      const inventoryDs = (sources.inventory = await dataSource(
        'inventory',
        INVENTORY_DB,
      ));
      const checkoutDs = (sources.checkout = await dataSource(
        'checkout',
        CHECKOUT_DB,
      ));

      // ─── catalog ───
      const pricing = new PricingService(
        catalogDs.getRepository(Product),
        catalogDs.getRepository(PricePolicy),
        catalogDs.getRepository(ElchiTariffEntity),
        catalogDs.getRepository(PriceDecision),
      );
      offers = new CatalogOfferService(
        catalogDs.getRepository(Product),
        pricing,
        catalogDs.getRepository(ProductVariant),
        { send: () => of({}) } as never, // qoldiq soni bu testga kerak emas
        new CreativeService(
          catalogDs.getRepository(Creative),
          catalogDs.getRepository(Product),
        ),
      );
      const catalog = router(
        new CatalogOfferController(offers),
        new PricingController(pricing),
        new CatalogStorefrontController(
          new StorefrontService(
            offers,
            catalogDs.getRepository(ProductVariant),
          ),
          undefined as never, // BE-136: to‘plam filtri bu testga kerak emas
        ),
      );
      const quiet = {
        emit: () => ({
          subscribe: (o: { complete?: () => void }) => o.complete?.(),
        }),
      } as never;
      const products = new ProductService(
        catalogDs.getRepository(Product),
        catalogDs.getRepository(Shop),
        catalogDs.getRepository(Category),
        catalogDs.getRepository(ProductVariant),
        quiet,
        new ModerationRulesService(
          catalogDs.getRepository(BannedItem),
          catalogDs.getRepository(ModerationCheckItem),
          catalogDs.getRepository(Category),
        ),
      );
      const wholesaler = await new WholesalerService(
        catalogDs.getRepository(Shop),
      ).create({
        name: 'Gadget Trade MChJ',
        legalType: 'LEGAL_ENTITY' as never,
        tin: '305123456',
        bankName: 'Kapitalbank',
        bankAccount: '20208000900123456001',
        bankMfo: '01158',
        contractNumber: 'K-2026/014',
        contractDate: '2026-11-20',
      });
      const inventory = new InventoryService(inventoryDs);
      const product = async (name: string, weightGrams: number) => {
        const created = await products.adminCreate(wholesaler.id, {
          wholesalerId: wholesaler.id,
          name,
          imageUrl: 'https://cdn.example.com/p.jpg',
          basePrice: 140_000,
          affiliateFee: 65_000,
          weightGrams,
          lengthMm: 200,
          widthMm: 120,
          heightMm: 80,
          mxikCode: '08517001001000000',
          packageCode: '1500012',
        });
        const id = String(created.id);
        await products.adminApprove(id, undefined, []);
        // sayt narxi — tasdiqlangan narx (tavsiya narxda, yashil)
        const view = await pricing.calculate(id);
        await pricing.decide(id, '8', { price: view.calculation.recommended });
        const variant = await catalogDs
          .getRepository(ProductVariant)
          .findOneByOrFail({ productId: id });
        await inventory.inbound({
          variantId: String(variant.id),
          warehouseId: await inventory.hqWarehouseId(),
          quantity: 100,
          reason: 'Qabul (test)',
          actorId: '1',
          idempotencyKey: `be131-${id}`,
        });
        return id;
      };
      heavy = await product('Termos 2 l', 2_000);
      light = await product('Simsiz quloqchin', 450);

      // ─── lead-service: sayt buyurtmasi va lid kartasi ───
      const config = new ConfigService({
        LEAD_PHONE_OPERATOR_CODES: '90,91,93,94,95,97,98,99',
        SITE_ORDER_CONFIRM_URL: CONFIRM_URL,
      });
      const geo = {
        send: () =>
          of({
            ok: true,
            regionSoato: '1726',
            regionName: 'Toshkent shahri',
            districtSoato: '1726266',
            districtName: 'Yunusobod tumani',
            elchiRegionId: '1',
            elchiDistrictId: '10',
          }),
      };
      const catalogOffers = new CatalogOfferClient(catalog as never);
      const address = new LeadAddressService(leadDs, geo as never);
      siteOrders = new SiteOrderService(
        leadDs,
        catalogOffers,
        address,
        new LeadIntakeService(
          leadDs,
          leadDs.getRepository(Stream),
          catalogOffers,
          address,
          config,
        ),
        config,
      );
      cards = new LeadCardService(
        leadDs.getRepository(Lead),
        leadDs.getRepository(LeadAttempt),
        leadDs.getRepository(LeadHistory),
        leadDs.getRepository(OfferContent),
        catalogOffers,
        catalog as never,
        geo as never,
      );
      const lead: Rpc = {
        send: (pattern, data) =>
          rpc(async () => {
            const input = data as never;
            if (pattern.cmd === SITE_ORDER_RPC.CREATE)
              return siteOrders.create(input);
            if (pattern.cmd === SITE_ORDER_RPC.CONFIRM)
              return siteOrders.confirm((data as { token: string }).token);
            throw new Error(`kutilmagan lid so‘rovi: ${pattern.cmd}`);
          }),
      };

      // ─── checkout: savat va liddan buyurtma (HQ ombor — haqiqiy) ───
      const inventoryClient: Rpc = {
        send: (pattern, data) =>
          rpc(async () => {
            if (pattern.cmd === 'inventory.reserve')
              return inventory.reserveAvailable(data as never);
            if (pattern.cmd === 'inventory.release')
              return inventory.release(data as never);
            if (pattern.cmd === 'inventory.commit')
              return inventory.commit(data as never);
            throw new Error(`kutilmagan ombor so‘rovi: ${pattern.cmd}`);
          }),
      };
      const outbox = new OutboxService(checkoutDs.getRepository(OutboxEvent));
      orders = new LeadOrderService(
        checkoutDs,
        outbox,
        new LeadOrderStatusService(
          checkoutDs,
          outbox,
          inventoryClient as never,
        ),
        catalog as never,
        inventoryClient as never,
      );
      const checkout = router(
        new CartController(
          new CartService(checkoutDs, catalog as never),
          catalog as never,
        ),
      );

      gateway = new StorefrontController(
        catalog as never,
        checkout as never,
        lead as never,
      );
    }, 300_000);

    afterAll(async () => {
      for (const [schema] of [...SCHEMAS].reverse()) {
        const ds = sources[schema];
        if (ds?.isInitialized) {
          await ds.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
          await ds.destroy();
        }
      }
      await lock?.end();
    });

    const money = (text: string) => {
      const match = /buyurtma ([\d ]+) so‘m/.exec(text);
      if (!match) throw new Error(`SMS da summa yo‘q: ${text}`);
      return Number(match[1].replace(/ /g, ''));
    };

    /**
     * Saytdagi yo‘l: savatga qo‘shish → savat (`whereDeliver`) → SMS bilan buyurtma → SMS havola → buyurtma. Har qadamdagi
     * yetkazish va jami qaytadi.
     */
    const journey = async (
      lines: Array<{ productId: string; quantity: number }>,
      whereDeliver: CheckoutDeliveryDestination,
    ) => {
      phoneSeq += 1;
      const session = `be131-session-${String(phoneSeq).padStart(4, '0')}`;
      const query = { whereDeliver };
      let added: StorefrontCartDto | undefined;
      for (const line of lines)
        added = await gateway.addItem(line, session, query);
      const cart = await gateway.cart(session, query);
      expect(added).toEqual(cart);

      const created = await gateway.order(
        {
          name: 'Aziza',
          phone: `+9989012300${String(phoneSeq).padStart(2, '0')}`,
          regionSoato: '1726',
          districtSoato: '1726266',
          addressLine: 'Turkiston ko‘chasi, 27-uy',
          whereDeliver,
          confirmMode: SiteConfirmMode.SMS,
          consentVersion: '2026-11-16',
        } as never,
        '',
        session,
        'jest',
      );
      expect(created.confirmMode).toBe(SiteConfirmMode.SMS);
      const outbox = (eventType: string) =>
        sources.lead.getRepository(OutboxEvent).find({
          where: { eventType, aggregateId: created.leadId },
          order: { id: 'ASC' },
        });
      const [sms] = await outbox(LEAD_EVENTS.SITE_CONFIRM_SMS);
      const smsText = (sms.payload as unknown as SiteConfirmSmsEvent).text;

      // operator kartasi (FE-09/FE-29) — lid yaratilgan holatda
      const card = await cards.build(
        await sources.lead
          .getRepository(Lead)
          .findOneByOrFail({ id: created.leadId }),
      );

      await gateway.confirm({
        token: smsText.slice(smsText.lastIndexOf('/') + 1),
      } as never);
      const [confirmed] = await outbox(LEAD_EVENTS.CONFIRMED);
      await expect(
        orders.onLeadConfirmed(
          confirmed.payload as unknown as LeadConfirmedEvent,
        ),
      ).resolves.toMatchObject({ accepted: true });
      const [order] = (await sources.checkout.query(
        `SELECT delivery_shown::int AS "deliveryShown", total_amount::int AS "totalAmount",
                weight_grams AS "weightGrams", status
           FROM checkout.sales_order WHERE lead_id = $1`,
        [created.leadId],
      )) as Array<{
        deliveryShown: number;
        totalAmount: number;
        weightGrams: number;
        status: string;
      }>;
      return { cart, smsTotal: money(smsText), card: card.price!, order };
    };

    /** Bitta testda solishtirish: savat = SMS = operator kartasi = buyurtma. */
    const expectSame = (
      result: Awaited<ReturnType<typeof journey>>,
      fee: number,
    ) => {
      const { cart, smsTotal, card, order } = result;
      expect(cart.delivery?.fee).toBe(fee);
      expect(card.deliveryFee).toBe(fee);
      expect(order.deliveryShown).toBe(fee);
      expect(order.status).toBe('CONFIRMED');
      expect(cart.grandTotal).toBe(cart.totalAmount + fee);
      expect(smsTotal).toBe(cart.grandTotal);
      expect(card.totalAmount).toBe(cart.grandTotal);
      expect(order.totalAmount).toBe(cart.grandTotal);
      expect(card.subtotal).toBe(cart.totalAmount);
      expect(order.weightGrams).toBe(cart.weightGrams);
    };

    it('TC1: 2 kg × 2 dona (4 kg) → savatda yetkazish 34 000 — operator kartasi, SMS va buyurtma bilan bir xil', async () => {
      const result = await journey(
        [{ productId: heavy, quantity: 2 }],
        CheckoutDeliveryDestination.CENTER,
      );
      // 4 kg → 3 kg dan +1 kg → tarif 44 000; ko‘rinadigan 30 000 + 4 000 (bir dona sahifadagi 30 000 dan ko‘p — QA SF-05)
      expect(result.cart).toMatchObject({
        totalQuantity: 2,
        weightGrams: 4_000,
        delivery: {
          whereDeliver: 'CENTER',
          fee: 34_000,
          mode: 'PARTIAL',
          options: { CENTER: 34_000, ADDRESS: 54_000 },
        },
      });
      expectSame(result, 34_000);
      expect(result.card.weightGrams).toBe(4_000);
    });

    it('TC1: 3 kg dan og‘ir ko‘p tovarli savat, eshikkacha → savat = SMS = operator kartasi = buyurtma', async () => {
      const result = await journey(
        [
          { productId: heavy, quantity: 2 },
          { productId: light, quantity: 1 },
        ],
        CheckoutDeliveryDestination.ADDRESS,
      );
      // 4 450 g → +2 kg → eshikkacha tarif 60 000 + 8 000; ko‘rinadigan 50 000 + 8 000; markazgacha — 38 000
      expect(result.cart).toMatchObject({
        weightGrams: 4_450,
        delivery: {
          whereDeliver: 'ADDRESS',
          fee: 58_000,
          mode: 'PARTIAL',
          options: { CENTER: 38_000, ADDRESS: 58_000 },
        },
      });
      expectSame(result, 58_000);
      expect(result.card.weightGrams).toBe(4_450);
    });

    it('TC2: bitta yengil tovar → yetkazish avvalgidek (sahifadagi summa 30 000), buyurtma bilan bir xil', async () => {
      const page = await offers.get(light);
      const result = await journey(
        [{ productId: light, quantity: 1 }],
        CheckoutDeliveryDestination.CENTER,
      );
      expect(page).toMatchObject({
        centerDeliveryFee: 30_000,
        addressDeliveryFee: 50_000,
      });
      expect(result.cart).toMatchObject({
        weightGrams: 450,
        delivery: {
          whereDeliver: 'CENTER',
          fee: page!.centerDeliveryFee,
          mode: 'PARTIAL',
          options: {
            CENTER: page!.centerDeliveryFee,
            ADDRESS: page!.addressDeliveryFee,
          },
        },
      });
      expectSame(result, 30_000);
    });
  },
);
