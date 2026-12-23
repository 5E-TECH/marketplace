import {
  Controller,
  Inject,
  Logger,
  Optional,
  UseFilters,
} from '@nestjs/common';
import {
  ClientProxy,
  EventPattern,
  MessagePattern,
  Payload,
} from '@nestjs/microservices';
import {
  LeadOrderStatus,
  ORDER_EVENTS,
  ORDER_SMS_RPC,
  OrderSmsDto,
  OrderStatusChangedEvent,
  RmqClient,
  RpcHttpExceptionFilter,
  sendRpc,
  WITHDRAWAL_FAILED_EVENT,
  WITHDRAWAL_PAID_EVENT,
  WithdrawalFailedEvent,
} from '@app/common';
import { NotificationChannel } from './entities/notification-delivery.entity';
import { EVENT_CONSUMERS, NotificationService } from './notification.service';
import { OrderStatusLinkService } from './order-status-link.service';
import { OrderSmsJournalService } from './order-sms-journal.service';
import {
  CUSTOMER_SMS_STATUSES,
  customerSmsText,
  SELLER_MESSAGES,
  sellerMessageBody,
  withdrawalFailedText,
  WithdrawalPaidEvent,
  withdrawalPaidText,
} from './order-sms';

export { WITHDRAWAL_PAID_EVENT };

/**
 * BE-24 (BUY-6, TZ 6.12): mijozga buyurtma SMS lari (tasdiqlandi, yo‘lga chiqdi + trek, yetkazildi) va sotuvchiga
 * «pul o‘tkazildi». Yetkazish va qayta urinish — `NotificationService` (provayder javob bermasa 24 soatgacha).
 * Bir hodisaga bir SMS (`dedupeKey`). Hamma SMS bitta adapter orqali (`SmsAdapter`, provayder — `SMS_PROVIDER`, BE-71).
 */
@Controller()
export class OrderSmsController {
  private readonly logger = new Logger(OrderSmsController.name);

  constructor(
    private readonly notifications: NotificationService,
    private readonly journal: OrderSmsJournalService,
    @Inject(RmqClient.INTEGRATION) private readonly integration: ClientProxy,
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
    @Optional() private readonly statusLink?: OrderStatusLinkService, // BE-137
  ) {}

  @EventPattern(ORDER_EVENTS.STATUS_CHANGED)
  async onOrderStatus(
    @Payload() event: OrderStatusChangedEvent,
  ): Promise<void> {
    if (!event?.orderId) return;
    // mijoz SMS i (MVP) birinchi — sotuvchi xabari yozilmasa ham SMS ketgan bo‘ladi; qayta ishlashda dedupeKey ushlaydi
    await this.customerSms(event);
    await this.sellerMessage(event);
  }

  private async customerSms(event: OrderStatusChangedEvent): Promise<void> {
    if (!CUSTOMER_SMS_STATUSES.has(event.status)) return;
    const phone = event.recipient?.phone;
    if (!phone) return;
    const text = customerSmsText(event, await this.districtName(event));
    if (!text) return;
    // «Yo‘lda» SMS i trek raqami bilan — trek bo‘lmasa yuborilmaydi (dizayn: «trek kelmaguncha SMS yo‘q»)
    if (
      event.status === LeadOrderStatus.IN_TRANSIT &&
      !event.parcel?.shipmentId
    ) {
      this.logger.warn(
        `Buyurtma ${event.orderNumber}: «Yo‘lda» SMS i — trek raqami yo‘q, yuborilmadi`,
      );
      return;
    }
    await this.notifications.create({
      recipient: { userId: null, phone, channels: [NotificationChannel.SMS] },
      ...text,
      body: this.statusLink?.append(text.body, event) ?? text.body,
      data: {
        orderId: event.orderId,
        orderNumber: event.orderNumber,
        status: event.status,
      },
      dedupeKey: `order:${event.orderId}:${event.status}`,
    });
  }

  /** BE-25 (FE-26): buyurtma kartasidagi SMS jurnali. */
  @UseFilters(RpcHttpExceptionFilter)
  @MessagePattern({ cmd: ORDER_SMS_RPC.LIST })
  list(@Payload() data: { orderId: string }): Promise<OrderSmsDto[]> {
    return this.journal.list(data?.orderId);
  }

  /** BE-25 (FE-26): mijozga SMS ni qo‘lda qayta yuborish (rol va audit — gateway). */
  @UseFilters(RpcHttpExceptionFilter)
  @MessagePattern({ cmd: ORDER_SMS_RPC.RESEND })
  resend(
    @Payload() data: { orderId: string; template: string; actorId: string },
  ): Promise<OrderSmsDto> {
    return this.journal.resend(data);
  }

  @EventPattern(WITHDRAWAL_PAID_EVENT)
  async onWithdrawalPaid(@Payload() event: WithdrawalPaidEvent): Promise<void> {
    if (!event?.withdrawalId || !event.affiliateId) return;
    const user = await this.seller(String(event.affiliateId));
    if (!user) return;
    // SMS va kabinet xabari (xabar-pul: «natijani SMS va kabinet xabari bilan oladi»); BE-68: eventId bo‘yicha bir
    // marta (finance outboxi «kamida bir marta» yuboradi), `dedupeKey` — so‘rovga bitta
    await this.notifications.createForEvent(
      { consumer: EVENT_CONSUMERS.WITHDRAWAL_PAID, eventId: event.eventId },
      [
        {
          recipient: {
            userId: String(event.affiliateId),
            phone: user.phone ?? null,
            channels: [NotificationChannel.SMS],
          },
          type: 'withdrawal_paid',
          title: 'Pul o‘tkazildi',
          body: withdrawalPaidText(event),
          data: { withdrawalId: event.withdrawalId },
          dedupeKey: `withdrawal:${event.withdrawalId}:PAID`,
        },
      ],
    );
  }

  /** BE-32: kartaga o‘tmadi (provayder rad etdi yoki moliya «o‘tmadi» deb yopdi) — sotuvchiga SMS va kabinet. */
  @EventPattern(WITHDRAWAL_FAILED_EVENT)
  async onWithdrawalFailed(
    @Payload() event: WithdrawalFailedEvent,
  ): Promise<void> {
    if (!event?.withdrawalId || !event.affiliateId) return;
    const user = await this.seller(String(event.affiliateId));
    if (!user) return;
    // BE-68 (TC3): bir hodisa ikki marta kelsa ham bitta SMS — eventId (`processOnce`) va `dedupeKey`
    await this.notifications.createForEvent(
      {
        consumer: EVENT_CONSUMERS.WITHDRAWAL_FAILED_SELLER,
        eventId: event.eventId,
      },
      [
        {
          recipient: {
            userId: String(event.affiliateId),
            phone: user.phone ?? null,
            channels: [NotificationChannel.SMS],
          },
          type: 'withdrawal_failed',
          title: 'Pul kartaga o‘tmadi',
          body: withdrawalFailedText(event),
          data: { withdrawalId: event.withdrawalId },
          dedupeKey: `withdrawal:${event.withdrawalId}:FAILED`,
        },
      ],
    );
  }

  /**
   * BE-47 TC1: sotuvchiga kabinet xabari — faqat shu buyurtmaning sotuvchisiga (saytdan buyurtmada sotuvchi yo‘q).
   * Bir hodisaga bitta xabar (`dedupeKey`, TC6).
   */
  private async sellerMessage(event: OrderStatusChangedEvent): Promise<void> {
    const kind = SELLER_MESSAGES[event.status];
    if (!kind || !event.affiliateId) return;
    await this.notifications.create({
      recipient: { userId: String(event.affiliateId), channels: [] },
      type: kind.type,
      title: kind.title,
      body: sellerMessageBody(event),
      data: {
        orderId: event.orderId,
        orderNumber: event.orderNumber,
        status: event.status,
      },
      dedupeKey: `seller:order:${event.orderId}:${event.status}`,
    });
  }

  /** Tuman nomi Elchi geo keshidan («Qo‘qon shahri»); olinmasa — joysiz matn. */
  private async districtName(
    event: OrderStatusChangedEvent,
  ): Promise<string | null> {
    const r = event.recipient;
    if (!r?.regionSoato || !r?.districtSoato) return null;
    try {
      const res = await sendRpc<{ ok: boolean; districtName?: string }>(
        this.integration,
        { cmd: 'integration.geo.resolve-address' },
        { regionSoato: r.regionSoato, districtSoato: r.districtSoato },
      );
      return res?.ok && res.districtName ? res.districtName : null;
    } catch {
      return null;
    }
  }

  /** Sotuvchi (telefon uchun). Foydalanuvchi yo‘q (4xx) — null, xabar tashlanadi; identity ishlamasa — xato (DLQ, keyin qayta). */
  private seller(
    affiliateId: string,
  ): Promise<{ id: string; phone?: string | null } | null> {
    return sendRpc<{ id: string; phone?: string | null }>(
      this.identity,
      { cmd: 'identity.user.admin-get' },
      { userId: affiliateId },
    ).catch((error: { status?: number; message?: string }) => {
      // foydalanuvchi yo‘q (4xx) — xabar tashlanadi; identity ishlamasa — xato qaytadi (DLQ, keyin qayta)
      const status = Number(error?.status ?? 0);
      if (status >= 400 && status < 500) {
        this.logger.warn(
          `Sotuvchi topilmadi (${affiliateId}): ${error?.message}`,
        );
        return null;
      }
      throw error;
    });
  }
}
