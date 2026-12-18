import { ClientProxy } from '@nestjs/microservices';
import {
  PLATFORM_METRICS_RPC,
  PlatformFinanceMetricsDto,
  PlatformLeadMetricsDto,
  PlatformMetricsDto,
  PlatformMetricsGroupBy,
  PlatformMetricsQueryDto,
  sendRpc,
} from '@app/common';
import {
  METRICS_TIMEOUT_MESSAGE,
  onReconciliationTimeout,
} from '../withdrawals/reconciliation-timeout';

/**
 * BE-46: platforma ko‘rsatkichlari — lid voronkasi lead-service dan, moliya qismi (faqat kun kesimida) finance dan.
 * BE-79: ekran (`GET /admin/metrics`) va eksport (`GET /admin/metrics/export`, operatorlar KPI) shu bitta funksiyadan —
 * fayldagi qiymatlar ekrandagi bilan bir xil.
 */
export async function loadPlatformMetrics(
  lead: ClientProxy,
  finance: ClientProxy,
  query: PlatformMetricsQueryDto,
): Promise<PlatformMetricsDto> {
  const groupBy = query.groupBy ?? PlatformMetricsGroupBy.DAY;
  const [leads, financeRows] = await Promise.all([
    sendRpc<PlatformLeadMetricsDto>(
      lead,
      { cmd: PLATFORM_METRICS_RPC.LEADS },
      { from: query.from, to: query.to, groupBy },
    ),
    // FE-19 tekshiruvi: moliya qismi sverka o‘qishi kabi 8 s muddat bilan — oshsa tushunarli 503
    groupBy === PlatformMetricsGroupBy.DAY
      ? sendRpc<PlatformFinanceMetricsDto>(
          finance,
          { cmd: PLATFORM_METRICS_RPC.FINANCE },
          { from: query.from, to: query.to },
        ).catch(onReconciliationTimeout(METRICS_TIMEOUT_MESSAGE))
      : Promise.resolve(null),
  ]);
  return {
    from: query.from,
    to: query.to,
    groupBy,
    leads,
    finance: financeRows,
  };
}
