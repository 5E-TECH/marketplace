import {
  Controller,
  Get,
  Headers,
  Inject,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { ApiExcludeController } from '@nestjs/swagger';
import {
  BALANCE_CHECK_LATEST_RPC,
  BalanceCheckHealth,
  IgnoreAuthCookie,
  LeadQueueStats,
  OPS_RPC,
  OpsHealthDto,
  Public,
  RateLimitHealth,
  RmqClient,
  sendRpc,
} from '@app/common';
import { monitorTokenValid } from './monitor-token';
import { SharedThrottlerStorage } from './rate-limit/shared-throttler.storage';

/** Monitor `health/ops` ni 5 s kutadi: finance javob bermasa lid navbati va Elchi ko‘rsatkichlari yo‘qolmasin. */
const BALANCE_CHECK_TIMEOUT_MS = 3_000;

/**
 * BE-26 (T8 «Kuzatuv»): `scripts/health-monitor.mjs` uchun ko‘rsatkichlar — Elchi API xatolari (5 daqiqa) va operator
 * navbati. Ochiq API emas: `MONITOR_TOKEN` sarlavhada (`x-monitor-token`) mos kelmasa yoki token sozlanmagan bo‘lsa —
 * 404 (yo‘l borligi ham bilinmasin). Shartnomaga (OpenAPI) kirmaydi. BE-36: so‘rov chegarasi qayerda sanalmoqda
 * (`rateLimit`) — Redis berilgan, lekin uzilgan bo‘lsa monitor ogohlantiradi. BE-74: oxirgi kechki balans tekshiruvi
 * (`balanceCheck`) — farq bo‘lsa yoki tekshiruv o‘tmay qolsa navbatchiga xabar.
 */
@ApiExcludeController()
@Controller('health')
export class OpsHealthController {
  private readonly logger = new Logger(OpsHealthController.name);

  constructor(
    private readonly config: ConfigService,
    @Inject(RmqClient.INTEGRATION) private readonly integration: ClientProxy,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Inject(RmqClient.FINANCE) private readonly finance: ClientProxy,
    private readonly throttlerStorage: SharedThrottlerStorage,
  ) {}

  @Public()
  @IgnoreAuthCookie()
  @Get('ops')
  async ops(
    @Headers('x-monitor-token') token: string | undefined,
  ): Promise<OpsHealthDto> {
    if (!monitorTokenValid(this.config, token)) throw new NotFoundException();
    const [elchi, queue, leadRateLimit, balanceCheck] = await Promise.all([
      sendRpc<{ count: number }>(
        this.integration,
        { cmd: OPS_RPC.ELCHI_ERRORS },
        { minutes: 5 },
      ).catch((error: Error) => this.failed('elchi', error)),
      sendRpc<LeadQueueStats>(this.lead, { cmd: OPS_RPC.LEAD_QUEUE }, {}).catch(
        (error: Error) => this.failed('lead', error),
      ),
      sendRpc<RateLimitHealth>(
        this.lead,
        { cmd: OPS_RPC.LEAD_RATE_LIMIT },
        {},
      ).catch((error: Error) => this.failed('lead rate limit', error)),
      this.balanceCheck().catch((error: Error) =>
        this.failed('balance check', error),
      ),
    ]);
    return {
      elchiApiErrors5m: elchi ? elchi.count : null,
      leadQueue: queue ?? null,
      rateLimit: this.throttlerStorage.health(),
      leadRateLimit: leadRateLimit ?? null,
      balanceCheck,
    };
  }

  /** Tafsilotlar (hisoblar ro‘yxati) monitorga kerak emas — faqat xulosa. */
  private async balanceCheck(): Promise<BalanceCheckHealth> {
    const latest = await sendRpc<{
      ok: boolean;
      diffAbsTotal: number;
      startedAt: string;
      finishedAt: string | null;
    } | null>(
      this.finance,
      { cmd: BALANCE_CHECK_LATEST_RPC },
      {},
      BALANCE_CHECK_TIMEOUT_MS,
    );
    return latest
      ? {
          ok: latest.ok,
          diffAbsTotal: latest.diffAbsTotal,
          checkedAt: latest.finishedAt ?? latest.startedAt,
        }
      : { ok: null, diffAbsTotal: 0, checkedAt: null };
  }

  private failed(source: string, error: Error): null {
    this.logger.warn(`ops ${source}: ${error.message}`);
    return null;
  }
}
