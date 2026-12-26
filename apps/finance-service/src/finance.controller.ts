import { Controller, Logger, UseFilters } from '@nestjs/common';
import { EventPattern, Payload } from '@nestjs/microservices';
import { FinanceRemittanceEvent, RpcHttpExceptionFilter } from '@app/common';
import { LedgerService } from './ledger/ledger.service';

/**
 * Elchi o‘tkazmasi (`finance.cod.settled`). BE-70: eski do‘kon moliyasi (seller_ledger, payout, commission,
 * cod_reconciliation, payout_schedule) o‘chirildi — faqat 2-versiya (BE-22: buyurtma bo‘yicha) ledgerga boradi.
 * Versiyasiz (eski) hodisani hech kim yubormaydi; kelib qolsa jurnalga yoziladi va tashlanadi.
 */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class FinanceController {
  private readonly logger = new Logger(FinanceController.name);

  constructor(private readonly ledger: LedgerService) {}

  @EventPattern('finance.cod.settled')
  codSettled(@Payload() event: FinanceRemittanceEvent) {
    if (event?.schemaVersion === 2) return this.ledger.onRemittance(event);
    this.logger.warn(
      `finance.cod.settled: versiyasiz (eski) hodisa e’tiborsiz qoldirildi — ${String(
        (event as { eventId?: unknown })?.eventId ?? '',
      )}`,
    );
    return undefined;
  }
}
