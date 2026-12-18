import { EntityManager } from 'typeorm';
import {
  AttentionVariant,
  defectActNumber,
  lotReturnRequestNumber,
  normaliseScanCode,
  plainText,
  WHOLESALER_RETURN_NOTE_MAX,
  wholesalerFallbackName,
  WholesalerReturnActDto,
  wholesalerReturnActNumber,
  wholesalerReturnLineId,
  WholesalerReturnLineDto,
  WholesalerReturnLineSource,
} from '@app/common';
import { shipmentNumber } from './inbound.service';
import { dmy } from './pdf-text';
import {
  ActLineRow,
  actLineRows,
  ActRow,
  actRowsByIds,
  Owners,
  SourceRow,
} from './wholesaler-return.queries';

/*
 * BE-57: optovikka topshirish ko‘rinishlari — sahifadagi tayyor qator, akt qatori snapshot’i va akt (bitta mapper:
 * sahifa, tuzish, bekor qilish va keyingi bosqichlar shu yerdan oladi). ID lar — `OT-…`, `RCV-…`, `RET-…`, `RR-…`.
 */

/** Katalog varianti (gateway beradi): egasi va nomi — saralashdagi brak qatori uchun (R6). */
export type OwnerMap = Map<string, AttentionVariant>;

/** Gateway bergan katalog variantlari → variant bo‘yicha xarita (noto‘g‘ri ID lar tashlanadi). */
export function ownerMapOf(variants: unknown): OwnerMap {
  const ID = /^[1-9]\d{0,18}$/;
  const map: OwnerMap = new Map();
  for (const v of Array.isArray(variants)
    ? (variants as AttentionVariant[])
    : [])
    if (
      ID.test(String(v?.variantId ?? '')) &&
      ID.test(String(v?.wholesalerId ?? '')) &&
      !map.has(String(v.variantId))
    )
      map.set(String(v.variantId), v);
  return map;
}

export function ownersSql(map: OwnerMap, wholesalerIds?: Set<string>): Owners {
  const entries = [...map.values()].filter(
    (v) => !wholesalerIds || wholesalerIds.has(String(v.wholesalerId)),
  );
  return {
    variantIds: entries.map((v) => String(v.variantId)),
    wholesalerIds: entries.map((v) => String(v.wholesalerId)),
  };
}

/** Partiya: `PS-000098` yoki `PS-000098 · P-2026-11`. */
export const lotLabel = (shipmentId: string, batch: string | null) =>
  batch?.trim()
    ? `${shipmentNumber(shipmentId)} · ${plainText(batch)}`
    : shipmentNumber(shipmentId);

/**
 * R21: qaytarib olish qatori izohi (frontend hozir manbani «brak» deb ko‘rsatadi — izoh farqni aytadi): «Qaytarib olish
 * so‘rovi RR-… · sotuvdagi partiya, brak emas · olib ketish DD.MM.YYYY» (+ « · » + optovik izohi).
 */
export function lotReturnNote(
  requestId: string,
  pickupDate: string | null,
  comment: string | null,
): string {
  const parts = [
    `Qaytarib olish so‘rovi ${lotReturnRequestNumber(requestId)}`,
    'sotuvdagi partiya, brak emas',
  ];
  if (pickupDate) parts.push(`olib ketish ${dmy(pickupDate)}`);
  const note = comment ? plainText(comment, WHOLESALER_RETURN_NOTE_MAX) : '';
  if (note) parts.push(note);
  return parts.join(' · ');
}

/** Akt qatori snapshot’i (`wholesaler_return_act_line`) — tuzish paytidagi nom, kod, partiya va asos. */
export interface LineSnapshot {
  source: WholesalerReturnLineSource;
  sourceId: string;
  variantId: string;
  productName: string;
  sku: string;
  barcode: string | null;
  scanCode: string;
  lot: string | null;
  basis: string;
  basisAt: Date | null;
  orderRef: string | null;
  /** Tozalangan xom izoh (so‘rovda — optovik izohi; R21 matni ko‘rinishda yig‘iladi). */
  note: string | null;
  shipmentItemId: string | null;
  stockLotId: string | null;
  quantity: number;
  pickupDate: string | null;
}

/** Manba qatori → snapshot. Saralashdagi brakda nom va (postavka bo‘lmasa) SKU — katalogdan. */
export function snapshotOf(
  row: SourceRow,
  quantity: number,
  owners: OwnerMap,
): LineSnapshot {
  const variant = owners.get(row.variantId);
  const productName = plainText(
    row.productName ?? variant?.productName ?? `#${row.variantId}`,
    255,
  );
  const sku = plainText(row.sku ?? variant?.sku ?? '', 100);
  const barcode = row.barcode?.trim() ? plainText(row.barcode, 100) : null;
  // skan kodi: shtrix-kod, bo‘lmasa SKU, ikkalasi ham bo‘sh bo‘lsa — qator ID si (frontend `barcode ?? id`)
  const scanCode =
    normaliseScanCode(barcode ?? '') ||
    normaliseScanCode(sku) ||
    wholesalerReturnLineId(row.source, row.sourceId);
  let lot: string | null = null;
  let basis: string;
  if (row.source === WholesalerReturnLineSource.INBOUND) {
    lot = lotLabel(row.shipmentId!, row.batch);
    basis = shipmentNumber(row.shipmentId!);
  } else if (row.source === WholesalerReturnLineSource.RETURN)
    basis = defectActNumber(row.orderRef!);
  else {
    lot = lotLabel(row.shipmentId!, row.batch);
    basis = lotReturnRequestNumber(row.sourceId);
  }
  return {
    source: row.source,
    sourceId: row.sourceId,
    variantId: row.variantId,
    productName,
    sku,
    barcode,
    scanCode: scanCode.slice(0, 100),
    lot: lot ? lot.slice(0, 100) : null,
    basis,
    basisAt: row.basisAt,
    orderRef: row.orderRef,
    note: row.note
      ? plainText(row.note, WHOLESALER_RETURN_NOTE_MAX) || null
      : null,
    shipmentItemId: row.shipmentItemId,
    stockLotId: row.stockLotId,
    quantity,
    pickupDate: row.pickupDate,
  };
}

/** Snapshot yoki akt qatori → API qatori (`barcode` = skan kodi, hech qachon null emas). */
export function lineView(
  line: Pick<
    LineSnapshot,
    | 'source'
    | 'sourceId'
    | 'variantId'
    | 'productName'
    | 'sku'
    | 'scanCode'
    | 'lot'
    | 'basis'
    | 'basisAt'
    | 'orderRef'
    | 'note'
    | 'quantity'
    | 'pickupDate'
  >,
): WholesalerReturnLineDto {
  const lotReturn = line.source === WholesalerReturnLineSource.LOT_RETURN;
  return {
    id: wholesalerReturnLineId(line.source, line.sourceId),
    source: line.source,
    productName: line.productName,
    sku: line.sku,
    barcode: line.scanCode,
    lot: line.lot,
    basis: line.basis,
    basisAt: line.basisAt,
    orderId: line.orderRef,
    note: lotReturn
      ? lotReturnNote(line.sourceId, line.pickupDate, line.note)
      : line.note,
    quantity: Number(line.quantity),
    pickupDate: lotReturn ? line.pickupDate : null,
    variantId: line.variantId,
  };
}

/**
 * Sahifa va akt tartibi: avval qaytarib olish (olib ketish kuni, keyin asos vaqti), keyin brak — eskisi birinchi;
 * teng bo‘lsa manba ID si.
 */
export function compareLines(
  a: Pick<LineSnapshot, 'source' | 'sourceId' | 'basisAt' | 'pickupDate'>,
  b: Pick<LineSnapshot, 'source' | 'sourceId' | 'basisAt' | 'pickupDate'>,
): number {
  const lotA = a.source === WholesalerReturnLineSource.LOT_RETURN ? 0 : 1;
  const lotB = b.source === WholesalerReturnLineSource.LOT_RETURN ? 0 : 1;
  if (lotA !== lotB) return lotA - lotB;
  if (lotA === 0 && a.pickupDate !== b.pickupDate) {
    if (!a.pickupDate) return 1;
    if (!b.pickupDate) return -1;
    return a.pickupDate < b.pickupDate ? -1 : 1;
  }
  const at = (row: { basisAt: Date | null }) =>
    row.basisAt ? new Date(row.basisAt).getTime() : Number.MAX_SAFE_INTEGER;
  return (
    at(a) - at(b) ||
    a.source.localeCompare(b.source) ||
    compareIds(a.sourceId, b.sourceId)
  );
}

/** BIGINT ID lar soni bo‘yicha (satr uzunligi, keyin satr). */
export const compareIds = (a: string, b: string) =>
  a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/** Akt ko‘rinishi. `wholesalerName` — berilgan xaritadan, bo‘lmasa `Optovik #id` (gateway katalogdan almashtiradi). */
export function actView(
  row: ActRow,
  lines: ActLineRow[],
  names?: Map<string, string> | null,
): WholesalerReturnActDto {
  const number = wholesalerReturnActNumber(row.id);
  const qty = (pick: (line: ActLineRow) => boolean) =>
    lines.filter(pick).reduce((sum, line) => sum + Number(line.quantity), 0);
  const lotReturn = qty(
    (line) => line.source === WholesalerReturnLineSource.LOT_RETURN,
  );
  const total = qty(() => true);
  return {
    id: number,
    number,
    wholesalerId: row.wholesalerId,
    wholesalerName:
      names?.get(row.wholesalerId) ?? wholesalerFallbackName(row.wholesalerId),
    status: row.status,
    createdAt: row.createdAt,
    createdBy: null,
    createdById: row.createdById,
    handedAt: row.handedAt,
    handedBy: null,
    handedById: row.handedById,
    representative: row.representative,
    proxyNo: row.proxyNo,
    objection: row.objection,
    cancelledAt: row.cancelledAt,
    totalQuantity: total,
    defectQuantity: total - lotReturn,
    lotReturnQuantity: lotReturn,
    signedScan:
      row.signedFileName && row.signedAt
        ? {
            fileName: row.signedFileName,
            contentType: row.signedContentType ?? 'application/octet-stream',
            size: Number(row.signedSize ?? 0),
            uploadedAt: row.signedAt,
          }
        : null,
    lines: lines.map(lineView),
  };
}

/** Aktlar ID lar bo‘yicha, qatorlari bilan (berilgan tartibda). */
export async function loadActViews(
  manager: EntityManager,
  rows: ActRow[],
  names?: Map<string, string> | null,
): Promise<WholesalerReturnActDto[]> {
  const lines = await actLineRows(
    manager,
    rows.map((row) => row.id),
  );
  return rows.map((row) => actView(row, lines.get(row.id) ?? [], names));
}

/** Bitta akt (tranzaksiya ichida ham) — yo‘q bo‘lsa null. */
export async function loadActView(
  manager: EntityManager,
  id: string,
): Promise<WholesalerReturnActDto | null> {
  const [row] = await actRowsByIds(manager, [id]);
  return row ? (await loadActViews(manager, [row]))[0] : null;
}
