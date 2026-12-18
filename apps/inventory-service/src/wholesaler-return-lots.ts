import { ConflictException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  lotReturnRequestNumber,
  WarehouseOwnerType,
  WholesalerLotStatus,
} from '@app/common';
import { blockedQuantity } from './stock-lots';
import { WholesalerStockService } from './wholesaler-stock.service';

/*
 * BE-57 (R4): qaytarib olish qatorining (`RR-…`) qoldiq qoidasi — akt tuzishda (oldindan, oddiy o‘qish, qoldiq
 * qulfisiz) va topshirishda (qulf ostida, har qator qo‘llangandan keyin bazadan qayta) BITTA qoida:
 * - qatorning partiya qoldig‘i — `GET /wholesaler/stock/lots` hisobi (`WholesalerStockService.lotItems`, postavka
 *   qatori bo‘yicha); so‘ralgani ko‘p bo‘lsa — 409 «Partiyada N dona qoldi — aktda M (RR-…)»;
 * - bo‘sh qoldiq = omborda − band − sotuvdan chiqqan partiyalar. Sotuvdagi partiya yoki muddatsiz qator: bo‘sh ≥ q;
 *   sotuvdan chiqqan partiya: omborda − q ≥ band. Aks holda — 409 «N dona buyurtmalarga band …» (TC6; band
 *   bo‘shatilmaydi). Hech qachon 422 emas.
 * Qatorlar tartibi qat’iy: variant ID (son), keyin so‘rov ID si.
 */

/** Qaytarib olish qatori — so‘rov va uning partiyasi. */
export interface LotReturnLine {
  requestId: string;
  wholesalerId: string;
  productId: string;
  variantId: string;
  /** Partiya — postavka qatori (`GET /wholesaler/stock/lots` dagi `id`). */
  shipmentItemId: string;
  stockLotId: string | null;
  quantity: number;
}

/** Variantning HQ qoldig‘i holati: omborda, band, sotuvdan chiqqan partiyalar. */
export interface LotStockState {
  onHand: number;
  reserved: number;
  blocked: number;
}

/** Qatorning partiya qoldig‘i va partiya sotuvdan chiqqanmi (muddatli partiya, `sellable_until` o‘tgan). */
export interface LotLineStock {
  onHand: number;
  blockedLot: boolean;
}

const big = (value: string) => BigInt(value);

/** Qat’iy tartib: variant ID (son), keyin so‘rov ID si (son). */
export function compareLotLines(
  a: Pick<LotReturnLine, 'variantId' | 'requestId'>,
  b: Pick<LotReturnLine, 'variantId' | 'requestId'>,
): number {
  const variant = big(a.variantId) - big(b.variantId);
  if (variant !== 0n) return variant < 0n ? -1 : 1;
  const request = big(a.requestId) - big(b.requestId);
  return request === 0n ? 0 : request < 0n ? -1 : 1;
}

/** HQ ombor ID si (faol, o‘chirilmagan); yo‘q — 409. */
export async function hqWarehouseIdOf(manager: EntityManager): Promise<string> {
  const [hq] = (await manager.query(
    `SELECT id::text FROM inventory.warehouse
      WHERE owner_type = $1 AND is_deleted = FALSE AND is_active = TRUE LIMIT 1`,
    [WarehouseOwnerType.HQ],
  )) as Array<{ id: string }>;
  if (!hq) throw new ConflictException('HQ ombor topilmadi');
  return hq.id;
}

/** Qoldiq holati oddiy o‘qish bilan (akt tuzish); qoldiq yozuvi yo‘q — null. */
export async function lotStockStateOf(
  manager: EntityManager,
  variantId: string,
  warehouseId: string,
): Promise<LotStockState | null> {
  const [row] = (await manager.query(
    `SELECT quantity_on_hand AS "onHand", quantity_reserved AS reserved
       FROM inventory.stock WHERE variant_id = $1 AND warehouse_id = $2`,
    [variantId, warehouseId],
  )) as Array<{ onHand: number; reserved: number }>;
  if (!row) return null;
  return {
    onHand: Number(row.onHand),
    reserved: Number(row.reserved),
    blocked: await blockedQuantity(manager, variantId, warehouseId),
  };
}

/**
 * Qatorning hozirgi partiya qoldig‘i — partiyalar ro‘yxati hisobi bilan aynan bir xil (o‘sha tranzaksiyada).
 * `pending` — topshirishda shu tranzaksiyada oldin qo‘llangan qaytarib olish qatorlari (postavka qatori → dona).
 */
export async function lotLineStockOf(
  manager: EntityManager,
  stock: WholesalerStockService,
  line: LotReturnLine,
  pending?: ReadonlyMap<string, number>,
): Promise<LotLineStock> {
  const item = (
    await stock.lotItems(manager, {
      wholesalerId: line.wholesalerId,
      productId: line.productId,
      pendingLotReturned: pending,
    })
  ).find((row) => row.id === line.shipmentItemId);
  return {
    onHand: item?.onHand ?? 0,
    blockedLot: item?.status === WholesalerLotStatus.WITHDRAWN,
  };
}

/** R4 qoidasi: qator sig‘adimi — aks holda 409 (so‘rov raqami bilan). */
export function assertLotLineFits(
  line: LotReturnLine,
  lot: LotLineStock,
  state: LotStockState,
): void {
  const number = lotReturnRequestNumber(line.requestId);
  if (line.quantity > lot.onHand)
    throw new ConflictException(
      `Partiyada ${lot.onHand} dona qoldi — aktda ${line.quantity} (${number})`,
    );
  const fits = lot.blockedLot
    ? state.onHand - line.quantity >= state.reserved
    : state.onHand - state.reserved - state.blocked >= line.quantity;
  if (!fits)
    throw new ConflictException(
      `${state.reserved} dona buyurtmalarga band — band bo‘shamaguncha topshirib bo‘lmaydi (${number})`,
    );
}

/**
 * Akt tuzishda oldindan tekshiruv (oddiy o‘qish, qoldiq qulfisiz): qatorlar qat’iy tartibda, har biridan keyin holat
 * xayolan kamaytiriladi (keyingi qator bir variantning qolganiga qaraydi). Topshirish (qulf ostida, haqiqiy
 * kamaytirish bilan) — `wholesaler-return-handover-stock`, xuddi shu `lotLineStockOf` + `assertLotLineFits` bilan.
 */
export async function assertLotLinesAvailable(
  manager: EntityManager,
  stock: WholesalerStockService,
  lines: LotReturnLine[],
): Promise<void> {
  if (!lines.length) return;
  const warehouseId = await hqWarehouseIdOf(manager);
  const states = new Map<string, LotStockState | null>();
  for (const line of [...lines].sort(compareLotLines)) {
    if (!states.has(line.variantId))
      states.set(
        line.variantId,
        await lotStockStateOf(manager, line.variantId, warehouseId),
      );
    const state = states.get(line.variantId);
    if (!state)
      throw new ConflictException(
        `Omborda qoldiq yozuvi yo‘q (${lotReturnRequestNumber(line.requestId)})`,
      );
    const lot = await lotLineStockOf(manager, stock, line);
    assertLotLineFits(line, lot, state);
    state.onHand -= line.quantity;
    if (lot.blockedLot) state.blocked -= line.quantity;
  }
}
