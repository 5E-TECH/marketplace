import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import { DataSource } from 'typeorm';
import {
  BusinessException,
  ErrorCode,
  LeadOrderStatus,
  moneyFromDb,
  OrderTrailFacts,
  RmqClient,
  UserNamesClient,
} from '@app/common';
import { leadOrderNumber } from './lead-order-status.service';

const NAMES_TIMEOUT_MS = 1_500;

/** Bazadagi `delivery_mode` → frontend lug‘ati (SEPARATE — yetkazish to‘liq alohida). */
const DELIVERY_MODE: Record<string, 'FULL' | 'PARTIAL' | 'FREE'> = {
  SEPARATE: 'FULL',
  PARTIAL: 'PARTIAL',
  FREE: 'FREE',
};

const DELIVERY_POINT: Record<string, 'CENTER' | 'DOOR'> = {
  CENTER: 'CENTER',
  ADDRESS: 'DOOR',
};

type OrderRow = {
  id: string;
  status: string;
  deliveryFee: string | null;
  deliveryMode: string | null;
  whereDeliver: string | null;
  deliveryShown: string | null;
  deliveryCost: string | null;
  weightGrams: number | null;
  affiliateId: string | null;
  wholesalerId: string | null;
  streamId: string | null;
  createdAt: Date;
  goodsAmount: string | null;
  markup: string | null;
  productName: string | null;
  itemCount: number;
};

const notFound = () =>
  new BusinessException(
    'Buyurtma topilmadi',
    ErrorCode.ORDER_NOT_FOUND,
    HttpStatus.NOT_FOUND,
  );

const iso = (d: Date | string | null | undefined) =>
  d ? new Date(d).toISOString() : null;

/**
 * BE-142 (FE-42 §5): pul izi uchun buyurtma faktlari — faqat o‘qish. Holat vaqtlari `order_status_history` ning
 * qabul qilingan o‘tishlaridan; sotuvchi ismi va oqim kodi kelmasa null (sahifa baribir ochiladi).
 */
@Injectable()
export class AdminOrderTrailService {
  private readonly logger = new Logger(AdminOrderTrailService.name);

  constructor(
    private readonly dataSource: DataSource,
    @Inject(RmqClient.LEAD) private readonly lead: ClientProxy,
    @Optional() private readonly names?: UserNamesClient,
  ) {}

  async facts(orderId: string): Promise<OrderTrailFacts> {
    const id = String(orderId ?? '');
    if (!/^\d{1,18}$/.test(id)) throw notFound();
    const [row] = (await this.dataSource.query(
      `SELECT o.id::text AS id, o.status, o.delivery_fee::text AS "deliveryFee", o.delivery_mode AS "deliveryMode",
              o.where_deliver AS "whereDeliver", o.delivery_shown::text AS "deliveryShown",
              o.delivery_cost::text AS "deliveryCost", o.weight_grams AS "weightGrams",
              o.affiliate_id::text AS "affiliateId", o.wholesaler_id::text AS "wholesalerId",
              o.stream_id::text AS "streamId", o.created_at AS "createdAt",
              i.goods::text AS "goodsAmount", i.markup::text AS markup, i.first_name AS "productName",
              COALESCE(i.cnt, 0)::int AS "itemCount"
         FROM checkout.sales_order o
         LEFT JOIN LATERAL (
           SELECT SUM(x.line_total) AS goods, SUM(COALESCE(x.markup, 0) * x.quantity) AS markup,
                  (array_agg(x.product_name ORDER BY x.id))[1] AS first_name, count(*) AS cnt
             FROM checkout.sales_order_item x
             JOIN checkout.parcel p ON p.id = x.parcel_id
            WHERE p.sales_order_id = o.id
         ) i ON true
        WHERE o.id = $1`,
      [id],
    )) as OrderRow[];
    if (!row) throw notFound();

    const history = (await this.dataSource.query(
      `SELECT to_status AS status, MIN(created_at) AS first, MAX(created_at) AS last
         FROM checkout.order_status_history
        WHERE order_id = $1 AND accepted
        GROUP BY to_status`,
      [id],
    )) as Array<{ status: string; first: Date; last: Date }>;
    const at = new Map(history.map((h) => [h.status, h]));
    const duplicates = (await this.dataSource.query(
      `SELECT received_at AS at, event_id AS "eventId"
         FROM checkout.elchi_webhook_duplicate
        WHERE order_id = $1
        ORDER BY received_at, id`,
      [id],
    )) as Array<{ at: Date; eventId: string }>;

    const [sellerName, streamCode] = await Promise.all([
      this.sellerName(row.affiliateId),
      this.streamCode(row.streamId),
    ]);
    const shown = moneyFromDb(row.deliveryShown) ?? 0;
    const cost =
      row.deliveryCost == null ? null : moneyFromDb(row.deliveryCost);
    const extra = row.itemCount > 1 ? ` va yana ${row.itemCount - 1} ta` : '';
    return {
      order: {
        id: row.id,
        number: leadOrderNumber(row.id),
        status: row.status,
        productName: row.productName ? `${row.productName}${extra}` : null,
        goodsAmount: moneyFromDb(row.goodsAmount) ?? 0,
        markup: moneyFromDb(row.markup) ?? 0,
        deliveryFee: moneyFromDb(row.deliveryFee) ?? 0,
        sellerName,
        streamCode,
        deliveryMode: row.deliveryMode
          ? (DELIVERY_MODE[row.deliveryMode] ?? null)
          : null,
        deliveryPoint: row.whereDeliver
          ? (DELIVERY_POINT[row.whereDeliver] ?? null)
          : null,
        weightGrams: row.weightGrams == null ? null : Number(row.weightGrams),
        createdAt: iso(row.createdAt),
        deliveredAt: iso(at.get(LeadOrderStatus.DELIVERED)?.first),
        refusedAt: iso(at.get(LeadOrderStatus.REFUSED)?.first),
        returnedAt: iso(at.get(LeadOrderStatus.RETURNED_GRADED)?.first),
        statusAt: iso(at.get(row.status)?.last ?? row.createdAt),
      },
      affiliateId: row.affiliateId,
      wholesalerId: row.wholesalerId,
      streamId: row.streamId,
      visibleDelivery: shown,
      hiddenDelivery: cost == null ? 0 : Math.max(0, cost - shown),
      duplicates: duplicates.map((d) => ({
        at: iso(d.at)!,
        eventId: d.eventId,
      })),
    };
  }

  private async sellerName(id: string | null): Promise<string | null> {
    if (!id || !this.names) return null;
    try {
      const rows = await this.names.lookup([id]);
      return rows.get(id)?.name || null;
    } catch {
      return null;
    }
  }

  private async streamCode(id: string | null): Promise<string | null> {
    if (!id) return null;
    try {
      const rows = await firstValueFrom(
        this.lead
          .send<Record<string, string>>(
            { cmd: 'lead.stream.codes' },
            { ids: [id] },
          )
          .pipe(timeout(NAMES_TIMEOUT_MS)),
      );
      return rows?.[id] ?? null;
    } catch (error) {
      this.logger.warn(
        `Pul izi: oqim kodi olinmadi — ${(error as Error).message}`,
      );
      return null;
    }
  }
}
