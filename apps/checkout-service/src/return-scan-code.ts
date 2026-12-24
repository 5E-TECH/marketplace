import { BadRequestException } from '@nestjs/common';
import { EntityManager } from 'typeorm';

/** Skan kodi: bo‘shliqsiz, 1…128 belgi (yorliq QR i, Elchi raqami yoki `L-1284`). */
export function normalizeScanCode(value: unknown): string {
  const code = typeof value === 'string' ? value.trim() : '';
  if (!code || code.length > 128)
    throw new BadRequestException({
      message: 'Kod bo‘sh yoki juda uzun',
      details: [{ field: 'code', error: '1…128 belgi' }],
    });
  return code;
}

/** `L-1284`, `l1284` yoki `1284` → `1284`; boshqa ko‘rinish — null. */
function orderIdOf(code: string): string | null {
  const match = /^(?:L-?)?0*([1-9]\d{0,17})$/i.exec(code);
  return match ? match[1] : null;
}

export interface ScannedReturnOrder {
  orderId: string;
  status: string;
}

/**
 * Kod bo‘yicha lid buyurtmasi (BE-25, FE-18 §4): avval yorliqdagi QR (`parcel.qr_code_token`), keyin Elchi posilka
 * raqami, oxirida buyurtma raqami — bir kod ikki buyurtmaga mos kelsa, shu tartibda birinchisi.
 */
export async function findReturnOrderByCode(
  manager: EntityManager,
  code: string,
): Promise<ScannedReturnOrder | null> {
  const digits = /^\d{1,18}$/.test(code) ? code : null;
  const [row] = (await manager.query(
    `SELECT o.id::text AS "orderId", o.status
       FROM checkout.sales_order o
       JOIN checkout.parcel p ON p.sales_order_id = o.id
      WHERE o.source IS NOT NULL
        AND (p.qr_code_token = $1
             OR ($2::bigint IS NOT NULL AND p.elchi_shipment_id = $2::bigint)
             OR ($3::bigint IS NOT NULL AND o.id = $3::bigint))
      ORDER BY CASE WHEN p.qr_code_token = $1 THEN 0
                    WHEN $2::bigint IS NOT NULL AND p.elchi_shipment_id = $2::bigint THEN 1
                    ELSE 2 END, o.id DESC
      LIMIT 1`,
    [code, digits, orderIdOf(code)],
  )) as ScannedReturnOrder[];
  return row ?? null;
}
