import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  AffiliateQualityRulesDto,
  SELLER_RATINGS_MAX_ROWS,
  SellerRatingQuality,
  SellerRatingSourceRow,
  SellerRatingsDay,
  tashkentDate,
} from '@app/common';
import { AdminSellerService } from './admin-seller.service';
import { qualityRulesView } from './affiliate-quality-rating.service';
import { FraudSettingsService, fraudRulesAt } from './fraud-settings.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** `lowDays` shu kungacha orqaga sanaladi (undan uzun ketma-ketlik — shu son). */
export const LOW_DAYS_LOOKBACK = 90;

type DailyRow = {
  affiliateId: string;
  day: string;
  leads: number;
  validLeads: number;
  confirmed: number;
  delivered: number;
  refused: number;
  validRate: number | null;
  confirmRate: number | null;
  saleRate: number | null;
  quality: SellerRatingQuality;
  lowReasons: string[];
  incidentId: string | null;
  rules: AffiliateQualityRulesDto;
  computedAt: Date;
};

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/**
 * BE-143 (FE-58 §3.1): bir kunning hamma sotuvchilari reytingi — BE-83 kunlik jadvalidan, qayta hisoblanmaydi.
 * Qo‘shimchalar: `previous` (oldingi kun qatori), `lowDays` (shu kun bilan tugaydigan ketma-ket LOW kunlar, qatori yo‘q
 * kun ketma-ketlikni uzadi), joriy jazo — admin «Sotuvchilar» bilan bir xil (`AdminSellerService.sanctions`).
 * Filtr, qidiruv va sahifa — gateway da (ism va blok identity da).
 */
@Injectable()
export class SellerRatingsService {
  constructor(
    private readonly db: DataSource,
    private readonly sellers: AdminSellerService,
    @Optional() private readonly settings?: FraudSettingsService,
  ) {}

  async day(
    input: { day?: unknown } = {},
    now = new Date(),
  ): Promise<SellerRatingsDay> {
    const asked =
      input?.day == null || input.day === '' ? null : String(input.day);
    if (asked !== null && (!DAY.test(asked) || Number.isNaN(Date.parse(asked))))
      throw new BadRequestException({ message: ['day YYYY-MM-DD sana'] });
    if (asked !== null && asked > tashkentDate(now))
      throw new BadRequestException({
        message: ['day kelajakdagi kun bo‘lmasin'],
      });
    const [{ latest }] = (await this.db.query(
      `SELECT max(day)::text AS latest FROM lead.affiliate_quality_daily`,
    )) as Array<{ latest: string | null }>;
    const day = asked ?? latest;
    const empty = async (): Promise<SellerRatingsDay> => ({
      day,
      latest,
      computedAt: null,
      rules: qualityRulesView(await fraudRulesAt(this.settings, now)),
      rows: [],
    });
    if (!day) return empty();
    const rows = (await this.db.query(
      `SELECT affiliate_id::text AS "affiliateId", day::text AS day, leads, valid_leads AS "validLeads", confirmed,
              delivered, refused, valid_rate AS "validRate", confirm_rate AS "confirmRate", sale_rate AS "saleRate",
              quality, low_reasons AS "lowReasons", incident_id::text AS "incidentId", rules, computed_at AS "computedAt"
         FROM lead.affiliate_quality_daily
        WHERE day = $1::date
        ORDER BY affiliate_id
        LIMIT ${SELLER_RATINGS_MAX_ROWS}`,
      [day],
    )) as DailyRow[];
    if (!rows.length) return empty();
    const ids = rows.map((r) => r.affiliateId);
    const [history, sanctions] = await Promise.all([
      this.db.query(
        `SELECT affiliate_id::text AS "affiliateId", day::text AS day, quality,
                valid_rate AS "validRate", confirm_rate AS "confirmRate", sale_rate AS "saleRate"
           FROM lead.affiliate_quality_daily
          WHERE affiliate_id = ANY($1::bigint[]) AND day < $2::date AND day >= $2::date - $3::int
          ORDER BY affiliate_id, day DESC`,
        [ids, day, LOW_DAYS_LOOKBACK],
      ) as Promise<
        Array<{
          affiliateId: string;
          day: string;
          quality: SellerRatingQuality;
          validRate: number | null;
          confirmRate: number | null;
          saleRate: number | null;
        }>
      >,
      this.sellers.sanctions({ affiliateIds: ids }, now),
    ]);
    const before = new Map<string, Map<string, (typeof history)[number]>>();
    for (const h of history) {
      if (!before.has(h.affiliateId)) before.set(h.affiliateId, new Map());
      before.get(h.affiliateId)!.set(h.day, h);
    }
    const sanctionOf = new Map(sanctions.map((s) => [s.affiliateId, s.kind]));
    const computedAt = rows.reduce(
      (max, r) => (new Date(r.computedAt) > max ? new Date(r.computedAt) : max),
      new Date(0),
    );
    return {
      day,
      latest,
      computedAt: computedAt.toISOString(),
      rules: rows[0].rules,
      rows: rows.map((r): SellerRatingSourceRow => {
        const past = before.get(r.affiliateId) ?? new Map();
        const prev = past.get(addDays(day, -1));
        let lowDays = 0;
        if (r.quality === 'LOW') {
          lowDays = 1;
          for (
            let d = addDays(day, -1);
            past.get(d)?.quality === 'LOW';
            d = addDays(d, -1)
          )
            lowDays += 1;
        }
        const kind = sanctionOf.get(r.affiliateId);
        return {
          affiliateId: r.affiliateId,
          day: r.day,
          leads: Number(r.leads),
          validLeads: Number(r.validLeads),
          confirmed: Number(r.confirmed),
          delivered: Number(r.delivered),
          refused: Number(r.refused),
          validRate: r.validRate,
          confirmRate: r.confirmRate,
          saleRate: r.saleRate,
          quality: r.quality,
          lowReasons: r.lowReasons ?? [],
          incidentId: r.incidentId,
          sanction: kind === 'HOLD' || kind === 'WARNING' ? kind : null,
          previous: prev
            ? {
                validRate: prev.validRate,
                confirmRate: prev.confirmRate,
                saleRate: prev.saleRate,
                quality: prev.quality,
              }
            : null,
          lowDays,
        };
      }),
    };
  }
}
