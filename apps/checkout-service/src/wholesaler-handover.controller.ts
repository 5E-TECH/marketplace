import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  RpcHttpExceptionFilter,
  WHOLESALER_STOCK_RPC,
  WholesalerHandoverActPdfInput,
  WholesalerHandoversInput,
} from '@app/common';
import { WholesalerHandoverService } from './wholesaler-handover.service';

/** BE-25 (FE-23 §9): optovik qoldiq harakatlari — Elchi’ga topshirish aktlari (oxirgi akt, buyurtma → akt, ko‘chirma). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class WholesalerHandoverController {
  constructor(private readonly handover: WholesalerHandoverService) {}

  @MessagePattern({ cmd: WHOLESALER_STOCK_RPC.HANDOVERS })
  handovers(@Payload() data: WholesalerHandoversInput) {
    return this.handover.handovers(data);
  }

  @MessagePattern({ cmd: WHOLESALER_STOCK_RPC.HANDOVER_ACT_PDF })
  actPdf(@Payload() data: WholesalerHandoverActPdfInput) {
    return this.handover.actPdf(data);
  }
}
