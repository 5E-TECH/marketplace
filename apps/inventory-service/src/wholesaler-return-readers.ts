import { EntityManager } from 'typeorm';
import {
  WholesalerReturnActStatus,
  wholesalerReturnActNumber,
  WholesalerReturnLineSource,
  WholesalerStockReturnActDto,
} from '@app/common';
import { returnedQtyJoin } from './wholesaler-return.queries';

/*
 * BE-57 (R8, §4.7, §4.8): brakni o‘qiydiganlar uchun OT hisobi — optovik kabineti (`returnAct`, panel braki), admin
 * qoldiq ro‘yxati (`defect`). Qaytarilgan dona — faqat `wholesaler-return.queries` bo‘laklaridan (yagona joy); qolgani
 * `> 0` sharti SQL da. Servis fayllarini import qilmaydi (`wholesaler-stock.service` shu yerdan oladi).
 */

const { INBOUND, RETURN } = WholesalerReturnLineSource;

/**
 * Kabinet `returnAct` (§4.7): optovikning imzo kutayotgan, brak qatorlari (`INBOUND`/`RETURN`) bor eng eski akti —
 * `quantity` = shu aktdagi brak donasi (qaytarib olish so‘rovi qatorlari kirmaydi); yo‘q — null.
 */
export async function awaitingDefectAct(
  manager: EntityManager,
  wholesalerId: string,
): Promise<WholesalerStockReturnActDto | null> {
  const [row] = (await manager.query(
    `SELECT a.id::text, a.created_at AS "createdAt", SUM(l.quantity)::int AS quantity
       FROM inventory.wholesaler_return_act a
       JOIN inventory.wholesaler_return_act_line l ON l.act_id = a.id
      WHERE a.wholesaler_id = $1 AND a.status = $2 AND l.source = ANY($3::text[])
      GROUP BY a.id
      ORDER BY a.created_at, a.id
      LIMIT 1`,
    [
      wholesalerId,
      WholesalerReturnActStatus.AWAITING_SIGNATURE,
      [INBOUND, RETURN],
    ],
  )) as Array<{ id: string; createdAt: Date; quantity: number }>;
  if (!row) return null;
  const number = wholesalerReturnActNumber(row.id);
  return {
    id: number,
    number,
    readyAt: new Date(row.createdAt).toISOString(),
    quantity: Number(row.quantity),
  };
}

/**
 * Panel (`summary`, R8): saralashdagi brakdan optovikka topshirilgan dona — variant bo‘yicha (panelda braki
 * `|DEFECT| − shu`). Faqat topshirilgani bor variantlar.
 */
export async function returnedReturnDefectsByVariant(
  manager: EntityManager,
  variantIds: string[],
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (!variantIds.length) return result;
  const rows = (await manager.query(
    `SELECT r.variant_id::text AS "variantId", SUM(rt.qty)::int AS qty
       FROM inventory.return_inspection r
       ${returnedQtyJoin(RETURN, 'rt', 'r.id')}
      WHERE r.variant_id = ANY($1::bigint[]) AND rt.qty > 0
      GROUP BY r.variant_id`,
    [variantIds],
  )) as Array<{ variantId: string; qty: number }>;
  for (const row of rows) result.set(row.variantId, Number(row.qty));
  return result;
}

/**
 * Admin qoldiq ro‘yxati `defect` (R8): variantning optovikka hali topshirilmagan braki — qabuldagi (postavka qatorlari)
 * va saralashdagi, har qatorda brak − topshirilgan (`> 0` lari). So‘ralgan har variant uchun (0 bo‘lsa ham).
 */
export async function remainingDefectsByVariant(
  manager: EntityManager,
  variantIds: string[],
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const ids = [...new Set(variantIds)];
  if (!ids.length) return result;
  const rows = (await manager.query(
    `SELECT v.id::text AS "variantId",
            (COALESCE((SELECT SUM(i.defective_qty - rt.qty)
                         FROM inventory.inbound_shipment_item i
                         ${returnedQtyJoin(INBOUND, 'rt', 'i.id')}
                        WHERE i.variant_id = v.id AND i.defective_qty - rt.qty > 0), 0)
           + COALESCE((SELECT SUM(r.defective_qty - rt.qty)
                         FROM inventory.return_inspection r
                         ${returnedQtyJoin(RETURN, 'rt', 'r.id')}
                        WHERE r.variant_id = v.id AND r.defective_qty - rt.qty > 0), 0))::int AS defect
       FROM unnest($1::bigint[]) AS v(id)`,
    [ids],
  )) as Array<{ variantId: string; defect: number }>;
  for (const row of rows) result.set(row.variantId, Number(row.defect));
  return result;
}
