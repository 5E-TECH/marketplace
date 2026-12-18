import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { RpcHttpExceptionFilter, WHOLESALER_ORDERS_RPC } from '@app/common';
import { WholesalerOrderReturnsService } from './wholesaler-order-returns.service';

/**
 * BE-61 (OPT-3): optovik kabineti «Qaytganlar» — saralash natijasi va OT-aktlar. Optovik ID si gateway da JWT dan,
 * juftlar — checkout dagi optovikning o‘z qatorlaridan.
 */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class WholesalerOrderReturnsController {
  constructor(private readonly returns: WholesalerOrderReturnsService) {}

  @MessagePattern({ cmd: WHOLESALER_ORDERS_RPC.INSPECTIONS })
  inspections(@Payload() data: unknown) {
    return this.returns.inspections(data);
  }

  @MessagePattern({ cmd: WHOLESALER_ORDERS_RPC.RETURN_ACTS })
  returnActs(@Payload() data: unknown) {
    return this.returns.returnActs(data);
  }
}
