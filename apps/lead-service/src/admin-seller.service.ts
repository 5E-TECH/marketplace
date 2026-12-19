import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  ADMIN_SELLER_RPC_LIMITS,
  ADMIN_SELLER_WARNING_DAYS,
  AdminSellerQuality,
  AdminSellerSanctionKind,
  AffiliateStreamStatus,
  FraudActionType,
  PlatformLeadMetricsRowDto,
  PlatformMetricsGroupBy,
  SellerSanctionRow,
  SellerSummaryRow,
} from '@app/common';
import { payloadObject } from './admin-stream.payload';
import { DEFAULT_FRAUD_RULES, FraudRules } from './fraud-settings';
import { FraudSettingsService, fraudRulesAt } from './fraud-settings.service';
import { idFilter } from './platform-stats.filters';
import { empty, row } from './platform-stats.rows';
import { PlatformStatsService } from './platform-stats.service';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Sifat chegaralari (`FraudRules` qismi). */
export type QualityThresholds = Pick<
  FraudRules,
  'qualityMinLeads' | 'qualityMinValidPercent' | 'qualityMinConfirmPercent'
>;

/**
 * Sifat (TZ 7, firibgarlik qoidalari bilan bir xil chegaralar): kam lidda baholanmaydi, aks holda past yoki yaxshi.
 * Yaxlitlanmagan sonlardan (FraudService.detectQuality kabi): 59,5% yaroqli yoki 24,5% tasdiq — past. BE-65:
 * chegaralar — amaldagi sozlama (`rules`), berilmasa kod sukuti.
 */
export function sellerQuality(
  stats: PlatformLeadMetricsRowDto,
  rules: QualityThresholds = DEFAULT_FRAUD_RULES,
): AdminSellerQuality {
  const leads = stats.leads ?? 0;
  const valid = stats.validLeads ?? 0;
  if (leads < rules.qualityMinLeads) return AdminSellerQuality.NOT_RATED;
  if (
    valid * 100 < rules.qualityMinValidPercent * leads ||
    valid === 0 ||
    stats.confirmed * 100 < rules.qualityMinConfirmPercent * valid
  )
    return AdminSellerQuality.LOW;
  return AdminSellerQuality.OK;
}

/**
 * BE-55: admin «Sotuvchilar» ro‘yxati uchun lid-servis qismi — jazolar (firibgarlik markazi choralaridan) va davr
 * ko‘rsatkichlari. Holat lug‘ati ACTIVE / WARNING / HOLD / BLOCKED; BLOCKED ni gateway identity dan hal qiladi.
 * Ko‘rsatkichlar — BE-46 `platform` ning sotuvchi qatori (bir xil ta’riflar, BE-28 bilan teng).
 */
@Injectable()
export class AdminSellerService {
  constructor(
    private readonly db: DataSource,
    private readonly stats: PlatformStatsService,
    // BE-65: sifat chegaralari superadmin sozlamasidan
    @Optional() private readonly fraudSettings?: FraudSettingsService,
  ) {}

  /** Jazolangan sotuvchilar: berilmasa — hammasi, [] — hech kim; `kind` — faqat shu tur. */
  async sanctions(
    input: unknown,
    now = new Date(),
  ): Promise<SellerSanctionRow[]> {
    const p = payloadObject(input, 'payload');
    const ids = idFilter(
      p.affiliateIds,
      'affiliateIds',
      ADMIN_SELLER_RPC_LIMITS.filterIds,
    );
    const kind = p.kind ?? undefined;
    if (
      kind !== undefined &&
      !Object.values(AdminSellerSanctionKind).includes(
        kind as AdminSellerSanctionKind,
      )
    )
      throw new BadRequestException({ message: ['kind WARNING yoki HOLD'] });
    if (ids?.length === 0) return [];
    const rows = await this.sanctionRows(ids ?? null, now);
    return kind ? rows.filter((r) => r.kind === kind) : rows;
  }

  /** Sahifadagi sotuvchilar (1..100) — kiritma tartibida, faoliyati yo‘q sotuvchiga ham qator. */
  async summary(input: unknown, now = new Date()): Promise<SellerSummaryRow[]> {
    const p = payloadObject(input, 'payload');
    const ids = idFilter(
      p.affiliateIds ?? null,
      'affiliateIds',
      ADMIN_SELLER_RPC_LIMITS.batch,
      1,
    )!;
    // Davr tekshiruvi `platform` da (boshqa so‘rovlardan oldin)
    const metrics = await this.stats.platform({
      from: p.from as string,
      to: p.to as string,
      groupBy: PlatformMetricsGroupBy.AFFILIATE,
      affiliateIds: ids,
      income: 'skip',
    });
    const [streams, sanctions, blocks] = await Promise.all([
      this.streamCounts(ids),
      this.sanctionRows(ids, now),
      this.fraudBlocks(ids),
    ]);
    const statsBy = new Map(metrics.rows.map((r) => [r.key, r]));
    const sanctionBy = new Map(sanctions.map((s) => [s.affiliateId, s]));
    const rules = await fraudRulesAt(this.fraudSettings, now);
    return ids.map((id) => {
      const stats = statsBy.get(id) ?? row(id, empty(), false, false);
      const sanction = sanctionBy.get(id);
      return {
        affiliateId: id,
        streams: streams.get(id)?.streams ?? 0,
        stoppedStreams: streams.get(id)?.stopped ?? 0,
        sanction: sanction
          ? { kind: sanction.kind, since: sanction.since }
          : null,
        fraudBlock: blocks.get(id) ?? null,
        stats,
        quality: sellerQuality(stats, rules),
      };
    });
  }

  /**
   * Bitta sotuvchiga bitta jazo. HOLD — kamida bitta faol ushlash (`FraudService.activeHolds` ning to‘plam shakli:
   * lid bo‘yicha oxirgi HOLD_FEE, undan keyin shu lidda HOLD_FEE/RELEASE_FEE ham, sotuvchida BLOCK_AFFILIATE ham yo‘q),
   * qachondan — eng eski faol ushlash. Aks holda oxirgi WARN 30 kun ichida bo‘lsa — WARNING, qachondan — o‘sha WARN.
   */
  private async sanctionRows(
    ids: string[] | null,
    now: Date,
  ): Promise<SellerSanctionRow[]> {
    const rows = (await this.db.query(
      `WITH holds AS (
         SELECT h.affiliate_id, min(h.created_at) AS since
           FROM lead.fraud_action h
          WHERE h.action = $3 AND h.target_type = 'LEAD' AND h.affiliate_id IS NOT NULL
            AND ($1::bigint[] IS NULL OR h.affiliate_id = ANY($1::bigint[]))
            AND NOT EXISTS (SELECT 1 FROM lead.fraud_action r
                             WHERE r.target_type = 'LEAD' AND r.target_id = h.target_id
                               AND r.action IN ($3, $4) AND r.id > h.id)
            AND NOT EXISTS (SELECT 1 FROM lead.fraud_action b
                             WHERE b.action = $5 AND b.affiliate_id = h.affiliate_id AND b.id > h.id)
          GROUP BY h.affiliate_id
       ), warns AS (
         SELECT affiliate_id, max(created_at) AS since
           FROM lead.fraud_action
          WHERE action = $6 AND affiliate_id IS NOT NULL AND created_at >= $2
            AND ($1::bigint[] IS NULL OR affiliate_id = ANY($1::bigint[]))
          GROUP BY affiliate_id
       )
       SELECT COALESCE(h.affiliate_id, w.affiliate_id)::text AS "affiliateId",
              (h.affiliate_id IS NOT NULL) AS hold, COALESCE(h.since, w.since) AS since
         FROM holds h FULL JOIN warns w ON w.affiliate_id = h.affiliate_id
        ORDER BY COALESCE(h.affiliate_id, w.affiliate_id)`,
      [
        ids,
        new Date(now.getTime() - ADMIN_SELLER_WARNING_DAYS * DAY_MS),
        FraudActionType.HOLD_FEE,
        FraudActionType.RELEASE_FEE,
        FraudActionType.BLOCK_AFFILIATE,
        FraudActionType.WARN,
      ],
    )) as Array<{ affiliateId: string; hold: boolean; since: Date }>;
    return rows.map((r) => ({
      affiliateId: r.affiliateId,
      kind: r.hold
        ? AdminSellerSanctionKind.HOLD
        : AdminSellerSanctionKind.WARNING,
      since: new Date(r.since).toISOString(),
    }));
  }

  /** Sahifalar (o‘chirilmagan) va shundan to‘xtatilganlari. */
  private async streamCounts(
    ids: string[],
  ): Promise<Map<string, { streams: number; stopped: number }>> {
    const rows = (await this.db.query(
      `SELECT affiliate_id::text AS id, count(*)::int AS streams,
              count(*) FILTER (WHERE status = $2)::int AS stopped
         FROM lead.stream
        WHERE is_deleted = false AND affiliate_id = ANY($1::bigint[])
        GROUP BY affiliate_id`,
      [ids, AffiliateStreamStatus.STOPPED],
    )) as Array<{ id: string; streams: number; stopped: number }>;
    return new Map(rows.map((r) => [r.id, r]));
  }

  /** Oxirgi BLOCK_AFFILIATE chorasi (firibgarlik qarori): kim, qachon, sabab. */
  private async fraudBlocks(
    ids: string[],
  ): Promise<Map<string, NonNullable<SellerSummaryRow['fraudBlock']>>> {
    const rows = (await this.db.query(
      `SELECT DISTINCT ON (f.affiliate_id) f.affiliate_id::text AS "affiliateId", f.created_at AS at,
              f.actor_id::text AS by, f.reason
         FROM lead.fraud_action f
        WHERE f.action = $2 AND f.affiliate_id = ANY($1::bigint[])
        ORDER BY f.affiliate_id, f.id DESC`,
      [ids, FraudActionType.BLOCK_AFFILIATE],
    )) as Array<{
      affiliateId: string;
      at: Date;
      by: string | null;
      reason: string;
    }>;
    return new Map(
      rows.map((r) => [
        r.affiliateId,
        { at: new Date(r.at).toISOString(), by: r.by, reason: r.reason },
      ]),
    );
  }
}
