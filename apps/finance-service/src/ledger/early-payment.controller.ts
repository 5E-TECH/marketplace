import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  AdminEarlyPaymentQueryDto,
  EARLY_PAYMENT_RPC,
  EarlyPaymentQueryDto,
  RpcHttpExceptionFilter,
} from '@app/common';
import { EarlyPaymentService } from './early-payment.service';

/** BE-120 (MOL-10): optovikka erta to‘lov — so‘rov, tasdiq, bank fayli, «To‘landi». */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class EarlyPaymentController {
  constructor(private readonly payments: EarlyPaymentService) {}

  @MessagePattern({ cmd: EARLY_PAYMENT_RPC.MINE })
  mine(
    @Payload() input: { wholesalerId: string; query?: EarlyPaymentQueryDto },
  ) {
    return this.payments.mine(input);
  }

  @MessagePattern({ cmd: EARLY_PAYMENT_RPC.CREATE })
  create(
    @Payload() input: { wholesalerId: string; userId: string; amount: number },
  ) {
    return this.payments.create(input);
  }

  @MessagePattern({ cmd: EARLY_PAYMENT_RPC.CANCEL })
  cancel(
    @Payload() input: { id: string; wholesalerId: string; userId: string },
  ) {
    return this.payments.cancel(input);
  }

  @MessagePattern({ cmd: EARLY_PAYMENT_RPC.LIST })
  list(@Payload() input: { query?: AdminEarlyPaymentQueryDto }) {
    return this.payments.list(input);
  }

  @MessagePattern({ cmd: EARLY_PAYMENT_RPC.GET })
  get(@Payload() input: { id: string }) {
    return this.payments.get(input);
  }

  @MessagePattern({ cmd: EARLY_PAYMENT_RPC.APPROVE })
  approve(@Payload() input: { id: string; approverId: string }) {
    return this.payments.approve(input);
  }

  @MessagePattern({ cmd: EARLY_PAYMENT_RPC.REJECT })
  reject(@Payload() input: { id: string; rejectedBy: string; reason: string }) {
    return this.payments.reject(input);
  }

  @MessagePattern({ cmd: EARLY_PAYMENT_RPC.BANK_FILE })
  bankFile(@Payload() input: { id: string; exportedBy: string }) {
    return this.payments.bankFile(input);
  }

  @MessagePattern({ cmd: EARLY_PAYMENT_RPC.PAID })
  paid(@Payload() input: { id: string; paidBy: string }) {
    return this.payments.markPaid(input);
  }
}
