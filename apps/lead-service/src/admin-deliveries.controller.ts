import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  DeliverySourceQuery,
  INTEGRATION_DELIVERIES_RPC,
  RpcHttpExceptionFilter,
} from '@app/common';
import { AdminDeliveriesService } from './admin-deliveries.service';

/** BE-142: admin yuborishlar jurnali — postback, CAPI, TikTok (gateway `GET /admin/integration/deliveries`). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class AdminDeliveriesController {
  constructor(private readonly deliveries: AdminDeliveriesService) {}

  @MessagePattern({ cmd: INTEGRATION_DELIVERIES_RPC.LEAD })
  list(@Payload() query: DeliverySourceQuery) {
    return this.deliveries.list(query);
  }
}
