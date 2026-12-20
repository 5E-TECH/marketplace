import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { RpcHttpExceptionFilter, WHOLESALER_MONEY_RPC } from '@app/common';
import { WholesalerMoneyService } from './wholesaler-money.service';

/** BE-133 (FE-24): optovik «Pul harakatlari» jurnali. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class WholesalerMoneyController {
  constructor(private readonly money: WholesalerMoneyService) {}

  @MessagePattern({ cmd: WHOLESALER_MONEY_RPC.MOVEMENTS })
  movements(@Payload() input: unknown) {
    return this.money.movements(input);
  }
}
