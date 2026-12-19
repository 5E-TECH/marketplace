import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  RpcHttpExceptionFilter,
  SELLER_SEGMENT_RPC,
  SellerSegmentLeadQuery,
} from '@app/common';
import { SellerSegmentService } from './seller-segment.service';

/** BE-87: ommaviy xabar segmentining lid tomoni (notification-service so‘raydi). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class SellerSegmentController {
  constructor(private readonly segments: SellerSegmentService) {}

  @MessagePattern({ cmd: SELLER_SEGMENT_RPC.LEAD_AFFILIATES })
  affiliates(@Payload() input: SellerSegmentLeadQuery) {
    return this.segments.affiliates(input);
  }
}
