import { Controller, Inject, Logger } from '@nestjs/common';
import { ClientProxy, EventPattern, Payload } from '@nestjs/microservices';
import {
  LOT_BLOCKED_EVENT,
  LOT_EXPIRY_WARNING_EVENT,
  LotBlockedEvent,
  LotExpiryWarningEvent,
  lotReturnRequestPath,
  plainText,
  RmqClient,
} from '@app/common';
import { EVENT_CONSUMERS, NotificationService } from './notification.service';
import { NotificationTemplateService } from './notification-template.service';
import { wholesalerContact } from './wholesaler-contact';
import { dmyOf } from './wholesaler-return-messages.controller';

const ID = /^[1-9]\d{0,18}$/;
const isId = (value: unknown): value is string => ID.test(String(value ?? ''));
/** Son — butun, manfiy emas (hodisa buzilgan bo‘lsa 0). */
const count = (value: unknown) => Math.max(0, Math.trunc(Number(value) || 0));

/** Xabardagi partiya — ikki hodisa uchun umumiy ko‘rinish. */
interface LotView {
  /** Kabinet partiyasi — postavka qatori ID si. */
  lotId: string;
  /** Ombor partiyasi (`stock_lot`). */
  stockLotId: string;
  lotNumber?: unknown;
  productId?: unknown;
  productName?: unknown;
  sku?: unknown;
  batch?: unknown;
  expiryDate?: unknown;
  sellableUntil?: unknown;
  quantity?: unknown;
}

/** Shablon qiymatlari [taklif]: sanalar KK.OO.YYYY, seriya bo‘lsa «, seriya …». */
function lotValues(lot: LotView): Record<string, string | number> {
  const batch = plainText(String(lot.batch ?? ''), 64);
  return {
    productName: plainText(String(lot.productName ?? ''), 120) || 'Tovar',
    sku: plainText(String(lot.sku ?? ''), 60),
    lotNumber: plainText(String(lot.lotNumber ?? ''), 30) || `#${lot.lotId}`,
    batch: batch ? `, seriya ${batch}` : '',
    expiryDate: dmyOf(lot.expiryDate) ?? String(lot.expiryDate ?? ''),
    sellableUntil: dmyOf(lot.sellableUntil) ?? String(lot.sellableUntil ?? ''),
    quantity: count(lot.quantity),
  };
}

/** Xabar `data` si: partiya va «Qaytarib olishni so‘rash» havolasi (BE-25/BE-57 yo‘li, kabinet partiyasi bo‘yicha). */
function lotData(lot: LotView): Record<string, unknown> {
  return {
    lotId: lot.lotId,
    stockLotId: lot.stockLotId,
    lotNumber: lot.lotNumber ?? null,
    productId: isId(lot.productId) ? String(lot.productId) : null,
    expiryDate: lot.expiryDate ?? null,
    sellableUntil: lot.sellableUntil ?? null,
    quantity: count(lot.quantity),
    returnRequest: {
      label: 'Qaytarib olishni so‘rash',
      method: 'POST',
      path: lotReturnRequestPath(lot.lotId),
    },
  };
}

/**
 * BE-58 (TZ 6.6 OMB-3 «optovik va adminga xabar», 6.12): partiya egasi optovik kabinetiga — partiya sotuvdan chiqdi
 * (`inventory.lot.blocked`; admin xabari — `NotificationEventsController.lotBlocked`, o‘z belgisi bilan) va sotuvdan
 * chiqishiga 14 kun qoldi (`inventory.lot.expiry-warning`). Faqat kabinet (SMS yo‘q) [taklif]; har partiyaga bitta
 * xabar: hodisa `eventId` bo‘yicha bir marta (`processOnce`) va `dedupeKey` partiya bo‘yicha (boshqa `eventId` bilan
 * qayta yuborilsa ham). Optovik faqat o‘z partiyalarini oladi: qabul qiluvchi — hodisadagi partiya optovigining kabinet
 * egasi (katalog). Egasi yo‘q yoki optovik topilmadi (4xx) — xabar yo‘q (log); katalog ishlamasa — xato (qayta urinish,
 * keyin DLQ).
 */
@Controller()
export class LotExpiryMessagesController {
  private readonly logger = new Logger(LotExpiryMessagesController.name);

  constructor(
    private readonly notifications: NotificationService,
    private readonly templates: NotificationTemplateService,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
  ) {}

  @EventPattern(LOT_BLOCKED_EVENT)
  async onLotBlocked(@Payload() event: LotBlockedEvent): Promise<void> {
    const byWholesaler = new Map<string, LotView[]>();
    for (const lot of Array.isArray(event?.lots) ? event.lots : []) {
      // BE-58 gacha yuborilgan hodisada optovik yo‘q — faqat admin xabari
      if (!isId(lot?.wholesalerId) || !isId(lot.wholesalerLotId)) continue;
      if (!isId(lot.lotId)) continue;
      const own = byWholesaler.get(lot.wholesalerId) ?? [];
      own.push({ ...lot, lotId: lot.wholesalerLotId, stockLotId: lot.lotId });
      byWholesaler.set(lot.wholesalerId, own);
    }
    const inputs: Parameters<NotificationService['createForEvent']>[1] = [];
    for (const [wholesalerId, lots] of byWholesaler) {
      const owner = await this.owner(wholesalerId, 'Partiya sotuvdan chiqdi');
      if (!owner) continue;
      for (const lot of lots)
        inputs.push({
          recipient: { userId: owner, channels: [] },
          type: 'lot_blocked_wholesaler',
          ...(await this.templates.render(
            'lot_blocked_wholesaler',
            lotValues(lot),
          )),
          data: lotData(lot),
          dedupeKey: `lot:${lot.stockLotId}:blocked:user:${owner}`,
        });
    }
    if (!inputs.length) return;
    await this.notifications.createForEvent(
      {
        consumer: EVENT_CONSUMERS.LOT_BLOCKED_WHOLESALER,
        eventId: event.eventId,
      },
      inputs,
    );
  }

  @EventPattern(LOT_EXPIRY_WARNING_EVENT)
  async onLotExpiryWarning(
    @Payload() event: LotExpiryWarningEvent,
  ): Promise<void> {
    if (
      !isId(event?.wholesalerId) ||
      !isId(event.lotId) ||
      !isId(event.stockLotId)
    ) {
      this.logger.warn(
        `${LOT_EXPIRY_WARNING_EVENT} tashlandi: optovik yoki partiya noto‘g‘ri (${String(event?.eventId)})`,
      );
      return;
    }
    const owner = await this.owner(
      event.wholesalerId,
      'Partiya sotuvdan chiqishi yaqin',
    );
    if (!owner) return;
    await this.notifications.createForEvent(
      { consumer: EVENT_CONSUMERS.LOT_EXPIRY_WARNING, eventId: event.eventId },
      [
        {
          recipient: { userId: owner, channels: [] },
          type: 'lot_expiry_warning',
          ...(await this.templates.render('lot_expiry_warning', {
            ...lotValues(event),
            daysLeft: count(event.daysLeft),
          })),
          data: { ...lotData(event), daysLeft: count(event.daysLeft) },
          dedupeKey: `lot:${event.stockLotId}:expiry-warning:user:${owner}`,
        },
      ],
    );
  }

  /** Optovik kabineti egasi (katalog); yo‘q — null (log). */
  private async owner(
    wholesalerId: string,
    what: string,
  ): Promise<string | null> {
    const wholesaler = await wholesalerContact(
      this.catalog,
      wholesalerId,
      this.logger,
    );
    if (!wholesaler?.ownerUserId) {
      this.logger.warn(
        `${what}: optovik ${wholesalerId} kabinet egasi yo‘q — xabar yuborilmadi`,
      );
      return null;
    }
    return wholesaler.ownerUserId;
  }
}
