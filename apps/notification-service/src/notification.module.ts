import { NOTIFICATION_DB } from './database';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientsModule } from '@nestjs/microservices';
import { ScheduleModule } from '@nestjs/schedule';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  CommonConfigModule,
  ensureSchema,
  RmqClient,
  RmqQueue,
  rmqOptions,
  ServiceHealthModule,
  shouldRunMigrations,
  typeOrmOptions,
} from '@app/common';
import { EmailAdapter } from './adapters/email.adapter';
import { NOTIFICATION_ADAPTERS } from './adapters/notification-adapter';
import { SmsAdapter } from './adapters/sms.adapter';
import { CabinetMessagesController } from './cabinet-messages.controller';
import { WholesalerReturnMessagesController } from './wholesaler-return-messages.controller';
import { LotExpiryMessagesController } from './lot-expiry-messages.controller';
import { StaleLotsMessagesController } from './stale-lots-messages.controller';
import { LeadMessagesController } from './lead-messages.controller';
// BE-100: bazaviy narx so‘rovi qarori — optovik va sotuvchilarga
import { BasePriceMessagesController } from './base-price-messages.controller';
// BE-96: muammoli buyurtmalarning kunlik ro‘yxati — nazoratchilarga
import { ProblemOrdersMessagesController } from './problem-orders-messages.controller';
import { ReturnAlertMessagesController } from './return-alert-messages.controller';
import { CallReviewMessagesController } from './call-review-messages.controller'; // BE-89
// BE-101: Elchi prognozi yuborilmadi — admin va superadminga
import { ElchiForecastMessagesController } from './elchi-forecast-messages.controller';
import { OtpSmsController } from './otp-sms.controller';
import { PhoneNumberMessagesController } from './phone-number-messages.controller'; // BE-93
import { OrderSmsController } from './order-sms.controller';
import { OrderSmsJournalService } from './order-sms-journal.service';
import { OrderStatusLinkService } from './order-status-link.service'; // BE-137
import { SiteOrderSmsController } from './site-order-sms.controller';
import { NoAnswerSmsController } from './no-answer-sms.controller';
import { TelegramAdapter } from './adapters/telegram.adapter';
import { TelegramModule } from './telegram/telegram.module'; // BE-84
import { SmsDeliveryController } from './sms/sms-delivery.controller'; // BE-71
import { SmsJournalService } from './sms/sms-journal.service'; // BE-71
import { CustomerMarketingController } from './customer-marketing.controller'; // BE-109
import { BackInStockController } from './back-in-stock.controller'; // BE-136
import { BackInStockService } from './back-in-stock.service'; // BE-136
import { TurnoverThresholdMessagesController } from './turnover-threshold-messages.controller'; // BE-104
import { DeliveryRetryService } from './delivery-retry.service';
import { NotificationAdminController } from './notification-admin.controller';
import { AdminSmsDeliveriesController } from './admin-sms-deliveries.controller';
import { AdminSmsDeliveriesService } from './admin-sms-deliveries.service';
import { NotificationTemplateService } from './notification-template.service';
import { BroadcastService } from './broadcast.service';
import { SellerSegmentService } from './seller-segment.service';
import { NotificationEventsController } from './notification-events.controller';
import { NotificationController } from './notification.controller';
import { NotificationService } from './notification.service';
import {
  LeadMarketingConsentGate,
  MARKETING_CONSENT_GATE,
} from './marketing-consent.gate';

const entities = NOTIFICATION_DB.entities;

@Module({
  imports: [
    CommonConfigModule,
    ServiceHealthModule.register('notification-service'),
    ScheduleModule.forRoot(),
    // C6.8 — ommaviy xabar qabul qiluvchilari identity'dan olinadi.
    ClientsModule.registerAsync([
      {
        name: RmqClient.IDENTITY,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.IDENTITY),
      },
      // BE-47: optovik telefoni va kabinet egasi, offer nomi; offer sotuvchilari
      {
        name: RmqClient.CATALOG,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.CATALOG),
      },
      {
        name: RmqClient.LEAD,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.LEAD),
      },
      // BE-24: mijoz SMS idagi tuman nomi — Elchi geo keshi
      {
        name: RmqClient.INTEGRATION,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions(
            [config.get<string>('RABBITMQ_URL')!],
            RmqQueue.INTEGRATION,
          ),
      },
    ]),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: async (config: ConfigService) => {
        await ensureSchema(config, 'notification');
        return {
          ...typeOrmOptions(
            config,
            NOTIFICATION_DB.schema,
            NOTIFICATION_DB.entities,
          ),
          migrations: NOTIFICATION_DB.migrations,
          migrationsRun: shouldRunMigrations(config),
        };
      },
    }),
    TypeOrmModule.forFeature(entities),
    TelegramModule, // BE-84 (SOT-10): Telegram bot
  ],
  controllers: [
    NotificationController,
    NotificationEventsController,
    NotificationAdminController,
    AdminSmsDeliveriesController, // BE-142
    CabinetMessagesController,
    // BE-57 (OMB-6): optovikka topshirish — kabinet xabarlari
    WholesalerReturnMessagesController,
    // BE-58 (OMB-3): partiya sotuvdan chiqdi va chiqishi yaqin — optovik kabinetiga
    LotExpiryMessagesController,
    // BE-98 (OMB-8): 90 kun sotilmagan partiyalar — optovik kabinetiga haftalik ro‘yxat
    StaleLotsMessagesController,
    // BE-66: fraud.measure.applied (sotuvchi kabineti) va lead.callback.reminder (operator paneli)
    LeadMessagesController,
    // BE-100 (OPT-6): bazaviy narx so‘rovi qarori — optovik kabineti va offer sotuvchilari
    BasePriceMessagesController,
    // BE-96 (BUY-7): muammoli buyurtmalar — nazoratchi paneli, kuniga bir marta
    ProblemOrdersMessagesController,
    // BE-25 (FE-18 §4.3): ro‘yxatda yo‘q qaytgan posilka — adminlarga
    ReturnAlertMessagesController,
    CallReviewMessagesController, // BE-89 (TEL-12): haftalik baho kvotasi
    // BE-101 (ELC-7): Elchi prognozi kanal xatosi — admin paneli
    ElchiForecastMessagesController,
    OtpSmsController,
    OrderSmsController,
    SiteOrderSmsController,
    // BE-49: 13-qoida — javob bermagan mijozga bir martalik SMS
    NoAnswerSmsController,
    PhoneNumberMessagesController, // BE-93 (TEL-15): raqam spam yoki almashtirildi — admin paneli
    SmsDeliveryController, // BE-71: SMS yetkazish holati (provayder callback’i)
    CustomerMarketingController, // BE-109: takroriy xarid kampaniyasi SMS lari
    BackInStockController, // BE-136 (SAYT-2): «Qaytganda xabar bering»
    TurnoverThresholdMessagesController, // BE-104 (MOL-8): yillik tushum — moliya va superadminga
  ],
  providers: [
    NotificationService,
    AdminSmsDeliveriesService, // BE-142
    OrderSmsJournalService,
    OrderStatusLinkService, // BE-137
    NotificationTemplateService,
    BroadcastService,
    // BE-87: ommaviy xabar segmenti — catalog, lead va identity dan
    SellerSegmentService,
    DeliveryRetryService,
    EmailAdapter,
    TelegramAdapter,
    SmsAdapter,
    SmsJournalService, // BE-71
    BackInStockService, // BE-136
    // BE-108: reklama SMS i yuborilishidan oldin rozilik (lead-service)
    { provide: MARKETING_CONSENT_GATE, useClass: LeadMarketingConsentGate },
    {
      provide: NOTIFICATION_ADAPTERS,
      inject: [EmailAdapter, TelegramAdapter, SmsAdapter],
      useFactory: (...adapters) => adapters,
    },
  ],
})
export class NotificationModule {}
