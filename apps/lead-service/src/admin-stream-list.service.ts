import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager, FindOptionsWhere } from 'typeorm';
import {
  AdminStreamDto,
  AdminStreamsPageDto,
  AdminStreamStopInfoDto,
  AdminStreamStopSource,
  AffiliateStreamStatus,
  CatalogOfferSnapshot,
  FraudActionType,
} from '@app/common';
import { bigintId, listQuery } from './admin-stream.payload';
import { CatalogOfferClient } from './catalog-offer.client';
import { Stream } from './entities';
import { effectiveSalePrice } from './offer-math';
import { StreamService } from './stream.service';
import { UserNamesClient } from './user-names.client';

/**
 * Katalogdan nom va narx chegarasi uchun kutish: to‘xtatish/qayta ochish javobi tranzaksiyadan keyin quriladi, gateway
 * esa 10 s kutadi — sekin katalog bajarilgan amalni 504 ga aylantirmasin (nom null, narx — saqlangani).
 */
const CATALOG_TIMEOUT_MS = 2_000;

/** Firibgarlik qarori bilan to‘xtatilgan sahifaning oxirgi STOP_STREAM chorasi (hodisa bo‘yicha qaror). */
export interface FraudStop {
  incidentId: string;
  by: string | null;
  reason: string;
}

/** To‘xtatish ma’lumoti ism qo‘shilmasdan (audit `before` va dalil uchun ham). */
export type RawStop = Omit<AdminStreamStopInfoDto, 'byName'>;

/** To‘xtatish manbai: admin belgisi > firibgarlik qarori > sotuvchi bloki; faol sahifada — null. */
export function stopOf(
  stream: Pick<
    Stream,
    | 'status'
    | 'adminStoppedAt'
    | 'adminStoppedBy'
    | 'adminStopReason'
    | 'fraudStoppedAt'
  >,
  fraud: FraudStop | undefined,
): RawStop | null {
  if (stream.status === AffiliateStreamStatus.ACTIVE) return null;
  if (stream.adminStoppedAt)
    return {
      source: AdminStreamStopSource.ADMIN,
      at: stream.adminStoppedAt,
      by: stream.adminStoppedBy === null ? null : String(stream.adminStoppedBy),
      reason: stream.adminStopReason,
    };
  if (stream.fraudStoppedAt)
    return {
      source: AdminStreamStopSource.FRAUD,
      at: stream.fraudStoppedAt,
      by: fraud?.by ?? null,
      reason: fraud?.reason ?? null,
    };
  return {
    source: AdminStreamStopSource.SELLER_BLOCKED,
    at: null,
    by: null,
    reason: null,
  };
}

/**
 * BE-55: admin «Sotuvchi sahifalari» — ro‘yxat (sotuvchi, mahsulot, holat, kod) va bitta sahifa. Kliklar va lidlar —
 * sotuvchi ro‘yxati bilan bir xil sanoq; narx — sahifadagi amaldagi narx. Ism va mahsulot nomi ko‘rinish ma’lumoti:
 * identity yoki katalog javob bermasa null (ro‘yxat yiqilmaydi). N+1 yo‘q — har ma’lumot bitta so‘rovda.
 */
@Injectable()
export class AdminStreamListService {
  private readonly logger = new Logger(AdminStreamListService.name);

  constructor(
    private readonly db: DataSource,
    private readonly streams: StreamService,
    private readonly catalog: CatalogOfferClient,
    private readonly names: UserNamesClient,
  ) {}

  async list(input: unknown): Promise<AdminStreamsPageDto> {
    const q = listQuery(input);
    const where: FindOptionsWhere<Stream> = { isDeleted: false };
    if (q.affiliateId) where.affiliateId = q.affiliateId;
    if (q.productId) where.productId = q.productId;
    if (q.status) where.status = q.status;
    if (q.code) where.code = q.code;
    const [rows, total] = await this.db.getRepository(Stream).findAndCount({
      where,
      order: { id: 'DESC' },
      skip: (q.page - 1) * q.limit,
      take: q.limit,
    });
    return {
      items: (await this.build(rows)).items,
      total,
      page: q.page,
      limit: q.limit,
      totalPages: Math.ceil(total / q.limit),
    };
  }

  async get(id: unknown): Promise<AdminStreamDto> {
    const streamId = bigintId(id, 'id');
    const stream = await this.db
      .getRepository(Stream)
      .findOne({ where: { id: streamId, isDeleted: false } });
    if (!stream) throw new NotFoundException('Sahifa topilmadi');
    return (await this.build([stream])).items[0];
  }

  /** O‘zgarishdan keyingi sahifa va undan oldingi to‘xtatish ma’lumoti (ismlar bitta so‘rovda). */
  async change(
    after: Stream,
    before: Stream,
    fraudBefore: FraudStop | undefined,
  ): Promise<{ stream: AdminStreamDto; stop: AdminStreamStopInfoDto | null }> {
    const { items, extra } = await this.build(
      [after],
      stopOf(before, fraudBefore),
    );
    return { stream: items[0], stop: extra };
  }

  /** Sahifalarning oxirgi firibgarlik STOP_STREAM qarori (hodisasiz admin choralari hisobga olinmaydi). */
  async fraudStops(
    m: EntityManager,
    streamIds: string[],
  ): Promise<Map<string, FraudStop>> {
    if (!streamIds.length) return new Map();
    const rows = (await m.query(
      `SELECT DISTINCT ON (a.target_id) a.target_id AS "streamId", a.incident_id::text AS "incidentId",
              a.actor_id::text AS "by", a.reason
         FROM lead.fraud_action a
        WHERE a.target_type = 'STREAM' AND a.target_id = ANY($1::text[]) AND a.action = $2
          AND a.incident_id IS NOT NULL
        ORDER BY a.target_id, a.id DESC`,
      [streamIds.map(String), FraudActionType.STOP_STREAM],
    )) as Array<FraudStop & { streamId: string }>;
    return new Map(
      rows.map((r) => [
        String(r.streamId),
        { incidentId: r.incidentId, by: r.by, reason: r.reason },
      ]),
    );
  }

  private async build(
    rows: Stream[],
    extraStop: RawStop | null = null,
  ): Promise<{
    items: AdminStreamDto[];
    extra: AdminStreamStopInfoDto | null;
  }> {
    const fraudIds = rows
      .filter(
        (r) =>
          r.status !== AffiliateStreamStatus.ACTIVE &&
          !r.adminStoppedAt &&
          r.fraudStoppedAt,
      )
      .map((r) => r.id);
    const [offers, counts, fraud] = await Promise.all([
      this.offers(rows),
      this.streams.counts(rows.map((r) => r.id)),
      this.fraudStops(this.db.manager, fraudIds),
    ]);
    const stops = rows.map((r) => stopOf(r, fraud.get(String(r.id))));
    const names = await this.names.lookup([
      ...rows.map((r) => r.affiliateId),
      ...stops.map((s) => s?.by),
      extraStop?.by,
    ]);
    const nameOf = (id: string | null | undefined) =>
      id ? (names.get(String(id))?.name ?? null) : null;
    const withName = (s: RawStop | null): AdminStreamStopInfoDto | null =>
      s && { ...s, byName: nameOf(s.by) };
    const items = rows.map((r, i): AdminStreamDto => {
      const offer = offers.get(String(r.productId)) ?? null;
      return {
        id: String(r.id),
        code: r.code,
        link: this.streams.link(r.code),
        affiliateId: String(r.affiliateId),
        affiliateName: nameOf(r.affiliateId),
        productId: String(r.productId),
        productName: offer?.name ?? null,
        template: r.template,
        salePrice: effectiveSalePrice(Number(r.salePrice), offer),
        status: r.status,
        stop: withName(stops[i]),
        clicks: counts[i]?.clicks ?? 0,
        leads: counts[i]?.leads ?? 0,
        createdAt: r.createdAt,
      };
    });
    return { items, extra: withName(extraStop) };
  }

  /** Mahsulot nomi va narx chegaralari — katalog javob bermasa bo‘sh (nom null, narx — saqlangani). */
  private async offers(
    rows: Stream[],
  ): Promise<Map<string, CatalogOfferSnapshot>> {
    const productIds = [...new Set(rows.map((r) => String(r.productId)))];
    if (!productIds.length) return new Map();
    try {
      let timer: NodeJS.Timeout | undefined;
      const offers = await Promise.race([
        this.catalog.list({ productIds }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(`katalog ${CATALOG_TIMEOUT_MS} ms da javob bermadi`),
              ),
            CATALOG_TIMEOUT_MS,
          );
        }),
      ]).finally(() => clearTimeout(timer));
      return new Map(offers.map((o) => [String(o.productId), o]));
    } catch (err) {
      this.logger.warn(`Offerlar olinmadi: ${(err as Error)?.message}`);
      return new Map();
    }
  }
}
