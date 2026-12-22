import { Injectable } from '@nestjs/common';
import { collectDefaultMetrics, Histogram, Registry } from 'prom-client';

/** So‘rov davomiyligi metrikasi — `deploy/monitoring/alert-rules.yml` shu nomga tayanadi. */
export const HTTP_DURATION_METRIC = 'http_request_duration_seconds';

/**
 * Chegaralar, soniya. 0.3 va 1 — T8 «Tezlik» maqsadlari (`POST /leads` 300 ms, operator ekrani 1 s) aniq chegarada
 * turishi shart: shunda «p95 > maqsad» taxminiy emas, sanoq bo‘yicha aniqlanadi.
 */
export const HTTP_DURATION_BUCKETS = [
  0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 0.75, 1, 2, 5, 10,
];

/** Yo‘li topilmagan (404) so‘rovlar bitta qatorda — begona URL lar metrikani ko‘paytirmaydi. */
export const UNMATCHED_ROUTE = 'unmatched';

export interface HttpObservation {
  method: string;
  /** Marshrut SHABLONI (`/api/v1/operator/leads/:id`), haqiqiy URL emas. */
  route: string;
  /** `2xx`…`5xx`; `aborted` — javob tugamasdan mijoz uzgan (sekinlik ko‘pincha shunday ko‘rinadi). */
  status: string;
  seconds: number;
}

/** BE-74 (TZ T8 «Tezlik»): gateway metrikalari, Prometheus formatida. Har nusxa o‘zinikini sanaydi. */
@Injectable()
export class HttpMetricsService {
  private readonly registry = new Registry();
  private readonly duration = new Histogram({
    name: HTTP_DURATION_METRIC,
    help: 'Gateway HTTP so‘rovi davomiyligi (soniya), marshrut shabloni bo‘yicha',
    labelNames: ['method', 'route', 'status'] as const,
    buckets: HTTP_DURATION_BUCKETS,
    registers: [this.registry],
  });

  constructor() {
    // jarayon xotirasi, CPU va event loop kechikishi — «nega sekin» savoliga birinchi javob
    collectDefaultMetrics({ register: this.registry });
  }

  observe({ seconds, ...labels }: HttpObservation): void {
    this.duration.observe(labels, seconds);
  }

  get contentType(): string {
    return this.registry.contentType;
  }

  render(): Promise<string> {
    return this.registry.metrics();
  }
}
