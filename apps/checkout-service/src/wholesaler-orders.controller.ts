import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { RpcHttpExceptionFilter, WHOLESALER_ORDERS_RPC } from '@app/common';
import { WholesalerOrdersService } from './wholesaler-orders.service';

/**
 * BE-61 (OPT-3): optovik kabineti — «Buyurtmalar» (tovar taqdiri) va «Qaytganlar». Optovik ID si gateway da JWT dan
 * (o‘z optovigi), so‘rovdan olinmaydi.
 */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class WholesalerOrdersController {
  constructor(private readonly orders: WholesalerOrdersService) {}

  @MessagePattern({ cmd: WHOLESALER_ORDERS_RPC.ORDERS })
  list(@Payload() data: unknown) {
    return this.orders.orders(data);
  }

  @MessagePattern({ cmd: WHOLESALER_ORDERS_RPC.RETURNS })
  returns(@Payload() data: unknown) {
    return this.orders.returns(data);
  }
}
