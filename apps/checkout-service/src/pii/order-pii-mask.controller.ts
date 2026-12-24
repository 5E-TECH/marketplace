import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { PII_RETENTION_RPC, RpcHttpExceptionFilter } from '@app/common';
import { OrderPiiMaskService } from './order-pii-mask.service';

/** BE-127: lead-service buyurtmali lidni faqat buyurtmasi niqoblangach niqoblaydi. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class OrderPiiMaskController {
  constructor(private readonly mask: OrderPiiMaskService) {}

  @MessagePattern({ cmd: PII_RETENTION_RPC.MASKED_LEADS })
  maskedLeads(@Payload() data: { leadIds?: unknown }) {
    return this.mask.maskedLeads(data?.leadIds);
  }
}
