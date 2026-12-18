import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  PLATFORM_METRICS_RPC,
  PlatformLeadStatsQuery,
  RpcHttpExceptionFilter,
} from '@app/common';
import { PlatformStatsService } from './platform-stats.service';

/** BE-46: admin ko‘rsatkichlari (TZ 9-bo‘lim) — lid-servis qismi; BE-55: sotuvchi/operator filtrlari, `income`. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class PlatformStatsController {
  constructor(private readonly stats: PlatformStatsService) {}

  @MessagePattern({ cmd: PLATFORM_METRICS_RPC.LEADS })
  platform(@Payload() data: PlatformLeadStatsQuery) {
    return this.stats.platform(data);
  }
}
