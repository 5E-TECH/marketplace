import {
  Controller,
  Get,
  Headers,
  NotFoundException,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { ProviderCallback } from '@app/common';
import { monitorTokenValid } from '../monitor-token';
import { HttpMetricsService } from './http-metrics.service';

/**
 * BE-74: `GET /metrics` — Prometheus formati. Ochiq API emas: `Authorization: Bearer <MONITOR_TOKEN>` (Prometheus
 * shunday yuboradi) mos kelmasa yoki token sozlanmagan bo‘lsa — 404, `health/ops` dagi kabi. Bu token JWT emas,
 * shuning uchun JwtAuthGuard uni o‘qimaydi (`ProviderCallback`).
 */
@ApiExcludeController()
@Controller('metrics')
export class HttpMetricsController {
  constructor(
    private readonly config: ConfigService,
    private readonly metrics: HttpMetricsService,
  ) {}

  @ProviderCallback()
  @Get()
  async scrape(
    @Headers('authorization') authorization: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const token = authorization?.replace(/^Bearer /, '');
    if (!monitorTokenValid(this.config, token)) throw new NotFoundException();
    // matn formati — `{statusCode, data}` qobig‘isiz
    res
      .setHeader('content-type', this.metrics.contentType)
      .send(await this.metrics.render());
  }
}
