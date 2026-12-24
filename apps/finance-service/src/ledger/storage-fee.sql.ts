import { EntityManager } from 'typeorm';
import { moneyFromDb, SettlementStorageLineDto } from '@app/common';

/**
 * BE-118: saqlash xizmatining akt qismi (`finance.storage_charge`). Haq har kuni ledgerga yoziladi
 * (`StorageFeeService`), akt esa shu yozilgan kunlarni yig‘adi — summa ikki joyda alohida hisoblanmaydi.
 */

/**
 * Davrni yopadigan akt (`s`): bank faylida muzlatilgan. Tovarsiz (faqat saqlash) akt bank fayliga hech qachon chiqmaydi,
 * shuning uchun u muzlatilsa ham davr ochiq — shu haftada boshqa optovikka akt tuzish mumkin.
 */
export const CLOSES_PERIOD = `s.status <> 'READY' AND NOT (s.status = 'NETTED' AND s.total_amount = 0)`;

/** Aktga hali kirmagan haqi bor optoviklar. $1 — davr oxiri (yakshanba): undan keyingi kunlar keyingi aktga. */
export const STORAGE_DUE = `
  SELECT DISTINCT wholesaler_id AS "wholesalerId" FROM finance.storage_charge
   WHERE settlement_id IS NULL AND day <= $1::date`;

/**
 * Ledgerda yechilgan, lekin hisobi shu akt navbatida bo‘lmagan haq: hali aktsiz yoki boshqa muzlatilmagan (READY)
 * aktda — o‘sha aktning o‘zida ushlanadi. `act` (NULL — hech qaysi akt), `wholesaler` — so‘rov parametrlari (`$n`).
 */
export const storageDeferred = (act: string, wholesaler: string) => `
  SELECT COALESCE(SUM(c.amount), 0) FROM finance.storage_charge c
    LEFT JOIN finance.wholesaler_settlement x ON x.id = c.settlement_id
   WHERE c.wholesaler_id = ${wholesaler}
     AND (c.settlement_id IS NULL OR (x.status = 'READY' AND x.id IS DISTINCT FROM ${act}))`;

/** Aktsiz kunlarni (davr oxirigacha, kech kelganlari ham) yangi aktga biriktiradi va `storage_amount` ni yozadi. */
export async function attachStorage(
  m: EntityManager,
  act: { id: string; wholesalerId: string; periodEnd: string },
): Promise<void> {
  await m.query(
    `WITH own AS (
       UPDATE finance.storage_charge SET settlement_id = $1
        WHERE wholesaler_id = $2 AND settlement_id IS NULL AND day <= $3::date
       RETURNING amount
     )
     UPDATE finance.wholesaler_settlement
        SET storage_amount = (SELECT COALESCE(SUM(amount), 0) FROM own)
      WHERE id = $1`,
    [act.id, act.wholesalerId, act.periodEnd],
  );
}

/** Akt qatorlari: partiya, dona va narx bir xil kunlar bitta qatorda; akt ID si bo‘yicha. */
export async function storageLines(
  m: EntityManager,
  settlementIds: string[],
): Promise<Map<string, SettlementStorageLineDto[]>> {
  const rows = (await m.query(
    `SELECT settlement_id::text AS "settlementId", lot_id AS "lotId", MIN(lot_number) AS "lotNumber",
            MIN(product_id) AS "productId", MIN(product_name) AS "productName", MIN(sku) AS sku,
            to_char(MIN(day), 'YYYY-MM-DD') AS "from", to_char(MAX(day), 'YYYY-MM-DD') AS "to",
            COUNT(*)::int AS days, quantity, unit_price::text AS "unitPrice", SUM(amount)::text AS amount
       FROM finance.storage_charge WHERE settlement_id = ANY($1::bigint[])
      GROUP BY settlement_id, lot_id, quantity, unit_price
      ORDER BY MIN(day), MIN(id)`,
    [settlementIds],
  )) as Array<
    Omit<SettlementStorageLineDto, 'unitPrice' | 'amount'> & {
      settlementId: string;
      unitPrice: string;
      amount: string;
    }
  >;
  const bySettlement = new Map<string, SettlementStorageLineDto[]>();
  for (const { settlementId, ...row } of rows)
    bySettlement.set(settlementId, [
      ...(bySettlement.get(settlementId) ?? []),
      {
        ...row,
        unitPrice: moneyFromDb(row.unitPrice),
        amount: moneyFromDb(row.amount),
      },
    ]);
  return bySettlement;
}
