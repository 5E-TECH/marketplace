import { CHECKOUT_DB } from './database';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientsModule } from '@nestjs/microservices';
import { ScheduleModule } from '@nestjs/schedule';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  CommonConfigModule,
  OutboxEvent,
  OutboxService,
  ensureSchema,
  shouldRunMigrations,
  RmqClient,
  UserNamesClient,
  RmqQueue,
  ServiceHealthModule,
  rmqOptions,
  typeOrmOptions,
} from '@app/common';
import { SellerOrdersController } from './seller-orders.controller';
import { SellerOrdersService } from './seller-orders.service';
import { AdminOrdersRpcController } from './admin-orders.controller';
import { AdminOrdersService } from './admin-orders.service';
import { AdminOrderAddressController } from './admin-order-address.controller';
import { AdminOrderAddressService } from './admin-order-address.service';
import { CartController } from './cart.controller';
import { CartService } from './cart.service';
import { CheckoutController } from './checkout.controller';
import { CheckoutService } from './checkout.service';
import { ConfirmSalesOrderService } from './confirm-sales-order.service';
import { ElchiWebhookService } from './elchi-webhook.service';
import { ElchiLeadWebhookService } from './elchi-lead-webhook.service';
import { ShippingLabelService } from './shipping-label.service';
import { AdminIntegrationQueryService } from './admin-integration-query.service';
import { CheckoutOutboxRelayService } from './checkout-outbox-relay.service';
import { ReturnRequestsController } from './return-requests.controller';
import { ReturnRequestService } from './return-request.service';
import { ReturnRequestQueryService } from './return-request-query.service';
import { ReturnRefundService } from './return-refund.service';
import { ReturnNotifierService } from './return-notifier.service';
import { LeadReturnService } from './lead-return.service';
import { ReturnPhotoService } from './return-photo.service';
import { LeadOrderController } from './lead-order.controller';
import { LeadOrderService } from './lead-order.service';
import { LeadOrderStatusService } from './lead-order-status.service';
import { LeadOrderSettleService } from './lead-order-settle.service';
import { FulfillmentController } from './fulfillment.controller';
import { WarehouseReturnsController } from './warehouse-returns.controller';
import { ReturnReceiptController } from './return-receipt.controller';
import { ReturnReceiptService } from './return-receipt.service';
import { ReturnReceiptViews } from './return-receipt.views';
import { WarehouseReturnsService } from './warehouse-returns.service';
import { WholesalerOrdersController } from './wholesaler-orders.controller';
import { WholesalerOrdersService } from './wholesaler-orders.service';
import { WholesalerSalesController } from './wholesaler-sales.controller';
import { WholesalerSalesService } from './wholesaler-sales.service';
import { WholesalerHandoverController } from './wholesaler-handover.controller';
import { WholesalerHandoverService } from './wholesaler-handover.service';
import { FulfillmentService } from './fulfillment.service';
import { ElchiParcelEventsService } from './elchi-parcel-events.service';
import { ProblemOrdersController } from './problem-orders.controller';
import { ProblemOrdersService } from './problem-orders.service';
import { ElchiForecastController } from './elchi-forecast.controller';
import { ElchiForecastService } from './elchi-forecast.service';
import {
  ELCHI_FORECAST_CHANNEL,
  elchiForecastChannelFactory,
} from './elchi-forecast.channel';

import {
  ElchiCheckController,
  ElchiCheckParcelsService,
} from './elchi-check.controller';
import {
  ProductOpenOrdersController,
  ProductOpenOrdersService,
} from './product-open-orders.controller';
import { OrderPiiMaskController } from './pii/order-pii-mask.controller'; // BE-127
import { OrderPiiMaskService } from './pii/order-pii-mask.service';
// BE-107 (SAYT-3): mijoz kabineti
import { CustomerOrdersController } from './customer-orders.controller';
import { CustomerOrdersService } from './customer-orders.service';
@Module({
  imports: [
    CommonConfigModule,
    ScheduleModule.forRoot(),
    ServiceHealthModule.register('checkout-service'),
    ClientsModule.registerAsync([
      {
        name: RmqClient.CATALOG,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.CATALOG),
      },
      {
        name: RmqClient.IDENTITY,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.IDENTITY),
      },
      {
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
        name: RmqClient.NOTIFICATION,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions(
            [config.get<string>('RABBITMQ_URL')!],
            RmqQueue.NOTIFICATION,
          ),
      },
      {
        name: RmqClient.PAYMENT,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.PAYMENT),
      },
      {
        name: RmqClient.FINANCE,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.FINANCE),
      },
      // BE-18: order.status.changed va order.create-failed lid servisiga
      {
        name: RmqClient.LEAD,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.LEAD),
      },
    ]),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: async (config: ConfigService) => {
        await ensureSchema(config, 'checkout');
        return {
          ...typeOrmOptions(config, CHECKOUT_DB.schema, CHECKOUT_DB.entities),
          synchronize: false,
          migrations: CHECKOUT_DB.migrations,
          migrationsRun: shouldRunMigrations(config),
        };
      },
    }),
    TypeOrmModule.forFeature([OutboxEvent]),
  ],
  controllers: [
    AdminOrdersRpcController,
    AdminOrderAddressController, // BE-143
    SellerOrdersController,
    CartController,
    CheckoutController,
    ReturnRequestsController,
    LeadOrderController,
    FulfillmentController,
    WarehouseReturnsController,
    ReturnReceiptController,
    ElchiCheckController,
    ProductOpenOrdersController,
    WholesalerSalesController,
    // BE-61 (OPT-3): optovik kabineti — buyurtmalar va qaytganlar ro‘yxati
    WholesalerOrdersController,
    WholesalerHandoverController,
    // BE-96 (BUY-7): muammoli buyurtmalar — nazoratchi ro‘yxati, «Hal qilindi», qayta so‘rov hodisasi
    ProblemOrdersController,
    // BE-101 (ELC-7): Elchi quvvat prognozi — admin ko‘rinishi va yuborish tarixi
    ElchiForecastController,
    OrderPiiMaskController, // BE-127
    CustomerOrdersController, // BE-107
  ],
  providers: [
    WarehouseReturnsService,
    ReturnReceiptService,
    ReturnReceiptViews,
    AdminOrdersService,
    AdminOrderAddressService, // BE-143
    UserNamesClient,
    SellerOrdersService,
    CartService,
    CheckoutService,
    ConfirmSalesOrderService,
    ElchiWebhookService,
    ElchiLeadWebhookService,
    ShippingLabelService,
    AdminIntegrationQueryService,
    ReturnRequestService,
    ReturnRequestQueryService,
    ReturnRefundService,
    ReturnNotifierService,
    LeadReturnService,
    ReturnPhotoService,
    OutboxService,
    CheckoutOutboxRelayService,
    LeadOrderService,
    LeadOrderStatusService,
    // BE-69: «Pul o‘tkazildi» → «Yopildi» qaytarish muddati tugagach (soatlik, yetakchi qulf bilan)
    LeadOrderSettleService,
    FulfillmentService,
    ElchiParcelEventsService,
    ElchiCheckParcelsService,
    ProductOpenOrdersService,
    WholesalerSalesService,
    WholesalerOrdersService,
    WholesalerHandoverService,
    ProblemOrdersService,
    ElchiForecastService,
    OrderPiiMaskService, // BE-127: muddati o‘tgan shaxsiy ma’lumotni niqoblash (sukut: o‘chiq)
    CustomerOrdersService, // BE-107
    {
      provide: ELCHI_FORECAST_CHANNEL,
      inject: [ConfigService],
      useFactory: elchiForecastChannelFactory,
    },
  ],
})
export class CheckoutModule {}
