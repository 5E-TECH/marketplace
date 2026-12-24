import { Controller, Inject, Logger } from '@nestjs/common';
import { ClientProxy, EventPattern, Payload } from '@nestjs/microservices';
import {
  lotReturnRequestPath,
  plainText,
  RmqClient,
  STALE_LOT_DAYS,
  STALE_LOTS_WEEKLY_EVENT,
  StaleLotsWeeklyEvent,
} from '@app/common';
import { EVENT_CONSUMERS, NotificationService } from './notification.service';
import { NotificationTemplateService } from './notification-template.service';
import { wholesalerContact } from './wholesaler-contact';
import { dmyOf } from './wholesaler-return-messages.controller';

const ID = /^[1-9]\d{0,18}$/;
const isId = (value: unknown): value is string => ID.test(String(value ?? ''));
/** Son — butun, manfiy emas (hodisa buzilgan bo‘lsa 0). */
const count = (value: unknown) => Math.max(0, Math.trunc(Number(value) || 0));

/** Xabar matnidagi partiyalar — shuncha, qolgani «va yana N ta» [taklif]. */
export const STALE_LOTS_TEXT_LINES = 5;

/** Kabinetdagi ro‘yxat (frontend havolasi). */
export const STALE_LOTS_LIST_PATH = '/wholesaler/stock/stale-lots';

/**
 * BE-98 (TZ 6.6 OMB-8): optovik kabinetiga haftalik «sotilmayotgan tovar» ro‘yxati (`inventory.lot.stale-weekly`).
 * Faqat kabinet (SMS yo‘q) [taklif]. Optovikka haftasiga bitta xabar: hodisa `eventId`
 * (`stale-lots:<optovik>:<hafta>`) bo‘yicha bir marta (`processOnce`) va `dedupeKey` optovik va hafta bo‘yicha. Qabul
 * qiluvchi — hodisadagi optovikning kabinet egasi (katalog): optovik faqat o‘z partiyalarini oladi. Egasi yo‘q yoki
 * optovik topilmadi (4xx) — xabar yo‘q (log); katalog ishlamasa — xato (qayta urinish, keyin DLQ).
 */
@Controller()
export class StaleLotsMessagesController {
  private readonly logger = new Logger(StaleLotsMessagesController.name);

  constructor(
    private readonly notifications: NotificationService,
    private readonly templates: NotificationTemplateService,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
  ) {}

  @EventPattern(STALE_LOTS_WEEKLY_EVENT)
  async onStaleLotsWeekly(
    @Payload() event: StaleLotsWeeklyEvent,
  ): Promise<void> {
    const lots = (Array.isArray(event?.lots) ? event.lots : []).filter((lot) =>
      isId(lot?.lotId),
    );
    const weekStart = dmyOf(event?.weekStart);
    if (!isId(event?.wholesalerId) || !weekStart || !lots.length) {
      this.logger.warn(
        `${STALE_LOTS_WEEKLY_EVENT} tashlandi: optovik, hafta yoki partiyalar noto‘g‘ri (${String(event?.eventId)})`,
      );
      return;
    }
    const wholesaler = await wholesalerContact(
      this.catalog,
      event.wholesalerId,
      this.logger,
    );
    const owner = wholesaler?.ownerUserId;
    if (!owner) {
      this.logger.warn(
        `Sotilmayotgan tovar: optovik ${event.wholesalerId} kabinet egasi yo‘q — xabar yuborilmadi`,
      );
      return;
    }
    const lotCount = Math.max(count(event.lotCount), lots.length);
    const staleDays = count(event.staleDays) || STALE_LOT_DAYS;
    await this.notifications.createForEvent(
      { consumer: EVENT_CONSUMERS.LOT_STALE_WEEKLY, eventId: event.eventId },
      [
        {
          recipient: { userId: owner, channels: [] },
          type: 'lot_stale_weekly',
          ...(await this.templates.render('lot_stale_weekly', {
            lotCount,
            quantity: count(event.quantity),
            staleDays,
            list: listText(lots, lotCount),
            weekStart,
          })),
          data: {
            weekStart: event.weekStart,
            staleDays,
            lotCount,
            quantity: count(event.quantity),
            listPath: STALE_LOTS_LIST_PATH,
            lots: lots.map((lot) => ({
              lotId: lot.lotId,
              lotNumber: lot.lotNumber ?? null,
              productId: isId(lot.productId) ? String(lot.productId) : null,
              onHand: count(lot.onHand),
              daysWithoutSale: count(lot.daysWithoutSale),
              lastSaleOn: lot.lastSaleOn ?? null,
              returnRequest: {
                label: 'Qaytarib olishni so‘rash',
                method: 'POST',
                path: lotReturnRequestPath(lot.lotId),
              },
            })),
          },
          dedupeKey: `stale-lots:${event.wholesalerId}:${event.weekStart}:user:${owner}`,
        },
      ],
    );
  }
}

/** «Termos 1 l» (PS-000120, 40 dona, 121 kun); …; va yana 3 ta — birinchi `STALE_LOTS_TEXT_LINES` partiya. */
function listText(lots: StaleLotsWeeklyEvent['lots'], lotCount: number) {
  const shown = lots.slice(0, STALE_LOTS_TEXT_LINES).map((lot) => {
    const name = plainText(String(lot.productName ?? ''), 80) || 'Tovar';
    const number =
      plainText(String(lot.lotNumber ?? ''), 30) || `#${lot.lotId}`;
    return `«${name}» (${number}, ${count(lot.onHand)} dona, ${count(lot.daysWithoutSale)} kun)`;
  });
  const more = lotCount - shown.length;
  return more > 0 ? `${shown.join('; ')} va yana ${more} ta` : shown.join('; ');
}
