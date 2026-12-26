import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { HttpMetricsController } from './http-metrics.controller';
import { HttpMetricsMiddleware } from './http-metrics.middleware';
import { HttpMetricsService } from './http-metrics.service';

/** BE-74 (TZ T8): so‘rov davomiyligi metrikasi va `/metrics`. Qoidalar — `deploy/monitoring/alert-rules.yml`. */
@Module({
  controllers: [HttpMetricsController],
  providers: [HttpMetricsService],
})
export class HttpMetricsModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(HttpMetricsMiddleware).forRoutes('{*path}');
  }
}
