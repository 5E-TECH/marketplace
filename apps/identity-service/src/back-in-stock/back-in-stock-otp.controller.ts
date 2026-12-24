import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  BACK_IN_STOCK_RPC,
  BackInStockCodeDto,
  BackInStockSubscribeDto,
  RpcHttpExceptionFilter,
} from '@app/common';
import { BackInStockOtpService } from './back-in-stock-otp.service';

/** BE-136: «Qaytganda xabar bering» — telefonni SMS kod bilan tasdiqlash (gateway `storefront/back-in-stock`). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class BackInStockOtpController {
  constructor(private readonly subscriptions: BackInStockOtpService) {}

  @MessagePattern({ cmd: BACK_IN_STOCK_RPC.OTP_SEND })
  send(@Payload() dto: BackInStockCodeDto) {
    return this.subscriptions.sendCode(dto);
  }

  @MessagePattern({ cmd: BACK_IN_STOCK_RPC.CONFIRM })
  confirm(@Payload() dto: BackInStockSubscribeDto) {
    return this.subscriptions.confirm(dto);
  }
}
