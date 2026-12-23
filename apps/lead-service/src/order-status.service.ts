import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import {
  LeadStatus,
  ORDER_STATUS_LINK_DAYS,
  orderStatusLeadId,
  OrderStatusLead,
} from '@app/common';
import { CustomerOrderService } from './customer-order.service';

/** Havola egasining arizasi: shikoyat ham shu yozuvga bog‘lanadi. */
export interface LinkedLead {
  id: string;
  phone: string;
  affiliateId: string | null;
  streamId: string | null;
  productId: string;
  orderId: string | null;
}

/**
 * Mijozga ko‘rinadigan ariza (kabinet bilan bir xil qoida, BE-107): dublikat, yaroqsiz va niqoblangani yo‘q. Eskisi ham —
 * raqam shu orada boshqa odamga o‘tgan bo‘lishi mumkin.
 */
export const CUSTOMER_LEAD_SQL = `
  SELECT l.id::text AS id, l.phone_e164 AS phone, l.affiliate_id::text AS "affiliateId", l.stream_id::text AS "streamId",
         l.product_id::text AS "productId", l.order_id::text AS "orderId"
    FROM lead.lead l
   WHERE NOT l.is_deleted AND l.merged_into_id IS NULL AND l.pii_masked_at IS NULL
     AND l.status NOT IN ('${LeadStatus.MERGED}', '${LeadStatus.INVALID}')
     AND l.created_at > now() - make_interval(days => ${ORDER_STATUS_LINK_DAYS})`;

/** BE-137 (SF-18): SMS dagi havola tokeni → aynan bitta ariza. */
@Injectable()
export class OrderStatusService {
  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
    private readonly customers: CustomerOrderService,
  ) {}

  async status(token: unknown): Promise<OrderStatusLead> {
    const { id, phone } = await this.leadOf(token);
    return { phone, lead: await this.customers.get({ phone, id }) };
  }

  /**
   * Begona yoki buzilgan token, sozlanmagan kalit, muddati o‘tgan va ko‘rinmaydigan ariza — bir xil 404. Dublikat
   * arizadan asosiysiga o‘tilmaydi: havola faqat o‘z arizasini ochadi.
   */
  async leadOf(token: unknown): Promise<LinkedLead> {
    const id = orderStatusLeadId(this.config, token);
    const [lead] = id
      ? ((await this.db.query(`${CUSTOMER_LEAD_SQL} AND l.id = $1`, [
          id,
        ])) as LinkedLead[])
      : [];
    if (!lead) throw new NotFoundException('Havola noto‘g‘ri yoki eskirgan');
    return lead;
  }
}
