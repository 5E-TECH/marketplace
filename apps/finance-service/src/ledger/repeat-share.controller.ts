import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  FINANCE_REPEAT_SHARE_RPC,
  FinanceRepeatShareQuery,
  RpcHttpExceptionFilter,
} from '@app/common';
import { RepeatShareService } from './repeat-share.service';

/** BE-110: gateway → finance, sotuvchi statistikasi «Takroriy xarid ulushi». */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class RepeatShareController {
  constructor(private readonly service: RepeatShareService) {}

  @MessagePattern({ cmd: FINANCE_REPEAT_SHARE_RPC.STATS })
  stats(@Payload() query: FinanceRepeatShareQuery) {
    return this.service.stats(query);
  }
}
