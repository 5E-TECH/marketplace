import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  CATALOG_VARIANT_BY_CODE,
  CatalogVariantByCode,
  CELL_MOVE_REFERENCE,
  RmqClient,
  sendRpc,
  SKU_LABEL_DEFAULT,
  SKU_LABEL_LIMITS,
  SKU_LABEL_MAX_COPIES,
  SKU_LOOKUP_MOVEMENTS,
  StockMovementType,
  WarehouseCellItem,
  WarehouseCellPage,
  WarehouseCellView,
  WarehouseCodeLookup,
  WarehouseOwnerType,
  WarehouseSkuCellQty,
  WarehouseSkuLot,
  WarehouseSkuMovement,
  WarehouseSkuView,
  WAREHOUSE_ZONE,
} from '@app/common';
import { DataSource, EntityManager } from 'typeorm';
import { code128Encodable } from './code128';
import { lockStock, saveMovement } from './inventory.helpers';
import { renderSkuLabel } from './sku-label-pdf';
import { TODAY_SQL } from './stock-lots';
import {
  CellRow,
  cellCode,
  defaultZone,
  findCell,
  PLACEMENT_SQL,
  setPlacement,
  trimPlacements,
} from './warehouse-cells';

const ID = /^[1-9]\d{0,18}$/;
const SKU_LABEL_SETTING = 'sku_label';
const PG_UNIQUE_VIOLATION = '23505';

type VariantInfo = Omit<CatalogVariantByCode, 'wholesalerId'> & {
  wholesalerId?: string;
};

interface CellStatRow {
  id: string;
  code: string;
  zone: string | null;
  isActive: boolean;
  quantity: number;
  skuCount: number;
  createdAt: Date;
  updatedAt: Date;
}

interface PlacementRow {
  variantId: string;
  cellId: string;
  code: string;
  zone: string | null;
  quantity: number;
  primary: boolean;
}

interface LotRow extends WarehouseSkuLot {
  variantId: string;
}

/**
 * BE-59 (TZ 6.6 OMB-2): omborchi tovar yoki yacheyka kodini skanerlaydi — qoldiq, band, partiyalar, muddat va joy;
 * tovarni yacheykalar orasida ko‘chiradi (qoldiq o‘zgarmaydi, harakat jurnalida `TRANSFER`); shtrix-kodi yo‘q
 * tovarga SKU yorlig‘i (Code128) chop etadi. Yacheyka ma’lumotnomasi — HQ ombor (BE-16: ombor bitta).
 */
@Injectable()
export class WarehouseSkuService {
  private readonly logger = new Logger(WarehouseSkuService.name);

  constructor(
    private readonly dataSource: DataSource,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
  ) {}

  /**
   * Kod skani (TC1, TC2, TC6): `type` berilmasa — avval yacheyka, keyin SKU yoki shtrix-kod (aniq moslik, catalog).
   * Hech biri bo‘lmasa — 404 `CODE_NOT_FOUND`; shtrix-kod bir nechta tovarda bo‘lsa — 409 `AMBIGUOUS_CODE`.
   */
  async lookup(input: {
    code: string;
    type?: 'sku' | 'cell';
  }): Promise<WarehouseCodeLookup> {
    const code = String(input?.code ?? '').trim();
    if (!code || code.length > 100)
      throw new BadRequestException('Kod bo‘sh yoki juda uzun');
    const warehouseId = await this.hqWarehouseId(this.dataSource.manager);
    if (input?.type !== 'sku') {
      const cell = await findCell(this.dataSource.manager, warehouseId, code);
      if (cell) {
        const [view] = await this.cellStats(warehouseId, { id: cell.id });
        return {
          type: 'CELL',
          code,
          cell: view,
          items: await this.cellItems(warehouseId, cell),
        };
      }
    }
    if (input?.type !== 'cell') {
      const variants = await sendRpc<CatalogVariantByCode[]>(
        this.catalog,
        { cmd: CATALOG_VARIANT_BY_CODE },
        { code },
      );
      if (variants.length > 1)
        throw new ConflictException({
          message: `«${code}» bir nechta tovarda bor (${variants.map((v) => v.sku).join(', ')}) — SKU ni skanerlang`,
          errorCode: 'AMBIGUOUS_CODE',
        });
      if (variants.length === 1)
        return {
          type: 'SKU',
          code,
          sku: await this.skuView(warehouseId, variants[0]),
        };
    }
    throw new NotFoundException({
      message: `Kod topilmadi: «${code}» — bunday ${
        input?.type === 'cell'
          ? 'yacheyka'
          : input?.type === 'sku'
            ? 'SKU yoki shtrix-kod'
            : 'SKU, shtrix-kod yoki yacheyka'
      } yo‘q`,
      errorCode: 'CODE_NOT_FOUND',
    });
  }

  /**
   * Ko‘chirish (TC3, mezon 2 va 4): `fromCell` dagi donadan `quantity` ni `toCell` ga. Qoldiq (`stock`) o‘zgarmaydi;
   * jurnalda `TRANSFER` (`CELL_MOVE`, `reference_id` — qabul qilgan yacheyka). `lotId` berilsa — partiya ham ko‘chadi
   * (qisman — partiya bo‘linadi: muddat, partiya raqami va postavka qatori saqlanadi); berilmasa partiyalar o‘z
   * yacheykasida qoladi.
   */
  async move(input: {
    variantId: string;
    fromCell: string;
    toCell: string;
    quantity: number;
    lotId?: string;
    actorId: string;
  }): Promise<WarehouseSkuView> {
    const variantId = this.id(input?.variantId, 'Variant');
    const actorId = this.id(input?.actorId, 'Foydalanuvchi');
    const fromCode = cellCode(input?.fromCell, 'fromCell');
    const toCode = cellCode(input?.toCell, 'toCell');
    const quantity = Number(input?.quantity);
    if (!Number.isSafeInteger(quantity) || quantity <= 0)
      throw new BadRequestException('Soni — musbat butun son');
    if (fromCode === toCode)
      throw new BadRequestException('Yacheykalar bir xil — ko‘chirish yo‘q');
    const lotId =
      input?.lotId === undefined || input.lotId === null
        ? null
        : this.id(input.lotId, 'Partiya');
    const warehouseId = await this.dataSource.transaction(async (manager) => {
      const warehouseId = await this.hqWarehouseId(manager);
      const stock = await lockStock(manager, variantId, warehouseId);
      if (!stock)
        throw new NotFoundException({
          message: 'Bu tovar omborda yo‘q',
          errorCode: 'SKU_NOT_IN_STOCK',
        });
      const from = await this.cellOrFail(manager, warehouseId, fromCode);
      const to = await this.cellOrFail(manager, warehouseId, toCode);
      if (!to.isActive)
        throw new ConflictException({
          message: `Yacheyka ${to.code} faol emas — unga joylab bo‘lmaydi`,
          errorCode: 'CELL_INACTIVE',
        });
      const others = await trimPlacements(manager, stock);
      const primary = await findCell(manager, warehouseId, stock.cell ?? '');
      const inOthers = (cellId: string) =>
        others.find((row) => row.cellId === cellId)?.quantity ?? 0;
      const primaryQty =
        stock.quantityOnHand - others.reduce((s, row) => s + row.quantity, 0);
      const fromIsPrimary = primary?.id === from.id;
      const toIsPrimary = primary?.id === to.id;
      const inFrom = fromIsPrimary ? primaryQty : inOthers(from.id);
      if (quantity > inFrom)
        throw new ConflictException({
          message: `${from.code} da bu tovardan ${inFrom} dona bor — ${quantity} ko‘chirib bo‘lmaydi`,
          errorCode: 'INSUFFICIENT_IN_CELL',
        });
      if (lotId)
        await this.moveLot(manager, {
          lotId,
          stock,
          from,
          to,
          primary,
          quantity,
        });
      if (!fromIsPrimary)
        await setPlacement(manager, stock.id, from.id, inFrom - quantity);
      if (!toIsPrimary)
        await setPlacement(
          manager,
          stock.id,
          to.id,
          inOthers(to.id) + quantity,
        );
      await saveMovement(
        manager,
        stock,
        StockMovementType.TRANSFER,
        quantity,
        `Yacheyka ${from.code} → ${to.code}${lotId ? ` (partiya #${lotId})` : ''}`,
        actorId,
        CELL_MOVE_REFERENCE,
        to.id,
      );
      return warehouseId;
    });
    const [info] = await this.variantDetails([variantId]);
    return this.skuView(warehouseId, info ?? this.unknownVariant(variantId));
  }

  /**
   * SKU yorlig‘i PDF (TC4, TC8): Code128 — yig‘ish skaneri taniydigan kod (BE-19: shtrix-kod bo‘lsa — u, bo‘lmasa
   * SKU), matnda SKU, nom va yacheyka. O‘lcham — sozlamadan (sukut 100×60 mm).
   */
  async label(input: {
    variantId: string;
    copies?: number;
    cell?: string;
  }): Promise<{ fileName: string; contentType: string; base64: string }> {
    const variantId = this.id(input?.variantId, 'Variant');
    const copies = input?.copies === undefined ? 1 : Number(input.copies);
    if (
      !Number.isSafeInteger(copies) ||
      copies < 1 ||
      copies > SKU_LABEL_MAX_COPIES
    )
      throw new BadRequestException(`Nusxalar soni 1–${SKU_LABEL_MAX_COPIES}`);
    const [info] = await this.variantDetails([variantId]);
    if (!info)
      throw new NotFoundException({
        message: 'Tovar katalogda topilmadi',
        errorCode: 'SKU_NOT_FOUND',
      });
    const scanCode = this.scanCode(info);
    if (!scanCode || !code128Encodable(scanCode))
      throw new BadRequestException({
        message: `«${scanCode ?? ''}» Code128 ga sig‘maydi: 1–48 belgi, lotin harf, raqam va ASCII belgilar`,
        errorCode: 'CODE_NOT_ENCODABLE',
      });
    const warehouseId = await this.hqWarehouseId(this.dataSource.manager);
    let cell: string | null;
    if (input?.cell) {
      const found = await this.cellOrFail(
        this.dataSource.manager,
        warehouseId,
        cellCode(input.cell),
      );
      cell = found.code;
    } else {
      cell = (await this.skuView(warehouseId, info, { light: true })).cell;
    }
    const size = await this.labelSettings();
    const pdf = await renderSkuLabel(
      {
        scanCode,
        sku: info.sku,
        productName: info.productName,
        variantName: info.variantName,
        cell,
      },
      { ...size, copies },
    );
    return {
      fileName: `sku-${info.sku.replace(/[^A-Za-z0-9_-]+/g, '_')}.pdf`,
      contentType: 'application/pdf',
      base64: pdf.toString('base64'),
    };
  }

  async labelSettings(): Promise<{ widthMm: number; heightMm: number }> {
    const [row] = (await this.dataSource.query(
      `SELECT value FROM inventory.warehouse_setting WHERE key = $1`,
      [SKU_LABEL_SETTING],
    )) as Array<{ value: { widthMm?: unknown; heightMm?: unknown } }>;
    const valid = (value: unknown, fallback: number) =>
      Number.isInteger(value) &&
      (value as number) >= SKU_LABEL_LIMITS.min &&
      (value as number) <= SKU_LABEL_LIMITS.max
        ? (value as number)
        : fallback;
    return {
      widthMm: valid(row?.value?.widthMm, SKU_LABEL_DEFAULT.widthMm),
      heightMm: valid(row?.value?.heightMm, SKU_LABEL_DEFAULT.heightMm),
    };
  }

  /** Yorliq o‘lchami — printer (EQ-07) tanlanganda o‘zgaradi; faqat ADMIN, SUPERADMIN (gateway). */
  async setLabelSettings(input: {
    widthMm: number;
    heightMm: number;
    actorId: string;
  }): Promise<{ widthMm: number; heightMm: number }> {
    const actorId = this.id(input?.actorId, 'Foydalanuvchi');
    const size = {
      widthMm: Number(input?.widthMm),
      heightMm: Number(input?.heightMm),
    };
    for (const value of Object.values(size))
      if (
        !Number.isInteger(value) ||
        value < SKU_LABEL_LIMITS.min ||
        value > SKU_LABEL_LIMITS.max
      )
        throw new BadRequestException(
          `Yorliq o‘lchami ${SKU_LABEL_LIMITS.min}–${SKU_LABEL_LIMITS.max} mm, butun son`,
        );
    await this.dataSource.query(
      `INSERT INTO inventory.warehouse_setting (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [SKU_LABEL_SETTING, JSON.stringify(size), actorId],
    );
    return size;
  }

  async cells(query: {
    search?: string;
    zone?: string;
    active?: boolean;
    page?: number;
    limit?: number;
  }): Promise<WarehouseCellPage> {
    const page = Math.max(1, Number(query?.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(query?.limit) || 50));
    const warehouseId = await this.hqWarehouseId(this.dataSource.manager);
    const search = query?.search?.trim();
    const filter = {
      search: search
        ? `%${search.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
        : null,
      zone: query?.zone?.trim() || null,
      active: typeof query?.active === 'boolean' ? query.active : null,
    };
    const [{ total }] = (await this.dataSource.query(
      `SELECT COUNT(*)::int AS total FROM inventory.warehouse_cell c
        WHERE c.warehouse_id = $1 AND ($2::text IS NULL OR c.code ILIKE $2)
          AND ($3::text IS NULL OR upper(c.zone) = upper($3)) AND ($4::boolean IS NULL OR c.is_active = $4)`,
      [warehouseId, filter.search, filter.zone, filter.active],
    )) as Array<{ total: number }>;
    const items = await this.cellStats(warehouseId, {
      ...filter,
      offset: (page - 1) * limit,
      limit,
    });
    return { items, total, page, limit };
  }

  /** Yangi yacheyka (TC7): kod takrori (katta-kichik harf farqsiz) — 409 `CELL_EXISTS`. */
  async createCell(input: {
    code: string;
    zone?: string;
    actorId: string;
  }): Promise<WarehouseCellView> {
    const actorId = this.id(input?.actorId, 'Foydalanuvchi');
    const code = cellCode(input?.code);
    const zone = this.zone(input?.zone) ?? defaultZone(code);
    const warehouseId = await this.hqWarehouseId(this.dataSource.manager);
    const [row] = await this.unique(
      code,
      () =>
        this.dataSource.query(
          `INSERT INTO inventory.warehouse_cell (warehouse_id, code, zone, created_by)
           VALUES ($1, $2, $3, $4) RETURNING id::text`,
          [warehouseId, code, zone, actorId],
        ) as Promise<Array<{ id: string }>>,
    );
    const [view] = await this.cellStats(warehouseId, { id: row.id });
    return view;
  }

  /**
   * Yacheyka tahriri: kod (takrori — 409; SKU larning asosiy yacheykasi ham yangilanadi), zona, faollik.
   * Nofaol yacheykaga ko‘chirish va qabul bo‘lmaydi; undagi tovar joyida qoladi.
   */
  async updateCell(input: {
    id: string;
    code?: string;
    zone?: string;
    isActive?: boolean;
  }): Promise<WarehouseCellView> {
    const id = this.id(input?.id, 'Yacheyka');
    const code = input?.code === undefined ? undefined : cellCode(input.code);
    const zone = input?.zone === undefined ? undefined : this.zone(input.zone);
    if (input?.isActive !== undefined && typeof input.isActive !== 'boolean')
      throw new BadRequestException('isActive — true yoki false');
    const warehouseId = await this.dataSource.transaction(async (manager) => {
      const [cell] = (await manager.query(
        `SELECT id::text, code, warehouse_id::text AS "warehouseId" FROM inventory.warehouse_cell WHERE id = $1 FOR UPDATE`,
        [id],
      )) as Array<Pick<CellRow, 'id' | 'code'> & { warehouseId: string }>;
      if (!cell)
        throw new NotFoundException({
          message: 'Yacheyka topilmadi',
          errorCode: 'CELL_NOT_FOUND',
        });
      if (code !== undefined && code !== cell.code) {
        await this.unique(code, () =>
          manager.query(
            `UPDATE inventory.warehouse_cell SET code = $2, updated_at = now() WHERE id = $1`,
            [id, code],
          ),
        );
        await manager.query(
          `UPDATE inventory.stock SET cell = $3, updated_at = now()
            WHERE warehouse_id = $1 AND upper(btrim(cell)) = upper($2)`,
          [cell.warehouseId, cell.code, code],
        );
      }
      if (zone !== undefined || input?.isActive !== undefined)
        await manager.query(
          `UPDATE inventory.warehouse_cell
              SET zone = CASE WHEN $2 THEN $3 ELSE zone END, is_active = COALESCE($4, is_active), updated_at = now()
            WHERE id = $1`,
          [id, zone !== undefined, zone ?? null, input?.isActive ?? null],
        );
      return cell.warehouseId;
    });
    const [view] = await this.cellStats(warehouseId, { id });
    return view;
  }

  private async moveLot(
    manager: EntityManager,
    input: {
      lotId: string;
      stock: { variantId: string; warehouseId: string };
      from: CellRow;
      to: CellRow;
      primary: CellRow | null;
      quantity: number;
    },
  ): Promise<void> {
    const [lot] = (await manager.query(
      `SELECT id::text, quantity, cell_id::text AS "cellId" FROM inventory.stock_lot
        WHERE id = $1 AND variant_id = $2 AND warehouse_id = $3 FOR UPDATE`,
      [input.lotId, input.stock.variantId, input.stock.warehouseId],
    )) as Array<{ id: string; quantity: number; cellId: string | null }>;
    if (!lot || lot.quantity <= 0)
      throw new NotFoundException({
        message: 'Bu tovarda bunday partiya yo‘q',
        errorCode: 'LOT_NOT_FOUND',
      });
    const lotCell = lot.cellId ?? input.primary?.id ?? null;
    if (lotCell !== input.from.id)
      throw new ConflictException({
        message: `Partiya #${lot.id} ${input.from.code} da emas`,
        errorCode: 'LOT_NOT_IN_CELL',
      });
    if (input.quantity > lot.quantity)
      throw new ConflictException({
        message: `Partiyada ${lot.quantity} dona — ${input.quantity} ko‘chirib bo‘lmaydi`,
        errorCode: 'INSUFFICIENT_IN_LOT',
      });
    if (input.quantity === lot.quantity) {
      await manager.query(
        `UPDATE inventory.stock_lot SET cell_id = $2, updated_at = now() WHERE id = $1`,
        [lot.id, input.to.id],
      );
      return;
    }
    await manager.query(
      `UPDATE inventory.stock_lot SET quantity = quantity - $2, updated_at = now() WHERE id = $1`,
      [lot.id, input.quantity],
    );
    await manager.query(
      `INSERT INTO inventory.stock_lot
         (variant_id, warehouse_id, shipment_item_id, batch, expiry_date, sellable_until, quantity, notified_at, cell_id,
          created_at)
       SELECT variant_id, warehouse_id, shipment_item_id, batch, expiry_date, sellable_until, $2, notified_at, $3,
              created_at
         FROM inventory.stock_lot WHERE id = $1`,
      [lot.id, input.quantity, input.to.id],
    );
  }

  private async skuView(
    warehouseId: string,
    info: VariantInfo,
    options: { light?: boolean } = {},
  ): Promise<WarehouseSkuView> {
    const variantId = String(info.variantId);
    const manager = this.dataSource.manager;
    const [stock] = (await manager.query(
      `SELECT id::text, quantity_on_hand AS "onHand", quantity_reserved AS reserved, cell
         FROM inventory.stock WHERE variant_id = $1 AND warehouse_id = $2`,
      [variantId, warehouseId],
    )) as Array<{
      id: string;
      onHand: number;
      reserved: number;
      cell: string | null;
    }>;
    const placements = stock
      ? await this.placements(warehouseId, { variantIds: [variantId] })
      : [];
    const cells: WarehouseSkuCellQty[] = placements.map((row) => ({
      code: row.code,
      zone: row.zone,
      quantity: row.quantity,
      primary: row.primary,
    }));
    const lots = options.light
      ? []
      : await this.lots(warehouseId, { variantIds: [variantId] });
    const blocked = lots
      .filter((lot) => lot.blocked)
      .reduce((sum, lot) => sum + lot.quantity, 0);
    const onHand = Number(stock?.onHand ?? 0);
    const reserved = Number(stock?.reserved ?? 0);
    return {
      variantId,
      productId: info.productId ? String(info.productId) : null,
      productName: info.productName ?? null,
      variantName: info.variantName ?? null,
      sku: info.sku ?? null,
      barcode: info.barcode ?? null,
      scanCode: this.scanCode(info),
      onHand,
      reserved,
      blocked,
      available: Math.max(0, onHand - reserved - blocked),
      cell: this.mainCell(cells, stock?.cell ?? null),
      cells,
      lots: lots.map(({ variantId: _variantId, ...lot }) => lot),
      movements: stock && !options.light ? await this.movements(stock.id) : [],
    };
  }

  /** Yig‘ish ro‘yxati bilan bir xil: asosiy yacheykada dona bo‘lsa — u, bo‘lmasa eng ko‘p dona turgan yacheyka. */
  private mainCell(
    cells: WarehouseSkuCellQty[],
    fallback: string | null,
  ): string | null {
    const stocked = cells
      .filter((cell) => cell.quantity > 0)
      .sort(
        (a, b) =>
          Number(b.primary) - Number(a.primary) || b.quantity - a.quantity,
      );
    return (
      stocked[0]?.code ?? cells.find((cell) => cell.primary)?.code ?? fallback
    );
  }

  private async cellItems(
    warehouseId: string,
    cell: CellRow,
  ): Promise<WarehouseCellItem[]> {
    const placements = await this.placements(warehouseId, { cellId: cell.id });
    const variantIds = [...new Set(placements.map((row) => row.variantId))];
    const lots = await this.lots(warehouseId, { variantIds, cellId: cell.id });
    const details = new Map(
      (
        await this.variantDetails(variantIds).catch((error: Error) => {
          this.logger.warn(
            `Yacheyka skani: katalog javob bermadi — ${error.message}`,
          );
          return [] as VariantInfo[];
        })
      ).map((info) => [String(info.variantId), info]),
    );
    return placements
      .filter((row) => row.quantity > 0)
      .map((row) => ({
        variantId: row.variantId,
        productName: details.get(row.variantId)?.productName ?? null,
        sku: details.get(row.variantId)?.sku ?? null,
        quantity: row.quantity,
        primary: row.primary,
        lots: lots
          .filter((lot) => lot.variantId === row.variantId)
          .map(({ variantId: _variantId, ...lot }) => lot),
      }));
  }

  private async placements(
    warehouseId: string,
    filter: { variantIds?: string[]; cellId?: string },
  ): Promise<PlacementRow[]> {
    return (
      (await this.dataSource.query(
        `SELECT p.variant_id::text AS "variantId", c.id::text AS "cellId", c.code, c.zone,
                p.qty AS quantity, p.is_primary AS primary
           FROM (${PLACEMENT_SQL}) p
           JOIN inventory.warehouse_cell c ON c.id = p.cell_id
          WHERE p.warehouse_id = $1
            AND ($2::bigint[] IS NULL OR p.variant_id = ANY($2::bigint[]))
            AND ($3::bigint IS NULL OR p.cell_id = $3)
            AND (p.qty > 0 OR p.is_primary)
          ORDER BY p.variant_id, p.is_primary DESC, c.code`,
        [warehouseId, filter.variantIds ?? null, filter.cellId ?? null],
      )) as PlacementRow[]
    ).map((row) => ({ ...row, quantity: Number(row.quantity) }));
  }

  /** Partiyalar (qoldig‘i bor): yacheykasi yozilmagani — SKU ning asosiy yacheykasida. */
  private async lots(
    warehouseId: string,
    filter: { variantIds: string[]; cellId?: string },
  ): Promise<LotRow[]> {
    if (!filter.variantIds.length) return [];
    return (await this.dataSource.query(
      `SELECT l.id::text, l.variant_id::text AS "variantId", l.batch,
              to_char(l.expiry_date, 'YYYY-MM-DD') AS "expiryDate",
              to_char(l.sellable_until, 'YYYY-MM-DD') AS "sellableUntil", l.quantity,
              COALESCE(c.code, pc.code) AS cell, l.sellable_until < ${TODAY_SQL} AS blocked
         FROM inventory.stock_lot l
         LEFT JOIN inventory.warehouse_cell c ON c.id = l.cell_id
         LEFT JOIN inventory.stock s ON s.variant_id = l.variant_id AND s.warehouse_id = l.warehouse_id
         LEFT JOIN inventory.warehouse_cell pc
           ON l.cell_id IS NULL AND pc.warehouse_id = l.warehouse_id AND upper(pc.code) = upper(btrim(s.cell))
        WHERE l.warehouse_id = $1 AND l.variant_id = ANY($2::bigint[]) AND l.quantity > 0
          AND ($3::bigint IS NULL OR COALESCE(c.id, pc.id) = $3)
        ORDER BY l.variant_id, l.expiry_date, l.id`,
      [warehouseId, filter.variantIds, filter.cellId ?? null],
    )) as LotRow[];
  }

  private async movements(stockId: string): Promise<WarehouseSkuMovement[]> {
    const rows = (await this.dataSource.query(
      `SELECT id::text, type, quantity, on_hand_after AS "onHandAfter", reason,
              reference_type AS "referenceType", reference_id::text AS "referenceId",
              actor_id::text AS "actorId", created_at AS "createdAt"
         FROM inventory.stock_movement WHERE stock_id = $1
        ORDER BY created_at DESC, id DESC LIMIT $2`,
      [stockId, SKU_LOOKUP_MOVEMENTS],
    )) as Array<Omit<WarehouseSkuMovement, 'createdAt'> & { createdAt: Date }>;
    return rows.map((row) => ({
      ...row,
      createdAt: new Date(row.createdAt).toISOString(),
    }));
  }

  private async cellStats(
    warehouseId: string,
    filter: {
      id?: string;
      search?: string | null;
      zone?: string | null;
      active?: boolean | null;
      offset?: number;
      limit?: number;
    },
  ): Promise<WarehouseCellView[]> {
    const rows = (await this.dataSource.query(
      `SELECT c.id::text, c.code, c.zone, c.is_active AS "isActive",
              COALESCE(SUM(p.qty), 0)::int AS quantity,
              COUNT(DISTINCT p.variant_id) FILTER (WHERE p.qty > 0)::int AS "skuCount",
              c.created_at AS "createdAt", c.updated_at AS "updatedAt"
         FROM inventory.warehouse_cell c
         LEFT JOIN (${PLACEMENT_SQL}) p ON p.cell_id = c.id
        WHERE c.warehouse_id = $1 AND ($2::bigint IS NULL OR c.id = $2)
          AND ($3::text IS NULL OR c.code ILIKE $3)
          AND ($4::text IS NULL OR upper(c.zone) = upper($4))
          AND ($5::boolean IS NULL OR c.is_active = $5)
        GROUP BY c.id
        ORDER BY c.code, c.id
        OFFSET $6 LIMIT $7`,
      [
        warehouseId,
        filter.id ?? null,
        filter.search ?? null,
        filter.zone ?? null,
        filter.active ?? null,
        filter.offset ?? 0,
        filter.limit ?? 1,
      ],
    )) as CellStatRow[];
    return rows.map((row) => ({
      ...row,
      quantity: Number(row.quantity),
      skuCount: Number(row.skuCount),
      createdAt: new Date(row.createdAt).toISOString(),
      updatedAt: new Date(row.updatedAt).toISOString(),
    }));
  }

  private async variantDetails(variantIds: string[]): Promise<VariantInfo[]> {
    if (!variantIds.length) return [];
    return sendRpc<VariantInfo[]>(
      this.catalog,
      { cmd: 'inventory.variant-details' },
      { variantIds },
    );
  }

  private unknownVariant(variantId: string): VariantInfo {
    return {
      variantId,
      productId: '',
      productName: '',
      variantName: null,
      sku: '',
      barcode: null,
    };
  }

  /** Yig‘ish skaneri (BE-19) qoidasi: bo‘sh bo‘lmagan shtrix-kod, bo‘lmasa SKU. */
  private scanCode(info: Pick<VariantInfo, 'sku' | 'barcode'>): string | null {
    return info.barcode?.trim() || info.sku?.trim() || null;
  }

  private async cellOrFail(
    manager: EntityManager,
    warehouseId: string,
    code: string,
  ): Promise<CellRow> {
    const cell = await findCell(manager, warehouseId, code);
    if (!cell)
      throw new NotFoundException({
        message: `Yacheyka topilmadi: ${code}`,
        errorCode: 'CELL_NOT_FOUND',
      });
    return cell;
  }

  private async unique<T>(code: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if ((error as { code?: string }).code === PG_UNIQUE_VIOLATION)
        throw new ConflictException({
          message: `Yacheyka ${code} allaqachon bor`,
          errorCode: 'CELL_EXISTS',
        });
      throw error;
    }
  }

  private zone(value: unknown): string | null {
    if (value === null || value === undefined || value === '') return null;
    const zone = String(value).trim().toUpperCase();
    if (!WAREHOUSE_ZONE.test(zone))
      throw new BadRequestException('Zona: harf, raqam, 32 belgigacha');
    return zone;
  }

  private async hqWarehouseId(manager: EntityManager): Promise<string> {
    const [hq] = (await manager.query(
      `SELECT id::text FROM inventory.warehouse
        WHERE owner_type = $1 AND is_deleted = FALSE AND is_active = TRUE LIMIT 1`,
      [WarehouseOwnerType.HQ],
    )) as Array<{ id: string }>;
    if (!hq) throw new ConflictException('HQ ombor topilmadi');
    return hq.id;
  }

  private id(value: unknown, field: string): string {
    const id = String(value ?? '');
    if (!ID.test(id)) throw new BadRequestException(`${field} ID noto‘g‘ri`);
    return id;
  }
}
