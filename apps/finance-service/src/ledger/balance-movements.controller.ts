import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  FINANCE_BALANCE_MOVEMENT_RPC,
  FinanceBalanceMovementsQuery,
  RpcHttpExceptionFilter,
} from '@app/common';
import { BalanceMovementsService } from './balance-movements.service';
import { WithdrawalReceiptService } from './withdrawal-receipt.service';

/** BE-25 / FE-07: sotuvchi balans harakatlari (§2) va to‘langan so‘rov kvitansiyasi (§5). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class BalanceMovementsController {
  constructor(
    private readonly movements: BalanceMovementsService,
    private readonly receipts: WithdrawalReceiptService,
  ) {}

  @MessagePattern({ cmd: FINANCE_BALANCE_MOVEMENT_RPC.LIST })
  list(@Payload() input: FinanceBalanceMovementsQuery) {
    return this.movements.list(input);
  }

  @MessagePattern({ cmd: FINANCE_BALANCE_MOVEMENT_RPC.RECEIPT })
  receipt(@Payload() input: { affiliateId: string; id: string }) {
    return this.receipts.receipt(input);
  }
}
