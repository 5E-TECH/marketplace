import { EntityManager } from 'typeorm';
import { OperatorWorkState } from '@app/common';
import { OperatorStateLog } from './entities';

/**
 * BE-88 (OPR-9): holat o‘zgarishini jurnalga yozish — `operator_state` bilan bir tranzaksiyada chaqiriladi. Faqat holat
 * haqiqatan o‘zgarganda (takror bosish jurnalni to‘ldirmasin; `stateSince` bilan bir xil qoida).
 */
export function logOperatorState(
  manager: EntityManager,
  operatorId: string,
  state: OperatorWorkState,
  at: Date,
): Promise<unknown> {
  return manager
    .getRepository(OperatorStateLog)
    .insert({ operatorId, state, changedAt: at });
}
