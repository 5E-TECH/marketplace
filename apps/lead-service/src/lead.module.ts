import { LEAD_DB } from './database';
import { Module } from '@nestjs/common';
import { LeadOpsController } from './lead-ops.controller';
import { ConfigService } from '@nestjs/config';
import { ClientsModule } from '@nestjs/microservices';
import { ScheduleModule } from '@nestjs/schedule';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  CommonConfigModule,
  ensureSchema,
  MinioRecordingStore,
  RECORDING_STORE,
  RmqClient,
  RmqQueue,
  rmqOptions,
  ServiceHealthModule,
  SharedRateLimiter,
  shouldRunMigrations,
  typeOrmOptions,
} from '@app/common';
import { LEAD_ENTITIES } from './entities';
import { API_KEY_RATE_LIMITER, ApiKeyService } from './api-key.service';
import { OperatorWorkplaceService } from './operator-workplace.service';
import { CatalogOfferClient } from './catalog-offer.client';
import { LandingService } from './landing.service';
import { LeadAddressController } from './lead-address.controller';
import { LeadAdminController } from './lead-admin.controller';
import { AdminDeliveriesController } from './admin-deliveries.controller';
import { AdminDeliveriesService } from './admin-deliveries.service';
import { LeadAdminService } from './lead-admin.service';
import { LeadAddressService } from './lead-address.service';
import { LeadCardService } from './lead-card.service';
import { LeadOutboxRelayService } from './lead-outbox-relay.service';
import { LeadQueueController } from './lead-queue.controller';
import { LeadUpsellController } from './lead-upsell.controller';
import { LeadUpsellService } from './lead-upsell.service';
import { OperatorBonusService } from './operator-bonus.service';
import { OperatorBonusEmploymentService } from './operator-bonus-employment.service'; // BE-81
import { LeadQueueScheduler } from './lead-queue.scheduler';
import { LeadQueueService } from './lead-queue.service';
import { OperatorReleaseController } from './operator-release.controller';
import { OperatorReleaseService } from './operator-release.service';
import { LeadIntakeController } from './lead-intake.controller';
import { MarketingConsentController } from './marketing-consent.controller'; // BE-108
import { MarketingConsentService } from './marketing-consent.service';
import { LeadIntakeService } from './lead-intake.service';
import { SiteOrderService } from './site-order.service';
import { CaptchaGateService } from './captcha/captcha-gate.service'; // BE-86
import { captchaVerifierProvider } from './captcha/captcha.provider';
import { LeadOfferController } from './lead-offer.controller';
import { CapiService } from './capi.service';
import { TiktokEventsController } from './tiktok-events.controller'; // BE-111
import { TiktokEventsService } from './tiktok-events.service';
import { LeadOrderService } from './lead-order.service';
import { LeadStatsController } from './lead-stats.controller';
import { LeadStatsService } from './lead-stats.service';
import { PlatformStatsController } from './platform-stats.controller';
import { PlatformStatsService } from './platform-stats.service';
import { GateStatsController } from './gate-stats.controller'; // BE-123
import { GateStatsService } from './gate-stats.service'; // BE-123
import { AdminSellerController } from './admin-seller.controller';
import { AdminSellerService } from './admin-seller.service';
import { SellerSegmentController } from './seller-segment.controller';
import { SellerSegmentService } from './seller-segment.service';
import { AffiliateMeasuresController } from './affiliate-measures.controller';
import { AffiliateMeasuresService } from './affiliate-measures.service';
import { OfferService } from './offer.service';
import { PostbackService } from './postback.service';
import { StreamService } from './stream.service';
// BE-82: lid taqsimlash rejimlari (16-qoida)
import { DistributionIdentityClient } from './distribution-identity.client';
import { LeadDistributionController } from './lead-distribution.controller';
import { LeadDistributionService } from './lead-distribution.service';
import { AdminStreamController } from './admin-stream.controller';
import { AdminStreamListService } from './admin-stream-list.service';
import { AdminStreamService } from './admin-stream.service';
import { VariantReportController } from './variant-report.controller';
import { VariantReportService } from './variant-report.service';
import { AffiliateIdentityClient } from './affiliate-identity.client';
import { UserNamesClient } from './user-names.client';
import { CallController } from './telephony/call.controller';
import { CallService } from './telephony/call.service';
import { TelephonyProvider } from './telephony/telephony.provider';
import { CallRecordingController } from './telephony/call-recording.controller';
import { CallRecordingRetentionService } from './telephony/call-recording-retention.service';
import { CallRecordingScheduler } from './telephony/call-recording.scheduler';
// BE-93: chiquvchi raqamlar to‘plami, kunlik tekshiruv va telefoniya hisoboti
import { CallReportService } from './telephony/call-report.service';
import { PhoneNumberCheckService } from './telephony/phone-number-check.service';
import {
  PHONE_NUMBER_PROVISIONER,
  StubPhoneNumberProvisioner,
} from './telephony/phone-number-provisioner';
import { PhoneNumberController } from './telephony/phone-number.controller';
import { PhoneNumberScheduler } from './telephony/phone-number.scheduler';
import { PhoneNumberService } from './telephony/phone-number.service';
import { PhoneRevealService } from './telephony/phone-reveal.service'; // BE-139
import { FraudScheduler } from './fraud.scheduler';
import { AffiliateQualityRatingScheduler } from './affiliate-quality-rating.scheduler';
import { AffiliateQualityRatingService } from './affiliate-quality-rating.service';
import { FraudSettingsController } from './fraud-settings.controller';
import { FraudSettingsService } from './fraud-settings.service';
import { FraudService } from './fraud.service';
import { BlacklistController } from './blacklist.controller';
import { BlacklistService } from './blacklist.service';
import { LeadSupervisorController } from './lead-supervisor.controller';
import { LeadSupervisorService } from './lead-supervisor.service';
import { LeadRuleSettingsController } from './lead-rule-settings.controller';
import { LeadRuleSettingsService } from './lead-rule-settings.service';
import { ComplaintController } from './complaint.controller';
import { ComplaintService } from './complaint.service';
import { WholesalerAnalyticsController } from './wholesaler-analytics.controller';
import { WholesalerAnalyticsService } from './wholesaler-analytics.service';
import { DeliveryTestController } from './delivery-test.controller';
import { DeliveryTestService } from './delivery-test.service';
import { CallReviewModule } from './call-review/call-review.module'; // BE-89
import { OperatorShiftController } from './operator-shift.controller'; // BE-88
import { OperatorShiftService } from './operator-shift.service'; // BE-88
import { LeadPiiMaskScheduler } from './pii/lead-pii-mask.scheduler'; // BE-127
import { LeadPiiMaskService } from './pii/lead-pii-mask.service';
import { PiiRetentionController } from './pii/pii-retention.controller';
import { PiiRetentionSettingService } from './pii/pii-retention-setting.service';
import { CustomerOrderController } from './customer-order.controller'; // BE-107
import { CustomerOrderService } from './customer-order.service'; // BE-107
// BE-137: tokenli buyurtma holati va saytdan shikoyat
import { OrderStatusService } from './order-status.service';
import { SiteComplaintService } from './site-complaint.service';
import { SiteSupportController } from './site-support.controller';
import { RepeatCampaignController } from './repeat-campaign/repeat-campaign.controller'; // BE-109
import { RepeatCampaignSender } from './repeat-campaign/repeat-campaign.sender'; // BE-109
import { RepeatCampaignService } from './repeat-campaign/repeat-campaign.service'; // BE-109
import { RepeatOfferService } from './repeat-campaign/repeat-offer.service'; // BE-109

/** Lid xizmati (BE-10). Manzil — BE-38; offer va sahifalar — BE-11; lid qabul qilish — BE-12; operator navbati — BE-13; admin lidlari — BE-42; statistika — BE-28; nazoratchi va firibgarlik — BE-35. */
@Module({
  imports: [
    CommonConfigModule,
    ServiceHealthModule.register('lead-service'),
    ScheduleModule.forRoot(),
    ClientsModule.registerAsync([
      {
        name: RmqClient.CHECKOUT,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions(
            [config.getOrThrow<string>('RABBITMQ_URL')],
            RmqQueue.CHECKOUT,
          ),
      },
      {
        name: RmqClient.NOTIFICATION,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions(
            [config.getOrThrow<string>('RABBITMQ_URL')],
            RmqQueue.NOTIFICATION,
          ),
      },
      {
        name: RmqClient.CATALOG,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions(
            [config.getOrThrow<string>('RABBITMQ_URL')],
            RmqQueue.CATALOG,
          ),
      },
      {
        name: RmqClient.FINANCE,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions(
            [config.getOrThrow<string>('RABBITMQ_URL')],
            RmqQueue.FINANCE,
          ),
      },
      {
        name: RmqClient.IDENTITY,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions(
            [config.getOrThrow<string>('RABBITMQ_URL')],
            RmqQueue.IDENTITY,
          ),
      },
      {
        name: RmqClient.INTEGRATION,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions(
            [config.getOrThrow<string>('RABBITMQ_URL')],
            RmqQueue.INTEGRATION,
          ),
      },
    ]),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: async (config: ConfigService) => {
        await ensureSchema(config, 'lead');
        return {
          ...typeOrmOptions(config, LEAD_DB.schema, LEAD_DB.entities),
          synchronize: false,
          migrations: LEAD_DB.migrations,
          migrationsRun: shouldRunMigrations(config),
        };
      },
    }),
    TypeOrmModule.forFeature(LEAD_ENTITIES),
    CallReviewModule, // BE-89 (TEL-12): qo‘ng‘iroq sifatini baholash va haftalik kvota
  ],
  controllers: [
    PlatformStatsController,
    GateStatsController, // BE-123
    AdminSellerController,
    // BE-87: ommaviy xabar segmenti (faollik, kategoriya sahifalari, sifat)
    SellerSegmentController,
    AffiliateMeasuresController, // BE-66
    LeadOpsController,
    LeadAddressController,
    LeadOfferController,
    TiktokEventsController, // BE-111
    AdminStreamController,
    LeadIntakeController,
    MarketingConsentController, // BE-108
    VariantReportController,
    LeadQueueController,
    LeadDistributionController, // BE-82
    LeadUpsellController,
    LeadAdminController,
    AdminDeliveriesController, // BE-142
    LeadStatsController,
    LeadSupervisorController,
    CallController,
    PhoneNumberController, // BE-93
    BlacklistController, // BE-64
    LeadRuleSettingsController, // BE-48
    ComplaintController, // BE-67
    WholesalerAnalyticsController, // BE-99
    FraudSettingsController, // BE-65
    DeliveryTestController, // BE-102
    OperatorReleaseController, // BE-78
    CallRecordingController, // BE-52
    OperatorShiftController, // BE-88
    PiiRetentionController, // BE-127
    CustomerOrderController, // BE-107
    SiteSupportController, // BE-137
    RepeatCampaignController, // BE-109
  ],
  providers: [
    TelephonyProvider,
    CallService,
    PhoneRevealService, // BE-139
    LeadAddressService,
    CatalogOfferClient,
    OfferService,
    VariantReportService,
    StreamService,
    AdminStreamService,
    AdminStreamListService,
    LandingService,
    captchaVerifierProvider, // BE-86
    CaptchaGateService,
    LeadIntakeService,
    SiteOrderService,
    MarketingConsentService, // BE-108
    LeadQueueService,
    LeadDistributionService, // BE-82
    DistributionIdentityClient, // BE-82
    OperatorReleaseService, // BE-78
    LeadCardService,
    LeadUpsellService,
    OperatorBonusService,
    OperatorBonusEmploymentService, // BE-81
    OperatorWorkplaceService,
    LeadQueueScheduler,
    LeadOutboxRelayService,
    LeadAdminService,
    AdminDeliveriesService, // BE-142
    PostbackService,
    ApiKeyService,
    // BE-36: lid API kaliti chegarasi — REDIS_URL bilan hamma nusxada umumiy
    {
      provide: API_KEY_RATE_LIMITER,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new SharedRateLimiter({
          url: config.get<string>('REDIS_URL'),
          prefix: 'mp:rl:apikey:',
          name: 'lead-service',
        }),
    },
    LeadStatsService,
    PlatformStatsService,
    GateStatsService, // BE-123
    AdminSellerService,
    SellerSegmentService,
    AffiliateMeasuresService, // BE-66
    LeadOrderService,
    CapiService,
    TiktokEventsService, // BE-111
    AffiliateIdentityClient,
    UserNamesClient,
    FraudService,
    FraudScheduler,
    AffiliateQualityRatingService, // BE-83
    AffiliateQualityRatingScheduler, // BE-83
    LeadSupervisorService,
    BlacklistService, // BE-64
    LeadRuleSettingsService, // BE-48
    ComplaintService, // BE-67
    WholesalerAnalyticsService, // BE-99
    FraudSettingsService, // BE-65
    DeliveryTestService, // BE-102
    OperatorShiftService, // BE-88
    // BE-127: muddati o‘tgan shaxsiy ma’lumotni niqoblash (sukut: o‘chiq)
    PiiRetentionSettingService,
    LeadPiiMaskService,
    LeadPiiMaskScheduler,
    CustomerOrderService, // BE-107
    OrderStatusService, // BE-137
    SiteComplaintService, // BE-137
    // BE-109: takroriy xarid kampaniyasi
    RepeatCampaignService,
    RepeatCampaignSender,
    RepeatOfferService,
    // BE-52: yozuv muddati, nizoli yozuv nusxasi (yopiq MinIO)
    CallRecordingRetentionService,
    CallRecordingScheduler,
    {
      provide: RECORDING_STORE,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => new MinioRecordingStore(config),
    },
    // BE-93 (TEL-15): raqamlar to‘plami; almashtirish — EQ-02 gacha stub
    PhoneNumberService,
    PhoneNumberCheckService,
    PhoneNumberScheduler,
    CallReportService,
    {
      provide: PHONE_NUMBER_PROVISIONER,
      useClass: StubPhoneNumberProvisioner,
    },
  ],
})
export class LeadModule {}
