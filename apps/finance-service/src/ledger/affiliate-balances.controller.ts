import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  AffiliateBalancesQuery,
  FINANCE_AFFILIATE_ADMIN_RPC,
  RpcHttpExceptionFilter,
} from '@app/common';
import { AffiliateBalancesService } from './affiliate-balances.service';

/** BE-55: admin «Sotuvchilar» ro‘yxati — sahifadagi sotuvchilar balansi va JShShIR maqomi (gateway birlashtiradi). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class AffiliateBalancesController {
  constructor(private readonly service: AffiliateBalancesService) {}

  @MessagePattern({ cmd: FINANCE_AFFILIATE_ADMIN_RPC.BALANCES })
  balances(@Payload() input: AffiliateBalancesQuery) {
    return this.service.balances(input);
  }

  @MessagePattern({ cmd: FINANCE_AFFILIATE_ADMIN_RPC.SELF_EMPLOYED_STATUSES })
  selfEmployedStatuses(@Payload() input: AffiliateBalancesQuery) {
    return this.service.selfEmployedStatuses(input);
  }
}
