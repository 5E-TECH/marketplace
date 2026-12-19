import { CATALOG_DB } from './database';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ClientsModule } from '@nestjs/microservices';
import { ScheduleModule } from '@nestjs/schedule';
import {
  CommonConfigModule,
  ensureSchema,
  OutboxService,
  shouldRunMigrations,
  RmqClient,
  RmqQueue,
  ServiceHealthModule,
  rmqOptions,
  typeOrmOptions,
} from '@app/common';
import { SellerShopController } from './seller-shop.controller';
import { SellerShopService } from './seller-shop.service';
import { AdminShopController } from './admin-shop.controller';
import { AdminShopService } from './admin-shop.service';
import { CategoryController } from './category.controller';
import { CategoryService } from './category.service';
import { ProductController } from './product.controller';
import { ProductService } from './product.service';
import { ProductVariantController } from './product-variant.controller';
import { ProductVariantService } from './product-variant.service';
import { StorefrontController } from './storefront.controller';
import { StorefrontService } from './storefront.service';
import { FavoriteController } from './favorite.controller';
import { FavoriteService } from './favorite.service';
import { BannerController } from './banner.controller';
import { BannerService } from './banner.service';
import { ReviewController } from './review.controller';
import { ReviewService } from './review.service';
import { CategorySeeder } from './seed/category.seeder';
import { WholesalerController } from './wholesaler.controller';
import { WholesalerService } from './wholesaler.service';
import { CreativeController } from './creative.controller';
import { CreativeService } from './creative.service';
import { CatalogOfferController } from './catalog-offer.controller';
import { CatalogOfferService } from './catalog-offer.service';
import { PricingController } from './pricing.controller';
import { PricingService } from './pricing.service';
import { ProductArchiveService } from './product-archive.service';
import { ProductUpsellService } from './product-upsell.service';
import { AdminProductListService } from './admin-product-list.service';
import { WholesalerCabinetController } from './wholesaler-cabinet/wholesaler-cabinet.controller';
import { WholesalerCabinetService } from './wholesaler-cabinet/wholesaler-cabinet.service';
import { WholesalerChangeRequestController } from './wholesaler-cabinet/wholesaler-change-request.controller';
import { WholesalerChangeRequestService } from './wholesaler-cabinet/wholesaler-change-request.service';
import { ModerationRulesController } from './moderation-rules.controller';
import { ModerationRulesService } from './moderation-rules.service';
// BE-68: hodisalar outbox orqali
import { CatalogOutboxRelayService } from './catalog-outbox-relay.service';
// BE-100: bazaviy narxni o‘zgartirish so‘rovi
import { BasePriceRequestController } from './base-price-request.controller';
import { BasePriceRequestService } from './base-price-request.service';
import { OfferScriptsGate } from './offer-scripts.gate';

const entities = CATALOG_DB.entities;

@Module({
  imports: [
    CommonConfigModule,
    // BE-68: outbox relayi (@Cron)
    ScheduleModule.forRoot(),
    ServiceHealthModule.register('catalog-service'),
    ClientsModule.registerAsync([
      {
        name: RmqClient.CHECKOUT,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.CHECKOUT),
      },
      {
        name: RmqClient.SEARCH,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.SEARCH),
      },
      {
        name: RmqClient.NOTIFICATION,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions(
            [config.get<string>('RABBITMQ_URL')!],
            RmqQueue.NOTIFICATION,
          ),
      },
      {
        // BE-16: offer qoldig‘i (`inventory.available`)
        name: RmqClient.INVENTORY,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.INVENTORY),
      },
      {
        name: RmqClient.INTEGRATION,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions(
            [config.get<string>('RABBITMQ_URL')!],
            RmqQueue.INTEGRATION,
          ),
      },
      {
        // BE-90 (OPR-10): faollashtirishda offer skriptlari (`lead.offer-content.get`)
        name: RmqClient.LEAD,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.LEAD),
      },
    ]),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: async (config: ConfigService) => {
        await ensureSchema(config, 'catalog');
        return {
          ...typeOrmOptions(config, CATALOG_DB.schema, CATALOG_DB.entities),
          synchronize: false,
          migrations: CATALOG_DB.migrations,
          migrationsRun: shouldRunMigrations(config),
        };
      },
    }),
    TypeOrmModule.forFeature(entities),
  ],
  controllers: [
    SellerShopController,
    AdminShopController,
    CategoryController,
    ProductController,
    ProductVariantController,
    StorefrontController,
    FavoriteController,
    ReviewController,
    BannerController,
    WholesalerController,
    WholesalerCabinetController,
    WholesalerChangeRequestController,
    CatalogOfferController,
    CreativeController,
    PricingController,
    ModerationRulesController, // BE-64
    BasePriceRequestController, // BE-100
  ],
  providers: [
    SellerShopService,
    AdminShopService,
    CategoryService,
    ProductService,
    ProductArchiveService,
    ProductUpsellService,
    AdminProductListService,
    ProductVariantService,
    StorefrontService,
    FavoriteService,
    ReviewService,
    BannerService,
    CategorySeeder,
    WholesalerService,
    CatalogOfferService,
    PricingService,
    WholesalerCabinetService,
    WholesalerChangeRequestService,
    CreativeService,
    ModerationRulesService, // BE-64
    // BE-68
    OutboxService,
    CatalogOutboxRelayService,
    BasePriceRequestService, // BE-100
    OfferScriptsGate, // BE-90
  ],
})
export class CatalogModule {}
