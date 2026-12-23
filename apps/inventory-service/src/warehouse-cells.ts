import { BadRequestException } from '@nestjs/common';
import { WAREHOUSE_CELL_CODE } from '@app/common';
import { EntityManager } from 'typeorm';
import { Stock } from './entities/stock.entity';

/**
 * BE-59 (OMB-2): SKU joylashuvi yacheykalar bo‘yicha.
 *
 * `stock.cell` — asosiy yacheyka (BE-17 qabulda, yig‘ish ro‘yxatida); `stock_cell` — boshqa yacheykalardagi dona.
 * Asosiy yacheykadagi dona = omborda − boshqa yacheykalar. Chiqim, tuzatish va hisobdan chiqarish joyni bilmaydi:
 * boshqa yacheykalar jami qoldiqdan oshsa, o‘qishda (va keyingi yozishda bazada) `cell_id` tartibida oxirgilari
 * kesiladi — jami joylashuv doim = omborda (`PLACEMENT_SQL` va `trimPlacements` bir xil qoida) [taklif].
 */
export interface CellRow {
  id: string;
  code: string;
  zone: string | null;
  isActive: boolean;
}

/** Har SKU (stock) ning yacheykalardagi donasi: `stock_id, variant_id, warehouse_id, cell_id, qty, is_primary`. */
export const PLACEMENT_SQL = `
  SELECT s.id AS stock_id, s.variant_id, s.warehouse_id, c.id AS cell_id,
         GREATEST(s.quantity_on_hand - COALESCE(o.q, 0), 0)::int AS qty, TRUE AS is_primary
    FROM inventory.stock s
    JOIN inventory.warehouse_cell c ON c.warehouse_id = s.warehouse_id AND upper(c.code) = upper(btrim(s.cell))
    LEFT JOIN (SELECT stock_id, SUM(quantity)::int AS q FROM inventory.stock_cell GROUP BY stock_id) o
      ON o.stock_id = s.id
  UNION ALL
  SELECT sc.stock_id, s.variant_id, s.warehouse_id, sc.cell_id,
         GREATEST(0, LEAST(sc.quantity, s.quantity_on_hand
           - (SUM(sc.quantity) OVER (PARTITION BY sc.stock_id ORDER BY sc.cell_id) - sc.quantity)))::int,
         FALSE
    FROM inventory.stock_cell sc
    JOIN inventory.stock s ON s.id = sc.stock_id`;

export const CELL_SELECT = `SELECT id::text, code, zone, is_active AS "isActive" FROM inventory.warehouse_cell`;

/** Kodni tekshirib, katta harfga keltiradi; noto‘g‘ri — 400. */
export function cellCode(value: unknown, field = 'Yacheyka'): string {
  const code = String(value ?? '')
    .trim()
    .toUpperCase();
  if (!WAREHOUSE_CELL_CODE.test(code))
    throw new BadRequestException(
      `${field} kodi noto‘g‘ri: harf, raqam va «-», 32 belgigacha (masalan A-01)`,
    );
  return code;
}

/** Sukut zona — koddagi birinchi «-» gacha qism (`A-01` → `A`) [taklif]. */
export function defaultZone(code: string): string | null {
  return code.split('-')[0] || null;
}

export async function findCell(
  manager: EntityManager,
  warehouseId: string,
  code: string,
): Promise<CellRow | null> {
  const [cell] = (await manager.query(
    `${CELL_SELECT} WHERE warehouse_id = $1 AND upper(code) = upper($2)`,
    [warehouseId, code],
  )) as CellRow[];
  return cell ?? null;
}

/**
 * BE-17 qabulida yozilgan yacheyka ma’lumotnomaga bog‘lanadi: yo‘q bo‘lsa — yaratiladi (zona — kod prefiksi),
 * nofaol bo‘lsa — 400. Parallel qabulda ham bitta yozuv (`ON CONFLICT`).
 */
export async function ensureCell(
  manager: EntityManager,
  warehouseId: string,
  value: string,
  actorId: string | null,
): Promise<CellRow> {
  const code = cellCode(value);
  await manager.query(
    `INSERT INTO inventory.warehouse_cell (warehouse_id, code, zone, created_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (warehouse_id, upper(code)) DO NOTHING`,
    [warehouseId, code, defaultZone(code), actorId],
  );
  const cell = (await findCell(manager, warehouseId, code))!;
  if (!cell.isActive)
    throw new BadRequestException(
      `Yacheyka ${cell.code} faol emas — boshqa yacheyka tanlang`,
    );
  return cell;
}

/** Boshqa yacheykalar (`stock_cell`) — qulf ostida, `cell_id` tartibida; jami qoldiqdan oshgani bazada kesiladi. */
export async function trimPlacements(
  manager: EntityManager,
  stock: Pick<Stock, 'id' | 'quantityOnHand'>,
): Promise<Array<{ cellId: string; quantity: number }>> {
  const rows = (await manager.query(
    `SELECT cell_id::text AS "cellId", quantity FROM inventory.stock_cell
      WHERE stock_id = $1 ORDER BY cell_id FOR UPDATE`,
    [stock.id],
  )) as Array<{ cellId: string; quantity: number }>;
  let left = stock.quantityOnHand;
  const kept: Array<{ cellId: string; quantity: number }> = [];
  for (const row of rows) {
    const quantity = Math.max(0, Math.min(Number(row.quantity), left));
    left -= quantity;
    if (quantity !== Number(row.quantity))
      await setPlacement(manager, stock.id, row.cellId, quantity);
    if (quantity > 0) kept.push({ cellId: row.cellId, quantity });
  }
  return kept;
}

/**
 * Aniq yacheykalardan olib ketilgan dona (`taken`: yacheyka → dona) `stock_cell` dan chiqadi. Asosiy yacheykaning
 * yozuvi yo‘q (omborda − boshqalar), yozuvda yetmagani ham o‘shandan ketadi — jami joylashuv = omborda. Qoldiq
 * kamaytirilgandan KEYIN, qulf ostida chaqiriladi.
 */
export async function takeFromCells(
  manager: EntityManager,
  stock: Pick<Stock, 'id' | 'quantityOnHand'>,
  taken: ReadonlyMap<string, number>,
): Promise<void> {
  const rows = (await manager.query(
    `SELECT cell_id::text AS "cellId", quantity FROM inventory.stock_cell
      WHERE stock_id = $1 ORDER BY cell_id FOR UPDATE`,
    [stock.id],
  )) as Array<{ cellId: string; quantity: number }>;
  for (const row of rows) {
    const take = taken.get(row.cellId) ?? 0;
    if (take > 0)
      await setPlacement(
        manager,
        stock.id,
        row.cellId,
        Number(row.quantity) - take,
      );
  }
  await trimPlacements(manager, stock);
}

/** Boshqa yacheykadagi donani yozadi (0 — qator o‘chadi). */
export async function setPlacement(
  manager: EntityManager,
  stockId: string,
  cellId: string,
  quantity: number,
): Promise<void> {
  if (quantity <= 0) {
    await manager.query(
      `DELETE FROM inventory.stock_cell WHERE stock_id = $1 AND cell_id = $2`,
      [stockId, cellId],
    );
    return;
  }
  await manager.query(
    `INSERT INTO inventory.stock_cell (stock_id, cell_id, quantity) VALUES ($1, $2, $3)
     ON CONFLICT (stock_id, cell_id) DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = now()`,
    [stockId, cellId, quantity],
  );
}

/**
 * Qabulda SKU ning asosiy yacheykasi o‘zgarsa (BE-17 `stock.cell = line.cell`), eski asosiy yacheykadagi dona
 * o‘sha yacheykada qoladi (`stock_cell` ga yoziladi) — joy yo‘qolmaydi (BE-59 mezon 4). Yangi asosiy yacheykada
 * oldin `stock_cell` qatori bo‘lsa — u asosiy donaga qo‘shiladi. Qoldiq o‘zgarishidan OLDIN, qulf ostida chaqiriladi.
 */
export async function setPrimaryCell(
  manager: EntityManager,
  stock: Stock,
  cell: CellRow,
): Promise<void> {
  const previous = stock.cell?.trim() ?? '';
  if (previous.toUpperCase() !== cell.code.toUpperCase() && stock.id) {
    const others = await trimPlacements(manager, stock);
    const remainder =
      stock.quantityOnHand - others.reduce((sum, row) => sum + row.quantity, 0);
    const old = previous
      ? await findCell(manager, stock.warehouseId, previous)
      : null;
    if (old && remainder > 0) {
      const had = others.find((row) => row.cellId === old.id)?.quantity ?? 0;
      await setPlacement(manager, stock.id, old.id, had + remainder);
    }
    await setPlacement(manager, stock.id, cell.id, 0);
  }
  stock.cell = cell.code;
}
