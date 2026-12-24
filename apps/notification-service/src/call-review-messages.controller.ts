import { Controller, Inject, Logger } from '@nestjs/common';
import { ClientProxy, EventPattern, Payload } from '@nestjs/microservices';
import {
  CallReviewQuotaShortfallEvent,
  IDENTITY_USER_NAMES,
  isLeadBigintId,
  LEAD_EVENTS,
  RmqClient,
  sendRpc,
  UserNameRow,
} from '@app/common';
import { NotificationService } from './notification.service';
import { NotificationTemplateService } from './notification-template.service';
import { dmyOf } from './wholesaler-return-messages.controller';

/** `processed_event` iste’molchisi (bir `eventId` — bir marta). */
export const CALL_REVIEW_QUOTA_CONSUMER = 'notification.call-review-quota';
/** Nazoratchi panelidagi kvota sahifasi (FE yo‘li [taklif]; API — `GET call-reviews/quota`). */
export const CALL_REVIEW_QUOTA_PATH = '/supervisor/call-reviews';
/** Xabar matnida ko‘pi bilan shuncha operator (qolgani — «va yana N ta»). */
const LIST_LIMIT = 10;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const count = (value: unknown) => Math.max(0, Math.trunc(Number(value) || 0));

/**
 * BE-89 (TZ TEL-12): hafta tugadi, ba’zi operatorlarga haftalik baho kvotasi (≥ 5) bajarilmagan — har faol nazoratchi
 * va adminga panel xabari (SMS yo‘q) [taklif: qabul qiluvchilar]. Haftasiga bir marta: lead `call_review_quota_run`
 * belgisi, bu yerda `eventId` (`processOnce`) va `dedupeKey` (hafta + foydalanuvchi). Operator ismi identity dan; ism
 * olinmasa — `#ID` (xabar baribir yoziladi). Faol qabul qiluvchilar ro‘yxati olinmasa — xato (qayta urinish).
 */
@Controller()
export class CallReviewMessagesController {
  private readonly logger = new Logger(CallReviewMessagesController.name);

  constructor(
    private readonly notifications: NotificationService,
    private readonly templates: NotificationTemplateService,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  @EventPattern(LEAD_EVENTS.CALL_REVIEW_QUOTA_SHORTFALL)
  async onShortfall(
    @Payload() event: CallReviewQuotaShortfallEvent,
  ): Promise<void> {
    const weekStart = String(event?.weekStart ?? '');
    const weekEnd = String(event?.weekEnd ?? '');
    const required = count(event?.required);
    const operators = (Array.isArray(event?.operators) ? event.operators : [])
      .map((o) => ({
        operatorId: String(o?.operatorId ?? ''),
        reviews: count(o?.reviews),
      }))
      .filter((o) => isLeadBigintId(o.operatorId));
    if (
      !DATE.test(weekStart) ||
      !DATE.test(weekEnd) ||
      !required ||
      !operators.length
    ) {
      this.logger.warn(
        `${LEAD_EVENTS.CALL_REVIEW_QUOTA_SHORTFALL} tashlandi: hafta, kvota yoki operatorlar noto‘g‘ri (${String(event?.eventId)})`,
      );
      return;
    }
    const recipients = new Set<string>();
    for (const role of ['SUPERVISOR', 'ADMIN'])
      for (const user of await sendRpc<Array<{ id: string }>>(
        this.identity,
        { cmd: 'identity.user.active-by-role' },
        { role },
      ))
        recipients.add(String(user.id));
    if (!recipients.size) {
      this.logger.warn(
        `Baho kvotasi (${weekStart}): faol nazoratchi va admin yo‘q`,
      );
      return;
    }
    const names = await this.names(operators.map((o) => o.operatorId));
    const shown = operators
      .slice(0, LIST_LIMIT)
      .map(
        (o) =>
          `${names.get(o.operatorId) ?? `#${o.operatorId}`} (${o.reviews}/${required})`,
      )
      .join(', ');
    const more =
      operators.length > LIST_LIMIT
        ? ` va yana ${operators.length - LIST_LIMIT} ta`
        : '';
    const content = await this.templates.render('call_review_quota_weekly', {
      weekStart: dmyOf(weekStart) ?? weekStart,
      weekEnd: dmyOf(weekEnd) ?? weekEnd,
      count: operators.length,
      required,
      list: `${shown}${more}`,
    });
    await this.notifications.createForEvent(
      { consumer: CALL_REVIEW_QUOTA_CONSUMER, eventId: event.eventId },
      [...recipients].map((userId) => ({
        recipient: { userId, channels: [] },
        type: 'call_review_quota_weekly',
        ...content,
        data: {
          weekStart,
          weekEnd,
          required,
          operators,
          path: CALL_REVIEW_QUOTA_PATH,
        },
        dedupeKey: `call-review-quota:${weekStart}:user:${userId}`,
      })),
    );
  }

  /** Operator ismlari — ko‘rinish uchun; identity javob bermasa bo‘sh (xabar `#ID` bilan). */
  private async names(ids: string[]): Promise<Map<string, string>> {
    try {
      const rows = await sendRpc<UserNameRow[]>(
        this.identity,
        { cmd: IDENTITY_USER_NAMES },
        { ids },
      );
      return new Map(
        (rows ?? [])
          .filter((row) => row?.name)
          .map((row) => [String(row.id), String(row.name)]),
      );
    } catch (error) {
      this.logger.warn(
        `Baho kvotasi: operator ismlari olinmadi — #ID bilan (${(error as Error)?.message})`,
      );
      return new Map();
    }
  }
}
