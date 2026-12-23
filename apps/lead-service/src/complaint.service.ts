import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { DataSource, EntityManager } from 'typeorm';
import {
  ComplaintCreateInput,
  ComplaintDto,
  ComplaintErrorCode,
  ComplaintMeasure,
  ComplaintPageDto,
  ComplaintSource,
  ComplaintStatus,
  CREATIVE_RPC,
  FraudActionType,
  FraudIncidentStatus,
  FraudRule,
  plainText,
  RmqClient,
  sendRpc,
} from '@app/common';
import { CatalogOfferClient } from './catalog-offer.client';
import { closePayload, createPayload, listPayload } from './complaint.payload';
import { bigintId, payloadObject } from './admin-stream.payload';
import { FraudService } from './fraud.service';
import { maskPhone } from './lead-card.service';
import { tashkentDayStart } from './lead-schedule';
import { UserNamesClient } from './user-names.client';

/**
 * [taklif] Firibgarlik markaziga signal: sotuvchi bo‘yicha 30 kunda 3 ta va undan ko‘p shikoyat — bitta ochiq
 * MISLEADING_AD hodisasi (har yangi shikoyat dalilni yangilaydi). TZ da chegara yo‘q (docs/BE-67-MIJOZ-SHIKOYATLARI.md).
 */
export const COMPLAINT_SIGNAL = { minComplaints: 3, windowDays: 30 } as const;
const CATALOG_TIMEOUT_MS = 3_000;

interface LeadRef {
  id: string;
  affiliateId: string | null;
  streamId: string | null;
  productId: string;
  orderId: string | null;
}

interface Row {
  id: string;
  status: ComplaintStatus;
  source: ComplaintSource;
  text: string;
  /** BE-137: lid, sotuvchi, mahsulot va yozuvchi faqat sayt formasidan kelgan shikoyatda bo‘sh bo‘lishi mumkin. */
  leadId: string | null;
  orderId: string | null;
  affiliateId: string | null;
  streamId: string | null;
  streamCode: string | null;
  productId: string | null;
  creativeId: string | null;
  verified: boolean;
  claimedOrder: string | null;
  customerName: string | null;
  phone: string;
  createdBy: string | null;
  createdAt: Date;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  closedBy: string | null;
  closedAt: Date | null;
  closeComment: string | null;
  measures: ComplaintMeasure[] | null;
  fraudIncidentId: string | null;
}

const SELECT = `
  SELECT c.id::text AS id, c.status, c.source, c.text, c.lead_id::text AS "leadId", c.order_id::text AS "orderId",
         c.affiliate_id::text AS "affiliateId", c.stream_id::text AS "streamId", s.code AS "streamCode",
         c.product_id::text AS "productId", c.creative_id::text AS "creativeId",
         c.verified, c.claimed_order AS "claimedOrder",
         COALESCE(l.name, c.contact_name) AS "customerName", COALESCE(l.phone_e164, c.contact_phone) AS phone,
         c.created_by::text AS "createdBy", c.created_at AS "createdAt",
         c.reviewed_by::text AS "reviewedBy", c.reviewed_at AS "reviewedAt",
         c.closed_by::text AS "closedBy", c.closed_at AS "closedAt", c.close_comment AS "closeComment",
         c.measures::text[] AS measures, c.fraud_incident_id::text AS "fraudIncidentId"
    FROM lead.complaint c
    LEFT JOIN lead.lead l ON l.id = c.lead_id
    LEFT JOIN lead.stream s ON s.id = c.stream_id`;

/**
 * BE-67: mijoz shikoyatlari (TZ 7 «Aldovli reklama»). Shikoyat lidga bog‘lanadi — sotuvchi, sahifa va mahsulot liddan
 * olinadi (xodim yozgani doim sotuvchiga bog‘langan; sayt formasi — `SiteComplaintService`, BE-137). Admin ko‘rib
 * chiqadi va izoh bilan yopadi; chora firibgarlik markazi orqali: MISLEADING_AD hodisasi (`complaint:<id>`), choralar
 * tarixida REMOVE_CREATIVE va BLOCK_AFFILIATE (`FraudService.blockAffiliate` — admin qarori bilan bir yo‘l). Kreativni
 * katalogdan o‘chirish (katalog) va akkauntni bloklash (identity) — gateway da. Mijoz raqami har javobda niqoblangan.
 */
@Injectable()
export class ComplaintService {
  private readonly logger = new Logger(ComplaintService.name);

  constructor(
    private readonly db: DataSource,
    private readonly fraud: FraudService,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
    @Optional() private readonly offers?: CatalogOfferClient,
    @Optional() private readonly names?: UserNamesClient,
  ) {}

  async create(input: unknown): Promise<ComplaintDto> {
    const c = createPayload(input);
    const lead = await this.leadOf(c);
    if (!lead.affiliateId)
      throw new ConflictException({
        message:
          'Lid sotuvchi sahifasidan emas — shikoyat sotuvchiga bog‘lanmaydi',
        errorCode: ComplaintErrorCode.COMPLAINT_NO_AFFILIATE,
      });
    const affiliateId = lead.affiliateId;
    if (c.creativeId) await this.assertCreative(lead.productId, c.creativeId);
    const id = await this.db.transaction(async (m) => {
      const [row] = (await m.query(
        `INSERT INTO lead.complaint
           (source, lead_id, order_id, affiliate_id, stream_id, product_id, creative_id, text, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id::text AS id`,
        [
          c.source,
          lead.id,
          c.orderId ?? lead.orderId,
          affiliateId,
          lead.streamId,
          lead.productId,
          c.creativeId ?? null,
          c.text,
          c.actorId,
        ],
      )) as Array<{ id: string }>;
      await this.signal(m, affiliateId);
      return row.id;
    });
    return this.get({ id });
  }

  async list(input: unknown): Promise<ComplaintPageDto> {
    const q = listPayload(input);
    const where: string[] = ['true'];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (q.status) add('c.status = ?', q.status);
    if (q.affiliateId) add('c.affiliate_id = ?', q.affiliateId);
    if (q.verified !== undefined) add('c.verified = ?', q.verified);
    if (q.from) add('c.created_at >= ?', tashkentDayStart(q.from));
    if (q.to) add('c.created_at < ?', tashkentDayStart(q.to, 1));
    const cond = where.join(' AND ');
    const [{ total }] = (await this.db.query(
      `SELECT count(*)::int AS total FROM lead.complaint c WHERE ${cond}`,
      params,
    )) as Array<{ total: number }>;
    const rows = (await this.db.query(
      `${SELECT} WHERE ${cond} ORDER BY c.created_at DESC, c.id DESC
        LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`,
      params,
    )) as Row[];
    return {
      items: await this.toDtos(rows),
      total,
      page: q.page,
      limit: q.limit,
      totalPages: Math.ceil(total / q.limit),
    };
  }

  async get(input: unknown): Promise<ComplaintDto> {
    const id = bigintId(payloadObject(input, 'payload').id, 'id');
    const [row] = (await this.db.query(`${SELECT} WHERE c.id = $1`, [
      id,
    ])) as Row[];
    if (!row) throw new NotFoundException('Shikoyat topilmadi');
    const [dto] = await this.toDtos([row]);
    return dto;
  }

  /** «Ko‘rilmoqda»: faqat yangi shikoyat (boshqa admin olgan yoki yopilgan — 409). */
  async review(input: unknown): Promise<ComplaintDto> {
    const p = payloadObject(input, 'payload');
    const id = bigintId(p.id, 'id');
    const actorId = bigintId(p.actorId, 'actorId');
    const updated = (await this.db.query(
      `UPDATE lead.complaint SET status = $3, reviewed_by = $2, reviewed_at = now(), updated_at = now()
        WHERE id = $1 AND status = $4 RETURNING id`,
      [id, actorId, ComplaintStatus.IN_REVIEW, ComplaintStatus.NEW],
    )) as [unknown[], number];
    if (!updated[1]) {
      const [row] = (await this.db.query(
        `SELECT status FROM lead.complaint WHERE id = $1`,
        [id],
      )) as Array<{ status: ComplaintStatus }>;
      if (!row) throw new NotFoundException('Shikoyat topilmadi');
      throw this.statusConflict(row.status);
    }
    return this.get({ id });
  }

  /**
   * Yopish: izoh majburiy (TC4), choralar bir tranzaksiyada firibgarlik tarixiga yoziladi:
   * - chora bo‘lsa — MISLEADING_AD hodisasi `complaint:<id>` (dalil: shikoyat matni, izoh, kreativ);
   * - REMOVE_CREATIVE — choralar tarixida (TC2; faylni katalogdan gateway o‘chiradi);
   * - BLOCK_AFFILIATE — admin qaroridagi bilan bir yo‘l: sahifalar to‘xtaydi, ushlangan haq bekor, sotuvchiga xabar;
   * - hodisa MISLEADING_AD tanlangan va blok yo‘q bo‘lsa ochiq qoladi (keyingi qaror firibgarlik markazida), aks holda
   *   shu admin nomidan yopiladi (RESOLVED).
   */
  async close(input: unknown, now = new Date()): Promise<ComplaintDto> {
    const c = closePayload(input);
    await this.db.transaction(async (m) => {
      const [row] = (await m.query(
        `SELECT id::text AS id, status, source, text, lead_id::text AS "leadId", order_id::text AS "orderId",
                affiliate_id::text AS "affiliateId", stream_id::text AS "streamId",
                product_id::text AS "productId", creative_id::text AS "creativeId"
           FROM lead.complaint WHERE id = $1 FOR UPDATE`,
        [c.id],
      )) as Array<
        Pick<
          Row,
          | 'id'
          | 'status'
          | 'source'
          | 'text'
          | 'leadId'
          | 'orderId'
          | 'affiliateId'
          | 'streamId'
          | 'productId'
          | 'creativeId'
        >
      >;
      if (!row) throw new NotFoundException('Shikoyat topilmadi');
      if (row.status === ComplaintStatus.CLOSED)
        throw this.statusConflict(row.status);
      const has = (measure: ComplaintMeasure) => c.measures.includes(measure);
      if (has(ComplaintMeasure.REMOVE_CREATIVE) && !row.creativeId)
        throw new BadRequestException({
          message:
            'Shikoyatda kreativ yo‘q — «Kreativni o‘chirish» mumkin emas',
          errorCode: ComplaintErrorCode.COMPLAINT_MEASURE_NOT_APPLICABLE,
        });
      let incidentId: string | null = null;
      if (c.measures.length) {
        const { affiliateId } = row;
        // BE-137: asosiy sayt buyurtmasi yoki lidsiz shikoyat — choralar sotuvchiga qarshi, qo‘llaydigan odam yo‘q
        if (!affiliateId)
          throw new BadRequestException({
            message:
              'Shikoyat sotuvchiga bog‘lanmagan — chora qo‘llanmaydi, faqat izoh bilan yoping',
            errorCode: ComplaintErrorCode.COMPLAINT_MEASURE_NOT_APPLICABLE,
          });
        incidentId = await this.incident(m, row, c);
        const reason = `Mijoz shikoyati #${row.id}: ${c.comment}`;
        if (has(ComplaintMeasure.REMOVE_CREATIVE))
          await this.fraud.record(m, {
            incidentId,
            action: FraudActionType.REMOVE_CREATIVE,
            rule: FraudRule.MISLEADING_AD,
            targetType: 'CREATIVE',
            targetId: row.creativeId!,
            affiliateId,
            actorId: c.actorId,
            reason,
            evidence: {
              complaintId: row.id,
              productId: row.productId,
              streamId: row.streamId,
              leadId: row.leadId,
            },
          });
        if (has(ComplaintMeasure.BLOCK_AFFILIATE))
          await this.fraud.blockAffiliate(
            m,
            {
              incidentId,
              rule: FraudRule.MISLEADING_AD,
              affiliateId,
              actorId: c.actorId,
              reason,
            },
            now,
          );
        if (
          !has(ComplaintMeasure.MISLEADING_AD) ||
          has(ComplaintMeasure.BLOCK_AFFILIATE)
        )
          await m.query(
            `UPDATE lead.fraud_incident SET status = $2, closed_at = $3, closed_by = $4, updated_at = now()
              WHERE id = $1 AND status = $5`,
            [
              incidentId,
              FraudIncidentStatus.RESOLVED,
              now,
              c.actorId,
              FraudIncidentStatus.OPEN,
            ],
          );
      }
      await m.query(
        `UPDATE lead.complaint
            SET status = $2, closed_by = $3, closed_at = $4, close_comment = $5, measures = $6::varchar[],
                fraud_incident_id = $7, updated_at = now()
          WHERE id = $1`,
        [
          row.id,
          ComplaintStatus.CLOSED,
          c.actorId,
          now,
          c.comment,
          c.measures,
          incidentId,
        ],
      );
    });
    return this.get({ id: c.id });
  }

  // ------------------------------------------------------------ yordamchilar

  private async leadOf(c: ComplaintCreateInput): Promise<LeadRef> {
    const cols = `l.id::text AS id, l.affiliate_id::text AS "affiliateId", l.stream_id::text AS "streamId",
                  l.product_id::text AS "productId", l.order_id::text AS "orderId"`;
    const [lead] = (
      c.leadId
        ? await this.db.query(
            `SELECT ${cols} FROM lead.lead l WHERE l.id = $1 AND l.is_deleted = false`,
            [c.leadId],
          )
        : await this.db.query(
            `SELECT ${cols} FROM lead.lead l WHERE l.order_id = $1 AND l.is_deleted = false
              ORDER BY l.id DESC LIMIT 1`,
            [c.orderId],
          )
    ) as LeadRef[];
    if (!lead)
      throw new NotFoundException(
        c.leadId
          ? 'Lid topilmadi'
          : 'Buyurtma topilmadi yoki sotuvchi lididan yaratilmagan',
      );
    return lead;
  }

  /** Kreativ shu mahsulotniki (o‘chirilmagan) bo‘lsin — keyin «Kreativni o‘chirish» to‘g‘ri kreativga tegadi. */
  private async assertCreative(
    productId: string,
    creativeId: string,
  ): Promise<void> {
    let list: Array<{ id: string }>;
    try {
      let timer: NodeJS.Timeout | undefined;
      list = await Promise.race([
        sendRpc<Array<{ id: string }>>(
          this.catalog,
          { cmd: CREATIVE_RPC.LIST },
          { productId },
        ),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('katalog javob bermadi')),
            CATALOG_TIMEOUT_MS,
          );
        }),
      ]).finally(() => clearTimeout(timer));
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 404)
        list = []; // mahsulot o‘chirilgan — kreativi ham yo‘q
      else {
        this.logger.warn(
          `Kreativlar olinmadi (mahsulot #${productId}): ${(error as Error)?.message}`,
        );
        throw new ServiceUnavailableException(
          'Katalog vaqtincha javob bermadi — kreativsiz yozing yoki keyinroq urinib ko‘ring',
        );
      }
    }
    if (!(list ?? []).some((cr) => String(cr.id) === creativeId))
      throw new BadRequestException({
        message: ['creativeId lid mahsulotining kreativi emas'],
      });
  }

  /**
   * [taklif] signal: sotuvchi bo‘yicha 30 kunda ≥ 3 shikoyat — firibgarlik markazida bitta ochiq hodisa. BE-137: saytdan
   * kelgani bitta telefondan bir marta sanaladi, tokensizi (`verified` emas) — umuman: signalni bir mijoz yasay olmasin.
   */
  async signal(m: EntityManager, affiliateId: string): Promise<void> {
    const [stat] = (await m.query(
      `SELECT count(DISTINCT CASE WHEN c.created_by IS NULL THEN l.phone_e164 ELSE c.id::text END)::int AS n,
              (array_agg(c.id::text ORDER BY c.id DESC))[1:20] AS ids
         FROM lead.complaint c
         JOIN lead.lead l ON l.id = c.lead_id
        WHERE c.affiliate_id = $1 AND c.verified AND c.created_at >= now() - make_interval(days => $2)`,
      [affiliateId, COMPLAINT_SIGNAL.windowDays],
    )) as Array<{ n: number; ids: string[] }>;
    if (stat.n < COMPLAINT_SIGNAL.minComplaints) return;
    await this.fraud.upsertOpen(m, {
      rule: FraudRule.MISLEADING_AD,
      subjectKey: `complaints:affiliate:${affiliateId}`,
      affiliateId,
      summary: `Sotuvchi bo‘yicha ${COMPLAINT_SIGNAL.windowDays} kunda ${stat.n} ta mijoz shikoyati`,
      evidence: {
        complaints: stat.n,
        windowDays: COMPLAINT_SIGNAL.windowDays,
        threshold: COMPLAINT_SIGNAL.minComplaints,
        complaintIds: stat.ids,
      },
      proposedAction: FraudActionType.WARN,
    });
  }

  /** Shikoyat bo‘yicha MISLEADING_AD hodisasi (`complaint:<id>` — har shikoyatga bitta). */
  private async incident(
    m: EntityManager,
    row: Pick<
      Row,
      | 'id'
      | 'source'
      | 'text'
      | 'leadId'
      | 'orderId'
      | 'affiliateId'
      | 'streamId'
      | 'creativeId'
    >,
    c: { actorId: string; comment: string; measures: ComplaintMeasure[] },
  ): Promise<string> {
    const { id } = await this.fraud.upsertOpen(
      m,
      {
        rule: FraudRule.MISLEADING_AD,
        subjectKey: `complaint:${row.id}`,
        affiliateId: row.affiliateId,
        streamId: row.streamId,
        leadId: row.leadId,
        summary: plainText(`Mijoz shikoyati #${row.id}: ${row.text}`, 300),
        evidence: {
          complaintId: row.id,
          source: row.source,
          text: row.text,
          comment: c.comment,
          creativeId: row.creativeId,
          orderId: row.orderId,
          measures: c.measures,
        },
        proposedAction: FraudActionType.WARN,
        detectedBy: c.actorId,
      },
      false,
    );
    return id;
  }

  private statusConflict(status: ComplaintStatus): ConflictException {
    return new ConflictException({
      message:
        status === ComplaintStatus.CLOSED
          ? 'Shikoyat allaqachon yopilgan'
          : 'Shikoyat allaqachon ko‘rib chiqilmoqda',
      errorCode: ComplaintErrorCode.COMPLAINT_STATUS_CONFLICT,
    });
  }

  /** Ismlar (identity) va mahsulot nomi (katalog) — javob bermasa bo‘sh, ro‘yxat yiqilmaydi. */
  private async toDtos(rows: Row[]): Promise<ComplaintDto[]> {
    if (!rows.length) return [];
    const [names, products] = await Promise.all([
      this.names
        ? this.names.lookup(
            rows.flatMap((r) => [r.affiliateId, r.createdBy, r.closedBy]),
          )
        : Promise.resolve(new Map<string, { name: string }>()),
      this.productNames([
        ...new Set(rows.flatMap((r) => (r.productId ? [r.productId] : []))),
      ]),
    ]);
    const nameOf = (id: string | null) =>
      id ? (names.get(String(id))?.name ?? null) : null;
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      source: r.source,
      text: r.text,
      leadId: r.leadId,
      orderId: r.orderId,
      verified: r.verified,
      claimedOrderNumber: r.claimedOrder,
      customerName: r.customerName,
      customerPhone: maskPhone(r.phone),
      productId: r.productId,
      productName: (r.productId && products.get(r.productId)) || null,
      affiliateId: r.affiliateId,
      affiliateName: nameOf(r.affiliateId),
      stream:
        r.streamId && r.streamCode
          ? { id: r.streamId, code: r.streamCode }
          : null,
      creativeId: r.creativeId,
      createdBy: r.createdBy,
      createdByName: nameOf(r.createdBy),
      createdAt: r.createdAt,
      reviewedBy: r.reviewedBy,
      reviewedAt: r.reviewedAt,
      closedBy: r.closedBy,
      closedByName: nameOf(r.closedBy),
      closedAt: r.closedAt,
      closeComment: r.closeComment,
      measures: r.measures ?? [],
      fraudIncidentId: r.fraudIncidentId,
    }));
  }

  private async productNames(ids: string[]): Promise<Map<string, string>> {
    if (!this.offers || !ids.length) return new Map();
    try {
      let timer: NodeJS.Timeout | undefined;
      const offers = await Promise.race([
        this.offers.list({ productIds: ids }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('katalog javob bermadi')),
            CATALOG_TIMEOUT_MS,
          );
        }),
      ]).finally(() => clearTimeout(timer));
      return new Map(offers.map((o) => [String(o.productId), o.name]));
    } catch (error) {
      this.logger.warn(
        `Mahsulot nomlari olinmadi: ${(error as Error)?.message}`,
      );
      return new Map();
    }
  }
}
