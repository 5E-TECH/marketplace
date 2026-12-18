import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  isLeadBigintId,
  WHOLESALER_RETURN_ACTS_LIMIT,
  WHOLESALER_RETURN_ALLOCATING_STATUSES,
  WholesalerCabinetReturnActDto,
  WholesalerOrderInspection,
  wholesalerReturnActNumber,
  WholesalerReturnActStatus,
  WholesalerReturnLineSource,
} from '@app/common';
import { returnedQtyJoin } from './wholesaler-return.queries';

/** Bir so‘rovdagi (buyurtma, variant) juftlari: sahifa ≤ 100 qator, qatorda bir necha variant. */
export const WHOLESALER_ORDER_INSPECTION_PAIRS_MAX = 1_000;

const ID = /^[1-9]\d{0,18}$/;
const { INBOUND, RETURN, LOT_RETURN } = WholesalerReturnLineSource;

/**
 * BE-61 (TZ 6.9 OPT-3): optovik kabineti «Qaytganlar» — inventory qismi. Saralash natijasi (buyurtma va variant
 * bo‘yicha) va optovikning OT-aktlari (BE-57). Optovikka topshirilgan dona — BE-57 yagona hisobidan
 * (`wholesaler-return.queries`).
 */
@Injectable()
export class WholesalerOrderReturnsService {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Berilgan (buyurtma, variant) juftlari (gateway checkout dagi optovikning o‘z qatorlaridan oladi — boshqa optovik
   * tovari kirmaydi) bo‘yicha saralash yozuvi: yaroqli, brak, vaqt; shu brakdan topshirilgan OT-aktlar bilan optovikka
   * qaytarilgan dona va qator kirgan eng oxirgi (imzo kutayotgan yoki topshirilgan) OT-akt raqami. Saralanmagan juft
   * qator bermaydi. Omborchi izohi chiqmaydi (posilka bo‘yicha bitta — boshqa optovik tovari haqida bo‘lishi mumkin).
   */
  async inspections(input: unknown): Promise<WholesalerOrderInspection[]> {
    const data = (input ?? {}) as { lines?: unknown };
    const raw = Array.isArray(data.lines) ? data.lines : [];
    if (raw.length > WHOLESALER_ORDER_INSPECTION_PAIRS_MAX)
      throw new BadRequestException(
        `lines ${WHOLESALER_ORDER_INSPECTION_PAIRS_MAX} tadan oshmasin`,
      );
    const pairs = new Map<string, { orderRef: string; variantId: string }>();
    for (const line of raw as Array<Record<string, unknown> | null>) {
      const orderRef = String(line?.orderRef ?? '');
      const variantId = String(line?.variantId ?? '');
      if (ID.test(orderRef) && ID.test(variantId))
        pairs.set(`${orderRef}:${variantId}`, { orderRef, variantId });
    }
    const lines = [...pairs.values()];
    if (!lines.length) return [];
    const rows = (await this.dataSource.query(
      `SELECT r.order_ref::text AS "orderRef", r.variant_id::text AS "variantId",
              r.sellable_qty AS sellable, r.defective_qty AS defective, r.inspected_at AS "inspectedAt",
              rt.qty AS handed,
              (SELECT wa.id::text
                 FROM inventory.wholesaler_return_act_line wl
                 JOIN inventory.wholesaler_return_act wa ON wa.id = wl.act_id
                WHERE wl.source = $3 AND wl.source_id = r.id AND wa.status = ANY($4::text[])
                ORDER BY wa.id DESC
                LIMIT 1) AS "actId"
         FROM unnest($1::bigint[], $2::bigint[]) AS l(order_ref, variant_id)
         JOIN inventory.return_inspection r
           ON r.order_ref = l.order_ref AND r.variant_id = l.variant_id
         ${returnedQtyJoin(RETURN, 'rt', 'r.id')}
        ORDER BY r.order_ref, r.variant_id`,
      [
        lines.map((line) => line.orderRef),
        lines.map((line) => line.variantId),
        RETURN,
        WHOLESALER_RETURN_ALLOCATING_STATUSES,
      ],
    )) as Array<{
      orderRef: string;
      variantId: string;
      sellable: number;
      defective: number;
      inspectedAt: Date;
      handed: number;
      actId: string | null;
    }>;
    return rows.map((row) => ({
      orderRef: row.orderRef,
      variantId: row.variantId,
      sellable: Number(row.sellable),
      defective: Number(row.defective),
      inspectedAt: new Date(row.inspectedAt).toISOString(),
      handed: Number(row.handed),
      act: row.actId ? wholesalerReturnActNumber(row.actId) : null,
    }));
  }

  /**
   * Optovikning OT-aktlari — imzo kutayotgan va topshirilgan (bekor qilingani chiqmaydi), yangisi tepada,
   * `WHOLESALER_RETURN_ACTS_LIMIT` tagacha: jami dona, shundan brak (qabuldagi va saralashdagi) va qaytarib olish, qatorlar
   * soni, imzoli skan bormi. PDF — kabinetdagi `GET /wholesaler/stock/acts/OT-….pdf` (faqat o‘z akti).
   */
  async returnActs(input: unknown): Promise<WholesalerCabinetReturnActDto[]> {
    const wholesalerId = (input as { wholesalerId?: unknown } | null)
      ?.wholesalerId;
    if (!isLeadBigintId(wholesalerId))
      throw new BadRequestException('Optovik ID si noto‘g‘ri');
    const rows = (await this.dataSource.query(
      `SELECT a.id::text AS id, a.status, a.created_at AS "createdAt", a.handed_at AS "handedAt",
              COALESCE(SUM(l.quantity), 0)::int AS quantity,
              COALESCE(SUM(l.quantity) FILTER (WHERE l.source = ANY($3::text[])), 0)::int AS defective,
              COALESCE(SUM(l.quantity) FILTER (WHERE l.source = $4), 0)::int AS "lotReturn",
              COUNT(l.id)::int AS lines,
              (a.signed_object_key IS NOT NULL) AS signed
         FROM inventory.wholesaler_return_act a
         LEFT JOIN inventory.wholesaler_return_act_line l ON l.act_id = a.id
        WHERE a.wholesaler_id = $1 AND a.status = ANY($2::text[])
        GROUP BY a.id
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT $5`,
      [
        wholesalerId,
        WHOLESALER_RETURN_ALLOCATING_STATUSES,
        [INBOUND, RETURN],
        LOT_RETURN,
        WHOLESALER_RETURN_ACTS_LIMIT,
      ],
    )) as Array<{
      id: string;
      status: WholesalerReturnActStatus;
      createdAt: Date;
      handedAt: Date | null;
      quantity: number;
      defective: number;
      lotReturn: number;
      lines: number;
      signed: boolean;
    }>;
    return rows.map((row) => {
      const number = wholesalerReturnActNumber(row.id);
      return {
        id: number,
        number,
        status: row.status,
        createdAt: new Date(row.createdAt).toISOString(),
        handedAt: row.handedAt ? new Date(row.handedAt).toISOString() : null,
        quantity: Number(row.quantity),
        defective: Number(row.defective),
        lotReturn: Number(row.lotReturn),
        lines: Number(row.lines),
        signed: Boolean(row.signed),
      };
    });
  }
}
