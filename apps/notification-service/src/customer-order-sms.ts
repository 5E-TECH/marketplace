import { LeadOrderStatus, OrderStatusChangedEvent } from '@app/common';

/**
 * BE-126 (TZ 6.5 BUY-3, BUY-6; MOL-4): mijozga qolgan buyurtma SMS lari — «Bekor qilindi» va «Qaytarish qabul
 * qilindi». BE-24 yo‘li (`order-sms.ts` → `OrderSmsController.customerSms`): bitta holat — bitta SMS
 * (`dedupeKey = order:<buyurtma>:<holat>`), SMS jurnali va qayta yuborish (BE-25) shu turlarni ham ko‘radi.
 * Matnlar [taklif] — `docs/BE-126-MIJOZ-SMS.md`. «Olish punktida» — Elchi’da bunday holat yo‘q (hujjatda ochiq).
 */

const BRAND = 'Elchi Market';

/** BE-126 holatlari — `CUSTOMER_SMS_STATUSES` ga qo‘shiladi. */
export const CUSTOMER_SMS_STATUSES_BE126: readonly LeadOrderStatus[] = [
  LeadOrderStatus.CANCELLED,
  LeadOrderStatus.RETURN_REQUESTED,
];

/**
 * Bekor qilingan buyurtma — faqat tasdiqlangandan keyin (BUY-3): lid buyurtmasi CONFIRMED dan boshlanadi, bekor
 * qilish faqat CONFIRMED/PICKING/PACKED dan (`LEAD_ORDER_CANCELLABLE`) — oldingi holati yo‘q hodisa SMS bermaydi.
 */
function cancelledAfterConfirm(event: OrderStatusChangedEvent): boolean {
  return event.previousStatus != null;
}

/** «Simsiz quloqchinlar» / «… va Elektr choynak» / «… va yana N ta tovar». */
function goods(event: OrderStatusChangedEvent): string {
  const names = (event.items ?? []).map((i) => i.name.trim()).filter(Boolean);
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} va ${names[1]}`;
  return `${names[0]} va yana ${names.length - 1} ta tovar`;
}

export function be126SmsText(
  event: OrderStatusChangedEvent,
): { type: string; title: string; body: string } | null {
  const order = event.orderNumber;
  const what = goods(event);
  const tail = what ? ` (${what})` : '';
  switch (event.status) {
    case LeadOrderStatus.CANCELLED:
      if (!cancelledAfterConfirm(event)) return null;
      return {
        type: 'order_cancelled',
        title: 'Buyurtma bekor qilindi',
        body: `${BRAND}: ${order} buyurtmangiz bekor qilindi${tail}. Siz hech narsa to‘lamaysiz.`,
      };
    case LeadOrderStatus.RETURN_REQUESTED:
      return {
        type: 'order_return_requested',
        title: 'Qaytarish so‘rovi qabul qilindi',
        body: `${BRAND}: ${order} buyurtma bo‘yicha qaytarish so‘rovingiz qabul qilindi${tail}. Ko‘rib chiqib, siz bilan bog‘lanamiz.`,
      };
    default:
      return null;
  }
}
