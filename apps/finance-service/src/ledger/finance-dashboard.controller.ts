import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { FINANCE_DASHBOARD_RPC, RpcHttpExceptionFilter } from '@app/common';
import { FinanceDashboardService } from './finance-dashboard.service';

/** BE-105 (MOL-9): moliya paneli. */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class FinanceDashboardController {
  constructor(private readonly dashboard: FinanceDashboardService) {}

  @MessagePattern({ cmd: FINANCE_DASHBOARD_RPC.DASHBOARD })
  get(@Payload() input: { from?: unknown; to?: unknown }) {
    return this.dashboard.dashboard(input);
  }
}
