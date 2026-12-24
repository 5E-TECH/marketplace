import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  LeadStatus,
  OperatorReleaseReason,
  OperatorReleaseResult,
  OperatorWorkState,
} from '@app/common';
import { Lead, LeadHistory, OperatorState } from './entities';
import { dropUpsellLines } from './lead-upsell.service';
import { ACTIVE_CALL } from './telephony/call.service';
import { logOperatorState } from './operator-state-log'; // BE-88

/**
 * BE-78 (DZ-11; TC7): operatordan masofadan ishlash ruxsati olindi — sessiyasi tugadi, shuning uchun uning ochiq
 * bronlari muddatini kutmasdan navbatga qaytadi (BE-13 5-qoida bilan bir xil o‘tish): mijoz aytgan qayta qo‘ng‘iroq —
 * egasida CALLBACK (4-qoida, 15 daqiqadan keyin boshqalarga ham), qolgani — egasiz NEW/CALLBACK. Holati «chiqdi».
 *
 * Suhbat ketayotgan lid tegilmaydi [taklif, BE-15 bilan bir xil]: qo‘ng‘iroq tugagach bron muddati bilan qaytadi.
 * Takror chaqiruv xavfsiz (bron qolmagan bo‘lsa 0). BE-80: YaTT operator tasdig‘i qaytarib olinganda ham, operator roli
 * lid bilan ishlamaydigan rolga almashganda, hisobi bloklanganda yoki jamoadan o‘chirilganda ham shu o‘tish.
 */
const RELEASE_TEXT: Record<OperatorReleaseReason, [string, string]> = {
  [OperatorReleaseReason.REMOTE_REVOKED]: [
    'Masofadan ishlash ruxsati olindi — bron navbatga qaytdi',
    'masofaviy ruxsat olindi',
  ],
  [OperatorReleaseReason.APPROVAL_REVOKED]: [
    'Operator tasdig‘i qaytarib olindi — bron navbatga qaytdi',
    'operator tasdig‘i qaytarib olindi',
  ],
  [OperatorReleaseReason.ROLE_CHANGED]: [
    'Operator roli almashdi — bron navbatga qaytdi',
    'operator roli almashdi',
  ],
  [OperatorReleaseReason.ACCOUNT_BLOCKED]: [
    'Operator hisobi bloklandi — bron navbatga qaytdi',
    'operator hisobi bloklandi',
  ],
  [OperatorReleaseReason.ACCOUNT_DELETED]: [
    'Operator jamoadan o‘chirildi — bron navbatga qaytdi',
    'operator jamoadan o‘chirildi',
  ],
};

@Injectable()
export class OperatorReleaseService {
  constructor(private readonly db: DataSource) {}

  async release(
    operatorId: string,
    actorId: string | null,
    reason = OperatorReleaseReason.REMOTE_REVOKED,
  ): Promise<OperatorReleaseResult> {
    const [note, upsellNote] = RELEASE_TEXT[reason];
    return this.db.transaction(async (manager) => {
      // «Keyingi lid» bilan bir qulf (lead-queue.service takeNext) — bir vaqtda yangi bron ochilmaydi
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `operator:${operatorId}`,
      ]);
      const leads = manager.getRepository(Lead);
      const booked = await leads
        .createQueryBuilder('l')
        .setLock('pessimistic_write')
        .where('l.status = :booked AND l.operator_id = :operatorId', {
          booked: LeadStatus.BOOKED,
          operatorId,
        })
        .andWhere('l.is_deleted = false')
        .andWhere(
          `NOT EXISTS (SELECT 1 FROM lead.call c
             WHERE c.lead_id = l.id AND c.operator_id = l.operator_id AND ${ACTIVE_CALL})`,
        )
        .orderBy('l.id', 'ASC')
        .getMany();
      const history = manager.getRepository(LeadHistory);
      for (const lead of booked) {
        if (lead.bookedFromCallback) lead.status = LeadStatus.CALLBACK;
        else {
          lead.status =
            lead.attempts > 0 ? LeadStatus.CALLBACK : LeadStatus.NEW;
          lead.operatorId = null;
        }
        lead.bookedUntil = null;
        lead.bookedFromCallback = false;
        await leads.save(lead);
        await history.save(
          history.create({
            leadId: lead.id,
            fromStatus: LeadStatus.BOOKED,
            toStatus: lead.status,
            actorId,
            field: 'release',
            oldValue: { operatorId },
            newValue: { operatorId: lead.operatorId, reason },
            note,
          }),
        );
        await dropUpsellLines(manager, lead, upsellNote); // BE-45
      }
      const states = manager.getRepository(OperatorState);
      const state = await states.findOne({ where: { operatorId } });
      if (state && state.state !== OperatorWorkState.OFFLINE) {
        state.state = OperatorWorkState.OFFLINE;
        state.stateSince = new Date();
        await states.save(state);
        // BE-88: holat jurnali (smena hisobi)
        await logOperatorState(
          manager,
          operatorId,
          OperatorWorkState.OFFLINE,
          state.stateSince,
        );
      }
      return { released: booked.length };
    });
  }
}
