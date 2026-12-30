import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  DeliverySourceQuery,
  INTEGRATION_DELIVERIES_RPC,
  RpcHttpExceptionFilter,
} from '@app/common';
import { AdminSmsDeliveriesService } from './admin-sms-deliveries.service';

/** BE-142: admin yuborishlar jurnali — SMS qismi (gateway `GET /admin/integration/deliveries`). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class AdminSmsDeliveriesController {
  constructor(private readonly sms: AdminSmsDeliveriesService) {}

  @MessagePattern({ cmd: INTEGRATION_DELIVERIES_RPC.SMS })
  list(@Payload() query: DeliverySourceQuery) {
    return this.sms.list(query);
  }
}
