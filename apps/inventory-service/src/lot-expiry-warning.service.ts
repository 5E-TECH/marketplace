import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource, EntityManager } from 'typeorm';
import {
  LOT_EXPIRY_WARNING_DAYS,
  LOT_EXPIRY_WARNING_EVENT,
  LotExpiryWarningEvent,
  recordOutboxEvent,
  runAsLeader,
} from '@app/common';
import { shipmentNumber } from './shipment-number';
import { TODAY_SQL } from './stock-lots';

/** Kunlik ishda bitta tranzaksiyada shuncha partiya — ko‘p bo‘lsa navbatdagi to‘plam (qulf qisqa bo‘lsin). */
const BATCH = 200;

type DueLot = Omit<LotExpiryWarningEvent, 'eventId' | 'lotNumber'> & {
  shipmentId: string;
};

/**
 * BE-58: sotuvdan chiqishiga `LOT_EXPIRY_WARNING_DAYS` kun yoki kam qolgan, qoldiqli, hali ogohlantirilmagan partiyalarga
 * `inventory.lot.expiry-warning` hodisasi — chaqiruvchi tranzaksiyasida (`manager`): `expiry_warned_at` belgisi va outbox
 * yozuvi birga (rollback bo‘lsa ikkalasi ham yo‘q). `newLots` — qabulda shu tranzaksiyada yaratilgan partiyalar, `limit`
 * — kunlik ish (hammasi, shuncha tagacha). Nechta hodisa yozilgani qaytadi.
 *
 * BE-59: yacheykalarga bo‘lingan partiyaga (bitta postavka qatorida bir necha `stock_lot`) bitta hodisa — qoldig‘i bor eng
 * eski bo‘lak nomidan, jami dona bilan. Bitta bo‘lagi ogohlantirilgan bo‘lsa — partiya ogohlantirilgan (keyin bo‘linsa ham).
 */
export async function recordLotExpiryWarnings(
  manager: EntityManager,
  scope: { newLots: string[] } | { limit: number },
): Promise<number> {
  const ids = 'newLots' in scope ? scope.newLots : null;
  if (ids && !ids.length) return 0;
  const lots = (await manager.query(
    `SELECT l.id::text AS "stockLotId", i.id::text AS "lotId", i.shipment_id::text AS "shipmentId",
            s.wholesaler_id::text AS "wholesalerId", i.product_id::text AS "productId",
            i.product_name AS "productName", i.sku, l.batch,
            to_char(l.expiry_date, 'YYYY-MM-DD') AS "expiryDate",
            to_char(l.sellable_until, 'YYYY-MM-DD') AS "sellableUntil",
            (l.sellable_until - ${TODAY_SQL})::int AS "daysLeft",
            (SELECT SUM(o.quantity)::int FROM inventory.stock_lot o
              WHERE o.variant_id = l.variant_id AND o.shipment_item_id = l.shipment_item_id AND o.quantity > 0) AS quantity
       FROM inventory.stock_lot l
       JOIN inventory.inbound_shipment_item i ON i.id = l.shipment_item_id
       JOIN inventory.inbound_shipment s ON s.id = i.shipment_id
      WHERE l.quantity > 0 AND l.expiry_warned_at IS NULL
        AND l.sellable_until >= ${TODAY_SQL}
        AND l.sellable_until <= ${TODAY_SQL} + $1::int
        AND ($2::bigint[] IS NULL OR l.id = ANY($2::bigint[]))
        AND NOT EXISTS (SELECT 1 FROM inventory.stock_lot o
                         WHERE o.variant_id = l.variant_id AND o.shipment_item_id = l.shipment_item_id
                           AND (o.expiry_warned_at IS NOT NULL OR (o.quantity > 0 AND o.id < l.id)))
      ORDER BY l.sellable_until, l.id
      LIMIT $3
      FOR UPDATE OF l SKIP LOCKED`,
    [LOT_EXPIRY_WARNING_DAYS, ids, 'limit' in scope ? scope.limit : null],
  )) as DueLot[];
  if (!lots.length) return 0;
  await manager.query(
    `UPDATE inventory.stock_lot SET expiry_warned_at = now() WHERE id = ANY($1::bigint[])`,
    [lots.map((lot) => lot.stockLotId)],
  );
  for (const { shipmentId, ...lot } of lots) {
    const payload: LotExpiryWarningEvent = {
      ...lot,
      eventId: `lot-expiry-warning:${lot.stockLotId}`,
      lotNumber: shipmentNumber(shipmentId),
      daysLeft: Number(lot.daysLeft),
      quantity: Number(lot.quantity),
    };
    await recordOutboxEvent(manager, 'inventory', {
      aggregateType: 'stock_lot',
      aggregateId: lot.stockLotId,
      eventType: LOT_EXPIRY_WARNING_EVENT,
      payload,
    });
  }
  return lots.length;
}

/**
 * BE-58 (TZ 6.6 OMB-3 «optovik va adminga xabar», 6.12): sotuvdagi partiyaning sotuvdan chiqishiga
 * `LOT_EXPIRY_WARNING_DAYS` (14 [taklif], ega savoli 87) kun yoki kam qoldi — optovik kabinetiga ogohlantirish.
 *
 * Har kuni 08:00 (Toshkent) [taklif], bir nusxada (`runAsLeader`); qabuldayoq muddati yaqin partiya — qabul
 * tranzaksiyasida (`InboundService.receive`). Partiyaga bir marta: `stock_lot.expiry_warned_at` va hodisa bitta
 * tranzaksiyada (outbox, BE-68), ertasi kuni takror tanlanmaydi. `eventId` barqaror (`lot-expiry-warning:<partiya>`) —
 * notification bir marta ishlaydi. Sotuvdan chiqqan (`sellable_until` < bugun) va qoldig‘i 0 partiya ogohlantirilmaydi —
 * chiqqani `inventory.lot.blocked`.
 */
@Injectable()
export class LotExpiryWarningService {
  private readonly logger = new Logger(LotExpiryWarningService.name);

  constructor(private readonly dataSource: DataSource) {}

  @Cron('0 0 8 * * *', {
    name: 'inventory-lot-expiry-warning',
    timeZone: 'Asia/Tashkent',
  })
  async daily(): Promise<void> {
    const run = await runAsLeader(
      this.dataSource,
      'inventory-lot-expiry-warning',
      () => this.warnExpiring(),
    );
    if (run.ran && run.result)
      this.logger.log(
        `Sotuvdan chiqishi yaqin partiyalar: ${run.result} ta ogohlantirish`,
      );
  }

  /** Ogohlantirilmagan, muddati yaqin partiyalar — hodisa outbox’ga; nechta yozilgani qaytadi. */
  async warnExpiring(): Promise<number> {
    let total = 0;
    for (;;) {
      const count = await this.dataSource.transaction((manager) =>
        recordLotExpiryWarnings(manager, { limit: BATCH }),
      );
      total += count;
      if (count < BATCH) return total;
    }
  }
}
