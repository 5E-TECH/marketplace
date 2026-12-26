import { Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  AFFILIATE_MEASURES_LIMITS,
  AFFILIATE_VISIBLE_MEASURES,
  AffiliateHeldFeesDto,
  AffiliateMeasuresOverviewDto,
  AffiliateMeasuresPageDto,
  AffiliateQualityDto,
  AffiliateStreamQualityDto,
  AffiliateStreamStatus,
  AffiliateVisibleMeasure,
  FraudActionType,
  FraudRule,
  PlatformLeadMetricsRowDto,
} from '@app/common';
import { AdminSellerService, sellerQuality } from './admin-seller.service';
import {
  bigintId,
  limitOf,
  pageOf,
  payloadObject,
} from './admin-stream.payload';
import {
  affiliateRatingHistory,
  qualityRulesView,
} from './affiliate-quality-rating.service';
import { FraudRules } from './fraud-settings';
import { FraudSettingsService, fraudRulesAt } from './fraud-settings.service';

const DAY_MS = 24 * 60 * 60 * 1000;
/** `target_id` (matn) → bigint: raqam bo‘lmasa NULL (telefon va IP nishonlari) — so‘rov yiqilmaydi. */
const TARGET_BIGINT = (alias: string) =>
  `CASE WHEN ${alias}.target_id ~ '^[0-9]{1,18}$' THEN ${alias}.target_id::bigint END`;

const percent = (part: number, whole: number): number | null =>
  whole > 0 ? Math.round((part * 100) / whole) : null;

/**
 * BE-66 [taklif]: sotuvchining o‘z choralari — tarix, ushlangan haq va sahifalar sifati. Sotuvchi ID si gateway da
 * tokendan (`sub`) olinadi: har so‘rov `affiliate_id = $1` bilan, boshqa sotuvchi qatori qaytmaydi (TC8).
 * - Tarix — sotuvchiga ko‘rinadigan choralar (`AFFILIATE_VISIBLE_MEASURES`): dalil, admin va hodisa ID si yo‘q.
 * - Ushlangan haq — `FraudService.activeHolds` ta’rifi: lid bo‘yicha oxirgi HOLD_FEE, keyin shu lidda HOLD_FEE yoki
 *   RELEASE_FEE ham, sotuvchida BLOCK_AFFILIATE ham yo‘q; summa — lidning kutilgan haqi.
 * - Sifat — `FraudService.detectQuality` bilan bir xil ta’rif va davr: sotuvchi chegaraga qanchalik yaqinligini ko‘radi.
 *   BE-65: davr va chegaralar — amaldagi superadmin sozlamasi (`FraudSettingsService`).
 * - Joriy jazo — admin «Sotuvchilar» ro‘yxatidagi bilan bir xil (`AdminSellerService.sanctions`).
 */
@Injectable()
export class AffiliateMeasuresService {
  constructor(
    private readonly db: DataSource,
    private readonly sellers: AdminSellerService,
    // BE-65: sifat chegaralari va davri — superadmin sozlamasidan
    @Optional() private readonly fraudSettings?: FraudSettingsService,
  ) {}

  async history(input: unknown): Promise<AffiliateMeasuresPageDto> {
    const p = payloadObject(input, 'payload');
    const affiliateId = bigintId(p.affiliateId, 'affiliateId');
    const q = payloadObject(p.query, 'query');
    const page = pageOf(q.page);
    const limit = limitOf(q.limit);
    const actions = [...AFFILIATE_VISIBLE_MEASURES];
    const [{ total }] = (await this.db.query(
      `SELECT count(*)::int AS total FROM lead.fraud_action
        WHERE affiliate_id = $1 AND action = ANY($2::text[])`,
      [affiliateId, actions],
    )) as Array<{ total: number }>;
    const rows = (await this.db.query(
      `SELECT f.id::text AS id, f.action, f.target_type AS "targetType", f.target_id AS "targetId",
              f.reason, f.created_at AS "createdAt",
              COALESCE(s.id, ls.id)::text AS "streamId", COALESCE(s.code, ls.code) AS "streamCode"
         FROM lead.fraud_action f
         LEFT JOIN lead.stream s ON f.target_type = 'STREAM' AND s.id = ${TARGET_BIGINT('f')}
         LEFT JOIN lead.lead l ON f.target_type = 'LEAD' AND l.id = ${TARGET_BIGINT('f')}
         LEFT JOIN lead.stream ls ON ls.id = l.stream_id
        WHERE f.affiliate_id = $1 AND f.action = ANY($2::text[])
        ORDER BY f.id DESC
        LIMIT $3 OFFSET $4`,
      [affiliateId, actions, limit, (page - 1) * limit],
    )) as Array<{
      id: string;
      action: AffiliateVisibleMeasure;
      targetType: string;
      targetId: string;
      reason: string;
      createdAt: Date;
      streamId: string | null;
      streamCode: string | null;
    }>;
    return {
      items: rows.map((r) => ({
        id: r.id,
        action: r.action,
        streamId: r.streamId,
        streamCode: r.streamCode,
        leadId: r.targetType === 'LEAD' ? r.targetId : null,
        reason: r.reason,
        createdAt: r.createdAt,
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async overview(
    input: unknown,
    now = new Date(),
  ): Promise<AffiliateMeasuresOverviewDto> {
    const p = payloadObject(input, 'payload');
    const affiliateId = bigintId(p.affiliateId, 'affiliateId');
    const rules = await fraudRulesAt(this.fraudSettings, now);
    const [sanction, heldFees, streams] = await Promise.all([
      this.sanction(affiliateId, now),
      this.heldFees(affiliateId),
      this.streams(affiliateId, now, rules),
    ]);
    return { sanction, heldFees, streams, rules: rulesView(rules) };
  }

  /**
   * BE-65 `GET /affiliate/quality` [taklif]: sotuvchining hamma sahifalari bo‘yicha sifat — `detectQuality` ta’rifi
   * (natijasi bor lid, tekshiruvdagilar kirmaydi; yaroqli = lid − yaroqsiz − dublikat; tasdiq — yaroqlidan) va amaldagi
   * davr va chegaralar; ogohlantirishlar soni va oxirgi choralar (`history` bilan bir xil — dalil, admin, mijoz
   * ma’lumotisiz). Faqat o‘z ma’lumoti: har so‘rov `affiliate_id = $1` (TC4).
   */
  async quality(
    input: unknown,
    now = new Date(),
  ): Promise<AffiliateQualityDto> {
    const p = payloadObject(input, 'payload');
    const affiliateId = bigintId(p.affiliateId, 'affiliateId');
    const rules = await fraudRulesAt(this.fraudSettings, now);
    const from = new Date(now.getTime() - rules.qualityWindowDays * DAY_MS);
    const [[totals], [warnings], sanction, held, measures, ratingHistory] =
      await Promise.all([
        this.db.query(
          `SELECT count(*)::int AS leads,
                count(*) FILTER (WHERE l.status = 'INVALID')::int AS invalid,
                count(*) FILTER (WHERE l.status = 'MERGED')::int AS duplicate,
                count(*) FILTER (WHERE l.status = 'CONFIRMED')::int AS confirmed
           FROM lead.lead l
          WHERE l.affiliate_id = $1 AND l.stream_id IS NOT NULL AND l.is_deleted = false
            AND l.review_reason IS NULL AND l.created_at >= $2 AND l.created_at < $3
            AND (l.attempts > 0 OR l.status IN ('MERGED','INVALID','CONFIRMED','REJECTED','NO_CONTACT'))`,
          [affiliateId, from, now],
        ) as Promise<
          Array<{
            leads: number;
            invalid: number;
            duplicate: number;
            confirmed: number;
          }>
        >,
        this.db.query(
          `SELECT count(*)::int AS total, count(*) FILTER (WHERE created_at >= $3)::int AS "inPeriod",
                max(created_at) AS "lastAt"
           FROM lead.fraud_action WHERE affiliate_id = $1 AND action = $2`,
          [affiliateId, FraudActionType.WARN, from],
        ) as Promise<
          Array<{ total: number; inPeriod: number; lastAt: Date | null }>
        >,
        this.sanction(affiliateId, now),
        this.heldFees(affiliateId),
        this.history({
          affiliateId,
          query: { page: 1, limit: AFFILIATE_MEASURES_LIMITS.qualityMeasures },
        }),
        // BE-83: kunlik reyting tarixi — faqat o‘z qatorlari
        affiliateRatingHistory(
          this.db,
          affiliateId,
          AFFILIATE_MEASURES_LIMITS.ratingHistoryDays,
        ),
      ]);
    const valid = totals.leads - totals.invalid - totals.duplicate;
    return {
      from,
      to: now,
      rules: rulesView(rules),
      leads: totals.leads,
      validLeads: valid,
      confirmed: totals.confirmed,
      validRate: percent(valid, totals.leads),
      confirmRate: percent(totals.confirmed, valid),
      quality: sellerQuality(
        {
          leads: totals.leads,
          validLeads: valid,
          confirmed: totals.confirmed,
        } as PlatformLeadMetricsRowDto,
        rules,
      ),
      warnings: {
        total: warnings.total,
        inPeriod: warnings.inPeriod,
        lastAt: warnings.lastAt,
      },
      sanction,
      heldFees: { count: held.count, amount: held.amount },
      measures: measures.items,
      measuresTotal: measures.total,
      rating: ratingHistory[0] ?? null,
      ratingHistory,
    };
  }

  /** Joriy jazo — admin «Sotuvchilar» ro‘yxatidagi bilan bir xil. */
  private async sanction(
    affiliateId: string,
    now: Date,
  ): Promise<AffiliateMeasuresOverviewDto['sanction']> {
    const sanctions = await this.sellers.sanctions(
      { affiliateIds: [affiliateId] },
      now,
    );
    const sanction = sanctions.find((s) => s.affiliateId === affiliateId);
    return sanction ? { kind: sanction.kind, since: sanction.since } : null;
  }

  /** Faol ushlashlar (eskisi oldin): soni va summasi — hammasi, qatorlar — 50 tagacha. */
  private async heldFees(affiliateId: string): Promise<AffiliateHeldFeesDto> {
    const rows = (await this.db.query(
      `SELECT h.target_id AS "leadId", h.created_at AS since, h.reason,
              l.expected_commission::text AS amount, s.code AS "streamCode",
              count(*) OVER ()::int AS total,
              COALESCE(sum(l.expected_commission) OVER (), 0)::text AS "totalAmount"
         FROM lead.fraud_action h
         LEFT JOIN lead.lead l ON l.id = ${TARGET_BIGINT('h')}
         LEFT JOIN lead.stream s ON s.id = l.stream_id
        WHERE h.action = $2 AND h.target_type = 'LEAD' AND h.affiliate_id = $1
          AND NOT EXISTS (SELECT 1 FROM lead.fraud_action r
                           WHERE r.target_type = 'LEAD' AND r.target_id = h.target_id
                             AND r.action IN ($2, $3) AND r.id > h.id)
          AND NOT EXISTS (SELECT 1 FROM lead.fraud_action b
                           WHERE b.action = $4 AND b.affiliate_id = h.affiliate_id AND b.id > h.id)
        ORDER BY h.id
        LIMIT $5`,
      [
        affiliateId,
        FraudActionType.HOLD_FEE,
        FraudActionType.RELEASE_FEE,
        FraudActionType.BLOCK_AFFILIATE,
        AFFILIATE_MEASURES_LIMITS.heldLeads,
      ],
    )) as Array<{
      leadId: string;
      since: Date;
      reason: string;
      amount: string | null;
      streamCode: string | null;
      total: number;
      totalAmount: string;
    }>;
    return {
      count: rows[0]?.total ?? 0,
      amount: Number(rows[0]?.totalAmount ?? 0),
      items: rows.map((r) => ({
        leadId: r.leadId,
        streamCode: r.streamCode,
        amount: r.amount === null ? null : Number(r.amount),
        since: r.since,
        reason: r.reason,
      })),
    };
  }

  /**
   * Sahifalar sifati — `detectQuality` ta’rifi: davr 7 kun, lekin oxirgi yopilgan sifat hodisasidan keyin boshlanadi;
   * lid — natijasi bor (urinish bo‘lgan yoki yakuniy holatdagi), tekshiruvdagisi kirmaydi.
   */
  private async streams(
    affiliateId: string,
    now: Date,
    rules: FraudRules,
  ): Promise<AffiliateStreamQualityDto[]> {
    const windowStart = new Date(
      now.getTime() - rules.qualityWindowDays * DAY_MS,
    );
    const rows = (await this.db.query(
      `WITH last AS (
         SELECT stream_id, max(closed_at) AS at FROM lead.fraud_incident
          WHERE rule = $4 AND status <> 'OPEN' AND stream_id IS NOT NULL AND affiliate_id = $1
          GROUP BY stream_id
       ), warned AS (
         SELECT target_id, max(created_at) AS at FROM lead.fraud_action
          WHERE action = $5 AND target_type = 'STREAM' AND affiliate_id = $1
          GROUP BY target_id
       )
       SELECT s.id::text AS "streamId", s.code, s.product_id::text AS "productId", s.status,
              s.admin_stopped_at AS "adminStoppedAt", s.fraud_stopped_at AS "fraudStoppedAt",
              GREATEST($2::timestamptz, COALESCE(last.at, $2::timestamptz)) AS "from",
              warned.at AS "warnedAt",
              count(l.id)::int AS leads,
              count(l.id) FILTER (WHERE l.status = 'INVALID')::int AS invalid,
              count(l.id) FILTER (WHERE l.status = 'MERGED')::int AS duplicate,
              count(l.id) FILTER (WHERE l.status = 'CONFIRMED')::int AS confirmed
         FROM lead.stream s
         LEFT JOIN last ON last.stream_id = s.id
         LEFT JOIN warned ON warned.target_id = s.id::text
         LEFT JOIN lead.lead l ON l.stream_id = s.id AND l.is_deleted = false AND l.review_reason IS NULL
              AND l.created_at >= GREATEST($2::timestamptz, COALESCE(last.at, $2::timestamptz))
              AND l.created_at < $3
              AND (l.attempts > 0 OR l.status IN ('MERGED','INVALID','CONFIRMED','REJECTED','NO_CONTACT'))
        WHERE s.affiliate_id = $1 AND s.is_deleted = false
        GROUP BY s.id, last.at, warned.at
        ORDER BY s.id DESC
        LIMIT $6`,
      [
        affiliateId,
        windowStart,
        now,
        FraudRule.QUALITY,
        FraudActionType.WARN,
        AFFILIATE_MEASURES_LIMITS.streams,
      ],
    )) as Array<{
      streamId: string;
      code: string;
      productId: string;
      status: AffiliateStreamStatus;
      adminStoppedAt: Date | null;
      fraudStoppedAt: Date | null;
      from: Date;
      warnedAt: Date | null;
      leads: number;
      invalid: number;
      duplicate: number;
      confirmed: number;
    }>;
    return rows.map((r) => {
      const valid = r.leads - r.invalid - r.duplicate;
      const stopped = r.status === AffiliateStreamStatus.STOPPED;
      return {
        streamId: r.streamId,
        code: r.code,
        productId: r.productId,
        status: r.status,
        stoppedBy: !stopped
          ? null
          : r.adminStoppedAt
            ? 'ADMIN'
            : r.fraudStoppedAt
              ? 'FRAUD'
              : null,
        from: new Date(r.from),
        leads: r.leads,
        validLeads: valid,
        confirmed: r.confirmed,
        validRate: percent(valid, r.leads),
        confirmRate: percent(r.confirmed, valid),
        quality: sellerQuality(
          {
            leads: r.leads,
            validLeads: valid,
            confirmed: r.confirmed,
          } as PlatformLeadMetricsRowDto,
          rules,
        ),
        warnedAt: r.warnedAt,
      };
    });
  }
}

/** BE-83: bitta ko‘rinish (`salePercent` bilan) — kunlik reyting bilan bir xil. */
const rulesView = qualityRulesView;
