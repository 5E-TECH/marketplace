import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { runAsLeader } from '@app/common';
import {
  AFFILIATE_QUALITY_JOB,
  AffiliateQualityRatingService,
} from './affiliate-quality-rating.service';

/**
 * BE-83 (SOT-8): sotuvchi sifat reytingi — har kuni Toshkent 00:40 da kechagi kun uchun. Bir nusxada (yetakchi qulfi,
 * BE-03); qulfsiz ikkinchi ishga tushirish ham hech narsa yozmaydi (jadval kaliti — sotuvchi + kun).
 */
@Injectable()
export class AffiliateQualityRatingScheduler {
  private readonly logger = new Logger(AffiliateQualityRatingScheduler.name);

  constructor(
    private readonly db: DataSource,
    private readonly rating: AffiliateQualityRatingService,
  ) {}

  @Cron('40 0 * * *', {
    name: AFFILIATE_QUALITY_JOB,
    timeZone: 'Asia/Tashkent',
    waitForCompletion: true,
  })
  async daily(): Promise<void> {
    try {
      await runAsLeader(this.db, AFFILIATE_QUALITY_JOB, () =>
        this.rating.runDaily(),
      );
    } catch (error) {
      this.logger.error(
        `Sotuvchi reytingi jarayoni xato: ${(error as Error).message}`,
      );
    }
  }
}
