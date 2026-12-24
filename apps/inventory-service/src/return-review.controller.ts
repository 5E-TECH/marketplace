import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  RETURN_INSPECTION_RPC,
  RpcHttpExceptionFilter,
  StoredReturnDefectPhoto,
} from '@app/common';
import { ReturnReviewService } from './return-review.service';

/** BE-25 (FE-18 §3.2–§3.4): saralanganlar, brak aktlari va brak rasmlari (gateway `warehouse/*`). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class ReturnReviewController {
  constructor(private readonly review: ReturnReviewService) {}

  @MessagePattern({ cmd: RETURN_INSPECTION_RPC.GRADED })
  graded(@Payload() data: { date?: string }) {
    return this.review.graded(data ?? {});
  }

  @MessagePattern({ cmd: RETURN_INSPECTION_RPC.DEFECT_ACTS })
  defectActs() {
    return this.review.defectActs();
  }

  @MessagePattern({ cmd: RETURN_INSPECTION_RPC.PHOTO_CHECK })
  photoCheck(@Payload() data: { orderRef: string; count: number }) {
    return this.review.photoCheck(data);
  }

  @MessagePattern({ cmd: RETURN_INSPECTION_RPC.PHOTO_ADD })
  photoAdd(
    @Payload()
    data: {
      orderRef: string;
      files: StoredReturnDefectPhoto[];
      actorId: string;
    },
  ) {
    return this.review.photoAdd(data);
  }
}
