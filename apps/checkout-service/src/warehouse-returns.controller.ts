import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  RpcHttpExceptionFilter,
  WAREHOUSE_RPC,
  WHOLESALER_STOCK_RPC,
} from '@app/common';
import { WarehouseReturnsService } from './warehouse-returns.service';

/** BE-17: qaytgan posilkalar (gateway `warehouse/returns`); BE-25: optovik kabinetidagi «qaytmoqda». */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class WarehouseReturnsController {
  constructor(private readonly returns: WarehouseReturnsService) {}

  @MessagePattern({ cmd: WAREHOUSE_RPC.RETURNS })
  list() {
    return this.returns.list();
  }

  @MessagePattern({ cmd: WAREHOUSE_RPC.RETURN_INFO })
  info(@Payload() data: { orderId: string }) {
    return this.returns.info(data);
  }

  /** BE-25 (FE-23 §9): optovik kabineti — qaytayotgan (saralanmoqda / Elchi’da) dona, variant bo‘yicha. */
  @MessagePattern({ cmd: WHOLESALER_STOCK_RPC.RETURNING })
  wholesalerReturning(
    @Payload() data: { wholesalerId: string; variantIds: string[] },
  ) {
    return this.returns.wholesalerReturning(data);
  }
}
