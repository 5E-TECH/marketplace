import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  REPORT_EXPORT_RPC,
  RpcHttpExceptionFilter,
  WholesalerSalesExportInput,
} from '@app/common';
import { WholesalerSalesExportService } from './wholesaler-sales-export.service';

/** BE-79 (OPT-5): optovik sotuv CSV — soni va bo‘laklari (gateway faylni oqim bilan beradi). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class WholesalerSalesExportController {
  constructor(private readonly sales: WholesalerSalesExportService) {}

  @MessagePattern({ cmd: REPORT_EXPORT_RPC.WHOLESALER_SALES_COUNT })
  count(@Payload() input: WholesalerSalesExportInput) {
    return this.sales.count(input);
  }

  @MessagePattern({ cmd: REPORT_EXPORT_RPC.WHOLESALER_SALES_CHUNK })
  chunk(@Payload() input: WholesalerSalesExportInput) {
    return this.sales.chunk(input);
  }
}
