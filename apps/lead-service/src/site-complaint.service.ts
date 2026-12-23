import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  COMPLAINT_LIMITS,
  ComplaintSource,
  hasNulChar,
  LEAD_CAPTCHA_TOKEN_MAX,
  PHONE_UZ_PATTERN,
  SITE_COMPLAINT_NAME_MAX,
  SITE_COMPLAINT_ORDER_NUMBER,
  SiteComplaintAcceptedDto,
  SiteComplaintDto,
} from '@app/common';
import { payloadObject } from './admin-stream.payload';
import { CaptchaGateService } from './captcha/captcha-gate.service';
import { ComplaintService } from './complaint.service';
import { isHoneypotFilled } from './lead-rules';
import {
  CUSTOMER_LEAD_SQL,
  LinkedLead,
  OrderStatusService,
} from './order-status.service';

/** Shu vaqt ichidagi aynan bir xil matn — takror yuborish (ikki marta bosish), ikkinchi qator yozilmaydi [taklif]. */
const REPEAT_HOURS = 24;
const LOCK_SPACE_SITE_COMPLAINT = 2137;

type SiteComplaintInput = Pick<
  SiteComplaintDto,
  'text' | 'orderToken' | 'phone' | 'name' | 'orderNumber' | 'captchaToken'
>;

/**
 * BE-137 (SF-19): saytdan ochiq shikoyat → BE-67 ro‘yxati (`SITE_FORM`, yozuvchisiz).
 * - Havola tokeni bilan — o‘sha arizaga, `verified`; captcha kerak emas.
 * - Tokensiz — telefon va raqam bo‘yicha, `verified = false`. Topilmasa ham yoziladi (lidsiz).
 * Javob har doim bir xil: raqam yoki buyurtma bor-yo‘qligi bilinmaydi. Sotuvchisiz buyurtma ham qabul qilinadi.
 */
@Injectable()
export class SiteComplaintService {
  constructor(
    private readonly db: DataSource,
    private readonly orders: OrderStatusService,
    private readonly captcha: CaptchaGateService,
    private readonly complaints: ComplaintService,
  ) {}

  async create(input: unknown): Promise<SiteComplaintAcceptedDto> {
    const raw = payloadObject(input, 'payload');
    if (isHoneypotFilled(raw.website)) return { accepted: true };
    const c = payload(raw);
    if (c.orderToken)
      await this.save(c, await this.orders.leadOf(c.orderToken), true);
    else {
      await this.captcha.required(c.captchaToken);
      await this.save(c, await this.guess(c), false);
    }
    return { accepted: true };
  }

  /**
   * Mijoz yozgan raqamdagi ariza (buyurtma yoki ariza raqami — ikkalasi ham «L-…»); raqam yozilmagan bo‘lsa — telefonning
   * yagona arizasi. Raqam mos kelmasa yoki ariza bir nechta bo‘lsa taxmin qilinmaydi: begona sotuvchiga yozilmasin.
   */
  private async guess(c: SiteComplaintInput): Promise<LinkedLead | null> {
    const leads = (await this.db.query(
      `${CUSTOMER_LEAD_SQL} AND l.phone_e164 = $1 ORDER BY l.id DESC LIMIT 50`,
      [c.phone],
    )) as LinkedLead[];
    const number = c.orderNumber?.slice(2);
    if (!number) return leads.length === 1 ? leads[0] : null;
    return (
      leads.find((lead) => lead.orderId === number) ??
      leads.find((lead) => lead.id === number) ??
      null
    );
  }

  private async save(
    c: SiteComplaintInput,
    lead: LinkedLead | null,
    verified: boolean,
  ): Promise<void> {
    await this.db.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
        LOCK_SPACE_SITE_COMPLAINT,
        lead ? `lead:${lead.id}` : c.phone,
      ]);
      const [repeat] = (await m.query(
        `SELECT 1 FROM lead.complaint
          WHERE ${lead ? 'lead_id' : 'contact_phone'} = $1 AND created_by IS NULL AND text = $2
            AND verified = $3 AND created_at > now() - make_interval(hours => $4) LIMIT 1`,
        [lead ? lead.id : c.phone, c.text, verified, REPEAT_HOURS],
      )) as unknown[];
      if (repeat) return;
      await m.query(
        `INSERT INTO lead.complaint
           (source, lead_id, order_id, affiliate_id, stream_id, product_id, text, verified, claimed_order,
            contact_name, contact_phone)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          ComplaintSource.SITE_FORM,
          lead?.id ?? null,
          lead?.orderId ?? null,
          lead?.affiliateId ?? null,
          lead?.streamId ?? null,
          lead?.productId ?? null,
          c.text,
          verified,
          c.orderNumber ?? null,
          // lid bo‘lsa aloqa — lidniki: ikkinchi nusxa saqlanmaydi (BE-127)
          lead ? null : (c.name ?? null),
          lead ? null : c.phone,
        ],
      );
      if (verified && lead?.affiliateId)
        await this.complaints.signal(m, lead.affiliateId);
    });
  }
}

/** Mikroservisda ValidationPipe yo‘q — gateway tekshirgan bo‘lsa ham shu yerda qayta (400). */
function payload(raw: Record<string, unknown>): SiteComplaintInput {
  const bad = (message: string) =>
    new BadRequestException({ message: [message] });
  const field = (name: string, max: number): string | undefined => {
    if (raw[name] === undefined || raw[name] === null) return undefined;
    const value = typeof raw[name] === 'string' ? raw[name].trim() : null;
    if (value === null || value.length > max || hasNulChar(value))
      throw bad(`${name} noto‘g‘ri`);
    return value || undefined;
  };
  const text = field('text', COMPLAINT_LIMITS.text);
  if (!text) throw bad('text shikoyat matni majburiy');
  const orderToken = field('orderToken', 64);
  if (orderToken) return { text, orderToken };
  const phone = field('phone', 16);
  if (!phone || !PHONE_UZ_PATTERN.test(phone))
    throw bad('phone +998XXXXXXXXX formatida bo‘lishi kerak');
  const number = field('orderNumber', 20);
  const match = number && SITE_COMPLAINT_ORDER_NUMBER.exec(number);
  if (number && !match) throw bad('orderNumber «L-1284» ko‘rinishida bo‘lsin');
  return {
    text,
    phone,
    name: field('name', SITE_COMPLAINT_NAME_MAX),
    orderNumber: match ? `L-${match[1]}` : undefined,
    captchaToken: field('captchaToken', LEAD_CAPTCHA_TOKEN_MAX),
  };
}
