import type { DatabaseDefinition } from '@app/common';
import { CreateFinanceTables1724673600000 } from './migrations/1724673600000-create-finance-tables';
import { CreateCodReconciliation1724932800000 } from './migrations/1724932800000-create-cod-reconciliation';
import { CreatePayoutSchedule1727568000000 } from './migrations/1727568000000-create-payout-schedule';
import { CreateLedger1795478400000 } from './migrations/1795478400000-create-ledger';
import { AddJournalLeadIndex1795564800000 } from './migrations/1795564800000-add-journal-lead-index';
import { CreateWithdrawal1795651200000 } from './migrations/1795651200000-create-withdrawal';
import { CreateWholesalerSettlement1795737600000 } from './migrations/1795737600000-create-wholesaler-settlement';
import { CreateFeeHold1795824000000 } from './migrations/1795824000000-create-fee-hold';
import { AddRemittanceResolution1796860800000 } from './migrations/1796860800000-add-remittance-resolution';
import { CreateSettlementResponse1796947200000 } from './migrations/1796947200000-create-settlement-response';
import { SettingComment1797552000000 } from './migrations/1797552000000-setting-comment';
import { CreateElchiCheck1797638400000 } from './migrations/1797638400000-create-elchi-check';
import { CreateSelfEmployed1798761600000 } from './migrations/1798761600000-create-self-employed';
import { CreatePayoutCard1799107200000 } from './migrations/1799107200000-create-payout-card';
import { CreateReturnPending1799193600000 } from './migrations/1799193600000-create-return-pending';
import { CreateOrderFact1799280000000 } from './migrations/1799280000000-create-order-fact';
import { AddElchiCheckProductName1799366400000 } from './migrations/1799366400000-add-elchi-check-product-name';
import { AddDeliveryRoundingLineKind1799452800000 } from './migrations/1799452800000-add-delivery-rounding-line-kind';
import { CreateCodDailyCheck1796601600000 } from './migrations/1796601600000-create-cod-daily-check';
import { CreateTextSetting1796774400000 } from './migrations/1796774400000-create-text-setting';
import { OutboxEvent } from '@app/common';
import { FinanceOutbox1800000006800 } from './migrations/1800000006800-finance-outbox';
// BE-25 / FE-07: balans harakatlari indekslari
import { BalanceMovements1800000010407 } from './migrations/1800000010407-balance-movements';
// BE-70: eski do‘kon moliyasi jadvallari
import { DropLegacyFinance1800000011701 } from './migrations/1800000011701-drop-legacy-finance';
// BE-110: takroriy xarid ulushi belgisi
import { Be110RepeatPurchaseShare1800000011811 } from './migrations/1800000011811-be110-repeat-purchase-share';
// BE-104: aylanma solig‘i sozlamalari va yillik tushum ogohlantirishi
import { Be104TurnoverTax1800000104000 } from './migrations/1800000104000-be104-turnover-tax';
// BE-118: pullik saqlash — kunlik hisob, akt ustunlari, ledger turlari
import { Be118StorageFee1800000118000 } from './migrations/1800000118000-be118-storage-fee';
// BE-120: optovikka erta to‘lov — so‘rovlar, akt ustuni, ledger turlari
import { Be120EarlyPayment1800000120000 } from './migrations/1800000120000-be120-early-payment';
// BE-81: YaTT operator haqi — OPERATOR hisobi, haq qarori, pul yechishda egasi turi
import { Be81OperatorFee1800000140081 } from './migrations/1800000140081-be81-operator-fee';

/**
 * finance-service bazasi (BE-04): sxema, entity va migratsiyalar bitta joyda — modul (`finance.module.ts`) va migratsiya CLI
 * (`migrate.ts`) shu ro‘yxatdan foydalanadi. Yangi migratsiya shu yerga qo‘shiladi.
 */
export const FINANCE_DB: DatabaseDefinition = {
  schema: 'finance',
  entities: [
    // BE-68: notification-service hodisalari outbox orqali
    OutboxEvent,
  ],
  migrations: [
    CreateFinanceTables1724673600000,
    CreateCodReconciliation1724932800000,
    CreatePayoutSchedule1727568000000,
    CreateLedger1795478400000,
    AddJournalLeadIndex1795564800000,
    CreateWithdrawal1795651200000,
    CreateWholesalerSettlement1795737600000,
    CreateFeeHold1795824000000,
    AddRemittanceResolution1796860800000,
    CreateSettlementResponse1796947200000,
    SettingComment1797552000000,
    CreateElchiCheck1797638400000,
    CreateCodDailyCheck1796601600000,
    CreateTextSetting1796774400000,
    CreateSelfEmployed1798761600000,
    CreatePayoutCard1799107200000,
    CreateReturnPending1799193600000,
    CreateOrderFact1799280000000,
    AddElchiCheckProductName1799366400000,
    AddDeliveryRoundingLineKind1799452800000,
    FinanceOutbox1800000006800,
    // BE-25 / FE-07
    BalanceMovements1800000010407,
    // BE-70
    DropLegacyFinance1800000011701,
    // BE-110
    Be110RepeatPurchaseShare1800000011811,
    // BE-104
    Be104TurnoverTax1800000104000,
    // BE-118
    Be118StorageFee1800000118000,
    // BE-120
    Be120EarlyPayment1800000120000,
    // BE-81
    Be81OperatorFee1800000140081,
  ],
};
