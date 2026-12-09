import { DynamicModule } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { RateLimitModule } from './rate-limit.module';
import { SharedThrottlerStorage } from './shared-throttler.storage';

/**
 * 429 matni (G3, FE-19 review 2) — hamma cheklangan yo‘llarda bir xil. Kutubxona sukuti «ThrottlerException: Too Many
 * Requests» edi: frontend 160 belgigacha server xabarini o‘z matnidan ustun qo‘yadi va uni (masalan eksport
 * oynasida) inglizcha ko‘rsatardi. `errorCode` RATE_LIMITED va `Retry-After` o‘zgarmaydi.
 */
export const RATE_LIMIT_MESSAGE =
  'Juda ko‘p so‘rov — birozdan so‘ng qayta urinib ko‘ring';

/**
 * Gateway rate limit — umumiy chegara (`RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS`). Auth kabi nozik endpointlarda
 * controller darajasida `@Throttle` bilan qattiqroq limit qo‘yiladi. BE-36: saqlagich — `SharedThrottlerStorage`
 * (`REDIS_URL` bilan bir nechta gateway nusxasida umumiy). app.module va TC1 testi shu modulni ishlatadi — ulanish
 * testda tekshiriladi. Limitdan oshsa — 429 `RATE_LIMIT_MESSAGE` bilan (G3).
 */
export function gatewayThrottlerModule(): DynamicModule {
  return ThrottlerModule.forRootAsync({
    imports: [RateLimitModule],
    inject: [ConfigService, SharedThrottlerStorage],
    useFactory: (config: ConfigService, storage: SharedThrottlerStorage) => ({
      throttlers: [
        {
          name: 'default',
          ttl: config.get<number>('RATE_LIMIT_WINDOW_MS', 60_000),
          limit: config.get<number>('RATE_LIMIT_MAX', 300),
        },
      ],
      storage,
      errorMessage: RATE_LIMIT_MESSAGE,
    }),
  });
}
