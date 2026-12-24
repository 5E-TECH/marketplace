import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  isLeadBigintId,
  moneyFromDb,
  wholesalerSalesPeriod,
  WholesalerSaleRow,
  WholesalerSalesChunk,
  WholesalerSaleState,
} from '@app/common';
import {
  BASE_FROM,
  BASE_WHERE,
  TASHKENT_PERIOD,
} from './wholesaler-balance.service';

/** Bir bo‘lakdagi qatorlar. */
export const WHOLESALER_SALES_EXPORT_CHUNK = 1_000;

interface ExportInput {
  wholesalerId: string;
  from: string;
  to: string;
  until: Date;
  afterId: string | null;
}

function exportInput(input: unknown): ExportInput {
  const data = (input ?? {}) as Partial<Record<string, unknown>>;
  if (!isLeadBigintId(data.wholesalerId))
    throw new BadRequestException('Optovik ID si noto‘g‘ri');
  const until = new Date(String(data.until ?? ''));
  if (!Number.isFinite(until.getTime()))
    throw new BadRequestException('until vaqti noto‘g‘ri');
  const afterId =
    data.afterId === undefined || data.afterId === null
      ? null
      : String(data.afterId);
  if (afterId !== null && !isLeadBigintId(afterId))
    throw new BadRequestException('afterId noto‘g‘ri');
  return {
    wholesalerId: data.wholesalerId,
    ...wholesalerSalesPeriod(data.from, data.to),
    until,
    afterId,
  };
}

/**
 * Davrda (Toshkent kunlari, yetkazildi jurnali vaqti) shu optovikka yozilgan bazaviy qatorlar — mahsulot kartasi
 * «Sotuv» `credited` bilan aynan bir filtr (`BASE_WHERE` + `ORDER_DELIVERED` + `TASHKENT_PERIOD`); eksport so‘ralgan
 * vaqtdan keyin yozilgan qator kirmaydi. Parametrlar: $1 optovik, $2 `until`, $3–$4 davr.
 */
const SALES_FROM = `${BASE_FROM}
         JOIN finance.journal j ON j.id = e.journal_id`;
const SALES_WHERE = `${BASE_WHERE}
          AND j.kind = 'ORDER_DELIVERED'
          AND ${TASHKENT_PERIOD('j.occurred_at')}
          AND e.created_at <= $2`;

/**
 * BE-79 (OPT-5): optovik sotuv CSV — faqat o‘z hisobidagi qatorlar (optovik ID si gateway da foydalanuvchidan olinadi,
 * TC2). Har qator — bitta buyurtmadagi bitta mahsulot qatori: dona, bazaviy summa, holat (ushlab turilgan, to‘lanadigan,
 * qaytarilgan) va haftalik hisob-kitob to‘langan vaqti. Teskari yozilmagan qatorlar summasi = karta «Sotuv» `credited`.
 * Mijoz ma’lumoti (ism, telefon) moliyada yo‘q — faylga ham chiqmaydi.
 */
@Injectable()
export class WholesalerSalesExportService {
  constructor(private readonly dataSource: DataSource) {}

  async count(input: unknown): Promise<{ rows: number }> {
    const { wholesalerId, from, to, until } = exportInput(input);
    const [row] = (await this.dataSource.query(
      `SELECT count(*)::int AS total FROM ${SALES_FROM} WHERE ${SALES_WHERE}`,
      [wholesalerId, until, from, to],
    )) as Array<{ total: number }>;
    return { rows: Number(row?.total ?? 0) };
  }

  /** Bo‘lak: yangi qatordan eskisiga (`e.id` kamayishi bo‘yicha), keyingi bo‘lak `afterId` dan keyin. */
  async chunk(input: unknown): Promise<WholesalerSalesChunk> {
    const { wholesalerId, from, to, until, afterId } = exportInput(input);
    const params: unknown[] = [wholesalerId, until, from, to];
    if (afterId) params.push(afterId);
    const rows = (await this.dataSource.query(
      `SELECT e.id::text AS "entryId", j.order_id AS "orderId", j.order_number AS "orderNumber",
              j.occurred_at AS "deliveredAt", e.product_id AS "productId", e.quantity AS quantity,
              e.amount::text AS amount, e.state AS state, e.reversed_at AS "reversedAt",
              s.paid_at AS "paidAt", s.status AS "settlementStatus"
         FROM ${SALES_FROM}
         LEFT JOIN finance.wholesaler_settlement_item si ON si.entry_id = e.id
         LEFT JOIN finance.wholesaler_settlement s ON s.id = si.settlement_id
        WHERE ${SALES_WHERE}
          ${afterId ? 'AND e.id < $5' : ''}
        ORDER BY e.id DESC
        LIMIT ${WHOLESALER_SALES_EXPORT_CHUNK}`,
      params,
    )) as Array<{
      entryId: string;
      orderId: string;
      orderNumber: string | null;
      deliveredAt: Date;
      productId: string;
      quantity: number;
      amount: string;
      state: WholesalerSaleState;
      reversedAt: Date | null;
      paidAt: Date | null;
      settlementStatus: string | null;
    }>;
    return {
      rows: rows.map((r): WholesalerSaleRow => ({
        entryId: r.entryId,
        orderNumber: r.orderNumber || `L-${r.orderId}`,
        deliveredAt: new Date(r.deliveredAt).toISOString(),
        productId: String(r.productId),
        quantity: Number(r.quantity),
        amount: moneyFromDb(r.amount),
        state: r.state,
        reversedAt: r.reversedAt ? new Date(r.reversedAt).toISOString() : null,
        paidAt:
          r.settlementStatus === 'PAID' && r.paidAt
            ? new Date(r.paidAt).toISOString()
            : null,
        netted: r.settlementStatus === 'NETTED',
      })),
      nextAfterId:
        rows.length === WHOLESALER_SALES_EXPORT_CHUNK
          ? rows[rows.length - 1].entryId
          : null,
    };
  }
}
