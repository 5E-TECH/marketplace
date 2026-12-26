import { randomUUID } from 'crypto';
import { EntityManager, In } from 'typeorm';
import {
  LEAD_EVENTS,
  LeadNoAnswerSmsEvent,
  LeadOutcome,
  OutboxEvent,
} from '@app/common';
import { Lead, LeadAttempt } from './entities';
import { groupLeadIds } from './lead-links';

/** Aloqa bo‘lmagan (muvaffaqiyatsiz) urinishlar: 1-qoida zinapoyasi va 13-qoida SMS i (TZ 5-bo‘lim; BE-49 qarori). */
export const MISSED_OUTCOMES: readonly LeadOutcome[] = Object.freeze([
  LeadOutcome.NO_ANSWER,
  LeadOutcome.BUSY,
  LeadOutcome.PHONE_OFF,
]);

/** 13-qoida: SMS shu tartib raqamidagi muvaffaqiyatsiz urinishdan keyin ketadi (ikkinchi). */
export const NO_ANSWER_SMS_ATTEMPT = 2;

/**
 * BE-49 (13-qoida): lidning ikkinchi muvaffaqiyatsiz urinishi yozilganda `lead.no-answer.sms` outbox’ga (natija bilan
 * bitta tranzaksiyada, lid qatori qulf ostida). Urinishlar lidning butun tarixi bo‘yicha sanaladi — uchinchisi va
 * `attempts` nolga tushirilgandan keyingilari (BE-18 qaytishi) yangi SMS bermaydi; bir lidga bitta SMS.
 * Yuborilmaydi: sozlama o‘chiq (sukut), sayt SMS tasdig‘idagi lid (`confirm_mode = SMS`), tekshiruvdagi lid
 * (`review_reason`) va boshqa lidga qo‘shilgan dublikat [taklif]. Hodisa yozilgan bo‘lsa — true.
 * BE-141: bog‘langan lidlarning urinishlari birga sanaladi — bitta mijozga bitta SMS.
 */
export async function enqueueNoAnswerSms(
  manager: EntityManager,
  lead: Lead,
  opts: { enabled: boolean; now: Date },
): Promise<boolean> {
  if (
    !opts.enabled ||
    lead.confirmMode === 'SMS' ||
    lead.reviewReason ||
    lead.mergedIntoId
  )
    return false;
  const missed = await manager.getRepository(LeadAttempt).count({
    where: {
      leadId: In(await groupLeadIds(manager, lead)),
      outcome: In([...MISSED_OUTCOMES]),
    },
  });
  if (missed !== NO_ANSWER_SMS_ATTEMPT) return false;
  const payload: LeadNoAnswerSmsEvent = {
    eventId: randomUUID(),
    leadId: lead.id,
    phone: lead.phoneE164,
    at: opts.now.toISOString(),
  };
  const outbox = manager.getRepository(OutboxEvent);
  await outbox.save(
    outbox.create({
      aggregateType: 'lead',
      aggregateId: lead.id,
      eventType: LEAD_EVENTS.NO_ANSWER_SMS,
      payload: payload as unknown as Record<string, unknown>,
    }),
  );
  return true;
}
