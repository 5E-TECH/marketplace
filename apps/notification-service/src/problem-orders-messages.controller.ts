import { Controller, Inject, Logger } from '@nestjs/common';
import { ClientProxy, EventPattern, Payload } from '@nestjs/microservices';
import {
  PROBLEM_ORDERS_DAILY_EVENT,
  ProblemOrderReason,
  ProblemOrdersDailyEvent,
  RmqClient,
  sendRpc,
} from '@app/common';
import { EVENT_CONSUMERS, NotificationService } from './notification.service';
import { NotificationTemplateService } from './notification-template.service';
import { dmyOf } from './wholesaler-return-messages.controller';

/** Son — butun, manfiy emas (hodisa buzilgan bo‘lsa 0). */
const count = (value: unknown) => Math.max(0, Math.trunc(Number(value) || 0));
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Nazoratchi panelidagi ro‘yxat (FE yo‘li [taklif]; API — `GET supervisor/problem-orders`). */
export const PROBLEM_ORDERS_PATH = '/supervisor/problem-orders';

/**
 * BE-96 (TZ 6.5 BUY-7): muammoli buyurtmalarning kunlik ro‘yxati — har bir faol nazoratchiga panel xabari (BE-47
 * kanali, SMS va e-mail yo‘q). Kuniga bir marta: checkout kunni bir marta yozadi (`problem_order_run`), bu yerda hodisa
 * `eventId` bo‘yicha (`processOnce`) va `dedupeKey` nazoratchi + kun bo‘yicha. Faol nazoratchi yo‘q — xabar yo‘q (log);
 * identity javob bermasa — xato (qayta urinish, keyin DLQ).
 */
@Controller()
export class ProblemOrdersMessagesController {
  private readonly logger = new Logger(ProblemOrdersMessagesController.name);

  constructor(
    private readonly notifications: NotificationService,
    private readonly templates: NotificationTemplateService,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @EventPattern(PROBLEM_ORDERS_DAILY_EVENT)
  async onDaily(@Payload() event: ProblemOrdersDailyEvent): Promise<void> {
    const date = String(event?.date ?? '');
    const total = count(event?.total);
    if (!DATE.test(date) || !total) {
      this.logger.warn(
        `${PROBLEM_ORDERS_DAILY_EVENT} tashlandi: kun yoki soni noto‘g‘ri (${String(event?.eventId)})`,
      );
      return;
    }
    const supervisors = await sendRpc<Array<{ id: string }>>(
      this.identity,
      { cmd: 'identity.user.active-by-role' },
      { role: 'SUPERVISOR' },
    );
    if (!supervisors.length) {
      this.logger.warn(`Muammoli buyurtmalar (${date}): faol nazoratchi yo‘q`);
      return;
    }
    const counts = {
      [ProblemOrderReason.STALE_STATUS]: count(
        event.counts?.[ProblemOrderReason.STALE_STATUS],
      ),
      [ProblemOrderReason.ADDRESS_INVALID]: count(
        event.counts?.[ProblemOrderReason.ADDRESS_INVALID],
      ),
      [ProblemOrderReason.CUSTOMER_REASKED]: count(
        event.counts?.[ProblemOrderReason.CUSTOMER_REASKED],
      ),
    };
    const content = await this.templates.render('problem_orders_daily', {
      date: dmyOf(date) ?? date,
      total,
      stale: counts.STALE_STATUS,
      address: counts.ADDRESS_INVALID,
      reasked: counts.CUSTOMER_REASKED,
    });
    await this.notifications.createForEvent(
      {
        consumer: EVENT_CONSUMERS.PROBLEM_ORDERS_DAILY,
        eventId: event.eventId,
      },
      supervisors.map((user) => ({
        recipient: { userId: String(user.id), channels: [] },
        type: 'problem_orders_daily',
        ...content,
        data: { date, total, counts, path: PROBLEM_ORDERS_PATH },
        dedupeKey: `problem-orders:${date}:user:${String(user.id)}`,
      })),
    );
  }
}
