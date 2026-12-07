import { EntityManager } from 'typeorm';
import {
  WHOLESALER_CHANGE_REJECTED_VISIBLE_DAYS,
  WholesalerBankChangeViewDto,
  WholesalerChangeKind,
  WholesalerChangeStatus,
  WholesalerChangeViewStatus,
  WholesalerRequisitesChangeViewDto,
} from '@app/common';

/** Optovik javobidagi ikki so‘rov (BE-25 13-tur, FE-23 §10): yo‘q — null. */
export interface WholesalerChanges {
  requisites: WholesalerRequisitesChangeViewDto | null;
  bank: WholesalerBankChangeViewDto | null;
}

export const NO_WHOLESALER_CHANGES: WholesalerChanges = {
  requisites: null,
  bank: null,
};

/**
 * `cabinet` — `PENDING` yoki rad etilgan (yopilmagan, qarordan 30 kun) [taklif]; `admin` — faqat `PENDING` (admin
 * kartasi har qanday qiymatda «Ko‘rib chiqish» havolasini ko‘rsatadi).
 */
export type WholesalerChangeView = 'admin' | 'cabinet';

/** So‘rov qatori — ko‘rinish uchun (hujjat nomi bilan). `base`, kim so‘ragani va kim qaror qilgani bu yerda yo‘q. */
export interface ChangeRequestRow {
  id: string;
  shopId: string;
  kind: WholesalerChangeKind;
  status: WholesalerChangeStatus;
  name: string | null;
  directorName: string | null;
  address: string | null;
  bankName: string | null;
  bankMfo: string | null;
  bankAccount: string | null;
  documentId: string | null;
  fileName: string | null;
  requestedAt: Date | string | null;
  note: string | null;
  decidedAt: Date | string | null;
}

/** `r` — `catalog.wholesaler_change_request`, `d` — `catalog.wholesaler_document` (LEFT JOIN). */
export const CHANGE_REQUEST_COLUMNS = `r.id::text AS id, r.shop_id::text AS "shopId", r.kind, r.status, r.name,
  r.director_name AS "directorName", r.address, r.bank_name AS "bankName", r.bank_mfo AS "bankMfo",
  r.bank_account AS "bankAccount", r.document_id::text AS "documentId", d.file_name AS "fileName",
  r.requested_at AS "requestedAt", r.note, r.decided_at AS "decidedAt"`;

const iso = (value: Date | string | null): string | null =>
  value ? new Date(value).toISOString() : null;

/** Kabinet va admin ko‘rinishida faqat `PENDING` va `REJECTED` bo‘ladi (frontend boshqa holatni `PENDING` deb o‘qiydi). */
const viewStatus = (
  status: WholesalerChangeStatus,
): WholesalerChangeViewStatus =>
  status === WholesalerChangeStatus.REJECTED
    ? WholesalerChangeStatus.REJECTED
    : WholesalerChangeStatus.PENDING;

export function requisitesChangeView(
  row: ChangeRequestRow,
): WholesalerRequisitesChangeViewDto {
  const file =
    row.documentId && row.fileName
      ? { id: row.documentId, fileName: row.fileName }
      : null;
  return {
    id: row.id,
    status: viewStatus(row.status),
    name: row.name ?? '',
    directorName: row.directorName ?? '',
    address: row.address ?? null,
    file,
    fileName: file?.fileName ?? null,
    requestedAt: iso(row.requestedAt) ?? '',
    note: row.note ?? null,
    decidedAt: iso(row.decidedAt),
  };
}

export function bankChangeView(
  row: ChangeRequestRow,
): WholesalerBankChangeViewDto {
  const fileName = row.fileName ?? '';
  return {
    id: row.id,
    status: viewStatus(row.status),
    bankName: row.bankName ?? '',
    bankMfo: row.bankMfo ?? '',
    bankAccount: row.bankAccount ?? '',
    file: { id: row.documentId ?? '', fileName },
    fileName,
    requestedAt: iso(row.requestedAt) ?? '',
    note: row.note ?? null,
    decidedAt: iso(row.decidedAt),
  };
}

/**
 * Optoviklar ro‘yxati yoki bitta optovik uchun so‘rovlar — bitta so‘rov (`DISTINCT ON` har optovik va tur bo‘yicha eng
 * yangisi; indeks `idx_catalog_wholesaler_change_shop`). Natijada har berilgan optovik bor (so‘rovsiz — ikkala null).
 * Ochiq so‘rov (`PENDING`) bitta bo‘ladi va har doim eng yangisi: yangi `PENDING` eski rad etilganlarni yopadi.
 */
export async function loadWholesalerChanges(
  manager: EntityManager,
  shopIds: Array<string | number>,
  view: WholesalerChangeView,
): Promise<Map<string, WholesalerChanges>> {
  const ids = [...new Set(shopIds.map(String))].filter((id) =>
    /^[1-9]\d{0,18}$/.test(id),
  );
  const result = new Map<string, WholesalerChanges>(
    ids.map((id) => [id, { requisites: null, bank: null }]),
  );
  if (!ids.length) return result;
  const rows = (await manager.query(
    `SELECT DISTINCT ON (r.shop_id, r.kind) ${CHANGE_REQUEST_COLUMNS}
       FROM catalog.wholesaler_change_request r
       LEFT JOIN catalog.wholesaler_document d ON d.id = r.document_id
      WHERE r.shop_id = ANY($1::bigint[])
        AND (r.status = '${WholesalerChangeStatus.PENDING}'
             OR ($2::boolean AND r.status = '${WholesalerChangeStatus.REJECTED}' AND r.dismissed_at IS NULL
                 AND r.decided_at > now() - make_interval(days => $3::int)))
      ORDER BY r.shop_id, r.kind, r.id DESC`,
    [ids, view === 'cabinet', WHOLESALER_CHANGE_REJECTED_VISIBLE_DAYS],
  )) as ChangeRequestRow[];
  for (const row of rows) {
    const changes = result.get(String(row.shopId));
    if (!changes) continue;
    if (row.kind === WholesalerChangeKind.REQUISITES)
      changes.requisites = requisitesChangeView(row);
    else if (row.kind === WholesalerChangeKind.BANK)
      changes.bank = bankChangeView(row);
  }
  return result;
}

/** Bitta optovik: so‘rovlar (yo‘q — ikkala null). */
export async function loadShopChanges(
  manager: EntityManager,
  shopId: string | number,
  view: WholesalerChangeView,
): Promise<WholesalerChanges> {
  return (
    (await loadWholesalerChanges(manager, [shopId], view)).get(
      String(shopId),
    ) ?? { requisites: null, bank: null }
  );
}
