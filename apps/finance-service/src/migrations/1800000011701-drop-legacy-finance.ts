import { MigrationInterface, QueryRunner } from 'typeorm';
import { CreateFinanceTables1724673600000 } from './1724673600000-create-finance-tables';
import { CreateCodReconciliation1724932800000 } from './1724932800000-create-cod-reconciliation';
import { CreatePayoutSchedule1727568000000 } from './1727568000000-create-payout-schedule';

/**
 * BE-70: eski do‘kon moliyasi (T2 finance-service «qayta yoziladi») — `seller_ledger`, `payout`, `commission`,
 * `cod_reconciliation`, `payout_schedule`. BE-22 ledgeri (`account`, `journal`, `ledger_entry`, …) ularga tegmaydi;
 * kod ularni endi o‘qimaydi va yozmaydi. PROD: yurgizishdan oldin zaxira (`npm run ops:backup`) — ma’lumot o‘chadi
 * (docs/BE-70-ESKI-KOD-TOZALASH.md).
 * Down — jadvallar bo‘sh holda, aynan avvalgi migratsiyalar bilan qayta yaratiladi (ma’lumot zaxiradan).
 */
export class DropLegacyFinance1800000011701 implements MigrationInterface {
  name = 'DropLegacyFinance1800000011701';

  async up(q: QueryRunner): Promise<void> {
    for (const table of [
      'payout_schedule',
      'cod_reconciliation',
      'commission',
      'payout',
      'seller_ledger',
    ])
      await q.query(`DROP TABLE IF EXISTS "finance"."${table}"`);
  }

  async down(q: QueryRunner): Promise<void> {
    await new CreateFinanceTables1724673600000().up(q);
    await new CreateCodReconciliation1724932800000().up(q);
    await new CreatePayoutSchedule1727568000000().up(q);
  }
}
