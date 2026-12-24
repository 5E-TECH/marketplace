import { ConfigService } from '@nestjs/config';
import { WebhookAdapter } from '../adapters/webhook.adapter';
import { NotificationChannel } from '../entities/notification-delivery.entity';
import { EskizSmsProvider, readEskizConfig } from './eskiz.provider';
import { envValue, SmsProvider, SmsProviderError } from './sms-provider';

/** Umumiy webhook (BE-24): `SMS_WEBHOOK_URL` ga `{recipient, title, body}` JSON — staging stubi ham shu yo‘lda. */
class WebhookSmsProvider extends WebhookAdapter implements SmsProvider {
  readonly name = 'webhook';
  readonly channel = NotificationChannel.SMS;
  protected readonly configKey = 'SMS_WEBHOOK_URL';

  constructor(config: ConfigService) {
    super(config);
  }

  describe(): string {
    return 'webhook (SMS_WEBHOOK_URL)';
  }

  /** Avvalgidek qayta uriniladi; 5xx da SMS ketgan-ketmagani noma’lum (BE-109). */
  protected override httpError(status: number): Error {
    return new SmsProviderError(
      super.httpError(status).message,
      true,
      status >= 500,
    );
  }
}

/**
 * BE-71: `SMS_PROVIDER` = `eskiz | webhook | stub`. Berilmasa — avvalgidek: `SMS_WEBHOOK_URL` bor — webhook, yo‘q —
 * SMS o‘chiq. `stub` — ataylab o‘chiq: SMS ketmaydi, dev/testda kirish kodi logda. null — SMS o‘chiq.
 *
 * Provayder tanlangan, lekin sozlama chala — xato: notification-service ko‘tarilmaydi. Hodisalar RabbitMQ navbatida
 * kutadi va yo‘qolmaydi; jim o‘chiq qolsa SMS lar `SKIPPED` bo‘lib, qayta yuborilmasdi.
 */
export function createSmsProvider(config: ConfigService): SmsProvider | null {
  const choice = envValue(config, 'SMS_PROVIDER').toLowerCase();
  const webhook = envValue(config, 'SMS_WEBHOOK_URL');
  switch (choice) {
    case '':
      return webhook ? new WebhookSmsProvider(config) : null;
    case 'stub':
      return null;
    case 'webhook':
      if (!webhook)
        throw new Error('SMS_PROVIDER=webhook: SMS_WEBHOOK_URL berilmagan');
      return new WebhookSmsProvider(config);
    case 'eskiz': {
      const { value, errors } = readEskizConfig(config);
      if (errors.length)
        throw new Error(
          `SMS_PROVIDER=eskiz: yo‘q yoki noto‘g‘ri — ${errors.join(', ')}`,
        );
      return new EskizSmsProvider(value);
    }
    default:
      throw new Error('SMS_PROVIDER noma’lum: eskiz, webhook yoki stub');
  }
}
