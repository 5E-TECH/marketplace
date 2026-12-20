import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource, EntityManager } from 'typeorm';
import {
  BusinessException,
  CreateStockCountDto,
  recordOutboxEvent,
  runAsLeader,
  STOCK_COUNT_ALERT_PERCENT,
  STOCK_COUNT_DISCREPANCY_EVENT,
  STOCK_COUNT_SAMPLE_SIZE,
  StockCountDiscrepancyEvent,
  StockCountDto,
  StockCountKind,
  StockCountLineDto,
  StockCountListQueryDto,
  StockCountPageDto,
  StockCountRecordLineDto,
  StockCountStatus,
  StockCountSummaryDto,
  StockCountTotalsDto,
} from '@app/common';
import { AdminInventoryQueryService } from './admin-inventory-query.service';
import { InventoryService } from './inventory.service';

/** Kunlik avtomatik vazifa — yetakchi qulf nomi. */
const LEADER = 'inventory-stock-count-daily';

interface CountRow {
  id: string;
  warehouseId: string;
  kind: StockCountKind;
  status: StockCountStatus;
  createdAt: Date;
  createdBy: string | null;
  closedAt: Date | null;
  closedBy: string | null;
  closeReason: string | null;
  notifiedAt: Date | null;
}

interface LineRow {
  id: string;
  variantId: string;
  cell: string | null;
  snapshotOnHand: number;
  counted: number | null;
  expected: number | null;
  countedAt: Date | null;
  adjusted: number | null;
}

const COUNT_COLUMNS = `
  id::text, warehouse_id::text AS "warehouseId", kind, status, created_at AS "createdAt",
  created_by::text AS "createdBy", closed_at AS "closedAt", closed_by::text AS "closedBy",
  close_reason AS "closeReason", notified_at AS "notifiedAt"`;

const LINE_COLUMNS = `
  id::text, variant_id::text AS "variantId", cell, snapshot_on_hand AS "snapshotOnHand", counted, expected,
  counted_at AS "countedAt", adjusted`;

/** Kiritish xatosi — 400 `details[field]`. */
const fieldError = (field: string, error: string) =>
  new BadRequestException({ message: error, details: [{ field, error }] });

export const stockCountNumber = (id: string) => `INV-${id.padStart(6, '0')}`;

const iso = (value: Date | null) => (value ? value.toISOString() : null);

/** |farq| / kutilgan × 100, 2 xona; kutilgan 0 — null (farq bo‘lsa chegaradan oshgan hisoblanadi). */
const percent = (diff: number, expected: number) =>
  expected > 0 ? Math.round((Math.abs(diff) / expected) * 10_000) / 100 : null;

const lineOverLimit = (diff: number, expected: number) =>
  diff !== 0 &&
  (expected <= 0 ||
    (Math.abs(diff) / expected) * 100 > STOCK_COUNT_ALERT_PERCENT);

function lineView(
  row: LineRow,
): Omit<StockCountLineDto, 'sku' | 'productName'> {
  const counted = row.counted === null ? null : Number(row.counted);
  const expected = row.expected === null ? null : Number(row.expected);
  const diff =
    counted === null || expected === null ? null : counted - expected;
  return {
    variantId: row.variantId,
    cell: row.cell,
    snapshotOnHand: Number(row.snapshotOnHand),
    counted,
    expected,
    movedSinceSnapshot:
      expected === null ? null : expected - Number(row.snapshotOnHand),
    diff,
    diffPercent: diff === null ? null : percent(diff, expected!),
    overLimit: diff !== null && lineOverLimit(diff, expected!),
    countedAt: iso(row.countedAt),
    adjusted: row.adjusted === null ? null : Number(row.adjusted),
  };
}

function totalsOf(lines: LineRow[]): StockCountTotalsDto {
  const views = lines.map(lineView);
  const counted = views.filter((line) => line.diff !== null);
  const expected = counted.reduce((sum, line) => sum + line.expected!, 0);
  const diffQuantity = counted.reduce(
    (sum, line) => sum + Math.abs(line.diff!),
    0,
  );
  const linesOverLimit = counted.filter((line) => line.overLimit).length;
  const totalOver =
    diffQuantity > 0 &&
    (expected <= 0 ||
      (diffQuantity / expected) * 100 > STOCK_COUNT_ALERT_PERCENT);
  return {
    lines: views.length,
    countedLines: counted.length,
    expected,
    counted: counted.reduce((sum, line) => sum + line.counted!, 0),
    diffQuantity,
    diffPercent: percent(diffQuantity, expected),
    linesOverLimit,
    overLimit: linesOverLimit > 0 || totalOver,
  };
}

/**
 * BE-97 (TZ 6.6 OMB-7): HQ ombor inventarizatsiyasi (tartib — libs/common `stock-count.dto.ts`).
 *
 * Sanash band qilish va topshirishni to‘xtatmaydi: vazifa ochilganda qoldiq faqat o‘qiladi (snapshot), kiritishda
 * kutilgan qoldiq — o‘sha paytdagi tizim qoldig‘i (snapshot + keyingi harakatlar). Qoldiq faqat yopishda, mavjud
 * `adjust` amali orqali o‘zgaradi (qator uchun idempotent kalit `stock-count:<vazifa>:<qator>` — yopish yarim yo‘lda
 * uzilsa, qayta yopish ikkinchi tuzatish yozmaydi).
 */
@Injectable()
export class StockCountService {
  private readonly logger = new Logger(StockCountService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly inventory: InventoryService,
    private readonly queries: AdminInventoryQueryService,
  ) {}

  /**
   * Har kuni 07:00 (Toshkent) [taklif]: oyning 1-kuni — to‘liq, boshqa kunlar — tanlab sanash vazifasi. Omborda ochiq
   * vazifa bo‘lsa yoki bugun avtomatik vazifa ochilgan bo‘lsa — yangisi ochilmaydi.
   */
  @Cron('0 0 7 * * *', { name: LEADER, timeZone: 'Asia/Tashkent' })
  async daily(): Promise<void> {
    const run = await runAsLeader(this.dataSource, LEADER, () =>
      this.openDaily(),
    );
    if (run.ran && run.result)
      this.logger.log(
        `Inventarizatsiya ${run.result.number} (${run.result.kind}) ochildi: ${run.result.totals.lines} SKU`,
      );
  }

  /** Avtomatik vazifa (cron); ochilmasa — null. */
  async openDaily(): Promise<StockCountDto | null> {
    const warehouseId = await this.inventory.hqWarehouseId();
    const [state] = (await this.dataSource.query(
      `SELECT EXISTS (SELECT 1 FROM inventory.stock_count WHERE warehouse_id = $1 AND status = 'OPEN') AS open,
              EXISTS (SELECT 1 FROM inventory.stock_count
                       WHERE warehouse_id = $1 AND created_by IS NULL
                         AND (created_at AT TIME ZONE 'Asia/Tashkent')::date
                           = (now() AT TIME ZONE 'Asia/Tashkent')::date) AS today,
              extract(day FROM now() AT TIME ZONE 'Asia/Tashkent')::int AS day`,
      [warehouseId],
    )) as Array<{ open: boolean; today: boolean; day: number }>;
    if (state.open || state.today) return null;
    return this.create(
      {
        kind: state.day === 1 ? StockCountKind.FULL : StockCountKind.SAMPLE,
      },
      null,
    );
  }

  async create(
    input: CreateStockCountDto,
    actorId: string | null,
  ): Promise<StockCountDto> {
    if (
      input.kind !== StockCountKind.FULL &&
      input.kind !== StockCountKind.SAMPLE
    )
      throw fieldError('kind', 'kind: FULL yoki SAMPLE');
    if (input.kind === StockCountKind.FULL && input.size !== undefined)
      throw fieldError('size', 'size faqat tanlab sanashda (SAMPLE)');
    const size = input.size ?? STOCK_COUNT_SAMPLE_SIZE;
    if (!Number.isInteger(size) || size < 1 || size > 200)
      throw fieldError('size', 'size 1..200 bo‘lishi kerak');
    const warehouseId = await this.inventory.hqWarehouseId();

    const id = await this.dataSource.transaction(async (manager) => {
      await manager.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [`inventory-stock-count:${warehouseId}`],
      );
      const [open] = (await manager.query(
        `SELECT id::text FROM inventory.stock_count WHERE warehouse_id = $1 AND status = 'OPEN'`,
        [warehouseId],
      )) as Array<{ id: string }>;
      if (open)
        throw BusinessException.conflict(
          `Omborda ochiq inventarizatsiya bor: ${stockCountNumber(open.id)}`,
        );
      const [count] = (await manager.query(
        `INSERT INTO inventory.stock_count (warehouse_id, kind, created_by) VALUES ($1, $2, $3) RETURNING id::text`,
        [warehouseId, input.kind, actorId],
      )) as Array<{ id: string }>;
      // Snapshot: qoldiq faqat o‘qiladi (qulfsiz). Tanlab — eng uzoq sanalmagan SKU lar (hech sanalmagani birinchi).
      const inserted = (await manager.query(
        `INSERT INTO inventory.stock_count_line
                (count_id, stock_id, variant_id, cell, snapshot_on_hand, snapshot_movement_id)
         SELECT $1, s.id, s.variant_id, s.cell, s.quantity_on_hand,
                COALESCE((SELECT max(m.id) FROM inventory.stock_movement m WHERE m.stock_id = s.id), 0)
           FROM inventory.stock s
          WHERE s.warehouse_id = $2 AND s.is_deleted = false
            AND (s.quantity_on_hand > 0 OR s.quantity_reserved > 0)
          ORDER BY CASE WHEN $3 THEN NULL ELSE
                     (SELECT max(l.counted_at) FROM inventory.stock_count_line l WHERE l.stock_id = s.id)
                   END ASC NULLS FIRST,
                   s.id
          LIMIT CASE WHEN $3 THEN NULL ELSE $4::int END
         RETURNING id`,
        [count.id, warehouseId, input.kind === StockCountKind.FULL, size],
      )) as unknown[];
      if (!inserted.length)
        throw BusinessException.invalidState('Omborda sanaladigan qoldiq yo‘q');
      return count.id;
    });
    return this.get(id);
  }

  async list(query: StockCountListQueryDto = {}): Promise<StockCountPageDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const status = query.status ?? null;
    const [{ total }] = (await this.dataSource.query(
      `SELECT count(*)::int AS total FROM inventory.stock_count WHERE ($1::text IS NULL OR status = $1)`,
      [status],
    )) as Array<{ total: number }>;
    const counts = (await this.dataSource.query(
      `SELECT ${COUNT_COLUMNS} FROM inventory.stock_count
        WHERE ($1::text IS NULL OR status = $1)
        ORDER BY id DESC OFFSET $2 LIMIT $3`,
      [status, (page - 1) * limit, limit],
    )) as CountRow[];
    const lines = counts.length
      ? ((await this.dataSource.query(
          `SELECT count_id::text AS "countId", ${LINE_COLUMNS}
             FROM inventory.stock_count_line WHERE count_id = ANY($1::bigint[])`,
          [counts.map((count) => count.id)],
        )) as Array<LineRow & { countId: string }>)
      : [];
    return {
      items: counts.map((count) =>
        this.summary(
          count,
          lines.filter((line) => line.countId === count.id),
        ),
      ),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async get(id: string): Promise<StockCountDto> {
    const count = await this.findCount(this.dataSource.manager, id);
    const lines = await this.lines(this.dataSource.manager, id);
    const { info } = await this.queries.variantInfo(
      lines.map((line) => line.variantId),
    );
    return {
      ...this.summary(count, lines),
      lines: lines.map((line) => ({
        ...lineView(line),
        sku: info(line.variantId).sku,
        productName: info(line.variantId).productName,
      })),
    };
  }

  /**
   * Omborchi sanaganini kiritadi (qayta kiritish — ustiga yoziladi). Kutilgan = kiritish paytidagi tizim qoldig‘i.
   * Hamma qator sanalgach farq chegaradan oshsa — admin va superadminga xabar (outbox, vazifaga bir marta).
   */
  async record(
    id: string,
    lines: StockCountRecordLineDto[],
    actorId: string,
  ): Promise<StockCountDto> {
    const seen = new Set<string>();
    for (const line of lines) {
      const variantId = String(line.variantId);
      if (seen.has(variantId))
        throw fieldError('lines', `variantId ${variantId} ikki marta berilgan`);
      seen.add(variantId);
      if (!Number.isInteger(line.counted) || line.counted < 0)
        throw fieldError(
          'lines',
          'counted manfiy bo‘lmagan butun son bo‘lishi kerak',
        );
    }
    await this.dataSource.transaction(async (manager) => {
      const count = await this.findCount(manager, id, true);
      this.assertOpen(count);
      for (const line of lines) {
        const updated = (await manager.query(
          `UPDATE inventory.stock_count_line l
              SET counted = $3, counted_at = now(), counted_by = $4,
                  expected = (SELECT s.quantity_on_hand FROM inventory.stock s WHERE s.id = l.stock_id)
            WHERE l.count_id = $1 AND l.variant_id = $2
            RETURNING l.id`,
          [id, line.variantId, line.counted, actorId],
        )) as [unknown[], number];
        if (!updated[1])
          throw fieldError(
            'lines',
            `variantId ${line.variantId} bu inventarizatsiyada yo‘q`,
          );
      }
      const all = await this.lines(manager, id);
      const totals = totalsOf(all);
      if (
        count.notifiedAt ||
        totals.countedLines < totals.lines ||
        !totals.overLimit
      )
        return;
      const event: StockCountDiscrepancyEvent = {
        eventId: `stock-count:${id}:discrepancy`,
        countId: id,
        number: stockCountNumber(id),
        kind: count.kind,
        linesOverLimit: totals.linesOverLimit,
        diffQuantity: totals.diffQuantity,
        diffPercent: totals.diffPercent,
      };
      await recordOutboxEvent(manager, 'inventory', {
        aggregateType: 'stock_count',
        aggregateId: id,
        eventType: STOCK_COUNT_DISCREPANCY_EVENT,
        payload: event,
      });
      await manager.query(
        'UPDATE inventory.stock_count SET notified_at = now() WHERE id = $1',
        [id],
      );
    });
    return this.get(id);
  }

  /**
   * Farqni tasdiqlash: hamma qator sanalgan bo‘lishi shart; farqli har qatorga `ADJUST` (miqdor = farq, sabab bilan).
   * Kamomad yaxshi tovardan yoziladi (`goodStock`) [taklif] — muddati o‘tgan partiyani admin alohida tuzatadi.
   */
  async close(
    id: string,
    reason: string,
    actorId: string,
  ): Promise<StockCountDto> {
    const text = String(reason ?? '').trim();
    if (text.length < 3) throw fieldError('reason', 'Sabab kamida 3 belgi');
    await this.dataSource.transaction(async (manager) => {
      const count = await this.findCount(manager, id, true);
      this.assertOpen(count);
      const lines = await this.lines(manager, id);
      const missing = lines.filter((line) => line.counted === null).length;
      if (missing)
        throw BusinessException.invalidState(
          `${missing} ta SKU hali sanalmagan`,
        );
      for (const line of lines) {
        const diff = Number(line.counted) - Number(line.expected);
        if (diff === 0 || line.adjusted !== null) continue;
        try {
          await this.inventory.adjust({
            variantId: line.variantId,
            warehouseId: count.warehouseId,
            quantityDelta: diff,
            goodStock: diff < 0,
            reason: `Inventarizatsiya ${stockCountNumber(id)}: ${text}`,
            actorId,
            idempotencyKey: `stock-count:${id}:${line.id}`,
          });
        } catch (error) {
          if (error instanceof BusinessException) {
            const message = String(
              (error.getResponse() as { message?: unknown })?.message ??
                error.message,
            );
            throw BusinessException.invalidState(
              `Variant ${line.variantId}: ${message}`,
            );
          }
          throw error;
        }
        await manager.query(
          'UPDATE inventory.stock_count_line SET adjusted = $2, adjusted_at = now() WHERE id = $1',
          [line.id, diff],
        );
      }
      await manager.query(
        `UPDATE inventory.stock_count SET status = 'CLOSED', closed_at = now(), closed_by = $2, close_reason = $3
          WHERE id = $1`,
        [id, actorId, text],
      );
    });
    return this.get(id);
  }

  /** Bekor qilish — qoldiq o‘zgarmaydi. */
  async cancel(
    id: string,
    reason: string,
    actorId: string,
  ): Promise<StockCountDto> {
    const text = String(reason ?? '').trim();
    if (text.length < 3) throw fieldError('reason', 'Sabab kamida 3 belgi');
    await this.dataSource.transaction(async (manager) => {
      this.assertOpen(await this.findCount(manager, id, true));
      await manager.query(
        `UPDATE inventory.stock_count SET status = 'CANCELLED', closed_at = now(), closed_by = $2, close_reason = $3
          WHERE id = $1`,
        [id, actorId, text],
      );
    });
    return this.get(id);
  }

  private summary(count: CountRow, lines: LineRow[]): StockCountSummaryDto {
    return {
      id: count.id,
      number: stockCountNumber(count.id),
      kind: count.kind,
      status: count.status,
      createdAt: count.createdAt.toISOString(),
      createdBy: count.createdBy,
      closedAt: iso(count.closedAt),
      closedBy: count.closedBy,
      closeReason: count.closeReason,
      notifiedAt: iso(count.notifiedAt),
      totals: totalsOf(lines),
    };
  }

  private assertOpen(count: CountRow): void {
    if (count.status !== StockCountStatus.OPEN)
      throw BusinessException.invalidState(
        `${stockCountNumber(count.id)} yopilgan yoki bekor qilingan`,
      );
  }

  private async findCount(
    manager: EntityManager,
    id: string,
    lock = false,
  ): Promise<CountRow> {
    if (!/^[1-9]\d{0,18}$/.test(String(id)))
      throw new NotFoundException('Inventarizatsiya topilmadi');
    const [count] = (await manager.query(
      `SELECT ${COUNT_COLUMNS} FROM inventory.stock_count WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [id],
    )) as CountRow[];
    if (!count) throw new NotFoundException('Inventarizatsiya topilmadi');
    return count;
  }

  private lines(manager: EntityManager, id: string): Promise<LineRow[]> {
    return manager.query(
      `SELECT ${LINE_COLUMNS} FROM inventory.stock_count_line
        WHERE count_id = $1 ORDER BY cell ASC NULLS LAST, variant_id`,
      [id],
    ) as Promise<LineRow[]>;
  }
}
