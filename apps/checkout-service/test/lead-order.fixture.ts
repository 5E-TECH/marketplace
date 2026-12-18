import { DataSource } from 'typeorm';

/** Buyurtma qatori: berilmaganlari — standart (mahsulot 42, bazaviy narx 140 000, 1 dona). */
export interface FixtureLine {
  productId?: string;
  /** Variant; berilmasa — mahsulot + 800. */
  variantId?: string;
  quantity?: number;
  /** Bir dona bazaviy narxi; null — narx nusxasi yo‘q eski qator. */
  basePrice?: number | null;
  /** Qator optovigi; null — eski qator (posilka optovigi olinadi). */
  wholesalerId?: string | null;
  productName?: string;
}

export interface FixtureStep {
  to: string;
  accepted?: boolean;
  /** Jurnal vaqti; berilmasa — buyurtma yaratilgan vaqt. Qabul qilingan oxirgisi — buyurtma `updated_at`. */
  at?: string;
}

export interface FixtureOrder {
  /** Posilka (buyurtma) optovigi. */
  shop: string;
  status: string;
  lines?: FixtureLine[];
  createdAt: string;
  /** CONFIRMED dan keyingi o‘tishlar. */
  history?: FixtureStep[];
  regionSoato?: string;
  legacy?: boolean;
}

/**
 * BE-61 test: liddan buyurtma (checkout sxemasi) — bitta posilka, qatorlar (narx nusxasi bilan) va holat jurnali.
 * Mijoz ismi, telefoni va manzili to‘ldiriladi — javobga chiqmasligi tekshiriladi (TC2).
 */
export async function addLeadOrder(
  db: DataSource,
  order: FixtureOrder,
  seq: number,
): Promise<string> {
  const legacy = order.legacy === true;
  const [row] = (await db.query(
    `INSERT INTO checkout.sales_order
       (customer_id, buyer_name, status, payment_method, total_amount, delivery_fee, delivery_address,
        where_deliver, source, lead_id, stream_id, affiliate_id, wholesaler_id, customer_phone, region_soato,
        district_soato, delivery_mode, delivery_shown, delivery_cost, delivery_embedded, weight_grams, cod_amount,
        created_at)
     VALUES ($1, 'Aziza Karimova', $2, 'COD', 292000, 30000, 'Navoiy ko‘chasi 12-uy', 'ADDRESS', $3, $4, $5, $6,
             $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
     RETURNING id::text AS id`,
    [
      legacy ? '1' : null,
      order.status,
      legacy ? null : 'LANDING',
      legacy ? null : String(7000 + seq),
      legacy ? null : '301',
      legacy ? null : '77',
      legacy ? null : order.shop,
      legacy ? null : '+998901234567',
      legacy ? null : (order.regionSoato ?? '1726'),
      legacy ? null : '1726266',
      legacy ? null : 'PARTIAL',
      legacy ? null : 30000,
      legacy ? null : 40000,
      legacy ? null : 10000,
      legacy ? null : 300,
      legacy ? null : 292000,
      order.createdAt,
    ],
  )) as Array<{ id: string }>;
  const [parcel] = (await db.query(
    `INSERT INTO checkout.parcel (sales_order_id, shop_id, subtotal, cod_amount, delivery_fee)
     VALUES ($1, $2, 262000, 292000, 30000) RETURNING id::text AS id`,
    [row.id, order.shop],
  )) as Array<{ id: string }>;
  for (const line of order.lines ?? [{}]) {
    const productId = line.productId ?? '42';
    const wholesalerId =
      line.wholesalerId === undefined ? order.shop : line.wholesalerId;
    await db.query(
      `INSERT INTO checkout.sales_order_item
         (sales_order_seller_id, product_id, product_name, variant_id, quantity, unit_price, line_total,
          wholesaler_id, is_upsell, base_price)
       VALUES ($1, $2, $3, $4, $5, 262000, 262000, $6, $7, $8)`,
      [
        parcel.id,
        productId,
        line.productName ?? `Mahsulot ${productId}`,
        line.variantId ?? String(Number(productId) + 800),
        line.quantity ?? 1,
        wholesalerId,
        (wholesalerId ?? order.shop) !== order.shop,
        line.basePrice === undefined ? 140000 : line.basePrice,
      ],
    );
  }
  let from: string | null = null;
  let updatedAt = order.createdAt;
  for (const step of [
    { to: 'CONFIRMED' } as FixtureStep,
    ...(order.history ?? []),
  ]) {
    const accepted = step.accepted ?? true;
    const at = step.at ?? order.createdAt;
    await db.query(
      `INSERT INTO checkout.order_status_history (order_id, from_status, to_status, accepted, actor_type, created_at)
       VALUES ($1, $2, $3, $4, 'SYSTEM', $5)`,
      [row.id, from, step.to, accepted, at],
    );
    if (accepted) {
      from = step.to;
      updatedAt = at;
    }
  }
  await db.query(
    `UPDATE checkout.sales_order SET updated_at = $2 WHERE id = $1`,
    [row.id, updatedAt],
  );
  return row.id;
}

const steps = (at: string | undefined, ...to: string[]): FixtureStep[] =>
  to.map((s) => ({ to: s, at }));

/** Holatga yetguncha odatiy o‘tishlar (holat jurnali). */
export const PATH: Record<string, (at?: string) => FixtureStep[]> = {
  CONFIRMED: () => [],
  PICKING: (at) => steps(at, 'PICKING'),
  PACKED: (at) => steps(at, 'PICKING', 'PACKED'),
  HANDED_TO_ELCHI: (at) => steps(at, 'PICKING', 'PACKED', 'HANDED_TO_ELCHI'),
  IN_TRANSIT: (at) =>
    steps(at, 'PICKING', 'PACKED', 'HANDED_TO_ELCHI', 'IN_TRANSIT'),
  DELIVERED: (at) =>
    steps(
      at,
      'PICKING',
      'PACKED',
      'HANDED_TO_ELCHI',
      'IN_TRANSIT',
      'DELIVERED',
    ),
  REMITTED: (at) => [...PATH.DELIVERED(at), ...steps(at, 'REMITTED')],
  SETTLED: (at) => [...PATH.REMITTED(at), ...steps(at, 'SETTLED')],
  RETURN_REQUESTED: (at) => [
    ...PATH.DELIVERED(at),
    ...steps(at, 'RETURN_REQUESTED'),
  ],
  REFUSED: (at) => [...PATH.IN_TRANSIT(at), ...steps(at, 'REFUSED')],
  REFUSED_RETURNING: (at) => [...PATH.REFUSED(at), ...steps(at, 'RETURNING')],
  REFUSED_GRADED: (at) => [
    ...PATH.REFUSED_RETURNING(at),
    ...steps(at, 'RETURNED_GRADED'),
  ],
  CUSTOMER_RETURNING: (at) => [
    ...PATH.RETURN_REQUESTED(at),
    ...steps(at, 'RETURNING'),
  ],
  CUSTOMER_GRADED: (at) => [
    ...PATH.CUSTOMER_RETURNING(at),
    ...steps(at, 'RETURNED_GRADED'),
  ],
  CANCELLED: (at) => steps(at, 'CANCELLED'),
};
