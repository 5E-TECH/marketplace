import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  FINANCE_BALANCE_MOVEMENT_RPC,
  RpcHttpExceptionFilter,
} from '@app/common';
import { WithdrawalReceiptService } from './withdrawal-receipt.service';

/**
 * BE-124 (TZ 8, MOL-5): moliya hujjatlari — to‘langan pul yechish kvitansiyasi moliya uchun (istalgan sotuvchiniki).
 * Rol tekshiruvi gateway’da (`admin/finance/withdrawals/:id/receipt` — FINANCE, SUPERADMIN); sotuvchi yo‘li
 * (`finance.withdrawal.receipt`, ID tokendan) o‘zgarmagan.
 */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class FinanceDocumentsController {
  constructor(private readonly receipts: WithdrawalReceiptService) {}

  @MessagePattern({ cmd: FINANCE_BALANCE_MOVEMENT_RPC.ADMIN_RECEIPT })
  adminReceipt(@Payload() input: { id: string }) {
    return this.receipts.adminReceipt(input);
  }
}
