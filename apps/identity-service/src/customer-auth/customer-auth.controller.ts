import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  CUSTOMER_CABINET_RPC,
  CustomerOtpSendDto,
  CustomerOtpVerifyDto,
  RpcHttpExceptionFilter,
} from '@app/common';
import { CustomerAuthService } from './customer-auth.service';

/** BE-107 (SAYT-3): mijoz kabinetiga SMS kod bilan kirish — gateway `customer/auth/*`. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class CustomerAuthController {
  constructor(private readonly customers: CustomerAuthService) {}

  @MessagePattern({ cmd: CUSTOMER_CABINET_RPC.OTP_SEND })
  send(@Payload() dto: CustomerOtpSendDto) {
    return this.customers.sendOtp(dto);
  }

  @MessagePattern({ cmd: CUSTOMER_CABINET_RPC.OTP_VERIFY })
  verify(@Payload() dto: CustomerOtpVerifyDto) {
    return this.customers.verifyOtp(dto);
  }
}
