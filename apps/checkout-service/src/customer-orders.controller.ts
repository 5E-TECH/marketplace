import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { CUSTOMER_CABINET_RPC, RpcHttpExceptionFilter } from '@app/common';
import { CustomerOrdersService } from './customer-orders.service';

/** BE-107 (SAYT-3): mijoz kabineti — buyurtma holati, trek va summa. Telefon — gateway da mijoz tokenidan. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class CustomerOrdersController {
  constructor(private readonly orders: CustomerOrdersService) {}

  @MessagePattern({ cmd: CUSTOMER_CABINET_RPC.ORDERS })
  byLeads(@Payload() data: { phone: string; leadIds: string[] }) {
    return this.orders.byLeads(data);
  }
}
