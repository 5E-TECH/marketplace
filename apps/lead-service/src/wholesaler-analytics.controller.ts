import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  RpcHttpExceptionFilter,
  WHOLESALER_ANALYTICS_RPC,
  WholesalerRejectReasonsInput,
} from '@app/common';
import { WholesalerAnalyticsService } from './wholesaler-analytics.service';

/** BE-99 (OPT-5) RPC: optovik tahlili uchun operator rad sabablari (faqat gateway `GET /wholesaler/analytics`). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class WholesalerAnalyticsController {
  constructor(private readonly analytics: WholesalerAnalyticsService) {}

  @MessagePattern({ cmd: WHOLESALER_ANALYTICS_RPC.REJECT_REASONS })
  rejectReasons(@Payload() data: WholesalerRejectReasonsInput) {
    return this.analytics.rejectReasons(data);
  }
}
