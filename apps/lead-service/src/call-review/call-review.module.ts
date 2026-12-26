import { Module } from '@nestjs/common';
import { CallReviewController } from './call-review.controller';
import { CallReviewRating } from './call-review-rating';
import { CallReviewScheduler } from './call-review.scheduler';
import { CallReviewService } from './call-review.service';

/**
 * BE-89 (TZ TEL-12): qo‘ng‘iroq sifatini baholash varaqasi va haftalik kvota. `LeadModule` ga bitta import bilan
 * ulanadi; `CallReviewRating` — operator statistikasi (BE-28) uchun eksport.
 */
@Module({
  controllers: [CallReviewController],
  providers: [CallReviewService, CallReviewRating, CallReviewScheduler],
  exports: [CallReviewRating],
})
export class CallReviewModule {}
