import {
  INBOUND_DISPUTE_ANSWERED_EVENT,
  INBOUND_DISPUTE_OPENED_EVENT,
  INBOUND_RECEIVED_EVENT,
  InboundDisputeAnsweredEvent,
  InboundDisputeOpenedEvent,
  InboundReceivedEvent,
  LOT_RETURN_REJECTED_EVENT,
  LOT_RETURN_REQUESTED_EVENT,
  LOT_EXPIRY_WARNING_EVENT,
  STALE_LOTS_WEEKLY_EVENT,
  STOCK_COUNT_DISCREPANCY_EVENT,
  LOT_RETURN_SCHEDULED_EVENT,
  LotReturnRequestedEvent,
  OutboxEvent,
  OutboxStatus,
  STOCK_DEPLETED_EVENT,
  STOCK_RESTOCKED_EVENT,
  StockDepletedEvent,
  StockMovementType,
  StockRestockedEvent,
  WHOLESALER_RETURN_ACT_CANCELLED_EVENT,
  WHOLESALER_RETURN_ACT_HANDED_EVENT,
  WHOLESALER_RETURN_ACT_READY_EVENT,
} from '@app/common';
import { DataSource, EntityManager, In, MoreThan } from 'typeorm';
import { InventoryOperation } from './entities/inventory-operation.entity';
import { StockMovement } from './entities/stock-movement.entity';
import { Stock } from './entities/stock.entity';
import { assertId } from './inventory.assertions';
import { InventoryResult } from './inventory.types';

/**
 * DB-mexanikasi (tranzaksiya, qulf, movement yozish, out-of-stock event) —
 * `manager`/`dataSource` parametr sifatida uzatiladi, shu bois InventoryService
 * konstruktori o'zgarmaydi va bu funksiyalar bo'lajak servislarda ham
 * qayta ishlatiladi.
 */

export function buildMovement(
  stock: Stock,
  type: StockMovementType,
  quantity: number,
  referenceType: string | null = null,
  referenceId: string | null = null,
  reason: string | null = null,
  actorId: string | null = null,
): Partial<StockMovement> {
  return {
    stockId: stock.id,
    variantId: stock.variantId,
    warehouseId: stock.warehouseId,
    type,
    quantity,
    onHandAfter: stock.quantityOnHand,
    reservedAfter: stock.quantityReserved,
    referenceType,
    referenceId,
    reason,
    actorId,
  };
}

/**
 * Idempotent tranzaksiya: bir xil (operation, idempotencyKey) ikkinchi marta
 * chaqirilsa saqlangan natijani qaytaradi, ish ikki marta bajarilmaydi.
 */
export async function runInTransaction(
  dataSource: DataSource,
  operation: string,
  idempotencyKey: string,
  work: (manager: EntityManager) => Promise<InventoryResult>,
): Promise<InventoryResult> {
  const key = `${operation}:${idempotencyKey}`;
  return dataSource.transaction(async (manager) => {
    await manager.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [`inventory-operation:${key}`],
    );
    const operationRepo = manager.getRepository(InventoryOperation);
    const existing = await operationRepo.findOne({ where: { key } });
    if (existing) return existing.response as InventoryResult;

    const result = await work(manager);
    await operationRepo.save(operationRepo.create({ key, response: result }));
    return result;
  });
}

export async function lockStock(
  manager: EntityManager,
  variantId: string,
  warehouseId: string,
): Promise<Stock | null> {
  assertId(variantId, 'variantId');
  assertId(warehouseId, 'warehouseId');
  await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `inventory-stock:${variantId}:${warehouseId}`,
  ]);
  return manager
    .getRepository(Stock)
    .createQueryBuilder('stock')
    .setLock('pessimistic_write')
    .where('stock.variant_id = :variantId', { variantId })
    .andWhere('stock.warehouse_id = :warehouseId', { warehouseId })
    .getOne();
}

export function saveMovement(
  manager: EntityManager,
  stock: Stock,
  type: StockMovementType,
  quantity: number,
  reason?: string,
  actorId?: string,
  referenceType: string | null = null,
  referenceId: string | null = null,
): Promise<StockMovement> {
  const repo = manager.getRepository(StockMovement);
  return repo.save(
    repo.create(
      buildMovement(
        stock,
        type,
        quantity,
        referenceType,
        referenceId,
        reason ?? null,
        actorId ?? null,
      ),
    ),
  );
}

export function stockResult(
  operation: StockMovementType,
  stock: Stock,
): InventoryResult {
  return {
    operation,
    stockId: stock.id,
    onHand: stock.quantityOnHand,
    reserved: stock.quantityReserved,
  };
}

/**
 * Variant hech qaysi omborda qolmasa (on_hand=0 hamma joyda) — catalog'ga
 * OUT_OF_STOCK eventini outbox orqali ishonchli yuboradi.
 */
export async function emitStockDepletedIfNeeded(
  manager: EntityManager,
  stock: Stock,
): Promise<void> {
  if (stock.quantityOnHand !== 0) return;

  const hasStockInAnotherWarehouse = await manager.getRepository(Stock).exist({
    where: {
      variantId: stock.variantId,
      quantityOnHand: MoreThan(0),
    },
  });
  if (hasStockInAnotherWarehouse) return;

  const repo = manager.getRepository(OutboxEvent);
  await repo.save(
    repo.create({
      aggregateType: 'product_variant',
      aggregateId: stock.variantId,
      eventType: 'inventory.stock_depleted',
      payload: {
        variantId: stock.variantId,
        warehouseId: stock.warehouseId,
        status: 'OUT_OF_STOCK',
      },
      status: OutboxStatus.PENDING,
    }),
  );
}

/** BE-47: notification’ga boradigan inventory hodisalari (outbox relay yo‘nalishi). */
export const NOTIFICATION_EVENTS: ReadonlySet<string> = new Set([
  STOCK_DEPLETED_EVENT,
  INBOUND_RECEIVED_EVENT,
  // BE-25 (FE-23 §9): partiyani qaytarib olish so‘rovi — admin va superadminga
  LOT_RETURN_REQUESTED_EVENT,
  // BE-25 13-tur (FE-23 §6.5): qabul aktiga e’tiroz — xodimlarga; javob — optovikka
  INBOUND_DISPUTE_OPENED_EVENT,
  INBOUND_DISPUTE_ANSWERED_EVENT,
  // BE-57 (OMB-6): so‘rov qarori va optovikka topshirish akti — optovik kabinetiga
  LOT_RETURN_SCHEDULED_EVENT,
  LOT_RETURN_REJECTED_EVENT,
  WHOLESALER_RETURN_ACT_READY_EVENT,
  WHOLESALER_RETURN_ACT_HANDED_EVENT,
  WHOLESALER_RETURN_ACT_CANCELLED_EVENT,
  // BE-58: sotuvdan chiqishi yaqin partiya — optovik kabinetiga
  LOT_EXPIRY_WARNING_EVENT,
  // BE-136: qoldiq 0 dan ko‘tarildi — «Qaytganda xabar bering» obunalariga
  STOCK_RESTOCKED_EVENT,
  // BE-98: 90 kun sotilmagan partiyalar — optovik kabinetiga haftalik ro‘yxat
  STALE_LOTS_WEEKLY_EVENT,
  // BE-97: inventarizatsiya farqi 0,5% dan oshdi — admin va superadminga
  STOCK_COUNT_DISCREPANCY_EVENT,
]);

/**
 * BE-47 (TZ 6.12 «Offer qoldig‘i tugadi»): HQ da bo‘sh va sotuvga yaroqli qoldig‘i (qoldiq − band − muddatdan chiqqan
 * partiyalar) 0 bo‘lgan variantlar — o‘sha tranzaksiyada outbox’ga (yo‘qolmaydi). Qoldiq kamayadigan har amaldan keyin.
 */
export async function recordOfferOutOfStock(
  manager: EntityManager,
  variantIds: string[],
  warehouseId: string,
  blocked: (
    manager: EntityManager,
    ids: string[],
    warehouseId: string,
  ) => Promise<Map<string, number>>,
): Promise<void> {
  const ids = [...new Set(variantIds.map(String))].filter((id) =>
    /^[1-9]\d{0,18}$/.test(id),
  );
  if (!ids.length) return;
  const rows = await manager
    .getRepository(Stock)
    .find({ where: { variantId: In(ids), warehouseId } });
  const lots = await blocked(manager, ids, warehouseId);
  const empty = rows
    .filter(
      (row) =>
        row.quantityOnHand -
          row.quantityReserved -
          (lots.get(String(row.variantId)) ?? 0) <=
        0,
    )
    .map((row) => String(row.variantId));
  if (!empty.length) return;
  const payload: StockDepletedEvent = {
    variantIds: empty,
    at: new Date().toISOString(),
  };
  const repo = manager.getRepository(OutboxEvent);
  await repo.save(
    repo.create({
      // katalogdagi `inventory.stock_depleted` (product_variant) navbatini to‘smasin — alohida kalit
      aggregateType: 'offer_stock_notice',
      aggregateId: empty[0],
      eventType: STOCK_DEPLETED_EVENT,
      payload: payload as unknown as Record<string, unknown>,
      status: OutboxStatus.PENDING,
    }),
  );
}

/**
 * BE-136: bo‘sh va sotuvga yaroqli qoldig‘i shu o‘zgarishda 0 dan ko‘tarilgan variantlar — o‘sha tranzaksiyada outbox’ga
 * (`recordOfferOutOfStock` ning aksi; formula bir xil). Qoldiq ko‘payadigan har amaldan keyin, `added` — variant bo‘yicha
 * qo‘shilgan soni. Qabuldayoq sotuvdan chiqqan partiya qo‘shilganda ortiqcha hodisa chiqishi mumkin — zarari yo‘q: qabul
 * qiluvchi hozirgi qoldiqni qayta tekshiradi.
 */
export async function recordOfferRestocked(
  manager: EntityManager,
  added: ReadonlyMap<string, number>,
  warehouseId: string,
  blocked: (
    manager: EntityManager,
    ids: string[],
    warehouseId: string,
  ) => Promise<Map<string, number>>,
): Promise<void> {
  const ids = [...added].filter(([, count]) => count > 0).map(([id]) => id);
  if (!ids.length) return;
  const rows = await manager
    .getRepository(Stock)
    .find({ where: { variantId: In(ids), warehouseId } });
  const lots = await blocked(manager, ids, warehouseId);
  const variantIds = rows
    .filter((row) => {
      const id = String(row.variantId);
      const available =
        row.quantityOnHand - row.quantityReserved - (lots.get(id) ?? 0);
      return available > 0 && available <= (added.get(id) ?? 0);
    })
    .map((row) => String(row.variantId));
  if (!variantIds.length) return;
  const payload: StockRestockedEvent = {
    variantIds,
    at: new Date().toISOString(),
  };
  await recordOutboxEvent(manager, {
    aggregateType: 'offer_stock_notice',
    aggregateId: variantIds[0],
    eventType: STOCK_RESTOCKED_EVENT,
    payload,
  });
}

/**
 * BE-57 (R14): umumiy outbox yozuvi — hodisa o‘zgarish bilan bitta tranzaksiyada (yo‘qolmaydi). `aggregateType` /
 * `aggregateId` — relay tartibi kaliti (masalan, `wholesaler_return_act` / akt ID si).
 */
export async function recordOutboxEvent(
  manager: EntityManager,
  event: {
    aggregateType: string;
    aggregateId: string;
    eventType: string;
    payload: object;
  },
): Promise<void> {
  const repo = manager.getRepository(OutboxEvent);
  await repo.save(
    repo.create({
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      eventType: event.eventType,
      payload: event.payload as Record<string, unknown>,
      status: OutboxStatus.PENDING,
    }),
  );
}

/** BE-47: postavka qabul qilindi — o‘sha tranzaksiyada outbox’ga (optovik kabineti). */
export async function recordInboundReceived(
  manager: EntityManager,
  event: InboundReceivedEvent,
): Promise<void> {
  const repo = manager.getRepository(OutboxEvent);
  await repo.save(
    repo.create({
      aggregateType: 'inbound_shipment',
      aggregateId: event.shipmentId,
      eventType: INBOUND_RECEIVED_EVENT,
      payload: event as unknown as Record<string, unknown>,
      status: OutboxStatus.PENDING,
    }),
  );
}

/** BE-25 (FE-23 §9): optovik partiyani qaytarib olishni so‘radi — so‘rov bilan bitta tranzaksiyada outbox’ga. */
export async function recordLotReturnRequested(
  manager: EntityManager,
  event: LotReturnRequestedEvent,
): Promise<void> {
  const repo = manager.getRepository(OutboxEvent);
  await repo.save(
    repo.create({
      aggregateType: 'lot_return_request',
      aggregateId: event.requestId,
      eventType: LOT_RETURN_REQUESTED_EVENT,
      payload: event as unknown as Record<string, unknown>,
      status: OutboxStatus.PENDING,
    }),
  );
}

/** BE-25 13-tur (FE-23 §6.5): optovik qabul aktiga e’tiroz bildirdi — e’tiroz bilan bitta tranzaksiyada outbox’ga. */
export async function recordInboundDisputeOpened(
  manager: EntityManager,
  event: InboundDisputeOpenedEvent,
): Promise<void> {
  const repo = manager.getRepository(OutboxEvent);
  await repo.save(
    repo.create({
      aggregateType: 'inbound_dispute',
      aggregateId: event.disputeId,
      eventType: INBOUND_DISPUTE_OPENED_EVENT,
      payload: event as unknown as Record<string, unknown>,
      status: OutboxStatus.PENDING,
    }),
  );
}

/** BE-25 13-tur (FE-23 §6.5): e’tirozga javob berildi — javob bilan bitta tranzaksiyada outbox’ga. */
export async function recordInboundDisputeAnswered(
  manager: EntityManager,
  event: InboundDisputeAnsweredEvent,
): Promise<void> {
  const repo = manager.getRepository(OutboxEvent);
  await repo.save(
    repo.create({
      aggregateType: 'inbound_dispute',
      aggregateId: event.disputeId,
      eventType: INBOUND_DISPUTE_ANSWERED_EVENT,
      payload: event as unknown as Record<string, unknown>,
      status: OutboxStatus.PENDING,
    }),
  );
}
