import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  AwaitingItemsQueryDto,
  ELCHI_CHECK_RPC,
  ElchiCheckItemsQueryDto,
  FINANCE_RECONCILIATION_RPC,
  PLATFORM_METRICS_RPC,
  PlatformAffiliateIncomeQuery,
  RemittanceItemsQueryDto,
  RpcHttpExceptionFilter,
} from '@app/common';
import { ElchiCheckService } from './elchi-check.service';
import { PlatformMetricsService } from './platform-metrics.service';
import { RemittanceExportService } from './remittance-export.service';
import { RemittanceService } from './remittance.service';

/** BE-46: TZ 9-bo‘lim moliya ko‘rsatkichlari va Elchi sverkasi (FE-19, FE-22). */
@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class ReconciliationController {
  constructor(
    private readonly metrics: PlatformMetricsService,
    private readonly remittances: RemittanceService,
    private readonly elchiCheck: ElchiCheckService,
    private readonly exports: RemittanceExportService,
  ) {}

  @MessagePattern({ cmd: PLATFORM_METRICS_RPC.FINANCE })
  platformMetrics(@Payload() input: { from?: string; to?: string }) {
    return this.metrics.platform(input);
  }

  @MessagePattern({ cmd: PLATFORM_METRICS_RPC.AFFILIATE_INCOME })
  affiliateIncome(@Payload() input: PlatformAffiliateIncomeQuery) {
    return this.metrics.affiliateIncome(input);
  }

  @MessagePattern({ cmd: FINANCE_RECONCILIATION_RPC.DAYS })
  days(@Payload() input: { from?: string; to?: string }) {
    return this.remittances.days(input);
  }

  @MessagePattern({ cmd: FINANCE_RECONCILIATION_RPC.ITEMS })
  items(@Payload() input: { query?: RemittanceItemsQueryDto }) {
    return this.remittances.items(input);
  }

  @MessagePattern({ cmd: FINANCE_RECONCILIATION_RPC.RESOLVE })
  resolve(
    @Payload() input: { id?: string; comment?: string; userId?: string },
  ) {
    return this.remittances.resolve(input);
  }

  /** FE-19 §3: o‘tkazmasi hali kelmagan kunlar. */
  @MessagePattern({ cmd: FINANCE_RECONCILIATION_RPC.AWAITING })
  awaiting(@Payload() input: { from?: string; to?: string }) {
    return this.remittances.awaiting({ from: input?.from, to: input?.to });
  }

  @MessagePattern({ cmd: FINANCE_RECONCILIATION_RPC.AWAITING_ITEMS })
  awaitingItems(@Payload() input: { query?: AwaitingItemsQueryDto }) {
    return this.remittances.awaitingItems({ query: input?.query });
  }

  /** FE-19 §4: kechikkanlar jami — payload yo‘q. */
  @MessagePattern({ cmd: FINANCE_RECONCILIATION_RPC.LATE })
  late() {
    return this.remittances.late();
  }

  /** FE-19 §6: kun eksporti (CSV/PDF) — fayl base64 da; audit gateway’da (fayl tayyor bo‘lgach). */
  @MessagePattern({ cmd: FINANCE_RECONCILIATION_RPC.EXPORT })
  exportDay(
    @Payload() input: { day?: string; format?: string; parts?: unknown },
  ) {
    return this.exports.export({
      day: input?.day,
      format: input?.format,
      parts: input?.parts,
    });
  }

  /** BE-46 TC3: Elchi bilan kunlik avtomatik tekshiruv (ega 2026-11-24 «Avtomatik so‘rov»). */
  @MessagePattern({ cmd: ELCHI_CHECK_RPC.RUN })
  elchiCheckRun(@Payload() input: { userId?: string }) {
    return this.elchiCheck.start(input ?? {});
  }

  @MessagePattern({ cmd: ELCHI_CHECK_RPC.GET })
  elchiCheckGet(@Payload() input: { date?: string }) {
    return this.elchiCheck.get(input ?? {});
  }

  @MessagePattern({ cmd: ELCHI_CHECK_RPC.ITEMS })
  elchiCheckItems(@Payload() input: { query?: ElchiCheckItemsQueryDto }) {
    return this.elchiCheck.items(input ?? {});
  }

  @MessagePattern({ cmd: ELCHI_CHECK_RPC.RESOLVE })
  elchiCheckResolve(
    @Payload() input: { id?: string; comment?: string; userId?: string },
  ) {
    return this.elchiCheck.resolve(input ?? {});
  }
}
