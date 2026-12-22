import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { RpcHttpExceptionFilter, TAX_WITHHOLDING_RPC } from '@app/common';
import { TaxWithholdingService } from './tax-withholding.service';

/** BE-63: 1% soliq reestri (moliya) va sotuvchi daromad ma’lumotnomasi. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class TaxWithholdingController {
  constructor(private readonly tax: TaxWithholdingService) {}

  @MessagePattern({ cmd: TAX_WITHHOLDING_RPC.REGISTRY })
  registry(@Payload() input: { month: string }) {
    return this.tax.registry(input);
  }

  @MessagePattern({ cmd: TAX_WITHHOLDING_RPC.STATEMENT })
  statement(@Payload() input: { affiliateId: string; year?: string }) {
    return this.tax.statement(input);
  }
}
