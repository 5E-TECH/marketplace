import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  RpcHttpExceptionFilter,
  WHOLESALER_ANALYTICS_RPC,
  WholesalerAnalyticsOrdersInput,
  WHOLESALER_RETURNS_RPC,
  WHOLESALER_SALES_RPC,
  WholesalerProductReturnsInput,
  WholesalerProductSalesInput,
} from '@app/common';
import { WholesalerSalesService } from './wholesaler-sales.service';

/**
 * BE-25 (FE-23 §7): optovik mahsulot kartasi — «Sotuv» (davr kogortasi) va «Qaytganlar» (qaytish yo‘lidagi buyurtmalar).
 * BE-99 (OPT-5): optovik tahlili — o‘sha kogorta viloyat × hafta kesimida.
 */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class WholesalerSalesController {
  constructor(private readonly sales: WholesalerSalesService) {}

  @MessagePattern({ cmd: WHOLESALER_SALES_RPC.ORDERS })
  productOrders(@Payload() data: WholesalerProductSalesInput) {
    return this.sales.productOrders(data);
  }

  @MessagePattern({ cmd: WHOLESALER_ANALYTICS_RPC.ORDERS })
  analyticsOrders(@Payload() data: WholesalerAnalyticsOrdersInput) {
    return this.sales.analyticsOrders(data);
  }

  @MessagePattern({ cmd: WHOLESALER_RETURNS_RPC.ORDERS })
  productReturns(@Payload() data: WholesalerProductReturnsInput) {
    return this.sales.productReturns(data);
  }
}
