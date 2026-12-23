import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource, EntityManager } from 'typeorm';
import {
  AdminStaleLotDto,
  AdminStaleLotPageDto,
  InboundShipmentStatus,
  isLeadBigintId,
  recordOutboxEvent,
  runAsLeader,
  STALE_LOT_DAYS,
  STALE_LOTS_EVENT_LINES,
  STALE_LOTS_WEEKLY_EVENT,
  StaleLotsNotifyResultDto,
  StaleLotsWeeklyEvent,
  StockMovementType,
  WHOLESALER_STALE_LOTS_LIMIT,
  WholesalerLotStatus,
  WholesalerStaleLotDto,
  WholesalerStaleLotsDto,
  WholesalerStockLotDto,
} from '@app/common';
import { TODAY_SQL } from './stock-lots';
import { WholesalerStockService } from './wholesaler-stock.service';

/** Haftalik ish yetakchi qulfi — cron va qo‘lda ishga tushirish bitta nom bilan (bir vaqtda bittasi). */
const LEADER = 'inventory-stale-lots-weekly';

/** Toshkent kuni (`timestamptz` ustun uchun). */
const dayOf = (column: string) =>
  `(${column} AT TIME ZONE 'Asia/Tashkent')::date`;

/** Qabul qilingan postavka qatori, sotuvsiz kunlari bilan (qoldiq hali hisoblanmagan). */
interface CandidateRow {
  id: string;
  wholesalerId: string;
  productId: string;
  variantId: string;
  sku: string;
  receivedOn: string;
  lastSaleAt: Date | null;
  lastSaleOn: string | null;
  daysWithoutSale: number;
  notifiedAt: Date | null;
}

/** Ro‘yxat qatori: kabinet ko‘rinishi + optovik va xabar uchun kunlar. */
export type StaleLot = WholesalerStaleLotDto & {
  wholesalerId: string;
  receivedOn: string;
  lastSaleOn: string | null;
};

const fieldError = (field: string, error: string) =>
  new BadRequestException({ message: error, details: [{ field, error }] });

/** Ixtiyoriy ID: berilmagan — null, noto‘g‘ri — 400 `details[field]`. */
function optionalId(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  const id = String(value);
  if (!isLeadBigintId(id))
    throw fieldError(field, `${field} musbat son bo‘lishi kerak`);
  return id;
}

/** Bigint ID larni son sifatida solishtirish (matn uzunligi, keyin leksik). */
const byId = (a: string, b: string) =>
  a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/**
 * BE-98 (TZ 6.6 OMB-8): 90 kundan beri sotilmagan tovar — optovik kabinetiga haftalik ro‘yxat va «qaytarib olish»
 * taklifi; admin hammasini ko‘radi.
 *
 * Ta’rif [taklif] (`STALE_LOT_DAYS` ta’rifi — libs/common `stale-lots.dto.ts`): partiya — `RECEIVED`/`DISCREPANCY`
 * postavka qatori; qoldig‘i va holati `GET /wholesaler/stock/lots` hisobidan (`WholesalerStockService.lotItems` —
 * qaytarib olish so‘rovining `1..onHand` tekshiruvi bilan bir hisob), faqat `ON_SALE`. Sotuvsiz kunlar = bugun −
 * max(qabul kuni, SKU ning oxirgi `COMMIT` kuni) ≥ 90 (Toshkent kuni).
 *
 * Haftalik ish (dushanba 09:00 Toshkent [taklif], bitta nusxada — `runAsLeader`): har optovikka haftasiga bitta
 * `inventory.lot.stale-weekly` hodisasi (outbox, BE-68; `eventId` = `stale-lots:<optovik>:<hafta dushanbasi>`). Optovik
 * shu hafta xabar olgan bo‘lsa — qayta yozilmaydi (takroriy ishga tushirish ikkinchi xabar bermaydi); partiya bir haftada
 * bir marta (`stale_lot_notice` UNIQUE). Ochiq qaytarib olish so‘rovi bor partiya xabarga kirmaydi (ro‘yxatda bor).
 */
@Injectable()
export class StaleLotsService {
  private readonly logger = new Logger(StaleLotsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly stock: WholesalerStockService,
  ) {}

  @Cron('0 0 9 * * 1', { name: LEADER, timeZone: 'Asia/Tashkent' })
  async weekly(): Promise<void> {
    const result = await this.notifyNow();
    if (result.ran && result.wholesalers)
      this.logger.log(
        `Sotilmagan partiyalar (${result.weekStart} haftasi): ${result.wholesalers} optovikka, ${result.lots} partiya`,
      );
  }

  /** Haftalik ishni hozir ishga tushirish (cron va admin RPC) — yetakchi qulf ostida. */
  async notifyNow(): Promise<StaleLotsNotifyResultDto> {
    const weekStart = await this.weekStart();
    const run = await runAsLeader(this.dataSource, LEADER, () =>
      this.notifyWeek(weekStart),
    );
    return run.ran
      ? { ran: true, weekStart, ...run.result }
      : { ran: false, weekStart, wholesalers: 0, lots: 0 };
  }

  /** Optovik kabineti: faqat o‘z partiyalari, eng uzoq sotilmagani tepada, 500 tagacha. */
  async wholesalerLots(input: {
    wholesalerId: string;
    productId?: string | null;
  }): Promise<WholesalerStaleLotsDto> {
    const wholesalerId = String(input?.wholesalerId ?? '');
    if (!isLeadBigintId(wholesalerId))
      throw fieldError('wholesalerId', 'Optovik ID si noto‘g‘ri');
    const productId = optionalId(input?.productId, 'productId');
    const lots = await this.staleLots(this.dataSource.manager, {
      wholesalerId,
      productId,
    });
    return {
      staleDays: STALE_LOT_DAYS,
      items: lots.slice(0, WHOLESALER_STALE_LOTS_LIMIT).map(cabinetView),
    };
  }

  /** Admin: hamma optovik (yoki filtr), sahifalab; optovik nomi — gateway da. */
  async adminList(input: {
    wholesalerId?: string | null;
    productId?: string | null;
    page?: number;
    limit?: number;
  }): Promise<AdminStaleLotPageDto> {
    const wholesalerId = optionalId(input?.wholesalerId, 'wholesalerId');
    const productId = optionalId(input?.productId, 'productId');
    const page = Number(input?.page ?? 1);
    if (!Number.isSafeInteger(page) || page < 1)
      throw fieldError('page', 'page — musbat butun son');
    const limit = Number(input?.limit ?? 20);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw fieldError('limit', 'limit — 1 dan 100 gacha butun son');
    const lots = await this.staleLots(this.dataSource.manager, {
      wholesalerId,
      productId,
    });
    return {
      staleDays: STALE_LOT_DAYS,
      items: lots
        .slice((page - 1) * limit, page * limit)
        .map<AdminStaleLotDto>((lot) => ({
          ...cabinetView(lot),
          wholesalerId: lot.wholesalerId,
          wholesalerName: null,
        })),
      total: lots.length,
      page,
      limit,
    };
  }

  /**
   * Sotilmayotgan partiyalar (eng uzoq sotilmagani tepada). Avval SQL bilan nomzodlar — qabulidan va SKU ning oxirgi
   * sotuvidan 90 kun o‘tgan qatorlar; keyin har (optovik, mahsulot) uchun kabinet hisobi (`lotItems`) bilan qoldiq va
   * holat — `ON_SALE` lari qoladi.
   *
   * `day` (BE-118, `YYYY-MM-DD`) — sotuvsiz kunlar shu Toshkent kuniga nisbatan sanaladi (sukut — bugun); qoldiq va holat
   * doim hozirgi.
   */
  async staleLots(
    manager: EntityManager,
    filter: {
      wholesalerId: string | null;
      productId: string | null;
      day?: string;
    },
  ): Promise<StaleLot[]> {
    const day = `COALESCE($5::date, ${TODAY_SQL})`;
    const rows = (await manager.query(
      `WITH line AS (
         SELECT i.id, s.wholesaler_id, i.product_id, i.variant_id, i.sku,
                ${dayOf('s.received_at')} AS received_on, sale.at AS sale_at,
                ${dayOf('sale.at')} AS sale_on, notice.at AS notified_at
           FROM inventory.inbound_shipment_item i
           JOIN inventory.inbound_shipment s ON s.id = i.shipment_id
           -- SKU ning oxirgi sotuvi: qisman indeks (variant_id, created_at) WHERE type = 'COMMIT'
           LEFT JOIN LATERAL (
             SELECT max(m.created_at) AS at FROM inventory.stock_movement m
              WHERE m.variant_id = i.variant_id AND m.type = '${StockMovementType.COMMIT}'
                AND m.created_at < (${day} + 1)::timestamp AT TIME ZONE 'Asia/Tashkent'
           ) sale ON true
           LEFT JOIN LATERAL (
             SELECT max(n.created_at) AS at FROM inventory.stale_lot_notice n WHERE n.shipment_item_id = i.id
           ) notice ON true
          WHERE s.status = ANY($1::text[])
            AND ($2::bigint IS NULL OR s.wholesaler_id = $2::bigint)
            AND ($3::bigint IS NULL OR i.product_id = $3::bigint)
            AND ${dayOf('s.received_at')} <= ${day} - $4::int
       )
       SELECT id::text, wholesaler_id::text AS "wholesalerId", product_id::text AS "productId",
              variant_id::text AS "variantId", sku, to_char(received_on, 'YYYY-MM-DD') AS "receivedOn",
              sale_at AS "lastSaleAt", to_char(sale_on, 'YYYY-MM-DD') AS "lastSaleOn",
              -- GREATEST NULL ni e’tiborsiz qoldiradi: sotuv bo‘lmagan — qabul kunidan
              (${day} - GREATEST(received_on, sale_on))::int AS "daysWithoutSale",
              notified_at AS "notifiedAt"
         FROM line
        WHERE ${day} - GREATEST(received_on, sale_on) >= $4::int`,
      [
        [InboundShipmentStatus.RECEIVED, InboundShipmentStatus.DISCREPANCY],
        filter.wholesalerId,
        filter.productId,
        STALE_LOT_DAYS,
        filter.day ?? null,
      ],
    )) as CandidateRow[];
    if (!rows.length) return [];

    const groups = new Map<string, CandidateRow[]>();
    for (const row of rows) {
      const key = `${row.wholesalerId}:${row.productId}`;
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
    const result: StaleLot[] = [];
    for (const group of groups.values()) {
      const { wholesalerId, productId } = group[0];
      const items = new Map<string, WholesalerStockLotDto[]>();
      for (const item of await this.stock.lotItems(manager, {
        wholesalerId,
        productId,
      }))
        if (item.status === WholesalerLotStatus.ON_SALE)
          items.set(item.id, [...(items.get(item.id) ?? []), item]);
      for (const row of group) {
        const parts = items.get(row.id);
        const item = parts?.at(-1);
        if (!parts || !item) continue;
        result.push({
          id: row.id,
          number: item.number,
          stockLotId: item.stockLotId,
          batch: item.batch,
          productId: row.productId,
          productName: item.productName,
          sku: row.sku,
          variantId: row.variantId,
          receivedAt: item.receivedAt,
          lastSaleAt: row.lastSaleAt,
          daysWithoutSale: Number(row.daysWithoutSale),
          onHand: item.onHand,
          // Partiya yacheykalar orasida bo‘linsa (BE-59) bitta postavka qatorida bir necha `stock_lot` bo‘ladi va
          // `lotItems` har biriga alohida qator beradi: `onHand` — bittasi, `totalOnHand` — hammasi (BE-118)
          totalOnHand: parts.reduce((sum, part) => sum + part.onHand, 0),
          expiryDate: item.expiryDate,
          notifiedAt: row.notifiedAt,
          returnRequest: item.returnRequest,
          wholesalerId,
          receivedOn: row.receivedOn,
          lastSaleOn: row.lastSaleOn,
        });
      }
    }
    return result.sort(
      (a, b) =>
        b.daysWithoutSale - a.daysWithoutSale ||
        byId(a.wholesalerId, b.wholesalerId) ||
        byId(a.id, b.id),
    );
  }

  /** Haftalik ro‘yxat: optovik bo‘yicha alohida tranzaksiya (bittasining xatosi boshqasiga tegmaydi). */
  private async notifyWeek(
    weekStart: string,
  ): Promise<{ wholesalers: number; lots: number }> {
    const byWholesaler = new Map<string, StaleLot[]>();
    for (const lot of await this.staleLots(this.dataSource.manager, {
      wholesalerId: null,
      productId: null,
    })) {
      // optovik qaytarib olishni allaqachon so‘ragan — eslatma kerak emas (ro‘yxatda «so‘rov yuborilgan»)
      if (lot.returnRequest) continue;
      const own = byWholesaler.get(lot.wholesalerId);
      if (own) own.push(lot);
      else byWholesaler.set(lot.wholesalerId, [lot]);
    }
    let wholesalers = 0;
    let total = 0;
    for (const [wholesalerId, lots] of byWholesaler) {
      try {
        const count = await this.dataSource.transaction((manager) =>
          recordStaleLotsWeekly(manager, { wholesalerId, weekStart, lots }),
        );
        if (count) {
          wholesalers += 1;
          total += count;
        }
      } catch (error) {
        this.logger.error(
          `Sotilmagan partiyalar: optovik ${wholesalerId} xabari yozilmadi — ${(error as Error)?.message}`,
        );
      }
    }
    return { wholesalers, lots: total };
  }

  /** Joriy hafta dushanbasi (Toshkent) — `YYYY-MM-DD`. */
  private async weekStart(): Promise<string> {
    const [row] = (await this.dataSource.query(
      `SELECT to_char(date_trunc('week', ${TODAY_SQL})::date, 'YYYY-MM-DD') AS week`,
    )) as Array<{ week: string }>;
    return row.week;
  }
}

/**
 * Bitta optovikning haftalik xabari — chaqiruvchi tranzaksiyasida: `stale_lot_notice` qatorlari va outbox hodisasi birga
 * (rollback bo‘lsa ikkalasi ham yo‘q). Optovik shu hafta xabar olgan bo‘lsa — hech narsa yozilmaydi; xabarga kirgan
 * partiya soni qaytadi.
 */
export async function recordStaleLotsWeekly(
  manager: EntityManager,
  input: { wholesalerId: string; weekStart: string; lots: StaleLot[] },
): Promise<number> {
  const { wholesalerId, weekStart } = input;
  if (!input.lots.length) return 0;
  const [done] = (await manager.query(
    `SELECT 1 FROM inventory.stale_lot_notice WHERE wholesaler_id = $1 AND week_start = $2::date LIMIT 1`,
    [wholesalerId, weekStart],
  )) as unknown[];
  if (done) return 0;
  const inserted = (await manager.query(
    `INSERT INTO inventory.stale_lot_notice (week_start, wholesaler_id, shipment_item_id, on_hand, days_without_sale)
     SELECT $1::date, $2::bigint, x.item, x.qty, x.days
       FROM unnest($3::bigint[], $4::int[], $5::int[]) AS x(item, qty, days)
     ON CONFLICT (shipment_item_id, week_start) DO NOTHING
     RETURNING shipment_item_id::text AS id`,
    [
      weekStart,
      wholesalerId,
      input.lots.map((lot) => lot.id),
      input.lots.map((lot) => lot.onHand),
      input.lots.map((lot) => lot.daysWithoutSale),
    ],
  )) as Array<{ id: string }>;
  const ids = new Set(inserted.map((row) => row.id));
  const lots = input.lots.filter((lot) => ids.has(lot.id));
  if (!lots.length) return 0;
  const payload: StaleLotsWeeklyEvent = {
    eventId: `stale-lots:${wholesalerId}:${weekStart}`,
    wholesalerId,
    weekStart,
    staleDays: STALE_LOT_DAYS,
    lotCount: lots.length,
    quantity: lots.reduce((sum, lot) => sum + lot.onHand, 0),
    lots: lots.slice(0, STALE_LOTS_EVENT_LINES).map((lot) => ({
      lotId: lot.id,
      lotNumber: lot.number,
      productId: lot.productId,
      productName: lot.productName,
      sku: lot.sku,
      batch: lot.batch,
      onHand: lot.onHand,
      receivedOn: lot.receivedOn,
      lastSaleOn: lot.lastSaleOn,
      daysWithoutSale: lot.daysWithoutSale,
    })),
  };
  await recordOutboxEvent(manager, 'inventory', {
    aggregateType: 'wholesaler',
    aggregateId: wholesalerId,
    eventType: STALE_LOTS_WEEKLY_EVENT,
    payload,
  });
  return lots.length;
}

/** Kabinet qatori — ichki maydonlarsiz (optovik, kunlar matni). */
function cabinetView(lot: StaleLot): WholesalerStaleLotDto {
  return {
    id: lot.id,
    number: lot.number,
    stockLotId: lot.stockLotId,
    batch: lot.batch,
    productId: lot.productId,
    productName: lot.productName,
    sku: lot.sku,
    variantId: lot.variantId,
    receivedAt: lot.receivedAt,
    lastSaleAt: lot.lastSaleAt,
    daysWithoutSale: lot.daysWithoutSale,
    onHand: lot.onHand,
    totalOnHand: lot.totalOnHand,
    expiryDate: lot.expiryDate,
    notifiedAt: lot.notifiedAt,
    returnRequest: lot.returnRequest,
  };
}
