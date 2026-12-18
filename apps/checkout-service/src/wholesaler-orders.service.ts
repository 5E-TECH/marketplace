import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  LeadOrderStatus,
  LeadRegionGroupDto,
  moneyOrNull,
  RmqClient,
  WHOLESALER_ORDER_TAB_STATUSES,
  WHOLESALER_ORDERS_GEO_TIMEOUT_MS,
  WHOLESALER_RETURN_STAGE_STATUS,
  WholesalerOrderCounts,
  WholesalerOrderRowDto,
  WholesalerOrdersPageDto,
  wholesalerOrdersInput,
  WholesalerOrderTab,
  WholesalerReturnCounts,
  WholesalerReturnKind,
  WholesalerReturnOrdersPage,
  WholesalerReturnStage,
  wholesalerReturnsListInput,
} from '@app/common';
import { leadOrderNumber } from './lead-order-status.service';

/**
 * Optovikning o‘z qatorlari (`$1` — optovik): qator optovigi `sales_order_item.wholesaler_id` (upsell bilan aralash
 * buyurtmada har tovar o‘z optovigi), eski qatorda — posilka optovigi (mahsulot kartasi «Sotuv» bilan bir qoida). Faqat
 * lid buyurtmalari (manbasi bor). Buyurtma va mahsulot bo‘yicha yig‘iladi — qator = buyurtmadagi optovikning bitta
 * mahsuloti. Summa — bazaviy narx × dona (moliya taqsimoti `WHOLESALER_BASE` bilan bir formula); narx nusxasi yo‘q
 * qator bo‘lsa — null.
 */
const OWN_LINES = `checkout.sales_order_item i
         JOIN checkout.parcel p ON p.id = i.sales_order_seller_id
         JOIN checkout.sales_order o ON o.id = p.sales_order_id
        WHERE COALESCE(i.wholesaler_id, p.shop_id) = $1::bigint
          AND o.source IS NOT NULL
          AND ($2::bigint IS NULL OR i.product_id = $2::bigint)`;
const LINE_COLUMNS = `o.id AS order_id, o.status, o.region_soato, i.product_id,
              MIN(i.product_name) AS product_name, SUM(i.quantity)::int AS quantity,
              (CASE WHEN bool_and(i.base_price IS NOT NULL) THEN SUM(i.base_price * i.quantity) END)::text AS amount`;
/** Toshkent kunlari [$3, $4] — ikkalasi ham kiradi, null — o‘sha tomondan chegarasiz. */
const PERIOD = (col: string) =>
  `($3::date IS NULL OR ${col} >= ($3::date)::timestamp AT TIME ZONE 'Asia/Tashkent')
          AND ($4::date IS NULL OR ${col} < ($4::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent')`;
/** Qabul qilingan `REFUSED` o‘tishi bormi (`$5`) — qaytish yo‘lidagi buyurtma mijoz olmagani yoki mijoz qaytargani. */
const REFUSED_BEFORE = (orderExpr: string) =>
  `EXISTS (SELECT 1 FROM checkout.order_status_history h
                   WHERE h.order_id = ${orderExpr} AND h.accepted AND h.to_status = $5)`;

interface LineRow {
  order_id: string;
  status: LeadOrderStatus;
  region_soato: string | null;
  product_id: string;
  product_name: string | null;
  quantity: number;
  amount: string | null;
}

const ORDER_TABS = Object.values(WholesalerOrderTab);
const RETURN_KINDS = Object.values(WholesalerReturnKind);

const iso = (value: Date | string) => new Date(value).toISOString();

/**
 * BE-61 (TZ 6.9 OPT-3): optovik kabineti — «Buyurtmalar» (tovar taqdiri) va «Qaytganlar» ro‘yxatlarining checkout qismi.
 * Javobda mijoz ismi, telefoni, manzili va tumani yo‘q — faqat viloyat nomi [taklif].
 */
@Injectable()
export class WholesalerOrdersService {
  private readonly logger = new Logger(WholesalerOrdersService.name);

  constructor(
    private readonly dataSource: DataSource,
    @Optional()
    @Inject(RmqClient.INTEGRATION)
    private readonly integration?: ClientProxy,
  ) {}

  /**
   * «Buyurtmalar»: optovik qatorlari bor lid buyurtmalari, buyurtma sanasi (`sales_order.created_at` — admin buyurtmalar
   * ro‘yxati bilan bir sana) bo‘yicha davr va mahsulot filtri; yorliq — hozirgi holat (`WHOLESALER_ORDER_TAB_STATUSES`):
   * qaytish yo‘lidagi buyurtma holat jurnalida qabul qilingan `REFUSED` bo‘lsa — `REFUSED`, aks holda — `RETURNED`
   * (yetkazilgandan keyin mijoz qaytargan). `counts`/`units` — yorliqsiz (davr va mahsulot bo‘yicha), har kalit doim.
   * Yangisi tepada.
   */
  async orders(input: unknown): Promise<WholesalerOrdersPageDto> {
    const { wholesalerId, productId, from, to, status, page, limit } =
      wholesalerOrdersInput(input);
    const t = WHOLESALER_ORDER_TAB_STATUSES;
    const tabbed = `WITH lines AS (
         SELECT ${LINE_COLUMNS}, o.created_at
           FROM ${OWN_LINES}
            AND ${PERIOD('o.created_at')}
          GROUP BY o.id, i.product_id
       ), tabbed AS MATERIALIZED (
         SELECT l.*,
                CASE
                  WHEN l.status = ANY($6::text[]) THEN '${WholesalerOrderTab.WAREHOUSE}'
                  WHEN l.status = ANY($7::text[]) THEN '${WholesalerOrderTab.TRANSIT}'
                  WHEN l.status = ANY($8::text[]) THEN '${WholesalerOrderTab.DELIVERED}'
                  WHEN l.status = ANY($9::text[]) THEN '${WholesalerOrderTab.REFUSED}'
                  WHEN l.status = ANY($10::text[]) THEN
                    CASE WHEN ${REFUSED_BEFORE('l.order_id')}
                         THEN '${WholesalerOrderTab.REFUSED}' ELSE '${WholesalerOrderTab.RETURNED}' END
                  WHEN l.status = ANY($11::text[]) THEN '${WholesalerOrderTab.CANCELLED}'
                END AS tab
           FROM lines l
       )`;
    const params = [
      wholesalerId,
      productId,
      from,
      to,
      LeadOrderStatus.REFUSED,
      t.WAREHOUSE,
      t.TRANSIT,
      t.DELIVERED,
      t.REFUSED,
      t.RETURN_PATH,
      t.CANCELLED,
    ];
    const [byTab, rows] = await Promise.all([
      this.dataSource.query(
        `${tabbed}
         SELECT tab, COUNT(*)::int AS rows, COALESCE(SUM(quantity), 0)::int AS units
           FROM tabbed
          WHERE tab IS NOT NULL
          GROUP BY tab`,
        params,
      ) as Promise<
        Array<{ tab: WholesalerOrderTab; rows: number; units: number }>
      >,
      this.dataSource.query(
        `${tabbed}
         SELECT order_id::text, status, region_soato::text, product_id::text, product_name, quantity, amount,
                created_at, tab
           FROM tabbed
          WHERE tab IS NOT NULL AND ($12::text IS NULL OR tab = $12)
          ORDER BY created_at DESC, order_id DESC, product_id
          LIMIT $13 OFFSET $14`,
        [...params, status, limit, (page - 1) * limit],
      ) as Promise<
        Array<LineRow & { created_at: Date; tab: WholesalerOrderTab }>
      >,
    ]);
    const counts = Object.fromEntries(
      ['ALL', ...ORDER_TABS].map((key) => [key, 0]),
    ) as WholesalerOrderCounts;
    const units = { ...counts };
    for (const row of byTab) {
      counts[row.tab] = Number(row.rows);
      units[row.tab] = Number(row.units);
      counts.ALL += Number(row.rows);
      units.ALL += Number(row.units);
    }
    const regions = await this.regionNames(rows);
    return {
      items: rows.map((row): WholesalerOrderRowDto => ({
        orderId: String(row.order_id),
        orderNumber: leadOrderNumber(String(row.order_id)),
        createdAt: iso(row.created_at),
        productId: String(row.product_id),
        productName: String(row.product_name ?? ''),
        quantity: Number(row.quantity),
        regionName: regions(row.region_soato),
        status: row.tab,
        orderStatus: row.status,
        amount: moneyOrNull(row.amount),
      })),
      total: status ? counts[status] : counts.ALL,
      page,
      limit,
      counts,
      units,
    };
  }

  /**
   * «Qaytganlar»: optovik qatorlari bor, qaytish yo‘lidagi lid buyurtmalari — `REFUSED` (posilka Elchi’da),
   * `RETURNING` (saralanmoqda), `RETURNED_GRADED` (saralandi). Tur: holat jurnalida qabul qilingan `REFUSED` bo‘lsa (yoki
   * hozir `REFUSED`) — mijoz olmagan, aks holda — yetkazilgandan keyin mijoz qaytargan. Davr — qaytish yo‘liga kirgan
   * vaqt (jurnaldagi birinchi qabul qilingan `REFUSED` yoki `RETURNING`; jurnal yo‘q — buyurtma yangilangan vaqti).
   * Yangisi tepada. `variantIds` — saralash natijasi uchun (gateway inventory dan oladi, javobga chiqarmaydi).
   */
  async returns(input: unknown): Promise<WholesalerReturnOrdersPage> {
    const { wholesalerId, productId, from, to, kind, page, limit } =
      wholesalerReturnsListInput(input);
    const statuses = Object.values(WHOLESALER_RETURN_STAGE_STATUS);
    const base = `WITH lines AS (
         SELECT ${LINE_COLUMNS}, o.updated_at,
                array_agg(DISTINCT i.variant_id::text) AS variant_ids
           FROM ${OWN_LINES}
            AND o.status = ANY($6::text[])
          GROUP BY o.id, i.product_id
       ), classified AS MATERIALIZED (
         -- bir marta buyurtma bo‘yicha: jurnal faqat qaytish yo‘lidagi buyurtmalarga o‘qiladi
         SELECT d.order_id,
                (d.status = $5 OR ${REFUSED_BEFORE('d.order_id')}) AS refused,
                COALESCE((SELECT MIN(h.created_at) FROM checkout.order_status_history h
                           WHERE h.order_id = d.order_id AND h.accepted AND h.to_status = ANY($7::text[])),
                         d.updated_at) AS returned_at
           FROM (SELECT DISTINCT order_id, status, updated_at FROM lines) d
       ), kinded AS (
         SELECT l.*, c.returned_at,
                CASE WHEN c.refused THEN '${WholesalerReturnKind.REFUSED}'
                     ELSE '${WholesalerReturnKind.CUSTOMER_RETURN}' END AS kind
           FROM lines l
           JOIN classified c ON c.order_id = l.order_id
          WHERE ${PERIOD('c.returned_at')}
       )`;
    const params = [
      wholesalerId,
      productId,
      from,
      to,
      LeadOrderStatus.REFUSED,
      statuses,
      [LeadOrderStatus.REFUSED, LeadOrderStatus.RETURNING],
    ];
    const [byKind, rows] = await Promise.all([
      this.dataSource.query(
        `${base}
         SELECT kind, COUNT(*)::int AS rows FROM kinded GROUP BY kind`,
        params,
      ) as Promise<Array<{ kind: WholesalerReturnKind; rows: number }>>,
      this.dataSource.query(
        `${base}
         SELECT order_id::text, status, region_soato::text, product_id::text, product_name, quantity, amount,
                variant_ids, returned_at, kind
           FROM kinded
          WHERE ($8::text IS NULL OR kind = $8)
          ORDER BY returned_at DESC, order_id DESC, product_id
          LIMIT $9 OFFSET $10`,
        [...params, kind, limit, (page - 1) * limit],
      ) as Promise<
        Array<
          LineRow & {
            variant_ids: string[];
            returned_at: Date;
            kind: WholesalerReturnKind;
          }
        >
      >,
    ]);
    const counts = Object.fromEntries(
      ['ALL', ...RETURN_KINDS].map((key) => [key, 0]),
    ) as WholesalerReturnCounts;
    for (const row of byKind) {
      counts[row.kind] = Number(row.rows);
      counts.ALL += Number(row.rows);
    }
    const stageOf = new Map(
      Object.entries(WHOLESALER_RETURN_STAGE_STATUS).map(([stage, s]) => [
        s,
        stage as WholesalerReturnStage,
      ]),
    );
    const regions = await this.regionNames(rows);
    return {
      items: rows.map((row) => ({
        orderId: String(row.order_id),
        orderNumber: leadOrderNumber(String(row.order_id)),
        kind: row.kind,
        stage: stageOf.get(row.status)!,
        returnedAt: iso(row.returned_at),
        productId: String(row.product_id),
        productName: String(row.product_name ?? ''),
        quantity: Number(row.quantity),
        regionName: regions(row.region_soato),
        // mijoz olmagan posilka optovikka yozilmagan — summa yo‘q; mijoz qaytargani — teskari yoziladigan bazaviy summa
        amount:
          row.kind === WholesalerReturnKind.CUSTOMER_RETURN
            ? moneyOrNull(row.amount)
            : null,
        variantIds: (row.variant_ids ?? []).map(String).sort(),
      })),
      total: kind ? counts[kind] : counts.ALL,
      page,
      limit,
      counts,
    };
  }

  /**
   * Viloyat nomi (SOATO → nom, integration geo keshi). Faqat viloyat: tuman va manzil olinmaydi. Geo javob bermasa yoki
   * kechiksa — nom null, ro‘yxat baribir qaytadi.
   */
  private async regionNames(
    rows: Array<{ region_soato: string | null }>,
  ): Promise<(soato: string | null) => string | null> {
    const names = new Map<string, string>();
    if (this.integration && rows.some((row) => row.region_soato)) {
      try {
        const tree = await firstValueFrom(
          this.integration
            .send<LeadRegionGroupDto[]>(
              { cmd: 'integration.geo.region-tree' },
              {},
            )
            .pipe(timeout(WHOLESALER_ORDERS_GEO_TIMEOUT_MS)),
        );
        for (const region of Array.isArray(tree) ? tree : [])
          names.set(String(region.satoCode), region.name);
      } catch (error) {
        this.logger.warn(
          `Optovik buyurtmalari: viloyat nomlari olinmadi — ${(error as Error).message}`,
        );
      }
    }
    return (soato) => (soato ? (names.get(String(soato)) ?? null) : null);
  }
}
