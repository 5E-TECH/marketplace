import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  ACCOUNT_RPC,
  RpcHttpExceptionFilter,
  type ChangePasswordInput,
  type OpenAccountInput,
  type PrepareWholesalerAccountInput,
} from '@app/common';
import { AccountService } from './account.service';

/** BE-140: gateway `auth/login-methods`, `auth/password/change`, `POST admin/users`. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class AccountController {
  constructor(private readonly svc: AccountService) {}

  @MessagePattern({ cmd: ACCOUNT_RPC.LOGIN_METHODS })
  loginMethods() {
    return this.svc.loginMethods();
  }

  @MessagePattern({ cmd: ACCOUNT_RPC.PREPARE_WHOLESALER })
  prepareWholesaler(@Payload() data: PrepareWholesalerAccountInput) {
    return this.svc.prepareWholesaler(data);
  }

  @MessagePattern({ cmd: ACCOUNT_RPC.OPEN })
  open(@Payload() data: OpenAccountInput) {
    return this.svc.open(data);
  }

  @MessagePattern({ cmd: ACCOUNT_RPC.PASSWORD_CHANGE })
  changePassword(@Payload() data: ChangePasswordInput) {
    return this.svc.changePassword(data);
  }
}
