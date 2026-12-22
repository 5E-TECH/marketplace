import { Controller, Inject, Logger } from '@nestjs/common';
import { ClientProxy, EventPattern, Payload } from '@nestjs/microservices';
import {
  ELCHI_FORECAST_FAILED_EVENT,
  ElchiForecastFailedEvent,
  RmqClient,
  sendRpc,
} from '@app/common';
import { EVENT_CONSUMERS, NotificationService } from './notification.service';
import { NotificationTemplateService } from './notification-template.service';
import { dmyOf } from './wholesaler-return-messages.controller';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Admin panelidagi tarix (FE yo‘li [taklif]; API — `GET admin/elchi-forecast/dispatches`). */
export const ELCHI_FORECAST_PATH = '/admin/elchi-forecast';

type Recipient = { id: string; phone: string; email: string | null };

/**
 * BE-101 (TZ 6.7 ELC-7): Elchi quvvat prognozi kanal xatosi tufayli yuborilmadi (checkout qayta urinishlari tugadi) —
 * har faol admin va superadminga xabar (BE-47 kanallari: panel, e-pochta/SMS — foydalanuvchi sozlamasi bo‘yicha).
 * Kuniga bir marta: checkout kunni bir marta `FAILED` qiladi, bu yerda `eventId` (`processOnce`) va `dedupeKey`.
 */
@Controller()
export class ElchiForecastMessagesController {
  private readonly logger = new Logger(ElchiForecastMessagesController.name);

  constructor(
    private readonly notifications: NotificationService,
    private readonly templates: NotificationTemplateService,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @EventPattern(ELCHI_FORECAST_FAILED_EVENT)
  async onFailed(@Payload() event: ElchiForecastFailedEvent): Promise<void> {
    const date = String(event?.date ?? '');
    if (!DATE.test(date) || !event?.eventId) {
      this.logger.warn(
        `${ELCHI_FORECAST_FAILED_EVENT} tashlandi: kun noto‘g‘ri (${String(event?.eventId)})`,
      );
      return;
    }
    const recipients = new Map<string, Recipient>();
    for (const role of ['ADMIN', 'SUPERADMIN'])
      for (const user of await sendRpc<Recipient[]>(
        this.identity,
        { cmd: 'identity.user.active-by-role' },
        { role },
      ))
        recipients.set(String(user.id), user);
    if (!recipients.size) {
      this.logger.warn(`Elchi prognozi yuborilmadi (${date}): faol admin yo‘q`);
      return;
    }
    const content = await this.templates.render('elchi_forecast_failed', {
      date: dmyOf(date) ?? date,
      channel: String(event.channel ?? ''),
      attempts: Math.max(0, Math.trunc(Number(event.attempts) || 0)),
      error: String(event.error ?? '').slice(0, 300),
    });
    await this.notifications.createForEvent(
      {
        consumer: EVENT_CONSUMERS.ELCHI_FORECAST_FAILED,
        eventId: event.eventId,
      },
      [...recipients.values()].map((user) => ({
        recipient: {
          userId: String(user.id),
          email: user.email,
          phone: user.phone,
        },
        type: 'elchi_forecast_failed',
        ...content,
        data: { date, channel: event.channel, path: ELCHI_FORECAST_PATH },
        dedupeKey: `elchi-forecast-failed:${date}:user:${String(user.id)}`,
      })),
    );
  }
}
