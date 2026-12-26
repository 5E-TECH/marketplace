import { FINANCE_DB } from './database';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientsModule } from '@nestjs/microservices';
import { ScheduleModule } from '@nestjs/schedule';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  CommonConfigModule,
  ensureSchema,
  OutboxService,
  RmqClient,
  RmqQueue,
  rmqOptions,
  ServiceHealthModule,
  shouldRunMigrations,
  typeOrmOptions,
  UserNamesClient,
} from '@app/common';
import { FinanceController } from './finance.controller';
import { WithdrawalController } from './ledger/withdrawal.controller';
import { WithdrawalService } from './ledger/withdrawal.service';
import { SelfEmployedController } from './ledger/self-employed.controller';
import { SelfEmployedService } from './ledger/self-employed.service';
import { AffiliateBalancesController } from './ledger/affiliate-balances.controller';
import { AffiliateBalancesService } from './ledger/affiliate-balances.service';
import { SettlementController } from './ledger/settlement.controller';
import { FinanceSettingsController } from './ledger/finance-settings.controller';
import { FinanceSettingsService } from './ledger/finance-settings.service';
import { SettlementService } from './ledger/settlement.service';
import { WholesalerBalanceService } from './ledger/wholesaler-balance.service';
import { FinanceDashboardController } from './ledger/finance-dashboard.controller'; // BE-105
import { FinanceDashboardService } from './ledger/finance-dashboard.service'; // BE-105
import { WholesalerMoneyController } from './ledger/wholesaler-money.controller'; // BE-133
import { WholesalerMoneyService } from './ledger/wholesaler-money.service'; // BE-133
import { WholesalerSalesExportController } from './ledger/wholesaler-sales-export.controller';
import { WholesalerSalesExportService } from './ledger/wholesaler-sales-export.service';
// BE-125: Elchi oylik akt-sverkasi, komissioner hisoboti, ESF ma’lumoti
import { LegalDocumentsDataController } from './ledger/legal-documents.controller';
import { LegalDocumentsService } from './ledger/legal-documents.service';
import { PlatformMetricsService } from './ledger/platform-metrics.service';
import { ReconciliationController } from './ledger/reconciliation.controller';
import { RemittanceService } from './ledger/remittance.service';
import { RemittanceExportService } from './ledger/remittance-export.service';
import { SettlementResponseController } from './ledger/settlement-response.controller';
import { SettlementResponseService } from './ledger/settlement-response.service';
import { LedgerController } from './ledger/ledger.controller';
import { LedgerService } from './ledger/ledger.service';
import { LedgerQueryService } from './ledger/ledger-query.service';
import { BalanceCheckService } from './ledger/balance-check.service';
import { CodDailyCheckService } from './ledger/cod-daily-check.service';
// BE-62: moliya hisoblari va Elchi hisobi (faqat o‘qish)
import { FinanceAccountsController } from './ledger/finance-accounts.controller';
import { FinanceAccountsService } from './ledger/finance-accounts.service';
import { ElchiAccountService } from './ledger/elchi-account.service';

const entities = FINANCE_DB.entities;

import { ElchiCheckService } from './ledger/elchi-check.service';
import { PayoutController } from './payout/payout.controller';
import { PayoutProvider } from './payout/payout.provider';
import { PayoutService } from './payout/payout.service';
// BE-68: hodisalar outbox orqali
import { FinanceOutboxRelayService } from './finance-outbox-relay.service';
// BE-25 / FE-07: balans harakatlari va kvitansiya
import { BalanceMovementsController } from './ledger/balance-movements.controller';
import { BalanceMovementsService } from './ledger/balance-movements.service';
import { WithdrawalReceiptService } from './ledger/withdrawal-receipt.service';
import { FinanceDocumentsController } from './ledger/finance-documents.controller';
// BE-63: 1% soliq reestri va daromad ma’lumotnomasi
import { TaxWithholdingController } from './ledger/tax-withholding.controller';
// BE-104: aylanma solig‘i hisoboti va yillik tushum kuzatuvi
import { TurnoverTaxController } from './ledger/turnover-tax.controller';
import { TurnoverTaxService } from './ledger/turnover-tax.service';
// BE-118: pullik saqlash
import { StorageFeeController } from './ledger/storage-fee.controller';
import { StorageFeeService } from './ledger/storage-fee.service';
// BE-120: optovikka erta to‘lov
import { EarlyPaymentController } from './ledger/early-payment.controller';
import { EarlyPaymentService } from './ledger/early-payment.service';
// BE-81: YaTT operator haqi va hisobi
import { OperatorAccountController } from './ledger/operator-account.controller';
import { OperatorAccountService } from './ledger/operator-account.service';
import { OperatorFeeService } from './ledger/operator-fee.service';
// BE-110: takroriy xarid ulushi statistikasi
import { RepeatShareController } from './ledger/repeat-share.controller';
import { RepeatShareService } from './ledger/repeat-share.service';
import { TaxWithholdingService } from './ledger/tax-withholding.service';
@Module({
  imports: [
    CommonConfigModule,
    ScheduleModule.forRoot(),
    ServiceHealthModule.register('finance-service'),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: async (config: ConfigService) => {
        await ensureSchema(config, 'finance');
        return {
          ...typeOrmOptions(config, FINANCE_DB.schema, FINANCE_DB.entities),
          synchronize: false,
          migrations: FINANCE_DB.migrations,
          migrationsRun: shouldRunMigrations(config),
        };
      },
    }),
    TypeOrmModule.forFeature(entities),
    // BE-21: kunlik sverka farqi — moliya va nazoratchiga xabar; BE-33: bank faylidagi optovik rekvizitlari — katalogdan
    ClientsModule.registerAsync([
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
        name: RmqClient.CATALOG,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.CATALOG),
      },
      // BE-46 TC3: kunlik Elchi tekshiruvi — posilkalar checkout’dan, holat Elchi’dan (elchi-integration orqali)
      {
        name: RmqClient.CHECKOUT,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.CHECKOUT),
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
      // FE-19 §6: sverka eksportida farqni yopgan xodim ismi (`#ID` o‘rniga) — `UserNamesClient`
      {
        name: RmqClient.IDENTITY,
        inject: [ConfigService],
        useFactory: (config: ConfigService) =>
          rmqOptions([config.get<string>('RABBITMQ_URL')!], RmqQueue.IDENTITY),
      },
    ]),
  ],
  controllers: [
    FinanceController,
    LedgerController,
    WithdrawalController,
    SelfEmployedController,
    AffiliateBalancesController,
    SettlementController,
    WholesalerSalesExportController, // BE-79
    LegalDocumentsDataController, // BE-125
    ReconciliationController,
    SettlementResponseController,
    FinanceSettingsController,
    PayoutController,
    FinanceAccountsController, // BE-62
    BalanceMovementsController, // BE-25 / FE-07
    FinanceDashboardController, // BE-105
    WholesalerMoneyController, // BE-133
    TaxWithholdingController, // BE-63
    FinanceDocumentsController, // BE-124
    RepeatShareController, // BE-110
    TurnoverTaxController, // BE-104
    StorageFeeController, // BE-118
    EarlyPaymentController, // BE-120
    OperatorAccountController, // BE-81
  ],
  providers: [
    RepeatShareService, // BE-110
    LedgerService,
    LedgerQueryService,
    BalanceCheckService,
    CodDailyCheckService,
    WithdrawalService,
    SelfEmployedService,
    AffiliateBalancesService,
    SettlementService,
    WholesalerBalanceService,
    WholesalerSalesExportService, // BE-79
    PlatformMetricsService,
    RemittanceService,
    RemittanceExportService,
    UserNamesClient,
    ElchiCheckService,
    SettlementResponseService,
    FinanceSettingsService,
    PayoutProvider,
    PayoutService,
    // BE-62
    FinanceAccountsService,
    ElchiAccountService,
    // BE-68
    OutboxService,
    FinanceOutboxRelayService,
    // BE-25 / FE-07
    BalanceMovementsService,
    WithdrawalReceiptService,
    // BE-105
    FinanceDashboardService,
    // BE-133
    WholesalerMoneyService,
    TaxWithholdingService, // BE-63
    LegalDocumentsService, // BE-125
    TurnoverTaxService, // BE-104
    StorageFeeService, // BE-118
    EarlyPaymentService, // BE-120
    OperatorFeeService, // BE-81
    OperatorAccountService, // BE-81
  ],
})
export class FinanceModule {}
