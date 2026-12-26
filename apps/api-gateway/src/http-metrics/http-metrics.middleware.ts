import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { HttpMetricsService, UNMATCHED_ROUTE } from './http-metrics.service';

/**
 * Har so‘rov davomiyligi: guardlar, RPC va javob yozilishi bilan birga (interceptor emas — u guarddan keyin
 * boshlanadi va 401/429 ni ko‘rmaydi). `close` hodisasi javob tugaganda ham, mijoz uzganda ham bir marta keladi.
 */
@Injectable()
export class HttpMetricsMiddleware implements NestMiddleware {
  constructor(private readonly metrics: HttpMetricsService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const startedAt = process.hrtime.bigint();
    res.once('close', () => {
      this.metrics.observe({
        method: req.method,
        route: routeTemplate(req),
        status: res.writableFinished
          ? `${Math.floor(res.statusCode / 100)}xx`
          : 'aborted',
        seconds: Number(process.hrtime.bigint() - startedAt) / 1e9,
      });
    });
    next();
  }
}

/** Express moslagan marshrut shabloni. Mos kelmasa faqat middleware naqshi (`/{*path}`) qoladi — u marshrut emas. */
function routeTemplate(req: Request): string {
  const path: unknown = (req.route as { path?: unknown } | undefined)?.path;
  return typeof path === 'string' && !path.includes('*')
    ? path
    : UNMATCHED_ROUTE;
}
