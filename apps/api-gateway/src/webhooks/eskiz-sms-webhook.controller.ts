import {
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  Param,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import {
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Request } from 'express';
import { firstValueFrom, timeout } from 'rxjs';
import {
  ProviderCallback,
  rawResponse,
  RmqClient,
  SMS_DELIVERY_STATUS_EVENT,
  SmsDeliveryStatusEvent,
} from '@app/common';

const EMIT_TIMEOUT_MS = 5_000;
const SECRET_MIN = 32;

/**
 * BE-71 (EQ-03): Eskiz SMS yetkazish holati. Eskiz callback’ni imzolamaydi, shuning uchun himoya — yo‘ldagi sir
 * (`ESKIZ_CALLBACK_SECRET`); manzilni notification-service har SMS bilan `callback_url` da beradi. Sir logga tushmaydi
 * (`redactUrl`, `deploy/Caddyfile`). Holat navbatga yoziladi — notification-service to‘xtab tursa ham yo‘qolmaydi.
 */
@ApiTags('webhooks')
@ProviderCallback()
// ommaviy SMS dan keyin yuzlab holat bitta Eskiz IP sidan keladi — IP chegarasi ularni to‘sib qo‘yardi
@SkipThrottle()
@Controller('webhooks/sms/eskiz')
export class EskizSmsWebhookController {
  private readonly logger = new Logger(EskizSmsWebhookController.name);

  constructor(
    @Inject(RmqClient.NOTIFICATION)
    private readonly notifications: ClientProxy,
    private readonly config: ConfigService,
  ) {}

  @Post(':secret')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Eskiz: SMS yetkazish holati (BE-71)',
    description:
      'Faqat Eskiz chaqiradi (`callback_url`). JSON yoki form. Tanadan faqat `request_id` va `status` olinadi; ular yo‘q yoki noto‘g‘ri bo‘lsa — 200 va e’tiborsiz. Takror yuborish xavfsiz.',
  })
  @ApiParam({ name: 'secret', description: '`ESKIZ_CALLBACK_SECRET`' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        request_id: {
          type: 'string',
          example: '59bf10a2-aba8-4694-8fd5-0be20102a580',
          description: 'Yuborishda qaytgan `id`',
        },
        status: { type: 'string', example: 'DELIVRD' },
      },
    },
  })
  @ApiOkResponse({ schema: { example: { received: true } } })
  @ApiUnauthorizedResponse({ description: 'Sir noto‘g‘ri yoki sozlanmagan' })
  @ApiServiceUnavailableResponse({ description: 'Navbatga yozilmadi' })
  async receive(
    // tana `@Body()` bilan bog‘lanmaydi: global ValidationPipe Eskizning qolgan maydonlarini 400 qilardi
    @Req() request: Request,
    @Param('secret') key: string,
  ) {
    const secret = this.config.get<string>('ESKIZ_CALLBACK_SECRET')?.trim();
    if (!secret || secret.length < SECRET_MIN || !sameSecret(key, secret))
      throw new UnauthorizedException('Webhook siri noto‘g‘ri');
    const event = parseEskizStatus(request.body);
    if (!event) {
      this.logger.warn(
        `Eskiz callback’i tushunarsiz (${String(request.headers['content-type'] ?? 'content-type yo‘q').slice(0, 60)}) — tashlandi`,
      );
      return rawResponse({ received: true });
    }
    try {
      await firstValueFrom(
        this.notifications
          .emit(SMS_DELIVERY_STATUS_EVENT, event)
          .pipe(timeout(EMIT_TIMEOUT_MS)),
        { defaultValue: undefined },
      );
    } catch (error) {
      this.logger.error(
        `SMS yetkazish holati navbatga yozilmadi (${event.messageId}): ${(error as Error)?.message}`,
      );
      throw new ServiceUnavailableException('Holat qabul qilinmadi');
    }
    return rawResponse({ received: true });
  }
}

/** Uzunlik farqi ham vaqtdan bilinmasin — xeshlari solishtiriladi. */
function sameSecret(a: string, b: string): boolean {
  const hash = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(a), hash(b));
}

/** Eskiz callback’idan faqat kerakli maydonlar (telefon raqami olinmaydi); shakli boshqa — null. */
export function parseEskizStatus(
  body: unknown,
  now: Date = new Date(),
): SmsDeliveryStatusEvent | null {
  const { request_id: rawId, status } = (body ?? {}) as {
    request_id?: unknown;
    status?: unknown;
  };
  const id =
    typeof rawId === 'string' || typeof rawId === 'number' ? `${rawId}` : '';
  if (!/^[\w-]{1,100}$/.test(id)) return null;
  const name = typeof status === 'string' ? status.trim().toUpperCase() : '';
  if (!/^[A-Z_]{1,30}$/.test(name)) return null;
  return {
    provider: 'eskiz',
    messageId: id,
    status: name,
    receivedAt: now.toISOString(),
  };
}
