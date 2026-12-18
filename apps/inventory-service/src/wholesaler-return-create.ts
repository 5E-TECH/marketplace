import { ConflictException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  LOT_RETURN_REQUEST_OPEN_STATUSES,
  LotReturnRequestStatus,
  returningRows,
  wholesalerReturnActNumber,
  WholesalerReturnLineSource,
} from '@app/common';
import { TODAY_SQL } from './stock-lots';
import { RequestedLine } from './wholesaler-return.input';
import { SourceRow } from './wholesaler-return.queries';
import { LineSnapshot } from './wholesaler-return.view';

/*
 * BE-57: akt tuzish qadamlari (servis tranzaksiyasi ichida, qulfdan keyin) — qator soni (R3), `REQUESTED` so‘rovni
 * `SCHEDULED` ga o‘tkazish (R2) va akt qatorlari snapshot’ini yozish.
 */

/** «Qator allaqachon OT-000003 aktida» — agar bitta imzo kutayotgan akt ushlab tursa, uning nomi bilan. */
function alreadyAllocated(row: SourceRow, lineId: string): ConflictException {
  const acts = row.awaitingActIds.map(wholesalerReturnActNumber);
  if (acts.length === 1)
    return new ConflictException(
      `Qator allaqachon ${acts[0]} aktida: ${lineId}`,
    );
  if (acts.length)
    return new ConflictException(
      `Qator allaqachon aktlarda (${acts.join(', ')}): ${lineId}`,
    );
  return new ConflictException(
    `Qator allaqachon optovikka topshirilgan: ${lineId}`,
  );
}

/**
 * Qatorning akt soni (R3): brak — qolgani (brak − band) yoki `quantities` dagi qismi (qolganidan ko‘p — 409);
 * qaytarib olish — doim so‘rovdagi son, so‘rov ochiq va hech bir aktda emas.
 */
export function lineQuantityOf(
  line: RequestedLine,
  row: SourceRow,
  quantities: Map<string, number>,
): number {
  if (row.source === WholesalerReturnLineSource.LOT_RETURN) {
    if (
      !LOT_RETURN_REQUEST_OPEN_STATUSES.includes(
        row.status as LotReturnRequestStatus,
      )
    )
      throw new ConflictException(
        `So‘rov holati ${row.status} — aktga kiritib bo‘lmaydi: ${line.lineId}`,
      );
    if (row.allocated > 0) throw alreadyAllocated(row, line.lineId);
    return row.total;
  }
  const remaining = row.total - row.allocated;
  if (remaining <= 0) throw alreadyAllocated(row, line.lineId);
  const quantity = quantities.get(line.lineId) ?? remaining;
  if (quantity > remaining)
    throw new ConflictException(
      `Mavjud brakdan ko‘p: ${line.lineId} — ${remaining} dona bor, ${quantity} so‘raldi`,
    );
  return quantity;
}

/** R2: aktga kirgan `REQUESTED` so‘rov — `SCHEDULED`, olib ketish kuni bugun (Toshkent), tuzgan xodim nomidan. */
export async function scheduleRequested(
  manager: EntityManager,
  chosen: Array<{ row: SourceRow }>,
  actorId: string,
): Promise<void> {
  const requested = chosen
    .map(({ row }) => row)
    .filter(
      (row) =>
        row.source === WholesalerReturnLineSource.LOT_RETURN &&
        row.status === LotReturnRequestStatus.REQUESTED,
    );
  if (!requested.length) return;
  const updated = returningRows<{
    id: string;
    pickupDate: string;
    scheduledAt: Date;
  }>(
    await manager.query(
      `UPDATE inventory.lot_return_request
          SET status = $2, pickup_date = ${TODAY_SQL}, scheduled_by = $3, scheduled_at = now(), updated_at = now()
        WHERE id = ANY($1::bigint[]) AND status = $4
        RETURNING id::text, to_char(pickup_date, 'YYYY-MM-DD') AS "pickupDate", scheduled_at AS "scheduledAt"`,
      [
        requested.map((row) => row.sourceId),
        LotReturnRequestStatus.SCHEDULED,
        actorId,
        LotReturnRequestStatus.REQUESTED,
      ],
    ),
  );
  const byId = new Map(updated.map((row) => [row.id, row]));
  for (const row of requested) {
    const next = byId.get(row.sourceId);
    if (!next) continue;
    row.status = LotReturnRequestStatus.SCHEDULED;
    row.pickupDate = next.pickupDate;
    row.basisAt = next.scheduledAt;
  }
}

/** Akt qatorlari bitta so‘rov bilan, berilgan tartibda (qator ID si — o‘sha tartib). */
export async function insertLines(
  manager: EntityManager,
  actId: string,
  lines: LineSnapshot[],
): Promise<void> {
  const column = <T>(pick: (line: LineSnapshot) => T) => lines.map(pick);
  await manager.query(
    `INSERT INTO inventory.wholesaler_return_act_line
            (act_id, source, source_id, variant_id, product_name, sku, barcode, scan_code, lot, basis, basis_at,
             order_ref, note, shipment_item_id, stock_lot_id, quantity)
     SELECT $1, t.source, t.source_id, t.variant_id, t.product_name, t.sku, t.barcode, t.scan_code, t.lot, t.basis,
            t.basis_at, t.order_ref, t.note, t.shipment_item_id, t.stock_lot_id, t.quantity
       FROM unnest($2::text[], $3::bigint[], $4::bigint[], $5::text[], $6::text[], $7::text[], $8::text[],
                   $9::text[], $10::text[], $11::timestamptz[], $12::bigint[], $13::text[], $14::bigint[],
                   $15::bigint[], $16::int[])
            WITH ORDINALITY AS t(source, source_id, variant_id, product_name, sku, barcode, scan_code, lot, basis,
                                 basis_at, order_ref, note, shipment_item_id, stock_lot_id, quantity, n)
      ORDER BY t.n`,
    [
      actId,
      column((l) => l.source),
      column((l) => l.sourceId),
      column((l) => l.variantId),
      column((l) => l.productName),
      column((l) => l.sku),
      column((l) => l.barcode),
      column((l) => l.scanCode),
      column((l) => l.lot),
      column((l) => l.basis),
      column((l) => (l.basisAt ? new Date(l.basisAt).toISOString() : null)),
      column((l) => l.orderRef),
      column((l) => l.note),
      column((l) => l.shipmentItemId),
      column((l) => l.stockLotId),
      column((l) => l.quantity),
    ],
  );
}
