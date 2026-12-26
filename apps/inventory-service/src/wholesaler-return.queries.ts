import { EntityManager } from 'typeorm';
import {
  InboundShipmentStatus,
  LotReturnRequestStatus,
  WHOLESALER_RETURN_ALLOCATING_STATUSES,
  WholesalerReturnActStatus,
  WholesalerReturnLineSource,
} from '@app/common';

/*
 * BE-57 (R8): optovikka topshirish hisobining YAGONA joyi. Manba qatori (qabuldagi brak, saralashdagi brak, qaytarib
 * olish so‘rovi) bo‘yicha akt qatorlari yig‘indisi:
 * - band (`allocated`) — imzo kutayotgan va topshirilgan aktlar: yangi aktga qolgani = brak − band;
 * - qaytarilgan (`returned`) — faqat topshirilgan aktlar: kabinet, «Diqqat talab qiladi», panel = brak − qaytarilgan.
 * Har o‘quvchi shu bo‘laklarni ishlatadi va `> 0` shartini SQL da (ORDER BY / LIMIT dan oldin) qo‘yadi. Bu fayl servis
 * fayllarini import qilmaydi (aylana bo‘lmasin).
 */

/**
 * Harakat manbasi (R7): akt qatori — `stock_movement.reference_id` = `wholesaler_return_act_line.id` (topshirish yozadi,
 * kabinet jurnali shu bo‘yicha OT-aktni topadi).
 */
export const WHOLESALER_RETURN_LINE_REF = 'WHOLESALER_RETURN_LINE';

const LINE = 'inventory.wholesaler_return_act_line';
const ACT = 'inventory.wholesaler_return_act';
const ALIAS = /^[a-z_][a-z0-9_]*$/;
const EXPR = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;

const quoted = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(', ');

function assertSqlRefs(alias: string, idExpr: string): void {
  // bo‘laklar SQL matniga qo‘shiladi — faqat kod ichidagi ustun nomlari (foydalanuvchi qiymati emas)
  if (!ALIAS.test(alias) || !EXPR.test(idExpr))
    throw new Error(`noto‘g‘ri SQL nomi: ${alias} / ${idExpr}`);
}

function actQtyJoin(
  source: WholesalerReturnLineSource,
  alias: string,
  idExpr: string,
  statuses: readonly WholesalerReturnActStatus[],
): string {
  assertSqlRefs(alias, idExpr);
  return `LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(wl.quantity), 0)::int AS qty
        FROM ${LINE} wl
        JOIN ${ACT} wa ON wa.id = wl.act_id
       WHERE wl.source = '${source}' AND wl.source_id = ${idExpr}
         AND wa.status IN (${quoted(statuses)})
    ) ${alias} ON TRUE`;
}

/** `<alias>.qty` — manba qatoridan topshirilgan dona (faqat `HANDED` aktlar). */
export const returnedQtyJoin = (
  source: WholesalerReturnLineSource,
  alias: string,
  idExpr: string,
) => actQtyJoin(source, alias, idExpr, [WholesalerReturnActStatus.HANDED]);

/** `<alias>.qty` — manba qatoridan aktlarga band qilingan dona (`AWAITING_SIGNATURE` + `HANDED`). */
export const allocatedQtyJoin = (
  source: WholesalerReturnLineSource,
  alias: string,
  idExpr: string,
) => actQtyJoin(source, alias, idExpr, WHOLESALER_RETURN_ALLOCATING_STATUSES);

/**
 * `<alias>.qty` — postavka qatoridan (partiyadan) qaytarib olish aktlari bilan topshirilgan dona (R4: muddatsiz
 * partiya qoldig‘i chegarasi `kelgan − brak − shu`).
 */
export function handedLotReturnByItemJoin(
  alias: string,
  itemIdExpr: string,
): string {
  assertSqlRefs(alias, itemIdExpr);
  return `LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(wl.quantity), 0)::int AS qty
        FROM ${LINE} wl
        JOIN ${ACT} wa ON wa.id = wl.act_id
       WHERE wl.source = '${WholesalerReturnLineSource.LOT_RETURN}' AND wl.shipment_item_id = ${itemIdExpr}
         AND wa.status = '${WholesalerReturnActStatus.HANDED}'
    ) ${alias} ON TRUE`;
}

/** Skalyar: manba qatorini band qilgan (imzo kutayotgan yoki topshirilgan) eng yangi akt ID si yoki NULL. */
export function activeActIdSql(
  source: WholesalerReturnLineSource,
  idExpr: string,
): string {
  assertSqlRefs('x', idExpr);
  return `(SELECT wa.id::text FROM ${LINE} wl JOIN ${ACT} wa ON wa.id = wl.act_id
            WHERE wl.source = '${source}' AND wl.source_id = ${idExpr}
              AND wa.status IN (${quoted(WHOLESALER_RETURN_ALLOCATING_STATUSES)})
            ORDER BY wa.id DESC LIMIT 1)`;
}

/** Massiv: manba qatorini ushlab turgan imzo kutayotgan aktlar (xato matnida akt nomi uchun). */
function awaitingActIdsSql(
  source: WholesalerReturnLineSource,
  idExpr: string,
): string {
  assertSqlRefs('x', idExpr);
  return `ARRAY(SELECT wa.id::text FROM ${LINE} wl JOIN ${ACT} wa ON wa.id = wl.act_id
                 WHERE wl.source = '${source}' AND wl.source_id = ${idExpr}
                   AND wa.status = '${WholesalerReturnActStatus.AWAITING_SIGNATURE}'
                 GROUP BY wa.id ORDER BY wa.id)`;
}

// ---------------------------------------------------------------- manba qatorlari

/** Manba qatori — sahifa (tayyor) va akt tuzish (qulf ostida) uchun bitta ko‘rinish. */
export interface SourceRow {
  source: WholesalerReturnLineSource;
  sourceId: string;
  /** `INBOUND`/`LOT_RETURN` — bazadan; `RETURN` — gateway bergan katalog variantlaridan (topilmasa null). */
  wholesalerId: string | null;
  variantId: string;
  productId: string | null;
  /** `RETURN` da null — nom katalogdan. */
  productName: string | null;
  sku: string | null;
  barcode: string | null;
  shipmentId: string | null;
  shipmentItemId: string | null;
  stockLotId: string | null;
  batch: string | null;
  basisAt: Date | null;
  orderRef: string | null;
  /** Xom izoh (postavka, posilka yoki so‘rov) — ko‘rinishda tozalanadi. */
  note: string | null;
  /** Brak (`defective_qty`) yoki so‘ralgan dona. */
  total: number;
  allocated: number;
  awaitingActIds: string[];
  /** `INBOUND` — postavka holati; `LOT_RETURN` — so‘rov holati. */
  status: string | null;
  pickupDate: string | null;
}

const RECEIVED_STATUSES = [
  InboundShipmentStatus.RECEIVED,
  InboundShipmentStatus.DISCREPANCY,
];
const OPEN_REQUEST = [
  LotReturnRequestStatus.REQUESTED,
  LotReturnRequestStatus.SCHEDULED,
];

const INBOUND_FROM = `
  SELECT '${WholesalerReturnLineSource.INBOUND}' AS source, i.id::text AS "sourceId",
         s.wholesaler_id::text AS "wholesalerId", i.variant_id::text AS "variantId",
         i.product_id::text AS "productId", i.product_name AS "productName", i.sku, i.barcode,
         s.id::text AS "shipmentId", i.id::text AS "shipmentItemId", NULL::text AS "stockLotId", i.batch,
         s.received_at AS "basisAt", NULL::text AS "orderRef", s.receive_comment AS note,
         COALESCE(i.defective_qty, 0)::int AS total, al.qty AS allocated,
         ${awaitingActIdsSql(WholesalerReturnLineSource.INBOUND, 'i.id')} AS "awaitingActIds",
         s.status, NULL::text AS "pickupDate"
    FROM inventory.inbound_shipment_item i
    JOIN inventory.inbound_shipment s ON s.id = i.shipment_id
    ${allocatedQtyJoin(WholesalerReturnLineSource.INBOUND, 'al', 'i.id')}`;

/** `$1`, `$2` — egalar: variant va optovik (gateway bergan katalog variantlari, `unnest`). */
const RETURN_FROM = `
  SELECT '${WholesalerReturnLineSource.RETURN}' AS source, r.id::text AS "sourceId",
         o.wholesaler_id::text AS "wholesalerId", r.variant_id::text AS "variantId",
         NULL::text AS "productId", NULL::text AS "productName", li.sku, li.barcode,
         NULL::text AS "shipmentId", NULL::text AS "shipmentItemId", NULL::text AS "stockLotId", NULL::text AS batch,
         r.inspected_at AS "basisAt", r.order_ref::text AS "orderRef", r.comment AS note,
         r.defective_qty::int AS total, al.qty AS allocated,
         ${awaitingActIdsSql(WholesalerReturnLineSource.RETURN, 'r.id')} AS "awaitingActIds",
         NULL::text AS status, NULL::text AS "pickupDate"
    FROM inventory.return_inspection r
    LEFT JOIN unnest($1::bigint[], $2::bigint[]) AS o(variant_id, wholesaler_id) ON o.variant_id = r.variant_id
    -- SKU va shtrix-kod — variantning eng oxirgi postavka qatoridan (bo‘lmasa katalog SKU si)
    LEFT JOIN LATERAL (
      SELECT x.sku, x.barcode FROM inventory.inbound_shipment_item x
       WHERE x.variant_id = r.variant_id ORDER BY x.id DESC LIMIT 1
    ) li ON TRUE
    ${allocatedQtyJoin(WholesalerReturnLineSource.RETURN, 'al', 'r.id')}`;

const LOT_RETURN_FROM = `
  SELECT '${WholesalerReturnLineSource.LOT_RETURN}' AS source, r.id::text AS "sourceId",
         r.wholesaler_id::text AS "wholesalerId", r.variant_id::text AS "variantId",
         i.product_id::text AS "productId", i.product_name AS "productName", i.sku, i.barcode,
         i.shipment_id::text AS "shipmentId", r.shipment_item_id::text AS "shipmentItemId",
         r.stock_lot_id::text AS "stockLotId", COALESCE(sl.batch, i.batch) AS batch,
         COALESCE(r.scheduled_at, r.created_at) AS "basisAt", NULL::text AS "orderRef", r.comment AS note,
         r.quantity::int AS total, al.qty AS allocated,
         ${awaitingActIdsSql(WholesalerReturnLineSource.LOT_RETURN, 'r.id')} AS "awaitingActIds",
         r.status, to_char(r.pickup_date, 'YYYY-MM-DD') AS "pickupDate"
    FROM inventory.lot_return_request r
    JOIN inventory.inbound_shipment_item i ON i.id = r.shipment_item_id
    LEFT JOIN inventory.stock_lot sl ON sl.id = r.stock_lot_id
    ${allocatedQtyJoin(WholesalerReturnLineSource.LOT_RETURN, 'al', 'r.id')}`;

/** Har optovikka `cap` tagacha (sahifa tartibida) — oshganini chaqiruvchi `cap + 1` bilan biladi. */
const capped = (from: string, where: string, order: string, cap: string) => `
  SELECT * FROM (
    SELECT x.*, ROW_NUMBER() OVER (PARTITION BY x."wholesalerId" ORDER BY ${order}) AS rn
      FROM (${from} WHERE ${where}) x
  ) y
   WHERE y.rn <= ${cap}
   ORDER BY y."wholesalerId", y.rn`;

const DEFECT_ORDER = `x."basisAt", x."sourceId"::bigint`;
const LOT_ORDER = `x."pickupDate" NULLS LAST, x."basisAt", x."sourceId"::bigint`;

/** Egalar xaritasi SQL uchun: variant → optovik (takrorsiz). */
export interface Owners {
  variantIds: string[];
  wholesalerIds: string[];
}

/**
 * Sahifadagi tayyor qatorlar (R2, R6, R10): qolgani > 0 brak (`RECEIVED`/`DISCREPANCY` postavka qatori va egasi
 * katalogda bor saralash yozuvi) va aktga kirmagan ochiq so‘rovlar (`REQUESTED`, `SCHEDULED`). `wholesalerIds` —
 * katalogdagi optoviklar (null — filtrsiz); har optovikka `perWholesaler` tagacha.
 */
export async function readySourceRows(
  manager: EntityManager,
  input: {
    wholesalerIds: string[] | null;
    owners: Owners;
    perWholesaler: number;
  },
): Promise<SourceRow[]> {
  const inbound = (await manager.query(
    capped(
      INBOUND_FROM,
      `s.status = ANY($1::text[]) AND COALESCE(i.defective_qty, 0) - al.qty > 0
         AND ($2::bigint[] IS NULL OR s.wholesaler_id = ANY($2::bigint[]))`,
      DEFECT_ORDER,
      '$3',
    ),
    [RECEIVED_STATUSES, input.wholesalerIds, input.perWholesaler],
  )) as SourceRow[];
  const returns = input.owners.variantIds.length
    ? ((await manager.query(
        capped(
          RETURN_FROM,
          `o.wholesaler_id IS NOT NULL AND r.defective_qty - al.qty > 0`,
          DEFECT_ORDER,
          '$3',
        ),
        [
          input.owners.variantIds,
          input.owners.wholesalerIds,
          input.perWholesaler,
        ],
      )) as SourceRow[])
    : [];
  const lots = (await manager.query(
    capped(
      LOT_RETURN_FROM,
      `r.status = ANY($1::text[]) AND al.qty = 0
         AND ($2::bigint[] IS NULL OR r.wholesaler_id = ANY($2::bigint[]))`,
      LOT_ORDER,
      '$3',
    ),
    [OPEN_REQUEST, input.wholesalerIds, input.perWholesaler],
  )) as SourceRow[];
  return [...lots, ...inbound, ...returns].map(sourceRow);
}

/** Akt tuzish: so‘ralgan manba qatorlari (qulfdan keyin, alohida o‘qish — R5 2-qadam). */
export async function sourceRowsByIds(
  manager: EntityManager,
  ids: Record<WholesalerReturnLineSource, string[]>,
  owners: Owners,
): Promise<SourceRow[]> {
  const rows: SourceRow[] = [];
  if (ids.INBOUND.length)
    rows.push(
      ...((await manager.query(
        `${INBOUND_FROM} WHERE i.id = ANY($1::bigint[]) ORDER BY i.id`,
        [ids.INBOUND],
      )) as SourceRow[]),
    );
  if (ids.RETURN.length)
    rows.push(
      ...((await manager.query(
        `${RETURN_FROM} WHERE r.id = ANY($3::bigint[]) ORDER BY r.id`,
        [owners.variantIds, owners.wholesalerIds, ids.RETURN],
      )) as SourceRow[]),
    );
  if (ids.LOT_RETURN.length)
    rows.push(
      ...((await manager.query(
        `${LOT_RETURN_FROM} WHERE r.id = ANY($1::bigint[]) ORDER BY r.id`,
        [ids.LOT_RETURN],
      )) as SourceRow[]),
    );
  return rows.map(sourceRow);
}

/**
 * R5 1-qadam: manba qatorlari qulfi — har jadvalda alohida, `FOR NO KEY UPDATE` (join va yig‘indisiz), tartib qat’iy:
 * `inbound_shipment_item` → `return_inspection` → `lot_return_request`, ichida ID bo‘yicha. `FOR UPDATE` emas: partiyani
 * ko‘chirish (BE-59) qoldiq qulfi ostida yangi bo‘lakni postavka qatoriga bog‘laydi (FK, `KEY SHARE`), topshirish esa
 * qatordan keyin qoldiqni kutadi — deadlock bo‘lardi. O‘zaro va yozuv bilan (`UPDATE`) avvalgidek to‘qnashadi.
 */
export async function lockSourceRows(
  manager: EntityManager,
  ids: Record<WholesalerReturnLineSource, string[]>,
): Promise<void> {
  const tables: Array<[WholesalerReturnLineSource, string]> = [
    [WholesalerReturnLineSource.INBOUND, 'inventory.inbound_shipment_item'],
    [WholesalerReturnLineSource.RETURN, 'inventory.return_inspection'],
    [WholesalerReturnLineSource.LOT_RETURN, 'inventory.lot_return_request'],
  ];
  for (const [source, table] of tables)
    if (ids[source].length)
      await manager.query(
        `SELECT x.id FROM ${table} x WHERE x.id = ANY($1::bigint[]) ORDER BY x.id FOR NO KEY UPDATE OF x`,
        [ids[source]],
      );
}

function sourceRow(row: SourceRow): SourceRow {
  return {
    ...row,
    total: Number(row.total),
    allocated: Number(row.allocated),
    awaitingActIds: (row.awaitingActIds ?? []).map(String),
  };
}

// ---------------------------------------------------------------- aktlar

export interface ActRow {
  id: string;
  wholesalerId: string;
  status: WholesalerReturnActStatus;
  createdById: string;
  createdAt: Date;
  handedById: string | null;
  handedAt: Date | null;
  representative: string | null;
  proxyNo: string | null;
  objection: string | null;
  cancelledAt: Date | null;
  signedFileName: string | null;
  signedContentType: string | null;
  signedSize: number | null;
  signedAt: Date | null;
}

export interface ActLineRow {
  actId: string;
  source: WholesalerReturnLineSource;
  sourceId: string;
  variantId: string;
  productName: string;
  sku: string;
  scanCode: string;
  lot: string | null;
  basis: string;
  basisAt: Date | null;
  orderRef: string | null;
  note: string | null;
  quantity: number;
  /** `LOT_RETURN` — so‘rovning hozirgi olib ketish kuni. */
  pickupDate: string | null;
}

export const ACT_COLUMNS = `a.id::text, a.wholesaler_id::text AS "wholesalerId", a.status,
  a.created_by::text AS "createdById", a.created_at AS "createdAt", a.handed_by::text AS "handedById",
  a.handed_at AS "handedAt", a.representative, a.proxy_no AS "proxyNo", a.objection,
  a.cancelled_at AS "cancelledAt", a.signed_file_name AS "signedFileName",
  a.signed_content_type AS "signedContentType", a.signed_size AS "signedSize", a.signed_at AS "signedAt"`;

/**
 * Sahifadagi aktlar: imzo kutayotganlar — eskisi birinchi; topshirilganlar — oxirgi `handedDays` kunda, yangisi
 * birinchi. Har biri `limit` tagacha (chaqiruvchi `max + 1` beradi — oshganini biladi).
 */
export async function boardActRows(
  manager: EntityManager,
  input: { limit: number; handedLimit: number; handedDays: number },
): Promise<{ awaiting: ActRow[]; handed: ActRow[] }> {
  const awaiting = (await manager.query(
    `SELECT ${ACT_COLUMNS} FROM ${ACT} a
      WHERE a.status = $1 ORDER BY a.created_at, a.id LIMIT $2`,
    [WholesalerReturnActStatus.AWAITING_SIGNATURE, input.limit],
  )) as ActRow[];
  const handed = (await manager.query(
    `SELECT ${ACT_COLUMNS} FROM ${ACT} a
      WHERE a.status = $1 AND a.handed_at >= now() - make_interval(days => $3::int)
      ORDER BY a.handed_at DESC, a.id DESC LIMIT $2`,
    [WholesalerReturnActStatus.HANDED, input.handedLimit, input.handedDays],
  )) as ActRow[];
  return { awaiting, handed };
}

export async function actRowsByIds(
  manager: EntityManager,
  ids: string[],
): Promise<ActRow[]> {
  if (!ids.length) return [];
  return (await manager.query(
    `SELECT ${ACT_COLUMNS} FROM ${ACT} a WHERE a.id = ANY($1::bigint[]) ORDER BY a.id`,
    [ids],
  )) as ActRow[];
}

/** Aktlar qatorlari — qo‘shilgan tartibda; so‘rov qatorida hozirgi olib ketish kuni. */
export async function actLineRows(
  manager: EntityManager,
  actIds: string[],
): Promise<Map<string, ActLineRow[]>> {
  const result = new Map<string, ActLineRow[]>();
  if (!actIds.length) return result;
  const rows = (await manager.query(
    `SELECT l.act_id::text AS "actId", l.source, l.source_id::text AS "sourceId",
            l.variant_id::text AS "variantId", l.product_name AS "productName", l.sku,
            l.scan_code AS "scanCode", l.lot, l.basis, l.basis_at AS "basisAt",
            l.order_ref::text AS "orderRef", l.note, l.quantity,
            to_char(r.pickup_date, 'YYYY-MM-DD') AS "pickupDate"
       FROM ${LINE} l
       LEFT JOIN inventory.lot_return_request r
         ON l.source = '${WholesalerReturnLineSource.LOT_RETURN}' AND r.id = l.source_id
      WHERE l.act_id = ANY($1::bigint[])
      ORDER BY l.act_id, l.id`,
    [actIds],
  )) as ActLineRow[];
  for (const row of rows) {
    const list = result.get(row.actId) ?? [];
    list.push({ ...row, quantity: Number(row.quantity) });
    result.set(row.actId, list);
  }
  return result;
}
