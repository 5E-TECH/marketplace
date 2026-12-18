import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  InboundShipmentStatus,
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
  WholesalerReturnHandoverResult,
  wholesalerFallbackName,
  wholesalerReturnLineId,
  WholesalerReturnLineSource,
} from '@app/common';
import { recordOutboxEvent } from './inventory.helpers';
import {
  insertLines,
  lineQuantityOf,
  scheduleRequested,
} from './wholesaler-return-create';
import { handOverAct } from './wholesaler-return-handover';
import {
  ACT_NOT_FOUND,
  actIdOf,
  actorIdOf,
  cancelReasonOf,
  createActInput,
  handoverActInput,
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

/**
 * BE-57 (OMB-6, §4.1–4.4): optovikka topshirish — sahifa, akt tuzish, vakilga topshirish va bekor qilish. Hisob — akt
 * qatorlari (`wholesaler_return.queries`); saralashdagi brak egasi — gateway bergan katalog variantlari (R6).
 * Topshirish tranzaksiyasi — `wholesaler-return-handover`. PDF va imzoli skan — keyingi bosqich.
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
        quantity: lineQuantityOf(line, row, parsed.quantities),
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
      await scheduleRequested(manager, chosen, parsed.actorId);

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
   * Vakilga topshirish (§4.3, R4, R5, R7, R19): bitta tranzaksiya — akt qulfi → skanlar (409, hech narsa
   * o‘zgarmasdan) → manba qulfi va invariant → qoldiqlar (brak — harakat, qaytarib olish — qoldiq va partiya
   * kamayadi, so‘rov `DONE`) → akt `HANDED` → outbox `act-handed`. Topshirilgan akt — o‘z holicha,
   * `transitioned: false`.
   */
  async handoverAct(input: {
    id?: unknown;
    representative?: unknown;
    proxyNo?: unknown;
    objection?: unknown;
    scans?: unknown;
    actorId?: unknown;
  }): Promise<WholesalerReturnHandoverResult> {
    const parsed = handoverActInput(input);
    return this.dataSource.transaction((manager) =>
      handOverAct(manager, this.stock, parsed),
    );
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
}

/** Sahifaga chiqadigan turdagi qator: qabul qilingan postavkadagi va saralashdagi brak bor; so‘rov — har qanday holat. */
function listable(row: SourceRow): boolean {
  if (row.source === WholesalerReturnLineSource.INBOUND)
    return RECEIVED.includes(row.status ?? '') && row.total > 0;
  if (row.source === WholesalerReturnLineSource.RETURN) return row.total > 0;
  return true;
}
