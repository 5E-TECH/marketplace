import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { RpcHttpExceptionFilter, TURNOVER_TAX_RPC } from '@app/common';
import { TurnoverTaxService } from './turnover-tax.service';

/** BE-104 (MOL-8): oylik aylanma solig‘i hisoboti. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class TurnoverTaxController {
  constructor(private readonly turnover: TurnoverTaxService) {}

  @MessagePattern({ cmd: TURNOVER_TAX_RPC.REPORT })
  report(@Payload() input: { month: string }) {
    return this.turnover.report(input);
  }
}
