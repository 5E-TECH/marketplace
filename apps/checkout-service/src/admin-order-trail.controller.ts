import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { ORDER_TRAIL_RPC, RpcHttpExceptionFilter } from '@app/common';
import { AdminOrderTrailService } from './admin-order-trail.service';

/** BE-142: pul izi uchun buyurtma faktlari (gateway `GET /admin/finance/orders/{number}/trail`). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class AdminOrderTrailRpcController {
  constructor(private readonly trail: AdminOrderTrailService) {}

  @MessagePattern({ cmd: ORDER_TRAIL_RPC.ORDER })
  facts(@Payload() data: { orderId?: string }) {
    return this.trail.facts(String(data?.orderId ?? ''));
  }
}
