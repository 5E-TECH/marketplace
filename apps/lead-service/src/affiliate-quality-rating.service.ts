import { Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  AdminSellerQuality,
  AffiliateQualityDayDto,
  AffiliateQualityLowReason,
  AffiliateQualityRulesDto,
  FraudActionType,
  FraudRule,
  PlatformLeadMetricsRowDto,
  tashkentDate,
} from '@app/common';
import { sellerQuality } from './admin-seller.service';
import { FraudRules } from './fraud-settings';
import { FraudSettingsService, fraudRulesAt } from './fraud-settings.service';
import { FraudService } from './fraud.service';
import { tashkentDayStart } from './lead-schedule';

/** Yetakchi qulfi nomi (BE-03). */
export const AFFILIATE_QUALITY_JOB = 'lead-affiliate-quality-daily';
const HOUR_MS = 60 * 60 * 1000;

const percent = (part: number, whole: number): number | null =>
  whole > 0 ? Math.round((part * 100) / whole) : null;

/** Reyting hisobi uchun sotuvchining davr ko‘rsatkichlari. */
export interface AffiliateQualityCounts {
  leads: number;
  validLeads: number;
  confirmed: number;
  delivered: number;
  refused: number;
}

/**
 * BE-83 reytingi: yaroqli va tasdiq — `sellerQuality` (BE-35/BE-65 chegaralari, yaxlitlanmagan sonlardan, kamida
 * `qualityMinLeads` lid, aks holda NOT_RATED — «hisoblanmagan»). Sotilish % chegarasi faqat superadmin kiritgan bo‘lsa
 * (`qualityMinSalePercent` > 0) va davrda yetkazilgan yoki rad bo‘lsa ishlaydi.
 */
export function affiliateRating(
  c: AffiliateQualityCounts,
  rules: FraudRules,
): { quality: AdminSellerQuality; lowReasons: AffiliateQualityLowReason[] } {
  const base = sellerQuality(
    {
      leads: c.leads,
      validLeads: c.validLeads,
      confirmed: c.confirmed,
    } as PlatformLeadMetricsRowDto,
    rules,
  );
  if (base === AdminSellerQuality.NOT_RATED)
    return { quality: base, lowReasons: [] };
  const reasons: AffiliateQualityLowReason[] = [];
  if (c.validLeads * 100 < rules.qualityMinValidPercent * c.leads)
    reasons.push(AffiliateQualityLowReason.VALID);
  if (
    c.validLeads === 0 ||
    c.confirmed * 100 < rules.qualityMinConfirmPercent * c.validLeads
  )
    reasons.push(AffiliateQualityLowReason.CONFIRM);
  const outcomes = c.delivered + c.refused;
  if (
    rules.qualityMinSalePercent > 0 &&
    outcomes > 0 &&
    c.delivered * 100 < rules.qualityMinSalePercent * outcomes
  )
    reasons.push(AffiliateQualityLowReason.SALE);
  return {
    quality: reasons.length ? AdminSellerQuality.LOW : AdminSellerQuality.OK,
    lowReasons: reasons,
  };
}

export function qualityRulesView(rules: FraudRules): AffiliateQualityRulesDto {
  return {
    windowDays: rules.qualityWindowDays,
    minLeads: rules.qualityMinLeads,
    validPercent: rules.qualityMinValidPercent,
    confirmPercent: rules.qualityMinConfirmPercent,
    salePercent:
      rules.qualityMinSalePercent > 0 ? rules.qualityMinSalePercent : null,
  };
}

/** Kunlik jarayon natijasi. */
export interface AffiliateQualityRunResult {
  day: string;
  /** Shu ishda yozilgan qatorlar (ikkinchi nusxada — 0). */
  rated: number;
  low: number;
  notRated: number;
  /** Ochilgan yoki yangilangan BE-35 hodisalari. */
  incidents: number;
}

interface CountsRow extends AffiliateQualityCounts {
  affiliateId: string;
}

interface DayRow {
  day: string;
  from: Date;
  to: Date;
  leads: number;
  validLeads: number;
  confirmed: number;
  delivered: number;
  refused: number;
  validRate: number | null;
  confirmRate: number | null;
  saleRate: number | null;
  quality: AdminSellerQuality;
  lowReasons: AffiliateQualityLowReason[];
  rules: AffiliateQualityRulesDto;
  computedAt: Date;
}

/**
 * BE-83 (SOT-8, TZ 7-bo‘lim): sotuvchi sifat reytingi — har kuni (Toshkent) har sotuvchi uchun yaroqli %, tasdiq %,
 * sotilish % va lid soni `lead.affiliate_quality_daily` ga yoziladi (tarix). Chegaralar — BE-65 firibgarlik sozlamasi
 * (yangi sozlama yo‘q, faqat bo‘sh sotilish % kaliti). Past reyting — BE-35 hodisasi (qoida QUALITY, `affiliate:<id>`):
 * chorani admin BE-35 qarori bilan qiladi, tarix `fraud_action` da (sotuvchi kabinetida ham shu).
 */
@Injectable()
export class AffiliateQualityRatingService {
  private readonly logger = new Logger(AffiliateQualityRatingService.name);

  constructor(
    private readonly db: DataSource,
    private readonly fraud: FraudService,
    @Optional() private readonly settings?: FraudSettingsService,
  ) {}

  /** Kecha (Toshkent) — `now` dan oldingi to‘liq kun. */
  static previousDay(now: Date): string {
    return tashkentDate(
      new Date(tashkentDayStart(tashkentDate(now)).getTime() - 12 * HOUR_MS),
    );
  }

  /**
   * Bir kunlik reyting. Davr — `day` oxirigacha `qualityWindowDays` kun; qoidalar — kun oxiridagi amaldagi sozlama.
   * Qator bir marta yoziladi (`ON CONFLICT DO NOTHING`): qayta yoki parallel ishga tushirish hech narsa o‘zgartirmaydi.
   */
  async rateDay(day: string): Promise<AffiliateQualityRunResult> {
    const to = tashkentDayStart(day, 1);
    const rules = await fraudRulesAt(this.settings, to);
    const from = tashkentDayStart(day, 1 - rules.qualityWindowDays);
    const rows = (await this.db.query(
      `WITH q AS (
         SELECT l.affiliate_id,
                count(*)::int AS leads,
                count(*) FILTER (WHERE l.status NOT IN ('INVALID','MERGED'))::int AS valid,
                count(*) FILTER (WHERE l.status = 'CONFIRMED')::int AS confirmed
           FROM lead.lead l
          WHERE l.affiliate_id IS NOT NULL AND l.stream_id IS NOT NULL AND l.is_deleted = false
            AND l.review_reason IS NULL AND l.created_at >= $1 AND l.created_at < $2
            AND (l.attempts > 0 OR l.status IN ('MERGED','INVALID','CONFIRMED','REJECTED','NO_CONTACT'))
          GROUP BY l.affiliate_id
       ), s AS (
         SELECT l.affiliate_id,
                count(*) FILTER (WHERE l.delivered_at >= $1 AND l.delivered_at < $2)::int AS delivered,
                count(*) FILTER (WHERE l.refused_at >= $1 AND l.refused_at < $2 AND l.delivered_at IS NULL)::int AS refused
           FROM lead.lead l
          WHERE l.affiliate_id IS NOT NULL AND l.is_deleted = false
            AND ((l.delivered_at >= $1 AND l.delivered_at < $2) OR (l.refused_at >= $1 AND l.refused_at < $2))
          GROUP BY l.affiliate_id
       )
       SELECT COALESCE(q.affiliate_id, s.affiliate_id)::text AS "affiliateId",
              COALESCE(q.leads, 0) AS leads, COALESCE(q.valid, 0) AS "validLeads",
              COALESCE(q.confirmed, 0) AS confirmed,
              COALESCE(s.delivered, 0) AS delivered, COALESCE(s.refused, 0) AS refused
         FROM q FULL JOIN s ON s.affiliate_id = q.affiliate_id
        ORDER BY 1`,
      [from, to],
    )) as CountsRow[];
    const view = qualityRulesView(rules);
    const result: AffiliateQualityRunResult = {
      day,
      rated: 0,
      low: 0,
      notRated: 0,
      incidents: 0,
    };
    for (const r of rows) {
      const { quality, lowReasons } = affiliateRating(r, rules);
      const validRate = percent(r.validLeads, r.leads);
      const confirmRate = percent(r.confirmed, r.validLeads);
      const saleRate = percent(r.delivered, r.delivered + r.refused);
      await this.db.transaction(async (m) => {
        const inserted = (await m.query(
          `INSERT INTO lead.affiliate_quality_daily
             (affiliate_id, day, window_from, window_to, leads, valid_leads, confirmed, delivered, refused,
              valid_rate, confirm_rate, sale_rate, quality, low_reasons, rules)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::text[], $15)
           ON CONFLICT (affiliate_id, day) DO NOTHING
           RETURNING affiliate_id`,
          [
            r.affiliateId,
            day,
            from,
            to,
            r.leads,
            r.validLeads,
            r.confirmed,
            r.delivered,
            r.refused,
            validRate,
            confirmRate,
            saleRate,
            quality,
            lowReasons,
            JSON.stringify(view),
          ],
        )) as unknown[];
        if (!inserted.length) return; // boshqa nusxa yoki oldingi ish yozgan
        result.rated++;
        if (quality === AdminSellerQuality.NOT_RATED) result.notRated++;
        if (quality !== AdminSellerQuality.LOW) return;
        result.low++;
        // admin shu davr trafigi bo‘yicha qaror qilgan bo‘lsa — qayta hodisa ochilmaydi (keyingi davr yangi trafik bilan)
        const [decided] = (await m.query(
          `SELECT 1 FROM lead.fraud_incident
            WHERE rule = $1 AND subject_key = $2 AND status <> 'OPEN' AND closed_at >= $3 LIMIT 1`,
          [FraudRule.QUALITY, `affiliate:${r.affiliateId}`, from],
        )) as unknown[];
        if (decided) return;
        const [warned] = (await m.query(
          `SELECT 1 FROM lead.fraud_action
            WHERE action = $1 AND target_type = 'AFFILIATE' AND target_id = $2 AND rule = $3 LIMIT 1`,
          [FraudActionType.WARN, r.affiliateId, FraudRule.QUALITY],
        )) as unknown[];
        const reasonsText = lowReasons
          .map((x) =>
            x === AffiliateQualityLowReason.VALID
              ? `yaroqli ${validRate}% < ${rules.qualityMinValidPercent}%`
              : x === AffiliateQualityLowReason.CONFIRM
                ? `tasdiq ${confirmRate ?? 0}% < ${rules.qualityMinConfirmPercent}%`
                : `sotilish ${saleRate}% < ${rules.qualityMinSalePercent}%`,
          )
          .join(', ');
        const { id } = await this.fraud.upsertOpen(m, {
          rule: FraudRule.QUALITY,
          subjectKey: `affiliate:${r.affiliateId}`,
          affiliateId: r.affiliateId,
          summary: `Sotuvchi #${r.affiliateId}: kunlik sifat reytingi past (${day}) — ${reasonsText}; ${r.leads} lid`,
          evidence: {
            source: 'AFFILIATE_DAILY_RATING',
            day,
            from: from.toISOString(),
            to: to.toISOString(),
            leads: r.leads,
            valid: r.validLeads,
            confirmed: r.confirmed,
            delivered: r.delivered,
            refused: r.refused,
            validRate,
            confirmRate,
            saleRate,
            lowReasons,
            thresholds: view,
          },
          // TZ 7 zinasi: avval ogohlantirish; ogohlantirilgandan keyin ham past — bloklash taklifi [taklif]
          proposedAction: warned
            ? FraudActionType.BLOCK_AFFILIATE
            : FraudActionType.WARN,
        });
        await m.query(
          `UPDATE lead.affiliate_quality_daily SET incident_id = $3 WHERE affiliate_id = $1 AND day = $2`,
          [r.affiliateId, day, id],
        );
        result.incidents++;
      });
    }
    if (result.rated)
      this.logger.log(
        `Sotuvchi reytingi ${day}: ${result.rated} sotuvchi, past ${result.low}, hisoblanmagan ${result.notRated}, hodisa ${result.incidents}`,
      );
    return result;
  }

  /** Kunlik jarayon: kechagi kun reytingi. */
  runDaily(now = new Date()): Promise<AffiliateQualityRunResult> {
    return this.rateDay(AffiliateQualityRatingService.previousDay(now));
  }
}

/** Sotuvchining kunlik reyting tarixi (yangisi oldin). Faqat o‘z qatorlari: `affiliate_id = $1`. */
export async function affiliateRatingHistory(
  db: DataSource,
  affiliateId: string,
  days: number,
): Promise<AffiliateQualityDayDto[]> {
  const rows = (await db.query(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, window_from AS "from", window_to AS "to", leads,
            valid_leads AS "validLeads", confirmed, delivered, refused,
            valid_rate AS "validRate", confirm_rate AS "confirmRate", sale_rate AS "saleRate",
            quality, low_reasons AS "lowReasons", rules, computed_at AS "computedAt"
       FROM lead.affiliate_quality_daily
      WHERE affiliate_id = $1
      ORDER BY day DESC
      LIMIT $2`,
    [affiliateId, days],
  )) as DayRow[];
  return rows.map((r) => ({ ...r }));
}
