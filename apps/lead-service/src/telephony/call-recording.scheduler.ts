import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CallRecordingRetentionService } from './call-recording-retention.service';

/**
 * BE-52 (TEL-6): yozuv muddati jarayonlari. Kunlik — Toshkent 03:20 da muddati o‘tganlarni o‘chirish; nizoli yozuv
 * nusxasi — har 10 daqiqada (provayder o‘z muddatida o‘chirib yubormasin). Ikkalasi ham bitta nusxada (BE-03).
 */
@Injectable()
export class CallRecordingScheduler {
  private readonly logger = new Logger(CallRecordingScheduler.name);

  constructor(private readonly retention: CallRecordingRetentionService) {}

  @Cron('20 3 * * *', {
    name: 'lead-call-recording-retention',
    timeZone: 'Asia/Tashkent',
    waitForCompletion: true,
  })
  async daily(): Promise<void> {
    try {
      const result = await this.retention.runDaily();
      if (result && Object.values(result).some(Boolean))
        this.logger.log(
          `Yozuv muddati: nizoli ${result.disputed}, nusxa ${result.copied}, o‘chirildi ${result.expired}`,
        );
    } catch (error) {
      this.logger.error(
        `Yozuv muddati jarayoni xato: ${(error as Error).message}`,
      );
    }
  }

  @Cron(CronExpression.EVERY_10_MINUTES, {
    name: 'lead-call-recording-copy',
    waitForCompletion: true,
  })
  async copies(): Promise<void> {
    try {
      await this.retention.runCopies();
    } catch (error) {
      this.logger.error(
        `Nizoli yozuv nusxasi xato: ${(error as Error).message}`,
      );
    }
  }
}
