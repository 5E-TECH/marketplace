import { EntityManager, IsNull, Not } from 'typeorm';
import {
  LEAD_EVENTS,
  LeadOrderReaskedEvent,
  OutboxEvent,
  PROBLEM_ORDER_RULES,
} from '@app/common';
import { Lead } from './entities';

/**
 * BE-96 (TZ 6.5 BUY-7) «Mijoz qayta so‘ragan» [taklif]: shu raqamda hali yetkazilmagan buyurtma bor ekan, yangi ariza
 * keldi (sotuvchi sahifasi, sotuvchi API si yoki sayt; dublikat bo‘lsa ham — har ariza). Har shunday buyurtmaga
 * `lead.order.reasked` — ariza tranzaksiyasida outbox orqali (BE-68); checkout holatni o‘zi qayta tekshiradi va
 * nazoratchi ro‘yxatiga qo‘shadi. `eventId` barqaror: bitta ariza buyurtmaga bir marta.
 *
 * Holat — `order.status.changed` dan (BE-28); hali kelmagan (null) — yangi buyurtma, ochiq deb olinadi. Kiruvchi
 * qo‘ng‘iroqlar hozir yozilmaydi (`call.direction = 'IN'` yo‘q, BE-15) — manba faqat ariza.
 */
export async function recordOrderReasked(
  manager: EntityManager,
  phone: string,
  submission: Pick<Lead, 'id'>,
  now: Date,
): Promise<number> {
  const withOrders = await manager.getRepository(Lead).find({
    select: { id: true, orderId: true, orderStatus: true },
    where: {
      phoneE164: phone,
      orderId: Not(IsNull()),
      id: Not(submission.id),
      isDeleted: false,
    },
    order: { id: 'ASC' },
  });
  const open = new Map<string, string>();
  for (const lead of withOrders) {
    const status = lead.orderStatus;
    if (status && !PROBLEM_ORDER_RULES.signalOpen.includes(status)) continue;
    if (!open.has(String(lead.orderId)))
      open.set(String(lead.orderId), lead.id);
  }
  const outbox = manager.getRepository(OutboxEvent);
  for (const [orderId, orderLeadId] of open)
    await outbox.save(
      outbox.create({
        aggregateType: 'lead',
        aggregateId: submission.id,
        eventType: LEAD_EVENTS.ORDER_REASKED,
        payload: {
          eventId: `order-reasked:${orderId}:lead:${submission.id}`,
          orderId,
          leadId: submission.id,
          orderLeadId,
          occurredAt: now.toISOString(),
        } satisfies LeadOrderReaskedEvent,
      }),
    );
  return open.size;
}
