import { Controller, Inject, Logger } from '@nestjs/common';
import { ClientProxy, EventPattern, Payload } from '@nestjs/microservices';
import {
  LOT_RETURN_REJECTED_EVENT,
  LOT_RETURN_SCHEDULED_EVENT,
  LotReturnRejectedEvent,
  LotReturnScheduledEvent,
  plainText,
  RmqClient,
  WHOLESALER_RETURN_ACT_CANCELLED_EVENT,
  WHOLESALER_RETURN_ACT_HANDED_EVENT,
  WHOLESALER_RETURN_ACT_READY_EVENT,
  WholesalerReturnActCancelledEvent,
  WholesalerReturnActHandedEvent,
  WholesalerReturnActReadyEvent,
} from '@app/common';
import { NotificationService } from './notification.service';
import { wholesalerContact } from './wholesaler-contact';

/** Son — butun, manfiy emas (hodisa buzilgan bo‘lsa 0). */
const count = (value: unknown) => Math.max(0, Math.trunc(Number(value) || 0));

/** `2026-12-20` → `20.12.2026`; boshqa ko‘rinish — null. */
export function dmyOf(value: unknown): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ''));
  return match ? `${match[3]}.${match[2]}.${match[1]}` : null;
}

/** Akt tarkibi: «8 dona (brak 3, qaytarib olish 5)» — bo‘sh qismlar yozilmaydi. */
function actTotals(event: {
  totalQuantity?: unknown;
  defectQuantity?: unknown;
  lotReturnQuantity?: unknown;
}): string {
  const parts = [
    count(event.defectQuantity) ? `brak ${count(event.defectQuantity)}` : '',
    count(event.lotReturnQuantity)
      ? `qaytarib olish ${count(event.lotReturnQuantity)}`
      : '',
  ].filter(Boolean);
  const total = `${count(event.totalQuantity)} dona`;
  return parts.length ? `${total} (${parts.join(', ')})` : total;
}

/** So‘rov hodisasidagi tovar: «Vitamin D3 (VIT-D3-60), partiya PS-000101, 5 dona». */
function requestLine(event: {
  productName?: unknown;
  sku?: unknown;
  lotNumber?: unknown;
  quantity?: unknown;
}): string {
  const name = plainText(String(event.productName ?? ''), 120) || 'Tovar';
  const sku = plainText(String(event.sku ?? ''), 60);
  const lot = plainText(String(event.lotNumber ?? ''), 30);
  return `${name}${sku ? ` (${sku})` : ''}${lot ? `, partiya ${lot}` : ''}, ${count(event.quantity)} dona`;
}

/** Kabinet xabari matnlari [taklif] — xodim ismi, vakil va ishonchnoma kirmaydi (hodisada yo‘q). */
export const wholesalerReturnTexts = {
  scheduled(event: LotReturnScheduledEvent) {
    const day = dmyOf(event.pickupDate) ?? String(event.pickupDate ?? '');
    return {
      title: event.rescheduled
        ? 'Olib ketish kuni o‘zgardi'
        : 'Olib ketish kuni belgilandi',
      body: `${requestLine(event)} — olib ketish kuni ${day} (${event.number}). Vakilingiz ishonchnoma bilan omborga kelsin.`,
    };
  },
  rejected(event: LotReturnRejectedEvent) {
    const reason = plainText(String(event.reason ?? ''), 500);
    return {
      title: 'Qaytarib olish so‘rovi rad etildi',
      body: `${requestLine(event)} — so‘rov ${event.number} rad etildi, partiya sotuvda qoladi.${reason ? ` Sabab: ${reason}` : ''}`,
    };
  },
  ready(event: WholesalerReturnActReadyEvent) {
    const day = dmyOf(event.pickupDate);
    return {
      title: 'Topshirish akti tayyor',
      body: `${event.number}: ${actTotals(event)} topshirishga tayyor${day ? `, olib ketish kuni ${day}` : ''}. Vakilingiz ishonchnoma bilan omborga kelsin — akt kabinetda (Qoldiq → Brak).`,
    };
  },
  handed(event: WholesalerReturnActHandedEvent) {
    return {
      title: 'Tovar optovikka topshirildi',
      body: `${event.number}: ${actTotals(event)} vakilingizga topshirildi. Akt kabinetda (Qoldiq → Harakatlar).`,
    };
  },
  cancelled(event: WholesalerReturnActCancelledEvent) {
    return {
      title: 'Topshirish akti bekor qilindi',
      body: `${event.number} bekor qilindi — tovar omborda qoladi, yangi akt tuzilganda xabar beramiz.`,
    };
  },
};

/**
 * BE-57 (OMB-6): optovikka topshirish — optovik kabineti egasiga xabar (faqat kabinet, SMS yo‘q) [taklif]: qaytarib
 * olish so‘roviga kun belgilandi yoki rad etildi (sabab bilan), OT-akt tayyor, topshirildi, bekor qilindi. Egasi yo‘q
 * yoki optovik topilmadi (4xx) — xabar yo‘q (log); katalog ishlamasa — xato (hodisa DLQ ga). Bir hodisaga bitta xabar
 * (`dedupeKey`).
 */
@Controller()
export class WholesalerReturnMessagesController {
  private readonly logger = new Logger(WholesalerReturnMessagesController.name);

  constructor(
    private readonly notifications: NotificationService,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
  ) {}

  @EventPattern(LOT_RETURN_SCHEDULED_EVENT)
  async onLotReturnScheduled(
    @Payload() event: LotReturnScheduledEvent,
  ): Promise<void> {
    if (!event?.requestId || !event.wholesalerId || !dmyOf(event.pickupDate))
      return;
    const requestId = String(event.requestId);
    await this.toOwner(event.wholesalerId, event.number, (owner) => ({
      type: 'lot_return_scheduled',
      ...wholesalerReturnTexts.scheduled(event),
      data: {
        requestId,
        number: event.number,
        lotId: String(event.lotId ?? ''),
        pickupDate: event.pickupDate,
      },
      dedupeKey: `lot-return-request:${requestId}:scheduled:${event.pickupDate}:user:${owner}`,
    }));
  }

  @EventPattern(LOT_RETURN_REJECTED_EVENT)
  async onLotReturnRejected(
    @Payload() event: LotReturnRejectedEvent,
  ): Promise<void> {
    if (!event?.requestId || !event.wholesalerId) return;
    const requestId = String(event.requestId);
    await this.toOwner(event.wholesalerId, event.number, (owner) => ({
      type: 'lot_return_rejected',
      ...wholesalerReturnTexts.rejected(event),
      data: {
        requestId,
        number: event.number,
        lotId: String(event.lotId ?? ''),
      },
      dedupeKey: `lot-return-request:${requestId}:rejected:user:${owner}`,
    }));
  }

  @EventPattern(WHOLESALER_RETURN_ACT_READY_EVENT)
  async onActReady(
    @Payload() event: WholesalerReturnActReadyEvent,
  ): Promise<void> {
    if (!event?.actId || !event.wholesalerId) return;
    const actId = String(event.actId);
    await this.toOwner(event.wholesalerId, event.number, (owner) => ({
      type: 'wholesaler_return_ready',
      ...wholesalerReturnTexts.ready(event),
      data: { actId: event.number, pickupDate: event.pickupDate ?? null },
      dedupeKey: `wholesaler-return:${actId}:ready:user:${owner}`,
    }));
  }

  @EventPattern(WHOLESALER_RETURN_ACT_HANDED_EVENT)
  async onActHanded(
    @Payload() event: WholesalerReturnActHandedEvent,
  ): Promise<void> {
    if (!event?.actId || !event.wholesalerId) return;
    const actId = String(event.actId);
    await this.toOwner(event.wholesalerId, event.number, (owner) => ({
      type: 'wholesaler_return_handed',
      ...wholesalerReturnTexts.handed(event),
      data: { actId: event.number },
      dedupeKey: `wholesaler-return:${actId}:handed:user:${owner}`,
    }));
  }

  @EventPattern(WHOLESALER_RETURN_ACT_CANCELLED_EVENT)
  async onActCancelled(
    @Payload() event: WholesalerReturnActCancelledEvent,
  ): Promise<void> {
    if (!event?.actId || !event.wholesalerId) return;
    const actId = String(event.actId);
    await this.toOwner(event.wholesalerId, event.number, (owner) => ({
      type: 'wholesaler_return_cancelled',
      ...wholesalerReturnTexts.cancelled(event),
      data: { actId: event.number },
      dedupeKey: `wholesaler-return:${actId}:cancelled:user:${owner}`,
    }));
  }

  /** Optovik kabineti egasiga bitta kabinet xabari; egasi yo‘q — log. */
  private async toOwner(
    wholesalerId: string,
    number: string,
    message: (owner: string) => {
      type: string;
      title: string;
      body: string;
      data: Record<string, unknown>;
      dedupeKey: string;
    },
  ): Promise<void> {
    const wholesaler = await wholesalerContact(
      this.catalog,
      String(wholesalerId),
      this.logger,
    );
    const owner = wholesaler?.ownerUserId ?? null;
    if (!owner) {
      this.logger.warn(
        `${number}: optovik ${wholesalerId} kabinet egasi yo‘q — xabar yuborilmadi`,
      );
      return;
    }
    await this.notifications.create({
      recipient: { userId: owner, channels: [] },
      ...message(owner),
    });
  }
}
