import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { ORDER_TRAIL_RPC, RpcHttpExceptionFilter } from '@app/common';
import { OrderTrailService } from './order-trail.service';

/** BE-142: buyurtma pul izi — ledger qismi (gateway `GET /admin/finance/orders/{number}/trail`). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class OrderTrailController {
  constructor(private readonly trail: OrderTrailService) {}

  @MessagePattern({ cmd: ORDER_TRAIL_RPC.LEDGER })
  read(@Payload() data: { orderId?: string }) {
    return this.trail.trail(String(data?.orderId ?? ''));
  }
}
