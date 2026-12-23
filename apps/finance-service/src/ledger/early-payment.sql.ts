import { EntityManager } from 'typeorm';
import {
  earlyPaymentNumber,
  moneyFromDb,
  returningRows,
  SettlementEarlyPaymentLineDto,
} from '@app/common';
import { storageDeferred } from './storage-fee.sql';

/**
 * BE-120: erta to‘lovning akt qismi va optovik hisobining holati. `$1` — optovik hisobi, `$2` — optovik, `$3` — akt.
 * Pul majburiyati bank faylidan boshlanadi (`EXPORTED`): shundan keyin rad yoki bekor qilish yo‘q.
 */

/** Hal qilinmagan xato: event_failure bor, lekin keyin shu hodisa muvaffaqiyatli ishlanmagan (processed_event yo‘q). */
export const OPEN_FAILURE = (orderIdSql: string) => `EXISTS (
  SELECT 1 FROM finance.event_failure f
   WHERE f.payload->>'orderId' = ${orderIdSql}
     AND (f.event_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM finance.processed_event p WHERE p.consumer = f.consumer AND p.event_id = f.event_id)))`;

/** Muzlatilgan aktga kirmagan mavjud bazaviy qatorlar. */
const UNPAID = `finance.ledger_entry e
  WHERE e.account_id = $1 AND e.line_kind = 'WHOLESALER_BASE' AND e.state = 'AVAILABLE'
    AND e.reverses_entry_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM finance.wholesaler_settlement_item i
        JOIN finance.wholesaler_settlement x ON x.id = i.settlement_id
       WHERE i.entry_id = e.id AND x.status IN ('EXPORTED','PAID','NETTED'))`;

export interface WholesalerPosition {
  /** Balans − bank faylida turgan (ledgerga hali yozilmagan) aktlar va erta to‘lovlar. */
  free: number;
  /** Muzlatilgan aktga kirmagan mavjud tovarlar. */
  unpaid: number;
  /** Balansdan yechilgan, lekin shu aktga (`actId`) tegishli bo‘lmagan saqlash haqi. */
  storageDeferred: number;
  /** Puli chiqqan, muzlatilgan aktda ham, shu aktda ham bo‘lmagan erta to‘lovlar. */
  earlyDeferred: number;
}

/** Optovik hisobining holati; to‘g‘ri bo‘lishi uchun optovik hisobi qulflangan (2301) bo‘lishi kerak. */
export async function wholesalerPosition(
  m: EntityManager,
  input: { accountId: string; wholesalerId: string; actId: string | null },
): Promise<WholesalerPosition> {
  const [row] = (await m.query(
    `SELECT ((SELECT available_balance FROM finance.account WHERE id = $1)
             - (SELECT COALESCE(SUM(exported_total), 0) FROM finance.wholesaler_settlement
                 WHERE wholesaler_id = $2 AND status = 'EXPORTED')
             - (SELECT COALESCE(SUM(amount), 0) FROM finance.early_payment
                 WHERE wholesaler_id = $2 AND status = 'EXPORTED'))::text AS free,
            (SELECT COALESCE(SUM(e.amount), 0) FROM ${UNPAID})::text AS unpaid,
            (${storageDeferred('$3::bigint', '$2')})::text AS "storageDeferred",
            (SELECT COALESCE(SUM(p.amount), 0) FROM finance.early_payment p
               LEFT JOIN finance.wholesaler_settlement x ON x.id = p.settlement_id
              WHERE p.wholesaler_id = $2 AND p.status IN ('EXPORTED','PAID')
                AND (p.settlement_id IS NULL
                     OR (x.status = 'READY' AND x.id IS DISTINCT FROM $3::bigint)))::text AS "earlyDeferred"`,
    [input.accountId, input.wholesalerId, input.actId],
  )) as Array<Record<keyof WholesalerPosition, string>>;
  return {
    free: moneyFromDb(row.free),
    unpaid: moneyFromDb(row.unpaid),
    storageDeferred: moneyFromDb(row.storageDeferred),
    earlyDeferred: moneyFromDb(row.earlyDeferred),
  };
}

/**
 * Mavjud tovarlardan qaytarish so‘ralgan yoki xatosi ochiq buyurtmalar: haftalik aktga ham kirmaydi
 * (`SettlementService.run`), erta to‘lov ham berilmaydi.
 */
export async function disputedAmount(
  m: EntityManager,
  accountId: string,
): Promise<number> {
  const [row] = (await m.query(
    `SELECT COALESCE(SUM(e.amount), 0)::text AS amount FROM ${UNPAID}
        AND EXISTS (SELECT 1 FROM finance.journal j
                     WHERE j.id = e.journal_id
                       AND (EXISTS (SELECT 1 FROM finance.return_pending rp WHERE rp.order_id = j.order_id)
                            OR ${OPEN_FAILURE('j.order_id')}))`,
    [accountId],
  )) as Array<{ amount: string }>;
  return moneyFromDb(row.amount);
}

/** Puli chiqqan, hali aktsiz erta to‘lovlarni aktga biriktiradi; qaytaradi — aktdagi jami. */
export async function attachEarlyPayments(
  m: EntityManager,
  act: { id: string; wholesalerId: string },
): Promise<number> {
  await m.query(
    `UPDATE finance.early_payment SET settlement_id = $1, updated_at = now()
      WHERE wholesaler_id = $2 AND settlement_id IS NULL AND status IN ('EXPORTED','PAID')`,
    [act.id, act.wholesalerId],
  );
  return sumOnAct(m, act.id);
}

/** Aktda tovar qolmadi (hammasi qaytdi): erta to‘lov tovarli keyingi aktga qoladi. */
export async function detachEarlyPayments(
  m: EntityManager,
  actId: string,
): Promise<number> {
  await m.query(
    `UPDATE finance.early_payment SET settlement_id = NULL, updated_at = now() WHERE settlement_id = $1`,
    [actId],
  );
  return sumOnAct(m, actId);
}

async function sumOnAct(m: EntityManager, actId: string): Promise<number> {
  const [row] = returningRows<{ amount: string }>(
    await m.query(
      `UPDATE finance.wholesaler_settlement
          SET early_payment_amount =
                (SELECT COALESCE(SUM(amount), 0) FROM finance.early_payment WHERE settlement_id = $1)
        WHERE id = $1 RETURNING early_payment_amount::text AS amount`,
      [actId],
    ),
  );
  return moneyFromDb(row?.amount);
}

/** Akt qatorlari: har erta to‘lov — bitta qator; akt ID si bo‘yicha. */
export async function earlyPaymentLines(
  m: EntityManager,
  settlementIds: string[],
): Promise<Map<string, SettlementEarlyPaymentLineDto[]>> {
  const rows = (await m.query(
    `SELECT settlement_id::text AS "settlementId", id::text AS id, exported_at AS "exportedAt",
            amount::text AS amount, fee_amount::text AS "feeAmount", net_amount::text AS "netAmount"
       FROM finance.early_payment WHERE settlement_id = ANY($1::bigint[]) ORDER BY early_payment.id`,
    [settlementIds],
  )) as Array<{
    settlementId: string;
    id: string;
    exportedAt: Date;
    amount: string;
    feeAmount: string;
    netAmount: string;
  }>;
  const bySettlement = new Map<string, SettlementEarlyPaymentLineDto[]>();
  for (const row of rows)
    bySettlement.set(row.settlementId, [
      ...(bySettlement.get(row.settlementId) ?? []),
      {
        id: row.id,
        number: earlyPaymentNumber(row.id),
        exportedAt: row.exportedAt,
        amount: moneyFromDb(row.amount),
        feeAmount: moneyFromDb(row.feeAmount),
        netAmount: moneyFromDb(row.netAmount),
      },
    ]);
  return bySettlement;
}
