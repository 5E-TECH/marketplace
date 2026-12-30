import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { ClientsModule } from '@nestjs/microservices';
import { ThrottlerGuard } from '@nestjs/throttler';
import {
  CommonAuthModule,
  CommonConfigModule,
  JwtAuthGuard,
  RequestIdMiddleware,
  RmqClient,
  RmqQueue,
  RolesGuard,
  rmqOptions,
} from '@app/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
// BE-85 (SOT-11): sotuvchilar akademiyasi
import { AdminAcademyController } from './academy/admin-academy.controller';
import { AffiliateAcademyController } from './academy/affiliate-academy.controller';
import { AuthController } from './auth/auth.controller';
import { CategoriesController } from './categories/categories.controller';
import { StorefrontController } from './storefront/storefront.controller';
import { NotificationsController } from './notifications/notifications.controller';
// BE-84 (SOT-10): Telegram bot — ulash va webhook
import { TelegramNotificationsController } from './notifications/telegram-notifications.controller';
import { TelegramWebhookController } from './webhooks/telegram-webhook.controller';
import { AdminUsersController } from './admin/admin-users.controller';
// BE-25 (FE-15 §6, §7): xodim sessiyalari, kirishlar tarixi, admin parolni tiklaydi
import { AdminUserSecurityController } from './admin/admin-user-security.controller';
import { AdminUserAccountsController } from './admin/admin-user-accounts.controller'; // BE-140
// BE-80: YaTT operator arizasi va admin tasdig‘i
import { OperatorApplicationController } from './operator-application/operator-application.controller';
import { AdminOperatorApplicationsController } from './operator-application/admin-operator-applications.controller';
import { AdminSellersController } from './admin/admin-sellers.controller';
import { AdminStreamsController } from './leads/admin-streams.controller';
import { AdminOperatorTeamsController } from './admin/admin-operator-teams.controller';
import { SupervisorTeamController } from './leads/supervisor-team.controller';
import { LandingRevalidateService } from './leads/landing-revalidate.service';
import { AdminOrdersController } from './admin/admin-orders.controller';
import { PaymentsController } from './payments/payments.controller';
import { SupportController } from './support/support.controller';
import { ElchiWebhookController } from './webhooks/elchi-webhook.controller';
import { AdminFinanceController } from './admin/admin-finance.controller';
import { AdminFinanceAccountsController } from './admin/admin-finance-accounts.controller';
import { AdminIntegrationDeliveriesController } from './admin/admin-integration-deliveries.controller';
import { AdminOrderTrailController } from './admin/admin-order-trail.controller';
import { AdminProductsController } from './admin/admin-products.controller';
import { AdminCreativesController } from './admin/admin-creatives.controller';
import { AdminWholesalersController } from './admin/admin-wholesalers.controller';
import { AffiliateOfferCreativesController } from './leads/affiliate-offer-creatives.controller';
import { CreativeArchiveService } from './leads/creative-archive.service';
import { WholesalerAttentionService } from './admin/wholesaler-attention.service';
import { AdminPricingController } from './admin/admin-pricing.controller';
import { AdminAuditController } from './admin/admin-audit.controller';
import { AdminNotificationsController } from './admin/admin-notifications.controller';
import { AdminTeamController } from './admin/admin-team.controller';
import { AdminSettingsController } from './admin/admin-settings.controller';
import { AdminIntegrationController } from './admin/admin-integration.controller';
import { AdminContentController } from './admin/admin-content.controller';
import { RegionsController } from './geo/regions.controller';
import { ReadinessService } from './readiness.service';
import { CurrentRoleGuard } from './auth/current-role.guard';
import { AdminInventoryController } from './admin/admin-inventory.controller';
import { AdminVariantReportController } from './leads/admin-variant-report.controller';
import { AdminDeliveryTestsController } from './leads/admin-delivery-tests.controller';
import { AdminReturnsController } from './admin/admin-returns.controller';
import { AdminOrderReturnsController } from './admin/admin-order-returns.controller';
import { PublicLeadsController } from './leads/public-leads.controller';
import { AffiliateStreamsController } from './leads/affiliate-streams.controller';
import { AffiliateDistributionController } from './leads/affiliate-distribution.controller'; // BE-82
import { AffiliateMeasuresController } from './leads/affiliate-measures.controller';
import { AffiliateWithdrawalsController } from './withdrawals/affiliate-withdrawals.controller';
import { AdminWithdrawalsController } from './withdrawals/admin-withdrawals.controller';
import { AffiliatePayoutCardController } from './withdrawals/affiliate-payout-card.controller';
// BE-25 / FE-07: balans harakatlari va kvitansiya
import { AffiliateBalanceController } from './withdrawals/affiliate-balance.controller';
import { AffiliateRepeatShareController } from './withdrawals/affiliate-repeat-share.controller';
import { AffiliateProfileController } from './affiliate-account/affiliate-profile.controller';
import { AffiliateSelfEmployedController } from './affiliate-account/affiliate-self-employed.controller';
import { AdminSelfEmployedController } from './withdrawals/admin-self-employed.controller';
// BE-63: 1% soliq reestri va sotuvchi daromad ma’lumotnomasi
import { AdminTaxWithholdingController } from './withdrawals/admin-tax-withholding.controller';
import { AdminTurnoverTaxController } from './withdrawals/admin-turnover-tax.controller'; // BE-104
import { AdminFinanceDocumentsController } from './withdrawals/admin-finance-documents.controller'; // BE-124
import { AffiliateIncomeStatementController } from './withdrawals/affiliate-income-statement.controller';
import { LegalDocumentsController } from './affiliate-account/legal-documents.controller';
import { AdminLegalDocumentsController } from './legal-documents/admin-legal-documents.controller'; // BE-125
import { AdminFinanceSettingsController } from './withdrawals/admin-finance-settings.controller';
import { AdminModerationController } from './admin/admin-moderation.controller';
import { OpsHealthController } from './ops-health.controller';
import { AdminSettlementsController } from './withdrawals/admin-settlements.controller';
import { AdminReconciliationController } from './withdrawals/admin-reconciliation.controller';
import { AdminActResponsesController } from './withdrawals/admin-act-responses.controller';
import { WholesalerSettlementsController } from './withdrawals/wholesaler-settlements.controller';
import { WholesalerMoneyController } from './wholesaler-cabinet/wholesaler-money.controller'; // BE-133
import { AdminWholesalerCabinetController } from './wholesaler-cabinet/admin-wholesaler-cabinet.controller';
import { SignedFilesController } from './wholesaler-cabinet/signed-files.controller';
import { SignedLinkService } from './wholesaler-cabinet/signed-link';
import { WholesalerCabinetController } from './wholesaler-cabinet/wholesaler-cabinet.controller';
import { WholesalerOrdersController } from './wholesaler-cabinet/wholesaler-orders.controller';
import { WholesalerProductsController } from './wholesaler-cabinet/wholesaler-products.controller';
import { WholesalerProfileChangesController } from './wholesaler-cabinet/wholesaler-profile-changes.controller';
import { WholesalerShipmentsController } from './wholesaler-cabinet/wholesaler-shipments.controller';
import { WholesalerStockController } from './wholesaler-cabinet/wholesaler-stock.controller';
import { AdminMetricsController } from './metrics/admin-metrics.controller';
import { AdminGatesController } from './metrics/admin-gates.controller'; // BE-123
import { OperatorLeadsController } from './leads/operator-leads.controller';
import { AdminOperatorBonusController } from './leads/admin-operator-bonus.controller';
import { OperatorCallsController } from './leads/operator-calls.controller';
// BE-93 (TEL-15): chiquvchi raqamlar to‘plami va telefoniya hisoboti
import {
  AdminPhoneNumbersController,
  AdminPhoneNumberSettingsController,
  CallReportController,
} from './calls/phone-numbers.controller';
import { AdminOperatorPhoneController } from './calls/admin-operator-phone.controller';
import { CallRecordingsController } from './calls/call-recordings.controller';
import { CallRecordingCopyService } from './calls/call-recording-copy.service';
import { CallsController } from './calls/calls.controller';
// BE-89 (TEL-12): qo‘ng‘iroq sifatini baholash varaqasi va haftalik kvota
import {
  AdminCallReviewTemplateController,
  CallReviewCreateController,
  CallReviewsController,
  OperatorCallReviewsController,
} from './calls/call-reviews.controller';
import { ExportLinkService } from './exports/export-link.service';
// BE-79: hisobot eksportlari — rahbariyat paneli, audit, operatorlar KPI, optovik sotuvi
import { AdminAuditExportController } from './exports/admin-audit-export.controller';
import { AdminMetricsExportController } from './exports/admin-metrics-export.controller';
import { WholesalerSalesExportController } from './exports/wholesaler-sales-export.controller';
import { RecordingLinkService } from './calls/recording-link';
import { TelephonyWebhookController } from './webhooks/telephony-webhook.controller';
// BE-108
import { SmsInboundWebhookController } from './webhooks/sms-inbound-webhook.controller';
import { EskizSmsWebhookController } from './webhooks/eskiz-sms-webhook.controller'; // BE-71
import { MarketingConsentController } from './leads/public-marketing-consent.controller';
import { AdminMarketingConsentsController } from './leads/admin-marketing-consents.controller';
import { PayoutWebhookController } from './webhooks/payout-webhook.controller';
import { OperatorOrdersController } from './leads/operator-orders.controller';
import { WarehouseController } from './warehouse/warehouse.controller';
import { WarehouseReturnsController } from './warehouse/warehouse-returns.controller';
import { WarehouseWholesalerReturnsController } from './warehouse/warehouse-wholesaler-returns.controller';
import { WarehouseSkuController } from './warehouse/warehouse-sku.controller';
// BE-25 (FE-18 §3–§4): saralanganlar, brak aktlari va rasmlari, Elchi’dan qabul akti
import { WarehouseReturnReviewController } from './warehouse/warehouse-return-review.controller';
import { WarehouseReturnReceiptsController } from './warehouse/warehouse-return-receipts.controller';
import { WarehouseDefectActsController } from './warehouse/warehouse-defect-acts.controller';
import { AdminLotReturnRequestsController } from './admin/admin-lot-return-requests.controller';
import { AdminLeadsController } from './leads/admin-leads.controller';
import { AdminFraudController } from './leads/admin-fraud.controller';
// BE-64: taqiqlangan tovarlar, tekshiruv ro‘yxati, sotuvchi reklama qoidalari, qora ro‘yxat
import { AdminModerationRulesController } from './admin/admin-moderation-rules.controller';
// BE-25 (FE-45 §1–§2): taqiqlangan tovarlar va reklama qoidalari — frontend nomlari bilan
import { AdminModerationListsController } from './admin/admin-moderation-lists.controller';
import { AffiliateAdRulesController } from './affiliate-account/affiliate-ad-rules.controller';
import { AdminBlacklistController } from './leads/admin-blacklist.controller';
// BE-48: lid qoidalari va qo‘ng‘iroq vaqti sozlamalari
import { AdminLeadSettingsController } from './admin/admin-lead-settings.controller';
import { AdminLeadDistributionController } from './admin/admin-lead-distribution.controller'; // BE-82
// BE-67: mijoz shikoyatlari
import { AdminComplaintsController } from './leads/admin-complaints.controller';
// BE-99 (OPT-5): optovik sotuv tahlili
import { WholesalerAnalyticsController } from './wholesaler-cabinet/wholesaler-analytics.controller';
// BE-100: bazaviy narxni o‘zgartirish so‘rovi (optovik → admin)
import { WholesalerPriceChangeController } from './wholesaler-cabinet/wholesaler-price-change.controller';
// BE-118: pullik saqlash — optovik kabinetidagi xizmatlar ro‘yxati
import { WholesalerServicesController } from './wholesaler-cabinet/wholesaler-services.controller';
// BE-81: YaTT operator hisobi va pul yechish
import { OperatorFinanceController } from './withdrawals/operator-finance.controller';
// BE-120: optovikka erta to‘lov
import { WholesalerEarlyPaymentsController } from './wholesaler-cabinet/wholesaler-early-payments.controller';
import { AdminEarlyPaymentsController } from './withdrawals/admin-early-payments.controller';
import { AdminBasePricesController } from './admin/admin-base-prices.controller';
// BE-96 (BUY-7): muammoli buyurtmalar — nazoratchi ro‘yxati va «Manzil noto‘g‘ri» belgisi
import { SupervisorProblemOrdersController } from './leads/supervisor-problem-orders.controller';
import { OperatorOrderAddressController } from './leads/operator-order-address.controller';
import { SupervisorLeadsController } from './leads/supervisor-leads.controller';
// BE-88 (OPR-9): smena jadvali va ish vaqti hisoboti
import {
  OperatorShiftsController,
  SupervisorShiftsController,
} from './leads/operator-shifts.controller';
import { AdminOfferContentController } from './leads/admin-offer-content.controller';
// BE-65: firibgarlik qoidalari sozlamasi va sotuvchi sifati
import { AdminFraudSettingsController } from './admin/admin-fraud-settings.controller';
import { AffiliateQualityController } from './leads/affiliate-quality.controller';
// BE-51: oylik operator bonuslari hisoboti (moliya)
import { AdminOperatorBonusReportController } from './leads/admin-operator-bonus-report.controller';
// BE-78 (DZ-11): operatorga masofadan ishlash ruxsati
import { AdminOperatorRemoteAccessController } from './remote-access/admin-operator-remote-access.controller';
import { AdminElchiForecastController } from './admin/admin-elchi-forecast.controller';
// BE-127: shaxsiy ma’lumotni saqlash muddati sozlamasi
import { AdminPiiRetentionController } from './admin/admin-pii-retention.controller';
// BE-107 (SAYT-3): mijoz kabineti — SMS kod bilan kirish, buyurtmalar tarixi
import { CustomerAuthController } from './customer/customer-auth.controller';
import { CustomerOrdersController } from './customer/customer-orders.controller';
// BE-136 (SAYT-1, SAYT-2): sayt to‘plamlari va «Qaytganda xabar bering»
import { AdminCollectionsController } from './admin/admin-collections.controller';
import { StorefrontCollectionsController } from './storefront/storefront-collections.controller';
import { BackInStockController } from './storefront/back-in-stock.controller';
import { OrderSupportController } from './storefront/order-support.controller'; // BE-137
// BE-109
import { AdminRepeatCampaignsController } from './leads/admin-repeat-campaigns.controller';
import { RepeatOfferController } from './storefront/repeat-offer.controller';
import { RateLimitModule } from './rate-limit/rate-limit.module';
import { gatewayThrottlerModule } from './rate-limit/gateway-throttler.module';
import { HttpMetricsModule } from './http-metrics/http-metrics.module'; // BE-74

@Module({
  imports: [
    CommonConfigModule, // .env + Joi (global)
    CommonAuthModule, // JWT + guardlar (global)
    // Rate limiting — umumiy chegara va saqlagich (BE-36: REDIS_URL bilan nusxalar orasida umumiy).
    RateLimitModule,
    gatewayThrottlerModule(),
    HttpMetricsModule, // BE-74 (T8): so‘rov davomiyligi, GET /metrics
    // Servislarga RMQ client'lari
    ClientsModule.registerAsync([
      {
        name: RmqClient.IDENTITY,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.IDENTITY),
      },
      {
        name: RmqClient.CATALOG,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.CATALOG),
      },
      {
        name: RmqClient.FILE,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.FILE),
      },
      {
        name: RmqClient.INVENTORY,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.INVENTORY),
      },
      {
        name: RmqClient.CHECKOUT,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.CHECKOUT),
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
        name: RmqClient.INTEGRATION,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions(
            [config.get<string>('RABBITMQ_URL')!],
            RmqQueue.INTEGRATION,
          ),
      },
      {
        name: RmqClient.LEAD,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.LEAD),
      },
    ]),
  ],
  controllers: [
    AppController,
    AuthController,
    CategoriesController,
    StorefrontController,
    NotificationsController,
    TelegramNotificationsController, // BE-84
    TelegramWebhookController, // BE-84
    AdminUsersController,
    AdminUserSecurityController, // BE-25 (FE-15 §6, §7)
    AdminUserAccountsController, // BE-140
    OperatorApplicationController, // BE-80
    AdminOperatorApplicationsController, // BE-80
    // BE-55: sotuvchilar, sahifalarni to‘xtatish/qayta ochish, operatorlar jamoasi va nazoratchi ko‘rsatkichlari
    AdminSellersController,
    AdminStreamsController,
    AdminOperatorTeamsController,
    SupervisorTeamController,
    AdminOrdersController,
    PaymentsController,
    SupportController,
    ElchiWebhookController,
    AdminFinanceController,
    AdminProductsController,
    AdminCreativesController,
    AdminWholesalersController,
    AdminPricingController,
    AdminAuditController,
    AdminAuditExportController, // BE-79
    AdminNotificationsController,
    AdminTeamController,
    AdminSettingsController,
    AdminIntegrationController,
    AdminContentController,
    RegionsController,
    AdminInventoryController,
    AdminReturnsController,
    AdminOrderReturnsController,
    AdminVariantReportController,
    AdminDeliveryTestsController, // BE-102
    PublicLeadsController,
    AffiliateStreamsController,
    AffiliateDistributionController, // BE-82
    AffiliateMeasuresController, // BE-66: sotuvchining o‘z choralari
    AffiliateOfferCreativesController, // BE-25 (FE-05): kreativlar ZIP
    // BE-23: pul yechish
    AffiliateWithdrawalsController,
    AdminWithdrawalsController,
    OperatorFinanceController, // BE-81
    AffiliatePayoutCardController,
    AffiliateBalanceController, // BE-25 / FE-07
    AffiliateRepeatShareController, // BE-110
    // BE-06
    AffiliateProfileController,
    AffiliateSelfEmployedController,
    AdminSelfEmployedController,
    LegalDocumentsController,
    // BE-27
    AdminFinanceSettingsController,
    AdminModerationController,
    // BE-26
    OpsHealthController,
    // BE-33: optovik hisob-kitobi
    AdminSettlementsController,
    AdminReconciliationController,
    AdminActResponsesController,
    // BE-62: moliya hisoblari va Elchi hisobi
    AdminFinanceAccountsController,
    AdminIntegrationDeliveriesController, // BE-142
    AdminOrderTrailController, // BE-142
    AdminLegalDocumentsController, // BE-125: Elchi akti, komissioner hisoboti, ESF ma’lumoti
    // BE-63: 1% soliq reestri va daromad ma’lumotnomasi
    AdminTaxWithholdingController,
    AdminTurnoverTaxController, // BE-104: aylanma solig‘i hisoboti
    AdminFinanceDocumentsController, // BE-124: bonus vedomosti PDF, moliya kvitansiyasi
    AffiliateIncomeStatementController,
    WholesalerSettlementsController,
    // BE-30: optovik kabineti
    WholesalerCabinetController,
    WholesalerProductsController,
    WholesalerShipmentsController,
    // BE-25 (FE-23 §8, §9): qoldiq sahifasi — partiyalar, brak, brak akti
    WholesalerStockController,
    // BE-61 (OPT-3): buyurtmalar (tovar taqdiri) va qaytganlar
    WholesalerOrdersController,
    // BE-25 13-tur (FE-23 §10): profildan rekvizit va bank hisobi so‘rovi
    WholesalerProfileChangesController,
    // BE-133 (FE-24): «Pul harakatlari»
    WholesalerMoneyController,
    AdminWholesalerCabinetController,
    SignedFilesController,
    AdminMetricsController,
    AdminGatesController, // BE-123
    AdminMetricsExportController, // BE-79
    WholesalerSalesExportController, // BE-79
    OperatorLeadsController,
    AdminOperatorBonusController,
    // BE-15: telefoniya
    CallReportController, // BE-93
    AdminPhoneNumbersController, // BE-93
    AdminPhoneNumberSettingsController, // BE-93
    OperatorCallsController,
    CallsController,
    CallRecordingsController,
    AdminOperatorPhoneController,
    AdminCallReviewTemplateController, // BE-89
    CallReviewsController, // BE-89
    CallReviewCreateController, // BE-89
    OperatorCallReviewsController, // BE-89
    TelephonyWebhookController,
    PayoutWebhookController,
    OperatorOrdersController,
    WarehouseController,
    WarehouseReturnsController,
    // BE-57 (OMB-6): brak va qaytarib olinadigan partiyani optovikka OT-akt bilan topshirish
    WarehouseWholesalerReturnsController,
    // BE-59 (OMB-2): SKU va yacheyka skani, ko‘chirish, SKU yorlig‘i
    WarehouseSkuController,
    WarehouseReturnReviewController,
    WarehouseReturnReceiptsController,
    WarehouseDefectActsController,
    AdminLotReturnRequestsController,
    AdminLeadsController,
    AdminOfferContentController,
    SupervisorLeadsController,
    SupervisorShiftsController, // BE-88
    OperatorShiftsController, // BE-88
    AdminFraudController,
    // BE-64
    AdminModerationRulesController,
    AdminModerationListsController,
    AffiliateAdRulesController,
    AdminBlacklistController,
    // BE-48
    AdminLeadSettingsController,
    AdminLeadDistributionController, // BE-82
    // BE-67
    AdminComplaintsController,
    // BE-99
    WholesalerAnalyticsController,
    // BE-100
    WholesalerPriceChangeController,
    AdminBasePricesController,
    // BE-118
    WholesalerServicesController,
    // BE-120
    WholesalerEarlyPaymentsController,
    AdminEarlyPaymentsController,
    // BE-96
    SupervisorProblemOrdersController,
    OperatorOrderAddressController,
    // BE-65
    AdminFraudSettingsController,
    AffiliateQualityController,
    // BE-85 (SOT-11): akademiya
    AdminAcademyController,
    AffiliateAcademyController,
    // BE-51
    AdminOperatorBonusReportController,
    // BE-78
    AdminOperatorRemoteAccessController,
    // BE-101
    AdminElchiForecastController,
    // BE-107
    CustomerAuthController,
    CustomerOrdersController,
    // BE-108
    MarketingConsentController,
    SmsInboundWebhookController,
    EskizSmsWebhookController, // BE-71
    AdminMarketingConsentsController,
    // BE-127
    AdminPiiRetentionController,
    // BE-136
    AdminCollectionsController,
    StorefrontCollectionsController,
    BackInStockController,
    // BE-137
    OrderSupportController,
    // BE-109
    AdminRepeatCampaignsController,
    RepeatOfferController,
  ],
  providers: [
    AppService,
    ReadinessService,
    SignedLinkService, // BE-30: yopiq hujjatlarga imzolangan havola
    ExportLinkService, // BE-25 (FE-26): CSV eksport chiptasi
    RecordingLinkService, // BE-15: qo‘ng‘iroq yozuviga imzolangan havola
    CallRecordingCopyService, // BE-52: nizoli yozuvning o‘z shifrlangan nusxasi
    WholesalerAttentionService, // BE-25 (FE-25): optoviklar «Diqqat talab qiladi» va aktlar
    CreativeArchiveService, // BE-25 (FE-05): kreativlar ZIP — MinIO dan o‘qish
    LandingRevalidateService, // BE-55 (SF-03): sahifa holati o‘zgarsa landing keshini yangilash
    // Tartib muhim: avval rate limit (429) — tokensiz toshqin ham to'siladi,
    // keyin JWT (401), keyin rol (403).
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: CurrentRoleGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('*');
  }
}
