import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { runAsLeader } from '@app/common';
import { FRAUD_CHECK_JOB, FraudService } from './fraud.service';

/**
 * Firibgarlik qoidalarini avtomatik tekshirish (TZ 7: «Har qoida admin panelida avtomatik tekshiriladi»; BE-35).
 * Cron har soat uradi; tekshiruv oralig‘i — superadmin sozlamasi `check_interval_hours` (BE-65, sukut 1 soat):
 * oxirgi tekshiruvdan shuncha vaqt o‘tmagan bo‘lsa — o‘tkazib yuboriladi. Bir nusxada (yetakchi qulfi, BE-03).
 */
@Injectable()
export class FraudScheduler {
  private readonly logger = new Logger(FraudScheduler.name);
  constructor(
    private readonly db: DataSource,
    private readonly fraud: FraudService,
  ) {}

  @Cron(CronExpression.EVERY_HOUR, {
    name: 'lead-fraud-detect',
    waitForCompletion: true,
  })
  async run(): Promise<void> {
    try {
      const res = await runAsLeader(this.db, FRAUD_CHECK_JOB, () =>
        this.fraud.runScheduled(),
      );
      const r = res.ran ? res.result : null;
      if (r && Object.values(r).some(Boolean))
        this.logger.log(
          `Firibgarlik tekshiruvi: sifat ${r.quality}, o‘z raqami ${r.selfOrder}, bir manzil ${r.sameAddress}, ` +
            `bir qurilma ${r.sameDevice}, soxta tasdiq ${r.fakeConfirm}, muddati o‘tgan haq ${r.overdueHolds}`,
        );
    } catch (error) {
      this.logger.error(
        `Firibgarlik tekshiruvi xato: ${(error as Error).message}`,
      );
    }
  }
}
