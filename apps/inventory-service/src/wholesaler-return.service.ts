import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  InboundShipmentStatus,
  LotReturnRequestStatus,
  returningRows,
  WHOLESALER_RETURN_ACT_CANCELLED_EVENT,
  WHOLESALER_RETURN_ACT_READY_EVENT,
  WHOLESALER_RETURN_ACTS_MAX,
  WHOLESALER_RETURN_HANDED_DAYS,
  WHOLESALER_RETURN_HANDED_MAX,
  WHOLESALER_RETURN_LINES_MAX,
  WHOLESALER_RETURN_READY_TOTAL_MAX,
  WholesalerReturnActCancelledEvent,
  WholesalerReturnActDto,
  wholesalerReturnActNumber,
  WholesalerReturnActReadyEvent,
  WholesalerReturnActStatus,
  WholesalerReturnBoardDto,
  wholesalerFallbackName,
  wholesalerReturnLineId,
  WholesalerReturnLineSource,
} from '@app/common';
import { recordOutboxEvent } from './inventory.helpers';
import { TODAY_SQL } from './stock-lots';
import {
  ACT_NOT_FOUND,
  actIdOf,
  actorIdOf,
  cancelReasonOf,
  createActInput,
  RequestedLine,
} from './wholesaler-return.input';
import {
  assertLotLinesAvailable,
  LotReturnLine,
} from './wholesaler-return-lots';
import {
  boardActRows,
  lockSourceRows,
  readySourceRows,
  SourceRow,
  sourceRowsByIds,
} from './wholesaler-return.queries';
import {
  compareIds,
  compareLines,
  LineSnapshot,
  lineView,
  loadActView,
  loadActViews,
  ownerMapOf,
  ownersSql,
  snapshotOf,
} from './wholesaler-return.view';
import { WholesalerStockService } from './wholesaler-stock.service';

const RECEIVED: readonly string[] = [
  InboundShipmentStatus.RECEIVED,
  InboundShipmentStatus.DISCREPANCY,
];
const OPEN_REQUEST: readonly string[] = [
  LotReturnRequestStatus.REQUESTED,
  LotReturnRequestStatus.SCHEDULED,
];

/** Katalogdagi optoviklar (gateway beradi) → ID → nom; ro‘yxat berilmasa — null (filtrsiz). */
function wholesalerNamesOf(raw: unknown): Map<string, string> | null {
  if (!Array.isArray(raw)) return null;
  const names = new Map<string, string>();
  for (const row of raw as Array<{ id?: unknown; name?: unknown }>) {
    const id = String(row?.id ?? '');
    if (/^[1-9]\d{0,18}$/.test(id))
      names.set(
        id,
        typeof row?.name === 'string' && row.name.trim()
          ? row.name
          : wholesalerFallbackName(id),
      );
  }
  return names;
}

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
 * BE-57 (OMB-6, §4.1–4.4): optovikka topshirish — sahifa, akt tuzish va bekor qilish. Hisob — akt qatorlari
 * (`wholesaler_return.queries`); saralashdagi brak egasi — gateway bergan katalog variantlari (R6). Topshirish, PDF va
 * imzoli skan — keyingi bosqich (shu ko‘rinish va partiya qoidasi bilan).
 */
@Injectable()
export class WholesalerReturnService {
  private readonly logger = new Logger(WholesalerReturnService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly stock: WholesalerStockService,
  ) {}

  /**
   * Sahifa (§4.1, R2, R10): tayyor qatorlar optovik bo‘yicha (eng eski asosli guruh birinchi; ichida avval qaytarib
   * olish, keyin brak — eskisi birinchi; guruhda 200, jami 2000 tagacha), imzo kutayotgan aktlar (eskisi birinchi,
   * 100 tagacha) va oxirgi 30 kunda topshirilganlar (yangisi birinchi, 50 tagacha). Katalogda yo‘q optovik guruhi
   * chiqmaydi. `upcoming` — doim bo‘sh; `sortingReturns` ni gateway qo‘yadi.
   */
  async board(input: {
    variants?: unknown;
    wholesalers?: unknown;
  }): Promise<WholesalerReturnBoardDto> {
    const manager = this.dataSource.manager;
    const owners = ownerMapOf(input?.variants);
    const names = wholesalerNamesOf(input?.wholesalers);
    const allowed = names ? new Set(names.keys()) : null;
    const rows = await readySourceRows(manager, {
      wholesalerIds: allowed ? [...allowed] : null,
      owners: ownersSql(owners, allowed ?? undefined),
      perWholesaler: WHOLESALER_RETURN_LINES_MAX + 1,
    });
    let truncated = false;
    const groups = new Map<string, LineSnapshot[]>();
    for (const row of rows) {
      const quantity = row.total - row.allocated;
      if (!row.wholesalerId || quantity <= 0) continue;
      const list = groups.get(row.wholesalerId) ?? [];
      list.push(snapshotOf(row, quantity, owners));
      groups.set(row.wholesalerId, list);
    }
    const ordered = [...groups].map(([wholesalerId, all]) => {
      const lines = all.sort(compareLines);
      if (lines.length > WHOLESALER_RETURN_LINES_MAX) {
        truncated = true;
        this.logger.warn(
          `Optovik ${wholesalerId}: tayyor qatorlar ${WHOLESALER_RETURN_LINES_MAX} tadan ko‘p — qisqartirildi`,
        );
      }
      const oldest = Math.min(
        ...lines.map((line) =>
          line.basisAt
            ? new Date(line.basisAt).getTime()
            : Number.MAX_SAFE_INTEGER,
        ),
      );
      return {
        wholesalerId,
        oldest,
        lines: lines.slice(0, WHOLESALER_RETURN_LINES_MAX),
      };
    });
    ordered.sort(
      (a, b) =>
        a.oldest - b.oldest || compareIds(a.wholesalerId, b.wholesalerId),
    );
    const ready: WholesalerReturnBoardDto['ready'] = [];
    let left = WHOLESALER_RETURN_READY_TOTAL_MAX;
    for (const group of ordered) {
      if (left <= 0) {
        truncated = true;
        this.logger.warn(
          `Tayyor qatorlar ${WHOLESALER_RETURN_READY_TOTAL_MAX} tadan ko‘p — qisqartirildi`,
        );
        break;
      }
      const lines = group.lines.slice(0, left);
      if (lines.length < group.lines.length) truncated = true;
      left -= lines.length;
      ready.push({
        wholesalerId: group.wholesalerId,
        wholesalerName:
          names?.get(group.wholesalerId) ??
          wholesalerFallbackName(group.wholesalerId),
        lines: lines.map(lineView),
      });
    }

    const acts = await boardActRows(manager, {
      limit: WHOLESALER_RETURN_ACTS_MAX + 1,
      handedLimit: WHOLESALER_RETURN_HANDED_MAX + 1,
      handedDays: WHOLESALER_RETURN_HANDED_DAYS,
    });
    if (acts.awaiting.length > WHOLESALER_RETURN_ACTS_MAX) {
      truncated = true;
      this.logger.warn(
        `Imzo kutayotgan aktlar ${WHOLESALER_RETURN_ACTS_MAX} tadan ko‘p — qisqartirildi`,
      );
    }
    if (acts.handed.length > WHOLESALER_RETURN_HANDED_MAX) truncated = true;
    const awaiting = acts.awaiting.slice(0, WHOLESALER_RETURN_ACTS_MAX);
    const handed = acts.handed.slice(0, WHOLESALER_RETURN_HANDED_MAX);
    const views = await loadActViews(manager, [...awaiting, ...handed], names);
    return {
      ready,
      acts: views.slice(0, awaiting.length),
      upcoming: [],
      sortingReturns: 0,
      handed: views.slice(awaiting.length),
      truncated,
    };
  }

  /**
   * Akt tuzish (§4.2, R2–R6): bitta tranzaksiya — manba qatorlari qulfi (R5) → bor-yo‘qligi (404) → egasi (409) →
   * qolgani (409; brakda qisman son — `quantities`) → qaytarib olish qatorlari qoldig‘i oldindan (R4, 409) →
   * `REQUESTED` so‘rovlar `SCHEDULED` (bugun) → akt va qatorlar snapshot’i → outbox `act-ready`. Qoldiq band
   * qilinmaydi (topshirishda qayta tekshiriladi).
   */
  async createAct(input: {
    wholesalerId?: unknown;
    lineIds?: unknown;
    quantities?: unknown;
    actorId?: unknown;
    variants?: unknown;
  }): Promise<WholesalerReturnActDto> {
    const parsed = createActInput(input);
    const owners = ownerMapOf(input?.variants);
    return this.dataSource.transaction(async (manager) => {
      await lockSourceRows(manager, parsed.ids);
      const rows = new Map(
        (await sourceRowsByIds(manager, parsed.ids, ownersSql(owners))).map(
          (row) => [wholesalerReturnLineId(row.source, row.sourceId), row],
        ),
      );
      const found = parsed.lines.map((line) => {
        const row = rows.get(line.lineId);
        if (!row || !listable(row))
          throw new NotFoundException(`Qator topilmadi: ${line.lineId}`);
        return { line, row };
      });
      for (const { line, row } of found) {
        if (!row.wholesalerId)
          throw new ConflictException(
            `Qator egasi aniqlanmadi: ${line.lineId}`,
          );
        if (row.wholesalerId !== parsed.wholesalerId)
          throw new ConflictException(
            `Qator boshqa optovikka tegishli: ${line.lineId}`,
          );
      }
      const chosen = found.map(({ line, row }) => ({
        row,
        quantity: this.quantityOf(line, row, parsed.quantities),
      }));

      const lotLines: LotReturnLine[] = chosen
        .filter(
          ({ row }) => row.source === WholesalerReturnLineSource.LOT_RETURN,
        )
        .map(({ row, quantity }) => ({
          requestId: row.sourceId,
          wholesalerId: row.wholesalerId!,
          productId: row.productId!,
          variantId: row.variantId,
          shipmentItemId: row.shipmentItemId!,
          stockLotId: row.stockLotId,
          quantity,
        }));
      await assertLotLinesAvailable(manager, this.stock, lotLines);
      await this.scheduleRequested(manager, chosen, parsed.actorId);

      const [act] = (await manager.query(
        `INSERT INTO inventory.wholesaler_return_act (wholesaler_id, status, created_by)
         VALUES ($1, $2, $3)
         RETURNING id::text, created_at AS "createdAt"`,
        [
          parsed.wholesalerId,
          WholesalerReturnActStatus.AWAITING_SIGNATURE,
          parsed.actorId,
        ],
      )) as Array<{ id: string; createdAt: Date }>;
      const snapshots = chosen
        .map(({ row, quantity }) => snapshotOf(row, quantity, owners))
        .sort(compareLines);
      await insertLines(manager, act.id, snapshots);

      const lotReturnQuantity = snapshots
        .filter((s) => s.source === WholesalerReturnLineSource.LOT_RETURN)
        .reduce((sum, s) => sum + s.quantity, 0);
      const totalQuantity = snapshots.reduce((sum, s) => sum + s.quantity, 0);
      const pickupDates = snapshots
        .map((s) => s.pickupDate)
        .filter((day): day is string => !!day)
        .sort();
      const event: WholesalerReturnActReadyEvent = {
        actId: act.id,
        number: wholesalerReturnActNumber(act.id),
        wholesalerId: parsed.wholesalerId,
        totalQuantity,
        defectQuantity: totalQuantity - lotReturnQuantity,
        lotReturnQuantity,
        pickupDate: pickupDates[0] ?? null,
        createdAt: new Date(act.createdAt).toISOString(),
      };
      await recordOutboxEvent(manager, {
        aggregateType: 'wholesaler_return_act',
        aggregateId: act.id,
        eventType: WHOLESALER_RETURN_ACT_READY_EVENT,
        payload: event,
      });
      return (await loadActView(manager, act.id))!;
    });
  }

  /**
   * Bekor qilish (§4.4, R5): faqat akt qulfi. Imzo kutayotgan → `CANCELLED` (qatorlar tarixda qoladi, band
   * qilmaydi — yana tayyor), outbox `act-cancelled`; bekor qilingani — o‘z holicha (hodisasiz); topshirilgani — 409.
   */
  async cancelAct(input: {
    id?: unknown;
    reason?: unknown;
    actorId?: unknown;
  }): Promise<WholesalerReturnActDto> {
    const id = actIdOf(input?.id);
    const actorId = actorIdOf(input?.actorId);
    const reason = cancelReasonOf(input?.reason);
    return this.dataSource.transaction(async (manager) => {
      const [act] = (await manager.query(
        `SELECT id::text, status, wholesaler_id::text AS "wholesalerId"
           FROM inventory.wholesaler_return_act WHERE id = $1 FOR UPDATE`,
        [id],
      )) as Array<{
        id: string;
        status: WholesalerReturnActStatus;
        wholesalerId: string;
      }>;
      if (!act) throw new NotFoundException(ACT_NOT_FOUND);
      if (act.status === WholesalerReturnActStatus.HANDED)
        throw new ConflictException('Topshirilgan aktni bekor qilib bo‘lmaydi');
      if (act.status === WholesalerReturnActStatus.AWAITING_SIGNATURE) {
        const [row] = returningRows<{ cancelledAt: Date }>(
          await manager.query(
            `UPDATE inventory.wholesaler_return_act
                SET status = $2, cancelled_by = $3, cancelled_at = now(), cancel_reason = $4, updated_at = now()
              WHERE id = $1
              RETURNING cancelled_at AS "cancelledAt"`,
            [id, WholesalerReturnActStatus.CANCELLED, actorId, reason],
          ),
        );
        const event: WholesalerReturnActCancelledEvent = {
          actId: id,
          number: wholesalerReturnActNumber(id),
          wholesalerId: act.wholesalerId,
          cancelledAt: new Date(row.cancelledAt).toISOString(),
        };
        await recordOutboxEvent(manager, {
          aggregateType: 'wholesaler_return_act',
          aggregateId: id,
          eventType: WHOLESALER_RETURN_ACT_CANCELLED_EVENT,
          payload: event,
        });
      }
      return (await loadActView(manager, id))!;
    });
  }

  /**
   * Qatorning akt soni (R3): brak — qolgani (brak − band) yoki `quantities` dagi qismi (qolganidan ko‘p — 409);
   * qaytarib olish — doim so‘rovdagi son, so‘rov ochiq va hech bir aktda emas.
   */
  private quantityOf(
    line: RequestedLine,
    row: SourceRow,
    quantities: Map<string, number>,
  ): number {
    if (row.source === WholesalerReturnLineSource.LOT_RETURN) {
      if (!OPEN_REQUEST.includes(row.status ?? ''))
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
  private async scheduleRequested(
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
}

/** Sahifaga chiqadigan turdagi qator: qabul qilingan postavkadagi va saralashdagi brak bor; so‘rov — har qanday holat. */
function listable(row: SourceRow): boolean {
  if (row.source === WholesalerReturnLineSource.INBOUND)
    return RECEIVED.includes(row.status ?? '') && row.total > 0;
  if (row.source === WholesalerReturnLineSource.RETURN) return row.total > 0;
  return true;
}

/** Akt qatorlari bitta so‘rov bilan, berilgan tartibda (qator ID si — o‘sha tartib). */
async function insertLines(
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
