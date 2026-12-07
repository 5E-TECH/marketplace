import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  ACCOUNT_CHANGE_RPC,
  PhoneChangeConfirmInput,
  PhoneChangeRequestInput,
  RpcHttpExceptionFilter,
} from '@app/common';
import { AccountChangeService } from './account-change.service';

/**
 * BE-25 13-tur (FE-23 §10): optovik hisobi o‘zgarishi — kirish raqamini almashtirish (gateway
 * `wholesaler/profile/phone-change`). Foydalanuvchi ID si gatewayda JWT dan.
 */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class AccountChangeController {
  constructor(private readonly svc: AccountChangeService) {}

  @MessagePattern({ cmd: ACCOUNT_CHANGE_RPC.PHONE_CHANGE_REQUEST })
  requestPhoneChange(@Payload() data: PhoneChangeRequestInput) {
    return this.svc.requestPhoneChange(data);
  }

  @MessagePattern({ cmd: ACCOUNT_CHANGE_RPC.PHONE_CHANGE_CONFIRM })
  confirmPhoneChange(@Payload() data: PhoneChangeConfirmInput) {
    return this.svc.confirmPhoneChange(data);
  }
}
