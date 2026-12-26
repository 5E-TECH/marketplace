import type { EntityManager } from 'typeorm';
import type { OrderStatusChangedEvent } from '@app/common';
import type { SplitLine } from './split';

/**
 * BE-110 (SAYT-5): yetkazildi jurnali takroriy xarid bo‘lsa — belgi (`finance.repeat_purchase_share`). Pul yozuvi
 * `splitDelivered` da (AFFILIATE / AFFILIATE_FEE, HOLD); bu yerda faqat statistika uchun qaysi jurnal ekanligi va
 * ulush yig‘indisi. Oddiy buyurtmada hech narsa yozilmaydi.
 */
export async function recordRepeatShare(
  manager: EntityManager,
  event: OrderStatusChangedEvent,
  journalId: string,
  lines: SplitLine[],
): Promise<void> {
  const repeat = event.source === 'SITE' ? event.repeat : null;
  if (!repeat?.affiliateId) return;
  const affiliateId = String(repeat.affiliateId);
  const amount = lines
    .filter((l) => l.account === 'AFFILIATE' && l.ownerId === affiliateId)
    .reduce((sum, l) => sum + l.amount, 0);
  await manager.query(
    `INSERT INTO finance.repeat_purchase_share
       (journal_id, order_id, affiliate_id, first_order_id, share_percent, amount)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (journal_id) DO NOTHING`,
    [
      journalId,
      String(event.orderId),
      affiliateId,
      repeat.firstOrderId ? String(repeat.firstOrderId) : null,
      repeat.sharePercent,
      amount,
    ],
  );
}
