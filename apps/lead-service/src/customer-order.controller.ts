import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  CUSTOMER_CABINET_RPC,
  CustomerRepeatInput,
  RpcHttpExceptionFilter,
} from '@app/common';
import { CustomerOrderService } from './customer-order.service';

/** BE-107 (SAYT-3): mijoz kabineti — raqamning arizalari va «Qayta buyurtma». Telefon — gateway da mijoz tokenidan. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class CustomerOrderController {
  constructor(private readonly orders: CustomerOrderService) {}

  @MessagePattern({ cmd: CUSTOMER_CABINET_RPC.LEADS })
  list(@Payload() data: { phone: string; page: number; limit: number }) {
    return this.orders.list(data);
  }

  @MessagePattern({ cmd: CUSTOMER_CABINET_RPC.LEAD })
  get(@Payload() data: { phone: string; id: string }) {
    return this.orders.get(data);
  }

  @MessagePattern({ cmd: CUSTOMER_CABINET_RPC.REPEAT })
  repeat(@Payload() data: CustomerRepeatInput) {
    return this.orders.repeat(data);
  }
}
