import { Controller, Inject, Logger } from '@nestjs/common';
import { ClientProxy, EventPattern, Payload } from '@nestjs/microservices';
import {
  RmqClient,
  sendRpc,
  TURNOVER_THRESHOLD_EVENT,
  TurnoverThresholdEvent,
} from '@app/common';
import { EVENT_CONSUMERS, NotificationService } from './notification.service';
import { NotificationTemplateService } from './notification-template.service';

type Recipient = { id: string; phone: string; email: string | null };

/** `4000000000` → `4 000 000 000`. */
const som = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

/**
 * BE-104 (TZ 6.8 MOL-8): yillik tushum QQS chegarasiga yaqinlashdi — har faol moliya xodimi va superadminga. Yiliga bir
 * marta: moliya yilni bir marta belgilaydi, bu yerda `eventId` (`processOnce`) va `dedupeKey`.
 */
@Controller()
export class TurnoverThresholdMessagesController {
  private readonly logger = new Logger(
    TurnoverThresholdMessagesController.name,
  );

  constructor(
    private readonly notifications: NotificationService,
    private readonly templates: NotificationTemplateService,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @EventPattern(TURNOVER_THRESHOLD_EVENT)
  async onThreshold(@Payload() event: TurnoverThresholdEvent): Promise<void> {
    const { year, revenue, limit } = event ?? {};
    if (
      !event?.eventId ||
      !/^\d{4}$/.test(String(year)) ||
      !Number.isSafeInteger(revenue) ||
      !Number.isSafeInteger(limit) ||
      limit < 1
    ) {
      this.logger.warn(
        `${TURNOVER_THRESHOLD_EVENT} tashlandi: maydonlar noto‘g‘ri (${String(event?.eventId)})`,
      );
      return;
    }
    const recipients = new Map<string, Recipient>();
    for (const role of ['FINANCE', 'SUPERADMIN'])
      for (const user of await sendRpc<Recipient[]>(
        this.identity,
        { cmd: 'identity.user.active-by-role' },
        { role },
      ))
        recipients.set(String(user.id), user);
    if (!recipients.size) {
      this.logger.warn(
        `Yillik tushum ogohlantirishi (${year}): faol moliya xodimi yoki superadmin yo‘q`,
      );
      return;
    }
    const content = await this.templates.render('turnover_threshold', {
      year,
      revenue: som(revenue),
      percent: Math.floor((revenue * 100) / limit),
      limit: som(limit),
    });
    await this.notifications.createForEvent(
      { consumer: EVENT_CONSUMERS.TURNOVER_THRESHOLD, eventId: event.eventId },
      [...recipients.values()].map((user) => ({
        recipient: {
          userId: String(user.id),
          email: user.email,
          phone: user.phone,
        },
        type: 'turnover_threshold',
        ...content,
        data: { year, revenue, limit },
        dedupeKey: `turnover-threshold:${year}:user:${String(user.id)}`,
      })),
    );
  }
}
