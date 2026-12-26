import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  OPERATOR_FEE_RPC,
  RpcHttpExceptionFilter,
  type OperatorMovementQueryDto,
  type OperatorWithdrawalInput,
  type WithdrawalQueryDto,
} from '@app/common';
import { OperatorAccountService } from './operator-account.service';

/** BE-81: YaTT operator hisobi (kabinet) va pul yechish so‘rovi. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class OperatorAccountController {
  constructor(private readonly accounts: OperatorAccountService) {}

  @MessagePattern({ cmd: OPERATOR_FEE_RPC.BALANCE })
  balance(@Payload() input: { operatorId: string }) {
    return this.accounts.balance(input);
  }

  @MessagePattern({ cmd: OPERATOR_FEE_RPC.MOVEMENTS })
  movements(
    @Payload() input: { operatorId: string; query?: OperatorMovementQueryDto },
  ) {
    return this.accounts.movements(input);
  }

  @MessagePattern({ cmd: OPERATOR_FEE_RPC.WITHDRAWAL_CREATE })
  create(@Payload() input: OperatorWithdrawalInput) {
    return this.accounts.create(input);
  }

  @MessagePattern({ cmd: OPERATOR_FEE_RPC.WITHDRAWAL_LIST })
  list(@Payload() input: { operatorId: string; query?: WithdrawalQueryDto }) {
    return this.accounts.list(input);
  }

  @MessagePattern({ cmd: OPERATOR_FEE_RPC.RECEIPT })
  receipt(@Payload() input: { operatorId: string; id: string }) {
    return this.accounts.receipt(input);
  }
}
