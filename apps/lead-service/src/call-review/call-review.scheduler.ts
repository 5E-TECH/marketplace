import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { runAsLeader } from '@app/common';
import { CallReviewService } from './call-review.service';

/** Yetakchi qulf va cron nomi (BE-03). */
export const CALL_REVIEW_QUOTA_JOB = 'lead-call-review-quota-weekly';

/**
 * BE-89 (TEL-12): hafta yakunidagi kvota tekshiruvi. Har soat :15 da (Toshkent) — o‘tgan hafta hali yozilmagan bo‘lsa,
 * bitta nusxada (`runAsLeader`, BE-03) yoziladi; odatda dushanba 00:15 da, servis o‘sha payt ishlamagan bo‘lsa —
 * keyingi soatda. Hafta bir marta (`call_review_quota_run`).
 */
@Injectable()
export class CallReviewScheduler {
  private readonly logger = new Logger(CallReviewScheduler.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly reviews: CallReviewService,
  ) {}

  @Cron('0 15 * * * *', {
    name: CALL_REVIEW_QUOTA_JOB,
    timeZone: 'Asia/Tashkent',
    waitForCompletion: true,
  })
  async weekly(): Promise<void> {
    try {
      const run = await runAsLeader(
        this.dataSource,
        CALL_REVIEW_QUOTA_JOB,
        () => this.reviews.runWeekly(),
      );
      if (run.ran && run.result.recorded)
        this.logger.log(
          `Baho kvotasi (${run.result.weekStart} haftasi): bajarilmagan ${run.result.shortfall} operator`,
        );
    } catch (error) {
      this.logger.error(
        `Baho kvotasi tekshiruvi xato: ${(error as Error).message}`,
      );
    }
  }
}
