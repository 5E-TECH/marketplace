import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  AttentionVariant,
  CELL_MOVE_REFERENCE,
  defectActNumber,
  InboundShipmentStatus,
  LOT_EXPIRY_WARNING_DAYS,
  LOT_MIN_SHELF_DAYS,
  LotReturnRequestStatus,
  lotReturnRequestNumber,
  ReservationStatus,
  StockMovementType,
  WarehouseOwnerType,
  WHOLESALER_LOTS_LIMIT,
  WHOLESALER_MOVEMENTS_LIMIT,
  WHOLESALER_PRODUCT_RETURNS_LIMIT,
  WHOLESALER_RESERVED_ORDERS_LIMIT,
  WholesalerLotStatus,
  WholesalerMovementActKind,
  wholesalerMovementsInput,
  WholesalerMovementSourceKind,
  WholesalerMovementsResult,
  WholesalerMovementType,
  WholesalerReturnInspectionsInput,
  WholesalerReturnInspectionsResult,
  wholesalerReturnsInput,
  WholesalerSoldUnit,
  WholesalerStockLotDto,
  WholesalerStockMovementDto,
  WholesalerStockReservedOrdersDto,
  WholesalerStockRowDto,
  WholesalerStockTotals,
  wholesalerReturnActNumber,
  WholesalerReturnLineSource,
} from '@app/common';
import { shipmentNumber } from './inbound.service';
import { blockedByVariant, TODAY_SQL } from './stock-lots';
import { orderNumber } from './wholesaler-attention.service';
import { returnedReturnDefectsByVariant } from './wholesaler-return-readers';
import {
  handedLotReturnByItemJoin,
  returnedQtyJoin,
  WHOLESALER_RETURN_LINE_REF,
} from './wholesaler-return.queries';

const ID = /^[1-9]\d{0,18}$/;

interface LotLineRow {
  id: string;
  shipmentId: string;
  productId: string;
  productName: string;
  variantId: string;
  batch: string | null;
  receivedAt: Date;
  declared: number;
  received: number;
  defective: number;
  /** BE-57 (R4): shu postavka qatoridan qaytarib olish akti bilan optovikka topshirilgan dona. */
  lotReturned: number;
  cell: string | null;
  /** Muddatli partiya bo‘lagi (BE-59: bo‘lingan bo‘lsa — qoldig‘i bor eng eskisi); `lotQuantity` — hamma bo‘laklar. */
  stockLotId: string | null;
  lotQuantity: number | null;
  expiryDate: string | null;
  saleUntil: string | null;
  daysLeft: number | null;
  saleDaysLeft: number | null;
  blocked: boolean | null;
  /** Ochiq qaytarib olish so‘rovi (yo‘q — null). */
  requestId: string | null;
  requestQuantity: number | null;
  requestStatus: LotReturnRequestStatus | null;
  requestCreatedAt: Date | null;
  /** BE-57: so‘rovning olib ketish kuni (`YYYY-MM-DD`). */
  requestPickupDate: string | null;
}

interface MovementRow {
  /** Harakat ID si yoki qabuldagi brakda postavka qatori ID si. */
  seq: string;
  synthetic: boolean;
  at: Date;
  kind: WholesalerMovementType;
  variantId: string;
  quantity: number;
  onHand: number | null;
  reserved: number | null;
  refType: string | null;
  refId: string | null;
  orderRef: string | null;
  /** BE-57 (R7): optovikka topshirish — akt qatorining akti (`WHOLESALER_RETURN_LINE`). */
  actId: string | null;
  /** BE-57 (R7): akt qatorining postavkasi (qabuldagi brak va qaytarib olish) — partiya `PS-…`. */
  lotShipmentId: string | null;
}

/**
 * Ombor turi → FE-23 §9 turi (SQL): `RETURN_TO_SUPPLIER` (BE-57, optovikka OT-akt bilan topshirildi) — `WRITTEN_OFF`
 * (frontend «Hisobdan chiqdi»; alohida tur — frontend keyingi ishi) [taklif]; tuzatish va hozir yozilmaydigan turlar
 * (`WRITE_OFF`, `OUTBOUND`, `TRANSFER`) ishorasi bo‘yicha — musbat kirim, manfiy hisobdan chiqarish (qator yo‘qolmaydi)
 * [taklif].
 */
const MOVEMENT_KIND_SQL = `CASE m.type
    WHEN '${StockMovementType.RETURN_TO_SUPPLIER}' THEN '${WholesalerMovementType.WRITTEN_OFF}'
    WHEN '${StockMovementType.INBOUND}' THEN '${WholesalerMovementType.RECEIVED}'
    WHEN '${StockMovementType.RESERVE}' THEN '${WholesalerMovementType.RESERVED}'
    WHEN '${StockMovementType.RELEASE}' THEN '${WholesalerMovementType.RELEASED}'
    WHEN '${StockMovementType.COMMIT}' THEN '${WholesalerMovementType.SHIPPED}'
    WHEN '${StockMovementType.RETURN}' THEN '${WholesalerMovementType.RETURNED}'
    WHEN '${StockMovementType.DEFECT}' THEN '${WholesalerMovementType.DEFECT}'
    ELSE CASE WHEN m.quantity > 0 THEN '${WholesalerMovementType.RECEIVED}'
              ELSE '${WholesalerMovementType.WRITTEN_OFF}' END
  END`;
/** Harakat yozuvchilari (`saveMovement`) bergan manba turi. */
const REF_RESERVATION = 'RESERVATION';
const REF_RETURN_INSPECTION = 'RETURN_INSPECTION';
const REF_INBOUND_SHIPMENT = 'INBOUND_SHIPMENT';

type VariantRef = Pick<
  WholesalerStockRowDto,
  'productId' | 'productName' | 'variantId' | 'sku'
>;

/**
 * BE-30 (OPT-3, TC2): optovik paneli — ombor raqamlari inventory jadvallarining o‘zidan (admin qoldiq ro‘yxati bilan bir
 * xil hisob): omborda va bandda — `stock`; sotuvda bor — omborda − band − muddati sabab to‘silgan partiya (BE-17);
 * yo‘lda — e’lon qilingan, hali qabul qilinmagan postavka; qaytgan — RETURN, brak — qabuldagi brak va qaytganlarni
 * saralashdagi DEFECT. Optovik variantlari catalog dan (gateway beradi).
 *
 * Sotilgan — moliya hisobidan (gateway `finance.wholesaler.sold-units` dan beradi): yetkazilgan va teskari yozilmagan
 * dona — OPT-3 «raqamlar ombor va moliya hisobi bilan mos». COMMIT (Elchi’ga topshirish) sotuv emas: posilka qaytishi
 * mumkin. Topshirilgan, lekin hali sotilmagan va qaytib saralanmagan dona — «mijozga yo‘lda» (TZ manbasi: «sotuvga
 * chiqib taqdiri hali aniq emas») [taklif].
 */
@Injectable()
export class WholesalerStockService {
  constructor(private readonly dataSource: DataSource) {}

  async summary(input: {
    wholesalerId: string;
    variants: VariantRef[];
    /** Moliyadagi sotilgan dona, mahsulot bo‘yicha (berilmasa — 0). */
    sold?: WholesalerSoldUnit[];
  }): Promise<{
    items: WholesalerStockRowDto[];
    totals: WholesalerStockTotals;
  }> {
    const wholesalerId = String(input?.wholesalerId ?? '');
    const variants = (input?.variants ?? []).filter((v) =>
      /^\d+$/.test(String(v?.variantId ?? '')),
    );
    const ids = variants.map((v) => String(v.variantId));
    const stock = (await this.dataSource.query(
      `SELECT variant_id::text AS "variantId", warehouse_id::text AS "warehouseId",
              quantity_on_hand AS "onHand", quantity_reserved AS reserved
         FROM inventory.stock WHERE variant_id = ANY($1::bigint[])`,
      [ids],
    )) as Array<{
      variantId: string;
      warehouseId: string;
      onHand: number;
      reserved: number;
    }>;
    const moves = (await this.dataSource.query(
      `SELECT variant_id::text AS "variantId", type, COALESCE(SUM(ABS(quantity)), 0)::int AS qty
         FROM inventory.stock_movement
        WHERE variant_id = ANY($1::bigint[]) AND type = ANY($2::text[])
        GROUP BY variant_id, type`,
      [
        ids,
        [
          StockMovementType.COMMIT,
          StockMovementType.RETURN,
          StockMovementType.DEFECT,
        ],
      ],
    )) as Array<{ variantId: string; type: StockMovementType; qty: number }>;
    // BE-57 (R8): brak — optovikka OT-akt bilan topshirilgani ayirilgan (kabinet brak ro‘yxati bilan bir hisob)
    const inbound = (await this.dataSource.query(
      `SELECT i.variant_id::text AS "variantId",
              COALESCE(SUM(i.declared_qty) FILTER (WHERE s.status = ANY($3::text[])), 0)::int AS "inTransit",
              COALESCE(SUM(GREATEST(COALESCE(i.defective_qty, 0) - rt.qty, 0)), 0)::int AS defective
         FROM inventory.inbound_shipment_item i
         JOIN inventory.inbound_shipment s ON s.id = i.shipment_id
         ${returnedQtyJoin(WholesalerReturnLineSource.INBOUND, 'rt', 'i.id')}
        WHERE s.wholesaler_id = $1 AND i.variant_id = ANY($2::bigint[])
        GROUP BY i.variant_id`,
      [
        wholesalerId,
        ids,
        [InboundShipmentStatus.DECLARED, InboundShipmentStatus.IN_TRANSIT],
      ],
    )) as Array<{ variantId: string; inTransit: number; defective: number }>;
    const returnedToSupplier = await returnedReturnDefectsByVariant(
      this.dataSource.manager,
      ids,
    );

    const blocked = new Map<string, number>();
    for (const warehouseId of new Set(stock.map((row) => row.warehouseId)))
      for (const [variantId, qty] of await blockedByVariant(
        this.dataSource.manager,
        stock
          .filter((row) => row.warehouseId === warehouseId)
          .map((row) => row.variantId),
        warehouseId,
      ))
        blocked.set(variantId, (blocked.get(variantId) ?? 0) + qty);

    const moved = (variantId: string, type: StockMovementType) =>
      moves.find((m) => m.variantId === variantId && m.type === type)?.qty ?? 0;
    // Elchi’ga topshirilgan, hali qaytib saralanmagan dona — sotilgan yoki mijozga yo‘lda
    const shippedNet = (variantId: string) =>
      Math.max(
        0,
        moved(variantId, StockMovementType.COMMIT) -
          moved(variantId, StockMovementType.RETURN) -
          moved(variantId, StockMovementType.DEFECT),
      );
    // Sotilgan — moliyadan, mahsulot bo‘yicha (ledger qatorida variant yo‘q). CPA mahsulotida bitta faol variant (BE-07);
    // bir nechta bo‘lsa, son variantlarga ular topshirgan (qaytmagan) dona bo‘yicha taqsimlanadi, qoldig‘i — eng ko‘p
    // topshirganiga: mahsulot jami ham, har variantning «mijozga yo‘lda» si ham to‘g‘ri qoladi.
    const soldByProduct = new Map<string, number>();
    for (const row of input?.sold ?? []) {
      const quantity = Number(row?.quantity);
      if (!Number.isSafeInteger(quantity) || quantity <= 0) continue;
      const productId = String(row?.productId ?? '');
      soldByProduct.set(
        productId,
        (soldByProduct.get(productId) ?? 0) + quantity,
      );
    }
    const soldByVariant = new Map<string, number>();
    for (const [productId, total] of soldByProduct) {
      const own = variants
        .filter((v) => String(v.productId) === productId)
        .map((v) => String(v.variantId))
        .sort((a, b) => shippedNet(b) - shippedNet(a) || Number(a) - Number(b));
      if (!own.length) continue;
      let left = total;
      for (const variantId of own) {
        const take = Math.min(left, shippedNet(variantId));
        soldByVariant.set(variantId, take);
        left -= take;
      }
      soldByVariant.set(own[0], (soldByVariant.get(own[0]) ?? 0) + left);
    }
    const items = variants.map<WholesalerStockRowDto>((v) => {
      const variantId = String(v.variantId);
      const own = stock.filter((row) => row.variantId === variantId);
      const onHand = sum(own.map((row) => Number(row.onHand)));
      const reserved = sum(own.map((row) => Number(row.reserved)));
      const receipt = inbound.find((r) => r.variantId === variantId);
      const sold = soldByVariant.get(variantId) ?? 0;
      const returned = moved(variantId, StockMovementType.RETURN);
      // saralashdagi brak (DEFECT) − optovikka topshirilgani (R8: harakatlar va `shippedNet` o‘zgarmaydi)
      const returnedDefective = Math.max(
        0,
        moved(variantId, StockMovementType.DEFECT) -
          (returnedToSupplier.get(variantId) ?? 0),
      );
      return {
        productId: String(v.productId),
        productName: v.productName,
        variantId: String(v.variantId),
        sku: v.sku,
        onHand,
        reserved,
        available: Math.max(
          0,
          onHand - reserved - (blocked.get(String(v.variantId)) ?? 0),
        ),
        inTransit: receipt?.inTransit ?? 0,
        // Elchi’ga topshirilgan (COMMIT) dona uch holatdan birida: mijozga yo‘lda, sotilgan yoki qaytib saralangan
        outForDelivery: Math.max(0, shippedNet(variantId) - sold),
        sold,
        returned,
        defective: (receipt?.defective ?? 0) + returnedDefective,
      };
    });
    const keys = [
      'onHand',
      'reserved',
      'available',
      'inTransit',
      'outForDelivery',
      'sold',
      'returned',
      'defective',
    ] as const;
    const totals = Object.fromEntries(
      keys.map((key) => [key, sum(items.map((item) => item[key]))]),
    ) as WholesalerStockTotals;
    return { items, totals };
  }

  /**
   * BE-25 (FE-23 §8): partiya = `RECEIVED` / `DISCREPANCY` postavkaning qatori (yangisi tepada, 500 tagacha). Qoldiq:
   * muddatli qator — ombor partiyasining o‘zi (`stock_lot`, chiqim FEFO bilan kamaytiradi); muddatsiz — SKU ning HQ
   * qoldig‘idan muddatli partiyalar ayirilib, eng yangi qatorlarga taqsimlanadi (har biri ≤ kelgan − brak): chiqim eski
   * partiyadan boshlanadi, yangisida qoldiq qoladi. `WITHDRAWN` — band qilishni to‘sadigan shart (`blockedByVariant`)
   * bilan bir xil. Holat faqat ombor sotuvi bo‘yicha, katalog holatisiz [taklif].
   */
  async lots(input: {
    wholesalerId: string;
    productId?: string | null;
  }): Promise<{ items: WholesalerStockLotDto[] }> {
    const wholesalerId = String(input?.wholesalerId ?? '');
    if (!ID.test(wholesalerId))
      throw new BadRequestException('Optovik ID si noto‘g‘ri');
    const productId =
      input?.productId === undefined || input?.productId === null
        ? null
        : String(input.productId);
    if (productId !== null && !ID.test(productId))
      throw new BadRequestException({
        message: 'productId musbat son bo‘lishi kerak',
        details: [
          { field: 'productId', error: 'productId musbat son bo‘lishi kerak' },
        ],
      });
    return {
      items: await this.lotItems(this.dataSource.manager, {
        wholesalerId,
        productId,
        limit: WHOLESALER_LOTS_LIMIT,
      }),
    };
  }

  /**
   * Partiyalar va har birining qoldig‘i — `lots()` va qaytarib olish so‘rovi (`1..onHand` tekshiruvi) uchun bitta hisob.
   * `limit` siz — mahsulotning hamma qatorlari (muddatsiz qoldiq eng yangi qatordan taqsimlanadi, shuning uchun chegara
   * ichidagi qatorlar qiymati o‘zgarmaydi). `manager` — so‘rov tranzaksiyasi (partiya qulflangan holda).
   *
   * BE-57 (R4): muddatsiz qatorning chegarasi = kelgan − brak − shu qatordan qaytarib olish akti bilan topshirilgan
   * dona. Aks holda yangi qatordan qaytarilgan tovar (omborda kamaygan) taqsimotda eski qatordan ayirilardi. Muddatli
   * qator aniq (`stock_lot.quantity`). Javobdagi `received`/`defective` o‘zgarmaydi (xom). `pendingLotReturned` —
   * topshirish tranzaksiyasida shu paytgacha qo‘llangan qaytarib olish qatorlari (postavka qatori → dona): akt hali
   * `HANDED` emas, lekin ular ham chegaradan ayiriladi (aks holda keyingi qator uchun eski qator kam ko‘rinardi).
   *
   * BE-59: yacheykadan yacheykaga qisman ko‘chirilgan partiya bir necha `stock_lot` ga bo‘linadi — optovik uchun u bitta
   * partiya, `limit` ham postavka qatorlarini sanaydi: `onHand` — hamma bo‘laklar yig‘indisi; `stockLotId` — qoldig‘i bor
   * eng eski bo‘lak (hammasi bo‘sh — asl bo‘lak); muddat va holat — partiyaniki (bo‘linishda ko‘chiriladi, hammasida bir
   * xil; farq qilib qolsa — eng yaqini); `cell` — qabuldagi yacheyka (ko‘chirishda o‘zgarmaydi).
   */
  async lotItems(
    manager: EntityManager,
    input: {
      wholesalerId: string;
      productId: string | null;
      limit?: number;
      pendingLotReturned?: ReadonlyMap<string, number>;
    },
  ): Promise<WholesalerStockLotDto[]> {
    const lines = (await manager.query(
      `WITH line AS (
         SELECT i.*, s.received_at
           FROM inventory.inbound_shipment_item i
           JOIN inventory.inbound_shipment s ON s.id = i.shipment_id
          WHERE s.wholesaler_id = $1 AND s.status = ANY($2::text[])
            AND ($3::bigint IS NULL OR i.product_id = $3::bigint)
          ORDER BY s.received_at DESC, i.id DESC
          LIMIT $5
       ), lot AS (
         SELECT shipment_item_id, COALESCE(MIN(id) FILTER (WHERE quantity > 0), MIN(id)) AS id,
                SUM(quantity)::int AS quantity, MIN(expiry_date) AS expiry_date, MIN(sellable_until) AS sellable_until
           FROM inventory.stock_lot
          WHERE shipment_item_id IN (SELECT id FROM line)
          GROUP BY shipment_item_id
       )
       SELECT i.id::text, i.shipment_id::text AS "shipmentId", i.product_id::text AS "productId",
              i.product_name AS "productName", i.variant_id::text AS "variantId", i.batch,
              i.received_at AS "receivedAt", i.declared_qty AS declared,
              COALESCE(i.received_qty, 0) AS received, COALESCE(i.defective_qty, 0) AS defective,
              lr.qty AS "lotReturned", i.cell,
              l.id::text AS "stockLotId", l.quantity AS "lotQuantity",
              to_char(COALESCE(l.expiry_date, i.expiry_date), 'YYYY-MM-DD') AS "expiryDate",
              to_char(COALESCE(l.sellable_until, i.expiry_date - $4::int), 'YYYY-MM-DD') AS "saleUntil",
              (COALESCE(l.expiry_date, i.expiry_date) - ${TODAY_SQL})::int AS "daysLeft",
              (COALESCE(l.sellable_until, i.expiry_date - $4::int) - ${TODAY_SQL})::int AS "saleDaysLeft",
              l.sellable_until < ${TODAY_SQL} AS blocked,
              r.id::text AS "requestId", r.quantity AS "requestQuantity", r.status AS "requestStatus",
              r.created_at AS "requestCreatedAt", to_char(r.pickup_date, 'YYYY-MM-DD') AS "requestPickupDate"
         FROM line i
         LEFT JOIN lot l ON l.shipment_item_id = i.id
         ${handedLotReturnByItemJoin('lr', 'i.id')}
         -- ochiq so‘rov partiyada bittadan ko‘p emas (qisman UNIQUE indeks) — qator ko‘paymaydi
         LEFT JOIN inventory.lot_return_request r
           ON r.shipment_item_id = i.id AND r.status IN ('${LotReturnRequestStatus.REQUESTED}', '${LotReturnRequestStatus.SCHEDULED}')
        ORDER BY i.received_at DESC, i.id DESC`,
      [
        input.wholesalerId,
        [InboundShipmentStatus.RECEIVED, InboundShipmentStatus.DISCREPANCY],
        input.productId,
        LOT_MIN_SHELF_DAYS,
        input.limit ?? null,
      ],
    )) as LotLineRow[];
    const pool = await this.untrackedStock(
      lines.filter((line) => !line.stockLotId).map((line) => line.variantId),
      manager,
    );
    return lines.map((line) => {
      const accepted = Math.max(
        0,
        Number(line.received) -
          Number(line.defective) -
          Number(line.lotReturned ?? 0) -
          (input.pendingLotReturned?.get(line.id) ?? 0),
      );
      let onHand: number;
      if (line.stockLotId) onHand = Math.max(0, Number(line.lotQuantity));
      else {
        // eng yangi qatordan boshlab (so‘rov tartibi) — eskisi avval sotilgan
        const left = pool.get(line.variantId) ?? 0;
        onHand = Math.min(accepted, left);
        pool.set(line.variantId, left - onHand);
      }
      const status =
        onHand === 0
          ? WholesalerLotStatus.EMPTY
          : line.stockLotId && line.blocked
            ? WholesalerLotStatus.WITHDRAWN
            : WholesalerLotStatus.ON_SALE;
      return {
        id: line.id,
        number: shipmentNumber(line.shipmentId),
        stockLotId: line.stockLotId,
        batch: line.batch,
        shipmentId: line.shipmentId,
        productId: line.productId,
        productName: line.productName,
        receivedAt: line.receivedAt,
        declared: Number(line.declared),
        received: Number(line.received),
        defective: Number(line.defective),
        onHand,
        status,
        expiryDate: line.expiryDate,
        daysLeft: line.daysLeft === null ? null : Number(line.daysLeft),
        saleUntil: line.saleUntil,
        cell: line.cell,
        expiryWarning:
          status === WholesalerLotStatus.ON_SALE &&
          line.saleDaysLeft !== null &&
          Number(line.saleDaysLeft) <= LOT_EXPIRY_WARNING_DAYS,
        returnRequest: line.requestId
          ? {
              id: lotReturnRequestNumber(line.requestId),
              quantity: Number(line.requestQuantity),
              status: line.requestStatus!,
              createdAt: line.requestCreatedAt!,
              pickupDate: line.requestPickupDate,
            }
          : null,
      };
    });
  }

  /**
   * BE-25 (FE-23 §9): bandni ushlab turgan buyurtmalar — `HELD` band, qatorida shu optovik varianti (o‘chirilgan
   * mahsulotniki ham; panel `reserved` bilan bir manba — hamma ombor). Mahsulot bo‘yicha, bir buyurtma bir marta
   * (mahsulotning ikki varianti bo‘lsa ham), yangisi tepada, 20 tagacha [taklif]; raqam — `L-<buyurtma>`.
   */
  async reservedOrders(input: {
    wholesalerId: string;
    variants: AttentionVariant[];
  }): Promise<{ items: WholesalerStockReservedOrdersDto[] }> {
    const wholesalerId = String(input?.wholesalerId ?? '');
    if (!ID.test(wholesalerId))
      throw new BadRequestException({
        message: 'Optovik ID si noto‘g‘ri',
        details: [{ field: 'wholesalerId', error: 'Optovik ID si noto‘g‘ri' }],
      });
    const variants = (
      Array.isArray(input?.variants) ? input.variants : []
    ).filter(
      (v) =>
        String(v?.wholesalerId ?? '') === wholesalerId &&
        ID.test(String(v?.variantId ?? '')) &&
        ID.test(String(v?.productId ?? '')),
    );
    if (!variants.length) return { items: [] };
    const rows = (await this.dataSource.query(
      `WITH v AS (
         SELECT * FROM unnest($1::bigint[], $2::bigint[]) AS v(variant_id, product_id)
       ), held AS (
         SELECT v.product_id, r.id, r.order_ref, r.created_at
           FROM inventory.reservation r
           JOIN inventory.reservation_item ri ON ri.reservation_id = r.id
           JOIN v ON v.variant_id = ri.variant_id
          WHERE r.status = $3 AND ri.quantity > 0
          GROUP BY v.product_id, r.id
       ), ranked AS (
         SELECT product_id, order_ref,
                ROW_NUMBER() OVER (PARTITION BY product_id ORDER BY created_at DESC, id DESC) AS n
           FROM held
       )
       SELECT product_id::text AS "productId", order_ref::text AS "orderRef"
         FROM ranked
        WHERE n <= $4
        ORDER BY product_id, n`,
      [
        variants.map((v) => String(v.variantId)),
        variants.map((v) => String(v.productId)),
        ReservationStatus.HELD,
        WHOLESALER_RESERVED_ORDERS_LIMIT,
      ],
    )) as Array<{ productId: string; orderRef: string }>;
    const byProduct = new Map<string, string[]>();
    for (const row of rows)
      byProduct.set(row.productId, [
        ...(byProduct.get(row.productId) ?? []),
        orderNumber(row.orderRef),
      ]);
    return {
      items: [...byProduct].map(([productId, orders]) => ({
        productId,
        orders,
      })),
    };
  }

  /**
   * BE-25 (FE-23 §7): mahsulot kartasi «Qaytganlar» — inventory qismi.
   * - `restocked` — berilgan (buyurtma, variant) juftlari (checkout: oynada saralangan buyurtmalardagi shu optovik
   *   mahsulot qatorlari) bo‘yicha saralash natijasi: oynada (`since` Toshkent kunidan, `inspected_at`) saralangan va
   *   yaroqli qismi bor buyurtmalar — dona Σ sotiladigan, vaqt — saralangan vaqt, yangisi tepada, javob chegarasi
   *   (`WHOLESALER_PRODUCT_RETURNS_LIMIT`) tagacha — chegara hammasi brak buyurtmalar tashlangandan keyin. Juftlik bilan:
   *   buyurtmadagi boshqa optovik tovari kirmaydi. `uq_inventory_return_inspection (order_ref, variant_id)` bilan.
   * - `defective` — panel (`summary`) bilan aynan bir hisob, shu mahsulot variantlari bo‘yicha (karta `returns.defective
   *   || stock.defective` hech qachon ikki xil son ko‘rsatmaydi).
   */
  async productReturns(
    input: WholesalerReturnInspectionsInput,
  ): Promise<WholesalerReturnInspectionsResult> {
    const { wholesalerId, productId, since } = wholesalerReturnsInput(input);
    const variants = (
      Array.isArray(input?.variants) ? input.variants : []
    ).filter(
      (v) =>
        String(v?.productId ?? '') === productId &&
        ID.test(String(v?.variantId ?? '')),
    );
    const pairs = new Map<string, { orderRef: string; variantId: string }>();
    for (const line of Array.isArray(input?.lines) ? input.lines : []) {
      const orderRef = String(line?.orderRef ?? '');
      const variantId = String(line?.variantId ?? '');
      if (ID.test(orderRef) && ID.test(variantId))
        pairs.set(`${orderRef}:${variantId}`, { orderRef, variantId });
    }
    const lines = [...pairs.values()];
    const restocked = lines.length
      ? ((await this.dataSource.query(
          `SELECT r.order_ref::text AS "orderRef", SUM(r.sellable_qty)::int AS quantity,
                  MAX(r.inspected_at) AS at
             FROM unnest($1::bigint[], $2::bigint[]) AS l(order_ref, variant_id)
             JOIN inventory.return_inspection r
               ON r.order_ref = l.order_ref AND r.variant_id = l.variant_id
            WHERE r.inspected_at >= ($3::date)::timestamp AT TIME ZONE 'Asia/Tashkent'
            GROUP BY r.order_ref
           HAVING SUM(r.sellable_qty) > 0
            ORDER BY MAX(r.inspected_at) DESC, r.order_ref DESC
            LIMIT $4`,
          [
            lines.map((line) => line.orderRef),
            lines.map((line) => line.variantId),
            since,
            WHOLESALER_PRODUCT_RETURNS_LIMIT,
          ],
        )) as Array<{ orderRef: string; quantity: number; at: Date }>)
      : [];
    const defective = variants.length
      ? (await this.summary({ wholesalerId, variants })).totals.defective
      : 0;
    return {
      restocked: restocked.map((row) => ({
        orderRef: row.orderRef,
        quantity: Number(row.quantity),
        at: new Date(row.at).toISOString(),
      })),
      defective,
    };
  }

  /**
   * BE-25 (FE-23 §9): harakatlar jurnali — optovik variantlarining HQ qoldig‘idagi `stock_movement` (o‘chirilgan
   * mahsulotniki ham), davr Toshkent kunlari (ikkalasi ham kiradi), yangisi tepada, 1000 tagacha (`truncated`).
   * Manba — harakat yozuvchisi bergan `reference_type`/`reference_id`:
   * - `INBOUND` (`INBOUND_SHIPMENT` = postavka) → `RECEIVED`, manba va qabul akti — postavka (PS-…), partiya — PS-…;
   *   qo‘lda kirim (manbasiz) va musbat tuzatish → `RECEIVED`, manba `ADJUSTMENT`;
   * - `RESERVE`, `RELEASE`, `COMMIT` (`RESERVATION` = band, `order_ref` — buyurtma) → `RESERVED`, `RELEASED`,
   *   `SHIPPED`, manba buyurtma L-… (topshirish aktini gateway checkout dan qo‘yadi);
   * - `RETURN` (`RESERVATION` yoki `RETURN_INSPECTION` = buyurtma) → `RETURNED`, manba qaytgan posilka L-…;
   * - `DEFECT` (`RETURN_INSPECTION`) → `DEFECT`, manba L-…, brak akti BA-…;
   * - `RETURN_TO_SUPPLIER` (`WHOLESALER_RETURN_LINE` = OT-akt qatori, BE-57 R7) → `WRITTEN_OFF`, manba va hujjat
   *   `HANDOVER` OT-…, partiya — qabuldagi brak va qaytarib olish qatorida PS-… (saralashdagi brakda null);
   * - manfiy tuzatish → `WRITTEN_OFF`, manba `ADJUSTMENT`.
   * Qabuldagi brak harakat yozmaydi — postavka qatoridan (`defective_qty > 0`, vaqt — qabul) `DEFECT` qatori, qoldiq
   * — o‘sha postavka kirimidan keyingi (yaroqlisi bo‘lmasa — undan oldingi oxirgi harakat). Miqdor ishorasi bilan.
   * Tuzatish sababi va xodim ko‘rsatilmaydi.
   */
  async movements(input: unknown): Promise<WholesalerMovementsResult> {
    const { wholesalerId, variants, from, to, type, productId } =
      wholesalerMovementsInput(input);
    const own = variants.filter(
      (v) =>
        String(v?.wholesalerId ?? '') === wholesalerId &&
        ID.test(String(v?.variantId ?? '')) &&
        ID.test(String(v?.productId ?? '')) &&
        (productId === null || String(v.productId) === productId),
    );
    if (!own.length) return { items: [], truncated: false };
    const byVariant = new Map(own.map((v) => [String(v.variantId), v]));
    const rows = (await this.dataSource.query(
      `WITH st AS (
         SELECT s.id, s.variant_id
           FROM inventory.stock s
           JOIN inventory.warehouse w ON w.id = s.warehouse_id
          WHERE w.owner_type = $2 AND s.variant_id = ANY($1::bigint[])
       ), moves AS (
         -- avval sahifa (LIMIT), keyin band — davrdagi hamma harakatga emas, chiqadigan 1001 tasiga
         SELECT x.seq, FALSE AS synthetic, x.at, x.kind, x.variant_id, x.quantity, x."onHand", x.reserved,
                x."refType", x."refId",
                COALESCE(r.order_ref,
                         CASE WHEN x."refType" = '${REF_RETURN_INSPECTION}' THEN x."refId" END) AS "orderRef",
                wl.act_id AS "actId", wi.shipment_id AS "lotShipmentId"
           FROM (
             SELECT m.id AS seq, m.created_at AS at, k.kind, m.variant_id, m.quantity,
                    m.on_hand_after AS "onHand", m.reserved_after AS reserved,
                    m.reference_type AS "refType", m.reference_id AS "refId"
               FROM inventory.stock_movement m
               JOIN st ON st.id = m.stock_id
               CROSS JOIN LATERAL (SELECT ${MOVEMENT_KIND_SQL} AS kind) k
              WHERE m.created_at >= ($3::date)::timestamp AT TIME ZONE 'Asia/Tashkent'
                AND m.created_at < ($4::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent'
                AND ($5::text IS NULL OR k.kind = $5::text)
                -- BE-59: yacheykadan yacheykaga ko‘chirish qoldiqni o‘zgartirmaydi — optovik jurnaliga kirmaydi
                AND m.reference_type IS DISTINCT FROM '${CELL_MOVE_REFERENCE}'
              ORDER BY m.created_at DESC, m.id DESC
              LIMIT $8
           ) x
           LEFT JOIN inventory.reservation r
             ON x."refType" = '${REF_RESERVATION}' AND r.id = x."refId"
           -- BE-57 (R7): optovikka topshirish — akt qatori → OT-akt va partiya (postavka qatori)
           LEFT JOIN inventory.wholesaler_return_act_line wl
             ON x."refType" = '${WHOLESALER_RETURN_LINE_REF}' AND wl.id = x."refId"
           LEFT JOIN inventory.inbound_shipment_item wi ON wi.id = wl.shipment_item_id
       ), receiving AS (
         SELECT i.id AS seq, TRUE AS synthetic, s.received_at AS at, '${WholesalerMovementType.DEFECT}' AS kind,
                i.variant_id, i.defective_qty AS quantity,
                COALESCE(b1."onHand", b2."onHand") AS "onHand", COALESCE(b1.reserved, b2.reserved) AS reserved,
                '${REF_INBOUND_SHIPMENT}'::varchar AS "refType", s.id AS "refId", NULL::bigint AS "orderRef",
                NULL::bigint AS "actId", NULL::bigint AS "lotShipmentId"
           FROM inventory.inbound_shipment_item i
           JOIN inventory.inbound_shipment s ON s.id = i.shipment_id
           -- qoldiq: o‘sha postavka kirimidan keyingi ...
           LEFT JOIN LATERAL (
             SELECT m.on_hand_after AS "onHand", m.reserved_after AS reserved
               FROM inventory.stock_movement m
               JOIN st ON st.id = m.stock_id
              WHERE m.reference_type = '${REF_INBOUND_SHIPMENT}' AND m.reference_id = s.id
                AND m.variant_id = i.variant_id
              ORDER BY m.id DESC
              LIMIT 1
           ) b1 ON TRUE
           -- ... yaroqlisi bo‘lmasa (kirim yozilmagan) — qabulgacha oxirgi harakatdan; kirim bo‘lsa so‘ralmaydi
           LEFT JOIN LATERAL (
             SELECT m.on_hand_after AS "onHand", m.reserved_after AS reserved
               FROM st
               JOIN inventory.stock_movement m ON m.stock_id = st.id
              WHERE b1."onHand" IS NULL AND st.variant_id = i.variant_id
                AND m.created_at = (SELECT MAX(p.created_at) FROM inventory.stock_movement p
                                     WHERE p.stock_id = st.id AND p.created_at <= s.received_at)
              ORDER BY m.id DESC
              LIMIT 1
           ) b2 ON TRUE
          WHERE ($5::text IS NULL OR $5::text = '${WholesalerMovementType.DEFECT}')
            AND s.wholesaler_id = $6 AND s.status = ANY($7::text[])
            AND i.variant_id = ANY($1::bigint[]) AND i.defective_qty > 0
            AND s.received_at >= ($3::date)::timestamp AT TIME ZONE 'Asia/Tashkent'
            AND s.received_at < ($4::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent'
          ORDER BY s.received_at DESC, i.id DESC
          LIMIT $8
       )
       SELECT seq::text, synthetic, at, kind, variant_id::text AS "variantId", quantity, "onHand", reserved,
              "refType", "refId"::text, "orderRef"::text, "actId"::text, "lotShipmentId"::text
         FROM (SELECT * FROM moves UNION ALL SELECT * FROM receiving) x
        ORDER BY at DESC, synthetic DESC, seq DESC
        LIMIT $8`,
      [
        [...byVariant.keys()],
        WarehouseOwnerType.HQ,
        from,
        to,
        type,
        wholesalerId,
        [InboundShipmentStatus.RECEIVED, InboundShipmentStatus.DISCREPANCY],
        WHOLESALER_MOVEMENTS_LIMIT + 1,
      ],
    )) as MovementRow[];
    return {
      items: rows
        .slice(0, WHOLESALER_MOVEMENTS_LIMIT)
        .map((row) => movementView(row, byVariant.get(row.variantId)!)),
      truncated: rows.length > WHOLESALER_MOVEMENTS_LIMIT,
    };
  }

  /** Muddatsiz qatorlarga taqsimlanadigan qoldiq: HQ `quantity_on_hand` − shu SKU partiyalari (variant bo‘yicha). */
  private async untrackedStock(
    variantIds: string[],
    manager: EntityManager = this.dataSource.manager,
  ): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    const ids = [...new Set(variantIds)];
    if (!ids.length) return result;
    const rows = (await manager.query(
      `SELECT s.variant_id::text AS "variantId",
              s.quantity_on_hand - COALESCE((
                SELECT SUM(l.quantity) FROM inventory.stock_lot l
                 WHERE l.variant_id = s.variant_id AND l.warehouse_id = s.warehouse_id
                   AND l.quantity > 0), 0) AS free
         FROM inventory.stock s
        WHERE s.variant_id = ANY($1::bigint[])
          AND s.warehouse_id = (SELECT w.id FROM inventory.warehouse w
                                 WHERE w.owner_type = $2 AND w.is_deleted = FALSE AND w.is_active = TRUE
                                 LIMIT 1)`,
      [ids, WarehouseOwnerType.HQ],
    )) as Array<{ variantId: string; free: number }>;
    for (const row of rows)
      result.set(row.variantId, Math.max(0, Number(row.free)));
    return result;
  }
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** Jurnal qatori: manba, hujjat va partiya (faqat kirim va qabuldagi brakda) — `movements()` qoidasi bo‘yicha. */
function movementView(
  row: MovementRow,
  variant: AttentionVariant,
): WholesalerStockMovementDto {
  const shipment =
    row.refType === REF_INBOUND_SHIPMENT && row.refId ? row.refId : null;
  const adjustment = {
    source: {
      kind: WholesalerMovementSourceKind.ADJUSTMENT,
      id: row.seq,
      number: `#${row.seq}`,
    },
    act: null,
    lotNumber: null,
  };
  const order = (kind: WholesalerMovementSourceKind) =>
    row.orderRef
      ? {
          source: { kind, id: row.orderRef, number: orderNumber(row.orderRef) },
          act: null,
          lotNumber: null,
        }
      : adjustment;
  let refs: Pick<WholesalerStockMovementDto, 'source' | 'act' | 'lotNumber'>;
  if (row.refType === WHOLESALER_RETURN_LINE_REF && row.actId) {
    // BE-57 (R7): optovikka topshirish — manba va hujjat OT-akt (kabinet `acts/OT-….pdf` ni yuklaydi) [taklif]
    const number = wholesalerReturnActNumber(row.actId);
    refs = {
      source: {
        kind: WholesalerMovementSourceKind.HANDOVER,
        id: number,
        number,
      },
      act: { kind: WholesalerMovementActKind.HANDOVER, id: number, number },
      lotNumber: row.lotShipmentId ? shipmentNumber(row.lotShipmentId) : null,
    };
  } else if (
    shipment &&
    (row.kind === WholesalerMovementType.RECEIVED || row.synthetic)
  ) {
    const number = shipmentNumber(shipment);
    refs = {
      source: {
        kind: WholesalerMovementSourceKind.SHIPMENT,
        id: shipment,
        number,
      },
      act: { kind: WholesalerMovementActKind.RECEIVING, id: shipment, number },
      lotNumber: number,
    };
  } else if (
    row.kind === WholesalerMovementType.RESERVED ||
    row.kind === WholesalerMovementType.RELEASED ||
    row.kind === WholesalerMovementType.SHIPPED
  )
    refs = order(WholesalerMovementSourceKind.ORDER);
  else if (row.kind === WholesalerMovementType.RETURNED)
    refs = order(WholesalerMovementSourceKind.RETURN);
  else if (row.kind === WholesalerMovementType.DEFECT && row.orderRef) {
    const act = defectActNumber(row.orderRef);
    refs = {
      ...order(WholesalerMovementSourceKind.RETURN),
      act: { kind: WholesalerMovementActKind.DEFECT, id: act, number: act },
    };
  } else refs = adjustment;
  return {
    id: row.synthetic ? `RCV-${row.seq}` : row.seq,
    at: row.at,
    type: row.kind,
    productId: String(variant.productId),
    productName: variant.productName,
    quantity: Number(row.quantity),
    onHand: Number(row.onHand ?? 0),
    reserved: Number(row.reserved ?? 0),
    ...refs,
  };
}
