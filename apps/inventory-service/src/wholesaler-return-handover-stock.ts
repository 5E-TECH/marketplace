import { ConflictException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  StockMovementType,
  wholesalerReturnActNumber,
  wholesalerReturnLineId,
  WholesalerReturnLineSource,
} from '@app/common';
import { Stock } from './entities/stock.entity';
import { lockStock, saveMovement } from './inventory.helpers';
import {
  blockedQuantity,
  LotChoiceRequiredError,
  LotNotFoundError,
  LotTooSmallError,
  writeOffLots,
  writeOffShipmentLot,
} from './stock-lots';
import {
  assertLotLineFits,
  hqWarehouseIdOf,
  lotLineStockOf,
  LotReturnLine,
} from './wholesaler-return-lots';
import { WHOLESALER_RETURN_LINE_REF } from './wholesaler-return.queries';
import { compareIds } from './wholesaler-return.view';
import { WholesalerStockService } from './wholesaler-stock.service';

/*
 * BE-57 (§4.3 4-qadam, R4, R7): topshirishda qoldiq va harakatlar (tranzaksiya va manba qulfi — chaqiruvchida).
 * Qoldiqlar variant ID si (son) tartibida `lockStock`; qatorlar — variant, keyin qator ID si bo‘yicha:
 * - brak qatori (`INBOUND`, `RETURN`): qoldiq o‘zgarmaydi (brak qoldiqqa kirmagan), harakat `RETURN_TO_SUPPLIER` −q;
 * - qaytarib olish qatori (`LOT_RETURN`): R4 qoidasi (`wholesaler-return-lots`, har qator oldingisi qo‘llangandan keyin
 *   bazadan qayta), omborda −q, partiyadan — bo‘lingan bo‘lsa (BE-59) hamma bo‘laklaridan — hisobdan chiqarish
 *   (`Lot*Error` — 409), harakat −q.
 * Har harakat bitta akt qatoriga: `reference_type = 'WHOLESALER_RETURN_LINE'`, `reference_id` = qator ID si.
 */

/** Topshirishdagi akt qatori. */
export interface HandoverLine {
  id: string;
  source: WholesalerReturnLineSource;
  sourceId: string;
  variantId: string;
  scanCode: string;
  quantity: number;
  shipmentItemId: string | null;
  stockLotId: string | null;
}

/** Qator manbasining qulf ostidagi holati (R5 2-qadam). */
export interface SourceState {
  lineId: string;
  /** Brak (`defective_qty`) yoki so‘rov soni. */
  total: number;
  /** Topshirilgan aktlardagi dona (shu aktsiz — u hali `AWAITING_SIGNATURE`). */
  returned: number;
  /** So‘rov holati (`LOT_RETURN`). */
  status: string | null;
  wholesalerId: string | null;
  productId: string | null;
}

const big = (value: string) => BigInt(value);
const compareBig = (a: string, b: string) => {
  const diff = big(a) - big(b);
  return diff === 0n ? 0 : diff < 0n ? -1 : 1;
};
export const lineIdOf = (line: HandoverLine) =>
  wholesalerReturnLineId(line.source, line.sourceId);

/** Sotuvga yaroqli (bo‘sh) qoldiq: omborda − band − sotuvdan chiqqan partiyalar. */
async function freeOf(
  manager: EntityManager,
  stock: Stock,
  warehouseId: string,
): Promise<number> {
  return (
    stock.quantityOnHand -
    stock.quantityReserved -
    (await blockedQuantity(manager, stock.variantId, warehouseId))
  );
}

/**
 * 4-qadam: qoldiqlar qulfi (variant ID si — son tartibida) va qatorlar. Natija — yopilgan so‘rovlar va sotuvga yaroqli
 * qoldig‘i shu topshirishda > 0 dan ≤ 0 ga tushgan variantlar (R4).
 */
export async function applyHandoverLines(
  manager: EntityManager,
  stockService: WholesalerStockService,
  input: {
    actId: string;
    actorId: string;
    lines: HandoverLine[];
    sources: Map<string, SourceState>;
  },
): Promise<{ requestIds: string[]; depleted: string[]; warehouseId: string }> {
  const warehouseId = await hqWarehouseIdOf(manager);
  const lines = [...input.lines].sort(
    (a, b) => compareBig(a.variantId, b.variantId) || compareBig(a.id, b.id),
  );
  const stocks = new Map<string, Stock>();
  for (const line of lines) {
    if (stocks.has(line.variantId)) continue;
    const stock = await lockStock(manager, line.variantId, warehouseId);
    if (!stock)
      throw new ConflictException(
        `Omborda qoldiq yozuvi yo‘q: ${lineIdOf(line)}`,
      );
    stocks.set(line.variantId, stock);
  }
  const lotVariants = [
    ...new Set(
      lines
        .filter((line) => line.source === WholesalerReturnLineSource.LOT_RETURN)
        .map((line) => line.variantId),
    ),
  ];
  const freeBefore = new Map<string, number>();
  for (const variantId of lotVariants)
    freeBefore.set(
      variantId,
      await freeOf(manager, stocks.get(variantId)!, warehouseId),
    );

  const number = wholesalerReturnActNumber(input.actId);
  const repo = manager.getRepository(Stock);
  // shu tranzaksiyada qo‘llangan qaytarib olish (postavka qatori → dona) — keyingi qator hisobiga (R4)
  const pending = new Map<string, number>();
  const requestIds: string[] = [];
  for (const line of lines) {
    const stock = stocks.get(line.variantId)!;
    const lineId = lineIdOf(line);
    if (line.source !== WholesalerReturnLineSource.LOT_RETURN) {
      // brak qoldiqqa kirmagan — omborda o‘zgarmaydi, harakat faqat hisob uchun (−q)
      await saveMovement(
        manager,
        stock,
        StockMovementType.RETURN_TO_SUPPLIER,
        -line.quantity,
        `${number} · ${lineId} · brak`,
        input.actorId,
        WHOLESALER_RETURN_LINE_REF,
        line.id,
      );
      continue;
    }
    const source = input.sources.get(line.id)!;
    const lotLine: LotReturnLine = {
      requestId: line.sourceId,
      wholesalerId: source.wholesalerId!,
      productId: source.productId!,
      variantId: line.variantId,
      shipmentItemId: line.shipmentItemId!,
      stockLotId: line.stockLotId,
      quantity: line.quantity,
    };
    const lot = await lotLineStockOf(manager, stockService, lotLine, pending);
    assertLotLineFits(lotLine, lot, {
      onHand: stock.quantityOnHand,
      reserved: stock.quantityReserved,
      blocked: await blockedQuantity(manager, line.variantId, warehouseId),
    });
    stock.quantityOnHand -= line.quantity;
    await repo.save(stock);
    try {
      if (line.stockLotId)
        await writeOffShipmentLot(
          manager,
          stock,
          line.shipmentItemId!,
          line.quantity,
        );
      else
        await writeOffLots(manager, stock, line.quantity, { goodStock: true });
    } catch (error) {
      if (
        error instanceof LotNotFoundError ||
        error instanceof LotTooSmallError ||
        error instanceof LotChoiceRequiredError
      )
        throw new ConflictException(`${error.message} (${lineId})`);
      throw error;
    }
    await saveMovement(
      manager,
      stock,
      StockMovementType.RETURN_TO_SUPPLIER,
      -line.quantity,
      `${number} · ${lineId} · qaytarib olish`,
      input.actorId,
      WHOLESALER_RETURN_LINE_REF,
      line.id,
    );
    pending.set(
      line.shipmentItemId!,
      (pending.get(line.shipmentItemId!) ?? 0) + line.quantity,
    );
    requestIds.push(line.sourceId);
  }

  const depleted: string[] = [];
  for (const variantId of lotVariants)
    if (
      freeBefore.get(variantId)! > 0 &&
      (await freeOf(manager, stocks.get(variantId)!, warehouseId)) <= 0
    )
      depleted.push(variantId);
  return { requestIds: requestIds.sort(compareIds), depleted, warehouseId };
}
