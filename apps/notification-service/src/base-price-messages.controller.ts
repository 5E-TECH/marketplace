import { Controller, Inject, Logger } from '@nestjs/common';
import { ClientProxy, EventPattern, Payload } from '@nestjs/microservices';
import {
  BASE_PRICE_REVIEWED_EVENT,
  BasePriceRequestStatus,
  BasePriceReviewedEvent,
  LEAD_OFFER_AFFILIATES_RPC,
  plainText,
  RmqClient,
  sendRpc,
} from '@app/common';
import { EVENT_CONSUMERS, NotificationService } from './notification.service';

const ID = /^[1-9]\d{0,18}$/;
const isId = (value: unknown): value is string => ID.test(String(value ?? ''));
const isMoney = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const money = (n: number) =>
  String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

/** Optovikka qaror matni [taklif]: tasdiqda yangi narx faqat yangi buyurtmalarga; radda sabab. */
export function basePriceReviewedText(
  event: Pick<
    BasePriceReviewedEvent,
    'decision' | 'currentBasePrice' | 'newBasePrice' | 'note'
  > & { productName: string },
): { title: string; body: string } {
  const name = event.productName;
  if (event.decision === BasePriceRequestStatus.APPROVED)
    return {
      title: 'Bazaviy narx o‘zgardi',
      body: `«${name}»: bazaviy narx ${money(event.currentBasePrice)} → ${money(event.newBasePrice)} so‘m. Yangi narx yangi buyurtmalarga qo‘llanadi, avvalgi buyurtmalar eski narxda qoladi.`,
    };
  const note = typeof event.note === 'string' ? plainText(event.note, 500) : '';
  return {
    title: 'Bazaviy narx so‘rovi rad etildi',
    body:
      `«${name}»: bazaviy narxni ${money(event.newBasePrice)} so‘mga o‘zgartirish so‘rovi rad etildi — ` +
      `${money(event.currentBasePrice)} so‘m amal qiladi.${note ? ` Sabab: ${note}` : ''}`,
  };
}

/** Sotuvchiga «narx o‘zgardi» [taklif]: sahifa narxi tasdiqlangandan past bo‘lsa, sahifa yangi narxdan ko‘rsatadi (BE-11). */
export function offerPriceChangedText(
  productName: string,
  previous: number,
  next: number,
): { title: string; body: string } {
  return {
    title: 'Offer narxi o‘zgardi',
    body: `«${productName}»: mijoz narxi ${money(previous)} → ${money(next)} so‘m (yangi buyurtmalarga). Sahifangizdagi narx yangi narxdan past bo‘lsa, sahifa endi ${money(next)} so‘mdan ko‘rsatadi — narxingizni tekshiring.`,
  };
}

/**
 * BE-100 (TZ 6.9 OPT-6, 6.12): bazaviy narx so‘rovi qarori (`catalog.base-price.reviewed`, catalog outboxi). Faqat
 * kabinet (SMS yo‘q) [taklif]:
 * - optovikka (kabinet egasi hodisada) — tasdiq yoki rad, sabab bilan;
 * - tasdiqda mijoz narxi (tasdiqlangan narx) o‘zgargan bo‘lsa — shu mahsulotda sahifasi bor sotuvchilarga «Offer narxi
 *   o‘zgardi» (BE-47 «qoldiq tugadi» kabi, lead-service dan).
 * BE-68: har guruh o‘z iste’molchi nomi bilan `eventId` bo‘yicha bir marta (`processOnce`) va `dedupeKey` so‘rov va
 * foydalanuvchi bo‘yicha. lead-service javob bermasa — xato (qayta urinish, keyin DLQ); optovik xabari takrorlanmaydi.
 */
@Controller()
export class BasePriceMessagesController {
  private readonly logger = new Logger(BasePriceMessagesController.name);

  constructor(
    private readonly notifications: NotificationService,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
  ) {}

  @EventPattern(BASE_PRICE_REVIEWED_EVENT)
  async onReviewed(@Payload() event: BasePriceReviewedEvent): Promise<void> {
    const approved = event?.decision === BasePriceRequestStatus.APPROVED;
    if (
      !isId(event?.requestId) ||
      !isId(event.productId) ||
      !(approved || event.decision === BasePriceRequestStatus.REJECTED) ||
      !isMoney(event.currentBasePrice) ||
      !isMoney(event.newBasePrice)
    ) {
      this.logger.warn(
        `${BASE_PRICE_REVIEWED_EVENT} tashlandi: maydonlar noto‘g‘ri (${String(event?.eventId)})`,
      );
      return;
    }
    const requestId = String(event.requestId);
    const productId = String(event.productId);
    const productName =
      plainText(String(event.productName ?? ''), 120) || `#${productId}`;

    if (isId(event.ownerUserId)) {
      const owner = String(event.ownerUserId);
      await this.notifications.createForEvent(
        {
          consumer: EVENT_CONSUMERS.BASE_PRICE_WHOLESALER,
          eventId: event.eventId,
        },
        [
          {
            recipient: { userId: owner, channels: [] },
            type: approved ? 'base_price_approved' : 'base_price_rejected',
            ...basePriceReviewedText({ ...event, productName }),
            data: { requestId, productId, decision: event.decision },
            dedupeKey: `base-price-request:${requestId}:user:${owner}`,
          },
        ],
      );
    } else
      this.logger.warn(
        `Bazaviy narx so‘rovi ${requestId}: optovik ${String(event.wholesalerId)} kabinet egasisiz — xabar yo‘q`,
      );

    // sotuvchilar — faqat mijoz narxi o‘zgargan tasdiqda (avval narx bo‘lmagan offerda sahifa ham bo‘lmaydi)
    const previous = event.previousApprovedPrice;
    const next = event.approvedPrice;
    if (!approved || !isMoney(previous) || !isMoney(next) || previous === next)
      return;
    const affiliates = await sendRpc<string[]>(
      this.lead,
      { cmd: LEAD_OFFER_AFFILIATES_RPC },
      { productId },
    );
    const recipients = [...new Set((affiliates ?? []).map(String))].filter(
      isId,
    );
    if (!recipients.length) return;
    const content = offerPriceChangedText(productName, previous, next);
    await this.notifications.createForEvent(
      { consumer: EVENT_CONSUMERS.BASE_PRICE_SELLERS, eventId: event.eventId },
      recipients.map((userId) => ({
        recipient: { userId, channels: [] },
        type: 'offer_price_changed',
        ...content,
        data: { productId, previousPrice: previous, price: next },
        dedupeKey: `base-price-request:${requestId}:seller:${userId}`,
      })),
    );
  }
}
