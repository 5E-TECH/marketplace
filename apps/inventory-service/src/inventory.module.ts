import { INVENTORY_DB } from './database';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ScheduleModule } from '@nestjs/schedule';
import { ClientsModule } from '@nestjs/microservices';
import {
  CommonConfigModule,
  ensureSchema,
  shouldRunMigrations,
  OutboxService,
  RmqClient,
  RmqQueue,
  ServiceHealthModule,
  rmqOptions,
  typeOrmOptions,
  UserNamesClient,
} from '@app/common';
import { InventoryService } from './inventory.service';
import { InboundController } from './inbound.controller';
import { InboundDisputeService } from './inbound-dispute.service';
import { InboundService } from './inbound.service';
import { LotExpiryWarningService } from './lot-expiry-warning.service';
import { LotReturnDecisionService } from './lot-return-decision.service';
import { LotReturnRequestService } from './lot-return-request.service';
import { ReturnInspectionService } from './return-inspection.service';
import { ReturnReviewController } from './return-review.controller';
import { ReturnReviewService } from './return-review.service';
import { StaleLotsController } from './stale-lots.controller';
import { StaleLotsService } from './stale-lots.service';
import { StockCountController } from './stock-count.controller';
import { StockCountService } from './stock-count.service';
import { StorageDayService } from './storage-day.service';
import { WholesalerStockService } from './wholesaler-stock.service';
import { WholesalerOrderReturnsController } from './wholesaler-order-returns.controller';
import { WholesalerOrderReturnsService } from './wholesaler-order-returns.service';
import { WholesalerReturnController } from './wholesaler-return.controller';
import { WholesalerReturnDocumentsService } from './wholesaler-return-documents.service';
import { WholesalerReturnService } from './wholesaler-return.service';
import {
  WholesalerAttentionController,
  WholesalerAttentionService,
} from './wholesaler-attention.service';
import { ReservationSweeperService } from './reservation-sweeper.service';
import { InventoryOutboxRelayService } from './inventory-outbox-relay.service';
import { InventoryOperationsController } from './inventory-operations.controller';
import { AdminInventoryController } from './admin-inventory.controller';
import { AdminInventoryQueryService } from './admin-inventory-query.service';
import { WarehouseSkuController } from './warehouse-sku.controller';
import { WarehouseSkuService } from './warehouse-sku.service';

const entities = INVENTORY_DB.entities;

@Module({
  imports: [
    CommonConfigModule,
    ServiceHealthModule.register('inventory-service'),
    ScheduleModule.forRoot(),
    ClientsModule.registerAsync([
      {
        name: RmqClient.CATALOG,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.CATALOG),
      },
      // BE-17 (OMB-3): partiya sotuvdan chiqdi — admin va superadminga xabar
      {
        name: RmqClient.NOTIFICATION,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions(
            [config.get<string>('RABBITMQ_URL')!],
            RmqQueue.NOTIFICATION,
          ),
      },
      // BE-118: pullik saqlash uchun kunlik son (outbox)
      {
        name: RmqClient.FINANCE,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.FINANCE),
      },
      // aktlarda xodim ismi (`#ID` o‘rniga) — `UserNamesClient`
      {
        name: RmqClient.IDENTITY,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.IDENTITY),
      },
    ]),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: async (config: ConfigService) => {
        await ensureSchema(config, 'inventory');
        return {
          ...typeOrmOptions(config, INVENTORY_DB.schema, INVENTORY_DB.entities),
          synchronize: false,
          migrations: INVENTORY_DB.migrations,
          migrationsRun: shouldRunMigrations(config),
        };
      },
    }),
    TypeOrmModule.forFeature(entities),
  ],
  controllers: [
    InventoryOperationsController,
    AdminInventoryController,
    InboundController,
    WholesalerAttentionController,
    // BE-57 (OMB-6): optovikka topshirish akti (OT-…)
    WholesalerReturnController,
    // BE-61 (OPT-3): kabinet «Qaytganlar» — saralash natijasi va OT-aktlar
    WholesalerOrderReturnsController,
    // BE-98 (OMB-8): 90 kun sotilmagan partiyalar — ro‘yxat va haftalik xabar
    StaleLotsController,
    // BE-97 (OMB-7): inventarizatsiya — vazifa, sanash, farqni tasdiqlash
    StockCountController,
    // BE-59 (OMB-2): SKU va yacheyka skani, ko‘chirish, SKU yorlig‘i, yacheyka ma’lumotnomasi
    WarehouseSkuController,
    // BE-25 (FE-18 §3.2–§3.4): saralanganlar, brak aktlari va brak rasmlari
    ReturnReviewController,
  ],
  providers: [
    InboundService,
    // BE-58: sotuvdan chiqishi yaqin partiya — optovikka kunlik ogohlantirish (outbox)
    LotExpiryWarningService,
    // BE-98 (OMB-8): 90 kun sotilmagan partiyalar — optovikka haftalik ro‘yxat (outbox)
    StaleLotsService,
    // BE-97 (OMB-7): inventarizatsiya — kunlik avtomatik vazifa, 0,5% xabari (outbox)
    StockCountService,
    // BE-118 (OMB-9): pullik saqlash uchun kunlik son — moliyaga (outbox)
    StorageDayService,
    ReturnInspectionService,
    ReturnReviewService,
    WholesalerStockService,
    LotReturnRequestService,
    LotReturnDecisionService,
    InboundDisputeService,
    WholesalerAttentionService,
    WholesalerReturnService,
    WholesalerReturnDocumentsService,
    WholesalerOrderReturnsService,
    InventoryService,
    ReservationSweeperService,
    OutboxService,
    InventoryOutboxRelayService,
    AdminInventoryQueryService,
    WarehouseSkuService,
    UserNamesClient,
  ],
  exports: [InventoryService],
})
export class InventoryModule {}
