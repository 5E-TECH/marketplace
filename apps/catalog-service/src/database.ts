import type { DatabaseDefinition } from '@app/common';
import { FixProductStatusDefault1795910400000 } from './migrations/1795910400000-fix-product-status-default';
import { WholesalerCpaProduct1796083200000 } from './migrations/1796083200000-wholesaler-cpa-product';
import { Pricing1796169600000 } from './migrations/1796169600000-pricing';
import { Creative1796515200000 } from './migrations/1796515200000-creative';
import { WholesalerCabinet1798329600000 } from './migrations/1798329600000-wholesaler-cabinet';
import { ProductBlockReason1797379200000 } from './migrations/1797379200000-product-block-reason';
import { CategoryFlags1798502400000 } from './migrations/1798502400000-category-flags';
import { ProductMarketSource1798588800000 } from './migrations/1798588800000-product-market-source';
import { ProductUpsellPair1799366400000 } from './migrations/1799366400000-product-upsell-pair';
import { WholesalerProfileFields1800000000100 } from './migrations/1800000000100-wholesaler-profile-fields';
import { ProductStatusHistory1800000000200 } from './migrations/1800000000200-product-status-history';
import { WholesalerChangeRequest1800000000900 } from './migrations/1800000000900-wholesaler-change-request';
import { ModerationRules1800000006400 } from './migrations/1800000006400-moderation-rules';
import { ModerationListFields1800000010720 } from './migrations/1800000010720-moderation-list-fields';
import { CatalogOutbox1800000006800 } from './migrations/1800000006800-catalog-outbox';
import { BasePriceRequest1800000010000 } from './migrations/1800000010000-base-price-request';
import { PricePolicySchedule1800000010350 } from './migrations/1800000010350-price-policy-schedule';
import { BasePriceRequest } from './entities/base-price-request.entity';
import { OutboxEvent } from '@app/common';
import {
  BannedItem,
  ModerationCheckItem,
  ProductModerationCheck,
} from './entities/moderation-rules.entity';
import { Creative } from './entities/creative.entity';
import { ProductFiscalCodes1797033600000 } from './migrations/1797033600000-product-fiscal-codes';
import {
  ElchiTariffEntity,
  PriceDecision,
  PricePolicy,
  PricePolicySchedule,
} from './entities/pricing.entity';
import { CreateCatalogTables1721736000000 } from './migrations/1721736000000-create-catalog-tables';
import { DefaultProductActive1724414400000 } from './migrations/1724414400000-default-product-active';
import { CreateFavorites1723300000000 } from './migrations/1723300000000-create-favorites';
import { AddGuestFavorites1724500800000 } from './migrations/1724500800000-add-guest-favorites';
import { CreateReviews1724846400000 } from './migrations/1724846400000-create-reviews';
import { AddProductModeration1725105600000 } from './migrations/1725105600000-add-product-moderation';
import { AddShopFeatured1725192000000 } from './migrations/1725192000000-add-shop-featured';
import { AddShopTariffs1725372000000 } from './migrations/1725372000000-add-shop-tariffs';
import { CreateBanners1726588800000 } from './migrations/1726588800000-create-banners';
import { MoneyToBigint1795219200000 } from './migrations/1795219200000-money-to-bigint';
import { Shop } from './entities/shop.entity';
import { Category } from './entities/category.entity';
import { Product } from './entities/product.entity';
import { ProductVariant } from './entities/product-variant.entity';
import { Banner } from './entities/banner.entity';
// BE-70: eski xaridor sevimlilari va sharhlari
import { DropLegacyFavoriteReview1800000011702 } from './migrations/1800000011702-drop-legacy-favorite-review';
// BE-136: asosiy sayt to‘plamlari
import { Be136Collections1800000136000 } from './migrations/1800000136000-be136-collections';
import { Be144CertificateRemoved1800000144000 } from './migrations/1800000144000-be144-certificate-removed'; // BE-144
import { Collection } from './entities/collection.entity';
import { CollectionItem } from './entities/collection-item.entity';

/**
 * catalog-service bazasi (BE-04): sxema, entity va migratsiyalar bitta joyda — modul (`catalog.module.ts`) va migratsiya CLI
 * (`migrate.ts`) shu ro‘yxatdan foydalanadi. Yangi migratsiya shu yerga qo‘shiladi.
 */
export const CATALOG_DB: DatabaseDefinition = {
  schema: 'catalog',
  entities: [
    Shop,
    Category,
    Product,
    ProductVariant,
    Banner,
    PricePolicy,
    ElchiTariffEntity,
    PriceDecision,
    Creative,
    // BE-64: taqiqlangan ro‘yxat va tekshiruv ro‘yxati
    BannedItem,
    ModerationCheckItem,
    ProductModerationCheck,
    // BE-68: hodisalar outbox orqali
    OutboxEvent,
    // BE-100: bazaviy narxni o‘zgartirish so‘rovi
    BasePriceRequest,
    // BE-25 (FE-14): rejalashtirilgan narx sozlamasi
    PricePolicySchedule,
    // BE-136
    Collection,
    CollectionItem,
  ],
  migrations: [
    CreateCatalogTables1721736000000,
    DefaultProductActive1724414400000,
    CreateFavorites1723300000000,
    AddGuestFavorites1724500800000,
    CreateReviews1724846400000,
    AddProductModeration1725105600000,
    AddShopFeatured1725192000000,
    AddShopTariffs1725372000000,
    CreateBanners1726588800000,
    MoneyToBigint1795219200000,
    FixProductStatusDefault1795910400000,
    WholesalerCpaProduct1796083200000,
    Pricing1796169600000,
    Creative1796515200000,
    WholesalerCabinet1798329600000,
    ProductBlockReason1797379200000,
    ProductFiscalCodes1797033600000,
    CategoryFlags1798502400000,
    ProductMarketSource1798588800000,
    ProductUpsellPair1799366400000,
    WholesalerProfileFields1800000000100,
    ProductStatusHistory1800000000200,
    WholesalerChangeRequest1800000000900,
    ModerationRules1800000006400,
    CatalogOutbox1800000006800,
    BasePriceRequest1800000010000,
    PricePolicySchedule1800000010350,
    ModerationListFields1800000010720, // BE-25 (FE-45)
    // BE-70
    DropLegacyFavoriteReview1800000011702,
    Be136Collections1800000136000, // BE-136
    Be144CertificateRemoved1800000144000, // BE-144
  ],
};
