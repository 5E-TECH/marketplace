import {
  BadRequestException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { plainToInstance } from 'class-transformer';
import { validateSync, ValidationError } from 'class-validator';
import { DataSource, EntityManager } from 'typeorm';
import {
  BusinessException,
  CreateRepeatCampaignDto,
  customerMarketingSmsEnabled,
  ErrorCode,
  MARKETING_RECIPIENTS_MAX,
  REPEAT_CAMPAIGN_LINK_DAYS,
  RepeatCampaignDto,
  RepeatCampaignPreviewDto,
  RepeatCampaignPreviewResultDto,
  RepeatCampaignResultsDto,
  RepeatCampaignSegmentDto,
  RepeatCampaignsPageDto,
  RepeatCampaignStatus,
  returningRows,
  RmqClient,
  SELLER_SEGMENT_RPC,
  sendRpc,
  smsQuietUntil,
} from '@app/common';
import {
  bigintId,
  limitOf,
  optionalBigintId,
  pageOf,
  payloadObject,
} from '../admin-stream.payload';
import { RepeatCampaign } from '../entities';
import { MarketingConsentService } from '../marketing-consent.service';
import {
  countedSms,
  MARKETING_SMS_MONTHLY_MAX,
  monthlyWindowStart,
  segmentPhones,
} from './repeat-campaign.sql';
import { repeatLinksConfigured } from './repeat-offer.token';

/** Bitta kampaniya qabul qiluvchilari chegarasi [taklif]; oshsa — 400, segmentni toraytiring. */
export const REPEAT_CAMPAIGN_MAX_RECIPIENTS = 50_000;

/**
 * BE-109 (SAYT-4): takroriy xarid kampaniyasi — admin tomoni. Roziligi bor-yo‘qligi faqat BE-108 filtridan
 * (`MarketingConsentService.recipients`) olinadi. Yuborish o‘chiq bo‘lsa ham kampaniya yaratiladi va segment soni
 * ko‘rinadi, lekin boshlab bo‘lmaydi. SMS larni `RepeatCampaignSender` yuboradi.
 */
@Injectable()
export class RepeatCampaignService {
  /** Joriy vaqt (testda almashtiriladi). */
  clock: () => Date = () => new Date();

  constructor(
    private readonly db: DataSource,
    private readonly consents: MarketingConsentService,
    private readonly config: ConfigService,
    @Inject(RmqClient.CATALOG) private readonly catalog: ClientProxy,
  ) {}

  /** Yuborish yoqilgan va ikkala havola (shaxsiy, obunadan chiqish) sozlangan. */
  sendingEnabled(): boolean {
    return (
      customerMarketingSmsEnabled(this.config) &&
      repeatLinksConfigured(this.config)
    );
  }

  async preview(input: unknown): Promise<RepeatCampaignPreviewResultDto> {
    const dto = validDto(RepeatCampaignPreviewDto, input);
    const segment = this.segment(dto.segment);
    const { customers, granted } = await this.audience(segment);
    const now = this.clock();
    const [{ limited }] = (await this.db.query(
      `SELECT count(*)::int AS limited FROM lead.marketing_consent c
        WHERE c.phone_e164 = ANY($1::varchar[])
          AND (SELECT count(*) FROM lead.repeat_campaign_recipient r
                WHERE r.consent_id = c.id AND ${countedSms('r', '$2')}) >= $3`,
      [granted, monthlyWindowStart(now), MARKETING_SMS_MONTHLY_MAX],
    )) as Array<{ limited: number }>;
    return {
      customers,
      noConsent: customers - granted.length,
      limitReached: limited,
      willReceive: granted.length - limited,
      sendingEnabled: this.sendingEnabled(),
      deferredUntil: smsQuietUntil(now)?.toISOString() ?? null,
    };
  }

  async create(input: {
    dto?: unknown;
    actorId?: unknown;
  }): Promise<RepeatCampaignDto> {
    const dto = validDto(CreateRepeatCampaignDto, input?.dto);
    const actorId = optionalBigintId(input?.actorId, 'actorId') ?? null;
    const segment = this.segment(dto.segment);
    await this.categoryProducts(segment.categoryId); // yo‘q kategoriya — 404
    const saved = await this.db.getRepository(RepeatCampaign).save({
      name: dto.name,
      text: dto.text,
      categoryId: segment.categoryId ?? null,
      purchasedFrom: segment.purchasedFrom ?? null,
      purchasedTo: segment.purchasedTo ?? null,
      linkTtlDays: dto.linkTtlDays ?? REPEAT_CAMPAIGN_LINK_DAYS,
      createdBy: actorId,
    });
    return this.get({ id: saved.id });
  }

  async list(input: unknown): Promise<RepeatCampaignsPageDto> {
    const query = payloadObject(input, 'query');
    const page = pageOf(query.page);
    const limit = limitOf(query.limit);
    const [rows, total] = await this.db
      .getRepository(RepeatCampaign)
      .findAndCount({
        order: { id: 'DESC' },
        skip: (page - 1) * limit,
        take: limit,
      });
    return {
      items: await this.view(rows),
      total,
      page,
      limit,
      sendingEnabled: this.sendingEnabled(),
    };
  }

  async get(input: { id?: unknown }): Promise<RepeatCampaignDto> {
    return (await this.view([await this.byId(input?.id)]))[0];
  }

  /**
   * Boshlash: segment shu paytda muzlatiladi — roziligi bor mijozlar qabul qiluvchilarga yoziladi (roziliksizlar faqat
   * son), holat bilan bitta tranzaksiyada. Ikki marta bosilsa ikkinchisi 409.
   */
  async start(input: {
    id?: unknown;
    actorId?: unknown;
  }): Promise<RepeatCampaignDto> {
    const campaign = await this.byId(input?.id);
    const actorId = optionalBigintId(input?.actorId, 'actorId') ?? null;
    if (campaign.status !== RepeatCampaignStatus.DRAFT) throw wrongStatus();
    if (!this.sendingEnabled())
      throw new BusinessException(
        'Reklama SMS yuborish hozir o‘chiq — kampaniyani boshlab bo‘lmaydi',
        ErrorCode.REPEAT_CAMPAIGN_SENDING_DISABLED,
        HttpStatus.CONFLICT,
      );
    const { customers, granted } = await this.audience(segmentOf(campaign));
    if (granted.length > REPEAT_CAMPAIGN_MAX_RECIPIENTS)
      throw new BadRequestException({
        message: [
          `Segmentda ${granted.length} mijoz — ko‘pi bilan ${REPEAT_CAMPAIGN_MAX_RECIPIENTS}, segmentni toraytiring`,
        ],
      });
    await this.db.transaction(async (manager) => {
      await this.changeStatus(
        manager,
        campaign.id,
        [RepeatCampaignStatus.DRAFT],
        `status = 'SENDING', started_at = $3, started_by = $4, customers_count = $5, no_consent_count = $6`,
        [this.clock(), actorId, customers, customers - granted.length],
      );
      await manager.query(
        `INSERT INTO lead.repeat_campaign_recipient (campaign_id, consent_id)
         SELECT $1, c.id FROM lead.marketing_consent c WHERE c.phone_e164 = ANY($2::varchar[]) ORDER BY c.id`,
        [campaign.id, granted],
      );
    });
    return this.get({ id: campaign.id });
  }

  /** To‘xtatish: navbatdagilarga SMS ketmaydi; allaqachon berilgan SMS lar qaytarilmaydi. */
  async cancel(input: { id?: unknown }): Promise<RepeatCampaignDto> {
    const { id } = await this.byId(input?.id);
    await this.db.transaction(async (manager) => {
      await this.changeStatus(
        manager,
        id,
        [RepeatCampaignStatus.DRAFT, RepeatCampaignStatus.SENDING],
        `status = 'CANCELLED', finished_at = $3`,
        [this.clock()],
      );
      await manager.query(
        `UPDATE lead.repeat_campaign_recipient SET status = 'SKIPPED', skip_reason = 'CANCELLED'
          WHERE campaign_id = $1 AND status = 'PENDING'`,
        [id],
      );
    });
    return this.get({ id });
  }

  /** Holat faqat kutilganidan o‘zgaradi (bir vaqtdagi ikkinchi so‘rov — 409). */
  private async changeStatus(
    manager: EntityManager,
    id: string,
    from: RepeatCampaignStatus[],
    set: string,
    params: unknown[],
  ): Promise<void> {
    const rows = returningRows(
      await manager.query(
        `UPDATE lead.repeat_campaign SET ${set} WHERE id = $1 AND status = ANY($2::varchar[]) RETURNING id`,
        [id, from, ...params],
      ),
    );
    if (!rows.length) throw wrongStatus();
  }

  /** Segment: jami mijoz va ulardan roziligi borlari (BE-108 filtri, bo‘lak-bo‘lak). */
  private async audience(
    segment: RepeatCampaignSegmentDto,
  ): Promise<{ customers: number; granted: string[] }> {
    const phones = await segmentPhones(this.db, {
      productIds: await this.categoryProducts(segment.categoryId),
      purchasedFrom: segment.purchasedFrom ?? null,
      purchasedTo: segment.purchasedTo ?? null,
    });
    const granted: string[] = [];
    for (let i = 0; i < phones.length; i += MARKETING_RECIPIENTS_MAX) {
      const { recipients } = await this.consents.recipients({
        phones: phones.slice(i, i + MARKETING_RECIPIENTS_MAX),
      });
      for (const { phone } of recipients) granted.push(phone);
    }
    return { customers: phones.length, granted };
  }

  /** Kategoriya (ichkilari bilan) mahsulotlari, sotuvdan o‘chirilgani ham; kategoriya yo‘q — 404 (catalog). */
  private async categoryProducts(
    categoryId: string | undefined,
  ): Promise<string[] | null> {
    if (!categoryId) return null;
    const { productIds } = await sendRpc<{ productIds: string[] }>(
      this.catalog,
      { cmd: SELLER_SEGMENT_RPC.CATEGORY_PRODUCTS },
      { categoryId, includeDeleted: true },
    );
    return productIds;
  }

  private segment(
    segment: RepeatCampaignSegmentDto | undefined,
  ): RepeatCampaignSegmentDto {
    const { purchasedFrom, purchasedTo } = segment ?? {};
    if (purchasedFrom && purchasedTo && purchasedFrom > purchasedTo)
      throw new BadRequestException({
        message: ['purchasedFrom purchasedTo dan keyin bo‘lmasin'],
      });
    return segment ?? {};
  }

  private async byId(raw: unknown): Promise<RepeatCampaign> {
    const campaign = await this.db
      .getRepository(RepeatCampaign)
      .findOneBy({ id: bigintId(raw, 'id') });
    if (!campaign) throw new NotFoundException('Kampaniya topilmadi');
    return campaign;
  }

  private async view(rows: RepeatCampaign[]): Promise<RepeatCampaignDto[]> {
    const results = await this.results(rows);
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      channel: row.channel,
      status: row.status,
      segment: segmentOf(row),
      text: row.text,
      linkTtlDays: row.linkTtlDays,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      startedAt: row.startedAt?.toISOString() ?? null,
      finishedAt: row.finishedAt?.toISOString() ?? null,
      results: row.startedAt ? results.get(row.id)! : null,
    }));
  }

  /** Natija sonlari (qabul mezoni 2). Dublikatga qo‘shilgan takror ariza — asosiy lid bilan bitta buyurtma. */
  private async results(
    rows: RepeatCampaign[],
  ): Promise<Map<string, RepeatCampaignResultsDto>> {
    const ids = rows.filter((row) => row.startedAt).map((row) => row.id);
    if (!ids.length) return new Map();
    const [counts, orders] = (await Promise.all([
      this.db.query(
        `SELECT campaign_id::text AS id,
                count(*) FILTER (WHERE skip_reason = 'NO_CONSENT')::int AS "noConsent",
                count(*) FILTER (WHERE skip_reason = 'MONTHLY_LIMIT')::int AS "limitReached",
                count(*) FILTER (WHERE status IN ('PENDING', 'QUEUED'))::int AS pending,
                count(*) FILTER (WHERE status = 'SENT')::int AS sent,
                count(*) FILTER (WHERE status = 'FAILED' OR skip_reason = 'NOT_SENT')::int AS failed,
                count(*) FILTER (WHERE skip_reason = 'CANCELLED')::int AS cancelled,
                count(opened_at)::int AS opened
           FROM lead.repeat_campaign_recipient WHERE campaign_id = ANY($1::bigint[]) GROUP BY campaign_id`,
        [ids],
      ),
      this.db.query(
        `SELECT r.campaign_id::text AS id, count(DISTINCT COALESCE(l.merged_into_id, l.id))::int AS orders
           FROM lead.repeat_campaign_order o
           JOIN lead.repeat_campaign_recipient r ON r.id = o.recipient_id
           JOIN lead.lead l ON l.id = o.lead_id
          WHERE r.campaign_id = ANY($1::bigint[]) GROUP BY r.campaign_id`,
        [ids],
      ),
    ])) as [
      Array<
        { id: string } & Omit<RepeatCampaignResultsDto, 'customers' | 'orders'>
      >,
      Array<{ id: string; orders: number }>,
    ];
    const byId = new Map(counts.map(({ id, ...count }) => [id, count]));
    const ordersOf = new Map(orders.map((row) => [row.id, row.orders]));
    return new Map(
      rows.map((row) => {
        const count = byId.get(row.id);
        return [
          row.id,
          {
            customers: row.customersCount,
            // boshlashda roziligi yo‘qlari + keyin obunadan chiqqanlari
            noConsent: row.noConsentCount + (count?.noConsent ?? 0),
            limitReached: count?.limitReached ?? 0,
            pending: count?.pending ?? 0,
            sent: count?.sent ?? 0,
            failed: count?.failed ?? 0,
            cancelled: count?.cancelled ?? 0,
            opened: count?.opened ?? 0,
            orders: ordersOf.get(row.id) ?? 0,
          },
        ];
      }),
    );
  }
}

const segmentOf = (row: RepeatCampaign): RepeatCampaignSegmentDto => ({
  ...(row.categoryId ? { categoryId: row.categoryId } : {}),
  ...(row.purchasedFrom ? { purchasedFrom: row.purchasedFrom } : {}),
  ...(row.purchasedTo ? { purchasedTo: row.purchasedTo } : {}),
});

const wrongStatus = () =>
  new BusinessException(
    'Kampaniya holati bu amalga mos emas (allaqachon boshlangan yoki yakunlangan)',
    ErrorCode.REPEAT_CAMPAIGN_INVALID_STATUS,
    HttpStatus.CONFLICT,
  );

/** Mikroservisda ValidationPipe yo‘q — gateway DTO si shu yerda ham tekshiriladi (400). */
function validDto<T extends object>(type: new () => T, input: unknown): T {
  const dto = plainToInstance(type, payloadObject(input, 'payload'));
  const messages = (errors: ValidationError[]): string[] =>
    errors.flatMap((error) => [
      ...Object.values(error.constraints ?? {}),
      ...messages(error.children ?? []),
    ]);
  const errors = messages(validateSync(dto, { whitelist: true }));
  if (errors.length) throw new BadRequestException({ message: errors });
  return dto;
}
