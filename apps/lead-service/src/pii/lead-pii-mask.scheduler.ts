import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { LEAD_PII_MASK_JOB, LeadPiiMaskService } from './lead-pii-mask.service';

/** BE-127: har kuni Toshkent 04:10 — checkout (03:40) buyurtmalarni niqoblagandan keyin. Sozlama o‘chiq — hech narsa. */
@Injectable()
export class LeadPiiMaskScheduler {
  private readonly logger = new Logger(LeadPiiMaskScheduler.name);

  constructor(private readonly mask: LeadPiiMaskService) {}

  @Cron('10 4 * * *', {
    name: LEAD_PII_MASK_JOB,
    timeZone: 'Asia/Tashkent',
    waitForCompletion: true,
  })
  async daily(): Promise<void> {
    try {
      await this.mask.runDaily();
    } catch (error) {
      this.logger.error(`Niqoblash jarayoni xato: ${(error as Error).message}`);
    }
  }
}
